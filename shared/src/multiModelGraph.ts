/**
 * Workflow plans (plan v2): a chat agent proposes lanes (one branch each, on
 * a runtime and model, read-only or write) and steps that run on them in
 * order, each fed the final answers of the steps it names as inputs; the
 * finish synthesizes the results, or delivers one step's answer, in the chat
 * that proposed it. The backend (services/multiModel/graph/) runs it.
 *
 * A v2 run's workflow run (runtime 'michi') carries `MultiModelGraphView`:
 * its structure and the state that changes with a step's status. What
 * changes while a step runs (current tool, stall, usage, blockedBy) rides on
 * the step's workflow node, patched one node at a time; `stepRecordOf`
 * merges the two. This module imports nothing from workflowRuns.ts, so that
 * module can import it.
 */
import { isChatPermissionChoice, type ChatPermissionChoice } from './chatPermissions';
import { MULTI_MODEL_STEP_STATUSES, type MultiModelContext, type MultiModelStepStatus } from './multiModel';
import type { PresetArg } from './multiModelPreset';
import { clampText } from './text';

export const GRAPH_PHASES = ['proposed', 'running', 'paused', 'completed', 'failed', 'cancelled', 'interrupted'] as const;
export type GraphPhase = typeof GRAPH_PHASES[number];
export type GraphStepStatus = MultiModelStepStatus;
export type GraphAccess = 'read-only' | 'write';

/** Why a step ended without an answer. Best effort: a runtime failure is classified from its category and message. */
export const GRAPH_ERROR_KINDS = [
  'timeout', 'rate_limit', 'auth', 'cancelled', 'skipped', 'stopped', 'crash', 'runtime_error', 'interrupted', 'branch_gone', 'upstream_missing',
] as const;
export type ErrorKind = typeof GRAPH_ERROR_KINDS[number];

export const GRAPH_BLOCKED_KINDS = [
  'run_paused', 'approval', 'question', 'lane_busy_user', 'runtime_cleanup', 'starting',
  'lane_order', 'inputs', 'quorum_wait', 'admission_run', 'admission_runtime', 'write_lock', 'turn_budget', 'stalled',
] as const;
export type BlockedKind = typeof GRAPH_BLOCKED_KINDS[number];

/** What holds a step that has not ended (or, `stalled`, what a running step has not done); see graph/stepLedger.ts. */
export interface BlockedBy {
  kind: BlockedKind;
  /** Reads after the step's name: "waits for your approval of gh pr view 123". */
  text: string;
  /** The steps it waits for; an approval's id for `approval`. */
  refs: string[];
  /** `inputs` and `quorum_wait`: how many of the step's inputs completed. */
  completed?: number;
  /** The chain from this step to what holds it: "revise waits for Reviewer C; Reviewer C waits for your approval of …". */
  root?: string;
  /** The chain ends at what only the user can do: an approval, a question or a paused run. */
  needsYou?: true;
}

export type GraphSegmentKind = 'queued' | 'active' | 'approval' | 'question' | 'admission' | 'paused';
/** A stretch of a step's time, for its timeline; `to` is absent while it lasts. */
export interface GraphSegment {
  k: GraphSegmentKind;
  from: number;
  to?: number;
}

export interface GraphTokens {
  total?: number;
  input?: number;
  output?: number;
  credits?: number;
}

/** One input as the step that took it received it. */
export interface GraphInputReceipt {
  stepId: string;
  /** Visible characters of the input step's answer. */
  chars: number;
  truncated: boolean;
  /** late: it finished after the step started without it. */
  status: 'used' | 'late' | 'missing';
  reason?: string;
}

export const GRAPH_LIMITS = {
  lanes: 6,
  steps: 12,
  /** Turns a run may start: its steps' attempts and the finish. */
  turns: 24,
  inputs: 12,
  segments: 40,
  attempts: 6,
  blockedText: 200,
  title: 120,
  task: 8_000,
  taskPreview: 400,
  label: 80,
  prompt: 8_000,
  promptPreview: 4_000,
  error: 400,
  notice: 200,
  /** Earlier child nodes a lane names. */
  previousChildren: 8,
  presetName: 32,
  presetArgs: 8,
  presetHint: 120,
  presetWhenToUse: 400,
  /** Answered drafts a run keeps for their save cards, the latest. */
  presetAnswers: 12,
} as const;

// ---- Ids ----------------------------------------------------------------

const LANE_KEY = /^[a-z][a-z0-9-]{0,15}$/;
const STEP_ID = /^[a-z][a-z0-9-]{0,23}$/;

/** The finish's workflow node, which its approvals' nodeId also names; no step may take it. */
export const GRAPH_FINISH_ID = 'finish';

/** Lowercase letters, digits and '-', starting with a letter, at most 16 characters; not 'lane' or 'lane-…'. */
export function isGraphLaneKey(value: unknown): value is string {
  return typeof value === 'string' && LANE_KEY.test(value) && value !== 'lane' && !value.startsWith('lane-');
}

/** Lowercase letters, digits and '-', starting with a letter, at most 24 characters; not 'finish'. */
export function isGraphStepId(value: unknown): value is string {
  return typeof value === 'string' && STEP_ID.test(value) && value !== GRAPH_FINISH_ID;
}

// ---- Plan ---------------------------------------------------------------

export interface PlanV2Lane {
  key: string;
  label: string;
  runtime: string;
  provider?: string;
  model?: string;
  effort?: string;
  context: MultiModelContext;
  access: GraphAccess;
}

export interface PlanV2Input {
  step: string;
  select: 'final';
}

export interface PlanV2Step {
  id: string;
  lane: string;
  label?: string;
  prompt: string;
  inputs: PlanV2Input[];
  /** Inputs that must complete; once they have, the rest get quorumWaitMin to finish. */
  minInputs: number;
  quorumWaitMin: number;
  /** Minutes of active time (not waiting on the user, not paused) before the step is stopped. */
  timeoutMin: number;
}

export type PlanV2Finish = { kind: 'synthesize'; from?: string[] } | { kind: 'deliver'; step: string };

export interface PlanV2 {
  version: 2;
  title: string;
  /** What the user asked for. */
  task: string;
  lanes: PlanV2Lane[];
  steps: PlanV2Step[];
  finish: PlanV2Finish;
  limits: { budgetTokens?: number };
  presetRef?: { name: string; revision: number };
  /** 1, and one more for each revision the agent proposes in place. */
  planRevision: number;
}

// ---- Step record --------------------------------------------------------

/**
 * Everything known about one step. The backend builds it (graph/stepLedger.ts)
 * and splits it between the view's step and the step's workflow node;
 * stepRecordOf merges them back.
 */
export interface StepRecord {
  stepId: string;
  lane: string;
  laneLabel: string;
  label?: string;
  wave: number;
  /** Place among what needs the user (1 first); absent when the step needs nothing. */
  needsYouRank?: number;
  status: GraphStepStatus;
  blockedBy?: BlockedBy;
  runtimeId: string;
  providerId: string | null;
  modelId: string | null;
  effort: string | null;
  runtimeLabel: string;
  modelLabel: string;
  access: GraphAccess;
  context: MultiModelContext;
  inputs: string[];
  minInputs: number;
  inputsReceived: GraphInputReceipt[];
  /** The step's instructions (start of them). */
  prompt?: string;
  /** Its answer: completed, the start of it; running, the end of what it streamed so far. */
  output?: string;
  childNodeId: string | null;
  turnId?: string;
  currentTool?: string;
  statusMessage?: string;
  toolCount?: number;
  activeMs: number;
  waitingMs: number;
  queuedAt?: number;
  startedAt?: number;
  endedAt?: number;
  lastEventAt?: number;
  stalledSince?: number;
  segments: GraphSegment[];
  errorKind?: ErrorKind;
  error?: string;
  notice?: string;
  tokens?: GraphTokens;
  attempt: number;
  attemptsCount: number;
  skippedByUser?: true;
}

// ---- View ---------------------------------------------------------------

export interface MultiModelGraphLaneView {
  key: string;
  label: string;
  runtimeId: string;
  providerId: string | null;
  modelId: string | null;
  effort: string | null;
  runtimeLabel: string;
  modelLabel: string;
  context: MultiModelContext;
  access: GraphAccess;
  childNodeId: string | null;
  /** Children the lane replaced (a Retry after its branch was deleted). */
  previousChildNodeIds?: string[];
}

export interface MultiModelGraphStepView {
  id: string;
  lane: string;
  label?: string;
  status: GraphStepStatus;
  /** 1 + the highest wave of the steps it waits for (its inputs and the step before it in its lane). */
  wave: number;
  needsYouRank?: number;
  access: GraphAccess;
  context: MultiModelContext;
  inputs: string[];
  minInputs: number;
  /** Set when minInputs < inputs.length. */
  quorumWaitMin?: number;
  promptPreview: string;
  attempt?: number;
  turnId?: string;
  startedAt?: number;
  endedAt?: number;
  errorKind?: ErrorKind;
  error?: string;
  /** Something the user should know though the step did not fail (an approval the runtime denied unanswered). */
  notice?: string;
  skippedByUser?: true;
  segments: GraphSegment[];
}

export interface MultiModelGraphFinishView {
  kind: 'synthesize' | 'deliver';
  /** deliver: the step whose answer the chat receives. */
  step?: string;
  /** synthesize: the steps whose answers it reads. */
  from?: string[];
  status: GraphStepStatus;
  attempt?: number;
  turnId?: string;
  startedAt?: number;
  endedAt?: number;
  error?: string;
}

export interface MultiModelGraphView {
  version: 2;
  phase: GraphPhase;
  pauseReason?: 'budget';
  /** Running turns finish, then the run pauses. */
  pauseRequested?: true;
  title: string;
  taskPreview: string;
  planRevision: number;
  presetRef?: { name: string; revision: number };
  callerNodeId: string;
  /** Assistant message holding the propose call. */
  callerMessageId: string | null;
  /** What Start may choose: none wider than the chat's own permission. */
  autonomyChoices: ChatPermissionChoice[];
  /** Started: what the lanes run with. */
  autonomy?: ChatPermissionChoice;
  budget: { limitTokens: number | null; usedTokens: number; unknownSteps?: string[] };
  lanes: MultiModelGraphLaneView[];
  steps: MultiModelGraphStepView[];
  finish: MultiModelGraphFinishView;
  startedAt?: number;
  /** The caller's message the finish turn writes, once that turn began (multi-model's lastMessageId). */
  lastMessageId?: string;
  /** Turns of this run are still open: Retry waits. */
  settling?: true;
  presetDraft?: MultiModelGraphPresetDraftView;
}

export type GraphPresetDraftStatus = 'proposed' | 'saved' | 'discarded';

/** A workflow preset the agent drafted from the run, for its save card. */
export interface MultiModelGraphPresetDraftView {
  /** One more for each draft the agent proposed from the run; the card of an older one folds. */
  revision: number;
  status: GraphPresetDraftStatus;
  name: string;
  title: string;
  whenToUse: string;
  args: PresetArg[];
  /** Each slot with the runtime and model it starts on. */
  slots: Array<{ key: string; label: string; runtimeId: string; runtimeLabel: string; modelLabel: string }>;
  /** The version of the preset of this name that saving replaces. */
  overwrites?: number;
  /** The run's drafts the user saved or discarded, the latest last: each card keeps its answer once a newer draft replaces it. */
  answered?: GraphPresetDraftAnswer[];
}

/** A draft the user answered, with the name and title it had; a saved one, the preset's version the save made. */
export interface GraphPresetDraftAnswer {
  revision: number;
  status: 'saved' | 'discarded';
  name: string;
  title: string;
  presetRevision?: number;
}

/** A view of a version this build does not know: enough to say so and to place the run. */
export interface MultiModelGraphStub {
  version: number;
  phase: string;
  title: string;
  unsupported: true;
}

// ---- Parsing (untrusted JSON from the network or the database) ----------

const PHASES: ReadonlySet<GraphPhase> = new Set(GRAPH_PHASES);
const STEP_STATUSES: ReadonlySet<GraphStepStatus> = new Set(MULTI_MODEL_STEP_STATUSES);
const ERROR_KINDS: ReadonlySet<ErrorKind> = new Set(GRAPH_ERROR_KINDS);
const SEGMENT_KINDS = new Set<GraphSegmentKind>(['queued', 'active', 'approval', 'question', 'admission', 'paused']);
const CONTEXTS = new Set<MultiModelContext>(['fork', 'fresh']);
const ACCESSES = new Set<GraphAccess>(['read-only', 'write']);
const STUB_PHASE_MAX = 40;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function strOrNull(value: unknown): string | null {
  return str(value) ?? null;
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function count(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : undefined;
}

function enumOf<T extends string>(set: ReadonlySet<T>, value: unknown, fallback: T): T {
  return set.has(value as T) ? value as T : fallback;
}

function ids(value: unknown, max: number): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((id): id is string => !!str(id)))].slice(0, max) : [];
}

function parseSegments(value: unknown): GraphSegment[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): GraphSegment[] => {
    const raw = record(item);
    const from = num(raw?.from);
    if (!raw || from === undefined || !SEGMENT_KINDS.has(raw.k as GraphSegmentKind)) return [];
    const to = num(raw.to);
    return [{ k: raw.k as GraphSegmentKind, from, ...(to !== undefined ? { to } : {}) }];
  }).slice(-GRAPH_LIMITS.segments);
}

function parseLane(value: unknown): MultiModelGraphLaneView | null {
  const raw = record(value);
  const runtimeId = str(raw?.runtimeId);
  if (!raw || !isGraphLaneKey(raw.key) || !runtimeId) return null;
  const modelId = strOrNull(raw.modelId);
  const lane: MultiModelGraphLaneView = {
    key: raw.key,
    label: clampText(raw.label, GRAPH_LIMITS.label) ?? raw.key,
    runtimeId,
    providerId: strOrNull(raw.providerId),
    modelId,
    effort: strOrNull(raw.effort),
    runtimeLabel: clampText(raw.runtimeLabel, GRAPH_LIMITS.label) ?? clampText(runtimeId, GRAPH_LIMITS.label) ?? runtimeId,
    modelLabel: clampText(raw.modelLabel, GRAPH_LIMITS.label) ?? clampText(modelId, GRAPH_LIMITS.label) ?? 'Default model',
    context: enumOf(CONTEXTS, raw.context, 'fresh'),
    access: enumOf(ACCESSES, raw.access, 'read-only'),
    childNodeId: strOrNull(raw.childNodeId),
  };
  const previous = ids(raw.previousChildNodeIds, GRAPH_LIMITS.previousChildren);
  if (previous.length > 0) lane.previousChildNodeIds = previous;
  return lane;
}

function parseStep(value: unknown, lanes: ReadonlyMap<string, MultiModelGraphLaneView>): MultiModelGraphStepView | null {
  const raw = record(value);
  const lane = lanes.get(raw?.lane as string);
  if (!raw || !isGraphStepId(raw.id) || !lane) return null;
  const inputs = ids(raw.inputs, GRAPH_LIMITS.inputs).filter(isGraphStepId);
  const step: MultiModelGraphStepView = {
    id: raw.id,
    lane: lane.key,
    status: enumOf(STEP_STATUSES, raw.status, 'pending'),
    wave: count(raw.wave) || 1,
    access: enumOf(ACCESSES, raw.access, lane.access),
    context: enumOf(CONTEXTS, raw.context, lane.context),
    inputs,
    minInputs: Math.min(count(raw.minInputs) ?? inputs.length, inputs.length),
    promptPreview: clampText(raw.promptPreview, GRAPH_LIMITS.promptPreview) ?? '',
    segments: parseSegments(raw.segments),
  };
  const label = clampText(raw.label, GRAPH_LIMITS.label);
  if (label) step.label = label;
  if (count(raw.needsYouRank)) step.needsYouRank = raw.needsYouRank as number;
  if (step.minInputs < inputs.length && num(raw.quorumWaitMin) !== undefined) step.quorumWaitMin = num(raw.quorumWaitMin);
  for (const key of ['attempt', 'startedAt', 'endedAt'] as const) {
    if (num(raw[key]) !== undefined) step[key] = num(raw[key]);
  }
  if (str(raw.turnId)) step.turnId = str(raw.turnId);
  if (ERROR_KINDS.has(raw.errorKind as ErrorKind)) step.errorKind = raw.errorKind as ErrorKind;
  const error = clampText(raw.error, GRAPH_LIMITS.error);
  if (error) step.error = error;
  const notice = clampText(raw.notice, GRAPH_LIMITS.notice);
  if (notice) step.notice = notice;
  if (raw.skippedByUser === true) step.skippedByUser = true;
  return step;
}

function parseFinish(value: unknown): MultiModelGraphFinishView {
  const raw = record(value);
  const finish: MultiModelGraphFinishView = {
    kind: raw?.kind === 'deliver' ? 'deliver' : 'synthesize',
    status: enumOf(STEP_STATUSES, raw?.status, 'pending'),
  };
  if (!raw) return finish;
  if (finish.kind === 'deliver' && isGraphStepId(raw.step)) finish.step = raw.step;
  if (finish.kind === 'synthesize' && Array.isArray(raw.from)) finish.from = ids(raw.from, GRAPH_LIMITS.steps).filter(isGraphStepId);
  for (const key of ['attempt', 'startedAt', 'endedAt'] as const) {
    if (num(raw[key]) !== undefined) finish[key] = num(raw[key]);
  }
  if (str(raw.turnId)) finish.turnId = str(raw.turnId);
  const error = clampText(raw.error, GRAPH_LIMITS.error);
  if (error) finish.error = error;
  return finish;
}

const DRAFT_STATUSES: ReadonlySet<GraphPresetDraftStatus> = new Set(['proposed', 'saved', 'discarded']);

function parsePresetDraftView(value: unknown): MultiModelGraphPresetDraftView | undefined {
  const raw = record(value);
  const name = clampText(raw?.name, GRAPH_LIMITS.presetName);
  if (!raw || !name || !count(raw.revision) || !DRAFT_STATUSES.has(raw.status as GraphPresetDraftStatus)) return undefined;
  const args = (Array.isArray(raw.args) ? raw.args : []).flatMap((item): PresetArg[] => {
    const arg = record(item);
    const argName = clampText(arg?.name, GRAPH_LIMITS.label);
    return arg && argName ? [{ name: argName, hint: clampText(arg.hint, GRAPH_LIMITS.presetHint) ?? '', required: arg.required === true }] : [];
  }).slice(0, GRAPH_LIMITS.presetArgs);
  const slots = (Array.isArray(raw.slots) ? raw.slots : []).flatMap((item): MultiModelGraphPresetDraftView['slots'] => {
    const slot = record(item);
    const runtimeId = str(slot?.runtimeId);
    if (!slot || !isGraphLaneKey(slot.key) || !runtimeId) return [];
    return [{
      key: slot.key,
      label: clampText(slot.label, GRAPH_LIMITS.label) ?? slot.key,
      runtimeId,
      runtimeLabel: clampText(slot.runtimeLabel, GRAPH_LIMITS.label) ?? clampText(runtimeId, GRAPH_LIMITS.label) ?? runtimeId,
      modelLabel: clampText(slot.modelLabel, GRAPH_LIMITS.label) ?? 'Default model',
    }];
  }).slice(0, GRAPH_LIMITS.lanes);
  const draft: MultiModelGraphPresetDraftView = {
    revision: raw.revision as number,
    status: raw.status as GraphPresetDraftStatus,
    name,
    title: clampText(raw.title, GRAPH_LIMITS.title) ?? name,
    whenToUse: clampText(raw.whenToUse, GRAPH_LIMITS.presetWhenToUse) ?? '',
    args,
    slots,
  };
  if (count(raw.overwrites)) draft.overwrites = raw.overwrites as number;
  const answered = (Array.isArray(raw.answered) ? raw.answered : []).flatMap((item): GraphPresetDraftAnswer[] => {
    const answer = record(item);
    const answerName = clampText(answer?.name, GRAPH_LIMITS.presetName);
    if (!answer || !answerName || !count(answer.revision) || (answer.status !== 'saved' && answer.status !== 'discarded')) return [];
    return [{
      revision: answer.revision as number,
      status: answer.status,
      name: answerName,
      title: clampText(answer.title, GRAPH_LIMITS.title) ?? answerName,
      ...(answer.status === 'saved' && count(answer.presetRevision) ? { presetRevision: answer.presetRevision as number } : {}),
    }];
  }).slice(-GRAPH_LIMITS.presetAnswers);
  if (answered.length > 0) draft.answered = answered;
  return draft;
}

function parseGraphView(raw: Record<string, unknown>): MultiModelGraphView | null {
  const callerNodeId = str(raw.callerNodeId);
  if (!PHASES.has(raw.phase as GraphPhase) || !callerNodeId || !Array.isArray(raw.lanes) || !Array.isArray(raw.steps)) return null;
  const lanes = new Map<string, MultiModelGraphLaneView>();
  for (const item of raw.lanes) {
    const lane = parseLane(item);
    if (lane && !lanes.has(lane.key) && lanes.size < GRAPH_LIMITS.lanes) lanes.set(lane.key, lane);
  }
  const steps: MultiModelGraphStepView[] = [];
  for (const item of raw.steps) {
    const step = parseStep(item, lanes);
    if (step && !steps.some((other) => other.id === step.id) && steps.length < GRAPH_LIMITS.steps) steps.push(step);
  }
  const budget = record(raw.budget);
  const view: MultiModelGraphView = {
    version: 2,
    phase: raw.phase as GraphPhase,
    title: clampText(raw.title, GRAPH_LIMITS.title) ?? 'Workflow',
    taskPreview: clampText(raw.taskPreview, GRAPH_LIMITS.taskPreview) ?? '',
    planRevision: count(raw.planRevision) || 1,
    callerNodeId,
    callerMessageId: strOrNull(raw.callerMessageId),
    autonomyChoices: Array.isArray(raw.autonomyChoices) ? [...new Set(raw.autonomyChoices.filter(isChatPermissionChoice))] : [],
    budget: { limitTokens: num(budget?.limitTokens) ?? null, usedTokens: num(budget?.usedTokens) ?? 0 },
    lanes: [...lanes.values()],
    steps,
    finish: parseFinish(raw.finish),
  };
  const unknownSteps = ids(budget?.unknownSteps, GRAPH_LIMITS.steps);
  if (unknownSteps.length > 0) view.budget.unknownSteps = unknownSteps;
  if (raw.pauseReason === 'budget') view.pauseReason = 'budget';
  if (raw.pauseRequested === true) view.pauseRequested = true;
  const preset = record(raw.presetRef);
  const presetName = clampText(preset?.name, GRAPH_LIMITS.presetName);
  if (presetName && count(preset?.revision)) view.presetRef = { name: presetName, revision: preset!.revision as number };
  if (isChatPermissionChoice(raw.autonomy)) view.autonomy = raw.autonomy;
  if (num(raw.startedAt) !== undefined) view.startedAt = num(raw.startedAt);
  if (str(raw.lastMessageId)) view.lastMessageId = str(raw.lastMessageId);
  if (raw.settling === true) view.settling = true;
  const presetDraft = parsePresetDraftView(raw.presetDraft);
  if (presetDraft) view.presetDraft = presetDraft;
  return view;
}

/**
 * Validate an untrusted `multiModelGraph` field: a version 2 view, every field
 * whitelisted and clamped; a stub for a higher version; null when unusable.
 */
export function parseMultiModelGraphField(value: unknown): MultiModelGraphView | MultiModelGraphStub | null {
  const raw = record(value);
  if (!raw) return null;
  if (raw.version === 2) return parseGraphView(raw);
  if (!Number.isSafeInteger(raw.version) || (raw.version as number) < 2) return null;
  return {
    version: raw.version as number,
    phase: clampText(raw.phase, STUB_PHASE_MAX) ?? '',
    title: clampText(raw.title, GRAPH_LIMITS.title) ?? 'Workflow',
    unsupported: true,
  };
}

/**
 * One trimming pass of boundWorkflowRun: prompt previews, errors and notices
 * clamped to `max` (with 0, prompt previews become '' and the rest is
 * dropped). Labels, statuses, ids and segments stay whole.
 */
export function trimGraphView(view: MultiModelGraphView, max: number): MultiModelGraphView {
  const cut = (value: string | undefined) => (max === 0 || value === undefined ? undefined : clampText(value, max));
  const steps = view.steps.map((step) => {
    const out: MultiModelGraphStepView = { ...step, promptPreview: cut(step.promptPreview) ?? '' };
    for (const key of ['error', 'notice'] as const) {
      const text = cut(step[key]);
      if (text === undefined) delete out[key];
      else out[key] = text;
    }
    return out;
  });
  const finish: MultiModelGraphFinishView = { ...view.finish };
  const error = cut(view.finish.error);
  if (error === undefined) delete finish.error;
  else finish.error = error;
  return { ...view, steps, finish };
}

// ---- Merging a view step with its node ----------------------------------

/**
 * What a step's workflow node adds to its view step. WorkflowNodeDto
 * satisfies it, and the fields it lacks are optional here.
 */
export interface GraphStepNode {
  id: string;
  prompt?: string;
  result?: string;
  error?: string;
  currentTool?: string;
  statusMessage?: string;
  toolCount?: number;
  usage?: { totalTokens?: number; credits?: number };
  startedAt?: number;
  endedAt?: number;
  attempt?: number;
  blockedBy?: BlockedBy;
  errorKind?: ErrorKind;
  /** Closed stretches only; the open one began at activeSince. */
  activeMs?: number;
  activeSince?: number;
  waitingMs?: number;
  waitingSince?: number;
  queuedAt?: number;
  stalledSince?: number;
  lastEventAt?: number;
  inputs?: GraphInputReceipt[];
  attemptsCount?: number;
}

function definedOnly<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

/** Time in a step's closed stretches plus the open one's up to `now`. */
function elapsed(closed: number | undefined, since: number | undefined, now: number): number {
  return (closed ?? 0) + (since !== undefined ? Math.max(0, now - since) : 0);
}

/**
 * A step's record from the run's view and the step's node (id = stepId), its
 * active and waiting time counted to `now`; null for a stub, an unknown step
 * or no view.
 */
export function stepRecordOf(
  run: { multiModelGraph?: MultiModelGraphView | MultiModelGraphStub; nodes: readonly GraphStepNode[] },
  stepId: string,
  now: number = Date.now(),
): StepRecord | null {
  const view = run.multiModelGraph;
  if (!view || 'unsupported' in view) return null;
  const step = view.steps.find((candidate) => candidate.id === stepId);
  const lane = step && view.lanes.find((candidate) => candidate.key === step.lane);
  if (!step || !lane) return null;
  const node = run.nodes.find((candidate) => candidate.id === stepId);
  const usage = node?.usage;
  return definedOnly<StepRecord>({
    stepId,
    lane: lane.key,
    laneLabel: lane.label,
    label: step.label,
    wave: step.wave,
    needsYouRank: step.needsYouRank,
    status: step.status,
    blockedBy: node?.blockedBy,
    runtimeId: lane.runtimeId,
    providerId: lane.providerId,
    modelId: lane.modelId,
    effort: lane.effort,
    runtimeLabel: lane.runtimeLabel,
    modelLabel: lane.modelLabel,
    access: step.access,
    context: step.context,
    inputs: step.inputs,
    minInputs: step.minInputs,
    inputsReceived: node?.inputs ?? [],
    prompt: node?.prompt ?? (step.promptPreview || undefined),
    output: node?.result,
    childNodeId: lane.childNodeId,
    turnId: step.turnId,
    currentTool: node?.currentTool,
    statusMessage: node?.statusMessage,
    toolCount: node?.toolCount,
    activeMs: elapsed(node?.activeMs, node?.activeSince, now),
    waitingMs: elapsed(node?.waitingMs, node?.waitingSince, now),
    queuedAt: node?.queuedAt,
    startedAt: step.startedAt ?? node?.startedAt,
    endedAt: step.endedAt ?? node?.endedAt,
    lastEventAt: node?.lastEventAt,
    stalledSince: node?.stalledSince,
    segments: step.segments,
    errorKind: node?.errorKind ?? step.errorKind,
    error: node?.error ?? step.error,
    notice: step.notice,
    tokens: usage && (usage.totalTokens !== undefined || usage.credits !== undefined)
      ? definedOnly<GraphTokens>({ total: usage.totalTokens, credits: usage.credits })
      : undefined,
    attempt: step.attempt ?? node?.attempt ?? 0,
    attemptsCount: node?.attemptsCount ?? 0,
    skippedByUser: step.skippedByUser,
  });
}
