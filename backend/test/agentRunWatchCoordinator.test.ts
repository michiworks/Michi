import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentRunCompletionMode, AgentRunStatus, type AgentRunDtoV1, type AgentRunWatchDtoV1, type WatchConditionV1 } from 'michi-shared';
import { AgentRunWatchCoordinator, watchConditionSatisfied } from '../src/agents/runs/agentRunWatchCoordinator';

function run(id: string, status: AgentRunStatus): AgentRunDtoV1 {
  return { id, status, resultBundle: null } as AgentRunDtoV1;
}

class WatchRepo {
  runs = new Map<string, AgentRunDtoV1>();
  watches = new Map<string, AgentRunWatchDtoV1>();
  delivered = new Map<string, string>();
  next = 1;
  getRun(_owner: string, id: string) { return this.runs.get(id) ?? null; }
  createWatch(ownerUserId: string, workspaceId: string, runIds: readonly string[], condition: WatchConditionV1,
    completionMode: 'notify' | 'wake', parent: any) {
    const id = `watch-${this.next++}`;
    const watch = { version: 1 as const, id, ownerUserId, workspaceId, runIds: [...runIds], condition,
      completionMode, status: 'active' as const, deliveryId: `delivery-${id}`, requestedTurnId: `turn-${id}`,
      ...parent, createdAt: 1, firedAt: null };
    this.watches.set(id, watch); return watch;
  }
  getWatch(_owner: string, id: string) { return this.watches.get(id) ?? null; }
  listActiveWatchesForRecovery(afterId: string | null = null, limit = 100) {
    return [...this.watches.values()].filter((watch) => watch.status === 'active' && (!afterId || watch.id > afterId))
      .sort((a, b) => a.id.localeCompare(b.id)).slice(0, limit);
  }
  /** As the repository's: a Parent chat's wake Watch, and one with no Parent, are not the coordinator's to deliver. */
  listFiredWatchesPendingDelivery(afterId: string | null = null, limit = 100) {
    return [...this.watches.values()].filter((watch) => watch.status === 'fired'
      && this.delivered.get(watch.id) !== 'delivered' && this.delivered.get(watch.id) !== 'undeliverable'
      && (watch.completionMode !== 'wake' || (!watch.parentNodeId && !!watch.parentRunId))
      && (!afterId || watch.id > afterId))
      .sort((a, b) => a.id.localeCompare(b.id)).slice(0, limit);
  }
  addWatchMembers(_owner: string, id: string, runIds: readonly string[]) {
    const watch = this.watches.get(id)!; let added = 0;
    for (const runId of runIds) if (!watch.runIds.includes(runId)) { watch.runIds.push(runId); added += 1; }
    return added;
  }
  /** Owes a Parent chat's wake (its requested turn id) with the claim, as the repository does. */
  owed: string[] = [];
  fireWatch(_owner: string, id: string) {
    const watch = this.watches.get(id); if (!watch || watch.status !== 'active') return { fired: false, wakeId: null };
    this.watches.set(id, { ...watch, status: 'fired', firedAt: 10 });
    const wakeId = watch.completionMode === 'wake' && watch.parentNodeId ? watch.requestedTurnId : null;
    if (wakeId) this.owed.push(wakeId);
    return { fired: true, wakeId };
  }
  markWatchDelivery(_owner: string, id: string, status: string) { this.delivered.set(id, status); return true; }
}

describe('AgentRunWatchCoordinator', () => {
  test('evaluates all, any, quorum, deadline, and manual conditions', () => {
    const runs = [run('a', AgentRunStatus.Completed), run('b', AgentRunStatus.Running)];
    assert.equal(watchConditionSatisfied({ version: 1, kind: 'all' }, runs, 10), false);
    assert.equal(watchConditionSatisfied({ version: 1, kind: 'any' }, runs, 10), true);
    assert.equal(watchConditionSatisfied({ version: 1, kind: 'quorum', count: 1 }, runs, 10), true);
    assert.equal(watchConditionSatisfied({ version: 1, kind: 'deadline', at: 10 }, runs, 10), true);
    assert.equal(watchConditionSatisfied({ version: 1, kind: 'manual' }, runs, 10, true), true);
  });

  test('failure does not override any, manual, or deadline semantics and empty historical Watches stay inert', async () => {
    const repo = new WatchRepo();
    repo.runs.set('failed', run('failed', AgentRunStatus.Failed));
    repo.runs.set('sibling', run('sibling', AgentRunStatus.Running));
    const coordinator = new AgentRunWatchCoordinator(repo as any, { notify: async () => {} }, { deliver: async () => 'delivered' },
      { now: () => 5, setTimeout: () => 0, clearTimeout: () => {} });
    const any = coordinator.create('owner', 'ws', ['failed', 'sibling'], { version: 1, kind: 'any' }, 'notify',
      { parentRunId: null, parentNodeId: null, parentTurnId: null }, 'any-op');
    const manual = coordinator.create('owner', 'ws', ['failed', 'sibling'], { version: 1, kind: 'manual' }, 'notify',
      { parentRunId: null, parentNodeId: null, parentTurnId: null }, 'manual-op');
    const deadline = coordinator.create('owner', 'ws', ['failed', 'sibling'], { version: 1, kind: 'deadline', at: 10 }, 'notify',
      { parentRunId: null, parentNodeId: null, parentTurnId: null }, 'deadline-op');
    const empty = coordinator.create('owner', 'ws', ['failed'], { version: 1, kind: 'deadline', at: 1 }, 'notify',
      { parentRunId: null, parentNodeId: null, parentTurnId: null }, 'empty-op');
    repo.watches.set(empty.id, { ...empty, runIds: [] });
    assert.equal(await coordinator.evaluate('owner', any.id), true);
    assert.equal(await coordinator.evaluate('owner', manual.id), false);
    assert.equal(await coordinator.evaluate('owner', deadline.id), false);
    assert.equal(await coordinator.evaluate('owner', empty.id, true), false);
  });

  test('Runs spawned with wake share one Watch per Parent turn, which waits for all of them', async () => {
    const repo = new WatchRepo();
    const spawned = (id: string, parentTurnId: string, completionMode = AgentRunCompletionMode.Wake) => {
      const value = { ...run(id, AgentRunStatus.Queued), ownerUserId: 'owner', workspaceId: 'ws', completionMode,
        parentRunId: null, parentAttemptId: null, parentNodeId: 'node', parentTurnId } as AgentRunDtoV1;
      repo.runs.set(id, value);
      return value;
    };
    const scheduled: string[] = [];
    const wakes = { schedule: (id: string) => { scheduled.push(id); }, oweQuestion: () => false, withdraw: () => false };
    const sink = { deliver: async () => assert.fail('a Parent chat is woken through its wake, not the sink') };
    const coordinator = new AgentRunWatchCoordinator(repo as any, { notify: async () => {} }, sink,
      { now: () => 5, setTimeout: () => 0, clearTimeout: () => {} }, undefined, wakes);
    const first = coordinator.watchSpawnedRun(spawned('a', 'turn-1'))!;
    assert.equal(coordinator.watchSpawnedRun(spawned('b', 'turn-1'))?.id, first.id);
    assert.notEqual(coordinator.watchSpawnedRun(spawned('c', 'turn-2'))?.id, first.id);
    assert.equal(coordinator.watchSpawnedRun(spawned('d', 'turn-1', AgentRunCompletionMode.Detach)), null);
    assert.deepEqual(repo.watches.get(first.id)?.runIds, ['a', 'b']);

    repo.runs.set('a', { ...repo.runs.get('a')!, status: AgentRunStatus.Failed });
    assert.equal(await coordinator.evaluate('owner', first.id), false, 'a failed sibling does not wake the Parent early');
    const restarted = new AgentRunWatchCoordinator(repo as any, { notify: async () => {} }, sink, undefined, undefined, wakes);
    assert.equal(await restarted.evaluate('owner', first.id), false, 'nor after a restart');
    repo.runs.set('b', { ...repo.runs.get('b')!, status: AgentRunStatus.Completed });
    // The claim owes the wake and evaluate resolves at once: it never waits for the Parent chat.
    assert.equal(await coordinator.evaluate('owner', first.id), true);
    assert.deepEqual(repo.owed, [first.requestedTurnId]);
    assert.deepEqual(scheduled, [first.requestedTurnId]);
    assert.equal(await coordinator.evaluate('owner', first.id), false, 'the Parent can check its fired Watch');
    assert.equal((await coordinator.recoverStartupWatches()).deliveriesRetried, 0, 'a sweep leaves a Parent chat\'s wake to the dispatcher');
    assert.deepEqual(scheduled, [first.requestedTurnId]);
    assert.notEqual(coordinator.watchSpawnedRun(spawned('e', 'turn-1'))?.id, first.id, 'a later spawn gets a new Watch');
  });

  test('a waiting Run owes its wake Watch\'s Parent chat one question wake; an answer or wait_agent withdraws', async () => {
    const repo = new WatchRepo() as WatchRepo & { listInteractions?: unknown; listActiveWatchesForRun?: unknown };
    const waiting = { ...run('a', AgentRunStatus.Waiting), ownerUserId: 'owner', workspaceId: 'ws' } as AgentRunDtoV1;
    repo.runs.set('a', waiting);
    const interactions = [{ id: 'question-1', kind: 'user_input', status: 'pending', request: { question: 'Which?' } }];
    repo.listInteractions = () => interactions;
    const owed = new Set<string>();
    const calls: string[] = [];
    const wakes = {
      schedule: (id: string) => { calls.push(`schedule ${id}`); },
      oweQuestion: (input: { id: string; sourceRef: string; targetNodeId: string; callerTurnId: string | null }) => {
        calls.push(`owe ${input.id} ${input.sourceRef} ${input.targetNodeId} ${input.callerTurnId}`);
        if (owed.has(input.id)) return false;
        owed.add(input.id); return true;
      },
      withdraw: (id: string, detail: string) => { calls.push(`withdraw ${id} ${detail}`); return true; },
    };
    const coordinator = new AgentRunWatchCoordinator(repo as any, { notify: async () => {} },
      { deliver: async () => 'delivered' }, undefined, undefined, wakes);
    const watch = coordinator.create('owner', 'ws', ['a'], { version: 1, kind: 'all' }, 'wake',
      { parentRunId: null, parentNodeId: 'node', parentTurnId: 'turn-1' }, 'op');
    repo.listActiveWatchesForRun = () => [{ id: watch.id, ownerUserId: 'owner' }];

    assert.equal(await coordinator.attendWaiting('a'), true);
    assert.equal(await coordinator.attendWaiting('a'), false, 'asking again owes nothing new');
    assert.deepEqual(calls.splice(0), [
      'owe agent-attention-question-1 a:question-1 node turn-1',
      'schedule agent-attention-question-1',
      'owe agent-attention-question-1 a:question-1 node turn-1',
    ]);
    interactions[0] = { ...interactions[0], kind: 'permission' };
    assert.equal(await coordinator.attendWaiting('a'), false, 'a permission is never put to the Parent');

    coordinator.questionAnswered('question-1');
    assert.deepEqual(calls.splice(0), ['withdraw agent-attention-question-1 answered']);
    repo.runs.set('a', { ...waiting, status: AgentRunStatus.Completed });
    assert.equal(await coordinator.evaluate('owner', watch.id), true);
    await coordinator.resultsRead({ ownerUserId: 'owner', nodeId: 'node', turnId: 'turn-1' }, watch.id, ['a']);
    assert.deepEqual(calls.splice(0), [`schedule ${watch.requestedTurnId}`, `withdraw ${watch.requestedTurnId} consumed_by_wait`]);
  });

  test('a wake is withdrawn once its chat has read every result: at once in the turn it wakes, else when the reading turn completes', async () => {
    const watched = async (runIds: string[] = ['a', 'b']) => {
      const repo = new WatchRepo();
      for (const id of runIds) repo.runs.set(id, run(id, AgentRunStatus.Completed));
      const withdrawn: string[] = [];
      const wakes = { schedule: () => {}, oweQuestion: () => false, withdraw: (id: string) => { withdrawn.push(id); return true; } };
      const coordinator = new AgentRunWatchCoordinator(repo as any, { notify: async () => {} },
        { deliver: async () => 'delivered' }, undefined, undefined, wakes);
      const watch = coordinator.create('owner', 'ws', runIds, { version: 1, kind: 'all' }, 'wake',
        { parentRunId: null, parentNodeId: 'node', parentTurnId: 'turn-1' }, 'op');
      const read = (turnId: string, ids: string[], nodeId = 'node') => coordinator.resultsRead({ ownerUserId: 'owner', nodeId, turnId }, watch.id, ids);
      const end = (turnId: string, completed = true) => coordinator.turnFinalized({ turnId, completed });
      return { withdrawn, wake: watch.requestedTurnId, read, end };
    };

    const same = await watched();
    await same.read('turn-1', ['a']);
    assert.deepEqual(same.withdrawn, [], 'one of two');
    await same.read('turn-1', ['b']);
    assert.deepEqual(same.withdrawn, [same.wake], 'the turn it wakes has both');

    const later = await watched();
    await later.read('turn-2', ['a', 'b']);
    assert.deepEqual(later.withdrawn, [], 'the later turn may still be stopped');
    later.end('turn-2');
    assert.deepEqual(later.withdrawn, [later.wake]);

    const across = await watched();
    await across.read('turn-1', ['a']);
    across.end('turn-1');
    await across.read('turn-2', ['b']);
    across.end('turn-2');
    assert.deepEqual(across.withdrawn, [across.wake], 'read across turns');

    const stopped = await watched();
    await stopped.read('turn-2', ['a']);
    stopped.end('turn-2', false);
    await stopped.read('turn-3', ['b']);
    stopped.end('turn-3');
    assert.deepEqual(stopped.withdrawn, [], 'what a stopped turn read does not count');

    const elsewhere = await watched();
    await elsewhere.read('turn-9', ['a', 'b'], 'other-node');
    elsewhere.end('turn-9');
    assert.deepEqual(elsewhere.withdrawn, [], 'another chat reading them leaves this one its wake');
  });

  test('events arriving during a Watch evaluation share one fresh membership read', async (t) => {
    const repo = new WatchRepo();
    repo.runs.set('a', run('a', AgentRunStatus.Completed));
    repo.runs.set('b', run('b', AgentRunStatus.Running));
    const deliveries: string[][] = [];
    const coordinator = new AgentRunWatchCoordinator(repo as any, { notify: async () => {} },
      { deliver: async ({ runIds }) => { deliveries.push(runIds); return 'delivered'; } });
    const watch = coordinator.create('owner', 'ws', ['a', 'b'], { version: 1, kind: 'all' }, 'wake',
      { parentRunId: 'parent', parentNodeId: null, parentTurnId: null }, 'watch');
    const reads = t.mock.method(repo, 'getWatch');
    const followups: Array<Promise<boolean>> = [];
    t.mock.method(repo, 'getRun', (_owner: string, id: string) => {
      const snapshot = repo.runs.get(id)!;
      if (id === 'b' && snapshot.status === AgentRunStatus.Running) {
        repo.runs.set('b', run('b', AgentRunStatus.Completed));
        followups.push(coordinator.evaluate('owner', watch.id), coordinator.evaluate('owner', watch.id));
        assert.equal(reads.mock.callCount(), 1, 'the first evaluation is still reading its members');
      }
      return snapshot;
    });

    assert.equal(await coordinator.evaluate('owner', watch.id), false);
    await Promise.all(followups);
    assert.equal(reads.mock.callCount(), 2);
    assert.deepEqual(deliveries, [['a', 'b']]);
  });

  test('fire is claimed once and crash-after-delivery retry is idempotent by deliveryId', async () => {
    const repo = new WatchRepo();
    repo.runs.set('a', run('a', AgentRunStatus.Completed));
    const delivered = new Set<string>(); let calls = 0;
    const sink = { deliver: async ({ deliveryId }: { deliveryId: string }) => { calls += 1; delivered.add(deliveryId); return 'delivered' as const; } };
    const coordinator = new AgentRunWatchCoordinator(repo as any, { notify: async () => {} }, sink,
      { now: () => 5, setTimeout: () => 0, clearTimeout: () => {} });
    const watch = coordinator.create('owner', 'ws', ['a'], { version: 1, kind: 'all' }, 'wake',
      { parentRunId: 'parent', parentNodeId: null, parentTurnId: null }, 'op');
    assert.equal(await coordinator.evaluate('owner', watch.id), true);
    assert.equal(await coordinator.evaluate('owner', watch.id), false);
    // A crash after the Parent effect, before the delivery was recorded: the next sweep retries it.
    repo.delivered.delete(watch.id);
    await (await coordinator.recoverStartupWatches()).deliveries;
    assert.equal(calls, 2, 'transport may retry after a crash');
    assert.equal(delivered.size, 1, 'deliveryId keeps the Parent effect exactly once');
  });

  test('startup recovery pages active and fired-pending Watches, continues after one delivery failure', async () => {
    const repo = new WatchRepo();
    repo.runs.set('complete', run('complete', AgentRunStatus.Completed));
    repo.runs.set('wake-a', run('wake-a', AgentRunStatus.Completed));
    repo.runs.set('wake-b', run('wake-b', AgentRunStatus.Completed));
    let notifications = 0;
    const bootstrap = new AgentRunWatchCoordinator(repo as any, { notify: async () => { notifications += 1; } }, { deliver: async () => 'delivered' },
      { now: () => 5, setTimeout: () => 0, clearTimeout: () => {} });
    bootstrap.create('owner-a', 'ws', ['complete'], { version: 1, kind: 'all' }, 'notify',
      { parentRunId: null, parentNodeId: null, parentTurnId: null }, 'active-op');
    const failedDelivery = bootstrap.create('owner-a', 'ws', ['wake-a'], { version: 1, kind: 'all' }, 'wake',
      { parentRunId: 'parent', parentNodeId: null, parentTurnId: null }, 'wake-a-op');
    const successfulDelivery = bootstrap.create('owner-b', 'ws', ['wake-b'], { version: 1, kind: 'all' }, 'wake',
      { parentRunId: 'parent', parentNodeId: null, parentTurnId: null }, 'wake-b-op');
    repo.fireWatch('owner-a', failedDelivery.id);
    repo.fireWatch('owner-b', successfulDelivery.id);

    const delivered: string[] = [];
    const restarted = new AgentRunWatchCoordinator(repo as any, { notify: async () => { notifications += 1; } }, {
      deliver: async ({ deliveryId }: { deliveryId: string }) => {
        if (deliveryId === failedDelivery.deliveryId) throw new Error('Parent unavailable');
        delivered.push(deliveryId);
        return 'delivered';
      },
    }, { now: () => 6, setTimeout: () => 0, clearTimeout: () => {} });
    const result = await restarted.recoverStartupWatches(1);
    assert.equal(result.activeEvaluated, 1);
    assert.equal(result.deliveriesRetried, 2);
    assert.deepEqual(result.failures, []);
    assert.deepEqual(await result.deliveries, [{ watchId: failedDelivery.id, message: 'Parent unavailable' }]);
    assert.equal(notifications, 1);
    assert.deepEqual(delivered, [successfulDelivery.deliveryId]);
  });

  test('a sweep starts deliveries without waiting for them, and the next sweep skips one still in flight', async () => {
    const repo = new WatchRepo();
    repo.runs.set('busy', run('busy', AgentRunStatus.Completed));
    repo.runs.set('idle', run('idle', AgentRunStatus.Completed));
    let release!: () => void;
    const parentBusy = new Promise<void>((resolve) => { release = resolve; });
    const delivered: string[] = [];
    const coordinator = new AgentRunWatchCoordinator(repo as any, { notify: async () => {} }, {
      deliver: async ({ runIds }: { runIds: string[] }) => {
        // The busy Parent's chat takes the turn only once its own turn ends.
        if (runIds[0] === 'busy') await parentBusy;
        delivered.push(runIds[0]);
        return 'delivered';
      },
    }, { now: () => 5, setTimeout: () => 0, clearTimeout: () => {} });
    const busy = coordinator.create('owner', 'ws', ['busy'], { version: 1, kind: 'all' }, 'wake',
      { parentRunId: 'parent-busy', parentNodeId: null, parentTurnId: null }, 'busy-op');
    coordinator.create('owner', 'ws', ['idle'], { version: 1, kind: 'all' }, 'wake',
      { parentRunId: 'parent-idle', parentNodeId: null, parentTurnId: null }, 'idle-op');

    const first = await coordinator.recoverStartupWatches();
    assert.equal(first.activeEvaluated, 2, 'the sweep returns while the busy Parent still holds its wake');
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(delivered, ['idle'], 'the other Parent is woken meanwhile');

    const second = await coordinator.recoverStartupWatches();
    assert.equal(second.deliveriesRetried, 0, 'the delivery in flight is not started twice');
    release();
    assert.deepEqual(await first.deliveries, []);
    assert.deepEqual(delivered, ['idle', 'busy']);
    assert.equal(repo.getWatch('owner', busy.id)?.status, 'fired');
  });
});
