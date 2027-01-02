import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentRunCompletionMode, AgentRunEventType, AgentRunInvocationMode, AgentRunStatus, type AgentRunDtoV1 } from 'michi-shared';
import { createAgentRunAssembly, type AgentRunRecoverySource } from '../src/agents/agentRunAssembly';
import { AgentRunEventBus } from '../src/agents/runs/agentRunEventBus';
import { closeDb, getDb, initDb } from '../src/services/db';
import { agentRunWakeHarness, recordingWakeHub } from './helpers/agentRunWakes';

class FakeClock {
  nowValue = 1_000;
  next = 0;
  timers = new Map<number, () => void>();
  now = () => this.nowValue;
  setTimeout = (callback: () => void) => { const id = ++this.next; this.timers.set(id, callback); return id; };
  clearTimeout = (handle: unknown) => { this.timers.delete(handle as number); };
}

const HASH = 'a'.repeat(64);
function run(id: string, status: AgentRunStatus): AgentRunDtoV1 {
  return {
    version: 1, id, ownerUserId: 'owner-1', workspaceId: 'workspace-1', definitionId: null, definitionRevision: null,
    effectiveDefinition: { version: 1, name: 'Worker', description: 'Works', instructions: 'Work',
      runtimeProfile: { version: 1, runtimeId: 'pi' }, fallbackChain: [], capabilitySnapshot: { version: 1, entries: [] },
      permissionPolicy: { version: 1, preset: 'research', categories: {}, maxDelegationDepth: 1, maxConcurrentRuns: 1, maxWallTimeMs: 60_000, maxAttempts: 1 },
      contextPolicy: { version: 1, includeWorkspaceInstructions: false, allowMessageContext: true, allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 1_000 } },
    invocationMode: 'manual' as any, completionMode: 'detach' as any,
    parentRunId: null, parentAttemptId: null, parentNodeId: null, parentTurnId: null, parentMessageId: null, parentToolCallId: null,
    task: 'Work', contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 }, expectedResult: null,
    executionEnvironment: { version: 1, kind: 'shared_workspace', cwd: '/tmp', sourceWorkspaceId: 'workspace-1', snapshotHash: HASH, createdAt: 1 },
    status, waitingReason: status === AgentRunStatus.Waiting ? 'user_input' as any : null, activeAttemptId: null,
    resultBundle: null, latestEventSeq: 0, createdAt: 1, startedAt: status === AgentRunStatus.Queued ? null : 1,
    completedAt: null, archivedAt: null, expiresAt: null,
  };
}

function fakeCoordinator(starts: string[] = [], completion: Promise<unknown> = Promise.resolve(null)) {
  return {
    events: new AgentRunEventBus(),
    recoverWaitingRun: async (run: AgentRunDtoV1) => run.id === 'orphaned' ? 'recovered' : 'skipped',
    start: async (_owner: string, runId: string) => { starts.push(runId); await completion; return null; },
    check: () => null, input: async () => false, cancel: async () => false,
    wait: async () => ({ run: null, resultBundle: null, stillRunning: false }),
    shutdown: async () => {},
  } as any;
}

const fakeWatches = (summary = { activeEvaluated: 0, deliveriesRetried: 0, failures: [] as Array<{ watchId: string; message: string }> }) => ({
  recoverStartupWatches: async () => summary,
  create: () => { throw new Error('unused'); }, addRuns: () => 0, evaluate: async () => false,
}) as any;

describe('AgentRunAssembly', () => {
  let tmpDir: string;
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-run-assembly-'));
    process.env.MICHI_DATA_DIR = tmpDir;
    closeDb(); initDb();
  });
  afterEach(() => { closeDb(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

  test('feature-off assembly is inert and exposes neither timers nor tool/spawn entry points', async () => {
    const clock = new FakeClock();
    const assembly = createAgentRunAssembly({ enabled: false, dataDir: tmpDir, clock,
      coordinator: fakeCoordinator(), watches: fakeWatches(),
      recoverySource: { list: () => { throw new Error('disabled recovery must not inspect Runs'); }, reclaimExpired: () => false },
      retention: { cleanupExpired: async () => { throw new Error('disabled maintenance must be inert'); } } as any });
    assert.equal(assembly.enabled, false);
    assert.deepEqual(await assembly.start(), { launched: 0, reclaimed: 0, waiting: 0, watchesEvaluated: 0, deliveriesRetried: 0, failures: [] });
    assert.equal(clock.timers.size, 0);
    const disabledInvoker = assembly.createToolInvoker({ kind: 'conversation', ownerUserId: 'owner-1', workspaceId: 'workspace-1', parentNodeId: 'node-1' });
    await assert.rejects(() => disabledInvoker.invoke('list_agents', {}), /Agent Runs are off\. Turn on Use agents in Settings › Agents\./);
    await assert.rejects(() => assembly.routeService.spawn('owner-1', {} as any, 'operation-1'), /Agent Runs are off/);
    await assembly.runMaintenance();
    assert.equal(clock.timers.size, 0);
  });

  test('dynamic feature gate can start lazily and immediately blocks new tool entry points when disabled', async () => {
    let enabled = false;
    const clock = new FakeClock();
    const assembly = createAgentRunAssembly({ isEnabled: () => enabled, dataDir: tmpDir, clock,
      coordinator: fakeCoordinator(), watches: fakeWatches(),
      recoverySource: { list: () => [], reclaimExpired: () => false },
      retention: { cleanupExpired: async () => [] } as any });

    assert.equal(assembly.enabled, false);
    await assembly.start();
    assert.equal(clock.timers.size, 0);

    enabled = true;
    await assembly.start();
    assert.equal(assembly.enabled, true);
    assert.equal(clock.timers.size, 2);
    await assert.rejects(() => assembly.routeService.spawn('owner-1', {} as any, 'before-enable-commit'), /unavailable/);
    assembly.completeFeatureEnable();
    const existingInvoker = assembly.createToolInvoker({ kind: 'conversation', ownerUserId: 'owner-1', workspaceId: 'workspace-1', parentNodeId: 'node-1' });

    enabled = false;
    assert.equal(assembly.enabled, false);
    const newlyDisabledInvoker = assembly.createToolInvoker({ kind: 'conversation', ownerUserId: 'owner-1', workspaceId: 'workspace-1', parentNodeId: 'node-1' });
    await assert.rejects(() => newlyDisabledInvoker.invoke('list_agents', {}), /Agent Runs are off/);
    await assert.rejects(() => existingInvoker.invoke('list_agents', {}), /Agent Runs are off/);
  });

  test('the Settings switch starts the service when turned on after boot and closes admission when turned off', async () => {
    let enabled = false;
    const clock = new FakeClock();
    const assembly = createAgentRunAssembly({ isEnabled: () => enabled, dataDir: tmpDir, clock,
      coordinator: fakeCoordinator(), watches: fakeWatches(),
      recoverySource: { list: () => [], reclaimExpired: () => false },
      retention: { cleanupExpired: async () => [] } as any });
    await assembly.start();
    assert.equal(clock.timers.size, 0, 'off at boot: nothing runs');

    enabled = true;
    await assembly.featureSwitched();
    assert.equal(clock.timers.size, 2, 'on: started as at boot');
    const invoker = assembly.createToolInvoker({ kind: 'conversation', ownerUserId: 'owner-1', workspaceId: 'workspace-1', parentNodeId: 'node-1' });

    enabled = false;
    await assembly.featureSwitched();
    assert.equal(clock.timers.size, 2, 'off: Runs already going keep their heartbeat');
    await assert.rejects(() => invoker.invoke('spawn_agent', {}), /Agent Runs are off/);
    await assert.rejects(() => assembly.routeService.spawn('owner-1', {} as any, 'after-off'), /Agent Runs are off/);

    enabled = true;
    await assembly.featureSwitched();
    assert.equal(clock.timers.size, 2, 'on again: not started twice');
    await assert.rejects(() => assembly.routeService.spawn('owner-1', {} as any, 'bad-request'), (error: Error) => !/Agent Runs are off|unavailable/.test(error.message),
      'admission is open again, so the request itself is what gets checked');
  });

  test('hands a runtime session no Agent Run tools at all while the feature is off', () => {
    const deps = { dataDir: tmpDir, clock: new FakeClock(),
      coordinator: fakeCoordinator(), watches: fakeWatches(),
      recoverySource: { list: () => [], reclaimExpired: () => false },
      retention: { cleanupExpired: async () => [] } as any };
    const caller = { kind: 'conversation' as const, ownerUserId: 'owner-1', workspaceId: 'workspace-1', parentNodeId: 'node-1' };

    // Off: null, so the runtime never lists spawn_agent & co. to the model.
    assert.equal(createAgentRunAssembly({ ...deps, isEnabled: () => false }).toolInvokerForSession(caller), null);
    assert.equal(createAgentRunAssembly({ ...deps, enabled: false }).toolInvokerForSession(caller), null);

    const invoker = createAgentRunAssembly({ ...deps, isEnabled: () => true }).toolInvokerForSession(caller);
    assert.equal(typeof invoker?.invoke, 'function');
  });

  test('failed startup rolls back and a later enable installs maintenance timers', async () => {
    let recoveryAttempts = 0;
    const clock = new FakeClock();
    const watches = fakeWatches();
    watches.recoverStartupWatches = async () => {
      recoveryAttempts += 1;
      if (recoveryAttempts === 1) throw new Error('transient recovery failure');
      return { activeEvaluated: 0, deliveriesRetried: 0, failures: [] };
    };
    const assembly = createAgentRunAssembly({ enabled: true, dataDir: tmpDir, clock,
      coordinator: fakeCoordinator(), watches,
      recoverySource: { list: () => [], reclaimExpired: () => false },
      retention: { cleanupExpired: async () => [] } as any });

    await assert.rejects(() => assembly.start(), /transient recovery failure/);
    assert.equal(clock.timers.size, 0);
    await assembly.start();
    assert.equal(clock.timers.size, 2);
  });

  test('concurrent start calls share one recovery pass', async () => {
    let recoveryCalls = 0;
    let releaseRecovery!: () => void;
    const blocked = new Promise<void>((resolve) => { releaseRecovery = resolve; });
    const watches = fakeWatches();
    watches.recoverStartupWatches = async () => {
      recoveryCalls += 1;
      await blocked;
      return { activeEvaluated: 0, deliveriesRetried: 0, failures: [] };
    };
    const assembly = createAgentRunAssembly({ enabled: true, dataDir: tmpDir, clock: new FakeClock(),
      coordinator: fakeCoordinator(), watches,
      recoverySource: { list: () => [], reclaimExpired: () => false },
      retention: { cleanupExpired: async () => [] } as any });

    const first = assembly.start();
    const second = assembly.start();
    releaseRecovery();
    await Promise.all([first, second]);

    assert.equal(recoveryCalls, 1);
  });

  test('member events evaluate only active Watches for that Run and maintenance retries pending deliveries', async (t) => {
    const notifications: string[] = [];
    const assembly = createAgentRunAssembly({ enabled: true, dataDir: tmpDir, clock: new FakeClock(),
      coordinator: fakeCoordinator(), recoverySource: { list: () => [], reclaimExpired: () => false },
      notifier: { notify: async (_owner, run) => { notifications.push(run.id); } } });
    await assembly.start();
    const repo = assembly.repository;
    getDb().prepare(`INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at)
      VALUES ('workspace-1', 'Workspace', 'owner-1', 1, 1)`).run();
    const createRun = (operationId: string) => repo.createRun({
      ...run(operationId, AgentRunStatus.Queued), operationId,
      initialEvent: { type: AgentRunEventType.RunStatusChanged, payload: { version: 1, from: null, to: AgentRunStatus.Queued } },
    });
    const member = createRun('member');
    const unrelated = createRun('unrelated');
    const deadline = (runId: string, operationId: string) => repo.createWatch('owner-1', 'workspace-1', [runId],
      { version: 1, kind: 'deadline', at: 999 }, 'notify', { parentRunId: null, parentNodeId: null, parentTurnId: null }, operationId);
    const active = deadline(member.id, 'active');
    deadline(unrelated.id, 'other');
    const pending = deadline(member.id, 'pending');
    repo.fireWatch('owner-1', pending.id);
    const reads = t.mock.method(repo, 'getWatch');

    const event = repo.appendEventAndProject('owner-1', member.id, 0, { type: AgentRunEventType.Assistant, payload: 'working' });
    assembly.coordinator.events.publishCommitted(event);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(reads.mock.calls.map((call) => call.arguments), [['owner-1', active.id]]);
    assert.deepEqual(notifications, [member.id]);

    await assembly.runMaintenance();
    assert.deepEqual(notifications, [member.id, unrelated.id, member.id]);
    assert.deepEqual(repo.listFiredWatchesPendingDelivery(), []);
    await assembly.shutdown();
  });

  test('a chat purged while its Run wake is pending: the sweep goes on and maintenance settles the orphaned Watch', async () => {
    let on = false;
    const assembly = createAgentRunAssembly({ isEnabled: () => on, dataDir: tmpDir, clock: new FakeClock(),
      coordinator: fakeCoordinator(), recoverySource: { list: () => [], reclaimExpired: () => false },
      heartbeatIntervalMs: 0, maintenanceIntervalMs: 0 });
    await assembly.start();
    const repo = assembly.repository;
    getDb().exec(`INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES ('workspace-1', 'Workspace', 'owner-1', 1, 1);
      INSERT INTO nodes (id, workspace_id, kind, status, created_at) VALUES ('parent-node', 'workspace-1', 'chat', 'idle', 1);
      INSERT INTO turns (turn_id, node_id, assistant_message_id, status, started_at, updated_at)
        VALUES ('parent-turn', 'parent-node', 'parent-answer', 'completed', 1, 1);`);
    const member = repo.createRun({
      ...run('member', AgentRunStatus.Queued), operationId: 'member',
      initialEvent: { type: AgentRunEventType.RunStatusChanged, payload: { version: 1, from: null, to: AgentRunStatus.Queued } },
    });
    const parent = { parentRunId: null, parentNodeId: 'parent-node', parentTurnId: 'parent-turn' };
    const fired = repo.createWatch('owner-1', 'workspace-1', [member.id], { version: 1, kind: 'manual' }, 'wake', parent, 'fired');
    const active = repo.createWatch('owner-1', 'workspace-1', [member.id], { version: 1, kind: 'manual' }, 'wake', parent, 'active');
    assert.deepEqual(repo.fireWatch('owner-1', fired.id), { fired: true, wakeId: fired.requestedTurnId });
    assert.equal(getDb().prepare('SELECT state FROM wakes WHERE id = ?').get(fired.requestedTurnId)?.state, 'pending');

    // The hard delete of a purged chat cascades its wake and leaves both Watches without a Parent.
    getDb().prepare("DELETE FROM nodes WHERE id = 'parent-node'").run();
    assert.equal(getDb().prepare('SELECT 1 FROM wakes WHERE id = ?').get(fired.requestedTurnId), undefined);
    assert.throws(() => repo.getWatch('owner-1', active.id), 'a wake Watch without a Parent no longer parses');

    on = true;
    await assembly.featureSwitched();
    assert.deepEqual(repo.listActiveWatchesForRecovery(), [], 'the unreadable active Watch is skipped, not fatal');
    assert.deepEqual(repo.listFiredWatchesPendingDelivery(), []);
    await assembly.runMaintenance();
    const status = (id: string) => (getDb().prepare('SELECT delivery_status FROM agent_run_watches WHERE id = ?').get(id) as { delivery_status: string }).delivery_status;
    assert.equal(status(fired.id), 'undeliverable');
    assert.equal(status(active.id), 'pending', 'an active Watch has nothing to deliver yet');
    await assembly.shutdown();
  });

  test('startup audits queued, expired-running, waiting, and fired-pending state without awaiting long Run completion', async () => {
    const starts: string[] = [];
    const never = new Promise<unknown>(() => {});
    const coordinator = fakeCoordinator(starts, never);
    let page = 0;
    const records = [
      { run: run('queued', AgentRunStatus.Queued), leaseExpiresAt: null },
      { run: run('expired-running', AgentRunStatus.Running), leaseExpiresAt: 999 },
      { run: run('waiting', AgentRunStatus.Waiting), leaseExpiresAt: 2_000 },
      { run: run('orphaned', AgentRunStatus.Waiting), leaseExpiresAt: 999 },
    ];
    const recoverySource: AgentRunRecoverySource = {
      list: () => page++ === 0 ? records : [],
      reclaimExpired: (record) => record.run.id === 'expired-running',
    };
    const assembly = createAgentRunAssembly({ enabled: true, dataDir: tmpDir, clock: new FakeClock(),
      coordinator, recoverySource,
      watches: fakeWatches({ activeEvaluated: 1, deliveriesRetried: 1, failures: [] }),
      heartbeatIntervalMs: 0, maintenanceIntervalMs: 0 });
    const startedAt = Date.now();
    const summary = await assembly.start();
    assert(Date.now() - startedAt < 100, 'readiness must not wait for long Run completion');
    assert.deepEqual(summary, { launched: 3, reclaimed: 2, waiting: 1, watchesEvaluated: 1, deliveriesRetried: 1, failures: [] });
    assert.deepEqual(starts, ['queued', 'expired-running', 'orphaned']);
  });

  describe('wait Runs left behind a committed Parent turn', () => {
    beforeEach(() => {
      getDb().exec(`INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at)
        VALUES ('workspace-1', 'Workspace', 'owner-1', 1, 1);
        INSERT INTO nodes (id, workspace_id, kind, status, created_at)
          VALUES ('parent-node', 'workspace-1', 'chat', 'idle', 1);
        INSERT INTO messages (id, node_id, role, content, seq, created_at)
          VALUES ('parent-answer', 'parent-node', 'assistant', 'Delegated', 0, 1);
        INSERT INTO turns (turn_id, node_id, assistant_message_id, status, started_at, updated_at)
          VALUES ('parent-turn', 'parent-node', 'parent-answer', 'active', 1, 1);`);
    });

    function setup() {
      const hub = recordingWakeHub();
      const wakes = agentRunWakeHarness({ hub, ensureSession: async () => ({}) as any, setTimer: () => () => {} });
      const assembly = createAgentRunAssembly({ enabled: true, dataDir: tmpDir, clock: new FakeClock(),
        coordinator: fakeCoordinator(), recoverySource: { list: () => [], reclaimExpired: () => false },
        heartbeatIntervalMs: 0, maintenanceIntervalMs: 0, wakes: wakes.port });
      const spawn = (id: string, status = AgentRunStatus.Running) => {
        const member = assembly.repository.createRun({
          ...run(id, AgentRunStatus.Queued), operationId: id, invocationMode: AgentRunInvocationMode.Delegated,
          completionMode: AgentRunCompletionMode.Wait, parentNodeId: 'parent-node',
          parentTurnId: 'parent-turn', parentMessageId: 'parent-answer', parentToolCallId: id,
          initialEvent: { type: AgentRunEventType.RunStatusChanged, payload: { version: 1, from: null, to: 'queued' } },
        });
        getDb().prepare('UPDATE agent_runs SET status = ?, started_at = created_at, completed_at = ? WHERE id = ?')
          .run(status, status === AgentRunStatus.Completed ? member.createdAt + 1 : null, member.id);
        return assembly.repository.getRun('owner-1', member.id)!;
      };
      return { assembly, hub, wakes, spawn };
    }

    for (const outcome of ['completed', 'error'] as const) {
      test(`startup recovers wait Runs after a ${outcome} commit without its callback, and wakes the Parent once`, async (t) => {
        const { assembly, hub, wakes, spawn } = setup();
        t.after(async () => { wakes.dispatcher.stop(); await assembly.shutdown(); });
        const first = spawn('first');
        const second = spawn('second');
        const ended = spawn('already-ended', AgentRunStatus.Completed);
        // The Parent's terminal receipt committed, but its process died before onTurnFinalized.
        getDb().prepare(`UPDATE turns SET status = ?, completed_at = 2, updated_at = 2
          WHERE turn_id = 'parent-turn'`).run(outcome);
        assert.deepEqual(assembly.repository.listActiveWatchesForRun(first.id), []);

        await assembly.start();
        assert.equal(assembly.repository.getRun('owner-1', first.id)?.completionMode, 'wake');
        assert.equal(assembly.repository.getRun('owner-1', second.id)?.completionMode, 'wake');
        assert.equal(assembly.repository.getRun('owner-1', ended.id)?.completionMode, 'wait');
        const [watch] = assembly.repository.listActiveWatchesForRun(first.id);
        assert.ok(watch);
        assert.deepEqual(assembly.repository.listActiveWatchesForRun(second.id), [watch]);
        assert.deepEqual(assembly.repository.listActiveWatchesForRun(ended.id), []);
        wakes.connect(assembly);

        const finish = (id: string) => {
          const current = assembly.repository.getRun('owner-1', id)!;
          const event = assembly.repository.appendEventAndProject('owner-1', id, current.latestEventSeq,
            { type: AgentRunEventType.RunStatusChanged, payload: { version: 1, from: 'running', to: 'completed' } },
            { status: AgentRunStatus.Completed, completedAt: 3 });
          assembly.coordinator.events.publishCommitted(event);
        };
        finish(first.id);
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.equal(hub.started.length, 0, 'one sibling still runs');
        finish(second.id);
        for (let i = 0; i < 20; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
        assert.deepEqual(hub.started.map((turn) => turn.turnId), [`agent-watch-${watch.id}`]);

        await assembly.recoverStartup();
        await assembly.recoverStartup();
        assert.equal(hub.started.length, 1, 'a finished Run and a delivered Watch are not woken again');
        assert.equal(assembly.repository.listActiveWatchesForRecovery().length, 0);
      });
    }

    for (const [status, stopReason] of [
      ['cancelled', 'cancelled'], ['active', null], ['active', 'cancelled'], ['error', 'cancelled'],
    ] as const) {
      test(`startup leaves wait Runs alone when the Parent is ${status} / ${stopReason}`, async (t) => {
        const { assembly, hub, wakes, spawn } = setup();
        t.after(async () => { wakes.dispatcher.stop(); await assembly.shutdown(); });
        const member = spawn('member');
        getDb().prepare(`UPDATE turns SET status = ?, stop_reason = ?, completed_at = ?
          WHERE turn_id = 'parent-turn'`).run(status, stopReason, status === 'active' ? null : 2);
        await assembly.start();
        wakes.connect(assembly);
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.equal(assembly.repository.getRun('owner-1', member.id)?.completionMode, 'wait');
        assert.deepEqual(assembly.repository.listActiveWatchesForRun(member.id), []);
        assert.deepEqual(hub.started, []);
      });
    }

    test('a failed Watch write leaves the promotion recoverable', async (t) => {
      const { assembly, wakes, spawn } = setup();
      t.after(async () => { wakes.dispatcher.stop(); await assembly.shutdown(); });
      const member = spawn('member');
      getDb().exec("UPDATE turns SET status = 'completed', completed_at = 2 WHERE turn_id = 'parent-turn'");
      const original = assembly.watches.watchSpawnedRun.bind(assembly.watches);
      const write = t.mock.method(assembly.watches, 'watchSpawnedRun', (value: AgentRunDtoV1) => {
        original(value);
        throw new Error('Watch write failed');
      });
      const failed = await assembly.start();
      assert.deepEqual(failed.failures.map((failure) => failure.id), [member.id]);
      assert.equal(assembly.repository.getRun('owner-1', member.id)?.completionMode, 'wait');
      assert.deepEqual(assembly.repository.listActiveWatchesForRun(member.id), []);
      write.mock.restore();
      await assembly.runMaintenance();
      assert.equal(assembly.repository.getRun('owner-1', member.id)?.completionMode, 'wake');
      assert.equal(assembly.repository.listActiveWatchesForRun(member.id).length, 1);
    });
  });

  test('shutdown bounds the wait for background Runs that ignore cancellation', async () => {
    const never = new Promise<unknown>(() => {});
    let page = 0;
    const assembly = createAgentRunAssembly({ enabled: true, dataDir: tmpDir, clock: new FakeClock(),
      coordinator: fakeCoordinator([], never), watches: fakeWatches(),
      recoverySource: { list: () => page++ === 0
        ? [{ run: run('queued', AgentRunStatus.Queued), leaseExpiresAt: null }]
        : [], reclaimExpired: () => false },
      heartbeatIntervalMs: 0, maintenanceIntervalMs: 0, shutdownDrainTimeoutMs: 5 });
    await assembly.start();
    const startedAt = Date.now();
    await assembly.shutdown();
    assert(Date.now() - startedAt < 250, 'shutdown must not wait forever for a detached Run promise');
  });
});
