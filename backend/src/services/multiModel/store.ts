/**
 * Storage for multi-model runs (migration 0067): one multi_model_runs row per
 * run with its plan and state, one multi_model_turns row per turn the run
 * requested, and the server-owned branch markers on nodes. The orchestrator
 * (services/multiModel/orchestrator.ts) owns every transition; this module
 * only reads and writes.
 *
 * plan_json and state_json are whitelisted on read like parseWorkflowRunDto:
 * a row that does not parse is logged and skipped. Their `version` says the
 * shape: 1 a multi-model plan, 2 a workflow plan (plan v2), which reuses the
 * same columns without a migration: a paused v2 run is status 'running' with
 * state.phase 'paused'; its step turns are role 'answer' with thread_key =
 * the step's id and round 0, its finish role 'synthesis' with no thread key.
 * Only the run's own version says how to read a role.
 */
import {
  GRAPH_ERROR_KINDS,
  GRAPH_LIMITS,
  GRAPH_PHASES,
  isChatPermissionMode,
  MULTI_MODEL_PHASES,
  MULTI_MODEL_STEP_STATUSES,
  MULTI_MODEL_SYNTHESIS_STATUSES,
  usageSummaryTotalTokens,
  validatePresetBody,
  type ChatStreamPayloads,
  type ErrorKind,
  type GraphInputReceipt,
  type GraphPhase,
  type GraphPresetDraftAnswer,
  type GraphSegment,
  type GraphSegmentKind,
  type GraphTokens,
  type MultiModelContext,
  type MultiModelPhase,
  type MultiModelStepStatus,
  type MultiModelSynthesisStatus,
  type PlanV2,
} from 'michi-shared';
import { getDb } from '../db';
import { log } from '../logger';
import { parseStoredPlanV2 } from './graph/graphPlan';
import type {
  MultiModelAddendumState,
  MultiModelPlan,
  MultiModelRunState,
  MultiModelStepState,
  MultiModelSynthesisState,
  MultiModelThreadPlan,
  MultiModelThreadState,
  PresetDraftState,
  RunStateV2,
  StepStateV2,
} from './types';

interface RunRecordBase {
  id: string;
  nativeId: string;
  ownerUserId: string;
  workspaceId: string;
  callerNodeId: string;
  callerTurnId: string | null;
  callerMessageId: string | null;
  askMessageId: string | null;
  status: MultiModelPhase;
  revision: number;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
  updatedAt: number;
}

/** A multi-model plan's run (version 1). */
export interface MultiModelRunRecord extends RunRecordBase {
  plan: MultiModelPlan;
  state: MultiModelRunState;
}

/** A workflow plan's run (version 2). */
export interface GraphRunRecord extends RunRecordBase {
  plan: PlanV2;
  state: RunStateV2;
}

export type AnyRunRecord = MultiModelRunRecord | GraphRunRecord;

export function isGraphRun(record: AnyRunRecord | undefined | null): record is GraphRunRecord {
  return record?.plan.version === 2;
}

export type MultiModelTurnRole = 'answer' | 'review' | 'synthesis' | 'addendum';
export type MultiModelTurnOutcome = 'completed' | 'failed' | 'cancelled' | 'stopped' | 'interrupted' | 'withdrawn';

export interface MultiModelTurnRecord {
  turnId: string;
  runId: string;
  nodeId: string;
  threadKey: string | null;
  role: MultiModelTurnRole;
  round: number;
  attempt: number;
  outcome: MultiModelTurnOutcome | null;
  error: string | null;
  createdAt: number;
  endedAt: number | null;
}

export interface MultiModelStore {
  insertRun(record: Omit<AnyRunRecord, 'revision' | 'updatedAt'>, at: number): void;
  /** Owner-scoped: null for another owner's run. */
  getRun(ownerUserId: string, runId: string): AnyRunRecord | null;
  /** Unscoped, a multi-model (v1) run only: null for a workflow plan's. */
  getRunById(runId: string): MultiModelRunRecord | null;
  /** Unscoped, either version: the orchestrator's transitions and recovery. */
  getAnyRunById(runId: string): AnyRunRecord | null;
  /**
   * UPDATE … WHERE id = ? AND revision = ?; false when another write won.
   * Bumps revision and updated_at, in the row and on `record`.
   */
  saveRun(record: AnyRunRecord, expectedRevision: number, at: number): boolean;
  /** status IN ('proposed', 'running'): a paused workflow plan too. */
  listOpenRuns(): AnyRunRecord[];
  /** The caller's runs in these statuses, newest first. */
  listRunsForCaller(callerNodeId: string, statuses: readonly MultiModelPhase[]): AnyRunRecord[];
  /** INSERT OR IGNORE: recording the same turn id again keeps the first row. */
  recordTurn(turn: Omit<MultiModelTurnRecord, 'outcome' | 'error' | 'endedAt'>): void;
  /** Settles an open turn; a turn that already has an outcome keeps it. */
  settleTurn(turnId: string, outcome: MultiModelTurnOutcome, error: string | null, at: number): void;
  turn(turnId: string): MultiModelTurnRecord | null;
  /** outcome IS NULL. */
  openTurns(runId: string): MultiModelTurnRecord[];
  /** Every turn the run recorded, settled or not: a workflow plan's turn budget counts them. */
  countTurns(runId: string): number;
  /** A workflow step's turns (thread_key = stepId), oldest first. */
  turnsOfStep(runId: string, stepId: string): MultiModelTurnRecord[];
  /** The workflow step a turn ran, and its lane; null for any other turn. */
  stepTurn(turnId: string): { runId: string; stepId: string; laneKey: string } | null;
  /** Child markers, written in the same tick as the node insert. */
  markChild(nodeId: string, runId: string, fresh: boolean): void;
  /** nodes.multi_model_run_id of a node (null for ordinary chats). */
  runOfNode(nodeId: string): string | null;
  /** The runs with a branch in the tree. */
  runsInTree(treeId: string): string[];
  /** The nearest node on the parent_node_id chain (the node itself first, at most 32 hops, same workspace)
   *  that has multi_model_run_id; null when none. One-level enforcement (propose). */
  runOfNodeOrAncestor(nodeId: string): string | null;
  /** Every node carrying multi_model_run_id = runId (idx_nodes_multi_model_run), for recovery's orphan check. */
  childNodesOfRun(runId: string): Array<{ nodeId: string; deleted: boolean }>;
  /** Whether any multi_model_turns row exists for this node and run (a child that got a turn). */
  hasTurnOnNode(runId: string, nodeId: string): boolean;
  /** The assistant message the turn's durable receipt (turns.assistant_message_id) names: its id, content and usage. */
  readAnswer(nodeId: string, turnId: string): { messageId: string; content: string; totalTokens?: number } | null;
  /** readAnswer with the message's whole usage summary (tokens in and out, credits) instead of its total. */
  readStepAnswer(nodeId: string, turnId: string): { messageId: string; content: string; usageSummary?: UsageSummary } | null;
  /** turns.user_message_id of the caller's turn; else the latest caller message created before that turn began. */
  askMessageIdFor(callerNodeId: string, callerTurnId: string | null): string | null;
}

/** Ancestor hops runOfNodeOrAncestor walks past the node itself. */
const ANCESTOR_HOPS = 32;

// Unlike the wire parser (shared parseMultiModelRunView), a stored value outside these makes the run unreadable.
const PHASES: ReadonlySet<MultiModelPhase> = new Set(MULTI_MODEL_PHASES);
const STEP_STATUSES: ReadonlySet<MultiModelStepStatus> = new Set(MULTI_MODEL_STEP_STATUSES);
const SYNTHESIS_STATUSES: ReadonlySet<MultiModelSynthesisStatus> = new Set(MULTI_MODEL_SYNTHESIS_STATUSES);
const TURN_ROLES = new Set<MultiModelTurnRole>(['answer', 'review', 'synthesis', 'addendum']);
const TURN_OUTCOMES = new Set<MultiModelTurnOutcome>(['completed', 'failed', 'cancelled', 'stopped', 'interrupted', 'withdrawn']);

// ---- plan_json / state_json whitelists -----------------------------------

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function strOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function numOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function count(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

function context(value: unknown): MultiModelContext {
  return value === 'fork' ? 'fork' : 'fresh';
}

function reviewRounds(value: unknown): 0 | 1 | 2 {
  return value === 1 || value === 2 ? value : 0;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length > 0) : [];
}

function parseThreadPlan(value: unknown): MultiModelThreadPlan | null {
  const raw = record(value);
  if (!raw || typeof raw.key !== 'string' || !raw.key || typeof raw.runtimeId !== 'string' || !raw.runtimeId) return null;
  return {
    key: raw.key,
    runtimeId: raw.runtimeId,
    providerId: strOrNull(raw.providerId),
    modelId: strOrNull(raw.modelId),
    reasoning: strOrNull(raw.reasoning),
    runtimeLabel: strOrNull(raw.runtimeLabel) ?? raw.runtimeId,
    modelLabel: strOrNull(raw.modelLabel) ?? 'Default model',
    context: context(raw.context),
    prompt: strOrNull(raw.prompt) ?? '',
    removed: raw.removed === true,
    addedByUser: raw.addedByUser === true,
  };
}

function parsePlan(value: unknown): MultiModelPlan | null {
  const raw = record(value);
  const caller = record(raw?.caller);
  if (!raw || raw.version !== 1 || !Array.isArray(raw.threads) || !caller) return null;
  const threads = raw.threads.map(parseThreadPlan);
  if (threads.some((thread) => thread === null)) return null;
  return {
    version: 1,
    title: strOrNull(raw.title) ?? '',
    askPreview: strOrNull(raw.askPreview) ?? '',
    reviewRounds: reviewRounds(raw.reviewRounds),
    sharedPrompt: strOrNull(raw.sharedPrompt) ?? '',
    sharedContext: context(raw.sharedContext),
    threads: threads as MultiModelThreadPlan[],
    nextAddedKey: count(raw.nextAddedKey, 1),
    caller: {
      runtimeId: strOrNull(caller.runtimeId) ?? '',
      runtimeLabel: strOrNull(caller.runtimeLabel) ?? '',
      modelLabel: strOrNull(caller.modelLabel) ?? '',
    },
  };
}

function parseStepState(value: unknown): MultiModelStepState | null {
  const raw = record(value);
  if (!raw || !STEP_STATUSES.has(raw.status as MultiModelStepStatus)) return null;
  return {
    status: raw.status as MultiModelStepStatus,
    turnId: strOrNull(raw.turnId),
    attempt: count(raw.attempt, 0),
    startedAt: numOrNull(raw.startedAt),
    endedAt: numOrNull(raw.endedAt),
    summary: strOrNull(raw.summary),
    excerpt: strOrNull(raw.excerpt),
    error: strOrNull(raw.error),
    totalTokens: numOrNull(raw.totalTokens),
    notice: strOrNull(raw.notice),
  };
}

function parseThreadState(key: string, value: unknown): MultiModelThreadState | null {
  const raw = record(value);
  if (!raw || !Array.isArray(raw.steps)) return null;
  const steps = raw.steps.map(parseStepState);
  if (steps.some((step) => step === null)) return null;
  return {
    key,
    childNodeId: strOrNull(raw.childNodeId),
    previousChildNodeIds: strings(raw.previousChildNodeIds),
    generation: count(raw.generation, 0),
    steps: steps as MultiModelStepState[],
    stopRequested: raw.stopRequested === true,
    late: raw.late === true,
    addendumTurnId: strOrNull(raw.addendumTurnId),
  };
}

function parseSynthesisState(value: unknown): MultiModelSynthesisState | null {
  const raw = record(value);
  if (!raw || !SYNTHESIS_STATUSES.has(raw.status as MultiModelSynthesisStatus)) return null;
  return {
    status: raw.status as MultiModelSynthesisStatus,
    turnId: strOrNull(raw.turnId),
    attempt: count(raw.attempt, 0),
    startedAt: numOrNull(raw.startedAt),
    endedAt: numOrNull(raw.endedAt),
    summary: strOrNull(raw.summary),
    error: strOrNull(raw.error),
    messageId: strOrNull(raw.messageId),
    totalTokens: numOrNull(raw.totalTokens),
  };
}

function parseAddendum(value: unknown): MultiModelAddendumState | null {
  const raw = record(value);
  if (!raw || typeof raw.turnId !== 'string' || !raw.turnId || !SYNTHESIS_STATUSES.has(raw.status as MultiModelSynthesisStatus)) return null;
  return {
    turnId: raw.turnId,
    keys: strings(raw.keys),
    status: raw.status as MultiModelSynthesisStatus,
    attempt: count(raw.attempt, 1),
    error: strOrNull(raw.error),
    messageId: strOrNull(raw.messageId),
  };
}

function parseState(value: unknown): MultiModelRunState | null {
  const raw = record(value);
  const rawThreads = record(raw?.threads);
  const synthesis = parseSynthesisState(raw?.synthesis);
  if (!raw || raw.version !== 1 || !rawThreads || !synthesis || !Array.isArray(raw.addenda)) return null;
  const threads: Record<string, MultiModelThreadState> = {};
  for (const [key, item] of Object.entries(rawThreads)) {
    const thread = parseThreadState(key, item);
    if (!thread) return null;
    threads[key] = thread;
  }
  const addenda = raw.addenda.map(parseAddendum);
  if (addenda.some((addendum) => addendum === null)) return null;
  return {
    version: 1,
    currentStep: count(raw.currentStep, 0),
    permissionMode: isChatPermissionMode(raw.permissionMode) ? raw.permissionMode : 'ask',
    approveForMe: raw.approveForMe === true,
    threads,
    synthesis,
    addenda: addenda as MultiModelAddendumState[],
    cancelRequested: raw.cancelRequested === true,
    statusDetail: strOrNull(raw.statusDetail),
  };
}

// ---- plan v2 state ---------------------------------------------------------

const GRAPH_PHASE_SET: ReadonlySet<GraphPhase> = new Set(GRAPH_PHASES);
const ERROR_KIND_SET: ReadonlySet<ErrorKind> = new Set(GRAPH_ERROR_KINDS);
const SEGMENT_KINDS: ReadonlySet<GraphSegmentKind> = new Set(['queued', 'active', 'approval', 'question', 'admission', 'paused']);

/** The value without its undefined fields, as the state was written. */
function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function num(value: unknown): number | undefined {
  return numOrNull(value) ?? undefined;
}

export type UsageSummary = ChatStreamPayloads['usage_summary'];

/** The numbers of a stored usage_summary, nothing else. */
function parseUsageSummary(value: unknown): UsageSummary | undefined {
  const raw = record(value);
  if (!raw) return undefined;
  const charge = record(raw.charge);
  const summary = defined<UsageSummary>({
    totalTokens: num(raw.totalTokens),
    inputTokens: num(raw.inputTokens),
    cachedInputTokens: num(raw.cachedInputTokens),
    outputTokens: num(raw.outputTokens),
    reasoningOutputTokens: num(raw.reasoningOutputTokens),
    totalCredits: num(raw.totalCredits),
    charge: charge && num(charge.amount) !== undefined && (charge.unit === 'USD' || charge.unit === 'credits')
      ? { amount: charge.amount as number, unit: charge.unit, provenance: (str(charge.provenance) ?? 'unknown') as NonNullable<UsageSummary['charge']>['provenance'] }
      : undefined,
  });
  return Object.keys(summary).length > 0 ? summary : undefined;
}

/** Usage as a step reports it, from a usage_summary (a frame's, or the one on the step's answer); credits as Kiro charges them. */
export function usageTokensOf(summary: UsageSummary | undefined): GraphTokens | undefined {
  if (!summary) return undefined;
  const tokens = defined<GraphTokens>({
    total: usageSummaryTotalTokens(summary),
    input: num(summary.inputTokens),
    output: num(summary.outputTokens),
    credits: summary.charge?.unit === 'credits' ? summary.charge.amount : num(summary.totalCredits),
  });
  return Object.keys(tokens).length > 0 ? tokens : undefined;
}

function parseTokens(value: unknown): GraphTokens | undefined {
  const raw = record(value);
  if (!raw) return undefined;
  const tokens = defined<GraphTokens>({ total: num(raw.total), input: num(raw.input), output: num(raw.output), credits: num(raw.credits) });
  return Object.keys(tokens).length > 0 ? tokens : undefined;
}

function errorKind(value: unknown): ErrorKind | undefined {
  return ERROR_KIND_SET.has(value as ErrorKind) ? value as ErrorKind : undefined;
}

function parseSegments(value: unknown): GraphSegment[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): GraphSegment[] => {
    const raw = record(item);
    const from = num(raw?.from);
    if (!raw || from === undefined || !SEGMENT_KINDS.has(raw.k as GraphSegmentKind)) return [];
    return [defined<GraphSegment>({ k: raw.k as GraphSegmentKind, from, to: num(raw.to) })];
  }).slice(-GRAPH_LIMITS.segments);
}

function parseReceipt(value: unknown): GraphInputReceipt[] {
  const raw = record(value);
  if (!raw || typeof raw.stepId !== 'string' || (raw.status !== 'used' && raw.status !== 'late' && raw.status !== 'missing')) return [];
  return [defined<GraphInputReceipt>({
    stepId: raw.stepId, chars: count(raw.chars, 0), truncated: raw.truncated === true, status: raw.status, reason: str(raw.reason),
  })];
}

function parseAttempt(value: unknown): StepStateV2['attempts'] {
  const raw = record(value);
  if (!raw || typeof raw.turnId !== 'string' || typeof raw.outcome !== 'string') return [];
  return [defined<StepStateV2['attempts'][number]>({
    attempt: count(raw.attempt, 0), turnId: raw.turnId, outcome: raw.outcome, errorKind: errorKind(raw.errorKind), error: str(raw.error),
    startedAt: num(raw.startedAt), endedAt: num(raw.endedAt), tokens: parseTokens(raw.tokens),
  })];
}

function parseWaitingReason(value: unknown): StepStateV2['waitingReason'] {
  const raw = record(value);
  if (raw?.kind === 'question') return { kind: 'question' };
  if (raw?.kind === 'approval' && typeof raw.title === 'string' && typeof raw.approvalId === 'string') {
    return { kind: 'approval', title: raw.title, approvalId: raw.approvalId };
  }
  return undefined;
}

function parseStepStateV2(value: unknown): StepStateV2 | null {
  const raw = record(value);
  if (!raw || !STEP_STATUSES.has(raw.status as MultiModelStepStatus)) return null;
  return defined<StepStateV2>({
    status: raw.status as MultiModelStepStatus,
    turnId: str(raw.turnId),
    attempt: count(raw.attempt, 0),
    attempts: Array.isArray(raw.attempts) ? raw.attempts.flatMap(parseAttempt).slice(-GRAPH_LIMITS.attempts) : [],
    queuedAt: num(raw.queuedAt),
    startedAt: num(raw.startedAt),
    endedAt: num(raw.endedAt),
    activeMs: num(raw.activeMs) ?? 0,
    activeSince: num(raw.activeSince),
    waitingMs: num(raw.waitingMs) ?? 0,
    waitingSince: num(raw.waitingSince),
    waitingReason: parseWaitingReason(raw.waitingReason),
    quorumReachedAt: num(raw.quorumReachedAt),
    inputsReceived: Array.isArray(raw.inputsReceived) ? raw.inputsReceived.flatMap(parseReceipt).slice(0, GRAPH_LIMITS.inputs) : undefined,
    nonce: str(raw.nonce),
    excerpt: str(raw.excerpt),
    error: str(raw.error),
    errorKind: errorKind(raw.errorKind),
    tokens: parseTokens(raw.tokens),
    notice: str(raw.notice),
    skippedByUser: raw.skippedByUser === true ? true : undefined,
    segments: parseSegments(raw.segments),
  });
}

function parseAutonomy(value: unknown): RunStateV2['autonomy'] | null | undefined {
  if (value === undefined) return undefined;
  const raw = record(value);
  if (!raw || !isChatPermissionMode(raw.mode) || !Array.isArray(raw.restore)) return null;
  const restore: NonNullable<RunStateV2['autonomy']>['restore'] = [];
  for (const item of raw.restore) {
    const entry = record(item);
    const prior = record(entry?.prior);
    const seeded = record(entry?.seeded);
    if (!entry || typeof entry.nodeId !== 'string' || !prior || !seeded || typeof seeded.mode !== 'string') return null;
    restore.push(defined({
      nodeId: entry.nodeId,
      prior: { mode: strOrNull(prior.mode), approveForMe: prior.approveForMe === true },
      seeded: { mode: seeded.mode, approveForMe: seeded.approveForMe === true },
      created: entry.created === true,
      done: entry.done === true ? true : undefined,
    }));
  }
  return { mode: raw.mode, approveForMe: raw.approveForMe === true, confirmedAt: num(raw.confirmedAt) ?? 0, restore };
}

/** A run's preset draft; undefined when absent or unreadable, which leaves the run readable without it. */
function parseDraftAnswer(value: unknown): GraphPresetDraftAnswer[] {
  const raw = record(value);
  if (!raw || count(raw.revision, 0) < 1 || (raw.status !== 'saved' && raw.status !== 'discarded')
    || typeof raw.name !== 'string' || typeof raw.title !== 'string') return [];
  const presetRevision = count(raw.presetRevision, 0);
  return [defined<GraphPresetDraftAnswer>({
    revision: raw.revision as number, status: raw.status, name: raw.name, title: raw.title, presetRevision: presetRevision >= 1 ? presetRevision : undefined,
  })];
}

function parsePresetDraft(value: unknown): PresetDraftState | undefined {
  const raw = record(value);
  const preset = raw ? validatePresetBody(raw.preset) : null;
  const labels = record(raw?.slotLabels);
  const overwrites = record(raw?.overwrites);
  if (!raw || !preset?.ok || count(raw.revision, 0) < 1 || (raw.status !== 'proposed' && raw.status !== 'saved' && raw.status !== 'discarded')) return undefined;
  const slotLabels: PresetDraftState['slotLabels'] = {};
  for (const [key, item] of Object.entries(labels ?? {})) {
    const entry = record(item);
    if (typeof entry?.runtimeLabel === 'string' && typeof entry.modelLabel === 'string') slotLabels[key] = { runtimeLabel: entry.runtimeLabel, modelLabel: entry.modelLabel };
  }
  return defined<PresetDraftState>({
    revision: raw.revision as number,
    status: raw.status,
    preset: preset.preset,
    overwrites: overwrites && count(overwrites.revision, 0) >= 1
      ? { workspaceId: str(overwrites.workspaceId) ?? null, revision: overwrites.revision as number } : undefined,
    slotLabels,
    answered: Array.isArray(raw.answered) ? raw.answered.flatMap(parseDraftAnswer).slice(-GRAPH_LIMITS.presetAnswers) : undefined,
  });
}

function parseStateV2(raw: Record<string, unknown>): RunStateV2 | null {
  const budget = record(raw.budget);
  const rawLanes = record(raw.lanes);
  const rawSteps = record(raw.steps);
  const finish = record(raw.finish);
  const autonomy = parseAutonomy(raw.autonomy);
  if (!GRAPH_PHASE_SET.has(raw.phase as GraphPhase) || !budget || !rawLanes || !rawSteps || !finish || autonomy === null
    || !STEP_STATUSES.has(finish.status as MultiModelStepStatus)) return null;
  const lanes: RunStateV2['lanes'] = {};
  for (const [key, item] of Object.entries(rawLanes)) {
    const lane = record(item);
    if (!lane) return null;
    lanes[key] = defined({ childNodeId: str(lane.childNodeId), generation: count(lane.generation, 0), previousChildNodeIds: strings(lane.previousChildNodeIds) });
  }
  const steps: RunStateV2['steps'] = {};
  for (const [stepId, item] of Object.entries(rawSteps)) {
    const step = parseStepStateV2(item);
    if (!step) return null;
    steps[stepId] = step;
  }
  return defined<RunStateV2>({
    version: 2,
    phase: raw.phase as GraphPhase,
    pauseReason: raw.pauseReason === 'budget' ? 'budget' : undefined,
    pauseRequested: raw.pauseRequested === true ? true : undefined,
    autonomy,
    budget: {
      limitTokens: numOrNull(budget.limitTokens),
      usedTokens: num(budget.usedTokens) ?? 0,
      extensions: count(budget.extensions, 0),
      unknownSteps: strings(budget.unknownSteps),
    },
    lanes,
    steps,
    finish: defined<RunStateV2['finish']>({
      status: finish.status as MultiModelStepStatus,
      turnId: str(finish.turnId),
      attempt: count(finish.attempt, 0),
      startedAt: num(finish.startedAt),
      endedAt: num(finish.endedAt),
      error: str(finish.error),
      nonce: str(finish.nonce),
    }),
    cancelRequested: raw.cancelRequested === true ? true : undefined,
    statusDetail: str(raw.statusDetail),
    presetDraft: parsePresetDraft(raw.presetDraft),
  });
}

/** plan_json and state_json of one version; null when they do not parse or their versions differ. */
function parseRun(planValue: unknown, stateValue: unknown): Pick<MultiModelRunRecord, 'plan' | 'state'> | Pick<GraphRunRecord, 'plan' | 'state'> | null {
  const state = record(stateValue);
  if (record(planValue)?.version === 2) {
    const plan = parseStoredPlanV2(planValue);
    const graphState = state?.version === 2 ? parseStateV2(state) : null;
    return plan && graphState ? { plan, state: graphState } : null;
  }
  const plan = parsePlan(planValue);
  const v1State = parseState(stateValue);
  return plan && v1State ? { plan, state: v1State } : null;
}

// ---- Rows ------------------------------------------------------------------

interface RunRow {
  id: string;
  native_id: string;
  owner_user_id: string;
  workspace_id: string;
  caller_node_id: string;
  caller_turn_id: string | null;
  caller_message_id: string | null;
  ask_message_id: string | null;
  status: string;
  plan_json: string;
  state_json: string;
  revision: number;
  created_at: number;
  started_at: number | null;
  ended_at: number | null;
  updated_at: number;
}

interface TurnRow {
  turn_id: string;
  run_id: string;
  node_id: string;
  thread_key: string | null;
  role: string;
  round: number;
  attempt: number;
  outcome: string | null;
  error: string | null;
  created_at: number;
  ended_at: number | null;
}

function toRunRecord(row: RunRow | undefined): AnyRunRecord | null {
  if (!row) return null;
  let parsed: ReturnType<typeof parseRun> = null;
  try {
    parsed = parseRun(JSON.parse(row.plan_json), JSON.parse(row.state_json));
  } catch { /* logged below */ }
  if (!parsed || !PHASES.has(row.status as MultiModelPhase)) {
    log.warn('chat', 'multi-model run is unreadable; skipped', { runId: row.id, status: row.status });
    return null;
  }
  return {
    id: row.id,
    nativeId: row.native_id,
    ownerUserId: row.owner_user_id,
    workspaceId: row.workspace_id,
    callerNodeId: row.caller_node_id,
    callerTurnId: row.caller_turn_id,
    callerMessageId: row.caller_message_id,
    askMessageId: row.ask_message_id,
    status: row.status as MultiModelPhase,
    ...parsed,
    revision: row.revision,
    createdAt: row.created_at,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    updatedAt: row.updated_at,
  } as AnyRunRecord;
}

function toRunRecords(rows: RunRow[]): AnyRunRecord[] {
  return rows.flatMap((row) => { const run = toRunRecord(row); return run ? [run] : []; });
}

function toTurnRecord(row: TurnRow | undefined): MultiModelTurnRecord | null {
  if (!row || !TURN_ROLES.has(row.role as MultiModelTurnRole)) return null;
  return {
    turnId: row.turn_id,
    runId: row.run_id,
    nodeId: row.node_id,
    threadKey: row.thread_key,
    role: row.role as MultiModelTurnRole,
    round: row.round,
    attempt: row.attempt,
    outcome: TURN_OUTCOMES.has(row.outcome as MultiModelTurnOutcome) ? row.outcome as MultiModelTurnOutcome : null,
    error: row.error,
    createdAt: row.created_at,
    endedAt: row.ended_at,
  };
}

function usageSummaryOf(metadata: string | null): unknown {
  if (!metadata) return undefined;
  try {
    return (JSON.parse(metadata) as { usageSummary?: unknown } | null)?.usageSummary;
  } catch {
    return undefined;
  }
}

export class SqliteMultiModelStore implements MultiModelStore {
  insertRun(run: Omit<AnyRunRecord, 'revision' | 'updatedAt'>, at: number): void {
    getDb().prepare(`INSERT INTO multi_model_runs (id, native_id, owner_user_id, workspace_id, caller_node_id, caller_turn_id,
        caller_message_id, ask_message_id, status, plan_json, state_json, revision, created_at, started_at, ended_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`).run(
      run.id, run.nativeId, run.ownerUserId, run.workspaceId, run.callerNodeId, run.callerTurnId,
      run.callerMessageId, run.askMessageId, run.status, JSON.stringify(run.plan), JSON.stringify(run.state),
      run.createdAt, run.startedAt, run.endedAt, at,
    );
  }

  getRun(ownerUserId: string, runId: string): AnyRunRecord | null {
    return toRunRecord(getDb().prepare('SELECT * FROM multi_model_runs WHERE id = ? AND owner_user_id = ?')
      .get(runId, ownerUserId) as RunRow | undefined);
  }

  getRunById(runId: string): MultiModelRunRecord | null {
    const run = this.getAnyRunById(runId);
    return run && !isGraphRun(run) ? run : null;
  }

  getAnyRunById(runId: string): AnyRunRecord | null {
    return toRunRecord(getDb().prepare('SELECT * FROM multi_model_runs WHERE id = ?').get(runId) as RunRow | undefined);
  }

  saveRun(run: AnyRunRecord, expectedRevision: number, at: number): boolean {
    const saved = getDb().prepare(`UPDATE multi_model_runs
      SET caller_turn_id = ?, caller_message_id = ?, ask_message_id = ?, status = ?, plan_json = ?, state_json = ?,
          started_at = ?, ended_at = ?, revision = revision + 1, updated_at = ?
      WHERE id = ? AND revision = ?`).run(
      run.callerTurnId, run.callerMessageId, run.askMessageId, run.status, JSON.stringify(run.plan), JSON.stringify(run.state),
      run.startedAt, run.endedAt, at, run.id, expectedRevision,
    ).changes === 1;
    if (saved) {
      run.revision = expectedRevision + 1;
      run.updatedAt = at;
    }
    return saved;
  }

  listOpenRuns(): AnyRunRecord[] {
    return toRunRecords(getDb().prepare(`SELECT * FROM multi_model_runs WHERE status IN ('proposed', 'running')
      ORDER BY created_at`).all() as unknown as RunRow[]);
  }

  listRunsForCaller(callerNodeId: string, statuses: readonly MultiModelPhase[]): AnyRunRecord[] {
    if (statuses.length === 0) return [];
    return toRunRecords(getDb().prepare(`SELECT * FROM multi_model_runs
      WHERE caller_node_id = ? AND status IN (SELECT value FROM json_each(?))
      ORDER BY created_at DESC`).all(callerNodeId, JSON.stringify(statuses)) as unknown as RunRow[]);
  }

  recordTurn(turn: Omit<MultiModelTurnRecord, 'outcome' | 'error' | 'endedAt'>): void {
    getDb().prepare(`INSERT OR IGNORE INTO multi_model_turns (turn_id, run_id, node_id, thread_key, role, round, attempt, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      turn.turnId, turn.runId, turn.nodeId, turn.threadKey, turn.role, turn.round, turn.attempt, turn.createdAt,
    );
  }

  settleTurn(turnId: string, outcome: MultiModelTurnOutcome, error: string | null, at: number): void {
    getDb().prepare('UPDATE multi_model_turns SET outcome = ?, error = ?, ended_at = ? WHERE turn_id = ? AND outcome IS NULL')
      .run(outcome, error, at, turnId);
  }

  turn(turnId: string): MultiModelTurnRecord | null {
    return toTurnRecord(getDb().prepare('SELECT * FROM multi_model_turns WHERE turn_id = ?').get(turnId) as TurnRow | undefined);
  }

  openTurns(runId: string): MultiModelTurnRecord[] {
    return (getDb().prepare('SELECT * FROM multi_model_turns WHERE run_id = ? AND outcome IS NULL ORDER BY created_at, rowid')
      .all(runId) as unknown as TurnRow[]).flatMap((row) => { const turn = toTurnRecord(row); return turn ? [turn] : []; });
  }

  countTurns(runId: string): number {
    const row = getDb().prepare('SELECT COUNT(*) AS n FROM multi_model_turns WHERE run_id = ?').get(runId) as { n: number };
    return Number(row.n);
  }

  turnsOfStep(runId: string, stepId: string): MultiModelTurnRecord[] {
    return (getDb().prepare('SELECT * FROM multi_model_turns WHERE run_id = ? AND thread_key = ? ORDER BY created_at, rowid')
      .all(runId, stepId) as unknown as TurnRow[]).flatMap((row) => { const turn = toTurnRecord(row); return turn ? [turn] : []; });
  }

  stepTurn(turnId: string): { runId: string; stepId: string; laneKey: string } | null {
    const row = getDb().prepare(`SELECT t.run_id, t.thread_key, r.plan_json FROM multi_model_turns t
        JOIN multi_model_runs r ON r.id = t.run_id WHERE t.turn_id = ? AND t.role = 'answer' AND t.thread_key IS NOT NULL`)
      .get(turnId) as { run_id: string; thread_key: string; plan_json: string } | undefined;
    if (!row) return null;
    let plan: PlanV2 | null = null;
    try { plan = parseStoredPlanV2(JSON.parse(row.plan_json)); } catch { /* not a workflow plan */ }
    const laneKey = plan?.steps.find((step) => step.id === row.thread_key)?.lane;
    return laneKey ? { runId: row.run_id, stepId: row.thread_key, laneKey } : null;
  }

  markChild(nodeId: string, runId: string, fresh: boolean): void {
    getDb().prepare('UPDATE nodes SET multi_model_run_id = ?, fresh_context = ? WHERE id = ?').run(runId, fresh ? 1 : 0, nodeId);
  }

  runOfNode(nodeId: string): string | null {
    const row = getDb().prepare('SELECT multi_model_run_id FROM nodes WHERE id = ?').get(nodeId) as
      { multi_model_run_id: string | null } | undefined;
    return row?.multi_model_run_id ?? null;
  }

  runsInTree(treeId: string): string[] {
    return (getDb().prepare('SELECT DISTINCT multi_model_run_id AS id FROM nodes WHERE tree_id = ? AND multi_model_run_id IS NOT NULL')
      .all(treeId) as Array<{ id: string }>).map((row) => row.id);
  }

  runOfNodeOrAncestor(nodeId: string): string | null {
    const row = getDb().prepare(`WITH RECURSIVE chain(id, parent_node_id, workspace_id, multi_model_run_id, depth) AS (
        SELECT id, parent_node_id, workspace_id, multi_model_run_id, 0 FROM nodes WHERE id = ?
        UNION ALL
        SELECT n.id, n.parent_node_id, n.workspace_id, n.multi_model_run_id, chain.depth + 1
        FROM nodes n JOIN chain ON n.id = chain.parent_node_id
        WHERE chain.depth < ? AND n.workspace_id = chain.workspace_id
      )
      SELECT multi_model_run_id FROM chain WHERE multi_model_run_id IS NOT NULL ORDER BY depth LIMIT 1`)
      .get(nodeId, ANCESTOR_HOPS) as { multi_model_run_id: string } | undefined;
    return row?.multi_model_run_id ?? null;
  }

  childNodesOfRun(runId: string): Array<{ nodeId: string; deleted: boolean }> {
    return (getDb().prepare('SELECT id, deleted_at, purged_at FROM nodes WHERE multi_model_run_id = ? ORDER BY created_at, id')
      .all(runId) as Array<{ id: string; deleted_at: number | null; purged_at: number | null }>)
      .map((row) => ({ nodeId: row.id, deleted: row.deleted_at != null || row.purged_at != null }));
  }

  hasTurnOnNode(runId: string, nodeId: string): boolean {
    return !!getDb().prepare('SELECT 1 FROM multi_model_turns WHERE run_id = ? AND node_id = ? LIMIT 1').get(runId, nodeId);
  }

  readAnswer(nodeId: string, turnId: string): { messageId: string; content: string; totalTokens?: number } | null {
    const answer = this.readStepAnswer(nodeId, turnId);
    if (!answer) return null;
    const totalTokens = usageSummaryTotalTokens(answer.usageSummary);
    return { messageId: answer.messageId, content: answer.content, ...(totalTokens !== undefined ? { totalTokens } : {}) };
  }

  readStepAnswer(nodeId: string, turnId: string): { messageId: string; content: string; usageSummary?: UsageSummary } | null {
    const row = getDb().prepare(`SELECT m.id, m.content, m.metadata FROM turns t
        JOIN messages m ON m.id = t.assistant_message_id AND m.node_id = t.node_id
       WHERE t.turn_id = ? AND t.node_id = ?`)
      .get(turnId, nodeId) as { id: string; content: string; metadata: string | null } | undefined;
    if (!row) return null;
    const usageSummary = parseUsageSummary(usageSummaryOf(row.metadata));
    return { messageId: row.id, content: row.content, ...(usageSummary ? { usageSummary } : {}) };
  }

  askMessageIdFor(callerNodeId: string, callerTurnId: string | null): string | null {
    const db = getDb();
    const turn = callerTurnId
      ? db.prepare('SELECT user_message_id, started_at FROM turns WHERE turn_id = ? AND node_id = ?').get(callerTurnId, callerNodeId) as
        { user_message_id: string | null; started_at: number } | undefined
      : undefined;
    if (turn?.user_message_id) return turn.user_message_id;
    const row = db.prepare(`SELECT id FROM messages WHERE node_id = ? AND role = 'user' AND created_at <= ?
      ORDER BY created_at DESC, seq DESC LIMIT 1`).get(callerNodeId, turn?.started_at ?? Number.MAX_SAFE_INTEGER) as { id: string } | undefined;
    return row?.id ?? null;
  }
}

/**
 * For attention (server.ts): a child step turn, whose completion notifies
 * nobody. Every turn a run requests has an `mm-` id, so other turns never
 * reach the database here.
 */
export function isMultiModelStepTurn(turnId: string): boolean {
  if (!turnId.startsWith('mm-')) return false;
  return !!getDb().prepare("SELECT 1 FROM multi_model_turns WHERE turn_id = ? AND role IN ('answer', 'review')").get(turnId);
}
