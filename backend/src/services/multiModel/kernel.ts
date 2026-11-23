/**
 * RunKernel: the shape-independent machinery under MultiModelOrchestrator
 * (the facade). The kernel owns the locks, the compare-and-set mutate that
 * commits every transition to the workflow run hub, the turns' bookkeeping
 * and settling, cancels, live activity, the approvals mirrored onto the run,
 * the caller's own turns, and the reconciliation of branches after a crash.
 * Where a turn's step lives in the run's state, and what the run does next,
 * is its shape's (graph/graphShape.ts): a multi-model plan's in the facade,
 * a workflow plan's in graph/graphScheduler.ts.
 *
 * Serialization: one promise-chain lock per run (`mutate`), one per caller
 * (`withCaller`, around propose, Start and run Retry), and one process-wide
 * open queue (`serialOpen`) that creates branches and opens their sessions
 * strictly one at a time. Nothing awaits a turn's outcome inline; outcomes
 * settle steps through the run lock.
 */
import {
  BACKEND_RESTARTED_ERROR,
  CHAT_STREAM_EVENTS,
  MULTI_MODEL_LIMITS,
  MULTI_MODEL_STEP_IN_FLIGHT,
  type ChatStreamEvent,
  type DurableMessageMetadata,
  type GraphTokens,
  type MultiModelStepStatus,
  type WorkflowRunDtoV1,
} from 'michi-shared';
import { MultiModelError } from '../../agents/multiModelTool';
import { carryReplyTrust } from '../../agents/threadMessageWakes';
import type { PermissionAnswered } from '../attentionSignals';
import { getNode } from '../dbRepository';
import { rollbackProvisionalSpawnNode } from '../graphCommands';
import { log } from '../logger';
import { stripSentinelsStreamingSafe } from '../messageSerialization';
import { MultiModelApprovalMirror } from './approvalsMirror';
import type { KernelLive, ShapeAdapter, TurnWait } from './graph/graphShape';
import type { StepLiveTool } from './graph/stepLedger';
import type { MultiModelOrchestratorDeps } from './orchestrator';
import { usageTokensOf, type AnyRunRecord, type MultiModelTurnOutcome, type MultiModelTurnRole } from './store';
import { startPlanTurn, type PlanTurnDeps, type PlanTurnOutcome } from './turnRunner';

export type Effects = Array<() => void>;

const LIVE_COMMIT_MS = 1_500;
const LIVE_TEXT_KEEP = 8_000;
const NOW_TOOL_TITLE = 150;
const LIVE_TOOLS = 30;
const APPROVAL_TIMED_OUT = 'Approval timed out and was denied: ';
const TOOL_ENDED: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled', 'error']);

export function clamp(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function notFound(): MultiModelError {
  return new MultiModelError('not_found', 'not_found', 404);
}

export function inFlight(step: { status: MultiModelStepStatus } | undefined): boolean {
  return !!step && MULTI_MODEL_STEP_IN_FLIGHT.has(step.status);
}

/** A turn the run requested, while it runs. */
export interface TurnRef {
  runId: string;
  turnId: string;
  /** Its thread_key: v1 a row's key, v2 a step's id; null for a caller turn (v1 synthesis and addenda, v2 finish). */
  key: string | null;
  /** The step's round: v1 its index in the row, else 0. */
  step: number;
  nodeId: string;
  /** The branch generation and the step's attempt it started on: settling touches that one only. */
  generation: number;
  attempt: number;
  /** ShapeAdapter.leafId: the node its approvals attach to. */
  leafId: string | null;
  /** What its live activity and mirrored approval are kept under (v1 the row, v2 the step or the finish); null: frames unread. */
  slot: string | null;
}

/** What the turn in flight in one slot showed so far. */
export interface LiveSlot {
  /** "Running rg -n …", "Writing the answer", "Waiting for your answer in the branch". */
  now?: string;
  /** The end of the visible text it streamed. */
  excerpt?: string;
  text: string;
  afterTool: boolean;
  toolCount: number;
  /** Its latest tool calls, at most 30: titles, statuses and times, never what they read or returned. */
  tools: StepLiveTool[];
  /** observedAt (else arrival) of its last frame other than a heartbeat. */
  lastEventAt?: number;
  /** Its usage_summary, once one arrived. */
  usage?: GraphTokens;
  /** It waits for the node's previous turn to end before it opens the session (turnRunner onWaitingForParent). */
  waitingForParent?: boolean;
}

interface LiveActivity {
  slots: Map<string, LiveSlot>;
  timer?: ReturnType<typeof setTimeout>;
}

/** The latest tool call of the slot that has not ended. */
export function currentTool(slot: Readonly<LiveSlot> | undefined): string | undefined {
  return slot ? [...slot.tools].reverse().find((tool) => tool.endedAt === undefined)?.title : undefined;
}

/** What the kernel calls on its facade. */
export interface RunKernelHost {
  /** The facade's deps, read at each use (tests swap their members). */
  deps(): MultiModelOrchestratorDeps;
  /** The open queue's job for a lane's first step; called on the facade, so a test that replaces it there takes effect. */
  launchChild(runId: string, key: string): Promise<void>;
  /** The run's hub controls for its status. */
  syncControls(record: AnyRunRecord): void;
  shape(record: AnyRunRecord): ShapeAdapter;
  /** After every commit of a run: what the shape holds outside the run's state follows it (graph admission). */
  committed(record: AnyRunRecord): void;
}

export class RunKernel {
  readonly mirror: MultiModelApprovalMirror;
  /** Turns a user stopped from a pane. */
  readonly userStopped = new Set<string>();
  readonly turnDeps: PlanTurnDeps;
  private readonly now: () => number;
  private readonly runLocks = new Map<string, Promise<unknown>>();
  private readonly callerLocks = new Map<string, Promise<unknown>>();
  private openQueue: Promise<unknown> = Promise.resolve();
  /** Cancels the orchestrator itself issued (ChatHub notifies those too). */
  private readonly orchestratorCancels = new Set<string>();
  private readonly turnRefs = new Map<string, TurnRef>();
  /** turnId → requestId → title of the step turns' permission requests, until they resolve. */
  private readonly approvalTitles = new Map<string, Map<number, string>>();
  /** turnId → requests of it the user answered (the run's card, or the branch pane). */
  private readonly userAnswered = new Map<string, Set<number>>();
  private readonly activity = new Map<string, LiveActivity>();
  private readonly lastCommitAt = new Map<string, number>();
  /** The hub's run after a record's commit, what route commands return; held only as long as the record. */
  private readonly committed = new WeakMap<AnyRunRecord, WorkflowRunDtoV1>();

  /** `records` and `controls` are the facade's own maps, which the kernel keeps and drops entries of. */
  constructor(private readonly host: RunKernelHost, private readonly records: Map<string, AnyRunRecord>,
    private readonly controls: Map<string, string>) {
    const deps = host.deps();
    this.now = deps.now ?? Date.now;
    this.mirror = new MultiModelApprovalMirror({
      hub: deps.hub,
      getPendingPermission: (chatId) => deps.chat.getPendingPermission(chatId),
      answer: deps.answerPermission,
    });
    this.turnDeps = {
      startTurn: (args) => deps.chat.startRequestedSelfTurn(args),
      ensureSession: (input) => deps.ensureSession(input),
      serialOpen: (fn) => this.serialOpen(fn),
      hasLiveSession: (nodeId) => deps.hasLiveSession(nodeId),
      acquireRestoreLock: (nodeId) => deps.acquireRestoreLock(nodeId),
      isLiveSession: deps.isLiveSession,
      requestedTurnStatus: (turnId) => deps.chat.requestedTurnStatus(turnId),
      turnError: (turnId) => deps.turnError(turnId),
      turnErrorCategory: (turnId) => deps.chat.turnErrorCategory?.(turnId) ?? null,
      isShuttingDown: () => deps.chat.isShuttingDown(),
      isBusy: (nodeId) => deps.chat.holdsSession(nodeId),
      ...(deps.busyPollMs !== undefined ? { busyPollMs: deps.busyPollMs } : {}),
      ...(deps.busyWaitMs !== undefined ? { busyWaitMs: deps.busyWaitMs } : {}),
    };
  }

  private get deps(): MultiModelOrchestratorDeps {
    return this.host.deps();
  }

  // ---- Locks and persistence --------------------------------------------

  private chain<T>(locks: Map<string, Promise<unknown>>, id: string, body: () => Promise<T> | T): Promise<T> {
    const previous = locks.get(id) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(body);
    const tail = next.catch(() => {});
    locks.set(id, tail);
    void tail.then(() => { if (locks.get(id) === tail) locks.delete(id); });
    return next;
  }

  withCaller<T>(callerNodeId: string, body: () => Promise<T>): Promise<T> {
    return this.chain(this.callerLocks, callerNodeId, body);
  }

  serialOpen<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.openQueue.catch(() => {}).then(fn);
    this.openQueue = next.catch(() => {});
    return next;
  }

  /**
   * Load the run, apply `fn` (false: nothing changed), save it with
   * compare-and-set (one retry after a reload), commit the hub snapshot,
   * then run the effects `fn` queued (turn starts, cancels).
   */
  mutate(runId: string, fn: (record: AnyRunRecord, fx: Effects) => boolean | void): Promise<AnyRunRecord> {
    return this.chain(this.runLocks, runId, () => this.applyNow(runId, fn));
  }

  private applyNow(runId: string, fn: (record: AnyRunRecord, fx: Effects) => boolean | void): AnyRunRecord {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const record = this.deps.store.getAnyRunById(runId);
      if (!record) throw notFound();
      const fx: Effects = [];
      if (fn(record, fx) === false) {
        this.records.set(runId, record);
        this.commitHub(record);
        this.host.syncControls(record);
        this.host.committed(record);
        this.forgetEnded(record);
        return record;
      }
      if (!this.deps.store.saveRun(record, record.revision, this.now())) continue;
      this.records.set(runId, record);
      if (record.status !== 'running') this.clearActivity(runId);
      this.commitHub(record);
      this.host.syncControls(record);
      this.host.committed(record);
      this.forgetEnded(record);
      for (const effect of fx) {
        try { effect(); } catch (error) {
          log.warn('chat', 'multi-model effect failed', { runId, error: errorText(error) });
        }
      }
      return record;
    }
    throw new Error('The run changed concurrently; try again');
  }

  requireRun(ownerUserId: string, runId: string): AnyRunRecord {
    const record = this.deps.store.getRun(ownerUserId, runId);
    if (!record) throw notFound();
    return record;
  }

  runOf(record: AnyRunRecord): WorkflowRunDtoV1 {
    return this.committed.get(record) ?? this.commitHub(record);
  }

  /** A run recovery saved, or left as it was: back in memory and on the hub, with its controls. */
  attach(record: AnyRunRecord): void {
    this.records.set(record.id, record);
    this.commitHub(record);
    this.host.syncControls(record);
    this.host.committed(record);
    this.forgetEnded(record);
  }

  /** An ended run whose turns all settled: nothing reads its in-memory entries again until it reopens. */
  forgetEnded(record: AnyRunRecord): void {
    if (record.status === 'proposed' || record.status === 'running' || this.deps.store.openTurns(record.id).length > 0) return;
    this.records.delete(record.id);
    this.lastCommitAt.delete(record.id);
    this.controls.delete(record.id);
  }

  /** Push the run's snapshot to the hub; the same snapshot leaves the hub's run as it is. */
  commitHub(record: AnyRunRecord): WorkflowRunDtoV1 {
    const shape = this.host.shape(record);
    const slots = this.activity.get(record.id)?.slots;
    const live: KernelLive = { slot: (slot) => slots?.get(slot), settling: this.deps.store.openTurns(record.id).length > 0 };
    this.lastCommitAt.set(record.id, this.now());
    const run = this.deps.hub.update(
      { ownerUserId: record.ownerUserId, workspaceId: record.workspaceId, nodeId: record.callerNodeId },
      'michi',
      record.nativeId,
      (current) => {
        const patch = shape.viewPatch(record, live, current);
        const owned = Object.fromEntries(Object.keys(patch).map((field) => [field, current[field as keyof WorkflowRunDtoV1]]));
        return current.revision > 0 && JSON.stringify(owned) === JSON.stringify(patch) ? current : { ...current, ...patch };
      },
    );
    if (!run) throw new Error('The run could not be tracked');
    this.committed.set(record, run);
    return run;
  }

  // ---- Turns ----------------------------------------------------------------

  recordTurn(record: AnyRunRecord, turnId: string, nodeId: string, key: string | null, role: MultiModelTurnRole, round: number,
    attempt: number, generation = 0): void {
    this.deps.store.recordTurn({ turnId, runId: record.id, nodeId, threadKey: key, role, round, attempt: Math.max(1, attempt), createdAt: this.now() });
    const leafId = this.host.shape(record).leafId(key, round);
    this.turnRefs.set(turnId, { runId: record.id, turnId, key, step: round, nodeId, generation, attempt, leafId, slot: key ?? leafId });
  }

  enqueueLaunch(runId: string, key: string): void {
    void this.host.launchChild(runId, key).catch((error) => log.warn('chat', 'multi-model branch launch failed', { runId, key, error: errorText(error) }));
  }

  /** The turn began: its step (or the caller's turn) is running. */
  markBegan(runId: string, turnId: string, assistantId?: string): Promise<unknown> {
    const ref = this.turnRefs.get(turnId);
    if (!ref) return Promise.resolve();
    return this.mutate(runId, (r) => this.host.shape(r).onBegan(r, ref, assistantId))
      .catch((error) => log.warn('chat', 'multi-model begin not recorded', { runId, turnId, error: errorText(error) }));
  }

  /**
   * One of the caller's own turns (v1 synthesis and addenda, v2 finish),
   * started once the commit that queued it is saved; it carries the
   * untrusted marks of the answers it brings (`sources`). `retryWhenBusy`:
   * a start the chat refuses with a confirmed 409 turn_active is retried
   * with the same turn id.
   */
  startCallerTurn(record: AnyRunRecord, turnId: string, text: string, userMetadata: DurableMessageMetadata,
    sources: ReadonlyArray<{ nodeId: string; turnId: string }>, fx: Effects, shouldStart: () => boolean, opts: { retryWhenBusy?: boolean } = {}): void {
    const runId = record.id;
    const callerNodeId = record.callerNodeId;
    fx.push(() => {
      const handle = startPlanTurn(this.turnDeps, {
        ownerUserId: record.ownerUserId,
        workspaceId: record.workspaceId,
        nodeId: callerNodeId,
        turnId,
        text,
        userMetadata,
        shouldStart,
        beforeStart: (session) => {
          for (const source of sources) carryReplyTrust(source, { nodeId: callerNodeId, turnId }, session.runtimeId);
        },
        onBegan: (assistantId) => { void this.markBegan(runId, turnId, assistantId); },
        ...(opts.retryWhenBusy ? { retryWhenBusy: true } : {}),
      });
      void handle.outcome.then((outcome) => this.settle(runId, turnId, outcome));
    });
  }

  // ---- Settling ---------------------------------------------------------------

  /**
   * An outcome that arrives while Michi shuts down is shutdown's doing, whatever the runtime reported: a cut-off
   * turn may be finalized completed (with only its preamble) or cancelled. It counts as interrupted, so restart
   * recovery interrupts the run and Retry re-runs it.
   */
  settledOutcome(outcome: PlanTurnOutcome): PlanTurnOutcome {
    return this.deps.chat.isShuttingDown() ? { kind: 'interrupted' } : outcome;
  }

  turnOutcome(outcome: PlanTurnOutcome, stoppedByUser: boolean): MultiModelTurnOutcome {
    if (outcome.kind === 'cancelled' && stoppedByUser) return 'stopped';
    return outcome.kind;
  }

  /** Close the turn's row; a row that already has an outcome keeps it. */
  closeTurn(turnId: string, outcome: PlanTurnOutcome, stoppedByUser: boolean): void {
    this.deps.store.settleTurn(turnId, this.turnOutcome(outcome, stoppedByUser), outcome.kind === 'failed' ? outcome.error : null, this.now());
  }

  /** What an open turn's durable receipt says after a restart. */
  recoveredOutcome(turnId: string): PlanTurnOutcome {
    const status = this.deps.chat.requestedTurnStatus(turnId);
    const error = this.deps.turnError(turnId);
    return status === 'completed' ? { kind: 'completed' }
      : status === 'cancelled' ? { kind: 'cancelled' }
      : status === 'error' && error !== BACKEND_RESTARTED_ERROR ? { kind: 'failed', error: error || 'The turn failed' }
      : { kind: 'interrupted' };
  }

  forgetTurn(turnId: string): void {
    this.orchestratorCancels.delete(turnId);
    this.userStopped.delete(turnId);
    this.turnRefs.delete(turnId);
    this.approvalTitles.delete(turnId);
    this.userAnswered.delete(turnId);
  }

  /**
   * A turn ended. Its shape closes its row in every case and touches the
   * step only while the turn is still its current one (not an older
   * attempt, nor a replaced or recreated branch's); then its live activity
   * and mirrored approval go and the run schedules what comes next.
   */
  settle(runId: string, turnId: string, reported: PlanTurnOutcome): Promise<unknown> {
    const ref = this.turnRefs.get(turnId);
    return this.mutate(runId, (r, fx) => {
      const outcome = this.settledOutcome(reported);
      if (!ref) {
        this.closeTurn(turnId, outcome, this.userStopped.has(turnId));
        return false;
      }
      const shape = this.host.shape(r);
      const result = shape.onSettled(r, ref, outcome);
      this.forgetTurn(turnId);
      if (result === 'stale') return false;
      if (ref.slot !== null) {
        this.activity.get(runId)?.slots.delete(ref.slot);
        this.mirror.withdraw(r.nativeId, ref.slot);
      }
      if (result === 'applied') shape.schedule(r, fx);
    }).catch((error) => log.warn('chat', 'multi-model turn not settled', { runId, turnId, error: errorText(error) }));
  }

  // ---- Restart recovery -------------------------------------------------------

  /**
   * After a crash: a lane's branch created without a recorded turn is rolled
   * back (or forgotten when already gone), and a stray branch of the run
   * joins the earlier branches of the lane it was titled for.
   */
  reconcileChildren(record: AnyRunRecord): void {
    const shape = this.host.shape(record);
    const owner = record.ownerUserId;
    const lanes = shape.lanesOf(record);
    for (const lane of lanes) {
      const childNodeId = lane.childNodeId;
      if (!childNodeId || this.deps.store.hasTurnOnNode(record.id, childNodeId)) continue;
      if (!getNode(childNodeId) || rollbackProvisionalSpawnNode(childNodeId, record.workspaceId, owner)) lane.dropChild();
    }
    const known = new Set(lanes.flatMap((lane) => [lane.childNodeId, ...lane.previousChildNodeIds].filter((id): id is string => !!id)));
    for (const { nodeId } of this.deps.store.childNodesOfRun(record.id)) {
      if (known.has(nodeId) || rollbackProvisionalSpawnNode(nodeId, record.workspaceId, owner)) continue;
      const node = getNode(nodeId);
      const lane = node?.parent_node_id === record.callerNodeId ? shape.assignStray(record, node.title ?? null) : null;
      if (lane) lane.previousChildNodeIds.push(nodeId);
      else log.warn('chat', 'multi-model branch not reconciled', { runId: record.id, nodeId });
    }
  }

  // ---- Live frames, cancels and answers ---------------------------------------

  private slotOf(runId: string, slot: string): LiveSlot {
    let activity = this.activity.get(runId);
    if (!activity) {
      activity = { slots: new Map() };
      this.activity.set(runId, activity);
    }
    let live = activity.slots.get(slot);
    if (!live) {
      live = { text: '', afterTool: false, toolCount: 0, tools: [] };
      activity.slots.set(slot, live);
    }
    return live;
  }

  liveSlot(runId: string, slot: string): Readonly<LiveSlot> | undefined {
    return this.activity.get(runId)?.slots.get(slot);
  }

  /** The waiting line a resolved question leaves (v1 onWaiting). */
  clearStatusLine(runId: string, slot: string): void {
    const live = this.activity.get(runId)?.slots.get(slot);
    if (live) delete live.now;
  }

  private clearActivity(runId: string): void {
    const activity = this.activity.get(runId);
    if (activity?.timer) clearTimeout(activity.timer);
    this.activity.delete(runId);
  }

  /** Live-activity-only changes commit at most once per liveCommitMs per run. */
  touchActivity(runId: string): void {
    let activity = this.activity.get(runId);
    if (!activity) {
      activity = { slots: new Map() };
      this.activity.set(runId, activity);
    }
    if (activity.timer) return;
    const every = this.deps.liveCommitMs ?? LIVE_COMMIT_MS;
    const wait = Math.max(0, (this.lastCommitAt.get(runId) ?? 0) + every - this.now());
    const touched = activity;
    touched.timer = setTimeout(() => {
      touched.timer = undefined;
      const record = this.records.get(runId);
      if (record?.status !== 'running') return;
      try { this.commitHub(record); } catch (error) {
        log.warn('chat', 'multi-model live commit failed', { runId, error: errorText(error) });
      }
    }, wait);
  }

  /** turnRunner's onWaitingForParent for a turn the run recorded. */
  waitingForParent(turnId: string, waiting: boolean): void {
    const ref = this.turnRefs.get(turnId);
    if (!ref || ref.slot === null) return;
    const live = this.slotOf(ref.runId, ref.slot);
    if (waiting) live.waitingForParent = true;
    else delete live.waitingForParent;
    this.touchActivity(ref.runId);
  }

  private trackTool(live: LiveSlot, data: { toolCallId?: string; title?: string; status?: string }, at: number): void {
    const id = data.toolCallId ?? '';
    let tool = live.tools.find((candidate) => candidate.id === id);
    if (!tool) {
      tool = { id, title: clamp(data.title || 'a tool', NOW_TOOL_TITLE), status: data.status ?? 'pending', startedAt: at };
      live.tools.push(tool);
      live.toolCount += 1;
      if (live.tools.length > LIVE_TOOLS) {
        const ended = live.tools.findIndex((candidate) => candidate.endedAt !== undefined);
        live.tools.splice(Math.max(0, ended), 1);
      }
    }
    if (data.title) tool.title = clamp(data.title, NOW_TOOL_TITLE);
    if (data.status) tool.status = data.status;
    if (tool.endedAt === undefined && TOOL_ENDED.has(tool.status)) tool.endedAt = at;
  }

  onFrame(event: ChatStreamEvent): void {
    const turnId = event.data.turnId;
    if (!turnId?.startsWith('mm-')) return;
    const ref = this.turnRefs.get(turnId);
    if (!ref || ref.slot === null || event.data.nodeId !== ref.nodeId) return;
    const { runId, slot } = ref;
    const at = event.data.observedAt ?? this.now();
    if (event.event !== CHAT_STREAM_EVENTS.heartbeat) this.slotOf(runId, slot).lastEventAt = at;
    switch (event.event) {
      case CHAT_STREAM_EVENTS.toolCall: {
        const live = this.slotOf(runId, slot);
        live.now = `Running ${clamp(event.data.title || 'a tool', NOW_TOOL_TITLE)}`;
        live.afterTool = true;
        this.trackTool(live, event.data, at);
        this.touchActivity(runId);
        return;
      }
      case CHAT_STREAM_EVENTS.toolCallUpdate:
        this.trackTool(this.slotOf(runId, slot), event.data, at);
        return;
      case CHAT_STREAM_EVENTS.usageSummary: {
        const usage = usageTokensOf(event.data);
        if (usage) this.slotOf(runId, slot).usage = usage;
        return;
      }
      case CHAT_STREAM_EVENTS.chunk: {
        if (!event.data.text) return;
        const live = this.slotOf(runId, slot);
        if (live.afterTool || live.now === undefined) live.now = 'Writing the answer';
        live.afterTool = false;
        live.text = (live.text + event.data.text).slice(-LIVE_TEXT_KEEP);
        const visible = stripSentinelsStreamingSafe(live.text).trim();
        live.excerpt = visible ? visible.slice(-MULTI_MODEL_LIMITS.excerpt) : undefined;
        this.touchActivity(runId);
        return;
      }
      case CHAT_STREAM_EVENTS.permissionRequest: {
        let titles = this.approvalTitles.get(turnId);
        if (!titles) {
          titles = new Map();
          this.approvalTitles.set(turnId, titles);
        }
        titles.set(event.data.requestId, event.data.title);
        const asked = event.data.toolCallId ? this.slotOf(runId, slot).tools.find((tool) => tool.id === event.data.toolCallId) : undefined;
        if (asked) asked.approvalRequestId = event.data.requestId;
        void this.setWaiting(ref, { waiting: true, kind: null });
        return;
      }
      case CHAT_STREAM_EVENTS.permissionResolved:
        for (const tool of this.slotOf(runId, slot).tools) {
          if (tool.approvalRequestId === event.data.requestId) delete tool.approvalRequestId;
        }
        void this.setWaiting(ref, { waiting: false, kind: null, resolvedRequestId: event.data.requestId });
        return;
      case CHAT_STREAM_EVENTS.userInputRequest:
        this.slotOf(runId, slot).now = 'Waiting for your answer in the branch';
        void this.setWaiting(ref, { waiting: true, kind: 'question' });
        return;
      case CHAT_STREAM_EVENTS.userInputResolved:
        void this.setWaiting(ref, { waiting: false, kind: 'question' });
        return;
      case CHAT_STREAM_EVENTS.done:
      case CHAT_STREAM_EVENTS.error: {
        const record = this.records.get(runId);
        if (record) this.mirror.withdraw(record.nativeId, slot);
        return;
      }
      default:
    }
  }

  private setWaiting(ref: TurnRef, wait: TurnWait): Promise<unknown> {
    return this.mutate(ref.runId, (r) => this.host.shape(r).onWaiting(r, ref, wait))
      .catch((error) => log.warn('chat', 'multi-model wait state not recorded', { runId: ref.runId, slot: ref.slot, error: errorText(error) }));
  }

  /**
   * The approval part of a permission request of the turn opening or
   * resolving, for its shape's onWaiting once it found the turn current and
   * in flight: whether the step waits (a resolved request leaves it waiting
   * while another of its turn is pending), the request mirrored onto the run
   * or withdrawn, and the notice when the runtime gave up waiting unanswered.
   */
  approvalWait(record: AnyRunRecord, ref: TurnRef, wait: TurnWait, stopRequested: boolean): { waiting: boolean; notice: string | null; approvalId: string | null } {
    let waiting = wait.waiting;
    let notice: string | null = null;
    let approvalId: string | null = null;
    if (!waiting && wait.resolvedRequestId !== undefined) {
      notice = this.unansweredNotice(record, ref.turnId, wait.resolvedRequestId, stopRequested);
      const pending = this.deps.chat.getPendingPermission(ref.nodeId);
      if (pending && pending.turnId === ref.turnId && pending.requestId !== wait.resolvedRequestId) waiting = true;
    }
    if (waiting) {
      approvalId = this.mirror.mirror({ ownerUserId: record.ownerUserId, nativeId: record.nativeId, threadKey: ref.slot!, leafId: ref.leafId!, childNodeId: ref.nodeId, turnId: ref.turnId });
    } else {
      this.mirror.withdraw(record.nativeId, ref.slot!);
    }
    return { waiting, notice, approvalId };
  }

  /**
   * A request of the step's turn resolved. Without an answer from the user and without a stop, the runtime gave up
   * waiting (its approval timeout) and denied it: the step says so, and keeps saying so once it completes, so neither
   * the user nor the synthesis takes the denial for the branch's own doing.
   */
  private unansweredNotice(record: AnyRunRecord, turnId: string, requestId: number, stopRequested: boolean): string | null {
    const titles = this.approvalTitles.get(turnId);
    const title = titles?.get(requestId);
    if (title === undefined) return null;
    titles!.delete(requestId);
    if (this.userAnswered.get(turnId)?.has(requestId)) return null;
    if (stopRequested || record.state.cancelRequested || this.userStopped.has(turnId) || this.orchestratorCancels.has(turnId)
      || this.deps.chat.isShuttingDown()) return null;
    return clamp(`${APPROVAL_TIMED_OUT}${title.trim() || 'a tool'}`, MULTI_MODEL_LIMITS.notice);
  }

  /** The title of the latest request the turn waits on. */
  pendingApprovalTitle(turnId: string | undefined): string | undefined {
    const titles = turnId ? this.approvalTitles.get(turnId) : undefined;
    return titles ? [...titles.values()].pop() : undefined;
  }

  onPermissionAnswered(event: PermissionAnswered): void {
    for (const [turnId, ref] of this.turnRefs) {
      if (ref.slot === null || ref.nodeId !== event.nodeId || (event.turnId && event.turnId !== turnId)) continue;
      // Synchronous: the answer's permission_resolved frame was broadcast just before, and is applied after this.
      let answered = this.userAnswered.get(turnId);
      if (!answered) {
        answered = new Set();
        this.userAnswered.set(turnId, answered);
      }
      answered.add(event.requestId);
      void this.setWaiting(ref, { waiting: false, kind: null, resolvedRequestId: event.requestId });
    }
  }

  requestCancel(fx: Effects, nodeId: string, turnId: string): void {
    fx.push(() => {
      this.orchestratorCancels.add(turnId);
      this.deps.chat.cancel(nodeId, turnId);
    });
  }

  /** A Stop from a pane (child, or the caller on its own turn); the orchestrator's own cancels are ignored. */
  onCancel(turnId: string): void {
    if (!turnId.startsWith('mm-') || this.orchestratorCancels.has(turnId)) return;
    const turn = this.deps.store.turn(turnId);
    if (turn && turn.outcome === null) this.userStopped.add(turnId);
  }
}
