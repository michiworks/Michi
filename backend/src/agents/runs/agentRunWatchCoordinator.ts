import { AgentRunCompletionMode, AgentRunStatus, type AgentRunDtoV1, type AgentRunWatchDtoV1, type WatchConditionV1 } from 'michi-shared';
import { isTerminalRunStatus } from './agentRunStateMachine';
import type { ResolveRunGitHandoff } from './runGitHandoff';
import { watchHandoff } from './agentRunWakeSources';
import type {
  AgentRunClock,
  AgentRunNotifier,
  AgentRunRepositoryPort,
  ParentContinuationSink,
  WatchWakePort,
} from './ports';
import { systemAgentRunClock } from './ports';

export function watchConditionSatisfied(condition: WatchConditionV1,
  runs: readonly AgentRunDtoV1[], now: number, manual = false): boolean {
  const terminalCount = runs.filter((run) => isTerminalRunStatus(run.status)).length;
  switch (condition.kind) {
    case 'all': return runs.length > 0 && terminalCount === runs.length;
    case 'any': return terminalCount > 0;
    case 'quorum': return terminalCount >= condition.count;
    case 'deadline': return now >= condition.at;
    case 'manual': return manual;
  }
}

type ParentTurn = Pick<AgentRunWatchDtoV1, 'ownerUserId' | 'workspaceId' | 'parentRunId' | 'parentNodeId' | 'parentTurnId'>;

function parentTurnKey(turn: ParentTurn): string {
  return JSON.stringify([turn.ownerUserId, turn.workspaceId, turn.parentRunId, turn.parentNodeId, turn.parentTurnId]);
}

/** Whether watchSpawnedRun made a Watch, told from durable state: an all wake Watch over Runs its Parent turn spawned with wake. */
function isSpawnWatch(watch: AgentRunWatchDtoV1, runs: readonly AgentRunDtoV1[]): boolean {
  return watch.completionMode === 'wake' && watch.condition.kind === 'all' && runs.every((run) =>
    run.completionMode === AgentRunCompletionMode.Wake && parentTurnKey(run) === parentTurnKey(watch));
}

/** The wake a Run's task question owes its Watch's Parent chat: one per interaction. */
function questionWakeId(interactionId: string): string {
  return `agent-attention-${interactionId}`;
}

/** A Parent chat's turn that read results of a wake Watch's Runs. */
export interface WatchReader { ownerUserId: string; nodeId: string; turnId: string }

interface ClaimedWatch {
  watch: AgentRunWatchDtoV1;
  runs: AgentRunDtoV1[];
  /** The run_end wake fireWatch owed (a Parent chat's wake Watch); null otherwise. */
  wakeId: string | null;
}

interface WatchEvaluation {
  started: boolean;
  manual: boolean;
  promise: Promise<boolean>;
}

type WatchFailure = { watchId: string; message: string };

interface WatchRecovery {
  /** Active Watches this sweep fired. */
  activeEvaluated: number;
  /** Fired Watches whose pending delivery this sweep started again. */
  deliveriesRetried: number;
  failures: WatchFailure[];
  /**
   * Settles once every delivery this sweep started has: with the ones that
   * failed, for the next sweep to retry. Absent when it started none. A
   * delivery to a Parent Run can wait on that Run, so the sweep does not
   * wait for it. A Parent chat's wakes are the wake dispatcher's.
   */
  deliveries?: Promise<WatchFailure[]>;
}

export class AgentRunWatchCoordinator {
  private readonly clock: AgentRunClock;
  /** The active Watch each Parent turn's Runs spawned with wake join; a hint that does not survive a restart. */
  private readonly spawnWatches = new Map<string, string>();
  private readonly evaluations = new Map<string, WatchEvaluation>();
  private readonly delivering = new Set<string>();
  /**
   * The Run results each running turn read, by the Watch that holds the Runs,
   * and those the chat's completed turns read, by the wake they were read
   * ahead of. Memory only: after a restart a wake brings its results again,
   * which loses nothing.
   */
  private readonly turnReads = new Map<string, { reader: WatchReader; watches: Map<string, Set<string>> }>();
  private readonly completedReads = new Map<string, Set<string>>();
  private recovery: Promise<WatchRecovery> | null = null;

  constructor(
    private readonly repository: AgentRunRepositoryPort,
    private readonly notifier: AgentRunNotifier,
    private readonly parentSink: ParentContinuationSink,
    clock: AgentRunClock = systemAgentRunClock,
    private readonly gitHandoff?: ResolveRunGitHandoff,
    /** The wakes owed Parent chats; null: nothing is scheduled here (the next boot's dispatcher delivers what fireWatch owed). */
    private readonly wakes: WatchWakePort | null = null,
  ) { this.clock = clock; }

  /**
   * A Run a wake Watch holds that stops to wait for a task answer would otherwise wait unseen: its Parent chat ended its turn to
   * be woken when the Runs end. The Parent is owed a wake for the question once (a run_question wake, one per
   * interaction), and the Watch stays active to wake it again with the results. True when this call owed it.
   */
  attendWaiting(runId: string): Promise<boolean> {
    if (!this.wakes) return Promise.resolve(false);
    const watch = this.repository.listActiveWatchesForRun(runId)
      .map((member) => this.repository.getWatch(member.ownerUserId, member.id))
      .find((candidate): candidate is AgentRunWatchDtoV1 => candidate?.status === 'active'
        && candidate.completionMode === 'wake' && !!candidate.parentNodeId);
    if (!watch) return Promise.resolve(false);
    const run = this.repository.getRun(watch.ownerUserId, runId);
    const interaction = run?.status === AgentRunStatus.Waiting ? this.pendingInteraction(watch.ownerUserId, runId) : null;
    if (!run || !interaction || interaction.kind === 'permission') return Promise.resolve(false);
    const id = questionWakeId(interaction.id);
    const owed = this.wakes.oweQuestion({
      id,
      ownerUserId: watch.ownerUserId,
      workspaceId: watch.workspaceId,
      targetNodeId: watch.parentNodeId!,
      sourceRef: `${runId}:${interaction.id}`,
      callerTurnId: watch.parentTurnId,
    });
    if (owed) this.wakes.schedule(id);
    return Promise.resolve(owed);
  }

  /** A Run's task question was answered: the wake owed for it is withdrawn, unless its turn is already starting. */
  questionAnswered(interactionId: string): void {
    this.wakes?.withdraw(questionWakeId(interactionId), 'answered');
  }

  /**
   * wait_agent or check_agent returned these members' final results to a turn
   * of the chat a wake Watch wakes. Once the chat has read every member's, the
   * wake would only bring them again, so it is withdrawn: at once when the
   * turn is the one the Watch wakes (its parentTurnId), else when the turn
   * completes (turnFinalized), as one that is stopped or fails may never have
   * used what it read.
   */
  async resultsRead(reader: WatchReader, watchId: string, runIds: readonly string[]): Promise<void> {
    let watch = this.repository.getWatch(reader.ownerUserId, watchId);
    if (!watch || watch.completionMode !== 'wake' || watch.parentNodeId !== reader.nodeId) return;
    const turn = this.turnReads.get(reader.turnId) ?? { reader, watches: new Map<string, Set<string>>() };
    this.turnReads.set(reader.turnId, turn);
    const read = new Set([...turn.watches.get(watchId) ?? [], ...runIds]);
    turn.watches.set(watchId, read);
    if (watch.status === 'active') {
      await this.evaluate(reader.ownerUserId, watchId);
      watch = this.repository.getWatch(reader.ownerUserId, watchId) ?? watch;
    }
    if (watch.parentTurnId === reader.turnId) this.withdrawIfRead(watch, read);
  }

  /** A chat turn ended: what it read counts for the chat's later turns, and withdraws the wakes it completes, only if it completed. */
  turnFinalized(turn: { turnId: string; completed: boolean }): void {
    const reads = this.turnReads.get(turn.turnId);
    this.turnReads.delete(turn.turnId);
    if (reads && turn.completed) {
      for (const [watchId, runIds] of reads.watches) {
        const watch = this.repository.getWatch(reads.reader.ownerUserId, watchId);
        if (!watch) continue;
        this.completedReads.set(watch.requestedTurnId, new Set([...this.completedReads.get(watch.requestedTurnId) ?? [], ...runIds]));
        this.withdrawIfRead(watch, runIds);
      }
    }
    // The wake's own turn: its Watch has nothing left to withdraw.
    this.completedReads.delete(turn.turnId);
  }

  /** Withdraws a fired Watch's wake once the turn (`read`) and the chat's completed turns have read every member. */
  private withdrawIfRead(watch: AgentRunWatchDtoV1, read: ReadonlySet<string>): void {
    const before = this.completedReads.get(watch.requestedTurnId);
    if (watch.status !== 'fired' || !watch.runIds.every((id) => read.has(id) || before?.has(id))) return;
    this.completedReads.delete(watch.requestedTurnId);
    this.wakes?.withdraw(watch.requestedTurnId, 'consumed_by_wait');
  }

  private pendingInteraction(ownerUserId: string, runId: string) {
    return this.repository.listInteractions?.(ownerUserId, runId)
      .filter((interaction) => interaction.status === 'pending').at(-1) ?? null;
  }

  create(ownerUserId: string, workspaceId: string, runIds: readonly string[], condition: WatchConditionV1,
    completionMode: 'notify' | 'wake', parent: {
      parentRunId: string | null; parentNodeId: string | null; parentTurnId: string | null;
    }, operationId: string): AgentRunWatchDtoV1 {
    return this.repository.createWatch(ownerUserId, workspaceId, runIds, condition, completionMode, parent, operationId);
  }

  /**
   * Watches a Run spawned with completionMode wake, so its Parent need not.
   * The Runs one Parent turn spawns share a Watch: they wake the Parent once,
   * when all of them have ended, even if one fails first.
   */
  watchSpawnedRun(run: AgentRunDtoV1): AgentRunWatchDtoV1 | null {
    if (run.completionMode !== AgentRunCompletionMode.Wake || isTerminalRunStatus(run.status)) return null;
    if (!run.parentRunId && !run.parentNodeId) return null;
    const key = parentTurnKey(run);
    const current = this.spawnWatches.get(key);
    if (current && this.repository.getWatch(run.ownerUserId, current)?.status === 'active') {
      this.repository.addWatchMembers(run.ownerUserId, current, [run.id]);
      return this.repository.getWatch(run.ownerUserId, current);
    }
    const watch = this.repository.createWatch(run.ownerUserId, run.workspaceId, [run.id], { version: 1, kind: 'all' }, 'wake',
      { parentRunId: run.parentRunId, parentNodeId: run.parentNodeId, parentTurnId: run.parentTurnId }, `${run.id}:wake`);
    this.spawnWatches.set(key, watch.id);
    return watch;
  }

  /** The active Watch watchSpawnedRun made that already holds every given Run and wakes the given Parent. */
  spawnWatchHolding(ownerUserId: string, runIds: readonly string[],
    parent: { parentRunId: string | null; parentNodeId: string | null }): AgentRunWatchDtoV1 | null {
    const first = this.repository.getRun(ownerUserId, runIds[0]);
    const watchId = first ? this.spawnWatches.get(parentTurnKey(first)) : undefined;
    const watch = watchId ? this.repository.getWatch(ownerUserId, watchId) : null;
    return watch?.status === 'active' && watch.parentRunId === parent.parentRunId && watch.parentNodeId === parent.parentNodeId
      && runIds.every((runId) => watch.runIds.includes(runId)) ? watch : null;
  }

  addRuns(ownerUserId: string, watchId: string, runIds: readonly string[]): number {
    return this.repository.addWatchMembers(ownerUserId, watchId, runIds);
  }

  evaluate(ownerUserId: string, watchId: string, manual = false): Promise<boolean> {
    // A Parent Run's delivery can wait on the Parent while it calls wait_agent on the fired Watch.
    if (this.delivering.has(watchId)) return Promise.resolve(false);
    const key = JSON.stringify([ownerUserId, watchId]);
    const previous = this.evaluations.get(key);
    if (previous && !previous.started) {
      previous.manual ||= manual;
      return previous.promise;
    }

    // Events for different members can reach the same Watch. Share a queued
    // evaluation, or schedule one fresh read after the running evaluation settles.
    const run = async () => {
      evaluation.started = true;
      try {
        return await this.evaluateOnce(ownerUserId, watchId, evaluation.manual);
      } finally {
        if (this.evaluations.get(key) === evaluation) this.evaluations.delete(key);
      }
    };
    const evaluation: WatchEvaluation = {
      started: false, manual, promise: (previous?.promise ?? Promise.resolve()).then(run, run),
    };
    this.evaluations.set(key, evaluation);
    return evaluation.promise;
  }

  private async evaluateOnce(ownerUserId: string, watchId: string, manual: boolean): Promise<boolean> {
    const claimed = this.claim(ownerUserId, watchId, manual);
    return claimed ? this.deliver(claimed.watch, claimed.runs, claimed.wakeId) : false;
  }

  /** Fires the Watch when its condition holds: the atomic active -> fired claim, without its delivery. */
  private claim(ownerUserId: string, watchId: string, manual: boolean): ClaimedWatch | null {
    const watch = this.repository.getWatch(ownerUserId, watchId);
    if (!watch || watch.status !== 'active') return null;
    // Watch membership can become empty after historical Run deletion. Such a
    // record remains queryable but can never fire, including for deadline or
    // manual conditions.
    if (watch.runIds.length === 0) {
      this.forgetSpawnWatch(watch);
      return null;
    }
    const runs = watch.runIds.map((runId) => this.repository.getRun(ownerUserId, runId))
      .filter((run): run is AgentRunDtoV1 => !!run);
    const failedMember = runs.some((run) => run.status === 'failed' || run.status === 'cancelled');
    // A spawn Watch waits for every Run, so its one wake carries all their results.
    const failureShortCircuits = !isSpawnWatch(watch, runs)
      && (watch.condition.kind === 'all' || watch.condition.kind === 'quorum') && failedMember;
    if (runs.length !== watch.runIds.length
      || (!failureShortCircuits && !watchConditionSatisfied(watch.condition, runs, this.clock.now(), manual))) {
      return null;
    }
    // Atomic active -> fired is the exactly-once claim. It owes a Parent
    // chat's wake in the same transaction; delivery sinks must additionally
    // dedupe by deliveryId for crash-after-delivery recovery.
    const fired = this.repository.fireWatch(ownerUserId, watchId);
    if (!fired.fired) return null;
    this.forgetSpawnWatch(watch);
    return { watch, runs, wakeId: fired.wakeId };
  }

  private forgetSpawnWatch(watch: AgentRunWatchDtoV1): void {
    const key = parentTurnKey(watch);
    if (this.spawnWatches.get(key) === watch.id) this.spawnWatches.delete(key);
  }

  /**
   * A Parent chat's wake is the wake dispatcher's (wakeId, owed by
   * fireWatch): this schedules it and returns at once, without waiting for
   * the chat. Notify Watches and wakes of a Parent Run deliver here.
   */
  private async deliver(watch: AgentRunWatchDtoV1, runs: readonly AgentRunDtoV1[], wakeId: string | null = null): Promise<boolean> {
    if (watch.completionMode === 'wake' && watch.parentNodeId) {
      if (wakeId) this.wakes?.schedule(wakeId);
      return true;
    }
    if (this.delivering.has(watch.id)) return false;
    this.delivering.add(watch.id);
    try {
      if (watch.completionMode === 'notify') {
        await Promise.all(runs.map((run) => this.notifier.notify(watch.ownerUserId, run)));
        this.repository.markWatchDelivery(watch.ownerUserId, watch.id, 'delivered');
        return true;
      }
      const result = await this.parentSink.deliver({
        deliveryId: watch.deliveryId, requestedTurnId: watch.requestedTurnId,
        ownerUserId: watch.ownerUserId, workspaceId: watch.workspaceId, parentRunId: watch.parentRunId,
        parentNodeId: watch.parentNodeId, parentTurnId: watch.parentTurnId, runIds: [...watch.runIds],
        handoff: await watchHandoff(watch, runs, this.repository, this.gitHandoff),
      });
      this.repository.markWatchDelivery(watch.ownerUserId, watch.id, result);
      return true;
    } finally {
      this.delivering.delete(watch.id);
    }
  }

  /**
   * Startup and maintenance share a sweep while one is reading. The sweep
   * fires Watches and starts their deliveries without waiting for them: a
   * delivery to a Parent Run can wait on it, and one busy Parent must not
   * hold the others, the next sweep or boot. A Parent chat's wakes are
   * scheduled with the wake dispatcher, which waits for the chat.
   */
  recoverStartupWatches(pageSize = 100): Promise<WatchRecovery> {
    return this.recovery ??= this.recoverWatches(pageSize).finally(() => { this.recovery = null; });
  }

  private async recoverWatches(pageSize: number): Promise<WatchRecovery> {
    const size = Math.max(1, Math.min(pageSize, 100));
    let activeEvaluated = 0;
    let deliveriesRetried = 0;
    const failures: WatchFailure[] = [];
    const started: Array<Promise<WatchFailure | null>> = [];
    const failure = (watchId: string, error: unknown): WatchFailure => ({ watchId, message: error instanceof Error ? error.message : String(error) });
    const start = (watch: AgentRunWatchDtoV1, runs: readonly AgentRunDtoV1[], wakeId: string | null = null) => {
      started.push(this.deliver(watch, runs, wakeId).then(() => null, (error) => failure(watch.id, error)));
    };
    let afterId: string | null = null;
    while (true) {
      const page = this.repository.listActiveWatchesForRecovery(afterId, size);
      if (!page.length) break;
      for (const watch of page) {
        try {
          const claimed = this.claim(watch.ownerUserId, watch.id, false);
          if (!claimed) continue;
          activeEvaluated += 1;
          start(claimed.watch, claimed.runs, claimed.wakeId);
        } catch (error) {
          failures.push(failure(watch.id, error));
        }
      }
      afterId = page.at(-1)!.id;
      if (page.length < size) break;
    }

    afterId = null;
    while (true) {
      const page = this.repository.listFiredWatchesPendingDelivery(afterId, size);
      if (!page.length) break;
      // Fired Watches whose delivery was never recorded (a failed start, or a
      // crash): the sink's durable deliveryId keeps the retry idempotent. Skip
      // the ones this sweep or a member event is delivering already.
      for (const watch of page.filter((row) => !this.delivering.has(row.id))) {
        try {
          const runs = watch.runIds.map((id) => this.repository.getRun(watch.ownerUserId, id)).filter((run): run is AgentRunDtoV1 => !!run);
          deliveriesRetried += 1;
          start(watch, runs);
        } catch (error) {
          failures.push(failure(watch.id, error));
        }
      }
      afterId = page.at(-1)!.id;
      if (page.length < size) break;
    }
    return {
      activeEvaluated, deliveriesRetried, failures,
      ...(started.length ? { deliveries: Promise.all(started).then((settled) => settled.filter((item): item is WatchFailure => !!item)) } : {}),
    };
  }
}
