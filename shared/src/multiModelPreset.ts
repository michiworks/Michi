/**
 * Workflow presets: a workflow plan (plan v2) saved from a run that worked,
 * run again with `/<name> <task>`. The agent drafts one from a finished run
 * and the user confirms it on a save card; the backend keeps it in SQLite
 * (services/multiModel/graph/presetStore.ts) and expands it into a plan each
 * time it runs (presets.ts). A step's prompt names an argument as `{name}`,
 * `{task}` being the user's request; a lane's runtime names a slot as
 * `slot:<key>`, whose default is the runtime and model the lane runs on.
 */
import { GRAPH_LIMITS, isGraphLaneKey, type PlanV2 } from './multiModelGraph';

/** The argument a `/name <task>` run fills with what the user wrote after the name; it is also the plan's task. */
export const PRESET_TASK_ARG = 'task';
export const PRESET_SLOT_PREFIX = 'slot:';

const PRESET_NAME = /^[a-z][a-z0-9-]{1,31}$/;
const ARG_NAME = /^[a-z][a-z0-9-]{0,23}$/;

/**
 * Names a preset cannot take: Michi's own / commands, which a typed `/name`
 * runs before any skill of that name (frontend/src/state/slashEntries.ts),
 * and its built-in skills, beside which the / menu keeps one row per name.
 */
const RESERVED_NAMES: ReadonlySet<string> = new Set(['agent', 'branch', 'btw', 'fanout', 'fan-out', 'explore', 'compact', 'compare']);

export interface PresetArg {
  name: string;
  /** What to pass, for the save card and the / menu. */
  hint: string;
  required: boolean;
}

export interface PresetSlot {
  key: string;
  label: string;
  default: { runtime: string; provider?: string; model?: string; effort?: string };
}

/** A plan without what each run fills in. */
export type PresetPlan = Omit<PlanV2, 'version' | 'task' | 'planRevision' | 'presetRef'>;

/** What a preset's author writes. */
export interface PresetBody {
  name: string;
  title: string;
  whenToUse: string;
  args: PresetArg[];
  slots: PresetSlot[];
  plan: PresetPlan;
}

export interface PresetV1 extends PresetBody {
  version: 1;
  /** 1, and one more each time the preset is overwritten. */
  revision: number;
  updatedAt: number;
}

/** A field of a preset that is wrong, and how to fix it. */
export interface PresetProblem {
  path: string;
  message: string;
  fix: string;
}

export type ValidatedPresetBody = { ok: true; preset: PresetBody } | { ok: false; problems: PresetProblem[] };

/** Lowercase letters, digits and '-', starting with a letter, 2-32 characters; not one of Michi's own / commands. */
export function isPresetName(value: unknown): value is string {
  return typeof value === 'string' && PRESET_NAME.test(value) && !RESERVED_NAMES.has(value);
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Reads fields, recording what is wrong with them. */
class Reader {
  readonly problems: PresetProblem[] = [];

  problem(path: string, message: string, fix: string): void {
    this.problems.push({ path, message, fix });
  }

  text(raw: Record<string, unknown>, key: string, path: string, opts: { max: number; required: boolean; what: string }): string {
    const field = path ? `${path}.${key}` : key;
    const value = typeof raw[key] === 'string' ? (raw[key] as string).trim() : undefined;
    if (value === undefined && raw[key] !== undefined && raw[key] !== null) this.problem(field, `${field} must be a string`, `Write the ${opts.what}`);
    else if (!value && opts.required) this.problem(field, `${field} is missing`, `Write the ${opts.what}`);
    else if (value && value.length > opts.max) this.problem(field, `${field} is ${value.length} characters long`, `Shorten the ${opts.what} to at most ${opts.max} characters`);
    return value ?? '';
  }

  list(raw: Record<string, unknown>, key: string, range: { min: number; max: number }): unknown[] {
    const value = raw[key];
    if (Array.isArray(value) && value.length >= range.min && value.length <= range.max) return value;
    this.problem(key, Array.isArray(value) ? `${key} has ${value.length} entries` : `${key} must be a list`, `List ${range.min}-${range.max} ${key}`);
    return Array.isArray(value) ? value : [];
  }
}

function readArgs(read: Reader, raw: Record<string, unknown>): PresetArg[] {
  const names = new Set<string>();
  const args = read.list(raw, 'args', { min: 1, max: GRAPH_LIMITS.presetArgs }).flatMap((item, index): PresetArg[] => {
    const path = `args[${index}]`;
    const arg = record(item);
    if (!arg) {
      read.problem(path, `${path} must be an object`, 'Give each argument a name, hint and required');
      return [];
    }
    const name = read.text(arg, 'name', path, { max: 24, required: true, what: 'argument name' });
    if (name && !ARG_NAME.test(name)) {
      read.problem(`${path}.name`, `Argument name "${name}" is not valid`, 'Use lowercase letters, digits and "-", starting with a letter');
    } else if (names.has(name)) {
      read.problem(`${path}.name`, `Argument "${name}" is listed twice`, 'List each argument once');
    }
    names.add(name);
    const hint = read.text(arg, 'hint', path, { max: GRAPH_LIMITS.presetHint, required: false, what: 'hint' });
    if (typeof arg.required !== 'boolean') read.problem(`${path}.required`, `${path}.required must be true or false`, 'Say whether the argument is required');
    return [{ name, hint, required: arg.required === true }];
  });
  if (Array.isArray(raw.args) && !names.has(PRESET_TASK_ARG)) {
    read.problem('args', `args has no "${PRESET_TASK_ARG}"`, `Add the argument "${PRESET_TASK_ARG}": what the user writes after /name, and the plan's task`);
  }
  return args;
}

function readSlots(read: Reader, raw: Record<string, unknown>): PresetSlot[] {
  if (raw.slots === undefined || raw.slots === null) return [];
  const keys = new Set<string>();
  return read.list(raw, 'slots', { min: 0, max: GRAPH_LIMITS.lanes }).flatMap((item, index): PresetSlot[] => {
    const path = `slots[${index}]`;
    const slot = record(item);
    const choice = record(slot?.default);
    if (!slot || !choice) {
      read.problem(path, `${path} must be an object with a default`, 'Give each slot a key, label and default { runtime, model }');
      return [];
    }
    const key = read.text(slot, 'key', path, { max: 16, required: true, what: 'slot key' });
    if (key && !isGraphLaneKey(key)) read.problem(`${path}.key`, `Slot key "${key}" is not valid`, 'Use a key written like a lane key, e.g. "reviewers"');
    else if (keys.has(key)) read.problem(`${path}.key`, `Slot "${key}" is listed twice`, 'Give each slot its own key');
    keys.add(key);
    const label = read.text(slot, 'label', path, { max: GRAPH_LIMITS.label, required: true, what: 'slot label' });
    const runtime = read.text(choice, 'runtime', `${path}.default`, { max: 200, required: true, what: 'runtime id' });
    if (runtime.startsWith(PRESET_SLOT_PREFIX)) read.problem(`${path}.default.runtime`, 'A slot\'s default cannot be another slot', 'Use a runtimeId from list_ready_models');
    const ids: PresetSlot['default'] = { runtime };
    for (const field of ['provider', 'model', 'effort'] as const) {
      const value = read.text(choice, field, `${path}.default`, { max: 200, required: false, what: `${field} id` });
      if (value) ids[field] = value;
    }
    return [{ key, label, default: ids }];
  });
}

/**
 * The plan as far as its slots: every lane names its runtime, and a lane on
 * `slot:<key>` a slot the preset has; every slot has a lane; every step has a
 * prompt. normalizePlanV2 checks the rest when the preset expands, against
 * the runtimes ready then.
 */
function readPlan(read: Reader, raw: Record<string, unknown>, slots: readonly PresetSlot[]): PresetPlan {
  const plan = record(raw.plan);
  if (!plan || !Array.isArray(plan.lanes) || !Array.isArray(plan.steps)) {
    read.problem('plan', 'plan must be an object with lanes and steps', 'Pass the plan of the run, with slot:<key> as the runtime of a lane on a slot');
    return { title: '', lanes: [], steps: [], finish: { kind: 'synthesize' }, limits: {} };
  }
  const used = new Set<string>();
  plan.lanes.forEach((item, index) => {
    const runtime = record(item)?.runtime;
    if (typeof runtime !== 'string' || !runtime) {
      read.problem(`plan.lanes[${index}].runtime`, `plan.lanes[${index}].runtime is missing`, 'Use a runtimeId from list_ready_models, or slot:<key>');
    } else if (runtime.startsWith(PRESET_SLOT_PREFIX)) {
      const key = runtime.slice(PRESET_SLOT_PREFIX.length);
      if (!slots.some((slot) => slot.key === key)) {
        read.problem(`plan.lanes[${index}].runtime`, `The preset has no slot "${key}"`, 'Add the slot, or use one of the preset\'s slot keys');
      }
      used.add(key);
    }
  });
  slots.forEach((slot, index) => {
    if (!used.has(slot.key)) read.problem(`slots[${index}]`, `No lane runs on slot "${slot.key}"`, `Drop the slot, or set a lane's runtime to slot:${slot.key}`);
  });
  plan.steps.forEach((item, index) => {
    if (typeof record(item)?.prompt !== 'string') read.problem(`plan.steps[${index}].prompt`, `plan.steps[${index}].prompt is missing`, 'Say what the step should do');
  });
  return plan as unknown as PresetPlan;
}

/** Validate an untrusted preset (a draft from the agent, a stored row), its strings trimmed. */
export function validatePresetBody(value: unknown): ValidatedPresetBody {
  const raw = record(value);
  if (!raw) return { ok: false, problems: [{ path: '', message: 'The preset must be an object', fix: 'Pass name, title, whenToUse, args, slots and plan' }] };
  const read = new Reader();
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!isPresetName(name)) {
    read.problem('name', RESERVED_NAMES.has(name) ? `/${name} is one of Michi's own commands` : `Preset name "${name}" is not valid`,
      'Use 2-32 lowercase letters, digits and "-", starting with a letter, and not the name of a Michi command');
  }
  const title = read.text(raw, 'title', '', { max: GRAPH_LIMITS.title, required: true, what: 'title' });
  const whenToUse = read.text(raw, 'whenToUse', '', { max: GRAPH_LIMITS.presetWhenToUse, required: true, what: 'kind of request this preset suits' });
  const args = readArgs(read, raw);
  const slots = readSlots(read, raw);
  const plan = readPlan(read, raw, slots);
  return read.problems.length > 0 ? { ok: false, problems: read.problems } : { ok: true, preset: { name, title, whenToUse, args, slots, plan } };
}

/**
 * propose_multi_model_plan's result for a preset draft, as the receipt reads
 * it: the run whose state keeps the draft, and the draft's revision there.
 */
export interface PresetDraftProposalResult {
  status: 'preset_proposed';
  runId: string;
  draftRevision: number;
}

/** Null unless the value is a preset draft's result: a `wfr_` run id and a revision from 1. */
export function parsePresetDraftResult(value: unknown): PresetDraftProposalResult | null {
  const raw = record(value);
  const runId = raw?.runId;
  if (raw?.status !== 'preset_proposed' || typeof runId !== 'string' || !runId.startsWith('wfr_')
    || !Number.isSafeInteger(raw.draftRevision) || (raw.draftRevision as number) < 1) return null;
  return { status: 'preset_proposed', runId, draftRevision: raw.draftRevision as number };
}
