import { AgentRunCompletionMode, type AgentRunDtoV1, type AgentRunWatchDtoV1, type WatchConditionV1 } from 'michi-shared';
import { isTerminalRunStatus } from './agentRunStateMachine';
import { compactResultHandoff } from './resultBundle';
import type {
  AgentRunClock,
  AgentRunNotifier,
  AgentRunRepositoryPort,
  ParentContinuationSink,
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

export class AgentRunWatchCoordinator {
  private readonly clock: AgentRunClock;
  /** The active Watch each Parent turn's Runs spawned with wake join; a hint that does not survive a restart. */
  private readonly spawnWatches = new Map<string, string>();

  constructor(
    private readonly repository: AgentRunRepositoryPort,
    private readonly notifier: AgentRunNotifier,
    private readonly parentSink: ParentContinuationSink,
    clock: AgentRunClock = systemAgentRunClock,
  ) { this.clock = clock; }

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

  async evaluate(ownerUserId: string, watchId: string, manual = false): Promise<boolean> {
    const watch = this.repository.getWatch(ownerUserId, watchId);
    if (!watch || watch.status !== 'active') return false;
    // Watch membership can become empty after historical Run deletion. Such a
    // record remains queryable but can never fire, including for deadline or
    // manual conditions.
    if (watch.runIds.length === 0) {
      this.forgetSpawnWatch(watch);
      return false;
    }
    const runs = watch.runIds.map((runId) => this.repository.getRun(ownerUserId, runId))
      .filter((run): run is AgentRunDtoV1 => !!run);
    const failedMember = runs.some((run) => run.status === 'failed' || run.status === 'cancelled');
    // A spawn Watch waits for every Run, so its one wake carries all their results.
    const failureShortCircuits = !isSpawnWatch(watch, runs)
      && (watch.condition.kind === 'all' || watch.condition.kind === 'quorum') && failedMember;
    if (runs.length !== watch.runIds.length
      || (!failureShortCircuits && !watchConditionSatisfied(watch.condition, runs, this.clock.now(), manual))) {
      return false;
    }
    // Atomic active -> fired is the exactly-once claim. Delivery sinks must
    // additionally dedupe by deliveryId for crash-after-delivery recovery.
    if (!this.repository.fireWatch(ownerUserId, watchId)) return false;
    this.forgetSpawnWatch(watch);
    if (watch.completionMode === 'notify') {
      await Promise.all(runs.map((run) => this.notifier.notify(ownerUserId, run)));
      this.repository.markWatchDelivery(ownerUserId, watchId, 'delivered');
      return true;
    }
    const handoff = runs.map((run) => run.resultBundle ? compactResultHandoff(run.resultBundle) : `${run.id}: ${run.status}`)
      .join('\n\n');
    const result = await this.parentSink.deliver({
      deliveryId: watch.deliveryId,
      requestedTurnId: watch.requestedTurnId,
      ownerUserId,
      workspaceId: watch.workspaceId,
      parentRunId: watch.parentRunId,
      parentNodeId: watch.parentNodeId,
      parentTurnId: watch.parentTurnId,
      runIds: [...watch.runIds],
      handoff,
    });
    this.repository.markWatchDelivery(ownerUserId, watchId, result);
    return true;
  }

  private forgetSpawnWatch(watch: AgentRunWatchDtoV1): void {
    const key = parentTurnKey(watch);
    if (this.spawnWatches.get(key) === watch.id) this.spawnWatches.delete(key);
  }

  /** Retry a fired delivery after restart. The sink's durable deliveryId makes
   * this idempotent even if the prior process crashed after delivering. */
  async redeliverFired(ownerUserId: string, watchId: string): Promise<boolean> {
    const watch = this.repository.getWatch(ownerUserId, watchId);
    if (!watch || watch.status !== 'fired') return false;
    const runs = watch.runIds.map((id) => this.repository.getRun(ownerUserId, id)).filter((run): run is AgentRunDtoV1 => !!run);
    if (watch.completionMode === 'notify') {
      await Promise.all(runs.map((run) => this.notifier.notify(ownerUserId, run)));
      this.repository.markWatchDelivery(ownerUserId, watchId, 'delivered');
      return true;
    }
    const result = await this.parentSink.deliver({
      deliveryId: watch.deliveryId, requestedTurnId: watch.requestedTurnId,
      ownerUserId, workspaceId: watch.workspaceId, parentRunId: watch.parentRunId,
      parentNodeId: watch.parentNodeId, parentTurnId: watch.parentTurnId,
      runIds: [...watch.runIds], handoff: runs.map((run) => run.resultBundle ? compactResultHandoff(run.resultBundle) : `${run.id}: ${run.status}`).join('\n\n'),
    });
    this.repository.markWatchDelivery(ownerUserId, watchId, result);
    return true;
  }

  /** Bounded startup audit for Watches whose live event subscription was lost
   * across a process restart. One broken delivery is recorded and does not
   * prevent unrelated owners/Watches from recovering. */
  async recoverStartupWatches(pageSize = 100): Promise<{
    activeEvaluated: number;
    deliveriesRetried: number;
    failures: Array<{ watchId: string; message: string }>;
  }> {
    const size = Math.max(1, Math.min(pageSize, 100));
    let activeEvaluated = 0;
    let deliveriesRetried = 0;
    const failures: Array<{ watchId: string; message: string }> = [];
    let afterId: string | null = null;
    while (true) {
      const page = this.repository.listActiveWatchesForRecovery(afterId, size);
      if (!page.length) break;
      for (const watch of page) {
        try {
          if (await this.evaluate(watch.ownerUserId, watch.id)) activeEvaluated += 1;
        } catch (error) {
          failures.push({ watchId: watch.id, message: error instanceof Error ? error.message : String(error) });
        }
      }
      afterId = page.at(-1)!.id;
      if (page.length < size) break;
    }

    afterId = null;
    while (true) {
      const page = this.repository.listFiredWatchesPendingDelivery(afterId, size);
      if (!page.length) break;
      for (const watch of page) {
        try {
          if (await this.redeliverFired(watch.ownerUserId, watch.id)) deliveriesRetried += 1;
        } catch (error) {
          failures.push({ watchId: watch.id, message: error instanceof Error ? error.message : String(error) });
        }
      }
      afterId = page.at(-1)!.id;
      if (page.length < size) break;
    }
    return { activeEvaluated, deliveriesRetried, failures };
  }
}
