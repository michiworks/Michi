/**
 * MultiModelOrchestrator: runs a multi-model plan by itself once the user
 * presses Start. Every live row becomes a branch of the caller that answers
 * the agent's prompt; review rounds give each surviving branch the others'
 * answers; the caller then writes the synthesis (and an addendum for answers
 * that arrived after it). It owns every transition of a run: the state is
 * persisted in multi_model_runs (compare-and-set) and then pushed to the
 * workflow run hub, whose snapshot both cards render.
 *
 * The shape-independent machinery (locks, the compare-and-set mutate, turn
 * settling, cancels, live frames and mirrored approvals) is RunKernel's
 * (kernel.ts); this class keeps the plan's shape (its ShapeAdapter, `v1`)
 * and its routes.
 */
import { randomUUID } from 'node:crypto';
import type { RuntimeErrorCategory } from 'michi-runtime';
import {
  GRAPH_LIMITS,
  MULTI_MODEL_LIMITS,
  MULTI_MODEL_STEP_RETRYABLE,
  MULTI_MODEL_SYNTHESIS_RETRYABLE,
  multiModelLatestRunIndex,
  multiModelLeafId,
  multiModelStepsInFlight,
  multiModelStepsReplaceable,
  multiModelStepsRetryable,
  sanitizeThreadTitle,
  threadMessageBody,
  type ChatPermissionMode,
  type DurableMessageMetadata,
  type MultiModelContext,
  type MultiModelModelPick,
  type MultiModelPhase,
  type MultiModelPlanEdit,
  type MultiModelProposalResult,
  type MultiModelStepStatus,
  type MultiModelSynthesisStatus,
  type PlanV2,
  type ReadyModelsDto,
  type ThreadMessagePlanSource,
  type WorkflowRunDtoV1,
  type WorkspaceStructureChangedEvent,
} from 'michi-shared';
import type { ChatHub } from '../../agents/chatHub';
import {
  MultiModelError,
  type GraphProposalToolResult,
  type MultiModelToolCaller,
  type MultiModelToolPort,
  type PresetDraftToolResult,
} from '../../agents/multiModelTool';
import { carryReplyTrust, carrySenderTrust } from '../../agents/threadMessageWakes';
import type { AgentSession } from '../../agents/types';
import { LOCAL_AGENT_OWNER_ID } from '../agentOwner';
import type { PermissionAnswered } from '../attentionSignals';
import type { answerChatPermission } from '../chatPermissionAnswers';
import { readNodePermissionSetting, resolveChatApproveForMe, resolveChatPermissionMode } from '../chatPermissions';
import { getNode, getNodeSessionBinding, listMessages } from '../dbRepository';
import { log } from '../logger';
import { stripSentinelsStreamingSafe } from '../messageSerialization';
import { summarizeReply } from '../scheduledJobs/chatExecutor';
import { isScheduledOnlyThread } from '../scheduledJobs/scheduledOnly';
import { workflowRunId, type WorkflowRunHub } from '../workflowRunHub';
import { callerUnavailable, childAvailable, childRowExists, type CreateChildInput, type OpenedChild } from './childThreads';
import {
  formatPlanAddendum,
  formatPlanPrompt,
  formatPlanReview,
  formatPlanSynthesis,
  type PlanFinalAnswer,
  type PlanMissingThread,
  type PlanPeerAnswer,
} from './formatters';
import { workflowPlansEnabled } from './graph/flags';
import { GraphPlanRejected, normalizePlanV2, type GraphPlanError, type GraphReadyRuntime, type NormalizedPlanV2 } from './graph/graphPlan';
import { formatPlanProposal } from './graph/graphPrompts';
import { GraphScheduler, proposedStateV2 } from './graph/graphScheduler';
import type { LaneBranches, SettleResult, ShapeAdapter, TurnWait } from './graph/graphShape';
import { savePreset, type SavePresetResult } from './graph/presetStore';
import { expandPreset, findPreset, readPresetDraft, readyPresets } from './graph/presets';
import { StepInspection } from './graph/stepInspection';
import { waveOf } from './graph/stepLedger';
import { clamp, errorText, inFlight, notFound, RunKernel, type Effects, type TurnRef } from './kernel';
import type { ReadyModelsService, ReadySnapshot } from './readyModels';
import { isGraphRun, type AnyRunRecord, type GraphRunRecord, type MultiModelRunRecord, type MultiModelStore } from './store';
import { startPlanTurn, type PlanTurnOutcome } from './turnRunner';
import { workflowRunPatch } from './view';
import type {
  MultiModelModelChoice, MultiModelPlan, MultiModelRunState, MultiModelStepState, MultiModelThreadPlan, MultiModelThreadState, PresetDraftState,
} from './types';

// MultiModelError lives in the tool module so it needs only shared types.
export { MultiModelError, type MultiModelErrorCode } from '../../agents/multiModelTool';

export interface MultiModelOrchestratorDeps {
  hub: Pick<WorkflowRunHub, 'update' | 'registerControls' | 'requestApproval' | 'withdrawApproval' | 'recover' | 'settleDeferred' | 'get'>;
  store: MultiModelStore;
  chat: Pick<ChatHub, 'startRequestedSelfTurn' | 'requestedTurnStatus' | 'cancel' | 'holdsSession' | 'isActive'
    | 'getPendingPermission' | 'subscribeBackground' | 'onCancel' | 'isShuttingDown' | 'resolveActiveInvocationAnchor'> & {
    /** ChatHub.turnErrorCategory; without it a failed step is classified by its message alone. */
    turnErrorCategory?(turnId: string): RuntimeErrorCategory | null;
  };
  ensureSession(input: { ownerUserId: string; workspaceId: string; nodeId: string }): Promise<AgentSession | null>;
  acquireRestoreLock(nodeId: string): Promise<() => void>;
  /** ThreadMessagingDeps.isLiveSession. */
  isLiveSession?(session: AgentSession): boolean;
  /** sessionRegistry: the node has a live session. */
  hasLiveSession(nodeId: string): boolean;
  /** createChildThread with server.ts's defaults bound. */
  createChild(input: CreateChildInput): Promise<OpenedChild>;
  answerPermission: typeof answerChatPermission;
  subscribePermissionAnswered(listener: (event: PermissionAnswered) => void): () => void;
  /** threadTurnReceipt(turnId)?.error. */
  turnError(turnId: string): string | null;
  readyModels: ReadyModelsService;
  now?: () => number;
  newUuid?: () => string;
  /** Hub commits of live-activity-only changes are throttled to one per this many ms per run. Default 1500. */
  liveCommitMs?: number;
  /** turnRunner's wait for a busy node (tests shorten it). */
  busyPollMs?: number;
  busyWaitMs?: number;
  /** A workflow lane's new branch holds the open queue until its turn began, at most this long. Default 60000. */
  holdUntilBeganMs?: number;
  /** server.ts's default cwd: the checkout (write lock) of a workspace without a folder. Default process.cwd(). */
  defaultCwd?: string;
}

/** proposeGraph's result: the run, and its plan as normalized and stored. */
export interface GraphProposalResult {
  status: 'proposed';
  shape: 'graph';
  runId: string;
  nativeId: string;
  planRevision: number;
  plan: PlanV2;
}

/** What the run's Retry re-runs: a row's Retry also re-runs a step the user stopped. */
const RERUNNABLE = new Set<MultiModelStepStatus>(['failed', 'cancelled', 'interrupted']);
const SYNTHESIS_LIVE = new Set<MultiModelSynthesisStatus>(['queued', 'running']);

const DETAIL = {
  replaced: 'Replaced by a newer plan',
  removed: 'The conversation that started this was removed',
  moved: 'The conversation that started this moved to another workspace',
  stopped: 'Stopped',
  synthesisStopped: 'Synthesis stopped',
  addendumStopped: 'Addendum stopped',
  noAnswer: 'No branch produced an answer',
  interrupted: 'Interrupted: Michi restarted while this ran. Retry continues it.',
} as const;

const NEXT_HINT = 'The plan card is shown to the user. End your turn now with one short sentence; do not repeat the plan. '
  + 'If the user presses Start, Michi runs it and wakes this thread with every answer so you can write the synthesis.';
const GRAPH_NEXT_HINT = 'The plan card is shown to the user. End your turn now with one short sentence; do not repeat the plan. '
  + 'To change it, call propose_multi_model_plan again with the whole plan: the same card updates.';
const PRESET_DRAFT_NEXT_HINT = 'The save card is shown to the user. End your turn now with one short sentence; '
  + 'the user saves or discards the preset there. To change the draft, call propose_multi_model_plan again with the whole presetDraft.';
/** What propose_multi_model_plan proposes from: a call gives exactly one. */
const PROPOSAL_SOURCES = ['threads', 'plan', 'preset', 'presetDraft'] as const;
/** Failed workflow proposals a turn may make; after them, it gets too_many_attempts. */
const PROPOSAL_ATTEMPTS = 2;
/** Turns whose failed proposals are counted; past it the oldest is forgotten. */
const COUNTED_TURNS = 256;
const BRANCH_DELETED = 'Branch was deleted';
const ONE_ANSWER = 'Only one answer, nothing to review';
const JOINED_LATE = 'Replaced after this round started';
const DEFAULT_TITLE_CHARS = 60;

function invalid(message: string): MultiModelError {
  return new MultiModelError('invalid', message, 400);
}

function conflict(code: 'not_proposed' | 'not_running' | 'already_running' | 'thread_busy' | 'thread_not_retryable' | 'limit'
  | 'duplicate_model' | 'caller_unavailable' | 'refused', message: string): MultiModelError {
  return new MultiModelError(code, message, 409);
}

function draftRejected(path: string, message: string, fix: string): GraphPlanRejected {
  return new GraphPlanRejected([{ code: 'plan_invalid', path, message, fix }]);
}

/** The run's preset draft `draftRevision`, while it waits for the user. */
function openDraft(record: GraphRunRecord, draftRevision: number): PresetDraftState {
  const draft = record.state.presetDraft;
  if (!draft) throw notFound();
  if (draft.revision !== draftRevision) throw conflict('not_proposed', 'A newer draft of this preset replaced it');
  if (draft.status !== 'proposed') throw conflict('not_proposed', `This draft was already ${draft.status}`);
  return draft;
}

/** The user's answer to the draft, kept for its card once a newer draft replaces it. */
function answerDraft(draft: PresetDraftState, status: 'saved' | 'discarded', presetRevision?: number): void {
  draft.status = status;
  const answer = { revision: draft.revision, status, name: draft.preset.name, title: draft.preset.title, ...(presetRevision ? { presetRevision } : {}) };
  draft.answered = [...(draft.answered ?? []), answer].slice(-GRAPH_LIMITS.presetAnswers);
}

function emptyStep(): MultiModelStepState {
  return { status: 'pending', turnId: null, attempt: 0, startedAt: null, endedAt: null, summary: null, excerpt: null, error: null, totalTokens: null, notice: null };
}

/** The next attempt of a step: queued, no turn yet. */
function queueStep(step: MultiModelStepState): void {
  Object.assign(step, { ...emptyStep(), status: 'queued' as const, attempt: step.attempt + 1 });
}

/** The row's branch is queued for creation in the open queue: its minted id has no node yet to check. */
function creationPending(thread: MultiModelThreadState): boolean {
  return thread.steps[0]?.status === 'queued' && thread.steps[0].turnId === null;
}

/** A branch that existed and was deleted, or whose tree was archived. */
function childGone(thread: MultiModelThreadState): boolean {
  return thread.childNodeId !== null && !creationPending(thread) && !childAvailable(thread.childNodeId);
}

function threadInFlight(thread: MultiModelThreadState): boolean {
  return multiModelStepsInFlight(thread.steps);
}

function latestRunIndex(thread: MultiModelThreadState): number {
  return multiModelLatestRunIndex(thread.steps);
}

function latestCompletedIndex(thread: MultiModelThreadState): number {
  for (let index = thread.steps.length - 1; index >= 0; index -= 1) {
    if (thread.steps[index].status === 'completed') return index;
  }
  return -1;
}

function label(plan: MultiModelThreadPlan): string {
  return `${plan.runtimeLabel} · ${plan.modelLabel}`;
}

function sameModel(a: Pick<MultiModelModelChoice, 'runtimeId' | 'providerId' | 'modelId'>, b: Pick<MultiModelModelChoice, 'runtimeId' | 'providerId' | 'modelId'>): boolean {
  return a.runtimeId === b.runtimeId && (a.providerId ?? null) === (b.providerId ?? null) && (a.modelId ?? null) === (b.modelId ?? null);
}

function rowBranches(thread: MultiModelThreadState): LaneBranches {
  return {
    get childNodeId() { return thread.childNodeId; },
    previousChildNodeIds: thread.previousChildNodeIds,
    dropChild: () => { thread.childNodeId = null; },
  };
}

/** Live (non-removed) rows that were started, in plan order. */
function liveThreads(record: MultiModelRunRecord): Array<{ plan: MultiModelThreadPlan; state: MultiModelThreadState }> {
  return record.plan.threads.flatMap((plan) => {
    const state = record.state.threads[plan.key];
    return !plan.removed && state ? [{ plan, state }] : [];
  });
}

/** The port's plan half; server.ts adds the reads of a workflow plan's run (graph/graphObservation.ts). */
export class MultiModelOrchestrator implements Pick<MultiModelToolPort, 'propose' | 'listReadyModels'> {
  private readonly now: () => number;
  private readonly newUuid: () => string;
  /**
   * The last committed copy of each run: mayStart reads it synchronously.
   * This map, controls and the kernel's lastCommitAt drop a run once it ended
   * and its turns settled (forgetEnded); the store and the hub keep it.
   */
  private readonly records = new Map<string, AnyRunRecord>();
  private readonly controls = new Map<string, string>();
  private readonly kernel: RunKernel;
  /** A workflow plan's shape. */
  private readonly graph: GraphScheduler;
  /** A workflow step in full, for its drawer's route and the agent's pane tools. */
  readonly inspection: StepInspection;
  /** Failed workflow proposals per caller turn; a restart ends the turns too. */
  private readonly failedProposals = new Map<string, number>();
  /** A multi-model plan's shape, for the kernel. */
  private readonly v1: ShapeAdapter<MultiModelRunRecord> = {
    leafId: (key, step) => (key === null ? null : multiModelLeafId(key, step)),
    onBegan: (record, ref, assistantId) => this.began(record, ref, assistantId),
    onWaiting: (record, ref, wait) => this.waited(record, ref, wait),
    onSettled: (record, ref, outcome) => this.settled(record, ref, outcome),
    schedule: (record, fx) => this.advance(record, fx),
    viewPatch: (record, live) => {
      const now: Record<string, string | undefined> = {};
      const excerpt: Record<string, string | undefined> = {};
      for (const key of Object.keys(record.state.threads)) {
        const slot = live.slot(key);
        if (slot) [now[key], excerpt[key]] = [slot.now, slot.excerpt];
      }
      const branchGone = new Set(Object.entries(record.state.threads).flatMap(([key, thread]) => (childGone(thread) ? [key] : [])));
      return workflowRunPatch(record, { now, excerpt, settling: live.settling, branchGone });
    },
    lanesOf: (record) => Object.values(record.state.threads).map(rowBranches),
    // A stray of the caller goes to the row it was titled for (`<runtime> · <model>`).
    assignStray: (record, title) => {
      const row = record.plan.threads.find((candidate) => label(candidate) === title);
      const thread = row ? record.state.threads[row.key] : undefined;
      return thread ? rowBranches(thread) : null;
    },
  };

  constructor(private readonly deps: MultiModelOrchestratorDeps) {
    this.now = deps.now ?? Date.now;
    this.newUuid = deps.newUuid ?? randomUUID;
    this.kernel = new RunKernel({
      deps: () => this.deps,
      launchChild: (runId, key) => (isGraphRun(this.records.get(runId)) ? this.graph.launchLane(runId, key) : this.launchChild(runId, key)),
      syncControls: (record) => this.syncControls(record),
      shape: (record) => (isGraphRun(record) ? this.graph : this.v1) as ShapeAdapter,
      committed: (record) => { if (isGraphRun(record)) this.graph.committed(record); },
    }, this.records, this.controls);
    this.graph = new GraphScheduler(this.kernel, { deps: () => this.deps, records: this.records });
    this.inspection = new StepInspection({
      getRun: (ownerUserId, runId) => {
        const record = this.deps.store.getRun(ownerUserId, runId);
        return isGraphRun(record) ? record : null;
      },
      turnsOfStep: (runId, stepId) => this.deps.store.turnsOfStep(runId, stepId),
      readAnswer: (nodeId, turnId) => this.deps.store.readStepAnswer(nodeId, turnId),
      // The run getRun returned: a store record.
      ledger: (run) => {
        const record = run as GraphRunRecord;
        return { live: this.graph.ledgerLive(record), hubRun: this.deps.hub.get(record.ownerUserId, record.id) };
      },
      now: () => this.now(),
    });
  }

  /** A transition of a multi-model run; a workflow plan's run is not one. */
  private mutate(runId: string, fn: (record: MultiModelRunRecord, fx: Effects) => boolean | void): Promise<MultiModelRunRecord> {
    return this.kernel.mutate(runId, (record, fx) => {
      if (isGraphRun(record)) throw conflict('refused', 'This is a workflow plan, not a multi-model plan');
      return fn(record, fx);
    }) as Promise<MultiModelRunRecord>;
  }

  /** A transition of a workflow plan's run. */
  private mutateGraph(runId: string, fn: (record: GraphRunRecord, fx: Effects) => boolean | void): Promise<GraphRunRecord> {
    return this.kernel.mutate(runId, (record, fx) => {
      if (!isGraphRun(record)) throw conflict('refused', 'This is a multi-model plan, not a workflow plan');
      return fn(record, fx);
    }) as Promise<GraphRunRecord>;
  }

  /** The run ends as its shape ends one. */
  private end(record: AnyRunRecord, phase: 'completed' | 'failed' | 'cancelled' | 'interrupted', detail: string | null): void {
    if (isGraphRun(record)) this.graph.finish(record, phase, detail);
    else this.finish(record, phase, detail);
  }

  /** Boot: subscribe to chat frames and cancels; settle and re-attach stored runs. Synchronous DB + hub work. */
  start(): void {
    this.deps.hub.recover();
    this.deps.chat.subscribeBackground({ includeForeground: true, send: (_chatId, event) => this.kernel.onFrame(event), close: () => {} });
    this.deps.chat.onCancel(({ turnId }) => this.kernel.onCancel(turnId));
    this.deps.subscribePermissionAnswered((event) => this.kernel.onPermissionAnswered(event));
    for (const record of this.deps.store.listOpenRuns()) {
      try {
        if (isGraphRun(record)) this.graph.recover(record);
        else this.recoverRun(record);
      } catch (error) {
        log.warn('chat', 'multi-model run recovery failed', { runId: record.id, error: errorText(error) });
      }
    }
    // What recovery re-attached is still in memory; the hub closes every other Michi run the last process left open.
    this.deps.hub.settleDeferred(new Set(this.records.keys()));
  }

  /**
   * A structure frame (structureEvents): a run whose branch was deleted,
   * restored, archived or moved commits again, so the rows' branchGone
   * follows; nothing else commits a run that has ended.
   */
  structureChanged(frame: WorkspaceStructureChangedEvent): void {
    const runIds = new Set<string>();
    for (const change of frame.changes) {
      if (change.op === 'created' || change.op === 'renamed') continue;
      if (change.entity === 'node' && change.nodeId) {
        const runId = this.deps.store.runOfNode(change.nodeId);
        if (runId) runIds.add(runId);
      } else if (change.entity === 'tree' && change.treeId) {
        for (const runId of this.deps.store.runsInTree(change.treeId)) runIds.add(runId);
      }
    }
    for (const runId of runIds) {
      this.kernel.mutate(runId, () => false).catch((error) => {
        if (!(error instanceof MultiModelError)) log.warn('chat', 'multi-model branch change failed', { runId, error: errorText(error) });
      });
    }
  }

  // ---- Tool port ----------------------------------------------------------

  async listReadyModels(caller: MultiModelToolCaller): Promise<ReadyModelsDto> {
    const ownerUserId = caller.ownerUserId ?? LOCAL_AGENT_OWNER_ID;
    const node = caller.nodeId ? getNode(caller.nodeId) : null;
    const current = node?.runtime_id
      ? { runtimeId: node.runtime_id, providerId: node.provider_id ?? null, modelId: node.model_id ?? null }
      : undefined;
    const ready = await this.deps.readyModels.list(ownerUserId, current);
    const presets = readyPresets(ownerUserId, node?.workspace_id ?? null);
    return presets.length > 0 ? { ...ready, presets } : ready;
  }

  /**
   * propose_multi_model_plan: `threads`, a multi-model plan as it always
   * was, or, while workflow plans are on, a workflow `plan` (proposeGraph),
   * a `preset` with its `args`, or a `presetDraft` to save. Arguments with
   * threads never become a workflow plan.
   */
  propose(caller: MultiModelToolCaller, args: { threads: unknown; [field: string]: unknown }, opts?: { signal?: AbortSignal }): Promise<MultiModelProposalResult>;
  propose(caller: MultiModelToolCaller, args: unknown, opts?: { signal?: AbortSignal }): Promise<MultiModelProposalResult | GraphProposalToolResult | PresetDraftToolResult>;
  async propose(caller: MultiModelToolCaller, args: unknown, opts: { signal?: AbortSignal } = {}): Promise<MultiModelProposalResult | GraphProposalToolResult | PresetDraftToolResult> {
    if (!workflowPlansEnabled()) return this.proposeThreads(caller, args, opts);
    const raw = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {};
    const given = PROPOSAL_SOURCES.filter((key) => raw[key] !== undefined);
    const source = given.length === 1 ? given[0] : null;
    if (source === 'threads') return this.proposeThreads(caller, args, opts);
    return this.counted(caller, async () => {
      switch (source) {
        case 'plan': {
          const plan = raw.plan && typeof raw.plan === 'object' && !Array.isArray(raw.plan) ? { title: raw.title, ...raw.plan } : raw.plan;
          return this.graphToolResult(await this.proposeGraph(caller, plan, opts));
        }
        case 'preset':
          return this.graphToolResult(await this.proposePreset(caller, raw.preset, raw.args, opts));
        case 'presetDraft':
          return this.proposePresetDraft(caller, raw.presetDraft);
        default:
          throw invalid('Give exactly one of threads (models answering in parallel), plan (a workflow), preset (a saved workflow) '
            + 'or presetDraft (a workflow to save)');
      }
    });
  }

  /** A workflow proposal of the caller's turn, refused once two of the turn's failed; a failure counts. */
  private async counted<T>(caller: MultiModelToolCaller, propose: () => Promise<T>): Promise<T> {
    const turnId = caller.nodeId ? this.callerTurn(caller, caller.nodeId, caller.ownerUserId ?? LOCAL_AGENT_OWNER_ID)?.turnId : undefined;
    const failed = turnId ? this.failedProposals.get(turnId) ?? 0 : 0;
    if (failed >= PROPOSAL_ATTEMPTS) {
      throw new MultiModelError('too_many_attempts',
        `${failed} plans failed in this turn. Do not propose again now: tell the user what went wrong and ask how to go on`, 409);
    }
    try {
      return await propose();
    } catch (error) {
      if (turnId && error instanceof MultiModelError) {
        this.failedProposals.set(turnId, failed + 1);
        if (this.failedProposals.size > COUNTED_TURNS) this.failedProposals.delete(this.failedProposals.keys().next().value!);
      }
      throw error;
    }
  }

  /** The tool's result for a workflow plan: compact, and in prose. */
  private graphToolResult(proposal: GraphProposalResult): GraphProposalToolResult {
    const { plan } = proposal;
    const waves = waveOf(plan);
    return {
      status: 'proposed',
      runId: proposal.runId,
      nativeId: proposal.nativeId,
      shape: 'graph',
      revision: plan.planRevision,
      lanes: plan.lanes.map(({ key, label, runtime, model, access, context }) => ({ key, label, runtime, ...(model ? { model } : {}), access, context })),
      steps: plan.steps.map((step) => ({ id: step.id, lane: step.lane, inputs: step.inputs.map((input) => input.step), wave: waves[step.id] })),
      finish: plan.finish,
      plan: formatPlanProposal(plan, waves, (lane) => this.deps.readyModels.labelsFor(lane.runtime, lane.provider ?? null, lane.model ?? null)),
      next: GRAPH_NEXT_HINT,
    };
  }

  private async proposeThreads(caller: MultiModelToolCaller, args: unknown, opts: { signal?: AbortSignal }): Promise<MultiModelProposalResult> {
    const ownerUserId = caller.ownerUserId ?? LOCAL_AGENT_OWNER_ID;
    const nodeId = this.refusal(caller, ownerUserId);
    const plan = await this.validatePlan(ownerUserId, args);
    if (opts.signal?.aborted) throw conflict('refused', 'The turn was stopped before the plan was shown');
    const node = getNode(nodeId)!;
    const { turn, callerTurnId, askMessageId } = this.proposalAnchor(caller, nodeId, ownerUserId);
    if (askMessageId === null) {
      // A fork is cut at the user's request; without one a branch inherits nothing (createChildThread), so the plan,
      // the card, the result and rows added later say Fresh too.
      for (const thread of plan.threads) thread.context = 'fresh';
      plan.sharedContext = 'fresh';
    }
    const ask = askMessageId ? listMessages(nodeId).find((message) => message.id === askMessageId)?.content ?? '' : '';
    plan.askPreview = clamp(threadMessageBody(ask), MULTI_MODEL_LIMITS.ask);
    if (!plan.title) plan.title = clamp(plan.askPreview, DEFAULT_TITLE_CHARS) || 'Multi-model plan';
    const callerLabels = this.deps.readyModels.labelsFor(node.runtime_id ?? null, node.provider_id ?? null, node.model_id ?? null);
    plan.caller = { runtimeId: node.runtime_id ?? '', ...callerLabels };
    const permUser = process.env.MICHI_CLOUD === '1' ? ownerUserId : undefined;

    return this.kernel.withCaller(nodeId, async () => {
      await this.replaceProposals(nodeId);
      const uuid = this.newUuid();
      const nativeId = `mm_${uuid}`;
      const runId = workflowRunId(ownerUserId, 'michi', nativeId);
      const at = this.now();
      const state: MultiModelRunState = {
        version: 1,
        currentStep: 0,
        permissionMode: resolveChatPermissionMode(nodeId, permUser),
        approveForMe: resolveChatApproveForMe(nodeId, permUser),
        threads: {},
        synthesis: { status: 'pending', turnId: null, attempt: 0, startedAt: null, endedAt: null, summary: null, error: null, messageId: null, totalTokens: null },
        addenda: [],
        cancelRequested: false,
        statusDetail: null,
      };
      this.deps.store.insertRun({
        id: runId, nativeId, ownerUserId, workspaceId: node.workspace_id, callerNodeId: nodeId, callerTurnId,
        callerMessageId: turn?.messageId ?? null, askMessageId, status: 'proposed', plan, state,
        createdAt: at, startedAt: null, endedAt: null,
      }, at);
      const record = this.deps.store.getRunById(runId);
      if (!record) throw new Error('The plan could not be saved');
      this.records.set(runId, record);
      this.kernel.commitHub(record);
      this.syncControls(record);
      return {
        status: 'proposed',
        runId,
        nativeId,
        threads: plan.threads.map((thread) => ({ key: thread.key, label: label(thread), context: thread.context })),
        reviewRounds: plan.reviewRounds,
        next: NEXT_HINT,
      };
    });
  }

  /**
   * A workflow plan (plan v2) from the propose tool's `plan` argument:
   * normalized and validated against the ready runtimes, their lanes and
   * models, then stored proposed. The caller's open workflow proposal takes
   * it as its next revision, so its card updates in place; any other
   * proposal is replaced. It starts only through startRunV2, with the
   * autonomy the user confirms; the hub offers it no Start.
   */
  async proposeGraph(caller: MultiModelToolCaller, rawPlan: unknown, opts: { signal?: AbortSignal } = {}): Promise<GraphProposalResult> {
    return this.proposeNormalizedGraph(caller, (ready) => normalizePlanV2(rawPlan, ready), opts);
  }

  /**
   * proposeGraph for a plan `normalize` reads against the ready runtimes
   * (normalizePlanV2, or a preset's expansion): it is not normalized again;
   * its models are checked, then it revises the open proposal or is stored.
   */
  async proposeNormalizedGraph(caller: MultiModelToolCaller, normalize: (ready: readonly GraphReadyRuntime[]) => NormalizedPlanV2,
    opts: { signal?: AbortSignal } = {}): Promise<GraphProposalResult> {
    const ownerUserId = caller.ownerUserId ?? LOCAL_AGENT_OWNER_ID;
    const nodeId = this.refusal(caller, ownerUserId);
    const plan = await this.validateGraphPlan(ownerUserId, normalize);
    if (opts.signal?.aborted) throw conflict('refused', 'The turn was stopped before the plan was shown');
    const node = getNode(nodeId)!;
    const { turn, callerTurnId, askMessageId } = this.proposalAnchor(caller, nodeId, ownerUserId);
    // As for a multi-model plan: without the user's request to cut at, a fork inherits nothing.
    if (askMessageId === null) for (const lane of plan.lanes) lane.context = 'fresh';
    if (!plan.title) plan.title = clamp(plan.task, DEFAULT_TITLE_CHARS) || 'Workflow';
    const anchor = { callerTurnId, callerMessageId: turn?.messageId ?? null, askMessageId };
    return this.kernel.withCaller(nodeId, async () => {
      const open = this.deps.store.listRunsForCaller(nodeId, ['proposed']).find(isGraphRun);
      await this.replaceProposals(nodeId, open?.id);
      if (open) {
        let revised = false;
        // The revising turn anchors it: a fork lane is cut after the user's latest request, and the card follows the latest receipt.
        const record = await this.mutateGraph(open.id, (r) => {
          if (r.status !== 'proposed') return false;
          plan.planRevision = r.plan.planRevision + 1;
          Object.assign(r, { plan, state: proposedStateV2(plan.limits.budgetTokens), ...anchor });
          revised = true;
        });
        if (revised) return { status: 'proposed', shape: 'graph', runId: record.id, nativeId: record.nativeId, planRevision: plan.planRevision, plan };
      }
      const nativeId = `mm_${this.newUuid()}`;
      const runId = workflowRunId(ownerUserId, 'michi', nativeId);
      const at = this.now();
      this.deps.store.insertRun({
        id: runId, nativeId, ownerUserId, workspaceId: node.workspace_id, callerNodeId: nodeId, ...anchor,
        status: 'proposed', plan, state: proposedStateV2(plan.limits.budgetTokens), createdAt: at, startedAt: null, endedAt: null,
      }, at);
      const record = this.deps.store.getAnyRunById(runId);
      if (!record) throw new Error('The plan could not be saved');
      this.kernel.attach(record);
      return { status: 'proposed', shape: 'graph', runId, nativeId, planRevision: plan.planRevision, plan };
    });
  }

  /** The caller's workflow preset `name`, expanded for `args`, proposed as a workflow plan. */
  private async proposePreset(caller: MultiModelToolCaller, name: unknown, args: unknown, opts: { signal?: AbortSignal }): Promise<GraphProposalResult> {
    const ownerUserId = caller.ownerUserId ?? LOCAL_AGENT_OWNER_ID;
    const workspaceId = caller.nodeId ? getNode(caller.nodeId)?.workspace_id ?? null : null;
    const preset = typeof name === 'string' ? findPreset(ownerUserId, workspaceId, name.trim()) : null;
    if (!preset) {
      throw new MultiModelError('preset_not_found', `No workflow preset here is named ${JSON.stringify(name)}`, 404,
        { path: 'preset', fix: 'Use a preset name from list_ready_models, or propose the plan itself' });
    }
    return this.proposeNormalizedGraph(caller, (ready) => expandPreset(preset, args, ready), opts);
  }

  /**
   * A preset the agent drafted from a workflow run of the caller's, kept in
   * the run's state as its next draft revision until the user saves or
   * discards it on the card. A draft named like an existing preset must say
   * so with `updates`; saving it then overwrites that preset.
   */
  private async proposePresetDraft(caller: MultiModelToolCaller, raw: unknown): Promise<PresetDraftToolResult> {
    const ownerUserId = caller.ownerUserId ?? LOCAL_AGENT_OWNER_ID;
    const nodeId = this.refusal(caller, ownerUserId);
    const fields = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const run = typeof fields.fromRunId === 'string' ? this.deps.store.getRun(ownerUserId, fields.fromRunId) : null;
    if (!run || !isGraphRun(run) || run.callerNodeId !== nodeId) {
      throw draftRejected('presetDraft.fromRunId', 'presetDraft.fromRunId names no workflow run of this chat',
        'Use the runId propose_multi_model_plan returned for the workflow to save');
    }
    const snapshot = await this.deps.readyModels.snapshot(ownerUserId);
    const read = readPresetDraft(fields, this.deps.readyModels.graphRuntimes(snapshot));
    if (!read.ok) throw new GraphPlanRejected(read.errors);
    const { preset } = read;
    const existing = findPreset(ownerUserId, run.workspaceId, preset.name);
    if (fields.updates !== undefined && fields.updates !== preset.name) {
      throw draftRejected('presetDraft.updates', `updates is ${JSON.stringify(fields.updates)}, not the draft's name "${preset.name}"`,
        'Presets keep their names: set updates and name both to the name of the preset to overwrite');
    }
    if (fields.updates !== undefined && !existing) {
      throw new MultiModelError('preset_not_found', `No workflow preset here is named "${preset.name}"`, 404,
        { path: 'presetDraft.updates', fix: 'Leave updates out to save a new preset' });
    }
    if (fields.updates === undefined && existing) {
      throw draftRejected('presetDraft.name', `A preset named "${preset.name}" exists (version ${existing.revision})`,
        `To overwrite it, pass updates: "${preset.name}"; otherwise choose another name`);
    }
    const slotLabels = Object.fromEntries(preset.slots.map((slot) => [slot.key,
      this.deps.readyModels.labelsFor(slot.default.runtime, slot.default.provider ?? null, slot.default.model ?? null)]));
    let draftRevision = 0;
    await this.mutateGraph(run.id, (r) => {
      const answered = r.state.presetDraft?.answered;
      draftRevision = (r.state.presetDraft?.revision ?? 0) + 1;
      r.state.presetDraft = {
        revision: draftRevision, status: 'proposed', preset, slotLabels,
        ...(existing ? { overwrites: { workspaceId: existing.workspaceId, revision: existing.revision } } : {}),
        ...(answered ? { answered } : {}),
      };
    });
    return {
      status: 'preset_proposed', runId: run.id, draftRevision,
      ...(existing ? { overwrites: { name: existing.name, revision: existing.revision } } : {}),
      next: PRESET_DRAFT_NEXT_HINT,
    };
  }

  /** The plan `normalize` reads against the ready runtimes, then each lane's provider and model through resolvePick, which the run keeps. */
  private async validateGraphPlan(ownerUserId: string, normalize: (ready: readonly GraphReadyRuntime[]) => NormalizedPlanV2): Promise<PlanV2> {
    const snapshot = await this.deps.readyModels.snapshot(ownerUserId);
    const normalized = normalize(this.deps.readyModels.graphRuntimes(snapshot));
    if (!normalized.ok) throw new GraphPlanRejected(normalized.errors);
    const { plan } = normalized;
    const errors: GraphPlanError[] = [];
    for (const [index, lane] of plan.lanes.entries()) {
      try {
        const choice = await this.deps.readyModels.resolvePick(ownerUserId,
          { runtimeId: lane.runtime, providerId: lane.provider ?? null, modelId: lane.model ?? null, reasoning: lane.effort ?? null }, snapshot);
        if (choice.providerId) lane.provider = choice.providerId;
        if (choice.modelId) lane.model = choice.modelId;
        if (choice.reasoning) lane.effort = choice.reasoning;
      } catch (error) {
        if (!(error instanceof MultiModelError)) throw error;
        errors.push({
          code: 'plan_invalid', path: `lanes[${index}].${error.message.startsWith('Provider') ? 'provider' : 'model'}`, message: error.message,
          fix: 'Use a provider and model from list_ready_models, or leave them out for the runtime\'s default',
        });
      }
    }
    if (errors.length > 0) throw new GraphPlanRejected(errors);
    return plan;
  }

  /** The caller's turn the proposal belongs to, and the user's message a fork is cut at; refused inside a synthesis or finish. */
  private proposalAnchor(caller: MultiModelToolCaller, nodeId: string, ownerUserId: string): {
    turn: { turnId: string; messageId: string } | null; callerTurnId: string | null; askMessageId: string | null;
  } {
    const turn = this.callerTurn(caller, nodeId, ownerUserId);
    const callerTurnId = turn?.turnId ?? null;
    if (callerTurnId) {
      const role = this.deps.store.turn(callerTurnId)?.role;
      if (role === 'synthesis' || role === 'addendum') throw conflict('refused', 'Write the synthesis as your reply; a new plan needs the user\'s request');
    }
    return { turn, callerTurnId, askMessageId: this.deps.store.askMessageIdFor(nodeId, callerTurnId) };
  }

  /** The turn the tool call belongs to: the caller's own, else the active invocation's. */
  private callerTurn(caller: MultiModelToolCaller, nodeId: string, ownerUserId: string): { turnId: string; messageId: string } | null {
    return caller.turn
      ? { turnId: caller.turn.turnId, messageId: caller.turn.assistantId }
      : this.deps.chat.resolveActiveInvocationAnchor({ runtimeSessionId: caller.runtimeSessionId, nodeId, ownerUserId, runtimeToolCallId: null });
  }

  /** Under the caller lock: refused while a run of the caller runs; every earlier proposal but `revised` is cancelled as replaced. */
  private async replaceProposals(nodeId: string, revised?: string): Promise<void> {
    if (this.deps.store.listRunsForCaller(nodeId, ['running']).length > 0) {
      throw conflict('refused', 'A multi-model run is already running in this thread. Wait for it, or ask the user to stop it');
    }
    for (const older of this.deps.store.listRunsForCaller(nodeId, ['proposed'])) {
      if (older.id === revised) continue;
      await this.kernel.mutate(older.id, (record) => {
        if (record.status !== 'proposed') return false;
        this.end(record, 'cancelled', DETAIL.replaced);
      });
    }
  }

  /** The caller's node id when it may propose; throws the refusal otherwise. */
  private refusal(caller: MultiModelToolCaller, ownerUserId: string): string {
    if (caller.isAgentRun || caller.assistant || caller.maintenance || !caller.nodeId) {
      throw conflict('refused', 'Multi-model plans can only be proposed from an ordinary chat');
    }
    const nodeId = caller.nodeId;
    if (isScheduledOnlyThread(nodeId)) throw conflict('refused', 'Multi-model plans cannot be proposed from a scheduled thread');
    if (this.deps.store.runOfNodeOrAncestor(nodeId) !== null) {
      throw conflict('refused', 'This thread is a branch of a multi-model plan; only the thread that started the plan can start one');
    }
    const binding = getNodeSessionBinding(nodeId, ownerUserId);
    const node = getNode(nodeId);
    if (!binding || binding.nodeId !== nodeId || !node || node.kind !== 'chat'
      || (caller.workspaceId !== null && caller.workspaceId !== node.workspace_id)
      || callerUnavailable(nodeId, node.workspace_id) !== null) {
      throw conflict('refused', 'This chat is not available for a multi-model plan');
    }
    if (this.deps.store.listRunsForCaller(nodeId, ['running']).length > 0) {
      throw conflict('refused', 'A multi-model run is already running in this thread. Wait for it, or ask the user to stop it');
    }
    return nodeId;
  }

  private async validatePlan(ownerUserId: string, args: unknown): Promise<MultiModelPlan> {
    // One probe of the runtimes for every pick and the error's ready list: a slow runtime costs its timeout once.
    let snapshot: Promise<ReadySnapshot> | undefined;
    const ready = () => (snapshot ??= this.deps.readyModels.snapshot(ownerUserId));
    const withReadyList = async (error: MultiModelError) => this.withReadyList(ownerUserId, error, await ready());
    const raw = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : null;
    if (!raw) throw await withReadyList(invalid('Arguments must be an object'));
    const title = raw.title === undefined ? '' : typeof raw.title === 'string' ? raw.title.trim() : null;
    if (title === null || title.length > MULTI_MODEL_LIMITS.title) throw await withReadyList(invalid(`title must be a string of at most ${MULTI_MODEL_LIMITS.title} characters`));
    if (!Array.isArray(raw.threads) || raw.threads.length < 1 || raw.threads.length > MULTI_MODEL_LIMITS.threads) {
      throw await withReadyList(invalid(`threads must list 1-${MULTI_MODEL_LIMITS.threads} branches`));
    }
    const reviewRounds = raw.reviewRounds === undefined ? 1 : raw.reviewRounds;
    if (typeof reviewRounds !== 'number' || !Number.isInteger(reviewRounds) || reviewRounds < 0 || reviewRounds > MULTI_MODEL_LIMITS.reviewRounds) {
      throw await withReadyList(invalid(`reviewRounds must be an integer 0-${MULTI_MODEL_LIMITS.reviewRounds}`));
    }
    const contextOf = (value: unknown, field: string): MultiModelContext => {
      if (value === undefined) return 'fresh';
      if (value === 'fork' || value === 'fresh') return value;
      throw invalid(`${field} must be "fork" or "fresh"`);
    };
    const optionalString = (value: unknown, field: string): string | null => {
      if (value === undefined || value === null) return null;
      if (typeof value !== 'string' || value.length > 200) throw invalid(`${field} must be a string`);
      return value.trim() || null;
    };
    const threads: MultiModelThreadPlan[] = [];
    try {
      for (const [index, item] of raw.threads.entries()) {
        const field = `threads[${index}]`;
        const thread = item && typeof item === 'object' && !Array.isArray(item) ? item as Record<string, unknown> : null;
        if (!thread || typeof thread.runtime !== 'string' || !thread.runtime.trim()) throw invalid(`${field}.runtime must be a runtime id from list_ready_models`);
        const prompt = typeof thread.prompt === 'string' ? thread.prompt.trim() : '';
        if (!prompt || prompt.length > MULTI_MODEL_LIMITS.prompt) throw invalid(`${field}.prompt must be 1-${MULTI_MODEL_LIMITS.prompt} characters`);
        const pick: MultiModelModelPick = {
          runtimeId: thread.runtime.trim(),
          providerId: optionalString(thread.provider, `${field}.provider`),
          modelId: optionalString(thread.model, `${field}.model`),
          reasoning: optionalString(thread.reasoning, `${field}.reasoning`),
        };
        const context = contextOf(thread.context, `${field}.context`);
        const choice = await this.deps.readyModels.resolvePick(ownerUserId, pick, await ready());
        if (threads.some((other) => sameModel(other, choice))) {
          throw new MultiModelError('duplicate_model', `${field} repeats ${choice.runtimeLabel} · ${choice.modelLabel}; each branch needs a different model`, 409);
        }
        threads.push({ ...choice, key: `t${index + 1}`, context, prompt, removed: false, addedByUser: false });
      }
      const sharedPrompt = raw.sharedPrompt === undefined ? threads[0].prompt
        : typeof raw.sharedPrompt === 'string' && raw.sharedPrompt.trim().length <= MULTI_MODEL_LIMITS.prompt ? raw.sharedPrompt.trim() || threads[0].prompt : null;
      if (sharedPrompt === null) throw invalid(`sharedPrompt must be at most ${MULTI_MODEL_LIMITS.prompt} characters`);
      const sharedContext = raw.sharedContext === undefined ? threads[0].context : contextOf(raw.sharedContext, 'sharedContext');
      return {
        version: 1,
        title,
        askPreview: '',
        reviewRounds: reviewRounds as 0 | 1 | 2,
        sharedPrompt,
        sharedContext,
        threads,
        nextAddedKey: 1,
        caller: { runtimeId: '', runtimeLabel: '', modelLabel: '' },
      };
    } catch (error) {
      throw error instanceof MultiModelError ? await withReadyList(error) : error;
    }
  }

  /** The same error with the compact ready list appended, so the agent can correct itself. */
  private async withReadyList(ownerUserId: string, error: MultiModelError, snapshot: ReadySnapshot): Promise<MultiModelError> {
    let ready = '';
    try {
      const dto = await this.deps.readyModels.list(ownerUserId, undefined, snapshot);
      ready = dto.runtimes.map((runtime) => {
        const models = runtime.providers
          ? runtime.providers.map((provider) => `${provider.providerId}: ${provider.models.slice(0, 6).map((model) => model.modelId).join(', ') || runtime.defaultModelId || 'default'}`).join('; ')
          : runtime.models.slice(0, 8).map((model) => model.modelId).join(', ') || runtime.defaultModelId || 'default';
        return `${runtime.runtimeId} (${models})`;
      }).join(' | ');
    } catch (listError) {
      log.warn('chat', 'multi-model ready list failed', { error: errorText(listError) });
    }
    return ready ? new MultiModelError(error.code, `${error.message}. Ready: ${ready}`, error.status) : error;
  }

  // ---- Routes ---------------------------------------------------------------

  async readyModelsFor(ownerUserId: string, _workspaceId: string): Promise<ReadyModelsDto> {
    return this.deps.readyModels.list(ownerUserId);
  }

  async editPlan(ownerUserId: string, runId: string, edit: MultiModelPlanEdit): Promise<WorkflowRunDtoV1> {
    this.kernel.requireRun(ownerUserId, runId);
    const choice = edit.op === 'add' || edit.op === 'replace' ? await this.deps.readyModels.resolvePick(ownerUserId, edit.pick) : null;
    let unavailable = null as MultiModelError | null;
    const record = await this.mutate(runId, (r) => {
      if (r.status !== 'proposed') throw conflict('not_proposed', 'The plan has already started or ended');
      if (this.cancelIfCallerGone(r)) {
        unavailable = conflict('caller_unavailable', r.state.statusDetail ?? DETAIL.removed);
        return;
      }
      const rows = r.plan.threads;
      const live = rows.filter((row) => !row.removed);
      const row = edit.op === 'add' ? null : rows.find((candidate) => candidate.key === edit.key);
      if (edit.op !== 'add' && !row) throw notFound();
      if (edit.op === 'remove') {
        row!.removed = true;
      } else if (edit.op === 'restore') {
        if (!row!.removed) return false;
        if (live.length >= MULTI_MODEL_LIMITS.threads) throw conflict('limit', `A plan has at most ${MULTI_MODEL_LIMITS.threads} models`);
        if (live.some((other) => sameModel(other, row!))) throw new MultiModelError('duplicate_model', `${label(row!)} is already in the plan`, 409);
        row!.removed = false;
      } else if (edit.op === 'replace') {
        if (live.some((other) => other.key !== row!.key && sameModel(other, choice!))) {
          throw new MultiModelError('duplicate_model', `${choice!.runtimeLabel} · ${choice!.modelLabel} is already in the plan`, 409);
        }
        Object.assign(row!, choice!);
      } else {
        if (live.length >= MULTI_MODEL_LIMITS.threads || rows.length >= MULTI_MODEL_LIMITS.rows) {
          throw conflict('limit', `A plan has at most ${MULTI_MODEL_LIMITS.threads} models`);
        }
        if (live.some((other) => sameModel(other, choice!))) {
          throw new MultiModelError('duplicate_model', `${choice!.runtimeLabel} · ${choice!.modelLabel} is already in the plan`, 409);
        }
        rows.push({ ...choice!, key: `a${r.plan.nextAddedKey}`, prompt: r.plan.sharedPrompt, context: r.plan.sharedContext, removed: false, addedByUser: true });
        r.plan.nextAddedKey += 1;
      }
    });
    if (unavailable) throw unavailable;
    return this.kernel.runOf(record);
  }

  async startRun(ownerUserId: string, runId: string): Promise<WorkflowRunDtoV1> {
    const first = this.kernel.requireRun(ownerUserId, runId);
    return this.kernel.withCaller(first.callerNodeId, async () => {
      let unavailable = null as MultiModelError | null;
      const record = await this.mutate(runId, (r, fx) => {
        if (r.status === 'running') return false;
        if (r.status !== 'proposed') throw conflict('not_proposed', 'The plan has already ended');
        const rows = r.plan.threads.filter((row) => !row.removed);
        if (rows.length === 0) throw invalid('Add a model first');
        if (this.cancelIfCallerGone(r)) {
          unavailable = conflict('caller_unavailable', r.state.statusDetail ?? DETAIL.removed);
          return;
        }
        if (this.otherRunning(r)) throw conflict('already_running', 'Another multi-model run is already running in this chat');
        r.status = 'running';
        r.startedAt = this.now();
        r.endedAt = null;
        r.state.currentStep = 0;
        r.state.statusDetail = null;
        r.state.cancelRequested = false;
        for (const row of rows) {
          const steps = Array.from({ length: 1 + r.plan.reviewRounds }, emptyStep);
          queueStep(steps[0]);
          r.state.threads[row.key] = {
            key: row.key, childNodeId: null, previousChildNodeIds: [], generation: 0, steps,
            stopRequested: false, late: false, addendumTurnId: null,
          };
          fx.push(() => this.kernel.enqueueLaunch(runId, row.key));
        }
      });
      if (unavailable) throw unavailable;
      return this.kernel.runOf(record);
    });
  }

  async cancelProposal(ownerUserId: string, runId: string): Promise<WorkflowRunDtoV1> {
    this.kernel.requireRun(ownerUserId, runId);
    const record = await this.kernel.mutate(runId, (r) => {
      if (r.status === 'cancelled' && r.startedAt === null) return false;
      if (r.status !== 'proposed') throw conflict('not_proposed', 'The plan has already started or ended');
      this.end(r, 'cancelled', null);
    });
    return this.kernel.runOf(record);
  }

  /** Stop all: a multi-model run's, or a workflow run's, paused for its budget too. */
  async stopAll(ownerUserId: string, runId: string): Promise<WorkflowRunDtoV1> {
    this.kernel.requireRun(ownerUserId, runId);
    const record = await this.kernel.mutate(runId, (r, fx) => {
      if (r.status === 'cancelled') return false;
      if (r.status !== 'running') throw conflict('not_running', 'This run is not running');
      if (isGraphRun(r)) this.graph.stop(r, fx, DETAIL.stopped);
      else this.applyStopAll(r, fx, DETAIL.stopped);
    });
    return this.kernel.runOf(record);
  }

  /**
   * A workflow plan's Start, with the autonomy the user confirmed on its card
   * (never above the caller's own) and an optional token budget. Refused with
   * revision_mismatch when the plan changed since the card showed
   * `expectedRevision`.
   */
  async startRunV2(ownerUserId: string, runId: string, opts: {
    expectedRevision: number; autonomy: { mode: ChatPermissionMode; approveForMe: boolean }; budgetTokens?: number;
  }): Promise<WorkflowRunDtoV1> {
    const first = this.kernel.requireRun(ownerUserId, runId);
    if (opts.budgetTokens !== undefined && (!Number.isSafeInteger(opts.budgetTokens) || opts.budgetTokens <= 0)) {
      throw invalid('budgetTokens must be a whole number of tokens above 0');
    }
    return this.kernel.withCaller(first.callerNodeId, async () => {
      let unavailable = null as MultiModelError | null;
      const record = await this.mutateGraph(runId, (r, fx) => {
        if (r.status === 'running') return false;
        if (r.status !== 'proposed') throw conflict('not_proposed', 'The plan has already ended');
        if (r.plan.planRevision !== opts.expectedRevision) {
          throw new MultiModelError('revision_mismatch', `The plan changed; review revision ${r.plan.planRevision} before starting it`, 409);
        }
        if (this.cancelIfCallerGone(r)) {
          unavailable = conflict('caller_unavailable', r.state.statusDetail ?? DETAIL.removed);
          return;
        }
        if (this.otherRunning(r)) throw conflict('already_running', 'Another multi-model run is already running in this chat');
        this.graph.start(r, fx, opts);
      });
      if (unavailable) throw unavailable;
      return this.kernel.runOf(record);
    });
  }

  /**
   * The user saves the run's preset draft `draftRevision`: a new preset for
   * every workspace of the owner's, or the one it overwrites, one revision up.
   */
  async confirmPresetDraft(ownerUserId: string, runId: string, draftRevision: number): Promise<WorkflowRunDtoV1> {
    this.kernel.requireRun(ownerUserId, runId);
    let saved: SavePresetResult | undefined;
    return this.kernel.runOf(await this.mutateGraph(runId, (r) => {
      const draft = openDraft(r, draftRevision);
      // A save the run's write lost is tried again after a reload; the preset is saved once.
      saved ??= savePreset({ ownerUserId, workspaceId: draft.overwrites?.workspaceId ?? null }, draft.preset, this.now(), draft.overwrites?.revision);
      if (!saved.ok) {
        throw new MultiModelError('revision_mismatch', saved.code === 'name_taken'
          ? `A preset named "${draft.preset.name}" was saved after this draft; ask for a draft that updates it`
          : `The preset "${draft.preset.name}" changed after this draft; ask for a new draft`, 409);
      }
      answerDraft(draft, 'saved', saved.preset.revision);
    }));
  }

  async discardPresetDraft(ownerUserId: string, runId: string, draftRevision: number): Promise<WorkflowRunDtoV1> {
    this.kernel.requireRun(ownerUserId, runId);
    return this.kernel.runOf(await this.mutateGraph(runId, (r) => { answerDraft(openDraft(r, draftRevision), 'discarded'); }));
  }

  /** The user skips a workflow step: skipped at once, its approval withdrawn, then its turn cancelled. */
  async skipStep(ownerUserId: string, runId: string, stepId: string): Promise<WorkflowRunDtoV1> {
    this.kernel.requireRun(ownerUserId, runId);
    return this.kernel.runOf(await this.mutateGraph(runId, (r, fx) => this.graph.skip(r, stepId, fx)));
  }

  /** A workflow run paused for its budget goes on with half of its first limit more. */
  async continueBudget(ownerUserId: string, runId: string): Promise<WorkflowRunDtoV1> {
    this.kernel.requireRun(ownerUserId, runId);
    return this.kernel.runOf(await this.mutateGraph(runId, (r, fx) => this.graph.continueBudget(r, fx)));
  }

  async retryRun(ownerUserId: string, runId: string): Promise<WorkflowRunDtoV1> {
    const first = this.kernel.requireRun(ownerUserId, runId);
    if (isGraphRun(first)) {
      return this.kernel.withCaller(first.callerNodeId, async () => this.kernel.runOf(await this.mutateGraph(runId, (r, fx) => this.graph.retry(r, fx))));
    }
    return this.kernel.withCaller(first.callerNodeId, async () => {
      const record = await this.mutate(runId, (r, fx) => {
        if (r.status === 'running') return false;
        if (r.startedAt === null) throw conflict('not_running', 'This plan was never started');
        const lastAddendum = r.state.addenda.at(-1);
        const addendumRetry = r.status === 'completed' && !!lastAddendum && MULTI_MODEL_SYNTHESIS_RETRYABLE.has(lastAddendum.status);
        // A completed run re-runs the rows whose last run step failed (not one the user stopped): they come back
        // late, so advance() writes them an addendum.
        const rowRetry = r.status === 'completed' && liveThreads(r).some(({ state }) => this.rerunnable(state, latestRunIndex(state)));
        if (r.status === 'completed' && !addendumRetry && !rowRetry) throw conflict('not_running', 'Nothing in this run needs a retry');
        if (r.status === 'proposed') throw conflict('not_running', 'This plan was never started');
        this.reopenForRetry(r);
        const current = r.state.currentStep;
        for (const { plan, state } of liveThreads(r)) {
          const index = current <= r.plan.reviewRounds ? current : latestRunIndex(state);
          if (!this.rerunnable(state, index)) continue;
          this.queueRetry(r, plan.key, index, fx);
        }
        if (MULTI_MODEL_SYNTHESIS_RETRYABLE.has(r.state.synthesis.status)) r.state.synthesis.status = 'pending';
        if (addendumRetry) {
          lastAddendum!.status = 'pending';
          for (const key of lastAddendum!.keys) {
            const thread = r.state.threads[key];
            if (thread) thread.addendumTurnId = null;
          }
        }
        this.advance(r, fx);
      });
      return this.kernel.runOf(record);
    });
  }

  async stopThread(ownerUserId: string, runId: string, key: string): Promise<WorkflowRunDtoV1> {
    this.kernel.requireRun(ownerUserId, runId);
    const record = await this.mutate(runId, (r, fx) => {
      const thread = this.requireThread(r, key);
      if (!threadInFlight(thread)) throw conflict('not_running', 'This branch has nothing running');
      thread.stopRequested = true;
      thread.steps.forEach((step) => {
        if (!inFlight(step)) return;
        if (step.turnId === null) this.endStep(step, 'stopped', null);
        else this.kernel.requestCancel(fx, thread.childNodeId!, step.turnId);
      });
      this.advance(r, fx);
    });
    return this.kernel.runOf(record);
  }

  async retryThread(ownerUserId: string, runId: string, key: string): Promise<WorkflowRunDtoV1> {
    const first = this.kernel.requireRun(ownerUserId, runId);
    return this.kernel.withCaller(first.callerNodeId, async () => {
      const record = await this.mutate(runId, (r, fx) => {
        const thread = this.requireThread(r, key);
        if (threadInFlight(thread)) throw conflict('thread_busy', 'This branch is still running');
        if (!multiModelStepsRetryable(thread.steps)) throw conflict('thread_not_retryable', 'This branch has nothing to retry');
        const index = latestRunIndex(thread);
        if (!this.retryAllowed(thread, index)) throw conflict('thread_not_retryable', 'This branch was deleted; replace its model to run it again');
        this.reopenForRetry(r);
        this.queueRetry(r, key, index, fx);
        this.advance(r, fx);
      });
      return this.kernel.runOf(record);
    });
  }

  async replaceThread(ownerUserId: string, runId: string, key: string, pick: MultiModelModelPick): Promise<WorkflowRunDtoV1> {
    const first = this.kernel.requireRun(ownerUserId, runId);
    const choice = await this.deps.readyModels.resolvePick(ownerUserId, pick);
    return this.kernel.withCaller(first.callerNodeId, async () => {
      const record = await this.mutate(runId, (r, fx) => {
        const thread = this.requireThread(r, key);
        if (threadInFlight(thread)) throw conflict('thread_busy', 'This branch is still running');
        if (!multiModelStepsReplaceable(thread.steps)) throw conflict('thread_not_retryable', 'This branch cannot be replaced now');
        const row = r.plan.threads.find((candidate) => candidate.key === key)!;
        if (r.plan.threads.some((other) => !other.removed && other.key !== key && sameModel(other, choice))) {
          throw new MultiModelError('duplicate_model', `${choice.runtimeLabel} · ${choice.modelLabel} is already in the plan`, 409);
        }
        this.reopenForRetry(r);
        Object.assign(row, choice);
        this.forgetUserStops(thread);
        thread.stopRequested = false;
        if (thread.childNodeId) thread.previousChildNodeIds.push(thread.childNodeId);
        // Every new branch gets a new generation, so its turn ids never repeat an earlier branch's.
        thread.generation += 1;
        thread.childNodeId = `n-${this.newUuid()}`;
        thread.steps = thread.steps.map(emptyStep);
        queueStep(thread.steps[0]);
        this.markLate(r, thread, 0);
        if (thread.late) {
          // A late row never joins a review round that already started: those steps are skipped, not left pending.
          const started = Math.min(r.state.currentStep, r.plan.reviewRounds);
          for (let round = 1; round <= started; round += 1) this.endStep(thread.steps[round], 'skipped', JOINED_LATE);
        }
        fx.push(() => this.kernel.enqueueLaunch(runId, key));
        this.advance(r, fx);
      });
      return this.kernel.runOf(record);
    });
  }

  private requireThread(record: MultiModelRunRecord, key: string): MultiModelThreadState {
    const thread = record.state.threads[key];
    const row = record.plan.threads.find((candidate) => candidate.key === key);
    if (!row || row.removed) throw notFound();
    if (!thread) throw conflict('not_running', 'The plan has not started');
    return thread;
  }

  /**
   * proposed: Start/Cancel (a workflow plan Cancel only: its Start needs the
   * autonomy the user confirms); running: Stop all; a workflow run paused for
   * its budget: Continue and Stop; otherwise none. Registered only on change
   * (each registration commits).
   */
  private syncControls(record: AnyRunRecord): void {
    const graph = isGraphRun(record);
    const kind = record.status === 'proposed' ? 'proposed'
      : record.status === 'running' ? (graph && record.state.phase === 'paused' ? 'paused' : 'running') : 'none';
    if (this.controls.get(record.id) === kind) return;
    this.controls.set(record.id, kind);
    const { ownerUserId, id } = record;
    const stop = async () => { await this.stopAll(ownerUserId, id); };
    this.deps.hub.registerControls(ownerUserId, 'michi', record.nativeId, kind === 'proposed'
      ? { ...(graph ? {} : { resume: async () => { await this.startRun(ownerUserId, id); } }), stop: async () => { await this.cancelProposal(ownerUserId, id); } }
      : kind === 'paused' ? { resume: async () => { await this.continueBudget(ownerUserId, id); }, stop }
      : kind === 'running' ? { stop } : {});
  }

  // ---- State transitions (synchronous, over the record inside mutate) ----

  private otherRunning(record: AnyRunRecord): boolean {
    return this.deps.store.listRunsForCaller(record.callerNodeId, ['running']).some((other) => other.id !== record.id);
  }

  /** A proposed plan whose caller is gone is cancelled; true when it was. */
  private cancelIfCallerGone(record: AnyRunRecord): boolean {
    const gone = callerUnavailable(record.callerNodeId, record.workspaceId);
    if (!gone) return false;
    this.end(record, 'cancelled', gone === 'moved' ? DETAIL.moved : DETAIL.removed);
    return true;
  }

  private finish(record: MultiModelRunRecord, phase: MultiModelPhase, detail: string | null): void {
    record.status = phase;
    record.endedAt = this.now();
    record.state.statusDetail = detail;
    this.kernel.mirror.withdrawAll(record.nativeId);
  }

  /**
   * A Retry (the run's or a row's) or a row's Replace in a finished run
   * reopens it (under the caller lock) when its turns have settled, its
   * caller is still there, and no other run of the caller is running.
   */
  private reopenForRetry(record: MultiModelRunRecord): void {
    if (record.status === 'running') return;
    if (this.deps.store.openTurns(record.id).length > 0) throw conflict('thread_busy', 'Still stopping the branches. Try again in a moment.');
    const gone = callerUnavailable(record.callerNodeId, record.workspaceId);
    if (gone) throw conflict('caller_unavailable', gone === 'moved' ? DETAIL.moved : DETAIL.removed);
    if (this.otherRunning(record)) throw conflict('already_running', 'Another multi-model run is already running in this chat');
    this.reopen(record);
  }

  /** A finished run goes back to running for a retry. */
  private reopen(record: MultiModelRunRecord): void {
    record.status = 'running';
    record.endedAt = null;
    record.state.cancelRequested = false;
    record.state.statusDetail = null;
    if (MULTI_MODEL_SYNTHESIS_RETRYABLE.has(record.state.synthesis.status)) record.state.synthesis.status = 'pending';
  }

  private endStep(step: MultiModelStepState, status: MultiModelStepStatus, error: string | null): void {
    step.status = status;
    step.endedAt = this.now();
    step.error = error;
  }

  private forgetUserStops(thread: MultiModelThreadState): void {
    for (const step of thread.steps) if (step.turnId) this.kernel.userStopped.delete(step.turnId);
  }

  private markLate(record: MultiModelRunRecord, thread: MultiModelThreadState, index: number): void {
    if (index === record.state.currentStep) return;
    thread.late = true;
    thread.addendumTurnId = null;
  }

  /** A review needs the branch that wrote the answer; a deleted branch's answer step is re-run on a new one (launchChild). */
  private retryAllowed(thread: MultiModelThreadState, index: number): boolean {
    return index === 0 || !childGone(thread);
  }

  /** Run Retry re-runs step `index` of the row: it failed, was cancelled or interrupted (a user's stop stays), and may run again. */
  private rerunnable(thread: MultiModelThreadState, index: number): boolean {
    const step = thread.steps[index];
    return !!step && RERUNNABLE.has(step.status) && this.retryAllowed(thread, index);
  }

  /** Queue a new attempt of step `index`: through the open queue for a step 0 without a usable child, else directly. */
  private queueRetry(record: MultiModelRunRecord, key: string, index: number, fx: Effects): void {
    const thread = record.state.threads[key];
    const previousTurn = thread.steps[index].turnId;
    this.forgetUserStops(thread);
    thread.stopRequested = false;
    this.markLate(record, thread, index);
    queueStep(thread.steps[index]);
    if (index === 0 && (previousTurn === null || thread.childNodeId === null || !childAvailable(thread.childNodeId))) {
      fx.push(() => this.kernel.enqueueLaunch(record.id, key));
    } else {
      this.startStepTurn(record, key, index, fx);
    }
  }

  private applyStopAll(record: MultiModelRunRecord, fx: Effects, detail: string): void {
    record.state.cancelRequested = true;
    for (const { state } of liveThreads(record)) {
      for (const step of state.steps) {
        if (!inFlight(step)) continue;
        if (step.turnId === null) this.endStep(step, 'cancelled', null);
        else this.kernel.requestCancel(fx, state.childNodeId!, step.turnId);
      }
    }
    const { synthesis } = record.state;
    if (SYNTHESIS_LIVE.has(synthesis.status) && synthesis.turnId) this.kernel.requestCancel(fx, record.callerNodeId, synthesis.turnId);
    for (const addendum of record.state.addenda) {
      if (SYNTHESIS_LIVE.has(addendum.status)) this.kernel.requestCancel(fx, record.callerNodeId, addendum.turnId);
    }
    this.finish(record, 'cancelled', detail);
  }

  private mayStartOn(record: MultiModelRunRecord | undefined, key: string | null): boolean {
    if (!record || record.status !== 'running' || record.state.cancelRequested || this.deps.chat.isShuttingDown()) return false;
    if (callerUnavailable(record.callerNodeId, record.workspaceId) !== null) return false;
    if (key === null) return true;
    const thread = record.state.threads[key];
    return !!thread && !thread.stopRequested && !childGone(thread);
  }

  private mayStart(runId: string, key: string | null): boolean {
    const record = this.records.get(runId);
    return !isGraphRun(record) && this.mayStartOn(record, key);
  }

  /** A queued step the open queue refused to launch settles without a child. */
  private settleUnlaunched(thread: MultiModelThreadState): void {
    const gone = thread.childNodeId !== null && childRowExists(thread.childNodeId) && !childAvailable(thread.childNodeId);
    const status: MultiModelStepStatus = this.deps.chat.isShuttingDown() ? 'interrupted'
      : thread.stopRequested || gone ? 'stopped' : 'cancelled';
    this.endStep(thread.steps[0], status, gone && !thread.stopRequested ? BRANCH_DELETED : null);
  }

  private advance(record: MultiModelRunRecord, fx: Effects): void {
    const { state, plan } = record;
    if (record.status !== 'running' || state.cancelRequested) return;
    // Shutdown settles the killed turns interrupted; the run stays as it is, for restart recovery to interrupt it.
    if (this.deps.chat.isShuttingDown()) return;
    const gone = callerUnavailable(record.callerNodeId, record.workspaceId);
    if (gone) {
      this.applyStopAll(record, fx, gone === 'moved' ? DETAIL.moved : DETAIL.removed);
      return;
    }
    const threads = liveThreads(record);
    for (const { state: thread } of threads) {
      if (!childGone(thread)) continue;
      const wasStopped = thread.stopRequested;
      thread.stopRequested = true;
      let marked = false;
      for (const step of thread.steps) {
        if (!inFlight(step)) continue;
        if (step.turnId) this.kernel.requestCancel(fx, thread.childNodeId!, step.turnId);
        this.endStep(step, 'stopped', BRANCH_DELETED);
        marked = true;
      }
      const pending = thread.steps.find((step) => step.status === 'pending');
      if (!wasStopped && !marked && pending) this.endStep(pending, 'stopped', BRANCH_DELETED);
    }
    const rounds = plan.reviewRounds;
    let current = state.currentStep;
    if (current <= rounds) {
      // A row not yet launched holds the round too; a late row never joins a round that started without it.
      const blocking = (thread: MultiModelThreadState) => inFlight(thread.steps[current])
        || (!thread.late && thread.steps[current]?.status === 'pending');
      if (threads.some(({ state: thread }) => blocking(thread))) return;
      const next = current + 1;
      if (next <= rounds) {
        const eligible = threads.filter(({ state: thread }) => thread.steps[current]?.status === 'completed' && thread.childNodeId
          && !thread.stopRequested && childAvailable(thread.childNodeId));
        if (eligible.length >= 2) {
          for (const { plan: row, state: thread } of threads) {
            const step = thread.steps[next];
            if (!step || step.status !== 'pending') continue;
            if (eligible.some((entry) => entry.plan.key === row.key)) {
              queueStep(step);
              this.startStepTurn(record, row.key, next, fx);
            } else {
              this.endStep(step, 'skipped', this.reasonFor(thread));
            }
          }
          state.currentStep = next;
          return;
        }
        for (const { state: thread } of threads) {
          // A row with no answer keeps its own reason (the synthesis and the card show it).
          const reason = latestCompletedIndex(thread) >= 0 ? ONE_ANSWER : this.reasonFor(thread);
          for (let index = next; index <= rounds; index += 1) {
            if (thread.steps[index]?.status === 'pending') this.endStep(thread.steps[index], 'skipped', reason);
          }
        }
      }
      state.currentStep = rounds + 1;
      current = state.currentStep;
    }
    const synthesis = state.synthesis;
    if (SYNTHESIS_LIVE.has(synthesis.status)) return;
    if (synthesis.status !== 'completed') {
      if (synthesis.status !== 'pending') return;
      if (threads.some(({ state: thread }) => threadInFlight(thread))) return;
      const finals = threads.filter(({ state: thread }) => latestCompletedIndex(thread) >= 0);
      if (finals.length === 0) {
        this.finish(record, 'failed', DETAIL.noAnswer);
        return;
      }
      this.startSynthesis(record, fx);
      return;
    }
    if (state.addenda.some((addendum) => SYNTHESIS_LIVE.has(addendum.status))) return;
    if (threads.some(({ state: thread }) => threadInFlight(thread))) return;
    const late = threads.filter(({ state: thread }) => {
      const index = latestCompletedIndex(thread);
      return thread.late && thread.addendumTurnId === null && index >= 0
        && (thread.steps[index].endedAt ?? 0) > (synthesis.startedAt ?? 0);
    });
    if (late.length > 0) {
      this.startAddendum(record, late.map(({ plan: row }) => row.key), fx);
      return;
    }
    const phase = this.terminalPhase(state);
    if (phase) this.finish(record, phase.phase, phase.detail);
  }

  /** The run's end state when nothing is left to do; null while it is not terminal. Never starts turns. */
  private terminalPhase(state: MultiModelRunState): { phase: MultiModelPhase; detail: string | null } | null {
    const threads = Object.values(state.threads);
    if (state.synthesis.status === 'completed') {
      const last = state.addenda.at(-1);
      const detail = !last ? null
        : last.status === 'failed' ? `Couldn't add the late answers: ${last.error ?? 'unknown error'}`
        : last.status === 'cancelled' ? DETAIL.addendumStopped
        : last.status === 'interrupted' ? "Couldn't add the late answers: Michi restarted while it ran"
        : null;
      return { phase: 'completed', detail };
    }
    if (state.synthesis.status === 'failed') {
      return { phase: 'failed', detail: `Couldn't write the synthesis: ${state.synthesis.error ?? 'unknown error'}` };
    }
    if (threads.every((thread) => latestCompletedIndex(thread) < 0 && !threadInFlight(thread))) {
      return { phase: 'failed', detail: DETAIL.noAnswer };
    }
    return null;
  }

  /** Why a thread did not take part (synthesis "missing", review skip reasons). */
  private reasonFor(thread: MultiModelThreadState): string {
    const index = latestRunIndex(thread);
    const step = thread.steps[index];
    if (!step) return 'It did not start';
    const where = `step ${index + 1}`;
    if (step.status === 'failed') return `Failed in ${where}: ${step.error ?? 'unknown error'}`;
    if (step.status === 'stopped') return step.error ? `Stopped in ${where}: ${step.error}` : `Stopped by you in ${where}`;
    if (step.status === 'cancelled') return `Cancelled in ${where}`;
    if (step.status === 'interrupted') return `Interrupted in ${where}`;
    const skipped = thread.steps.slice(index + 1).find((later) => later.status === 'skipped');
    if (skipped) return skipped.error ?? 'Skipped';
    return `Did not finish ${where}`;
  }

  // ---- Turns ----------------------------------------------------------------

  private stepTurnId(record: MultiModelRunRecord, key: string, thread: MultiModelThreadState, index: number): string {
    return `mm-${record.nativeId.slice(3)}-${key}-g${thread.generation}-s${index}-a${thread.steps[index].attempt}`;
  }

  private planSource(record: MultiModelRunRecord, plan: Omit<ThreadMessagePlanSource, 'runId'>, hop: number): DurableMessageMetadata {
    const callerTitle = getNode(record.callerNodeId)?.title ?? null;
    return {
      threadMessage: {
        fromNodeId: record.callerNodeId,
        fromTitle: sanitizeThreadTitle(callerTitle),
        hop,
        plan: { runId: record.id, ...plan },
      },
    };
  }

  /**
   * The open queue's job for a row's step 0: create its branch (or reuse a
   * kept one), record the turn and start it; the queue moves on once the
   * turn began.
   */
  private launchChild(runId: string, key: string): Promise<void> {
    return this.kernel.serialOpen(async () => {
      let launch = null as { childNodeId: string; create: boolean; permissionMode: MultiModelRunState['permissionMode']; approveForMe: boolean } | null;
      let record = await this.mutate(runId, (r, fx) => {
        const thread = r.state.threads[key];
        if (!thread || thread.steps[0]?.status !== 'queued' || thread.steps[0].turnId !== null) return false;
        if (!this.mayStartOn(r, key)) {
          this.settleUnlaunched(thread);
          this.advance(r, fx);
          return;
        }
        if (thread.childNodeId !== null && childRowExists(thread.childNodeId) && !childAvailable(thread.childNodeId)) {
          // A kept branch that was deleted (or purged: its row stays until GC) is not reused: the row gets a new one.
          thread.previousChildNodeIds.push(thread.childNodeId);
          thread.generation += 1;
          thread.childNodeId = null;
        }
        if (thread.childNodeId === null) thread.childNodeId = `n-${this.newUuid()}`;
        const permUser = process.env.MICHI_CLOUD === '1' ? r.ownerUserId : undefined;
        // The card shows the caller's effective mode; the branch copies the caller's own setting, so it follows
        // the global setting as the caller does (a branch written the global mode would keep it once that is off).
        r.state.permissionMode = resolveChatPermissionMode(r.callerNodeId, permUser);
        r.state.approveForMe = resolveChatApproveForMe(r.callerNodeId, permUser);
        const own = readNodePermissionSetting(r.callerNodeId, permUser);
        launch = { childNodeId: thread.childNodeId, create: !getNode(thread.childNodeId), permissionMode: own.mode, approveForMe: own.approveForMe };
      });
      if (!launch) return;
      const { childNodeId, create, permissionMode, approveForMe } = launch;
      const row = record.plan.threads.find((candidate) => candidate.key === key)!;
      let opened: { session: AgentSession; release(): void; inheritedUnavailable: boolean };
      try {
        if (create) {
          const child = await this.deps.createChild({
            ownerUserId: record.ownerUserId, callerNodeId: record.callerNodeId, runId, childNodeId, permissionMode, approveForMe,
            choice: row, context: row.context, askMessageId: record.askMessageId, title: label(row),
          });
          opened = { session: child.session, release: child.release, inheritedUnavailable: row.context === 'fork' && child.forkKind === 'fresh' };
        } else {
          // A branch kept from an earlier attempt: reopen its session (already inside the open queue).
          const session = await this.deps.ensureSession({ ownerUserId: record.ownerUserId, workspaceId: record.workspaceId, nodeId: childNodeId });
          if (!session) throw new Error('its session is no longer available');
          opened = { session, release: await this.deps.acquireRestoreLock(childNodeId), inheritedUnavailable: getNode(childNodeId)?.fresh_context === 1 && row.context === 'fork' };
        }
      } catch (error) {
        await this.mutate(runId, (r, fx) => {
          const thread = r.state.threads[key];
          if (!thread || thread.childNodeId !== childNodeId || thread.steps[0].status !== 'queued') return false;
          thread.childNodeId = getNode(childNodeId) ? childNodeId : null;
          this.endStep(thread.steps[0], 'failed', clamp(`Could not open ${label(row)}: ${errorText(error)}`, MULTI_MODEL_LIMITS.error));
          this.advance(r, fx);
        });
        return;
      }
      let turn = null as string | null;
      record = await this.mutate(runId, (r, fx) => {
        const thread = r.state.threads[key];
        if (!thread || thread.childNodeId !== childNodeId || thread.steps[0].status !== 'queued' || thread.steps[0].turnId !== null) return false;
        if (!this.mayStartOn(r, key)) {
          this.settleUnlaunched(thread);
          this.advance(r, fx);
          return;
        }
        const turnId = this.stepTurnId(r, key, thread, 0);
        thread.steps[0].turnId = turnId;
        this.kernel.recordTurn(r, turnId, childNodeId, key, 'answer', 0, thread.steps[0].attempt, thread.generation);
        turn = turnId;
      }).catch((error) => { opened.release(); throw error; });
      if (!turn) {
        opened.release();
        return;
      }
      const turnId: string = turn;
      const callerTitle = getNode(record.callerNodeId)?.title ?? null;
      const handle = startPlanTurn(this.kernel.turnDeps, {
        ownerUserId: record.ownerUserId,
        workspaceId: record.workspaceId,
        nodeId: childNodeId,
        turnId,
        text: formatPlanPrompt({ callerNodeId: record.callerNodeId, callerTitle, context: row.context, prompt: row.prompt, inheritedUnavailable: opened.inheritedUnavailable }),
        userMetadata: this.planSource(record, { step: 'answer', context: row.context, fromLabel: record.plan.caller.runtimeLabel }, 1),
        opened,
        shouldStart: () => this.mayStart(runId, key),
        beforeStart: (session) => carrySenderTrust(record.callerNodeId, record.callerTurnId, { nodeId: childNodeId, turnId }, session.runtimeId),
        onBegan: () => { void this.kernel.markBegan(runId, turnId); },
      });
      void handle.outcome.then((outcome) => this.kernel.settle(runId, turnId, outcome));
      // A new branch holds the queue until its first turn began (forks of one runtime share a client). A kept
      // one leaves once its session is open: its turn may wait behind the user's own turn in that branch.
      if (create) await handle.began;
    });
  }

  /** Start a queued step's turn on a branch that has its child (a review, or a retry of an answer). */
  private startStepTurn(record: MultiModelRunRecord, key: string, index: number, fx: Effects): void {
    const thread = record.state.threads[key];
    const row = record.plan.threads.find((candidate) => candidate.key === key)!;
    const childNodeId = thread.childNodeId!;
    const turnId = this.stepTurnId(record, key, thread, index);
    const step = thread.steps[index];
    step.turnId = turnId;
    this.kernel.recordTurn(record, turnId, childNodeId, key, index === 0 ? 'answer' : 'review', index, step.attempt, thread.generation);
    const runId = record.id;
    let text: string;
    let userMetadata: DurableMessageMetadata;
    let peers: PlanPeerAnswer[] = [];
    const fromLabel = record.plan.caller.runtimeLabel;
    if (index === 0) {
      text = formatPlanPrompt({
        callerNodeId: record.callerNodeId, callerTitle: getNode(record.callerNodeId)?.title ?? null, context: row.context, prompt: row.prompt,
        inheritedUnavailable: row.context === 'fork' && getNode(childNodeId)?.fresh_context === 1,
      });
      userMetadata = this.planSource(record, { step: 'answer', context: row.context, fromLabel }, 1);
    } else {
      const missing: PlanMissingThread[] = [];
      for (const { plan, state } of liveThreads(record)) {
        if (plan.key === key) continue;
        const previous = state.steps[index - 1];
        if (previous?.status === 'completed' && previous.turnId && state.childNodeId && !state.stopRequested) {
          peers.push(this.answerOf(plan, state.childNodeId, previous.turnId));
        } else {
          missing.push({ label: label(plan), reason: this.reasonFor(state) });
        }
      }
      text = formatPlanReview({ round: index, rounds: record.plan.reviewRounds, peers, missing });
      userMetadata = this.planSource(record, { step: 'review', round: index, rounds: record.plan.reviewRounds, fromLabel }, 1);
    }
    fx.push(() => {
      const handle = startPlanTurn(this.kernel.turnDeps, {
        ownerUserId: record.ownerUserId,
        workspaceId: record.workspaceId,
        nodeId: childNodeId,
        turnId,
        text,
        userMetadata,
        shouldStart: () => this.mayStart(runId, key),
        beforeStart: (session) => {
          if (index === 0) carrySenderTrust(record.callerNodeId, record.callerTurnId, { nodeId: childNodeId, turnId }, session.runtimeId);
          for (const peer of peers) carryReplyTrust({ nodeId: peer.nodeId, turnId: peer.turnId }, { nodeId: childNodeId, turnId }, session.runtimeId);
        },
        onBegan: () => { void this.kernel.markBegan(runId, turnId); },
      });
      void handle.outcome.then((outcome) => this.kernel.settle(runId, turnId, outcome));
    });
  }

  private answerOf(plan: MultiModelThreadPlan, nodeId: string, turnId: string): PlanPeerAnswer {
    return { label: label(plan), context: plan.context, nodeId, turnId, text: this.deps.store.readAnswer(nodeId, turnId)?.content ?? '' };
  }

  private finalOf(plan: MultiModelThreadPlan, thread: MultiModelThreadState): PlanFinalAnswer | null {
    const index = latestCompletedIndex(thread);
    const step = thread.steps[index];
    if (!step?.turnId || !thread.childNodeId) return null;
    return {
      ...this.answerOf(plan, thread.childNodeId, step.turnId),
      firstSummary: thread.steps[0].summary,
      revised: index > 0,
      reviewFailed: thread.steps.slice(index + 1).some((later) => MULTI_MODEL_STEP_RETRYABLE.has(later.status)),
      notices: [...new Set(thread.steps.flatMap((entry) => entry.notice ? [entry.notice] : []))],
    };
  }

  private startSynthesis(record: MultiModelRunRecord, fx: Effects): void {
    const { synthesis } = record.state;
    const threads = liveThreads(record);
    const finals = threads.flatMap(({ plan, state }) => { const final = this.finalOf(plan, state); return final ? [final] : []; });
    const missing = threads.filter(({ state }) => latestCompletedIndex(state) < 0)
      .map(({ plan, state }) => ({ label: label(plan), reason: this.reasonFor(state) }));
    const attempt = synthesis.attempt + 1;
    const turnId = `mm-${record.nativeId.slice(3)}-syn-a${attempt}`;
    Object.assign(synthesis, {
      status: 'queued', turnId, attempt, startedAt: this.now(), endedAt: null, summary: null, error: null,
      messageId: null, totalTokens: null,
    });
    this.kernel.recordTurn(record, turnId, record.callerNodeId, null, 'synthesis', 0, attempt);
    const text = formatPlanSynthesis({ runId: record.id, rounds: record.plan.reviewRounds, finals, missing });
    const userMetadata = this.planSource(record, { step: 'synthesis', branches: finals.length + missing.length }, 2);
    this.kernel.startCallerTurn(record, turnId, text, userMetadata, finals, fx, () => this.mayStart(record.id, null));
  }

  private startAddendum(record: MultiModelRunRecord, keys: string[], fx: Effects): void {
    const { addenda } = record.state;
    const rearmed = addenda.at(-1)?.status === 'pending' ? addenda.at(-1)! : null;
    const n = rearmed ? addenda.length : addenda.length + 1;
    const attempt = rearmed ? rearmed.attempt + 1 : 1;
    const turnId = `mm-${record.nativeId.slice(3)}-add${n}-a${attempt}`;
    const entry = { turnId, keys, status: 'queued' as const, attempt, error: null, messageId: null };
    if (rearmed) addenda[addenda.length - 1] = entry;
    else addenda.push(entry);
    const threads = liveThreads(record).filter(({ plan }) => keys.includes(plan.key));
    for (const { state } of threads) state.addendumTurnId = turnId;
    this.kernel.recordTurn(record, turnId, record.callerNodeId, null, 'addendum', 0, attempt);
    const finals = threads.flatMap(({ plan, state }) => { const final = this.finalOf(plan, state); return final ? [final] : []; });
    const text = formatPlanAddendum({ runId: record.id, finals });
    const userMetadata = this.planSource(record, { step: 'addendum', branches: keys.length }, 2);
    this.kernel.startCallerTurn(record, turnId, text, userMetadata, finals, fx, () => this.mayStart(record.id, null));
  }

  // ---- Settling ---------------------------------------------------------------

  /** Apply a step turn's outcome to the record (no turn started: recovery uses it too). */
  private applyStepOutcome(record: MultiModelRunRecord, key: string, index: number, outcome: PlanTurnOutcome): void {
    const thread = record.state.threads[key];
    const step = thread.steps[index];
    const turnId = step.turnId!;
    const userStop = this.kernel.userStopped.has(turnId);
    if (outcome.kind === 'completed') {
      const answer = thread.childNodeId ? this.deps.store.readAnswer(thread.childNodeId, turnId) : null;
      const visible = stripSentinelsStreamingSafe(answer?.content ?? '').trim();
      this.endStep(step, 'completed', null);
      step.summary = summarizeReply(answer?.content ?? '');
      step.excerpt = visible ? clamp(visible, MULTI_MODEL_LIMITS.excerpt) : null;
      step.totalTokens = answer?.totalTokens ?? null;
    } else if (outcome.kind === 'failed') {
      this.endStep(step, 'failed', clamp(outcome.error, MULTI_MODEL_LIMITS.error));
    } else if (outcome.kind === 'interrupted') {
      this.endStep(step, 'interrupted', null);
    } else {
      const status: MultiModelStepStatus = record.state.cancelRequested ? 'cancelled'
        : thread.stopRequested || userStop ? 'stopped' : 'cancelled';
      this.endStep(step, status, null);
    }
  }

  private applySynthesisOutcome(record: MultiModelRunRecord, outcome: PlanTurnOutcome): void {
    const synthesis = record.state.synthesis;
    synthesis.endedAt = this.now();
    if (outcome.kind === 'completed') {
      const answer = this.deps.store.readAnswer(record.callerNodeId, synthesis.turnId!);
      synthesis.status = 'completed';
      if (answer) synthesis.messageId = answer.messageId;
      synthesis.summary = summarizeReply(answer?.content ?? '');
      synthesis.totalTokens = answer?.totalTokens ?? null;
      synthesis.error = null;
    } else if (outcome.kind === 'failed') {
      synthesis.status = 'failed';
      synthesis.error = clamp(outcome.error, MULTI_MODEL_LIMITS.error);
      if (record.status === 'running') this.finish(record, 'failed', `Couldn't write the synthesis: ${synthesis.error}`);
    } else if (outcome.kind === 'interrupted') {
      synthesis.status = 'interrupted';
      // While shutting down the phase stays running; restart recovery finishes it as interrupted.
      if (record.status === 'running' && !this.deps.chat.isShuttingDown()) this.finish(record, 'interrupted', DETAIL.interrupted);
    } else {
      synthesis.status = 'cancelled';
      if (record.status === 'running') this.finish(record, 'cancelled', record.state.cancelRequested ? DETAIL.stopped : DETAIL.synthesisStopped);
    }
  }

  private applyAddendumOutcome(record: MultiModelRunRecord, turnId: string, outcome: PlanTurnOutcome): void {
    const addendum = record.state.addenda.find((entry) => entry.turnId === turnId)!;
    if (outcome.kind === 'completed') {
      addendum.status = 'completed';
      addendum.messageId = this.deps.store.readAnswer(record.callerNodeId, turnId)?.messageId ?? null;
    } else if (outcome.kind === 'failed') {
      addendum.status = 'failed';
      addendum.error = clamp(outcome.error, MULTI_MODEL_LIMITS.error);
    } else if (outcome.kind === 'interrupted') {
      addendum.status = 'interrupted';
    } else {
      addendum.status = 'cancelled';
    }
  }

  /** The turn began: a row's step, or the synthesis or an addendum, is running. */
  private began(record: MultiModelRunRecord, ref: TurnRef, assistantId: string | undefined): boolean | void {
    if (ref.key !== null) {
      const step = record.state.threads[ref.key]?.steps[ref.step];
      if (!step || step.turnId !== ref.turnId || step.status !== 'queued') return false;
      step.status = 'running';
      step.startedAt = this.now();
      return;
    }
    const target = record.state.synthesis.turnId === ref.turnId ? record.state.synthesis : record.state.addenda.find((addendum) => addendum.turnId === ref.turnId);
    if (!target || target.status !== 'queued') return false;
    target.status = 'running';
    if (target === record.state.synthesis) target.messageId = assistantId ?? null;
  }

  /**
   * A permission or question of the step's own turn: waiting (and the approval mirrored), or back to running.
   * A resolved request leaves the step waiting while another request of its turn is pending.
   */
  private waited(record: MultiModelRunRecord, ref: TurnRef, wait: TurnWait): boolean | void {
    const thread = ref.key === null ? undefined : record.state.threads[ref.key];
    const step = thread?.steps[ref.step];
    if (!thread || !step || step.turnId !== ref.turnId || !inFlight(step)) return false;
    let noticed = false;
    let waiting = wait.waiting;
    if (wait.kind === null) {
      const approval = this.kernel.approvalWait(record, ref, wait, thread.stopRequested);
      if (approval.notice) {
        step.notice = approval.notice;
        noticed = true;
      }
      waiting = approval.waiting;
    } else if (!waiting) {
      this.kernel.clearStatusLine(record.id, ref.slot!);
    }
    const next: MultiModelStepStatus = waiting ? 'waiting' : 'running';
    if (step.status === next) return noticed ? undefined : false;
    step.status = next;
    step.startedAt ??= this.now();
  }

  /** A turn ended: a row's step turn, the synthesis or an addendum. Its row is closed whatever it was. */
  private settled(record: MultiModelRunRecord, ref: TurnRef, outcome: PlanTurnOutcome): SettleResult {
    const { turnId } = ref;
    if (ref.key !== null) {
      const thread = record.state.threads[ref.key];
      const step = thread?.steps[ref.step];
      const current = !!thread && !!step && thread.generation === ref.generation && step.attempt === ref.attempt && step.turnId === turnId;
      this.kernel.closeTurn(turnId, outcome, (current && thread.stopRequested) || this.kernel.userStopped.has(turnId));
      if (!current) return 'stale';
      if (inFlight(step)) this.applyStepOutcome(record, ref.key, ref.step, outcome);
      return 'applied';
    }
    this.kernel.closeTurn(turnId, outcome, this.kernel.userStopped.has(turnId));
    const { synthesis } = record.state;
    if (synthesis.turnId === turnId) {
      if (synthesis.attempt !== ref.attempt) return 'stale';
      if (!SYNTHESIS_LIVE.has(synthesis.status)) return 'recorded';
      this.applySynthesisOutcome(record, outcome);
      return 'applied';
    }
    const addendum = record.state.addenda.find((entry) => entry.turnId === turnId);
    if (!addendum) return 'stale';
    if (!SYNTHESIS_LIVE.has(addendum.status)) return 'recorded';
    this.applyAddendumOutcome(record, turnId, outcome);
    return 'applied';
  }

  // ---- Restart recovery -------------------------------------------------------

  private recoverRun(record: MultiModelRunRecord): void {
    if (record.status === 'proposed') {
      if (this.cancelIfCallerGone(record)) {
        if (!this.deps.store.saveRun(record, record.revision, this.now())) return;
      }
      this.records.set(record.id, record);
      this.kernel.commitHub(record);
      this.syncControls(record);
      return;
    }
    let cutOff = false;
    // 1. Settle what the turns' durable receipts say.
    for (const turn of this.deps.store.openTurns(record.id)) {
      const outcome = this.kernel.recoveredOutcome(turn.turnId);
      if (outcome.kind === 'interrupted') cutOff = true;
      this.deps.store.settleTurn(turn.turnId, outcome.kind, outcome.kind === 'failed' ? outcome.error : null, this.now());
      this.applyRecoveredOutcome(record, turn.turnId, outcome);
    }
    // 2. Branches created without a recorded turn (a crash in between), and strays.
    this.kernel.reconcileChildren(record);
    // 3. Anything still queued or running was cut off, and so was a row whose last step shutdown interrupted.
    for (const thread of Object.values(record.state.threads)) {
      for (const step of thread.steps) {
        if (!inFlight(step)) continue;
        this.endStep(step, 'interrupted', null);
        cutOff = true;
      }
    }
    if (liveThreads(record).some(({ state }) => state.steps[latestRunIndex(state)]?.status === 'interrupted')) cutOff = true;
    for (const target of [record.state.synthesis, ...record.state.addenda]) {
      if (!SYNTHESIS_LIVE.has(target.status) && target.status !== 'interrupted') continue;
      target.status = 'interrupted';
      cutOff = true;
    }
    // 4. Finished, or interrupted for Retry.
    const phase = cutOff ? null : this.terminalPhase(record.state);
    if (phase) {
      record.status = phase.phase;
      record.endedAt = this.now();
      record.state.statusDetail = phase.detail;
    } else {
      record.status = 'interrupted';
      record.endedAt = this.now();
      record.state.statusDetail = DETAIL.interrupted;
    }
    if (!this.deps.store.saveRun(record, record.revision, this.now())) return;
    this.records.set(record.id, record);
    this.kernel.commitHub(record);
    this.syncControls(record);
    this.kernel.forgetEnded(record);
  }

  private applyRecoveredOutcome(record: MultiModelRunRecord, turnId: string, outcome: PlanTurnOutcome): void {
    for (const thread of Object.values(record.state.threads)) {
      const index = thread.steps.findIndex((step) => step.turnId === turnId);
      if (index >= 0 && inFlight(thread.steps[index])) {
        this.applyStepOutcome(record, thread.key, index, outcome);
        return;
      }
    }
    if (record.state.synthesis.turnId === turnId && SYNTHESIS_LIVE.has(record.state.synthesis.status)) {
      const before = record.status;
      this.applySynthesisOutcome(record, outcome);
      record.status = before;
      return;
    }
    const addendum = record.state.addenda.find((entry) => entry.turnId === turnId);
    if (addendum && SYNTHESIS_LIVE.has(addendum.status)) this.applyAddendumOutcome(record, turnId, outcome);
  }
}
