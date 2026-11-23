/**
 * A workflow plan (plan v2) from the propose tool's arguments.
 * normalizePlanV2 reads the untrusted arguments, fills in the defaults and
 * validates the result; validatePlanV2 checks a plan. Every error names the
 * field (`path`) and how to fix it, so the agent can correct the plan and
 * propose it again. Runtimes come in as `ready`; no runtime id is compared.
 */
import { MultiModelError } from '../../../agents/multiModelTool';
import {
  GRAPH_LIMITS,
  isGraphLaneKey,
  isGraphStepId,
  type GraphAccess,
  type MultiModelContext,
  type PlanV2,
  type PlanV2Finish,
  type PlanV2Lane,
  type PlanV2Step,
} from 'michi-shared';

/** A runtime as plan validation sees it. */
export interface GraphReadyRuntime {
  runtimeId: string;
  label: string;
  /** Registered and ready now. A lane on any other runtime is refused; it is never moved to another. */
  enabled: boolean;
  /** capabilities.workflowLane !== false: the host can hold the runtime's read-only lanes to reading. */
  workflowLane: boolean;
}

/** The propose tool's error codes these map to. */
export type GraphPlanErrorCode = 'plan_invalid' | 'lane_runtime_refused';

export interface GraphPlanError {
  code: GraphPlanErrorCode;
  /** The field: "lanes[1].runtime", "steps[2].inputs[0]", "finish.step". */
  path: string;
  message: string;
  fix: string;
}

export type NormalizedPlanV2 = { ok: true; plan: PlanV2 } | { ok: false; errors: GraphPlanError[] };

/** A workflow plan Michi refuses: every error, for the agent to fix and propose again; the field of the first of its code. */
export class GraphPlanRejected extends MultiModelError {
  constructor(readonly errors: GraphPlanError[]) {
    const code = errors.some((error) => error.code === 'lane_runtime_refused') ? 'lane_runtime_refused' : 'plan_invalid';
    const first = errors.find((error) => error.code === code);
    super(code, errors.map((error) => `${error.path}: ${error.message}. ${error.fix}`).join('\n'), 400,
      first && { path: first.path, fix: first.fix });
  }
}

const QUORUM_WAIT_MIN = 10;
const TIMEOUT_MIN = 20;
/** Provider, model and effort ids. */
const ID_FIELD_MAX = 200;
const LANE_KEY_RULE = 'lowercase letters, digits and "-", starting with a letter, at most 16 characters, and not "lane" or starting with "lane-"';
const STEP_ID_RULE = 'lowercase letters, digits and "-", starting with a letter, at most 24 characters, and not "finish"';

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function quoted(values: readonly string[]): string {
  return values.map((value) => `"${value}"`).join(', ');
}

function invalid(path: string, message: string, fix: string): GraphPlanError {
  return { code: 'plan_invalid', path, message, fix };
}

/** `text` as an id: lowercase words joined by '-', cut to `max`; '' when no letter leads. */
function slug(text: string | undefined, max: number): string {
  const words = (text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '');
  return words.slice(0, max).replace(/-+$/, '');
}

/** The first valid candidate no other id took; past them, the last one numbered. */
function freshId(candidates: readonly string[], taken: Set<string>, valid: (id: string) => boolean): string {
  let id = candidates.find((candidate) => valid(candidate) && !taken.has(candidate));
  const last = candidates[candidates.length - 1];
  for (let n = 2; id === undefined; n += 1) {
    if (!taken.has(`${last}-${n}`)) id = `${last}-${n}`;
  }
  taken.add(id);
  return id;
}

/** Reads fields of the arguments, recording what is wrong with them. `path` is the object's ('' at the top). */
class Reader {
  readonly errors: GraphPlanError[] = [];

  string(raw: Record<string, unknown>, key: string, path: string, opts: { required?: boolean; fix: string }): string | undefined {
    const field = path ? `${path}.${key}` : key;
    const value = raw[key];
    if (value === undefined || value === null) {
      if (opts.required) this.errors.push(invalid(field, `${field} is missing`, opts.fix));
      return undefined;
    }
    if (typeof value !== 'string') {
      this.errors.push(invalid(field, `${field} must be a string`, opts.fix));
      return undefined;
    }
    return value.trim();
  }

  number(raw: Record<string, unknown>, key: string, path: string, fix: string): number | undefined {
    const field = path ? `${path}.${key}` : key;
    const value = raw[key];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      this.errors.push(invalid(field, `${field} must be a number`, fix));
      return undefined;
    }
    return value;
  }

  choice<T extends string>(raw: Record<string, unknown>, key: string, path: string, choices: readonly T[]): T | undefined {
    const value = raw[key];
    if (value === undefined || value === null) return undefined;
    if (choices.includes(value as T)) return value as T;
    const field = path ? `${path}.${key}` : key;
    const names = choices.map((choice) => `"${choice}"`).join(' or ');
    this.errors.push(invalid(field, `${field} must be ${names}`, `Set ${key} to ${names}, or leave it out`));
    return undefined;
  }
}

/**
 * The steps no other step takes as input: what a synthesize finish reads by
 * default. A step followed by another in its lane is still a sink when no
 * step reads its answer.
 */
function sinks(steps: readonly PlanV2Step[]): string[] {
  const read = new Set(steps.flatMap((step) => step.inputs.map((input) => input.step)));
  return steps.filter((step) => !read.has(step.id)).map((step) => step.id);
}

/**
 * Read the propose tool's `plan` argument (untrusted) into a PlanV2 with
 * every default filled in, then validate it. Defaults: missing lane keys and
 * step ids are made from their labels (else "l<n>" and "<lane>-<n>");
 * inputs []; minInputs, all inputs; quorumWaitMin 10 minutes when minInputs
 * is fewer than the inputs; timeoutMin 20; context "fresh"; the first lane
 * writes and the rest are read-only; the finish synthesizes every sink.
 */
export function normalizePlanV2(raw: unknown, ready: readonly GraphReadyRuntime[]): NormalizedPlanV2 {
  const read = new Reader();
  const args = record(raw);
  if (!args) {
    return { ok: false, errors: [invalid('plan', 'The plan must be an object', 'Pass plan as an object with title, task, lanes, steps and optionally finish and limits')] };
  }
  const title = read.string(args, 'title', '', { fix: `Give a short title of at most ${GRAPH_LIMITS.title} characters` }) ?? '';
  const task = read.string(args, 'task', '', { required: true, fix: "Set task to the user's request, in full" }) ?? '';
  if (!Array.isArray(args.lanes)) read.errors.push(invalid('lanes', 'lanes must be a list', `List 1-${GRAPH_LIMITS.lanes} lanes`));
  if (!Array.isArray(args.steps)) read.errors.push(invalid('steps', 'steps must be a list', `List 1-${GRAPH_LIMITS.steps} steps`));
  const rawLanes = Array.isArray(args.lanes) ? args.lanes : [];
  const rawSteps = Array.isArray(args.steps) ? args.steps : [];

  const laneKeys: Array<string | undefined> = [];
  const lanes: PlanV2Lane[] = rawLanes.flatMap((item, index): PlanV2Lane[] => {
    const path = `lanes[${index}]`;
    const lane = record(item);
    if (!lane) {
      read.errors.push(invalid(path, `${path} must be an object`, 'Give each lane a key, label and runtime'));
      return [];
    }
    laneKeys.push(read.string(lane, 'key', path, { fix: `Use a key of ${LANE_KEY_RULE}, or leave it out` }));
    const label = read.string(lane, 'label', path, { required: true, fix: 'Name the lane for the card, e.g. "Reviewer A"' }) ?? '';
    const runtime = read.string(lane, 'runtime', path, { required: true, fix: 'Use a runtimeId from list_ready_models' }) ?? '';
    const ids = optionalIds(read, lane, path);
    const context = read.choice<MultiModelContext>(lane, 'context', path, ['fork', 'fresh']) ?? 'fresh';
    const access = read.choice<GraphAccess>(lane, 'access', path, ['read-only', 'write']) ?? (index === 0 ? 'write' : 'read-only');
    return [{ key: '', label, runtime, ...ids, context, access }];
  });
  const takenKeys = new Set(laneKeys.filter((key): key is string => !!key));
  lanes.forEach((lane, index) => {
    lane.key = laneKeys[index] || freshId([slug(lane.label, 16), `l${index + 1}`], takenKeys, isGraphLaneKey);
  });

  const stepIds: Array<string | undefined> = [];
  const steps: PlanV2Step[] = rawSteps.flatMap((item, index): PlanV2Step[] => {
    const path = `steps[${index}]`;
    const step = record(item);
    if (!step) {
      read.errors.push(invalid(path, `${path} must be an object`, 'Give each step a lane and a prompt'));
      return [];
    }
    stepIds.push(read.string(step, 'id', path, { fix: `Use an id of ${STEP_ID_RULE}, or leave it out` }));
    const lane = read.string(step, 'lane', path, { required: true, fix: 'Name the lane key the step runs on' }) ?? '';
    const label = read.string(step, 'label', path, { fix: `Give a label of at most ${GRAPH_LIMITS.label} characters, or leave it out` });
    const prompt = read.string(step, 'prompt', path, { required: true, fix: 'Say what the step should do' }) ?? '';
    const inputs = readInputs(read, step.inputs, `${path}.inputs`);
    const minInputs = read.number(step, 'minInputs', path, 'Set minInputs to how many inputs must complete, or leave it out for all') ?? inputs.length;
    const quorumWaitMin = read.number(step, 'quorumWaitMin', path, 'Set quorumWaitMin in minutes, or leave it out')
      ?? (minInputs < inputs.length ? QUORUM_WAIT_MIN : 0);
    const timeoutMin = read.number(step, 'timeoutMin', path, 'Set timeoutMin in minutes, or leave it out') ?? TIMEOUT_MIN;
    return [{ id: '', lane, ...(label ? { label } : {}), prompt, inputs, minInputs, quorumWaitMin, timeoutMin }];
  });
  const takenIds = new Set(stepIds.filter((id): id is string => !!id));
  const laneSteps = new Map<string, number>();
  steps.forEach((step, index) => {
    const position = (laneSteps.get(step.lane) ?? 0) + 1;
    laneSteps.set(step.lane, position);
    step.id = stepIds[index] || freshId([slug(step.label, 24), `${step.lane}-${position}`, `s${index + 1}`], takenIds, isGraphStepId);
  });

  const finish = readFinish(read, args.finish, steps);
  const limits = record(args.limits);
  const budgetTokens = limits ? read.number(limits, 'budgetTokens', 'limits', 'Set budgetTokens to a whole number of tokens, or leave it out') : undefined;
  if (args.limits !== undefined && args.limits !== null && !limits) {
    read.errors.push(invalid('limits', 'limits must be an object', 'Pass limits as { budgetTokens }, or leave it out'));
  }
  if (read.errors.length > 0) return { ok: false, errors: read.errors };
  const plan: PlanV2 = {
    version: 2,
    title,
    task,
    lanes,
    steps,
    finish,
    limits: budgetTokens !== undefined ? { budgetTokens } : {},
    planRevision: 1,
  };
  const errors = validatePlanV2(plan, ready);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, plan };
}

function optionalIds(read: Reader, lane: Record<string, unknown>, path: string): Pick<PlanV2Lane, 'provider' | 'model' | 'effort'> {
  const out: Pick<PlanV2Lane, 'provider' | 'model' | 'effort'> = {};
  for (const key of ['provider', 'model', 'effort'] as const) {
    const value = read.string(lane, key, path, { fix: `Use a ${key} id from list_ready_models, or leave it out` });
    if (value) out[key] = value;
  }
  return out;
}

/** Inputs as step ids or `{ step, select: "final" }`. */
function readInputs(read: Reader, value: unknown, path: string): PlanV2Step['inputs'] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    read.errors.push(invalid(path, `${path} must be a list`, 'List the ids of the steps whose answers this step reads'));
    return [];
  }
  return value.flatMap((item, index): PlanV2Step['inputs'] => {
    const entry = record(item);
    const step = typeof item === 'string' ? item.trim() : typeof entry?.step === 'string' ? entry.step.trim() : null;
    if (step === null || (entry && entry.select !== undefined && entry.select !== 'final')) {
      read.errors.push(invalid(`${path}[${index}]`, `${path}[${index}] must be a step id`, 'Name the step by its id, e.g. "draft"'));
      return [];
    }
    return [{ step, select: 'final' }];
  });
}

function readFinish(read: Reader, value: unknown, steps: readonly PlanV2Step[]): PlanV2Finish {
  const raw = record(value);
  if (value === undefined || value === null) return { kind: 'synthesize', from: sinks(steps) };
  const kind = raw?.kind;
  if (!raw || (kind !== 'synthesize' && kind !== 'deliver')) {
    read.errors.push(invalid('finish.kind', 'finish.kind must be "synthesize" or "deliver"',
      'Use { kind: "synthesize", from: [step ids] } to have this chat combine answers, or { kind: "deliver", step } to hand it one step\'s answer'));
    return { kind: 'synthesize' };
  }
  if (kind === 'deliver') {
    return { kind, step: read.string(raw, 'step', 'finish', { required: true, fix: 'Name the step whose answer this chat receives' }) ?? '' };
  }
  if (raw.from === undefined || raw.from === null) return { kind, from: sinks(steps) };
  if (!Array.isArray(raw.from) || raw.from.some((id) => typeof id !== 'string')) {
    read.errors.push(invalid('finish.from', 'finish.from must be a list of step ids', 'List the steps whose answers to synthesize, or leave it out for every last step'));
    return { kind };
  }
  const from = raw.from.map((id: string) => id.trim());
  return { kind, from: from.length > 0 ? from : sinks(steps) };
}

// ---- A stored plan --------------------------------------------------------

function storedString(value: unknown): value is string {
  return typeof value === 'string';
}

function storedCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/**
 * A stored plan (multi_model_runs.plan_json) read back field by field, as
 * normalizePlanV2 wrote it; null when anything is off, so the store skips
 * the run rather than run what it cannot read. Runtimes are not checked: a
 * lane whose runtime went away fails when it starts.
 */
export function parseStoredPlanV2(value: unknown): PlanV2 | null {
  const raw = record(value);
  if (!raw || raw.version !== 2 || !storedString(raw.title) || !storedString(raw.task) || !Array.isArray(raw.lanes) || !Array.isArray(raw.steps)) {
    return null;
  }
  const lanes: PlanV2Lane[] = [];
  for (const item of raw.lanes) {
    const lane = record(item);
    if (!lane || !isGraphLaneKey(lane.key) || !storedString(lane.label) || !storedString(lane.runtime) || !lane.runtime
      || (lane.context !== 'fork' && lane.context !== 'fresh') || (lane.access !== 'read-only' && lane.access !== 'write')) return null;
    const ids: Pick<PlanV2Lane, 'provider' | 'model' | 'effort'> = {};
    for (const key of ['provider', 'model', 'effort'] as const) {
      if (storedString(lane[key]) && lane[key]) ids[key] = lane[key];
    }
    lanes.push({ key: lane.key, label: lane.label, runtime: lane.runtime, ...ids, context: lane.context, access: lane.access });
  }
  const laneKeys = new Set(lanes.map((lane) => lane.key));
  const steps: PlanV2Step[] = [];
  for (const item of raw.steps) {
    const step = record(item);
    const inputs = Array.isArray(step?.inputs) ? step.inputs.map((input) => record(input)?.step) : null;
    if (!step || !isGraphStepId(step.id) || !laneKeys.has(step.lane as string) || !storedString(step.prompt) || !inputs
      || !inputs.every(isGraphStepId) || !storedCount(step.minInputs) || !storedCount(step.quorumWaitMin) || !storedCount(step.timeoutMin)) return null;
    steps.push({
      id: step.id,
      lane: step.lane as string,
      ...(storedString(step.label) && step.label ? { label: step.label } : {}),
      prompt: step.prompt,
      inputs: inputs.map((id) => ({ step: id, select: 'final' as const })),
      minInputs: step.minInputs,
      quorumWaitMin: step.quorumWaitMin,
      timeoutMin: step.timeoutMin,
    });
  }
  const stepIds = new Set(steps.map((step) => step.id));
  if (stepIds.size !== steps.length || steps.some((step) => step.inputs.some((input) => !stepIds.has(input.step)))) return null;
  const finish = record(raw.finish);
  let parsedFinish: PlanV2Finish;
  if (finish?.kind === 'deliver' && storedString(finish.step) && stepIds.has(finish.step)) {
    parsedFinish = { kind: 'deliver', step: finish.step };
  } else if (finish?.kind === 'synthesize' && (finish.from === undefined || (Array.isArray(finish.from) && finish.from.every((id) => stepIds.has(id as string))))) {
    parsedFinish = finish.from === undefined ? { kind: 'synthesize' } : { kind: 'synthesize', from: finish.from as string[] };
  } else {
    return null;
  }
  const limits = record(raw.limits);
  const budgetTokens = limits?.budgetTokens;
  const preset = record(raw.presetRef);
  if (!Number.isSafeInteger(raw.planRevision) || (raw.planRevision as number) < 1) return null;
  return {
    version: 2,
    title: raw.title,
    task: raw.task,
    lanes,
    steps,
    finish: parsedFinish,
    limits: Number.isSafeInteger(budgetTokens) && (budgetTokens as number) > 0 ? { budgetTokens: budgetTokens as number } : {},
    ...(preset && storedString(preset.name) && Number.isSafeInteger(preset.revision) ? { presetRef: { name: preset.name, revision: preset.revision as number } } : {}),
    planRevision: raw.planRevision as number,
  };
}

// ---- Validation ---------------------------------------------------------

function textErrors(value: string, path: string, max: number, what: string, required: boolean): GraphPlanError[] {
  if (required && value.length === 0) return [invalid(path, `${path} is empty`, `Write the ${what}`)];
  if (value.length > max) return [invalid(path, `${path} is ${value.length} characters long`, `Shorten the ${what} to at most ${max} characters`)];
  return [];
}

function runtimeErrors(lane: PlanV2Lane, path: string, ready: readonly GraphReadyRuntime[]): GraphPlanError[] {
  const usable = ready.filter((runtime) => runtime.enabled && runtime.workflowLane).map((runtime) => runtime.runtimeId);
  const fix = usable.length > 0
    ? `Use one of: ${quoted(usable)}`
    : 'No runtime here can run a workflow lane; propose threads (a multi-model plan) instead';
  const runtime = ready.find((candidate) => candidate.runtimeId === lane.runtime);
  if (!runtime || !runtime.enabled) {
    return [{ code: 'lane_runtime_refused', path, message: `Runtime "${lane.runtime}" is not enabled here, and a lane never falls back to another runtime`, fix }];
  }
  if (!runtime.workflowLane) {
    return [{ code: 'lane_runtime_refused', path, message: `${runtime.label} cannot run a workflow lane: Michi cannot hold its lanes to reading`, fix }];
  }
  return [];
}

/**
 * A cycle of steps that wait for each other (inputs, and the step before
 * each in its lane), blamed on an input that closes it; null when none.
 */
function cycleError(plan: PlanV2, forward: ReadonlySet<string>): GraphPlanError | null {
  const index = new Map(plan.steps.map((step, position) => [step.id, position]));
  const waitsFor = new Map<string, Array<{ id: string; input: number | null }>>();
  const previous = new Map<string, string>();
  for (const step of plan.steps) {
    const before = previous.get(step.lane);
    const edges = step.inputs.flatMap((input, position) => index.has(input.step) && !forward.has(`${step.id}>${position}`)
      ? [{ id: input.step, input: position }] : []);
    waitsFor.set(step.id, before === undefined ? edges : [...edges, { id: before, input: null }]);
    previous.set(step.lane, step.id);
  }
  const state = new Map<string, 'open' | 'done'>();
  const stack: Array<{ id: string; input: number | null }> = [];
  const visit = (id: string): GraphPlanError | null => {
    state.set(id, 'open');
    for (const edge of waitsFor.get(id) ?? []) {
      if (state.get(edge.id) === 'open') {
        // Each frame is a step and the edge it left by; the order of a lane alone cannot close a cycle, so one edge is an input.
        const cycle = [...stack.slice(stack.findIndex((frame) => frame.id === edge.id)), { id, input: edge.input }];
        const blamed = cycle.find((frame) => frame.input !== null)!;
        const names = [...cycle.map((frame) => frame.id), edge.id].map((name) => `"${name}"`).join(' → ');
        return invalid(`steps[${index.get(blamed.id)}].inputs[${blamed.input}]`,
          `Steps wait for each other in a cycle: ${names} (→ reads "waits for")`,
          'Drop one of these inputs, or reorder the steps of a lane');
      }
      if (state.get(edge.id) === undefined) {
        stack.push({ id, input: edge.input });
        const found = visit(edge.id);
        stack.pop();
        if (found) return found;
      }
    }
    state.set(id, 'done');
    return null;
  };
  for (const step of plan.steps) {
    if (state.get(step.id) !== undefined) continue;
    const found = visit(step.id);
    if (found) return found;
  }
  return null;
}

/**
 * Every rule a plan breaks: at most 6 lanes and 12 steps; 24 turns cover the
 * steps and the finish; ids follow their grammar and are unique; references
 * name existing lanes and steps; no step reads a later step of its own lane;
 * no cycle; the finish names existing steps; each lane's runtime is enabled
 * and can run workflow lanes. The same model may run several lanes.
 */
export function validatePlanV2(plan: PlanV2, ready: readonly GraphReadyRuntime[]): GraphPlanError[] {
  const errors: GraphPlanError[] = [];
  const { lanes, steps } = plan;
  if (lanes.length < 1 || lanes.length > GRAPH_LIMITS.lanes) {
    errors.push(invalid('lanes', `The plan has ${lanes.length} lanes`, `Use 1-${GRAPH_LIMITS.lanes} lanes; one lane can run several steps in order`));
  }
  if (steps.length < 1 || steps.length > GRAPH_LIMITS.steps) {
    errors.push(invalid('steps', `The plan has ${steps.length} steps`, `Use 1-${GRAPH_LIMITS.steps} steps`));
  }
  if (steps.length + 1 > GRAPH_LIMITS.turns) {
    errors.push(invalid('steps', `${steps.length} steps and the finish need ${steps.length + 1} turns; a run has ${GRAPH_LIMITS.turns}`,
      `Use at most ${GRAPH_LIMITS.turns - 1} steps`));
  }
  errors.push(...textErrors(plan.title, 'title', GRAPH_LIMITS.title, 'title', false));
  errors.push(...textErrors(plan.task, 'task', GRAPH_LIMITS.task, "user's request", true));

  const laneKeys = new Set<string>();
  lanes.forEach((lane, index) => {
    const path = `lanes[${index}]`;
    if (!isGraphLaneKey(lane.key)) {
      errors.push(invalid(`${path}.key`, `Lane key "${lane.key}" is not valid`, `Use ${LANE_KEY_RULE}, e.g. "reviewer-a"`));
    } else if (laneKeys.has(lane.key)) {
      errors.push(invalid(`${path}.key`, `Lane key "${lane.key}" is used twice`, 'Give each lane its own key'));
    }
    laneKeys.add(lane.key);
    errors.push(...textErrors(lane.label, `${path}.label`, GRAPH_LIMITS.label, 'lane label', true));
    for (const key of ['provider', 'model', 'effort'] as const) {
      const value = lane[key];
      if (value !== undefined) errors.push(...textErrors(value, `${path}.${key}`, ID_FIELD_MAX, `${key} id`, false));
    }
    errors.push(...runtimeErrors(lane, `${path}.runtime`, ready));
  });

  const stepIndex = new Map<string, number>();
  steps.forEach((step, index) => {
    const path = `steps[${index}]`;
    if (!isGraphStepId(step.id)) {
      errors.push(invalid(`${path}.id`, `Step id "${step.id}" is not valid`, `Use ${STEP_ID_RULE}, e.g. "review-a"`));
    } else if (stepIndex.has(step.id)) {
      errors.push(invalid(`${path}.id`, `Step id "${step.id}" is used twice`, 'Give each step its own id'));
    }
    if (!stepIndex.has(step.id)) stepIndex.set(step.id, index);
  });
  const stepIds = [...stepIndex.keys()];
  const forward = new Set<string>();
  steps.forEach((step, index) => {
    const path = `steps[${index}]`;
    if (!laneKeys.has(step.lane)) {
      errors.push(invalid(`${path}.lane`, `Step "${step.id}" runs on lane "${step.lane}", which the plan does not have`,
        `Use one of the lane keys: ${quoted([...laneKeys])}`));
    }
    if (step.label !== undefined) errors.push(...textErrors(step.label, `${path}.label`, GRAPH_LIMITS.label, 'step label', false));
    errors.push(...textErrors(step.prompt, `${path}.prompt`, GRAPH_LIMITS.prompt, 'prompt', true));
    if (step.inputs.length > GRAPH_LIMITS.inputs) {
      errors.push(invalid(`${path}.inputs`, `Step "${step.id}" has ${step.inputs.length} inputs`, `Use at most ${GRAPH_LIMITS.inputs} inputs`));
    }
    const seen = new Set<string>();
    step.inputs.forEach((input, position) => {
      const inputPath = `${path}.inputs[${position}]`;
      const from = stepIndex.get(input.step);
      if (from === undefined) {
        errors.push(invalid(inputPath, `Step "${step.id}" reads "${input.step}", which the plan does not have`, `Use one of the step ids: ${quoted(stepIds)}`));
      } else if (seen.has(input.step)) {
        errors.push(invalid(inputPath, `Step "${step.id}" reads "${input.step}" twice`, 'List each input once'));
      } else if (steps[from].lane === step.lane && from >= index) {
        forward.add(`${step.id}>${position}`);
        errors.push(invalid(inputPath, from === index
          ? `Step "${step.id}" reads its own answer`
          : `Step "${step.id}" reads "${input.step}", a later step of its own lane "${step.lane}"; a lane runs its steps in order`,
        from === index ? 'Drop this input' : `Move "${input.step}" before "${step.id}" in steps, or run it on another lane`));
      }
      seen.add(input.step);
    });
    const n = step.inputs.length;
    if (!Number.isInteger(step.minInputs) || (n === 0 ? step.minInputs !== 0 : step.minInputs < 1 || step.minInputs > n)) {
      errors.push(invalid(`${path}.minInputs`, `minInputs is ${step.minInputs} for ${n} inputs`,
        n === 0 ? 'Leave minInputs out for a step without inputs' : `Use a whole number from 1 to ${n}, or leave it out for all`));
    }
    if (step.quorumWaitMin < 0) errors.push(invalid(`${path}.quorumWaitMin`, 'quorumWaitMin is negative', 'Use minutes, 0 or more, or leave it out'));
    if (step.timeoutMin <= 0) errors.push(invalid(`${path}.timeoutMin`, 'timeoutMin must be more than 0', 'Use minutes of active time, or leave it out for 20'));
  });
  const cycle = cycleError(plan, forward);
  if (cycle) errors.push(cycle);

  const { finish } = plan;
  if (finish.kind === 'deliver') {
    if (!stepIndex.has(finish.step)) {
      errors.push(invalid('finish.step', `finish delivers "${finish.step}", which the plan does not have`, `Use one of the step ids: ${quoted(stepIds)}`));
    }
  } else {
    const from = finish.from ?? [];
    if (from.length === 0 && steps.length > 0) errors.push(invalid('finish.from', 'finish synthesizes no step', 'List the steps whose answers to synthesize'));
    from.forEach((id, position) => {
      if (!stepIndex.has(id)) {
        errors.push(invalid(`finish.from[${position}]`, `finish synthesizes "${id}", which the plan does not have`, `Use one of the step ids: ${quoted(stepIds)}`));
      } else if (from.indexOf(id) !== position) {
        errors.push(invalid(`finish.from[${position}]`, `finish synthesizes "${id}" twice`, 'List each step once'));
      }
    });
  }
  const budget = plan.limits.budgetTokens;
  if (budget !== undefined && (!Number.isSafeInteger(budget) || budget <= 0)) {
    errors.push(invalid('limits.budgetTokens', `budgetTokens is ${budget}`, 'Use a whole number of tokens above 0, or leave it out for no budget'));
  }
  return errors;
}
