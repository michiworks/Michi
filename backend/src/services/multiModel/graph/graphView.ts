/**
 * A plan v2 run's UI snapshot, projected from the step ledger: the graph
 * view (structure, and what changes with a step's status) and the run's
 * workflow nodes (what changes while a step runs), so a live change patches
 * one node instead of resending the view (diffWorkflowRun). view.ts does the
 * same for plan v1. Pure: the run's record, what the ledger reads from the
 * kernel and the hub, and the time.
 */
import {
  chatPermissionChoice,
  clampText,
  GRAPH_FINISH_ID,
  GRAPH_LIMITS,
  selfTurnAssistantId,
  WORKFLOW_LIMITS,
  type ChatPermissionChoice,
  type GraphPhase,
  type GraphStepStatus,
  type MultiModelGraphFinishView,
  type MultiModelGraphLaneView,
  type MultiModelGraphPresetDraftView,
  type MultiModelGraphStepView,
  type MultiModelGraphView,
  type PlanV2,
  type PlanV2Lane,
  type PlanV2Step,
  type StepRecord,
  type WorkflowNodeDto,
  type WorkflowNodeStatus,
  type WorkflowRunDtoV1,
  type WorkflowRunStatus,
} from 'michi-shared';
import type { RunStateV2, StepStateV2 } from '../types';
import { buildStepRecords, stepName, type GraphRunInput, type LedgerHubRun, type LedgerLive } from './stepLedger';

/** A plan v2 run's record (the store's), as the view reads it. */
export interface GraphRunRecord extends GraphRunInput {
  callerNodeId: string;
  /** Assistant message holding the propose call. */
  callerMessageId: string | null;
  createdAt: number;
  /** When the user pressed Start. */
  startedAt: number | null;
  endedAt: number | null;
}

export interface GraphViewInput {
  record: GraphRunRecord;
  live: LedgerLive;
  hubRun: LedgerHubRun | null;
  /** What Start may choose: none wider than the caller's own permission. */
  autonomyChoices: readonly ChatPermissionChoice[];
  /** Turns of the run are still open (store.openTurns): Retry waits. */
  settling: boolean;
  now: number;
}

/** The workflow run fields a plan v2 run owns; `multiModelGraph` is the field WorkflowRunDtoV1 parses with parseMultiModelGraphField. */
export type GraphRunPatch = Pick<WorkflowRunDtoV1,
  'name' | 'description' | 'status' | 'statusDetail' | 'nodes' | 'startedAt' | 'endedAt' | 'usage' | 'interrupted'>
  & { multiModelGraph: MultiModelGraphView };

/** The view goes whole with every status change; a step's node carries the longer preview, sent once. */
const VIEW_PROMPT_PREVIEW = 400;

const PHASE_STATUS: Record<GraphPhase, WorkflowRunStatus> = {
  proposed: 'paused',
  running: 'running',
  paused: 'paused',
  completed: 'completed',
  failed: 'failed',
  cancelled: 'cancelled',
  interrupted: 'cancelled',
};

const OPEN_PHASES: ReadonlySet<GraphPhase> = new Set(['proposed', 'running', 'paused']);

const STEP_NODE_STATUS: Record<GraphStepStatus, WorkflowNodeStatus> = {
  pending: 'queued',
  queued: 'queued',
  running: 'running',
  waiting: 'running',
  completed: 'completed',
  failed: 'failed',
  stopped: 'cancelled',
  cancelled: 'cancelled',
  interrupted: 'cancelled',
  skipped: 'skipped',
};

function definedOnly<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

function laneNodeId(key: string): string {
  return `lane:${key}`;
}

function laneView(record: GraphRunRecord, lane: PlanV2Lane, live: LedgerLive): MultiModelGraphLaneView {
  const state = record.state.lanes[lane.key];
  const { runtimeLabel, modelLabel } = live.labels(lane);
  const view: MultiModelGraphLaneView = {
    key: lane.key,
    label: lane.label,
    runtimeId: lane.runtime,
    providerId: lane.provider ?? null,
    modelId: lane.model ?? null,
    effort: lane.effort ?? null,
    runtimeLabel,
    modelLabel,
    context: lane.context,
    access: lane.access,
    childNodeId: state?.childNodeId ?? null,
  };
  if (state?.previousChildNodeIds.length) view.previousChildNodeIds = state.previousChildNodeIds.slice(-GRAPH_LIMITS.previousChildren);
  return view;
}

function stepView(step: PlanV2Step, entry: StepRecord): MultiModelGraphStepView {
  return definedOnly<MultiModelGraphStepView>({
    id: entry.stepId,
    lane: entry.lane,
    label: entry.label,
    status: entry.status,
    wave: entry.wave,
    needsYouRank: entry.needsYouRank,
    access: entry.access,
    context: entry.context,
    inputs: entry.inputs,
    minInputs: entry.minInputs,
    quorumWaitMin: entry.minInputs < entry.inputs.length ? step.quorumWaitMin : undefined,
    promptPreview: clampText(step.prompt, VIEW_PROMPT_PREVIEW) ?? '',
    attempt: entry.attempt > 0 ? entry.attempt : undefined,
    turnId: entry.turnId,
    startedAt: entry.startedAt,
    endedAt: entry.endedAt,
    errorKind: entry.errorKind,
    error: clampText(entry.error, GRAPH_LIMITS.error),
    notice: clampText(entry.notice, GRAPH_LIMITS.notice),
    skippedByUser: entry.skippedByUser,
    segments: entry.segments,
  });
}

/** The draft as its save card shows it; the preset's plan stays in the run's state. */
function presetDraftView(draft: NonNullable<RunStateV2['presetDraft']>): MultiModelGraphPresetDraftView {
  const { preset } = draft;
  return definedOnly<MultiModelGraphPresetDraftView>({
    revision: draft.revision,
    status: draft.status,
    name: preset.name,
    title: preset.title,
    whenToUse: preset.whenToUse,
    args: preset.args.map((arg) => ({ ...arg })),
    slots: preset.slots.map((slot) => ({
      key: slot.key,
      label: slot.label,
      runtimeId: slot.default.runtime,
      ...(draft.slotLabels[slot.key] ?? { runtimeLabel: slot.default.runtime, modelLabel: slot.default.model ?? 'Default model' }),
    })),
    overwrites: draft.overwrites?.revision,
    answered: draft.answered?.map((answer) => ({ ...answer })),
  });
}

function finishView(plan: PlanV2, finish: RunStateV2['finish']): MultiModelGraphFinishView {
  return definedOnly<MultiModelGraphFinishView>({
    kind: plan.finish.kind,
    step: plan.finish.kind === 'deliver' ? plan.finish.step : undefined,
    from: plan.finish.kind === 'synthesize' && plan.finish.from ? [...plan.finish.from] : undefined,
    status: finish.status,
    attempt: finish.attempt > 0 ? finish.attempt : undefined,
    turnId: finish.turnId,
    startedAt: finish.startedAt,
    endedAt: finish.endedAt,
    error: clampText(finish.error, GRAPH_LIMITS.error),
  });
}

/**
 * A step's leaf. Its times are the ended stretches and when the open one began (not the ledger's total up to
 * `now`): clients count the open stretch themselves, so the snapshots of a step that only runs stay the same.
 */
function stepNode(plan: PlanV2, entry: StepRecord, state: StepStateV2 | undefined): WorkflowNodeDto {
  const { tokens } = entry;
  return definedOnly<WorkflowNodeDto>({
    id: entry.stepId,
    parentId: laneNodeId(entry.lane),
    kind: 'agent',
    title: stepName(plan, entry.stepId),
    status: STEP_NODE_STATUS[entry.status],
    stepId: entry.stepId,
    lane: entry.lane,
    wave: entry.wave,
    needsYouRank: entry.needsYouRank,
    agentName: entry.runtimeLabel,
    model: entry.modelLabel,
    attempt: entry.attempt > 0 ? entry.attempt : undefined,
    prompt: clampText(entry.prompt, WORKFLOW_LIMITS.prompt),
    result: clampText(entry.output, WORKFLOW_LIMITS.result),
    error: clampText(entry.error, WORKFLOW_LIMITS.error),
    errorKind: entry.errorKind,
    currentTool: clampText(entry.currentTool, WORKFLOW_LIMITS.line),
    statusMessage: clampText(entry.statusMessage, WORKFLOW_LIMITS.line),
    toolCount: entry.toolCount,
    usage: tokens && (tokens.total !== undefined || tokens.credits !== undefined)
      ? definedOnly({ totalTokens: tokens.total, credits: tokens.credits })
      : undefined,
    blockedBy: entry.blockedBy,
    needsInput: entry.status === 'waiting' ? true : undefined,
    queuedAt: entry.queuedAt,
    startedAt: entry.startedAt,
    endedAt: entry.endedAt,
    activeMs: state?.activeMs || undefined,
    activeSince: state?.activeSince,
    waitingMs: state?.waitingMs || undefined,
    waitingSince: state?.waitingSince,
    lastEventAt: entry.lastEventAt,
    stalledSince: entry.stalledSince,
    inputs: entry.inputsReceived.length > 0 ? entry.inputsReceived : undefined,
    attemptsCount: entry.attemptsCount || undefined,
  });
}

/**
 * A lane reads as its steps: queued before one started, running until all
 * ended (between two of its steps too), then as a phase does in view.ts:
 * failed only when one failed.
 */
function laneStatus(steps: readonly WorkflowNodeDto[]): WorkflowNodeStatus {
  if (steps.every((step) => step.status === 'queued')) return 'queued';
  if (steps.some((step) => step.status === 'queued' || step.status === 'running')) return 'running';
  return steps.some((step) => step.status === 'completed') ? 'completed'
    : steps.every((step) => step.status === 'skipped') ? 'skipped'
    : steps.some((step) => step.status === 'failed') ? 'failed' : 'cancelled';
}

function finishNode(plan: PlanV2, finish: RunStateV2['finish']): WorkflowNodeDto {
  return definedOnly<WorkflowNodeDto>({
    id: GRAPH_FINISH_ID,
    kind: 'agent',
    title: plan.finish.kind === 'deliver' ? `Deliver ${stepName(plan, plan.finish.step)}` : 'Synthesis',
    status: STEP_NODE_STATUS[finish.status],
    needsInput: finish.status === 'waiting' ? true : undefined,
    attempt: finish.attempt > 0 ? finish.attempt : undefined,
    error: clampText(finish.error, WORKFLOW_LIMITS.error),
    startedAt: finish.startedAt,
    endedAt: finish.endedAt,
  });
}

/**
 * The run's graph view and its workflow nodes: a container per lane
 * (`lane:<key>`), a leaf per step (its id the step's) under its lane, and
 * the finish's leaf (`finish`) at the top level.
 */
export function graphRunView(input: GraphViewInput): { view: MultiModelGraphView; nodes: WorkflowNodeDto[] } {
  const { record, live } = input;
  const { plan, state } = record;
  const records = buildStepRecords(record, live, input.hubRun, input.now);
  const steps = new Map(plan.steps.map((step) => [step.id, step]));
  const view: MultiModelGraphView = {
    version: 2,
    phase: state.phase,
    title: plan.title,
    taskPreview: clampText(plan.task, GRAPH_LIMITS.taskPreview) ?? '',
    planRevision: plan.planRevision,
    callerNodeId: record.callerNodeId,
    callerMessageId: record.callerMessageId,
    autonomyChoices: [...input.autonomyChoices],
    budget: { limitTokens: state.budget.limitTokens, usedTokens: state.budget.usedTokens },
    lanes: plan.lanes.map((lane) => laneView(record, lane, live)),
    steps: records.map((entry) => stepView(steps.get(entry.stepId)!, entry)),
    finish: finishView(plan, state.finish),
  };
  if (state.budget.unknownSteps.length > 0) view.budget.unknownSteps = [...state.budget.unknownSteps];
  if (state.pauseReason) view.pauseReason = state.pauseReason;
  if (state.pauseRequested) view.pauseRequested = true;
  if (plan.presetRef) view.presetRef = { ...plan.presetRef };
  if (state.autonomy) view.autonomy = chatPermissionChoice(state.autonomy.mode, state.autonomy.approveForMe);
  if (record.startedAt !== null) view.startedAt = record.startedAt;
  // The finish is a self-turn in the caller: past the queue, its message is the one ChatHub names for that turn.
  const { finish } = state;
  if (finish.turnId && finish.status !== 'pending' && finish.status !== 'queued') {
    view.lastMessageId = selfTurnAssistantId(record.callerNodeId, finish.turnId);
  }
  if (input.settling) view.settling = true;
  if (state.presetDraft) view.presetDraft = presetDraftView(state.presetDraft);
  const leaves = records.map((entry) => stepNode(plan, entry, state.steps[entry.stepId]));
  const lanes = plan.lanes.map((lane): WorkflowNodeDto => ({
    id: laneNodeId(lane.key),
    kind: 'group',
    title: lane.label,
    status: laneStatus(leaves.filter((leaf) => leaf.lane === lane.key)),
  }));
  return { view, nodes: [...lanes, ...leaves, finishNode(plan, state.finish)] };
}

/**
 * The workflow run fields a plan v2 run owns, every key present (undefined
 * when absent) so `{ ...run, ...patch }` overwrites what hub.recover() wrote
 * into a re-attached or retried run, its `interrupted` mark included.
 */
export function graphRunPatch(input: GraphViewInput): GraphRunPatch {
  const { plan, state } = input.record;
  const { view, nodes } = graphRunView(input);
  return {
    name: plan.title,
    description: clampText(plan.task, GRAPH_LIMITS.taskPreview),
    status: PHASE_STATUS[state.phase],
    statusDetail: state.statusDetail,
    nodes,
    startedAt: input.record.createdAt,
    endedAt: OPEN_PHASES.has(state.phase) ? undefined : input.record.endedAt ?? undefined,
    usage: state.budget.usedTokens > 0 ? { totalTokens: state.budget.usedTokens } : undefined,
    interrupted: undefined,
    multiModelGraph: view,
  };
}
