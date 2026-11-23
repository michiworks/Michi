/**
 * Workflow presets as a chat sees them, and the plan one runs. Nothing is
 * listed or found while workflow plans are off (workflowPlansEnabled, which
 * the kill switch turns off too), so neither the / menu nor list_ready_models
 * offers a preset then, and none runs.
 */
import {
  PRESET_SLOT_PREFIX,
  PRESET_TASK_ARG,
  validatePresetBody,
  type PresetBody,
  type PresetPlan,
  type PresetV1,
  type ReadyModelsDto,
} from 'michi-shared';
import { workflowPlansEnabled } from './flags';
import { normalizePlanV2, type GraphPlanError, type GraphReadyRuntime, type NormalizedPlanV2 } from './graphPlan';
import { readPresets, type StoredPreset } from './presetStore';

/** The presets a chat in `workspaceId` may run: the workspace's own, then the owner's for every workspace whose names those leave free. */
export function listPresets(ownerUserId: string, workspaceId: string | null): StoredPreset[] {
  if (!workflowPlansEnabled()) return [];
  const names = new Set<string>();
  return readPresets(ownerUserId, workspaceId).filter((preset) => !names.has(preset.name) && !!names.add(preset.name));
}

export function findPreset(ownerUserId: string, workspaceId: string | null, name: string): StoredPreset | null {
  return listPresets(ownerUserId, workspaceId).find((preset) => preset.name === name) ?? null;
}

/** What list_ready_models ends with: each preset's name, when to use it and its arguments. */
export function readyPresets(ownerUserId: string, workspaceId: string | null): NonNullable<ReadyModelsDto['presets']> {
  return listPresets(ownerUserId, workspaceId).map(({ name, whenToUse, args }) => ({ name, whenToUse, args }));
}

function invalid(path: string, message: string, fix: string): GraphPlanError {
  return { code: 'plan_invalid', path, message, fix };
}

/** The propose tool's `args` for the preset: a string for each argument it has, every required one and task not empty. */
function readArgs(preset: PresetV1, value: unknown): { ok: true; values: Map<string, string> } | { ok: false; errors: GraphPlanError[] } {
  const raw = value === undefined || value === null ? {} : value;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: [invalid('args', 'args must be an object', `Pass args as { ${PRESET_TASK_ARG}: "<the user's request>" }`)] };
  }
  const errors: GraphPlanError[] = [];
  const values = new Map<string, string>();
  for (const [name, text] of Object.entries(raw)) {
    if (!preset.args.some((arg) => arg.name === name)) {
      errors.push(invalid(`args.${name}`, `The preset "${preset.name}" has no argument "${name}"`, `Use its arguments: ${preset.args.map((arg) => arg.name).join(', ')}`));
    } else if (typeof text !== 'string') {
      errors.push(invalid(`args.${name}`, `args.${name} must be a string`, 'Pass the text the argument stands for'));
    } else {
      values.set(name, text.trim());
    }
  }
  for (const arg of preset.args) {
    if ((arg.required || arg.name === PRESET_TASK_ARG) && !values.get(arg.name) && !errors.some((error) => error.path === `args.${arg.name}`)) {
      errors.push(invalid(`args.${arg.name}`, `args.${arg.name} is missing`,
        arg.name === PRESET_TASK_ARG ? "Set args.task to the user's request, in full" : `Set args.${arg.name}${arg.hint ? ` to ${arg.hint}` : ''}`));
    }
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, values };
}

/**
 * `{name}` of each argument becomes its text, in one pass: the user's text
 * goes in as written, never read for placeholders of its own or for `$`
 * replacement patterns. An argument left out is empty.
 */
function fill(prompt: string, preset: PresetV1, values: ReadonlyMap<string, string>): string {
  const names = new Set(preset.args.map((arg) => arg.name));
  return prompt.replace(/\{([a-z][a-z0-9-]*)\}/g, (placeholder, name: string) => (names.has(name) ? values.get(name) ?? '' : placeholder));
}

/** The preset's lanes as it runs them: a lane on a slot takes the slot's runtime and model. */
function slottedLanes(preset: Pick<PresetBody, 'slots' | 'plan'>): PresetPlan['lanes'] {
  const slots = new Map(preset.slots.map((slot) => [slot.key, slot.default]));
  return preset.plan.lanes.map((lane) => {
    const slot = lane.runtime.startsWith(PRESET_SLOT_PREFIX) ? slots.get(lane.runtime.slice(PRESET_SLOT_PREFIX.length)) : undefined;
    if (!slot) return lane;
    const { provider: _provider, model: _model, effort: _effort, ...rest } = lane;
    return { ...rest, ...slot };
  });
}

/**
 * The plan a preset runs for `args` (untrusted, the propose tool's): a lane
 * on a slot takes the slot's runtime and model, each step's prompt its
 * arguments, the plan args.task as its task; then normalizePlanV2 validates
 * it like any proposed plan, against the runtimes ready now. The plan names
 * the preset and the revision it came from. Choosing other models is a
 * revision the agent proposes from the composer, not a preset argument.
 */
export function expandPreset(preset: PresetV1, args: unknown, ready: readonly GraphReadyRuntime[]): NormalizedPlanV2 {
  const read = readArgs(preset, args);
  if (!read.ok) return read;
  const steps = preset.plan.steps.map((step) => ({ ...step, prompt: fill(step.prompt, preset, read.values) }));
  const normalized = normalizePlanV2({
    ...preset.plan,
    title: preset.plan.title || preset.title,
    task: read.values.get(PRESET_TASK_ARG),
    lanes: slottedLanes(preset),
    steps,
  }, ready);
  if (!normalized.ok) return normalized;
  return { ok: true, plan: { ...normalized.plan, presetRef: { name: preset.name, revision: preset.revision } } };
}

/**
 * The propose tool's presetDraft (untrusted) as the preset saving it would
 * store: validated, and its plan normalized the way it runs (a lane on a
 * slot on the slot's default, "{task}" for the task), then kept with its
 * slots and its prompts' placeholders. Error paths start at presetDraft.
 */
export function readPresetDraft(raw: unknown, ready: readonly GraphReadyRuntime[]): { ok: true; preset: PresetBody } | { ok: false; errors: GraphPlanError[] } {
  const body = validatePresetBody(raw);
  if (!body.ok) {
    return { ok: false, errors: body.problems.map((problem) => invalid(problem.path ? `presetDraft.${problem.path}` : 'presetDraft', problem.message, problem.fix)) };
  }
  const { preset } = body;
  const normalized = normalizePlanV2({ ...preset.plan, task: `{${PRESET_TASK_ARG}}`, lanes: slottedLanes(preset) }, ready);
  if (!normalized.ok) return { ok: false, errors: normalized.errors.map((error) => ({ ...error, path: `presetDraft.plan.${error.path}` })) };
  const { title, steps, finish, limits } = normalized.plan;
  const lanes = normalized.plan.lanes.map((lane, index) => {
    const { runtime } = preset.plan.lanes[index];
    return runtime.startsWith(PRESET_SLOT_PREFIX) ? { key: lane.key, label: lane.label, runtime, context: lane.context, access: lane.access } : lane;
  });
  return { ok: true, preset: { ...preset, plan: { title, lanes, steps, finish, limits } } };
}
