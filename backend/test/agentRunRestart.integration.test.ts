import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentRunCompletionMode, AgentRunEventType, AgentRunInvocationMode, AgentRunStatus,
  type AgentRunDtoV1, type AgentRunWatchDtoV1, type DurableTurnSnapshot, type ResultBundleV1 } from 'michi-shared';
import { ChatHub, type StartedRequestedSelfTurn, type TurnPersistence } from '../src/agents/chatHub';
import type { AgentSession } from '../src/agents/types';
import type { NormalizedEvent } from '../src/services/chatEvents';
import { createAgentRunAssembly } from '../src/agents/agentRunAssembly';
import { createAgentRunWakeSources } from '../src/agents/runs/agentRunWakeSources';
import { closeDb, getDb, initDb } from '../src/services/db';
import { DEFAULT_PLATFORM_POLICY } from '../src/agents/runs/effectivePermissionPolicy';
import type { AgentRunExecutionOutcome, AgentRunHandle, AgentRunSpec, OweQuestionInput, WatchWakePort } from '../src/agents/runs/ports';
import { WakeDispatcher } from '../src/services/wakes/wakeDispatcher';
import { WakeSourceRegistry } from '../src/services/wakes/wakeSources';
import { getWake, oweWake, settleWake } from '../src/services/wakes/wakeStore';

function events(items: NormalizedEvent[]): AsyncIterableIterator<NormalizedEvent> {
  let index = 0;
  return {
    [Symbol.asyncIterator]() { return this; },
    async next() {
      return index < items.length
        ? { done: false, value: items[index++] }
        : { done: true, value: undefined };
    },
  };
}

function session(send: () => AsyncIterableIterator<NormalizedEvent>): AgentSession {
  return {
    id: 'parent-node', runtimeId: 'pi',
    getHistory: () => [], getPendingAssistant: () => undefined,
    send: () => send(), cancel: () => {},
  };
}

describe('Agent Run restart integration', () => {
  test('requested Parent turn resumes after durable begin and dedupes every later retry', async () => {
    const durable = new Map<string, { turnId: string; nodeId: string; assistantId: string; status: 'active' | 'completed' | 'cancelled' | 'error' }>();
    let durableBegins = 0;
    const persistence: TurnPersistence = {
      begin(snapshot: DurableTurnSnapshot) {
        if (!durable.has(snapshot.turnId)) durableBegins += 1;
        durable.set(snapshot.turnId, {
          turnId: snapshot.turnId, nodeId: snapshot.nodeId,
          assistantId: snapshot.assistantMessage.id, status: 'active',
        });
      },
      checkpoint() {},
      finalize(snapshot: DurableTurnSnapshot) {
        const row = durable.get(snapshot.turnId)!;
        durable.set(snapshot.turnId, { ...row, status: snapshot.status });
      },
    };
    const lookup = (turnId: string) => durable.get(turnId) ?? null;
    const firstBlocked = new Promise<void>(() => {});
    const firstHub = new ChatHub({ persistence, workspaceIdForNode: () => 'workspace-1', lookupDurableTurn: lookup });
    const first = await firstHub.startRequestedSelfTurn({
      chatId: 'parent-node', nodeId: 'parent-node', ownerUserId: 'owner-1',
      turnId: 'requested-turn-1', text: 'compact Run handoff',
      session: session(() => ({
        [Symbol.asyncIterator]() { return this; },
        async next() { await firstBlocked; return { done: true, value: undefined }; },
      })),
    });
    assert.equal(first.existing, false);
    assert.equal(durable.get('requested-turn-1')?.status, 'active');

    // Simulate a backend restart after durable begin but before delivery ack.
    const restartedHub = new ChatHub({ persistence, workspaceIdForNode: () => 'workspace-1', lookupDurableTurn: lookup });
    let resumedSends = 0;
    const resumed = await restartedHub.startRequestedSelfTurn({
      chatId: 'parent-node', nodeId: 'parent-node', ownerUserId: 'owner-1',
      turnId: 'requested-turn-1', text: 'compact Run handoff',
      session: session(() => {
        resumedSends += 1;
        return events([{ kind: 'chunk', text: 'Parent continued' }, { kind: 'turn_end', stopReason: 'end_turn' }]);
      }),
    });
    await resumed.done;
    assert.equal(resumed.existing, true);
    assert.equal(resumed.assistantId, first.assistantId);
    assert.equal(resumedSends, 1);
    assert.equal(durableBegins, 1, 'retry must reuse one durable requested-turn identity');
    assert.equal(durable.get('requested-turn-1')?.status, 'completed');

    const terminalRetry = await new ChatHub({ persistence, workspaceIdForNode: () => 'workspace-1', lookupDurableTurn: lookup })
      .startRequestedSelfTurn({
        chatId: 'parent-node', nodeId: 'parent-node', ownerUserId: 'owner-1',
        turnId: 'requested-turn-1', text: 'compact Run handoff',
        session: session(() => { throw new Error('terminal retry must not invoke the runtime'); }),
      });
    await terminalRetry.done;
    assert.equal(terminalRetry.existing, true);
    assert.equal(resumedSends, 1);
  });

  test('requested Parent terminal error and cancellation are not successful deliveries', async () => {
    for (const status of ['error', 'cancelled'] as const) {
      const durable = new Map<string, { turnId: string; nodeId: string; assistantId: string; status: 'active' | 'completed' | 'cancelled' | 'error' }>();
      const turnId = `requested-${status}`;
      durable.set(turnId, { turnId, nodeId: 'parent-node', assistantId: `self-parent-node-${turnId}`, status });
      const hub = new ChatHub({
        persistence: { begin() {}, checkpoint() {}, finalize() {} },
        workspaceIdForNode: () => 'workspace-1',
        lookupDurableTurn: (id) => durable.get(id) ?? null,
      });
      const existing = await hub.startRequestedSelfTurn({
        chatId: 'parent-node', nodeId: 'parent-node', ownerUserId: 'owner-1', turnId,
        text: 'compact handoff', session: session(() => { throw new Error('must not replay terminal turn'); }),
      });
      await existing.done;
      assert.equal(hub.requestedTurnStatus(turnId), status);
      assert.notEqual(hub.requestedTurnStatus(turnId), 'completed');
    }
  });

  test('a Run wake is delivered once its requested turn has begun, however it ends', async (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-run-parent-'));
    process.env.MICHI_DATA_DIR = tmpDir;
    closeDb();
    t.after(() => { closeDb(); fs.rmSync(tmpDir, { recursive: true, force: true }); });
    // A live parent chat: the dispatcher refuses one that is gone, archived or in the Trash.
    initDb().exec(`INSERT INTO workspaces (id, name, created_at, updated_at) VALUES ('workspace-1', 'W', 1, 1);
      INSERT INTO nodes (id, workspace_id, kind, title, status, created_at) VALUES ('parent-node', 'workspace-1', 'chat', 'Parent', 'idle', 1);`);
    const watch = { status: 'fired', ownerUserId: 'owner-1', workspaceId: 'workspace-1', runIds: ['run-1'],
      parentNodeId: 'parent-node', parentRunId: null } as unknown as AgentRunWatchDtoV1;
    const run = { id: 'run-1', ownerUserId: 'owner-1', workspaceId: 'workspace-1', status: 'completed', resultBundle: null,
      invocationMode: 'manual' } as unknown as AgentRunDtoV1;
    const sources = new WakeSourceRegistry();
    sources.register(...createAgentRunWakeSources({ enabled: () => true, repository: {
      getWatch: () => watch, getRun: () => run, listInteractions: () => [], latestPermissionDenial: () => null,
    } }));
    /** Starts the wake turn once per call of the dispatcher; the turn row reads `status` by the time the start returns. */
    const deliver = async (turnId: string, start: () => Promise<StartedRequestedSelfTurn>,
      status: 'active' | 'completed' | 'error' | 'cancelled' = 'active'): Promise<number> => {
      let starts = 0;
      const dispatcher = new WakeDispatcher({
        hub: {
          startRequestedSelfTurn: async () => {
            starts += 1;
            const started = await start();
            getDb().prepare(`INSERT INTO turns (turn_id, node_id, assistant_message_id, status, started_at, completed_at, updated_at)
              VALUES (?, 'parent-node', ?, ?, 1, ?, 1)`).run(turnId, `assistant-${turnId}`, status, status === 'active' ? null : 1);
            return started;
          },
          requestedTurnStatus: (id) => (getDb().prepare('SELECT status FROM turns WHERE turn_id = ?').get(id) as
            { status: 'active' | 'completed' | 'error' | 'cancelled' } | undefined)?.status ?? null,
          whenFree: async () => 'free', isShuttingDown: () => false, cancel: () => false,
        },
        ensureSession: async () => session(() => events([])),
        acquireRestoreLock: async () => () => {},
        isLiveSession: () => true,
        targetUnavailable: () => null,
        sources,
        notifyUndeliverable: () => {},
        setTimer: () => () => {},
      });
      oweWake({ id: turnId, ownerUserId: 'owner-1', workspaceId: 'workspace-1', targetNodeId: 'parent-node',
        sourceKind: 'run_end', sourceRef: 'watch-1', callerTurnId: 'parent-turn' });
      dispatcher.open(Date.now());
      for (let i = 0; i < 20 && getWake(turnId)?.attempts === 0; i += 1) await new Promise((resolve) => setImmediate(resolve));
      // Room for a second start, were the wake still owed.
      for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
      dispatcher.stop();
      return starts;
    };
    for (const status of ['active', 'completed', 'error', 'cancelled'] as const) {
      const turnId = `requested-${status}`;
      // The start returns once the turn began; it may already have ended, and its end, whatever it is, is the chat's own.
      const settled = status === 'active' ? new Promise<void>(() => {}) : Promise.resolve();
      const starts = await deliver(turnId, async () => ({ turnId, assistantId: 'assistant', existing: false, done: settled }), status);
      assert.equal(getWake(turnId), null, `${status}: delivered once begun`);
      assert.equal(starts, 1, `${status}: started once`);
    }
    // A turn that never began is not delivered: the start's failure leaves the wake pending for a retry.
    await deliver('requested-refused', async () => { throw new Error('session closed before the turn began'); });
    const refused = getWake('requested-refused');
    assert.equal(refused?.state, 'pending');
    assert.equal(refused?.attempts, 1);
    assert.match(refused?.detail ?? '', /session closed before the turn began/);
  });

  describe('assembly lease recovery', () => {
    let tmpDir: string;
    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-run-restart-'));
      process.env.MICHI_DATA_DIR = tmpDir;
      closeDb(); initDb();
    });
    afterEach(() => { closeDb(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

    for (const scenario of ['crash with checkpoint', 'orderly shutdown', 'runtime unavailable', 'attempt limit'] as const) {
      test(`reconciles an unanswered task question after ${scenario}`, async () => {
        const owner = 'owner-1';
        const workspace = 'workspace-1';
        getDb().exec(`INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES ('workspace-1','W','owner-1',1,1);
          INSERT INTO nodes (id, workspace_id) VALUES ('parent-node','workspace-1');
          INSERT INTO messages (id, node_id, role, content, seq, created_at) VALUES ('message', 'parent-node', 'assistant', '', 0, 1);
          INSERT INTO turns (turn_id, node_id, assistant_message_id, status, last_seq, started_at, completed_at, updated_at)
            VALUES ('turn', 'parent-node', 'message', 'completed', 0, 1, 1, 1);`);
        let now = 1000;
        // The wakes port server.ts wires, on the real wakes table; the test plays the dispatcher.
        const questions: OweQuestionInput[] = [];
        const scheduled: string[] = [];
        const answers: string[] = [];
        const wakes: WatchWakePort = {
          schedule: (id) => { scheduled.push(id); },
          oweQuestion: (input) => { questions.push(input); return oweWake({ ...input, sourceKind: 'run_question' }); },
          withdraw: (id, detail) => settleWake(id, 'withdrawn', detail),
        };
        const deps = { enabled: true, dataDir: tmpDir, heartbeatIntervalMs: 0, maintenanceIntervalMs: 0,
          clock: { now: () => now, setTimeout: () => 1, clearTimeout: () => {} }, wakes };
        /** The run_question source's own check, as the dispatcher runs it before the wake turn starts. */
        const stillAsked = (assembly: ReturnType<typeof createAgentRunAssembly>, question: OweQuestionInput) =>
          assembly.wakeSources().find((source) => source.kind === 'run_question')!
            .stillWanted({ ownerUserId: question.ownerUserId, sourceRef: question.sourceRef }) === null;
        const interactionOf = (question: OweQuestionInput) => question.sourceRef.slice(question.sourceRef.indexOf(':') + 1);
        const bundle: ResultBundleV1 = { version: 1, status: 'completed', source: 'inferred', artifacts: [], resourceMutations: [], externalActions: [],
          handoff: { conclusion: 'Finished', artifactsOrChanges: '', unresolvedIssues: '' } };
        const handle = (): AgentRunHandle => ({
          completion: Promise.resolve<AgentRunExecutionOutcome>({ status: 'waiting', kind: 'user_input', request: { title: 'Edit config' } }),
          input: async (text) => { answers.push(text); }, cancel: async () => {},
          continueAfterInput: async () => ({ status: 'completed', resultBundle: bundle }),
        });
        const first = createAgentRunAssembly({ ...deps, instanceId: 'first', executor: {
          start: async (_spec, emit) => {
            if (scenario === 'crash with checkpoint') await emit({ type: AgentRunEventType.Checkpoint, payload: {}, nativeResumeToken: 'private-token' });
            return handle();
          }, resume: async () => assert.fail('unexpected resume before restart'),
        } });
        await first.start();
        const repository = first.repository;
        const run = repository.createRun({ operationId: 'op', ownerUserId: owner, workspaceId: workspace, definitionId: null, definitionRevision: null,
          effectiveDefinition: { version: 1, name: 'Worker', description: 'Work', instructions: 'Work', runtimeProfile: { version: 1, runtimeId: 'pi' },
            permissionPolicy: { ...DEFAULT_PLATFORM_POLICY, maxAttempts: scenario === 'attempt limit' ? 1 : 3 }, fallbackChain: [],
            capabilitySnapshot: { version: 1, entries: [] }, contextPolicy: { version: 1, includeWorkspaceInstructions: false,
              allowMessageContext: true, allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 1000 } },
          invocationMode: AgentRunInvocationMode.Delegated, completionMode: AgentRunCompletionMode.Wake, parentNodeId: 'parent-node',
          parentTurnId: 'turn', parentMessageId: 'message', parentToolCallId: 'tool', parentRunId: null, parentAttemptId: null,
          contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 }, task: 'Edit config', expectedResult: null, expiresAt: null,
          executionEnvironment: { version: 1, kind: 'shared_workspace', cwd: tmpDir, sourceWorkspaceId: workspace, snapshotHash: 'a'.repeat(64), createdAt: 1 },
          initialEvent: { type: AgentRunEventType.RunStatusChanged, payload: { version: 1, from: null, to: AgentRunStatus.Queued } },
        });
        const watch = first.watches.watchSpawnedRun(run)!;
        await first.coordinator.start(owner, run.id);
        assert.equal(questions.length, 1);
        const old = questions[0];
        assert.equal(old.id, `agent-attention-${interactionOf(old)}`);
        assert.deepEqual(scheduled, [old.id], 'the owed question is scheduled');
        assert.equal(getWake(old.id)?.sourceKind, 'run_question');
        assert.equal(stillAsked(first, old), true);
        assert.equal(repository.getInteraction(owner, interactionOf(old))?.kind, 'user_input');
        const restartedWith: AgentRunSpec[] = [];
        const restart = async (spec: AgentRunSpec) => {
          restartedWith.push(spec);
          if (scenario === 'runtime unavailable') throw new Error('runtime unavailable');
          return handle();
        };
        const second = createAgentRunAssembly({ ...deps, instanceId: 'second', executor: {
          start: async (spec) => { assert.notEqual(scenario, 'crash with checkpoint'); return restart(spec); },
          resume: async (spec, token) => { assert.equal(token, 'private-token'); return restart(spec); },
        } });
        now += 20_000;
        assert.equal(first.coordinator.heartbeatAll(), 1, 'a live waiting Attempt renews its lease');
        now += 15_000;
        await second.runMaintenance();
        assert.equal(stillAsked(second, old), true, 'a different instance respects the renewed lease');
        if (scenario === 'orderly shutdown') {
          assert.equal((await second.start()).waiting, 1);
          await first.shutdown();
          assert.equal(repository.getRun(owner, run.id)?.status, AgentRunStatus.Recovering);
          assert.equal(repository.getInteraction(owner, interactionOf(old))?.status, 'pending');
          await second.runMaintenance();
        } else {
          now += 30_000;
          assert.equal((await second.start()).reclaimed, 1);
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.equal(stillAsked(second, old), false, 'a wake for the cancelled question is no longer wanted');
        assert.equal(getWake(old.id)?.state, 'withdrawn', 'the restart cancellation withdraws the question wake');
        const closed = repository.getInteraction(owner, interactionOf(old))!;
        assert.equal(closed.status, 'cancelled');
        assert.deepEqual(closed.response, { reason: 'backend_restarted' });
        assert.deepEqual(answers, [], 'recovery supplied no answer to the question');
        if (scenario !== 'attempt limit') {
          assert.equal(restartedWith.length, 1);
          assert.equal(restartedWith[0].restartNote, 'Michi restarted while you were waiting for Edit config. That request was cancelled; repeat the action if you still need it.');
        }
        if (scenario === 'runtime unavailable' || scenario === 'attempt limit') {
          assert.equal(repository.getRun(owner, run.id)?.status, AgentRunStatus.Failed);
          assert.match(repository.listAttempts(owner, run.id).at(-1)!.error!.message, new RegExp(scenario));
          if (scenario === 'attempt limit') assert.equal(restartedWith.length, 0);
        } else {
          assert.equal(repository.getWatch(owner, watch.id)?.status, 'active');
          assert.equal(questions.length, 2);
          const asked = questions[1];
          assert.equal(repository.getInteraction(owner, interactionOf(asked))?.kind, 'user_input');
          assert.notEqual(interactionOf(asked), interactionOf(old));
          assert.equal(await second.coordinator.respondInteraction(owner, run.id, interactionOf(old), 'allow', 'stale'), null);
          await second.coordinator.respondInteraction(owner, run.id, interactionOf(asked), 'Use the local config', 'answer');
          await new Promise<void>((resolve) => setImmediate(resolve));
          assert.deepEqual(answers, ['Use the local config']);
          assert.equal(repository.getRun(owner, run.id)?.status, AgentRunStatus.Completed);
        }
        // The Run's end owes the Parent chat one run_end wake, scheduled with the dispatcher.
        assert.equal(getWake(watch.requestedTurnId)?.sourceKind, 'run_end');
        assert.equal(scheduled.filter((id) => id === watch.requestedTurnId).length, 1);
        await second.shutdown();
      });
    }

    test('two assembly instances cannot reclaim and execute the same expired lease', async () => {
      const record = {
        run: {
          version: 1, id: 'run-expired', ownerUserId: 'owner-1', workspaceId: 'workspace-1', definitionId: null,
          definitionRevision: null, effectiveDefinition: {}, invocationMode: 'manual', completionMode: 'detach',
          parentRunId: null, parentAttemptId: null, parentNodeId: null, parentTurnId: null, parentMessageId: null, parentToolCallId: null,
          task: 'Recover', contextManifest: {}, expectedResult: null, executionEnvironment: {}, status: AgentRunStatus.Running,
          waitingReason: null, activeAttemptId: 'attempt-1', resultBundle: null, latestEventSeq: 2,
          createdAt: 1, startedAt: 1, completedAt: null, archivedAt: null, expiresAt: null,
        } as AgentRunDtoV1,
        leaseExpiresAt: 999,
      };
      let claimed = false;
      const recoverySource = {
        list: (afterId: string | null) => afterId ? [] : [record],
        reclaimExpired: () => { if (claimed) return false; claimed = true; return true; },
      };
      const starts: string[] = [];
      const coordinator = {
        events: { subscribeAll: () => () => {} },
        start: async (_owner: string, id: string) => { starts.push(id); return null; },
        shutdown: async () => {},
      } as any;
      const watches = { recoverStartupWatches: async () => ({ activeEvaluated: 0, deliveriesRetried: 0, failures: [] }) } as any;
      const clock = { now: () => 1_000, setTimeout: () => 1, clearTimeout: () => {} };
      const first = createAgentRunAssembly({ enabled: true, dataDir: tmpDir, instanceId: 'one', clock, coordinator, watches, recoverySource,
        heartbeatIntervalMs: 0, maintenanceIntervalMs: 0 });
      const second = createAgentRunAssembly({ enabled: true, dataDir: tmpDir, instanceId: 'two', clock, coordinator, watches, recoverySource,
        heartbeatIntervalMs: 0, maintenanceIntervalMs: 0 });
      const [a, b] = await Promise.all([first.recoverStartup(), second.recoverStartup()]);
      assert.equal(a.reclaimed + b.reclaimed, 1);
      assert.equal(a.launched + b.launched, 1);
      assert.deepEqual(starts, ['run-expired']);
    });
  });
});
