/**
 * Workflow presets (migration 0100's workflow_presets, saved from workflow
 * plans) become script workflow templates when workflow plans retire (plan
 * §2.3): each preset is written once, as `<name>.js`, into its owner's
 * personal directory (MICHI_CONFIG_DIR/workflows), where `/name` and
 * run_workflow find it. The table is read-only from here on: nothing writes
 * presets any more, and the next version drops it.
 *
 * The script keeps what the plan did: each lane is a role on a branch thread
 * with the lane's runtime, model, access and context (a slot's default for a
 * lane on a slot), each step a turn of its lane's thread once its inputs
 * finished (its quorum and wait kept) and the lane's earlier steps ended, the
 * inputs quoted into its prompt, and the finish delivering one step's answer
 * or writing one answer from the steps' (the chat's own model, as the plan's
 * synthesis was). A preset is not trusted by being converted: the user
 * trusts the file in Settings › Workflows, as any other.
 *
 * Each preset row converts once (a `meta` row per preset says to which file,
 * or why not), so a file the user deletes stays deleted. A name the personal
 * directory already has gets the next free `-2`, `-3`. Cloud mode keeps no
 * personal directory, so it converts nothing.
 */
import {
  isWorkflowScriptName,
  PRESET_SLOT_PREFIX,
  PRESET_TASK_ARG,
  validatePresetBody,
  type PresetBody,
  type WorkflowScriptMetaV1,
  type WorkflowRoleSpecV1,
} from 'michi-shared';
import { getDb } from '../db';
import { log } from '../logger';
import { saveWorkflowTemplate, workflowLibraryRoots } from './library';

interface PresetRow {
  id: string;
  owner_user_id: string;
  workspace_id: string | null;
  name: string;
  json: string;
  revision: number;
}

const MARKER = 'workflowPresetConverted:';
const TITLE_MAX = 60;
const DETAIL_MAX = 400;
const ARG_TEXT_MAX = 400;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function clamp(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function count(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

/** A preset argument's name as a script argument: letters, digits and "_". */
function argKey(name: string): string {
  return name.replace(/-/g, '_');
}

interface ConvertedStep {
  id: string;
  lane: string;
  label: string;
  phase: string;
  prompt: string;
  inputs: string[];
  minInputs: number;
  quorumWaitMin: number;
  timeoutMin: number;
}

/**
 * The script a preset runs as: meta from its title, arguments, lanes and
 * steps, and a body that runs the plan's steps as the plan ran them. Null
 * when the preset's plan has nothing to run.
 */
export function presetScript(preset: PresetBody & { revision: number }, name: string, origin: string): string | null {
  const slots = new Map(preset.slots.map((slot) => [slot.key, slot.default]));
  const agents: Record<string, WorkflowRoleSpecV1> = {};
  for (const raw of preset.plan.lanes as unknown[]) {
    const lane = record(raw);
    const key = text(lane?.key);
    let runtime = text(lane?.runtime);
    if (!lane || !key || !runtime || agents[key]) continue;
    const slot = runtime.startsWith(PRESET_SLOT_PREFIX) ? slots.get(runtime.slice(PRESET_SLOT_PREFIX.length)) : undefined;
    const source: Record<string, unknown> = slot ? { ...slot } : lane;
    runtime = text(source.runtime);
    if (!runtime || runtime.startsWith(PRESET_SLOT_PREFIX)) continue;
    const provider = text(source.provider);
    const model = text(source.model);
    const effort = text(source.effort);
    agents[key] = {
      runtime,
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
      ...(effort ? { effort: effort as WorkflowRoleSpecV1['effort'] } : {}),
      access: lane.access === 'write' ? 'write' : 'read-only',
      executor: 'thread',
      context: lane.context === 'fork' ? 'fork' : 'fresh',
    };
  }
  const titles = new Set<string>();
  const uniqueTitle = (wanted: string): string => {
    const base = clamp(wanted, TITLE_MAX);
    let title = base;
    for (let n = 2; titles.has(title); n += 1) title = `${clamp(wanted, TITLE_MAX - String(n).length - 1)} ${n}`;
    titles.add(title);
    return title;
  };
  const steps: ConvertedStep[] = [];
  for (const raw of preset.plan.steps as unknown[]) {
    const step = record(raw);
    const id = text(step?.id);
    const lane = text(step?.lane);
    const prompt = typeof step?.prompt === 'string' ? step.prompt : undefined;
    if (!step || !id || !lane || !prompt || !agents[lane] || steps.some((other) => other.id === id)) continue;
    const inputs = (Array.isArray(step.inputs) ? step.inputs : []).flatMap((input) => {
      const from = typeof input === 'string' ? input : text(record(input)?.step);
      return from && steps.some((other) => other.id === from) ? [from] : [];
    });
    const label = text(step.label) ?? id;
    steps.push({
      id, lane, label, phase: uniqueTitle(label), prompt, inputs,
      minInputs: Math.min(count(step.minInputs, inputs.length), inputs.length),
      quorumWaitMin: count(step.quorumWaitMin, 0),
      timeoutMin: Math.max(1, count(step.timeoutMin, 20)),
    });
  }
  if (steps.length === 0) return null;
  const finishRaw = record(preset.plan.finish);
  const deliver = finishRaw?.kind === 'deliver' ? text(finishRaw.step) : undefined;
  const finish = deliver && steps.some((step) => step.id === deliver)
    ? { kind: 'deliver' as const, step: deliver }
    : {
      kind: 'synthesize' as const,
      from: (Array.isArray(finishRaw?.from) ? finishRaw.from : []).filter((id): id is string => typeof id === 'string' && steps.some((step) => step.id === id)),
      phase: uniqueTitle('Answer'),
    };
  const args: Record<string, string> = {};
  const argNames: Record<string, string> = {};
  const required: string[] = [];
  for (const arg of preset.args) {
    const key = argKey(arg.name);
    args[key] = clamp(arg.hint || (arg.name === PRESET_TASK_ARG ? 'the request in full' : arg.name), ARG_TEXT_MAX);
    argNames[arg.name] = key;
    if (arg.required || arg.name === PRESET_TASK_ARG) required.push(key);
  }
  const budget = count(record(preset.plan.limits)?.budgetTokens, 0);
  const meta: WorkflowScriptMetaV1 = {
    name,
    description: clamp(preset.title, 400),
    ...(preset.whenToUse ? { whenToUse: clamp(preset.whenToUse, 400) } : {}),
    args,
    agents: Object.fromEntries(Object.entries(agents).filter(([key]) => steps.some((step) => step.lane === key))),
    ...(budget >= 1_000 ? { limits: { tokens: budget } } : {}),
    phases: [
      ...steps.map((step) => ({ title: step.phase, detail: clamp(step.prompt.split('\n')[0].trim() || step.label, DETAIL_MAX), agents: [step.lane] })),
      ...(finish.kind === 'synthesize' ? [{ title: finish.phase, detail: 'Writes one answer from the steps\' results' }] : []),
    ],
  };
  return [
    `// Converted from the workflow preset /${preset.name} (version ${preset.revision}${origin}) when workflow plans were retired.`,
    '// Each lane is a branch thread; each step runs once its inputs finished and its lane\'s earlier steps ended.',
    `export const meta = ${JSON.stringify(meta, null, 2)}`,
    '',
    `const STEPS = ${JSON.stringify(steps.map(({ id, lane, label, phase, prompt, inputs, minInputs, quorumWaitMin, timeoutMin }) =>
      ({ id, lane, label, phase, prompt, inputs, minInputs, quorumWaitMin, timeoutMin })), null, 2)}`,
    `const FINISH = ${JSON.stringify(finish)}`,
    `const ARG_NAMES = ${JSON.stringify(argNames)}`,
    `const REQUIRED = ${JSON.stringify(required)}`,
    '',
    'for (const key of REQUIRED) {',
    "  if (args[key] === undefined || args[key] === null || String(args[key]).trim() === '') throw new Error('args.' + key + ' is required')",
    '}',
    '// {name} in a prompt is that argument, as the preset filled it.',
    "const fill = (prompt) => prompt.replace(/\\{([a-z][a-z0-9-]*)\\}/g, (placeholder, name) => (Object.prototype.hasOwnProperty.call(ARG_NAMES, name) ? String(args[ARG_NAMES[name]] ?? '') : placeholder))",
    'const lanes = {}',
    'const laneTail = {}',
    'const answers = {}',
    'for (const step of STEPS) {',
    '  if (!lanes[step.lane]) lanes[step.lane] = thread(step.lane)',
    '  const before = laneTail[step.lane] || Promise.resolve(null)',
    '  answers[step.id] = (async () => {',
    '    let got = []',
    '    if (step.inputs.length > 0) {',
    '      const quorum = step.minInputs < step.inputs.length ? { min: step.minInputs, waitMin: step.quorumWaitMin } : {}',
    "      got = await parallel(step.inputs.map((id) => () => answers[id]), { join: 'allSettled', ...quorum })",
    '    }',
    '    const used = step.inputs.flatMap((id, index) => (got[index] === null || got[index] === undefined ? [] : [{ id, answer: got[index] }]))',
    '    if (step.inputs.length > 0 && (used.length === 0 || used.length < step.minInputs)) {',
    "      log(step.label + ' skipped: its inputs did not finish')",
    '      return null',
    '    }',
    '    await Promise.resolve(before).catch(() => null)',
    "    const inputs = used.map((input) => quote(String(input.answer), { from: input.id })).join('\\n')",
    "    const prompt = fill(step.prompt) + (inputs ? '\\n\\nWhat the steps before this one answered:\\n' + inputs : '')",
    '    return lanes[step.lane].say(prompt, { label: step.label, phase: step.phase, timeoutMin: step.timeoutMin })',
    '  })()',
    '  // A step whose turn failed is null to the steps after it; one nobody reads must not fail the run on its own.',
    '  answers[step.id].catch(() => null)',
    '  laneTail[step.lane] = answers[step.id]',
    '}',
    '',
    "if (FINISH.kind === 'deliver') return await answers[FINISH.step]",
    "const ended = await parallel(STEPS.map((step) => () => answers[step.id]), { join: 'allSettled' })",
    'const from = FINISH.from.length > 0 ? FINISH.from : STEPS.map((step) => step.id)',
    'const results = from.flatMap((id) => {',
    '  const answer = ended[STEPS.findIndex((step) => step.id === id)]',
    '  return answer === null || answer === undefined ? [] : [quote(String(answer), { from: id })]',
    '})',
    "if (results.length === 0) throw new Error('No step produced an answer')",
    "return await agent('The user asked: ' + String(args.task ?? '') + '\\n\\nWrite one answer to that from what these steps of the workflow answered:\\n' + results.join('\\n'),",
    "  { label: 'Answer', phase: FINISH.phase })",
    '',
  ].join('\n');
}

export interface PresetConversion {
  converted: Array<{ presetId: string; name: string }>;
  skipped: Array<{ presetId: string; reason: string }>;
}

/** The personal directory's free name for the preset: its own, else with the next free -2, -3. */
function candidates(name: string): string[] {
  const out = [name];
  for (let n = 2; n <= 9; n += 1) {
    const suffix = `-${n}`;
    const candidate = `${name.slice(0, 32 - suffix.length)}${suffix}`;
    if (isWorkflowScriptName(candidate)) out.push(candidate);
  }
  return out;
}

/** Boot: each preset not converted yet, written into its owner's personal directory. Never throws for one preset. */
export function convertWorkflowPresets(env: NodeJS.ProcessEnv = process.env): PresetConversion {
  const result: PresetConversion = { converted: [], skipped: [] };
  const db = getDb();
  const rows = db.prepare(`SELECT id, owner_user_id, workspace_id, name, json, revision FROM workflow_presets
    WHERE NOT EXISTS (SELECT 1 FROM meta WHERE meta.key = ? || workflow_presets.id)
    ORDER BY workspace_id IS NOT NULL, updated_at DESC, id`).all(MARKER) as unknown as PresetRow[];
  const mark = db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)');
  for (const row of rows) {
    const skip = (reason: string) => {
      result.skipped.push({ presetId: row.id, reason });
      mark.run(`${MARKER}${row.id}`, `skipped: ${reason}`);
    };
    try {
      const roots = workflowLibraryRoots(null, row.owner_user_id, env);
      if (!roots.configDir) return result;
      let body: unknown = null;
      try { body = { ...JSON.parse(row.json), name: row.name }; } catch { /* unreadable below */ }
      const read = validatePresetBody(body);
      if (!read.ok) {
        skip(`the preset does not read: ${read.problems[0]?.message ?? 'unknown problem'}`);
        continue;
      }
      const origin = row.workspace_id ? `, of workspace ${row.workspace_id}` : '';
      let saved: string | null = null;
      for (const name of candidates(read.preset.name)) {
        const script = presetScript({ ...read.preset, revision: row.revision }, name, origin);
        if (script === null) break;
        const outcome = saveWorkflowTemplate(roots, 'personal', name, script, null);
        if (outcome.ok) {
          saved = name;
          break;
        }
        if (outcome.code !== 'template_changed') {
          skip(outcome.message);
          break;
        }
      }
      if (saved) {
        result.converted.push({ presetId: row.id, name: saved });
        mark.run(`${MARKER}${row.id}`, `${saved}.js`);
      } else if (!result.skipped.some((entry) => entry.presetId === row.id)) {
        skip('no step to run, or no free name in the personal directory');
      }
    } catch (error) {
      log.warn('boot', 'workflow preset not converted', { presetId: row.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return result;
}
