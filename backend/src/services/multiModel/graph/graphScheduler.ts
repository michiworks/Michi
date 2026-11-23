/**
 * GraphScheduler: a workflow plan's (plan v2) shape for RunKernel. Each lane
 * is a branch of the caller, opened by its first step and running its steps
 * in order; a step starts once the step before it in its lane ended, its
 * inputs (or a quorum of them) are in, the run is not pausing, admission
 * lets it (graph/admission.ts) and the run has turns left. The finish
 * (synthesize or deliver) is the caller's own turn once every step ended.
 *
 * Every transition runs inside the kernel's mutate and ends in schedule(),
 * which starts what may start. Time is the run's state: a step's active and
 * waiting time, its quorum and its segments are recomputed from persisted
 * timestamps, by the transitions and a sweep every 30 seconds while a run
 * runs (timeouts, quorum deadlines, the budget, stalls).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import {
  CHAT_PERMISSION_CHOICE_ORDER,
  chatPermissionChoice,
  chatPermissionRank,
  GRAPH_FINISH_ID,
  GRAPH_LIMITS,
  MULTI_MODEL_LIMITS,
  sanitizeThreadTitle,
  type ChatPermissionChoice,
  type ChatPermissionMode,
  type DurableMessageMetadata,
  type GraphSegmentKind,
  type GraphStepStatus,
  type GraphTokens,
  type PlanV2Lane,
  type PlanV2Step,
  type StepRecord,
  type ThreadMessagePlanSource,
} from 'michi-shared';
import { MultiModelError } from '../../../agents/multiModelTool';
import { carryReplyTrust, carrySenderTrust } from '../../../agents/threadMessageWakes';
import type { AgentSession } from '../../../agents/types';
import { resolveChatApproveForMe, resolveChatPermissionMode } from '../../chatPermissions';
import { getNode, getWorkspace } from '../../dbRepository';
import { log } from '../../logger';
import { stripSentinelsStreamingSafe } from '../../messageSerialization';
import { workspaceSessionCwd } from '../../workspaceSandbox';
import { callerUnavailable, childAvailable, childRowExists } from '../childThreads';
import { clamp, currentTool, errorText, inFlight, notFound, type Effects, type RunKernel, type TurnRef } from '../kernel';
import type { MultiModelOrchestratorDeps } from '../orchestrator';
import { isGraphRun, usageTokensOf, type AnyRunRecord, type GraphRunRecord } from '../store';
import { startPlanTurn, type PlanTurnHandle, type PlanTurnOutcome } from '../turnRunner';
import type { RunStateV2, StepStateV2 } from '../types';
import { admissionLedger, admit, holdUntilBegan, settleAdmission, type AdmittedStep } from './admission';
import { restoreAutonomy, seedLane, snapshotAutonomy } from './autonomy';
import { formatRunReport, formatStepPrompt, missingReason, type PromptInput } from './graphPrompts';
import type { KernelLive, LaneBranches, RunViewPatch, SettleResult, ShapeAdapter, TurnWait } from './graphShape';
import { graphRunPatch } from './graphView';
import { buildStepRecords, classifyStepError, stepName, type LedgerHubRun, type LedgerLive, type StepLiveActivity } from './stepLedger';

const TERMINAL: ReadonlySet<GraphStepStatus> = new Set(['completed', 'failed', 'stopped', 'skipped', 'cancelled', 'interrupted']);
const SWEEP_MS = 30_000;
const MINUTE = 60_000;
/** Each extension of a budget-paused run adds half of its first limit. */
const BUDGET_EXTENSION = 0.5;

const DETAIL = {
  stopped: 'Stopped',
  finishStopped: 'Finish stopped',
  removed: 'The conversation that started this was removed',
  moved: 'The conversation that started this moved to another workspace',
  noAnswer: 'No step produced an answer',
  turnBudget: `The run has used all ${GRAPH_LIMITS.turns} of its turns`,
  interrupted: 'Interrupted: Michi restarted while this ran. Retry continues it.',
  branchGone: 'Its branch was deleted',
} as const;

type EndPhase = 'completed' | 'failed' | 'cancelled' | 'interrupted';

function conflict(code: 'not_proposed' | 'not_running' | 'already_running' | 'thread_busy' | 'caller_unavailable', message: string): MultiModelError {
  return new MultiModelError(code, message, 409);
}

function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

function emptyStep(): StepStateV2 {
  return { status: 'pending', attempt: 0, attempts: [], activeMs: 0, waitingMs: 0, segments: [] };
}

/** The proposed run's state: nothing started, the plan's budget. */
export function proposedStateV2(budgetTokens: number | undefined): RunStateV2 {
  return {
    version: 2,
    phase: 'proposed',
    budget: { limitTokens: budgetTokens ?? null, usedTokens: 0, extensions: 0, unknownSteps: [] },
    lanes: {},
    steps: {},
    finish: { status: 'pending', attempt: 0 },
  };
}

/**
 * The step leaves its current stretch of time and enters `kind` (null: it
 * ended): its active and waiting time add up, and its segments follow.
 */
function enter(step: StepStateV2, kind: GraphSegmentKind | null, at: number): void {
  const last = step.segments[step.segments.length - 1];
  const open = last && last.to === undefined ? last : undefined;
  if (open && open.k === kind) return;
  if (open) open.to = at;
  if (step.activeSince !== undefined) {
    step.activeMs += Math.max(0, at - step.activeSince);
    delete step.activeSince;
  }
  if (step.waitingSince !== undefined) {
    step.waitingMs += Math.max(0, at - step.waitingSince);
    delete step.waitingSince;
  }
  if (kind === null) return;
  step.segments.push({ k: kind, from: at });
  if (step.segments.length > GRAPH_LIMITS.segments) step.segments.splice(0, step.segments.length - GRAPH_LIMITS.segments);
  if (kind === 'active') step.activeSince = at;
  else if (kind === 'approval' || kind === 'question') step.waitingSince = at;
}

function activeNow(step: StepStateV2, now: number): number {
  return step.activeMs + (step.activeSince !== undefined ? Math.max(0, now - step.activeSince) : 0);
}

function laneOf(record: GraphRunRecord, step: PlanV2Step): PlanV2Lane {
  return record.plan.lanes.find((lane) => lane.key === step.lane)!;
}

/** The steps the finish brings: the delivered one, or those it synthesizes. */
function finishSteps(record: GraphRunRecord): string[] {
  const { finish, steps } = record.plan;
  if (finish.kind === 'deliver') return [finish.step];
  const read = new Set(steps.flatMap((step) => step.inputs.map((input) => input.step)));
  return finish.from ?? steps.filter((step) => !read.has(step.id)).map((step) => step.id);
}

function laneBranches(lane: RunStateV2['lanes'][string]): LaneBranches {
  return {
    get childNodeId() { return lane.childNodeId ?? null; },
    previousChildNodeIds: lane.previousChildNodeIds,
    dropChild: () => { delete lane.childNodeId; },
  };
}

function permUser(record: AnyRunRecord): string | null {
  return process.env.MICHI_CLOUD === '1' ? record.ownerUserId : null;
}

/** A step turn ready to start: recorded, its prompt written. */
interface PreparedTurn {
  runId: string;
  stepId: string;
  turnId: string;
  childNodeId: string;
  text: string;
  userMetadata: DurableMessageMetadata;
  /** The inputs it brings: their untrusted marks carry onto it. */
  sources: Array<{ nodeId: string; turnId: string }>;
}

export interface GraphSchedulerHost {
  deps(): MultiModelOrchestratorDeps;
  /** The facade's last committed copy of each run (mayStart and the sweep read it). */
  records: ReadonlyMap<string, AnyRunRecord>;
}

export class GraphScheduler implements ShapeAdapter<GraphRunRecord> {
  private readonly lockWaiters = new Map<string, Set<string>>();
  private sweepTimer?: ReturnType<typeof setInterval>;

  constructor(private readonly kernel: RunKernel, private readonly host: GraphSchedulerHost) {}

  private get deps(): MultiModelOrchestratorDeps {
    return this.host.deps();
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private mutate(runId: string, fn: (record: GraphRunRecord, fx: Effects) => boolean | void): Promise<AnyRunRecord> {
    return this.kernel.mutate(runId, (record, fx) => (isGraphRun(record) ? fn(record, fx) : false));
  }

  // ---- ShapeAdapter ---------------------------------------------------------

  leafId(key: string | null): string {
    return key ?? GRAPH_FINISH_ID;
  }

  onBegan(record: GraphRunRecord, ref: TurnRef): boolean | void {
    const { state } = record;
    if (ref.key === null) {
      if (state.finish.turnId !== ref.turnId || state.finish.status !== 'queued') return false;
      state.finish.status = 'running';
      return;
    }
    const step = state.steps[ref.key];
    if (!step || step.turnId !== ref.turnId || step.status !== 'queued') return false;
    const at = this.now();
    step.status = 'running';
    step.startedAt = at;
    enter(step, 'active', at);
  }

  onWaiting(record: GraphRunRecord, ref: TurnRef, wait: TurnWait): boolean | void {
    const step = ref.key === null ? undefined : record.state.steps[ref.key];
    const target = ref.key === null ? record.state.finish : step;
    if (!target || target.turnId !== ref.turnId || !inFlight(target)) return false;
    let waiting = wait.waiting;
    let noticed = false;
    let approvalId: string | null = null;
    if (wait.kind === null) {
      const approval = this.kernel.approvalWait(record, ref, wait, step?.skippedByUser === true);
      if (approval.notice && step) {
        step.notice = approval.notice;
        noticed = true;
      }
      ({ waiting, approvalId } = approval);
    } else if (!waiting) {
      this.kernel.clearStatusLine(record.id, ref.slot!);
    }
    const next: GraphStepStatus = waiting ? 'waiting' : 'running';
    if (target.status === next) return noticed ? undefined : false;
    target.status = next;
    if (!step) return;
    const at = this.now();
    if (waiting) {
      enter(step, wait.kind === 'question' ? 'question' : 'approval', at);
      step.waitingReason = wait.kind === 'question' ? { kind: 'question' }
        : { kind: 'approval', title: this.kernel.pendingApprovalTitle(ref.turnId) ?? '', approvalId: approvalId ?? '' };
    } else {
      enter(step, 'active', at);
      delete step.waitingReason;
    }
  }

  onSettled(record: GraphRunRecord, ref: TurnRef, outcome: PlanTurnOutcome): SettleResult {
    if (ref.key === null) return this.settledFinish(record, ref, outcome);
    const { state, plan } = record;
    const step = state.steps[ref.key];
    const planStep = plan.steps.find((candidate) => candidate.id === ref.key);
    const lane = planStep && state.lanes[planStep.lane];
    const current = !!step && !!lane && lane.generation === ref.generation && step.attempt === ref.attempt && step.turnId === ref.turnId;
    const stopped = (current && step.skippedByUser === true) || this.kernel.userStopped.has(ref.turnId);
    this.kernel.closeTurn(ref.turnId, outcome, stopped);
    if (!current) return 'stale';
    const now = this.now();
    const answer = outcome.kind === 'completed' ? this.deps.store.readStepAnswer(ref.nodeId, ref.turnId) : null;
    const tokens = usageTokensOf(answer?.usageSummary) ?? this.kernel.liveSlot(record.id, ref.slot!)?.usage;
    this.count(record, ref.key, tokens);
    if (inFlight(step)) this.applyOutcome(record, planStep!, step, outcome, answer?.content ?? '', now);
    if (tokens) step.tokens = tokens;
    this.recordAttempt(step, ref.turnId, this.kernel.turnOutcome(outcome, stopped), tokens, now);
    if (step.status === 'completed') this.markLate(record, ref.key);
    return 'applied';
  }

  schedule(record: GraphRunRecord, fx: Effects): void {
    const { state, plan } = record;
    if (record.status !== 'running' || state.cancelRequested || this.deps.chat.isShuttingDown()) return;
    const gone = callerUnavailable(record.callerNodeId, record.workspaceId);
    if (gone) {
      this.stop(record, fx, gone === 'moved' ? DETAIL.moved : DETAIL.removed);
      return;
    }
    const now = this.now();
    this.stopGoneLanes(record, fx, now);
    this.enforceTimeouts(record, fx, now);
    this.checkBudget(record);
    // A step that ends here (its inputs all missing, the turns used up) can make another ready.
    for (let ended = true; ended;) {
      ended = false;
      for (const step of plan.steps) if (this.advanceStep(record, step, fx, now)) ended = true;
    }
    this.advanceFinish(record, fx, now);
    if (state.pauseRequested && state.phase === 'running' && !this.inFlight(record).length && !inFlight(state.finish)) state.phase = 'paused';
  }

  viewPatch(record: GraphRunRecord, live: KernelLive, hubRun: LedgerHubRun): RunViewPatch {
    return graphRunPatch({
      record, live: this.ledgerLive(record), hubRun, autonomyChoices: this.autonomyChoices(record), settling: live.settling, now: this.now(),
    });
  }

  lanesOf(record: GraphRunRecord): LaneBranches[] {
    return Object.values(record.state.lanes).map(laneBranches);
  }

  /** A lane's branch is titled with the lane's label. */
  assignStray(record: GraphRunRecord, title: string | null): LaneBranches | null {
    const key = record.plan.lanes.find((lane) => lane.label === title)?.key;
    const lane = key ? record.state.lanes[key] : undefined;
    return lane ? laneBranches(lane) : null;
  }

  // ---- What the ledger and the view read --------------------------------------

  private checkoutOf(record: AnyRunRecord): string {
    const workspace = getWorkspace(record.workspaceId);
    try {
      if (workspace) return workspaceSessionCwd(workspace, record.ownerUserId, this.deps.defaultCwd ?? process.cwd());
    } catch (error) {
      log.warn('chat', 'workflow checkout not resolved', { runId: record.id, error: errorText(error) });
    }
    return `workspace:${record.workspaceId}`;
  }

  private inFlight(record: GraphRunRecord): AdmittedStep[] {
    return record.plan.steps.flatMap((step) => {
      if (!inFlight(record.state.steps[step.id])) return [];
      const lane = laneOf(record, step);
      return [{ stepId: step.id, runtimeId: lane.runtime, write: lane.access === 'write' }];
    });
  }

  private activity(runId: string, stepId: string): StepLiveActivity | undefined {
    const slot = this.kernel.liveSlot(runId, stepId);
    if (!slot) return undefined;
    const open = currentTool(slot);
    return defined<StepLiveActivity>({
      now: slot.now,
      excerpt: slot.excerpt,
      currentTool: open,
      openTool: open,
      toolCount: slot.toolCount || undefined,
      tools: slot.tools.length > 0 ? slot.tools.map((tool) => ({ ...tool })) : undefined,
      lastEventAt: slot.lastEventAt,
      usage: slot.usage,
      waitingForParent: slot.waitingForParent,
    });
  }

  /** What buildStepRecords reads of the kernel, admission and the chat hub for this run. */
  ledgerLive(record: GraphRunRecord): LedgerLive {
    const { deps } = this;
    return {
      activity: (stepId) => this.activity(record.id, stepId),
      // A turn of the user's runs there; once its reply is done, the runtime still cleaning up is runtime_cleanup (waitingForParent).
      holdsSession: (nodeId) => deps.chat.isActive(nodeId),
      approvalTitle: (stepId) => this.kernel.pendingApprovalTitle(record.state.steps[stepId]?.turnId),
      admission: admissionLedger(this.checkoutOf(record), this.inFlight(record)),
      turnsUsed: deps.store.countTurns(record.id),
      labels: (lane) => deps.readyModels.labelsFor(lane.runtime, lane.provider ?? null, lane.model ?? null),
    };
  }

  stepRecords(record: GraphRunRecord): StepRecord[] {
    return buildStepRecords(record, this.ledgerLive(record), null, this.now());
  }

  /** What Start may choose, proposed: none wider than the caller's own effective permission. */
  private autonomyChoices(record: GraphRunRecord): ChatPermissionChoice[] {
    if (record.status !== 'proposed') return [];
    const owner = permUser(record);
    const effective = chatPermissionChoice(resolveChatPermissionMode(record.callerNodeId, owner), resolveChatApproveForMe(record.callerNodeId, owner));
    return CHAT_PERMISSION_CHOICE_ORDER.filter((choice) => chatPermissionRank(choice) <= chatPermissionRank(effective));
  }

  // ---- The settle hook and the sweep -------------------------------------------

  /**
   * After every commit of the run: write locks of steps no longer in flight
   * go back (every one once the run ended), which wakes the runs waiting on
   * them; the sweep runs while a run runs.
   */
  committed(record: GraphRunRecord): void {
    const open = record.status === 'running' ? new Set(this.inFlight(record).map((step) => step.stepId)) : new Set<string>();
    for (const checkout of settleAdmission(record.id, open)) {
      const waiting = this.lockWaiters.get(checkout);
      this.lockWaiters.delete(checkout);
      for (const runId of waiting ?? []) if (runId !== record.id) this.kick(runId);
    }
    const running = [...this.host.records.values()].some((run) => isGraphRun(run) && run.status === 'running' && run.state.phase === 'running');
    if (running && !this.sweepTimer) {
      this.sweepTimer = setInterval(() => this.sweep(), SWEEP_MS);
      this.sweepTimer.unref?.();
    } else if (!running && this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = undefined;
    }
  }

  /** Schedule the run again; it commits only when something changed. */
  private kick(runId: string): void {
    this.mutate(runId, (r, fx) => {
      const before = JSON.stringify([r.status, r.state]);
      this.schedule(r, fx);
      return JSON.stringify([r.status, r.state]) !== before ? undefined : false;
    }).catch((error) => log.warn('chat', 'workflow run not scheduled', { runId, error: errorText(error) }));
  }

  /** What the sweep must act on now: a timeout, a quorum deadline, the budget. Otherwise it only refreshes stalls. */
  private due(record: GraphRunRecord, now: number): boolean {
    const { plan, state } = record;
    if (state.budget.limitTokens !== null && !state.pauseRequested && this.spent(record) >= state.budget.limitTokens) return true;
    return plan.steps.some((step) => {
      const current = state.steps[step.id];
      if (!current) return false;
      if (inFlight(current)) return current.errorKind !== 'timeout' && activeNow(current, now) >= step.timeoutMin * MINUTE;
      return current.status === 'pending' && current.quorumReachedAt !== undefined && now >= current.quorumReachedAt + step.quorumWaitMin * MINUTE;
    });
  }

  private sweep(): void {
    const now = this.now();
    for (const record of this.host.records.values()) {
      if (!isGraphRun(record) || record.status !== 'running' || record.state.phase !== 'running') continue;
      if (this.due(record, now)) this.kick(record.id);
      else this.kernel.touchActivity(record.id);
    }
  }

  // ---- Scheduling -------------------------------------------------------------

  private laneGone(record: GraphRunRecord, laneKey: string): boolean {
    const child = record.state.lanes[laneKey]?.childNodeId;
    // A step queued without a turn is opening the branch: its minted id has no node yet.
    const opening = record.plan.steps.some((step) => step.lane === laneKey && record.state.steps[step.id]?.status === 'queued'
      && record.state.steps[step.id].turnId === undefined);
    return child !== undefined && !opening && !childAvailable(child);
  }

  private endStep(step: StepStateV2, status: GraphStepStatus, at: number, extra: Pick<StepStateV2, 'error' | 'errorKind'> = {}): void {
    enter(step, null, at);
    step.status = status;
    step.endedAt = at;
    delete step.waitingReason;
    if (extra.error !== undefined) step.error = extra.error;
    if (extra.errorKind !== undefined) step.errorKind = extra.errorKind;
  }

  /** A lane whose branch the user deleted stops: what ran there is cancelled, what had not started never runs. */
  private stopGoneLanes(record: GraphRunRecord, fx: Effects, now: number): void {
    for (const lane of record.plan.lanes) {
      if (!this.laneGone(record, lane.key)) continue;
      for (const step of record.plan.steps.filter((candidate) => candidate.lane === lane.key)) {
        const state = record.state.steps[step.id];
        if (!inFlight(state) && state.status !== 'pending') continue;
        if (state.turnId && inFlight(state)) this.kernel.requestCancel(fx, record.state.lanes[lane.key].childNodeId!, state.turnId);
        this.endStep(state, 'stopped', now, { error: DETAIL.branchGone, errorKind: 'branch_gone' });
      }
    }
  }

  private enforceTimeouts(record: GraphRunRecord, fx: Effects, now: number): void {
    for (const step of record.plan.steps) {
      const state = record.state.steps[step.id];
      if (!inFlight(state) || !state.turnId || state.errorKind === 'timeout' || activeNow(state, now) < step.timeoutMin * MINUTE) continue;
      state.errorKind = 'timeout';
      this.kernel.requestCancel(fx, record.state.lanes[step.lane].childNodeId!, state.turnId);
    }
  }

  /** Settled usage, and what the turns in flight reported so far. */
  private spent(record: GraphRunRecord): number {
    const live = [...this.inFlight(record).map((step) => step.stepId), ...(inFlight(record.state.finish) ? [GRAPH_FINISH_ID] : [])]
      .reduce((sum, slot) => sum + (this.kernel.liveSlot(record.id, slot)?.usage?.total ?? 0), 0);
    return record.state.budget.usedTokens + live;
  }

  private checkBudget(record: GraphRunRecord): void {
    const { state } = record;
    if (state.budget.limitTokens === null || state.pauseRequested || state.phase === 'paused') return;
    if (this.spent(record) < state.budget.limitTokens) return;
    state.pauseRequested = true;
    state.pauseReason = 'budget';
  }

  /** Turns the run started, and those its queued steps are about to (a branch still opening). */
  private turnsCommitted(record: GraphRunRecord): number {
    const opening = Object.values(record.state.steps).filter((step) => step.status === 'queued' && step.turnId === undefined).length;
    return this.deps.store.countTurns(record.id) + opening;
  }

  private waitForLock(checkout: string, runId: string): void {
    let waiting = this.lockWaiters.get(checkout);
    if (!waiting) {
      waiting = new Set();
      this.lockWaiters.set(checkout, waiting);
    }
    waiting.add(runId);
  }

  /** Start the step if it is ready (design §3.2); true when it ended instead. */
  private advanceStep(record: GraphRunRecord, step: PlanV2Step, fx: Effects, now: number): boolean {
    const { state, plan } = record;
    const current = state.steps[step.id];
    if (current.status !== 'pending') return false;
    const index = plan.steps.indexOf(step);
    const previous = plan.steps.slice(0, index).reverse().find((candidate) => candidate.lane === step.lane);
    if (previous && !TERMINAL.has(state.steps[previous.id].status)) return false;
    const n = step.inputs.length;
    if (n > 0) {
      const statuses = step.inputs.map((input) => state.steps[input.step].status);
      const completed = statuses.filter((status) => status === 'completed').length;
      const ended = statuses.filter((status) => TERMINAL.has(status)).length;
      if (completed >= step.minInputs) current.quorumReachedAt ??= now;
      if (ended === n && completed === 0) {
        this.endStep(current, 'skipped', now, { errorKind: 'upstream_missing' });
        return true;
      }
      const quorum = completed >= step.minInputs && (ended === n || now >= current.quorumReachedAt! + step.quorumWaitMin * MINUTE);
      if (!quorum && !(ended === n && completed >= 1)) return false;
    }
    if (state.phase === 'paused' || state.pauseRequested) {
      enter(current, 'paused', now);
      return false;
    }
    const lane = laneOf(record, step);
    const checkout = this.checkoutOf(record);
    const refusal = admit(record.id, checkout, this.inFlight(record), { stepId: step.id, runtimeId: lane.runtime, write: lane.access === 'write' });
    if (refusal) {
      enter(current, 'admission', now);
      if (refusal === 'write_lock') this.waitForLock(checkout, record.id);
      return false;
    }
    if (this.turnsCommitted(record) >= GRAPH_LIMITS.turns) {
      this.endStep(current, 'failed', now, { error: DETAIL.turnBudget });
      return true;
    }
    this.queue(record, step, lane, fx, now);
    return false;
  }

  /** The step's next attempt: through the open queue when its lane has no usable branch, else on the branch. */
  private queue(record: GraphRunRecord, step: PlanV2Step, lane: PlanV2Lane, fx: Effects, now: number): void {
    const previous = record.state.steps[step.id];
    // A new attempt: only its count, the earlier attempts and the timeline carry over.
    const current: StepStateV2 = { ...emptyStep(), status: 'queued', attempt: previous.attempt + 1, attempts: previous.attempts, segments: previous.segments, queuedAt: now };
    record.state.steps[step.id] = current;
    enter(current, 'queued', now);
    const child = record.state.lanes[lane.key].childNodeId;
    if (child === undefined || !childAvailable(child)) {
      fx.push(() => this.kernel.enqueueLaunch(record.id, lane.key));
      return;
    }
    const prepared = this.prepareStepTurn(record, step, lane);
    fx.push(() => { this.runStepTurn(record, prepared); });
  }

  private mayStartOn(record: AnyRunRecord | undefined, stepId: string | null): boolean {
    if (!isGraphRun(record) || record.status !== 'running' || record.state.cancelRequested || this.deps.chat.isShuttingDown()) return false;
    if (callerUnavailable(record.callerNodeId, record.workspaceId) !== null) return false;
    if (stepId === null) return inFlight(record.state.finish);
    const step = record.state.steps[stepId];
    const laneKey = record.plan.steps.find((candidate) => candidate.id === stepId)?.lane;
    return inFlight(step) && !step.skippedByUser && !!laneKey && !this.laneGone(record, laneKey);
  }

  private mayStart(runId: string, stepId: string | null): boolean {
    return this.mayStartOn(this.host.records.get(runId), stepId);
  }

  private planSource(record: GraphRunRecord, plan: Omit<ThreadMessagePlanSource, 'runId'>, hop: number): DurableMessageMetadata {
    return {
      threadMessage: {
        fromNodeId: record.callerNodeId,
        fromTitle: sanitizeThreadTitle(getNode(record.callerNodeId)?.title ?? null),
        hop,
        plan: { runId: record.id, ...plan },
      },
    };
  }

  /** The prompt inputs of a step or the finish: each step's final answer, or why there is none. */
  private promptInputs(record: GraphRunRecord, stepIds: readonly string[], waitedMin: number | null): { inputs: PromptInput[]; sources: PreparedTurn['sources'] } {
    const records = this.stepRecords(record);
    const sources: PreparedTurn['sources'] = [];
    const inputs = stepIds.map((stepId): PromptInput => {
      const state = record.state.steps[stepId];
      const entry = records.find((candidate) => candidate.stepId === stepId)!;
      const nodeId = state.turnId ? this.deps.store.turn(state.turnId)?.nodeId : undefined;
      if (state.status === 'completed' && state.turnId && nodeId) {
        sources.push({ nodeId, turnId: state.turnId });
        return {
          stepId, status: 'used', from: `${entry.runtimeLabel} · ${entry.modelLabel}`, nodeId, turnId: state.turnId,
          text: this.deps.store.readStepAnswer(nodeId, state.turnId)?.content ?? '',
        };
      }
      const reason = TERMINAL.has(state.status) ? missingReason(entry)
        : waitedMin !== null ? `still running after the ${waitedMin} min quorum wait` : 'still running';
      return { stepId, status: 'missing', reason };
    });
    return { inputs, sources };
  }

  /** Seeds the lane's branch with the run's autonomy (seedLane records what to give back); a seed not given back yet stays. */
  private seed(record: GraphRunRecord, childNodeId: string, opts: { created: boolean; prior?: { mode: string | null; approveForMe: boolean } }): void {
    const { autonomy } = record.state;
    if (!autonomy || (!opts.created && autonomy.restore.some((entry) => entry.nodeId === childNodeId && !entry.done))) return;
    try {
      seedLane(autonomy, { nodeId: childNodeId, ...opts }, permUser(record));
    } catch (error) {
      log.warn('chat', 'workflow lane permission not seeded', { runId: record.id, childNodeId, error: errorText(error) });
    }
  }

  /** Record the step's turn and write its prompt (its nonce and what it received are kept on the step). */
  private prepareStepTurn(record: GraphRunRecord, step: PlanV2Step, lane: PlanV2Lane): PreparedTurn {
    const laneState = record.state.lanes[lane.key];
    const childNodeId = laneState.childNodeId!;
    const current = record.state.steps[step.id];
    const turnId = `mm-${record.nativeId.slice(3)}-w-${lane.key}-g${laneState.generation}-${step.id}-a${current.attempt}`;
    const nonce = randomBytes(6).toString('hex');
    const { inputs, sources } = this.promptInputs(record, step.inputs.map((input) => input.step),
      step.minInputs < step.inputs.length ? step.quorumWaitMin : null);
    const { text, manifest } = formatStepPrompt({
      id: step.id, prompt: step.prompt, access: lane.access, runTitle: record.plan.title,
      callerNodeId: record.callerNodeId, callerTitle: getNode(record.callerNodeId)?.title ?? null,
    }, inputs, nonce);
    current.turnId = turnId;
    current.nonce = nonce;
    current.inputsReceived = manifest;
    this.seed(record, childNodeId, { created: false });
    this.kernel.recordTurn(record, turnId, childNodeId, step.id, 'answer', 0, current.attempt, laneState.generation);
    const userMetadata = this.planSource(record, {
      step: 'step', stepId: step.id, laneKey: lane.key, laneLabel: lane.label, access: lane.access, attempt: current.attempt, context: lane.context,
    }, 1);
    return { runId: record.id, stepId: step.id, turnId, childNodeId, text, userMetadata, sources };
  }

  private runStepTurn(record: GraphRunRecord, turn: PreparedTurn, opened?: { session: AgentSession; release(): void }): PlanTurnHandle {
    const { runId, stepId, turnId, childNodeId } = turn;
    const handle = startPlanTurn(this.kernel.turnDeps, {
      ownerUserId: record.ownerUserId,
      workspaceId: record.workspaceId,
      nodeId: childNodeId,
      turnId,
      text: turn.text,
      userMetadata: turn.userMetadata,
      ...(opened ? { opened } : {}),
      shouldStart: () => this.mayStart(runId, stepId),
      beforeStart: (session) => {
        const to = { nodeId: childNodeId, turnId };
        carrySenderTrust(record.callerNodeId, record.callerTurnId, to, session.runtimeId);
        for (const source of turn.sources) carryReplyTrust(source, to, session.runtimeId);
      },
      onBegan: () => { void this.kernel.markBegan(runId, turnId); },
      onWaitingForParent: (waiting) => this.kernel.waitingForParent(turnId, waiting),
    });
    void handle.outcome.then((outcome) => this.kernel.settle(runId, turnId, outcome));
    return handle;
  }

  /** Once every step ended: the finish, or the run's end when it has nothing to bring. */
  private advanceFinish(record: GraphRunRecord, fx: Effects, now: number): void {
    const { state, plan } = record;
    if (state.finish.status !== 'pending' || plan.steps.some((step) => !TERMINAL.has(state.steps[step.id].status))) return;
    if (state.pauseRequested || state.phase === 'paused') return;
    const from = finishSteps(record);
    if (!from.some((stepId) => state.steps[stepId]?.status === 'completed')) {
      const delivered = plan.finish.kind === 'deliver' ? this.stepRecords(record).find((entry) => entry.stepId === from[0]) : undefined;
      this.finish(record, 'failed', delivered ? `${stepName(plan, delivered.stepId)} did not finish: ${missingReason(delivered)}` : DETAIL.noAnswer);
      return;
    }
    if (this.turnsCommitted(record) >= GRAPH_LIMITS.turns) {
      this.finish(record, 'failed', DETAIL.turnBudget);
      return;
    }
    const finish = state.finish;
    const attempt = finish.attempt + 1;
    const turnId = `mm-${record.nativeId.slice(3)}-fin-a${attempt}`;
    const nonce = randomBytes(6).toString('hex');
    Object.assign(finish, { status: 'queued' as const, turnId, attempt, startedAt: now, nonce });
    delete finish.endedAt;
    delete finish.error;
    this.kernel.recordTurn(record, turnId, record.callerNodeId, null, 'synthesis', 0, attempt);
    const { inputs, sources } = this.promptInputs(record, from, null);
    const text = formatRunReport({
      title: plan.title,
      startedAt: record.startedAt ?? now,
      endedAt: now,
      tokens: state.budget.usedTokens > 0 ? state.budget.usedTokens : null,
      turns: this.deps.store.countTurns(record.id),
      records: this.stepRecords(record),
      finish: plan.finish.kind === 'deliver' ? plan.finish : { kind: 'synthesize', from },
      inputs,
    }, nonce);
    const source = plan.finish.kind === 'deliver'
      ? { step: 'deliver' as const, stepId: plan.finish.step, branches: 1 }
      : { step: 'synthesis' as const, branches: from.length };
    this.kernel.startCallerTurn(record, turnId, text, this.planSource(record, source, 2), sources, fx, () => this.mayStart(record.id, null),
      { retryWhenBusy: true });
  }

  // ---- Settling -----------------------------------------------------------------

  /** A settled turn's usage counts against the budget; a step that reported none is listed as unknown. */
  private count(record: GraphRunRecord, stepId: string | null, tokens: GraphTokens | undefined): void {
    const { budget } = record.state;
    if (tokens?.total !== undefined) budget.usedTokens += tokens.total;
    else if (stepId !== null && !budget.unknownSteps.includes(stepId)) budget.unknownSteps.push(stepId);
  }

  private recordAttempt(step: StepStateV2, turnId: string, outcome: string, tokens: GraphTokens | undefined, now: number): void {
    step.attempts.push(defined({
      attempt: step.attempt, turnId, outcome, errorKind: step.errorKind, error: step.error, startedAt: step.startedAt, endedAt: now, tokens,
    }));
    if (step.attempts.length > GRAPH_LIMITS.attempts) step.attempts.splice(0, step.attempts.length - GRAPH_LIMITS.attempts);
  }

  /** A step's turn ended while the step was in flight. A skip (set before its cancel) is never overwritten: the step is not in flight then. */
  private applyOutcome(record: GraphRunRecord, planStep: PlanV2Step, step: StepStateV2, outcome: PlanTurnOutcome, content: string, now: number): void {
    const timedOut = step.errorKind === 'timeout';
    delete step.errorKind;
    if (outcome.kind === 'completed') {
      const visible = stripSentinelsStreamingSafe(content).trim();
      this.endStep(step, 'completed', now);
      delete step.error;
      if (visible) step.excerpt = clamp(visible, MULTI_MODEL_LIMITS.excerpt);
    } else if (outcome.kind === 'failed') {
      this.endStep(step, 'failed', now, { error: clamp(outcome.error, GRAPH_LIMITS.error), errorKind: classifyStepError({ message: outcome.error, category: outcome.category }) });
    } else if (outcome.kind === 'interrupted') {
      this.endStep(step, 'interrupted', now, { errorKind: 'interrupted' });
    } else if (timedOut) {
      this.endStep(step, 'failed', now, { error: `Timed out after ${planStep.timeoutMin} min of active time`, errorKind: 'timeout' });
    } else if (!record.state.cancelRequested && step.turnId && this.kernel.userStopped.has(step.turnId)) {
      this.endStep(step, 'stopped', now, { errorKind: 'stopped' });
    } else {
      this.endStep(step, 'cancelled', now, { errorKind: 'cancelled' });
    }
  }

  /** An input that ended after a step started without it is late there, and wakes nothing. */
  private markLate(record: GraphRunRecord, stepId: string): void {
    for (const step of Object.values(record.state.steps)) {
      if (step.status === 'pending') continue;
      for (const receipt of step.inputsReceived ?? []) if (receipt.stepId === stepId && receipt.status === 'missing') receipt.status = 'late';
    }
  }

  private settledFinish(record: GraphRunRecord, ref: TurnRef, outcome: PlanTurnOutcome): SettleResult {
    const { finish } = record.state;
    const current = finish.turnId === ref.turnId && finish.attempt === ref.attempt;
    this.kernel.closeTurn(ref.turnId, outcome, this.kernel.userStopped.has(ref.turnId));
    if (!current) return 'stale';
    const answer = outcome.kind === 'completed' ? this.deps.store.readStepAnswer(record.callerNodeId, ref.turnId) : null;
    this.count(record, null, usageTokensOf(answer?.usageSummary) ?? this.kernel.liveSlot(record.id, GRAPH_FINISH_ID)?.usage);
    if (!inFlight(finish)) return 'recorded';
    const verb = record.plan.finish.kind === 'deliver' ? 'deliver' : 'synthesize';
    finish.endedAt = this.now();
    const running = record.status === 'running';
    if (outcome.kind === 'completed') {
      finish.status = 'completed';
      if (running) this.finish(record, 'completed', null);
    } else if (outcome.kind === 'failed') {
      finish.status = 'failed';
      finish.error = clamp(outcome.error, GRAPH_LIMITS.error);
      if (running) this.finish(record, 'failed', `Couldn't ${verb} the answers: ${finish.error}`);
    } else if (outcome.kind === 'interrupted') {
      finish.status = 'interrupted';
      // While shutting down the run stays as it is; restart recovery interrupts it.
      if (running && !this.deps.chat.isShuttingDown()) this.finish(record, 'interrupted', DETAIL.interrupted);
    } else {
      finish.status = 'cancelled';
      if (running) this.finish(record, 'cancelled', record.state.cancelRequested ? DETAIL.stopped : DETAIL.finishStopped);
    }
    return 'applied';
  }

  // ---- Transitions the facade drives ---------------------------------------------

  /** The run ends: its approvals go, and its lanes get their permission back (never while it is open). */
  finish(record: GraphRunRecord, phase: EndPhase, detail: string | null): void {
    const { state } = record;
    record.status = phase;
    record.endedAt = this.now();
    state.phase = phase;
    if (detail) state.statusDetail = detail;
    else delete state.statusDetail;
    delete state.pauseRequested;
    this.kernel.mirror.withdrawAll(record.nativeId);
    restoreAutonomy(state, { nodeId: record.callerNodeId, ownerUserId: permUser(record) });
  }

  /** Start: the autonomy snapshot (never above the caller's own), the budget, every lane and step. */
  start(record: GraphRunRecord, fx: Effects, opts: { autonomy: { mode: ChatPermissionMode; approveForMe: boolean }; budgetTokens?: number }): void {
    const { plan, state } = record;
    const now = this.now();
    if (opts.budgetTokens !== undefined) plan.limits = { budgetTokens: opts.budgetTokens };
    state.autonomy = snapshotAutonomy({ nodeId: record.callerNodeId, ownerUserId: permUser(record) }, opts.autonomy, now);
    state.budget = { limitTokens: plan.limits.budgetTokens ?? null, usedTokens: 0, extensions: 0, unknownSteps: [] };
    state.lanes = Object.fromEntries(plan.lanes.map((lane) => [lane.key, { generation: 0, previousChildNodeIds: [] }]));
    state.steps = Object.fromEntries(plan.steps.map((step) => [step.id, emptyStep()]));
    state.finish = { status: 'pending', attempt: 0 };
    state.phase = 'running';
    delete state.cancelRequested;
    delete state.statusDetail;
    record.status = 'running';
    record.startedAt = now;
    record.endedAt = null;
    this.schedule(record, fx);
  }

  /** Stop all (or the caller went away): what runs is cancelled, and the run ends cancelled now. */
  stop(record: GraphRunRecord, fx: Effects, detail: string): void {
    const { state } = record;
    const now = this.now();
    state.cancelRequested = true;
    for (const step of record.plan.steps) {
      const current = state.steps[step.id];
      if (!inFlight(current)) continue;
      if (current.turnId) this.kernel.requestCancel(fx, state.lanes[step.lane].childNodeId!, current.turnId);
      else this.endStep(current, 'cancelled', now, { errorKind: 'cancelled' });
    }
    if (inFlight(state.finish) && state.finish.turnId) this.kernel.requestCancel(fx, record.callerNodeId, state.finish.turnId);
    this.finish(record, 'cancelled', detail);
  }

  /** The user skips a step: it is skipped at once (downstream steps go on without it); its turn is cancelled after. */
  skip(record: GraphRunRecord, stepId: string, fx: Effects): void {
    if (record.status !== 'running') throw conflict('not_running', 'This run is not running');
    const step = record.state.steps[stepId];
    const planStep = record.plan.steps.find((candidate) => candidate.id === stepId);
    if (!step || !planStep) throw notFound();
    if (TERMINAL.has(step.status)) throw conflict('not_running', 'This step has already ended');
    const running = inFlight(step) && step.turnId !== undefined;
    step.skippedByUser = true;
    this.endStep(step, 'skipped', this.now(), { errorKind: 'skipped' });
    if (running) {
      this.kernel.mirror.withdraw(record.nativeId, stepId);
      this.kernel.requestCancel(fx, record.state.lanes[planStep.lane].childNodeId!, step.turnId!);
    }
    this.schedule(record, fx);
  }

  /**
   * Retry of an ended run: the steps that did not complete (and the user did
   * not skip) run again, from their lane's branch, or a new one when it was
   * deleted. Completed steps keep their answers.
   */
  retry(record: GraphRunRecord, fx: Effects): boolean | void {
    const { state, plan } = record;
    if (record.status === 'running') return false;
    if (record.startedAt === null) throw conflict('not_running', 'This plan was never started');
    if (record.status === 'completed') throw conflict('not_running', 'Nothing in this run needs a retry');
    if (this.deps.store.openTurns(record.id).length > 0) throw conflict('thread_busy', 'Still stopping the steps. Try again in a moment.');
    const gone = callerUnavailable(record.callerNodeId, record.workspaceId);
    if (gone) throw conflict('caller_unavailable', gone === 'moved' ? DETAIL.moved : DETAIL.removed);
    if (this.deps.store.listRunsForCaller(record.callerNodeId, ['running']).some((other) => other.id !== record.id)) {
      throw conflict('already_running', 'Another multi-model run is already running in this chat');
    }
    record.status = 'running';
    record.endedAt = null;
    state.phase = 'running';
    for (const key of ['cancelRequested', 'statusDetail', 'pauseRequested', 'pauseReason'] as const) delete state[key];
    for (const lane of Object.values(state.lanes)) {
      if (lane.childNodeId === undefined || !childRowExists(lane.childNodeId) || childAvailable(lane.childNodeId)) continue;
      // Every new branch gets a new generation, so its turn ids never repeat an earlier branch's.
      lane.previousChildNodeIds.push(lane.childNodeId);
      lane.generation += 1;
      delete lane.childNodeId;
    }
    for (const step of plan.steps) {
      const current = state.steps[step.id];
      if (current.status === 'completed' || current.skippedByUser) continue;
      state.steps[step.id] = { ...emptyStep(), attempt: current.attempt, attempts: current.attempts, segments: current.segments, ...(current.tokens ? { tokens: current.tokens } : {}) };
    }
    if (state.finish.status !== 'completed') state.finish = { status: 'pending', attempt: state.finish.attempt };
    this.schedule(record, fx);
  }

  /** A run paused for its budget goes on with half of its first limit more. */
  continueBudget(record: GraphRunRecord, fx: Effects): void {
    const { state, plan } = record;
    const pausing = state.phase === 'paused' || state.pauseRequested;
    if (record.status !== 'running' || state.pauseReason !== 'budget' || !pausing || state.budget.limitTokens === null) {
      throw conflict('not_running', 'This run is not paused for its budget');
    }
    state.budget.limitTokens += Math.ceil((plan.limits.budgetTokens ?? state.budget.limitTokens) * BUDGET_EXTENSION);
    state.budget.extensions += 1;
    delete state.pauseRequested;
    delete state.pauseReason;
    state.phase = 'running';
    this.schedule(record, fx);
  }

  // ---- Lanes ------------------------------------------------------------------------

  /** A queued step the open queue does not launch ends without a turn. */
  private endUnlaunched(record: GraphRunRecord, stepId: string, laneKey: string): void {
    const step = record.state.steps[stepId];
    const now = this.now();
    if (this.deps.chat.isShuttingDown()) this.endStep(step, 'interrupted', now, { errorKind: 'interrupted' });
    else if (this.laneGone(record, laneKey)) this.endStep(step, 'stopped', now, { error: DETAIL.branchGone, errorKind: 'branch_gone' });
    else this.endStep(step, 'cancelled', now, { errorKind: 'cancelled' });
  }

  /**
   * The open queue's job for a lane's first step (and for a step whose lane
   * lost its branch): create the branch, seeded with the run's autonomy (or
   * reopen a kept one), record the turn and start it. A new branch holds
   * the queue until its turn began, at most HOLD_UNTIL_BEGAN_MS.
   */
  launchLane(runId: string, laneKey: string): Promise<void> {
    return this.kernel.serialOpen(async () => {
      let launch = null as { stepId: string; childNodeId: string; create: boolean } | null;
      let record = await this.mutate(runId, (r, fx) => {
        const lane = r.plan.lanes.find((candidate) => candidate.key === laneKey);
        const laneState = r.state.lanes[laneKey];
        const step = r.plan.steps.find((candidate) => candidate.lane === laneKey && r.state.steps[candidate.id]?.status === 'queued'
          && r.state.steps[candidate.id].turnId === undefined);
        if (!lane || !laneState || !step) return false;
        if (!this.mayStartOn(r, step.id)) {
          this.endUnlaunched(r, step.id, laneKey);
          this.schedule(r, fx);
          return;
        }
        // Checked again at the lane's start: a runtime's configuration (Kiro's agent) can change after the plan validated.
        if (!this.deps.readyModels.takesWorkflowLane(lane.runtime)) {
          const { runtimeLabel } = this.deps.readyModels.labelsFor(lane.runtime, null, null);
          this.endStep(r.state.steps[step.id], 'failed', this.now(),
            { error: `lane_runtime_refused: ${runtimeLabel} cannot run a workflow lane now; Michi cannot hold its lanes to reading`, errorKind: 'runtime_error' });
          this.schedule(r, fx);
          return;
        }
        if (laneState.childNodeId !== undefined && childRowExists(laneState.childNodeId) && !childAvailable(laneState.childNodeId)) {
          laneState.previousChildNodeIds.push(laneState.childNodeId);
          laneState.generation += 1;
          delete laneState.childNodeId;
        }
        laneState.childNodeId ??= `n-${(this.deps.newUuid ?? randomUUID)()}`;
        launch = { stepId: step.id, childNodeId: laneState.childNodeId, create: !getNode(laneState.childNodeId) };
      }) as GraphRunRecord;
      if (!launch) return;
      const { stepId, childNodeId, create } = launch;
      const lane = record.plan.lanes.find((candidate) => candidate.key === laneKey)!;
      let opened: { session: AgentSession; release(): void; priorPermission?: { mode: string | null; approveForMe: boolean } };
      try {
        if (create) {
          const autonomy = record.state.autonomy;
          const child = await this.deps.createChild({
            ownerUserId: record.ownerUserId, callerNodeId: record.callerNodeId, runId, childNodeId,
            permissionMode: autonomy?.mode ?? 'ask', approveForMe: autonomy?.mode === 'ask' && autonomy.approveForMe,
            choice: {
              runtimeId: lane.runtime, providerId: lane.provider ?? null, modelId: lane.model ?? null, reasoning: lane.effort ?? null,
              ...this.deps.readyModels.labelsFor(lane.runtime, lane.provider ?? null, lane.model ?? null),
            },
            context: lane.context, askMessageId: record.askMessageId, title: lane.label,
          });
          opened = child;
        } else {
          const session = await this.deps.ensureSession({ ownerUserId: record.ownerUserId, workspaceId: record.workspaceId, nodeId: childNodeId });
          if (!session) throw new Error('its session is no longer available');
          opened = { session, release: await this.deps.acquireRestoreLock(childNodeId) };
        }
      } catch (error) {
        await this.mutate(runId, (r, fx) => {
          const laneState = r.state.lanes[laneKey];
          const step = r.state.steps[stepId];
          if (!laneState || laneState.childNodeId !== childNodeId || step?.status !== 'queued') return false;
          if (!getNode(childNodeId)) delete laneState.childNodeId;
          const message = `Could not open ${lane.label}: ${errorText(error)}`;
          this.endStep(step, 'failed', this.now(), { error: clamp(message, GRAPH_LIMITS.error), errorKind: classifyStepError({ message }) });
          this.schedule(r, fx);
        });
        return;
      }
      let prepared = null as PreparedTurn | null;
      record = await this.mutate(runId, (r, fx) => {
        const step = r.state.steps[stepId];
        const planStep = r.plan.steps.find((candidate) => candidate.id === stepId)!;
        if (!step || step.status !== 'queued' || step.turnId !== undefined || r.state.lanes[laneKey]?.childNodeId !== childNodeId) return false;
        if (!this.mayStartOn(r, stepId)) {
          this.endUnlaunched(r, stepId, laneKey);
          this.schedule(r, fx);
          return;
        }
        if (create) this.seed(r, childNodeId, { created: true, prior: opened.priorPermission ?? { mode: null, approveForMe: false } });
        prepared = this.prepareStepTurn(r, planStep, lane);
      }).catch((error) => { opened.release(); throw error; }) as GraphRunRecord;
      if (!prepared) {
        opened.release();
        return;
      }
      const handle = this.runStepTurn(record, prepared, opened);
      if (create) await holdUntilBegan(handle.began, this.deps.holdUntilBeganMs);
    });
  }

  // ---- Restart recovery ---------------------------------------------------------------

  /**
   * Proposed and paused runs come back as they were (a proposed one whose
   * caller is gone is cancelled); a running one settles what its turns'
   * receipts say, reconciles its branches and ends interrupted, for Retry,
   * unless its finish had completed. Ending gives the lanes their
   * permission back.
   */
  recover(record: GraphRunRecord): void {
    const { state } = record;
    const now = this.now();
    if (record.status === 'proposed' || state.phase === 'paused') {
      const gone = record.status === 'proposed' && callerUnavailable(record.callerNodeId, record.workspaceId);
      if (gone) {
        this.finish(record, 'cancelled', gone === 'moved' ? DETAIL.moved : DETAIL.removed);
        if (!this.deps.store.saveRun(record, record.revision, now)) return;
      }
      this.kernel.attach(record);
      return;
    }
    for (const turn of this.deps.store.openTurns(record.id)) {
      const outcome = this.kernel.recoveredOutcome(turn.turnId);
      this.kernel.closeTurn(turn.turnId, outcome, false);
      const step = turn.threadKey === null ? undefined : state.steps[turn.threadKey];
      const planStep = record.plan.steps.find((candidate) => candidate.id === turn.threadKey);
      if (step && planStep && step.turnId === turn.turnId && inFlight(step)) {
        const answer = outcome.kind === 'completed' ? this.deps.store.readStepAnswer(turn.nodeId, turn.turnId) : null;
        const tokens = usageTokensOf(answer?.usageSummary);
        this.count(record, planStep.id, tokens);
        this.applyOutcome(record, planStep, step, outcome, answer?.content ?? '', now);
        if (tokens) step.tokens = tokens;
        this.recordAttempt(step, turn.turnId, outcome.kind, tokens, now);
      } else if (turn.threadKey === null && state.finish.turnId === turn.turnId && inFlight(state.finish)) {
        state.finish.status = outcome.kind === 'completed' ? 'completed' : outcome.kind === 'failed' ? 'failed' : 'interrupted';
        state.finish.endedAt = now;
        if (outcome.kind === 'failed') state.finish.error = clamp(outcome.error, GRAPH_LIMITS.error);
      }
    }
    this.kernel.reconcileChildren(record);
    for (const step of Object.values(state.steps)) if (inFlight(step)) this.endStep(step, 'interrupted', now, { errorKind: 'interrupted' });
    if (inFlight(state.finish)) Object.assign(state.finish, { status: 'interrupted', endedAt: now });
    if (state.finish.status === 'completed') this.finish(record, 'completed', null);
    else this.finish(record, 'interrupted', DETAIL.interrupted);
    if (!this.deps.store.saveRun(record, record.revision, now)) return;
    this.kernel.attach(record);
  }
}
