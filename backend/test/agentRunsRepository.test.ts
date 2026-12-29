import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AgentRunCompletionMode,
  AgentRunEventType,
  AgentRunInvocationMode,
  AgentRunStatus,
  AgentRunWaitingReason,
  type EffectiveAgentDefinitionV1,
} from 'michi-shared';
import { closeDb, getDb, initDb } from '../src/services/db';
import { AgentRunsRepository, pruneAgentRunEvents, type CreateAgentRunInput } from '../src/services/agentRunsRepository';
import { exportAgentRunBackup, importAgentRunBackup } from '../src/services/agentRunBackup';
import { readRunEventsThrough } from '../src/services/paneInspectionSources';
import { AgentRunInteractions } from '../src/agents/runs/agentRunInteractions';
import { AgentRunEventBus } from '../src/agents/runs/agentRunEventBus';
import { grantChatTool, writeChatPermissionSettings, writeNodePermissionMode } from '../src/services/chatPermissions';
import { inheritedRunPermissions, snapshotChatPermissions } from '../src/agents/runs/inheritedPermissions';
import { UNGUARDED, noteMichiStartedTurn } from '../src/services/turnGuard';
import { AgentRunCoordinator } from '../src/agents/runs/agentRunCoordinator';
import type { AgentRunCoordinatorPorts, AgentRunExecutionOutcome, AgentRunHandle } from '../src/agents/runs/ports';
import { RuntimeRunExecutor } from '../src/agents/runs/runtimeRunExecutor';
import { PiRunAdapter } from '../src/agents/runs/piRunAdapter';
import { FileRunContextSnapshotStore } from '../src/agents/runs/runContextSnapshotStore';
import type { RunWorkerToolProfile } from '../src/agents/runs/runWorkerTools';
import type { AgentRuntime, NewAgentSessionOptions, RuntimeSessionOwner } from '../src/agents/types';
import type { NormalizedEvent } from '../src/services/chatEvents';
import { hostOwner, runOwner } from './helpers/owners';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/core/descriptors';

const HASH = 'a'.repeat(64);
let tmpDir: string;
let now = 1000;
let ids: Record<string, number>;

const effectiveDefinition: EffectiveAgentDefinitionV1 = {
  version: 1, name: 'Researcher', description: 'Researches', instructions: 'Research carefully',
  runtimeProfile: { version: 1, runtimeId: 'pi' }, fallbackChain: [],
  capabilitySnapshot: { version: 1, entries: [] },
  permissionPolicy: { version: 1, preset: 'research', categories: {}, maxDelegationDepth: 1,
    maxConcurrentRuns: 2, maxWallTimeMs: 60_000, maxAttempts: 2 },
  contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true,
    allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 1000 },
};

function createInput(operationId = 'spawn-1'): CreateAgentRunInput {
  return {
    operationId, ownerUserId: 'owner-a', workspaceId: 'ws-a', definitionId: null,
    definitionRevision: null, effectiveDefinition, invocationMode: AgentRunInvocationMode.Manual,
    completionMode: AgentRunCompletionMode.Detach, parentRunId: null, parentAttemptId: null, parentNodeId: null,
    parentTurnId: null, parentMessageId: null, parentToolCallId: null,
    task: 'Research SQLite leases',
    contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 },
    expectedResult: null,
    executionEnvironment: { version: 1, kind: 'shared_workspace', cwd: '/tmp/ws-a',
      sourceWorkspaceId: 'ws-a', snapshotHash: HASH, createdAt: 1 },
    expiresAt: null,
    initialEvent: { type: AgentRunEventType.RunStatusChanged,
      payload: { version: 1, from: null, to: AgentRunStatus.Queued } },
  };
}

describe('AgentRunsRepository', () => {
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-agent-runs-'));
    process.env.MICHI_DATA_DIR = tmpDir;
    closeDb(); initDb(); now = 1000; ids = {};
    getDb().prepare('INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES (?, ?, ?, 1, 1)')
      .run('ws-a', 'A', 'owner-a');
    getDb().prepare('INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES (?, ?, ?, 1, 1)')
      .run('ws-b', 'B', 'owner-b');
  });
  afterEach(() => { closeDb(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

  function repo(): AgentRunsRepository {
    return new AgentRunsRepository({ now: () => ++now, createId: (kind) => `${kind}-${ids[kind] = (ids[kind] ?? 0) + 1}` });
  }

  test('delegation snapshots only the calling chat’s mode and durable grants, also for nested Runs and retries', () => {
    getDb().exec(`INSERT INTO nodes (id, workspace_id, kind, status, minimized, spawned_by_agent, created_at)
      VALUES ('chat', 'ws-a', 'chat', 'idle', 0, 0, 1);
      INSERT INTO messages (id, node_id, role, content, seq, created_at) VALUES ('reply', 'chat', 'assistant', '', 0, 1);
      INSERT INTO turns (turn_id, node_id, assistant_message_id, status, last_seq, started_at, updated_at)
      VALUES ('turn', 'chat', 'reply', 'active', 0, 1, 1)`);
    writeNodePermissionMode('chat', 'ask', 'owner-a');
    grantChatTool('chat', 'bash', 'owner-a');
    const repository = repo();
    const input = { ...createInput('delegated'), invocationMode: AgentRunInvocationMode.Delegated,
      parentNodeId: 'chat', parentTurnId: 'turn', parentMessageId: 'reply' };
    const run = repository.createRun(input);
    const snapshot = repository.getInheritedPermissions('owner-a', run.id);
    assert.deepEqual(snapshot, { mode: 'ask', grants: ['bash'], guard: 'none' });
    assert.equal(repository.getInheritedPermissions('owner-b', run.id), null);
    const permissions = inheritedRunPermissions(snapshot);
    const request = { owner: runOwner(run.id, 'attempt'), ownerUserId: 'owner-a', workspaceId: 'ws-a', toolName: 'Bash', input: {} };
    assert.equal(permissions.decide(request).decision, 'allow');
    assert.equal(permissions.decide({ ...request, toolName: 'Write' }).decision, 'ask');
    writeNodePermissionMode('chat', 'yolo', 'owner-a');
    grantChatTool('chat', 'write', 'owner-a');
    assert.equal(repository.createRun(input).id, run.id);
    const attempt = repository.createAttempt({ ownerUserId: 'owner-a', runId: run.id, operationId: 'attempt',
      profileIndex: 0, runtimeProfile: effectiveDefinition.runtimeProfile, recoveryEnvelope: null });
    const child = repository.createRun({ ...createInput('child'), invocationMode: AgentRunInvocationMode.Delegated,
      parentRunId: run.id, parentAttemptId: attempt.id });
    assert.deepEqual(repo().getInheritedPermissions('owner-a', child.id), snapshot);
    assert.equal(repository.getInheritedPermissions('owner-a', repository.createRun(createInput('manual')).id), null);
    const newRun = repository.createRun({ ...input, operationId: 'new' });
    assert.equal(repository.getInheritedPermissions('owner-a', newRun.id)?.mode, 'yolo');
    getDb().exec("UPDATE turns SET status = 'completed', completed_at = 2 WHERE turn_id = 'turn'");
    const stale = repository.createRun({ ...input, operationId: 'stale' });
    assert.equal(repository.getInheritedPermissions('owner-a', stale.id), null);
  });

  test('a Run of a turn Michi drove keeps that turn’s guard in Ask, and only the mode in Trust or YOLO', () => {
    getDb().exec(`INSERT INTO nodes (id, workspace_id, kind, status, minimized, spawned_by_agent, created_at)
      VALUES ('chat', 'ws-a', 'chat', 'idle', 0, 0, 1);
      INSERT INTO messages (id, node_id, role, content, seq, created_at) VALUES ('reply', 'chat', 'assistant', '', 0, 1);
      INSERT INTO turns (turn_id, node_id, assistant_message_id, status, last_seq, started_at, updated_at)
      VALUES ('turn', 'chat', 'reply', 'active', 0, 1, 1)`);
    noteMichiStartedTurn('chat', 'turn');
    const repository = repo();
    for (const [mode, guard] of [['ask', 'work'], ['trust', 'none'], ['yolo', 'none']] as const) {
      writeNodePermissionMode('chat', mode, 'owner-a');
      const run = repository.createRun({ ...createInput(`driven-${mode}`), invocationMode: AgentRunInvocationMode.Delegated,
        parentNodeId: 'chat', parentTurnId: 'turn', parentMessageId: 'reply' });
      assert.deepEqual(repository.getInheritedPermissions('owner-a', run.id), { mode, grants: [], guard });
    }
  });

  test('guarded parent turns and legacy records constrain delegated calls in every permission mode', () => {
    const request = { owner: runOwner('run', 'attempt'), ownerUserId: 'owner-a', workspaceId: 'ws-a',
      toolName: 'bash', input: { command: 'git push' } };
    for (const mode of ['trust', 'yolo'] as const) {
      const guarded = inheritedRunPermissions(snapshotChatPermissions(mode, ['bash'], { ...UNGUARDED, michiDriven: true }));
      assert.deepEqual(guarded.decide(request), { decision: 'ask', forced: true });
      const background = inheritedRunPermissions(snapshotChatPermissions(mode, [], { ...UNGUARDED, background: true }));
      assert.deepEqual(background.decide(request), { decision: 'deny', forced: true });
      const step = inheritedRunPermissions(snapshotChatPermissions(mode, ['bash'], { ...UNGUARDED,
        workflowStep: { access: 'read-only', autonomy: 'ask', stepId: 'step', runId: 'workflow' } }));
      assert.equal(step.mode, 'ask');
      assert.deepEqual(step.decide(request), { decision: 'deny', forced: true });
    }
    assert.deepEqual(inheritedRunPermissions(null).decide(request), { decision: 'deny', forced: true });
  });

  describe('delegated permission denial', () => {
    async function fixtureFor(input: (text: string) => Promise<void> = async () => {},
      continued: () => Promise<AgentRunExecutionOutcome> = () => new Promise(() => {}), legacy = false) {
      const repository = repo();
      const parent = repository.createRun(createInput('parent'));
      const parentAttempt = repository.createAttempt({ operationId: 'parent-attempt', ownerUserId: 'owner-a',
        runId: parent.id, profileIndex: 0, runtimeProfile: effectiveDefinition.runtimeProfile, recoveryEnvelope: null });
      const run = repository.createRun({ ...createInput(), invocationMode: AgentRunInvocationMode.Delegated,
        parentRunId: parent.id, parentAttemptId: parentAttempt.id });
      const inputs: string[] = [];
      const cancellations: Array<string | null> = [];
      let starts = 0;
      let continuations = 0;
      const start = async (): Promise<AgentRunHandle> => {
        starts++;
        return {
          completion: legacy ? new Promise(() => {}) : starts === 1
            ? Promise.resolve({ status: 'waiting', kind: 'permission', request: { title: 'Run command', approval: { version: 1, approver: 'parent', consequence: 'local', toolName: 'bash', input: { command: 'npm test' } } } })
            : Promise.resolve({ status: 'completed', resultBundle: { version: 1, status: 'completed', source: 'submitted',
              handoff: { conclusion: 'Finished', artifactsOrChanges: '', unresolvedIssues: '' },
              artifacts: [], resourceMutations: [], externalActions: [] } }),
          async input(text) { inputs.push(text); await input(text); },
          async cancel(reason) { cancellations.push(reason); },
          continueAfterInput() { continuations++; return continued(); },
        };
      };
      const ports: AgentRunCoordinatorPorts = {
        repository, executor: { start, resume: start }, instanceId: 'live',
        clock: { now: () => now, setTimeout: () => null, clearTimeout() {} },
        definitions: { get: () => null },
        capabilities: { assertRuntimeReady() {}, resolve: () => ({ version: 1, entries: [] }) },
        contexts: { snapshot: async ({ manifest }) => manifest, cleanup: async () => {} },
        environments: { async prepare() { throw new Error('existing Run'); } },
        workspaces: { resolve: () => ({ cwd: tmpDir, permissionPolicy: effectiveDefinition.permissionPolicy }) },
        notifier: { notify: async () => {} }, parentSink: { deliver: async () => 'delivered' },
        resourceCleaner: { cleanup: async () => {} }, platformPermissionPolicy: effectiveDefinition.permissionPolicy,
        maxRunTtlMs: 60_000,
      };
      const coordinator = new AgentRunCoordinator(ports);
      const starting = coordinator.start('owner-a', run.id);
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (legacy) {
        const active = repository.getRun('owner-a', run.id)!;
        const lease = getDb().prepare('SELECT lease_token FROM agent_runs WHERE id = ?').get(run.id)!.lease_token as string;
        repository.requestWaitingInteraction('owner-a', run.id, active.activeAttemptId, 'permission',
          { tool: 'archive_report', title: 'Archive report?' }, 'pre-upgrade', lease, AgentRunWaitingReason.ParentInput);
      }
      const [permission] = repository.listInteractions('owner-a', run.id);
      const restarted = () => new AgentRunCoordinator({ ...ports, instanceId: 'restarted' });
      return { coordinator, restarted, repository, run, permission, inputs, cancellations, starting,
        get starts() { return starts; }, get continuations() { return continuations; } };
    }

    test('a denial in flight accepts no answer and creates no actionable permission', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const fixture = await fixtureFor(() => gate);
      const { coordinator, repository, run, permission } = fixture;
      assert.equal(repository.getRun('owner-a', run.id)?.status, AgentRunStatus.Running);
      assert.equal(permission.status, 'resolved');
      for (const text of ['allow', 'deny', 'allow_always']) {
        assert.equal(await coordinator.input('owner-a', run.id, { version: 1, text, mode: 'queued', expectedAttemptId: permission.attemptId }, 'input'), false);
        assert.equal(await coordinator.respondInteraction('owner-a', run.id, permission.id, { decision: text }, 'answer'), null);
      }
      assert.equal(await coordinator.input('owner-a', run.id, { version: 1, text: 'Use the cached report', mode: 'queued', expectedAttemptId: permission.attemptId }, 'steer'), true);
      assert.deepEqual(fixture.inputs, ['deny']);
      release();
      await fixture.starting;
      assert.deepEqual(fixture.inputs, ['deny', 'Use the cached report']);
      assert.equal(fixture.continuations, 1);
      const events = repository.listEvents('owner-a', run.id);
      assert.equal(events.filter(e => e.type === AgentRunEventType.PermissionDenied).length, 1);
      assert.ok(!events.some(e => e.type === AgentRunEventType.InteractionRequested));
    });

    for (const failure of ['input', 'continue'] as const) {
      test(`runtime ${failure} rejection fails the Attempt without replay`, async () => {
        const reject = async () => { throw new Error('native request closed'); };
        const fixture = await fixtureFor(failure === 'input' ? reject : undefined, failure === 'continue' ? reject : undefined);
        const [attempt] = fixture.repository.listAttempts('owner-a', fixture.run.id);
        assert.equal(attempt.status, 'failed');
        assert.match(attempt.error!.message, /native request closed/);
        assert.equal(attempt.error!.retryable, false);
        assert.equal((await fixture.restarted().start('owner-a', fixture.run.id))?.status, AgentRunStatus.Failed);
        assert.deepEqual(fixture.inputs, ['deny']);
        assert.equal(fixture.cancellations.length, 1);
        assert.equal(fixture.starts, 1);
      });
    }

    test('restart respects the live legacy lease and closes the expired permission exactly once', async () => {
      const fixture = await fixtureFor(undefined, undefined, true);
      const { coordinator, repository, run, permission } = fixture;
      closeDb(); initDb();
      const other = fixture.restarted();
      assert.equal(await other.start('owner-b', run.id), null);
      assert.equal((await other.start('owner-a', run.id))?.status, AgentRunStatus.Waiting);
      assert.equal(repository.getInteraction('owner-a', permission.id)?.status, 'pending');
      assert.equal(await coordinator.respondInteraction('owner-a', run.id, permission.id, 'allow', 'old-parent'), null);
      now += 60_000;
      for (const result of await Promise.all([other.start('owner-a', run.id), other.start('owner-a', run.id)])) {
        assert.equal(result?.status, AgentRunStatus.Failed);
      }
      const response = repository.getInteraction('owner-a', permission.id)?.response as { decision: string };
      assert.equal(response.decision, 'deny');
      const denials = repository.listEvents('owner-a', run.id).filter(e => e.type === AgentRunEventType.PermissionDenied);
      assert.equal(denials.length, 1);
      assert.match(JSON.stringify(denials[0].payload), /archive_report/);
      assert.deepEqual(fixture.inputs, []);
      assert.equal(fixture.starts, 1);
    });

    for (const actor of ['local', 'remote'] as const) test(`${actor} cancel during denial delivery prevents continuation and keeps the denied operation visible`, async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const fixture = await fixtureFor(() => gate);
      const { coordinator, run, repository, permission } = fixture;
      await (actor === 'local' ? coordinator : fixture.restarted()).cancel('owner-a', run.id, 'Task cancelled', permission.attemptId);
      release();
      await fixture.starting;
      assert.equal(coordinator.check('owner-a', run.id)?.status, AgentRunStatus.Cancelled);
      assert.equal(repository.latestPermissionDenial('owner-a', run.id, 100)?.tool, 'bash');
      assert.equal(repository.latestPermissionDenial('owner-b', run.id, 100), null);
      assert.equal(fixture.continuations, 0);
      assert.deepEqual(fixture.inputs, ['deny']);
    });

    test('shutdown during denial delivery terminalizes the interrupted attempt before restart', async () => {
      let release!: () => void;
      const fixture = await fixtureFor(() => new Promise<void>(resolve => { release = resolve; }));
      await fixture.coordinator.shutdown();
      release();
      await fixture.starting;
      assert.equal((await fixture.restarted().start('owner-a', fixture.run.id))?.status, AgentRunStatus.Failed);
      assert.equal(fixture.starts, 1);
      assert.equal(fixture.continuations, 0);
    });

    test('a consumed denial can recover an independent transient failure', async () => {
      const fixture = await fixtureFor(undefined, async () => ({
        status: 'failed', error: { version: 1, category: 'transient', code: 'provider_unavailable',
          message: 'Provider disconnected after command denial', retryable: true }, recoveryEnvelope: null,
      }));
      assert.equal(fixture.coordinator.check('owner-a', fixture.run.id)?.status, AgentRunStatus.Completed);
      assert.deepEqual(fixture.repository.listAttempts('owner-a', fixture.run.id).map(a => a.status), ['failed', 'completed']);
      assert.deepEqual(fixture.inputs, ['deny']);
    });

    test('recovery preserves a pre-upgrade approval whose delivery is uncertain without replaying it', async () => {
      const fixture = await fixtureFor(undefined, undefined, true);
      const { run, permission, repository } = fixture;
      repository.resolveInteraction('owner-a', permission.id, 'resolved', 'allow_once', 'old-approval');
      getDb().prepare(`UPDATE agent_run_interactions SET response_payload = json_set(response_payload, '$.delivery', 'pending') WHERE id = ?`).run(permission.id);
      getDb().prepare("UPDATE agent_runs SET status = 'recovering', waiting_reason = NULL, lease_token = NULL, lease_owner = NULL, lease_expires_at = NULL WHERE id = ?").run(run.id);
      assert.equal((await fixture.restarted().start('owner-a', run.id))?.status, AgentRunStatus.Failed);
      assert.equal(repository.getInteraction('owner-a', permission.id)?.response, 'allow_once');
      assert.equal(repository.listAttempts('owner-a', run.id).length, 1);
      assert.deepEqual(fixture.inputs, []);
    });
  });

  test('atomically creates a Run plus zero-based initial event and replays operation IDs', () => {
    const runs = repo();
    const first = runs.createRun(createInput());
    const replay = runs.createRun(createInput());
    assert.deepEqual(replay, first);
    assert.equal(first.latestEventSeq, 0);
    assert.equal(first.completionMode, AgentRunCompletionMode.Detach);
    assert.equal((getDb().prepare('SELECT COUNT(*) AS count FROM agent_run_events').get() as { count: number }).count, 1);
    assert.throws(() => runs.createRun({ ...createInput(), task: 'changed' }), /different payload/);
  });

  test('a spawn sent again returns the same Run and keeps its context snapshot', async () => {
    const runs = repo();
    const contexts = new FileRunContextSnapshotStore({ dataDir: tmpDir });
    const cleanedLeases: string[] = [];
    let prepared = 0;
    const coordinator = new AgentRunCoordinator({
      repository: runs, definitions: { get: () => null },
      capabilities: { assertRuntimeReady() {}, resolve: () => ({ version: 1, entries: [] }) },
      contexts,
      environments: { async prepare(input) {
        // Like a Git worktree: every prepare gets its own directory and time.
        const leaseId = `lease-${++prepared}`;
        return {
          leaseId, ownerRunId: input.runId, access: 'read_write',
          snapshot: { version: 1, kind: 'git_worktree', cwd: path.join(tmpDir, leaseId), baseCommit: 'b'.repeat(40),
            sourceWorkspaceId: input.workspaceId, snapshotHash: HASH, createdAt: ++now },
          provenance: { version: 1, sourceRepositoryRoot: null, baseCommit: null, stagedPatchHash: null,
            unstagedPatchHash: null, untrackedFiles: [], skippedSensitivePaths: [] },
          async buildChangeSet() { return null; },
          async cleanup() { cleanedLeases.push(leaseId); return { removed: true }; },
        };
      } },
      executor: { async start() { throw new Error('not started in this test'); } } as never,
      workspaces: { resolve: () => ({ cwd: tmpDir, permissionPolicy: effectiveDefinition.permissionPolicy }) },
      notifier: { notify: async () => {} }, parentSink: { deliver: async () => 'delivered' },
      resourceCleaner: { cleanup: async () => {} }, instanceId: 'replay-test',
      platformPermissionPolicy: effectiveDefinition.permissionPolicy, maxRunTtlMs: 60_000,
      clock: { now: () => ++now, setTimeout: () => null, clearTimeout() {} },
    });
    const spawn = () => coordinator.spawn({
      operationId: 'spawn-retry', ownerUserId: 'owner-a', workspaceId: 'ws-a', definitionId: null,
      ephemeralDefinition: effectiveDefinition, invocationMode: AgentRunInvocationMode.Manual,
      completionMode: AgentRunCompletionMode.Detach, parentRunId: null, parentAttemptId: null,
      parentNodeId: null, parentTurnId: null, parentMessageId: null, parentToolCallId: null,
      task: 'Research SQLite leases', contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 },
      permissionRestriction: null, environment: { version: 1, kind: 'git_worktree' }, expectedResult: null, runTtlMs: null,
    });

    const first = await spawn();
    const again = await spawn();

    assert.equal(again.id, first.id);
    assert.deepEqual(again.executionEnvironment, first.executionEnvironment);
    assert.equal(fs.existsSync(path.join(tmpDir, 'agent-runs', 'context-snapshots', 'spawn-retry', 'manifest.json')), true);
    assert.deepEqual(cleanedLeases, ['lease-2'], 'only the environment prepared for the repeat is released');
    assert.equal((getDb().prepare('SELECT COUNT(*) AS count FROM agent_runs').get() as { count: number }).count, 1);
  });

  test('persists an exact nested parent Attempt and rejects mismatched ancestry', () => {
    const runs = repo();
    const parent = runs.createRun(createInput('parent-spawn'));
    const attempt = runs.createAttempt({ operationId: 'parent-attempt', ownerUserId: 'owner-a', runId: parent.id,
      profileIndex: 0, runtimeProfile: effectiveDefinition.runtimeProfile, recoveryEnvelope: null });
    const child = runs.createRun({ ...createInput('child-spawn'), invocationMode: AgentRunInvocationMode.Delegated,
      parentRunId: parent.id, parentAttemptId: attempt.id });
    assert.equal(child.parentRunId, parent.id);
    assert.equal(child.parentAttemptId, attempt.id);
    assert.throws(() => runs.createRun({ ...createInput('bad-child'), invocationMode: AgentRunInvocationMode.Delegated,
      parentRunId: parent.id, parentAttemptId: 'attempt-missing' }), /parent Run not found/);
    assert.throws(() => runs.createRun({ ...createInput('half-child'), invocationMode: AgentRunInvocationMode.Delegated,
      parentRunId: parent.id, parentAttemptId: null }), /matching nullability/);
  });

  test('every read/write is owner bounded and workspace ownership is enforced', () => {
    const runs = repo();
    const created = runs.createRun(createInput());
    assert.equal(runs.getRun('owner-b', created.id), null);
    assert.throws(() => runs.getRun('', created.id), /ownerUserId/);
    assert.throws(() => runs.createRun({ ...createInput('wrong-ws'), workspaceId: 'ws-b' }), /workspace not found/);
    assert.equal((getDb().prepare("SELECT COUNT(*) AS count FROM command_receipts WHERE operation_id = 'agent-run:wrong-ws'").get() as { count: number }).count, 0);
  });

  test('a Run keeps what its delegation policy resolved at spawn, for its owner only', () => {
    const runs = repo();
    const delegation = {
      version: 1 as const, scope: 'workspace' as const, scopeId: 'ws-a', revision: 3, taskClass: 'simple_research',
      profileName: 'codex-quick', profile: { runtimeId: 'codex', serviceTier: 'ultrafast' }, access: 'read' as const,
    };
    const created = runs.createRun({ ...createInput(), delegation });
    assert.deepEqual(runs.getRunDelegation('owner-a', created.id), delegation);
    assert.equal(runs.getRunDelegation('owner-b', created.id), null);
    assert.equal(runs.getRunDelegation('owner-a', runs.createRun(createInput('spawn-2')).id), null);
  });

  test('a Run keeps its title, the words its conversation names it by', () => {
    const runs = repo();
    const titled = runs.createRun({ ...createInput(), title: 'Steer button redesign' });
    assert.equal(titled.title, 'Steer button redesign');
    assert.equal(runs.getRun('owner-a', titled.id)?.title, 'Steer button redesign');
    assert.equal('title' in runs.createRun(createInput('spawn-untitled')), false);
  });

  test('two claims race and exactly one lease plus transition event wins', () => {
    const runs = repo();
    const created = runs.createRun(createInput());
    const won = runs.claimRun('owner-a', created.id, 'worker-a', 'lease-a', 5000, 0);
    const lost = runs.claimRun('owner-a', created.id, 'worker-b', 'lease-b', 5000, 0);
    assert.equal(won?.seq, 1);
    assert.equal(lost, null);
    const row = getDb().prepare('SELECT lease_token, latest_event_seq, status FROM agent_runs WHERE id = ?').get(created.id) as any;
    assert.deepEqual({ lease: row.lease_token, seq: row.latest_event_seq, status: row.status },
      { lease: 'lease-a', seq: 1, status: 'preparing' });
    assert.equal(runs.heartbeat('owner-a', created.id, 'wrong-lease', 6000), false);
    assert.equal(runs.heartbeat('owner-a', created.id, 'lease-a', 6000), true);
  });

  test('attempt creation, checkpoint, contiguous event CAS, and finalize are transactional', () => {
    const runs = repo();
    const created = runs.createRun(createInput());
    runs.claimRun('owner-a', created.id, 'worker-a', 'lease-a', 5000, 0);
    const attemptInput = { operationId: 'attempt-op', ownerUserId: 'owner-a',
      runId: created.id, profileIndex: 0, runtimeProfile: effectiveDefinition.runtimeProfile,
      recoveryEnvelope: null };
    const attempt = runs.createAttempt(attemptInput);
    assert.equal(attempt.attemptIndex, 0);
    assert.deepEqual(runs.createAttempt(attemptInput), attempt);
    assert.equal(runs.listAttempts('owner-a', created.id)[0].publicSessionId, attempt.id);
    assert.equal((getDb().prepare('SELECT public_session_id FROM agent_run_attempts WHERE id = ?')
      .get(attempt.id) as { public_session_id: string }).public_session_id, attempt.id);
    assert.equal(runs.checkpointAttempt('owner-a', created.id, attempt.id, 'lease-a', { cursor: 1 }), true);
    assert.deepEqual(runs.getLatestAttemptRecovery('owner-a', created.id), {
      attemptId: attempt.id, profileIndex: 0, recoveryEnvelope: null, nativeResumeToken: { cursor: 1 },
    });
    assert.equal(runs.getLatestAttemptRecovery('owner-b', created.id), null);
    const running = runs.appendEventAndProject('owner-a', created.id, 1, {
      type: AgentRunEventType.RunStatusChanged, attemptId: attempt.id,
      payload: { version: 1, from: AgentRunStatus.Preparing, to: AgentRunStatus.Running },
    }, { status: AgentRunStatus.Running, startedAt: now });
    assert.equal(running.seq, 2);
    assert.throws(() => runs.appendEventAndProject('owner-a', created.id, 1, {
      type: AgentRunEventType.Thought, payload: { text: 'stale' },
    }), /sequence conflict/);
    const result = { version: 1 as const, status: 'completed' as const, source: 'submitted' as const,
      handoff: { conclusion: 'Done', artifactsOrChanges: '', unresolvedIssues: '' },
      artifacts: [], resourceMutations: [], externalActions: [] };
    const done = runs.finalizeAttempt('owner-a', created.id, attempt.id, 'lease-a', 'completed',
      AgentRunStatus.Completed, result, null, 2,
      { type: AgentRunEventType.ResultBundleUpdated, payload: result });
    assert.equal(done.status, AgentRunStatus.Completed);
    assert.equal(done.latestEventSeq, 3);
    assert.equal(done.resultBundle?.handoff.conclusion, 'Done');
  });

  test('the tiers a service_tier event records show on the Run', () => {
    const runs = repo();
    const created = runs.createRun(createInput());
    runs.claimRun('owner-a', created.id, 'worker-a', 'lease-a', 5000, 0);
    const attempt = runs.createAttempt({ operationId: 'attempt-op', ownerUserId: 'owner-a', runId: created.id, profileIndex: 0,
      runtimeProfile: { ...effectiveDefinition.runtimeProfile, serviceTier: 'ultrafast' }, recoveryEnvelope: null });
    const serviceTier = { requested: 'ultrafast', actual: null };
    runs.appendEventAndProject('owner-a', created.id, 1, { type: AgentRunEventType.ServiceTier, attemptId: attempt.id,
      payload: { version: 1, ...serviceTier } }, { serviceTier });
    assert.deepEqual(runs.getRun('owner-a', created.id)?.serviceTier, serviceTier);
  });

  test('a failed Run says why it stopped, from its last Attempt\'s error, wherever it is read', () => {
    const runs = repo();
    const created = runs.createRun(createInput());
    runs.claimRun('owner-a', created.id, 'worker-a', 'lease-a', 5000, 0);
    const attempt = runs.createAttempt({ operationId: 'attempt-op', ownerUserId: 'owner-a', runId: created.id, profileIndex: 0,
      runtimeProfile: effectiveDefinition.runtimeProfile, recoveryEnvelope: null });
    assert.equal(runs.getRun('owner-a', created.id)?.stopReason, undefined);
    const failed = runs.finalizeAttempt('owner-a', created.id, attempt.id, 'lease-a', 'failed', AgentRunStatus.Failed, null,
      { version: 1, code: 'runtime_auth', category: 'auth_permission', message: 'unexpected status 403 Forbidden', retryable: false }, 1,
      { type: AgentRunEventType.RunStatusChanged, payload: { version: 1, from: AgentRunStatus.Preparing, to: AgentRunStatus.Failed } });
    const stopReason = { code: 'runtime_auth', message: 'unexpected status 403 Forbidden' };
    assert.deepEqual(failed.stopReason, stopReason);
    assert.deepEqual(runs.listRuns('owner-a', { version: 1, workspaceId: created.workspaceId })[0].stopReason, stopReason);
  });

  test('a status write the transition table forbids, or a waiting reason that disagrees with the status, writes nothing', () => {
    const runs = repo();
    const created = runs.createRun(createInput());
    // The payload of a non-status event cannot carry the check: the projector holds it.
    assert.throws(() => runs.appendEventAndProject('owner-a', created.id, 0, {
      type: AgentRunEventType.InteractionRequested, payload: { version: 1, interactionId: 'i-1', kind: 'permission' },
    }, { status: AgentRunStatus.Running }), /invalid Agent Run transition: queued -> running/);
    runs.claimRun('owner-a', created.id, 'worker-a', 'lease-a', 5000, 0);
    runs.appendEventAndProject('owner-a', created.id, 1, {
      type: AgentRunEventType.RunStatusChanged, payload: { version: 1, from: AgentRunStatus.Preparing, to: AgentRunStatus.Running },
    }, { status: AgentRunStatus.Running });
    assert.throws(() => runs.appendEventAndProject('owner-a', created.id, 2, {
      type: AgentRunEventType.InteractionRequested, payload: { version: 1, interactionId: 'i-1', kind: 'permission' },
    }, { status: AgentRunStatus.Waiting }), /waitingReason must be set exactly while a Run is waiting/);
    const row = getDb().prepare('SELECT status, latest_event_seq FROM agent_runs WHERE id = ?').get(created.id) as any;
    assert.deepEqual({ status: row.status, seq: row.latest_event_seq }, { status: 'running', seq: 2 });
    assert.equal((getDb().prepare('SELECT COUNT(*) AS count FROM agent_run_events WHERE run_id = ?').get(created.id) as { count: number }).count, 3);
  });

  test('a workflow step snapshots its caller’s effective permissions after the proposing turn ends and can still ask the user', (t) => {
    const cloud = process.env.MICHI_CLOUD;
    process.env.MICHI_CLOUD = '1';
    t.after(() => { if (cloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = cloud; });
    const runs = repo();
    getDb().exec(`INSERT INTO nodes (id, workspace_id, kind, status, minimized, spawned_by_agent, created_at)
      VALUES ('script-caller', 'ws-a', 'chat', 'idle', 0, 0, 1);
      INSERT INTO messages (id, node_id, role, content, seq, created_at) VALUES ('reply', 'script-caller', 'assistant', '', 0, 1);
      INSERT INTO turns (turn_id, node_id, assistant_message_id, status, started_at, updated_at)
      VALUES ('turn', 'script-caller', 'reply', 'completed', 1, 1);
      INSERT INTO multi_model_runs (id, native_id, owner_user_id, workspace_id, caller_node_id, caller_turn_id, status, plan_json, state_json, created_at, updated_at)
      VALUES ('script-1', 'script-native', 'owner-a', 'ws-a', 'script-caller', 'turn', 'running', '{}', '{}', 1, 1)`);
    writeNodePermissionMode('script-caller', 'ask', 'owner-a', false, true);
    writeChatPermissionSettings({ global: true, mode: 'trust' }, 'owner-a');
    const input = { ...createInput('child'), invocationMode: AgentRunInvocationMode.Delegated,
      parentNodeId: 'script-caller', parentTurnId: 'turn', parentMessageId: 'reply', workflow: { runId: 'script-1', effectKey: 'step-1' } };
    const run = runs.createRun(input);
    writeChatPermissionSettings({ global: false, mode: 'trust' }, 'owner-a');
    assert.deepEqual(runs.getInheritedPermissions('owner-a', runs.createRun(input).id), { mode: 'trust', grants: [], guard: 'none' });
    const next = runs.createRun({ ...input, operationId: 'next', workflow: { ...input.workflow, effectKey: 'step-2' } });
    assert.deepEqual(runs.getInheritedPermissions('owner-a', next.id), { mode: 'ask', approveForMe: true, grants: [], guard: 'none' });
    runs.claimRun('owner-a', run.id, 'worker', 'lease', 5000, 0);
    runs.appendEventAndProject('owner-a', run.id, 1, { type: AgentRunEventType.RunStatusChanged,
      payload: { version: 1, from: 'preparing', to: 'running' } }, { status: AgentRunStatus.Running });
    const interactions = new AgentRunInteractions(runs, new AgentRunEventBus());
    const request = interactions.request('owner-a', run.id, null, 'permission', { tool: 'write' }, 'ask', 'lease');
    assert.equal(request?.status, 'pending');
    assert.equal(runs.getRun('owner-a', run.id)?.waitingReason, AgentRunWaitingReason.Permission);
  });

  test('a Run no handle owns is cancelled with its Attempt and open question, and one with a live lease is left to its owner', () => {
    const runs = repo();
    const created = runs.createRun(createInput());
    runs.claimRun('owner-a', created.id, 'worker-a', 'lease-a', 5000, 0);
    const attempt = runs.createAttempt({ operationId: 'attempt-op', ownerUserId: 'owner-a', runId: created.id,
      profileIndex: 0, runtimeProfile: effectiveDefinition.runtimeProfile, recoveryEnvelope: null });
    runs.appendEventAndProject('owner-a', created.id, 1, {
      type: AgentRunEventType.RunStatusChanged, attemptId: attempt.id,
      payload: { version: 1, from: AgentRunStatus.Preparing, to: AgentRunStatus.Running },
    }, { status: AgentRunStatus.Running });
    const interaction = runs.createInteraction('owner-a', created.id, attempt.id, 'permission', { tool: 'bash' }, 'ask-1');
    runs.appendEventAndProject('owner-a', created.id, 2, {
      type: AgentRunEventType.InteractionRequested, attemptId: attempt.id,
      payload: { version: 1, interactionId: interaction.id, kind: 'permission' },
    }, { status: AgentRunStatus.Waiting, waitingReason: AgentRunWaitingReason.Permission });

    assert.equal(runs.cancelRunWithoutHandle('owner-a', created.id, 'stop'), null, 'lease-a has not expired');
    assert.equal(runs.getRun('owner-a', created.id)?.status, AgentRunStatus.Waiting);

    now = 6000;
    assert.equal(runs.cancelRunWithoutHandle('owner-b', created.id, 'stop'), null, 'another owner cannot cancel it');
    assert.equal(runs.getRun('owner-a', created.id)?.status, AgentRunStatus.Waiting);
    const event = runs.cancelRunWithoutHandle('owner-a', created.id, 'stop');
    assert.deepEqual(event?.payload, { version: 1, from: AgentRunStatus.Waiting, to: AgentRunStatus.Cancelled });
    const run = runs.getRun('owner-a', created.id)!;
    assert.deepEqual({ status: run.status, waitingReason: run.waitingReason, seq: run.latestEventSeq },
      { status: AgentRunStatus.Cancelled, waitingReason: null, seq: 4 });
    assert.equal(runs.listAttempts('owner-a', created.id)[0].status, 'cancelled');
    assert.equal(runs.listInteractions('owner-a', created.id)[0].status, 'cancelled');
    const lease = getDb().prepare('SELECT lease_token FROM agent_runs WHERE id = ?').get(created.id) as { lease_token: string | null };
    assert.equal(lease.lease_token, null);
    assert.equal(runs.cancelRunWithoutHandle('owner-a', created.id, 'again'), null, 'a terminal Run is left as it is');
  });

  test('legacy public session metadata reads as the Attempt id without rewriting native recovery metadata', () => {
    const runs = repo();
    const run = runs.createRun(createInput());
    const attempt = runs.createAttempt({ operationId: 'attempt-op', ownerUserId: 'owner-a',
      runId: run.id, profileIndex: 0, runtimeProfile: effectiveDefinition.runtimeProfile, recoveryEnvelope: null });
    const token = JSON.stringify({ nativeSessionId: 'opaque-private-session', cursor: 7 });
    getDb().prepare('UPDATE agent_run_attempts SET public_session_id = ?, native_resume_token = ? WHERE id = ?')
      .run('operation-legacy', token, attempt.id);

    assert.equal(runs.listAttempts('owner-a', run.id)[0].publicSessionId, attempt.id);
    assert.deepEqual(runs.listAttempts('owner-b', run.id), []);
    assert.deepEqual(runs.getLatestAttemptRecovery('owner-a', run.id)?.nativeResumeToken, JSON.parse(token));
    const stored = getDb().prepare('SELECT public_session_id, native_resume_token FROM agent_run_attempts WHERE id = ?')
      .get(attempt.id) as { public_session_id: string; native_resume_token: string };
    assert.deepEqual({ ...stored }, { public_session_id: 'operation-legacy', native_resume_token: token });
  });

  test('real coordinator, repository and executor share one public Attempt identity for runtime effects and release', async () => {
    const runs = repo();
    const input = createInput();
    // Started from its persisted record alone, as after a restart: the access it recorded reaches the runtime.
    const run = runs.createRun({ ...input, executionEnvironment: { ...input.executionEnvironment, access: 'read_write' } });
    const effectPath = path.join(tmpDir, 'attempt-effect.txt');
    const releases: Array<[string, RuntimeSessionOwner | undefined]> = [];
    const options: NewAgentSessionOptions[] = [];
    const nativeResumeToken = { nativeSessionId: 'private-native-session', cursor: 1 };
    const runtime: AgentRuntime = {
      descriptor: UNKNOWN_RUNTIME_DESCRIPTOR,
      id: 'pi', label: 'isolated test runtime',
      capabilities: { modes: false, permissions: true, models: true, providerModels: false,
        reasoning: true, supportedReasoningLevels: [], apiKeys: false, warmSessions: false, saveContext: false,
        spawnBranches: false, nativeResume: false },
      async warm() {}, async shutdown() {},
      async newSession(input) {
        options.push(input);
        const owner = input.owner!;
        const michi = hostOwner(owner);
        assert.equal(michi.kind, 'agent_run');
        if (michi.kind !== 'agent_run') throw new Error('expected Agent Run owner');
        assert.equal(input.sessionId, michi.attemptId);
        assert.equal(michi.runId, run.id);
        assert.equal(input.ownerUserId, 'owner-a');
        assert.equal(input.workspaceId, 'ws-a');
        const tools = (input.toolProfile as RunWorkerToolProfile).runWorkerTools;
        return {
          id: input.sessionId!, owner, runtimeId: 'pi', runtimeProfileHash: input.profileHash,
          nativeSessionId: 'private-native-session', getNativeResumeToken: () => nativeResumeToken,
          getHistory: () => [], getPendingAssistant: () => undefined, async cancel() {},
          async *send(): AsyncGenerator<NormalizedEvent, void, unknown> {
            const bundle = { version: 1, status: 'completed', source: 'submitted',
              handoff: { conclusion: 'Created effect', artifactsOrChanges: 'attempt-effect.txt', unresolvedIssues: '' },
              artifacts: [{ id: 'effect', name: 'attempt-effect.txt', kind: 'file', uri: effectPath, sha256: null, size: null }],
              resourceMutations: [], externalActions: [] };
            assert.throws(() => tools.submitAgentResult(runOwner(run.id, 'operation-wrong-owner'), bundle), /owner does not match/);
            fs.writeFileSync(effectPath, michi.attemptId);
            tools.submitAgentResult(owner, bundle);
            yield { kind: 'chunk', text: 'Created effect' };
            yield { kind: 'turn_end', stopReason: 'end_turn' };
          },
        };
      },
      releaseSession(id, owner) { releases.push([id, owner]); },
    };
    const coordinator = new AgentRunCoordinator({
      repository: runs, definitions: { get: () => null },
      capabilities: { assertRuntimeReady() {}, resolve: () => ({ version: 1, entries: [] }) },
      contexts: { snapshot: async ({ manifest }) => manifest, cleanup: async () => {} },
      environments: { async prepare() { throw new Error('existing Run uses its persisted environment'); } },
      executor: new RuntimeRunExecutor({ resolveRuntime: () => runtime, adapters: [new PiRunAdapter()] }),
      workspaces: { resolve: () => ({ cwd: tmpDir, permissionPolicy: effectiveDefinition.permissionPolicy }) },
      notifier: { notify: async () => {} }, parentSink: { deliver: async () => 'delivered' },
      resourceCleaner: { cleanup: async () => {} }, instanceId: 'identity-test',
      platformPermissionPolicy: effectiveDefinition.permissionPolicy, maxRunTtlMs: 60_000,
      clock: { now: () => now, setTimeout: () => null, clearTimeout() {} },
      nextId: (kind) => `${kind}-${ids[kind] = (ids[kind] ?? 0) + 1}`,
    });

    assert.equal(await coordinator.start('owner-b', run.id), null);
    assert.equal(options.length, 0);
    assert.equal(fs.existsSync(effectPath), false);
    const completed = await coordinator.start('owner-a', run.id);
    const [attempt] = runs.listAttempts('owner-a', run.id);
    const owner: RuntimeSessionOwner = runOwner(run.id, attempt.id);
    assert.equal(completed?.status, AgentRunStatus.Completed);
    assert.equal(attempt.publicSessionId, attempt.id);
    assert.equal((getDb().prepare('SELECT public_session_id FROM agent_run_attempts WHERE id = ?')
      .get(attempt.id) as { public_session_id: string }).public_session_id, attempt.id);
    assert.equal(options.length, 1);
    assert.equal(options[0].sessionId, attempt.publicSessionId);
    assert.equal(options[0].workspaceAccess, 'read_write');
    assert.deepEqual(options[0].owner, owner);
    assert.deepEqual(releases, [[attempt.publicSessionId, owner]]);
    assert.equal(fs.readFileSync(effectPath, 'utf8'), attempt.publicSessionId);
    assert.equal(completed?.resultBundle?.artifacts[0].uri, effectPath);
    assert.deepEqual(runs.getLatestAttemptRecovery('owner-a', run.id)?.nativeResumeToken, nativeResumeToken);
    assert(runs.listEvents('owner-a', run.id).filter((event) => event.attemptId !== null)
      .every((event) => event.attemptId === attempt.publicSessionId));
    assert.deepEqual(runs.listAttempts('owner-b', run.id), []);
  });

  test('a Parent chat\'s wake Watch owes its wake as it fires; only notify and Parent Run deliveries stay in the sweep; a pending wake holds its Runs', () => {
    getDb().exec(`INSERT INTO nodes (id, workspace_id, kind, status, created_at) VALUES ('chat', 'ws-a', 'chat', 'idle', 1);
      INSERT INTO turns (turn_id, node_id, assistant_message_id, status, started_at, updated_at)
        VALUES ('parent-turn', 'chat', 'parent-answer', 'completed', 1, 1);`);
    const runs = repo();
    const member = runs.createRun(createInput('member'));
    const parentRun = runs.createRun(createInput('parent-run'));
    const condition = { version: 1 as const, kind: 'manual' as const };
    const chat = runs.createWatch('owner-a', 'ws-a', [member.id], condition, 'wake',
      { parentRunId: null, parentNodeId: 'chat', parentTurnId: 'parent-turn' }, 'chat');
    const ofRun = runs.createWatch('owner-a', 'ws-a', [member.id], condition, 'wake',
      { parentRunId: parentRun.id, parentNodeId: null, parentTurnId: null }, 'of-run');
    const notify = runs.createWatch('owner-a', 'ws-a', [member.id], condition, 'notify',
      { parentRunId: null, parentNodeId: null, parentTurnId: null }, 'notify');
    // Only the Parent chat's wake Watch is one a wait in that chat can withdraw; active or fired, for its owner only.
    assert.deepEqual(runs.listWakeWatchesForRun('owner-a', member.id).map((watch) => watch.id), [chat.id]);
    assert.deepEqual(runs.listWakeWatchesForRun('owner-b', member.id), []);
    assert.deepEqual(runs.fireWatch('owner-a', chat.id), { fired: true, wakeId: chat.requestedTurnId });
    assert.deepEqual(runs.listWakeWatchesForRun('owner-a', member.id).map((watch) => watch.status), ['fired']);
    assert.deepEqual(runs.fireWatch('owner-a', ofRun.id), { fired: true, wakeId: null });
    assert.deepEqual(runs.fireWatch('owner-a', notify.id), { fired: true, wakeId: null });
    const wake = getDb().prepare('SELECT * FROM wakes WHERE id = ?').get(chat.requestedTurnId) as Record<string, unknown>;
    assert.deepEqual([wake.source_kind, wake.source_ref, wake.target_node_id, wake.caller_turn_id, wake.owner_user_id, wake.state],
      ['run_end', chat.id, 'chat', 'parent-turn', 'owner-a', 'pending']);
    assert.deepEqual(runs.listFiredWatchesPendingDelivery().map((watch) => watch.id).sort(), [ofRun.id, notify.id].sort());

    // Ended Runs past their TTL: the one a pending wake will render is not a TTL candidate, though listRuns still has it.
    getDb().prepare("UPDATE agent_runs SET status = 'completed', expires_at = 5, completed_at = 2").run();
    assert.equal(runs.runHeldByPendingWake(member.id), true);
    assert.deepEqual(pruneAgentRunEvents(604_800_002), { changed: 1, more: false });
    assert.ok(runs.listEvents('owner-a', member.id).length);
    assert.deepEqual(runs.listTtlCandidates('owner-a', 'ws-a', 10).map((run) => run.id), [parentRun.id]);
    assert.ok(runs.listRuns('owner-a', { version: 1, workspaceId: 'ws-a' }).some((run) => run.id === member.id));
    getDb().prepare(`INSERT INTO turns (turn_id, node_id, assistant_message_id, status, started_at, updated_at)
      VALUES (?, 'chat', 'wake-answer', 'active', 1, 1)`).run(chat.requestedTurnId);
    assert.equal(runs.runHeldByPendingWake(member.id), false, 'a begun wake no longer needs the Run');
    assert.deepEqual(runs.listTtlCandidates('owner-a', 'ws-a', 10).map((run) => run.id).sort(), [member.id, parentRun.id].sort());
  });

  test('a Watch keeps its Runs in the order they were delegated, also within one millisecond', () => {
    getDb().exec(`INSERT INTO nodes (id, workspace_id, kind, status, minimized, spawned_by_agent, created_at)
      VALUES ('chat', 'ws-a', 'chat', 'idle', 0, 0, 1);
      INSERT INTO messages (id, node_id, role, content, seq, created_at) VALUES ('reply', 'chat', 'assistant', '', 0, 1);
      INSERT INTO turns (turn_id, node_id, assistant_message_id, status, last_seq, started_at, updated_at)
      VALUES ('turn', 'chat', 'reply', 'active', 0, 1, 1)`);
    // One clock reading for all, and ids that sort against the order they are made in, as random ones can.
    let made = 9;
    const runs = new AgentRunsRepository({ now: () => 1000, createId: (kind) => `${kind}-${made--}` });
    const delegated = ['first', 'second', 'third'].map((operationId) => runs.createRun({ ...createInput(operationId),
      invocationMode: AgentRunInvocationMode.Delegated, completionMode: AgentRunCompletionMode.Wait,
      parentNodeId: 'chat', parentTurnId: 'turn', parentMessageId: 'reply' }).id);
    assert.deepEqual([...delegated].sort(), [...delegated].reverse());

    assert.deepEqual(runs.listActiveWaitRunsForParentTurn('chat', 'turn').map((run) => run.id), delegated);
    const parent = { parentRunId: null, parentNodeId: 'chat', parentTurnId: 'turn' };
    const together = runs.createWatch('owner-a', 'ws-a', delegated, { version: 1, kind: 'all' }, 'wake', parent, 'together');
    assert.deepEqual(runs.getWatch('owner-a', together.id)?.runIds, delegated);
    const oneByOne = runs.createWatch('owner-a', 'ws-a', [delegated[0]], { version: 1, kind: 'all' }, 'wake', parent, 'one-by-one');
    for (const id of delegated.slice(1)) runs.addWatchMembers('owner-a', oneByOne.id, [id]);
    assert.deepEqual(runs.getWatch('owner-a', oneByOne.id)?.runIds, delegated);

    getDb().exec("UPDATE turns SET status = 'completed', completed_at = 2 WHERE turn_id = 'turn'");
    assert.deepEqual(runs.listWaitRunsLeftBehindEndedTurns().map((run) => run.id), delegated);
  });

  test('interactions and Watches are durable, unique, owner-scoped, and fire once', () => {
    const runs = repo();
    const created = runs.createRun(createInput());
    const sibling = runs.createRun(createInput('spawn-2'));
    const interaction = runs.createInteraction('owner-a', created.id, null, 'permission', { tool: 'bash' }, 'interaction-op');
    const resolved = runs.resolveInteraction('owner-a', interaction.id, 'resolved', { allow: true }, 'resolve-op');
    assert.equal(resolved?.status, 'resolved');
    assert.equal(runs.resolveInteraction('owner-b', interaction.id, 'resolved', {}, 'wrong-owner'), null);

    const watch = runs.createWatch('owner-a', 'ws-a', [created.id, created.id],
      { version: 1, kind: 'all' }, 'notify',
      { parentRunId: null, parentNodeId: null, parentTurnId: null }, 'watch-op');
    assert.deepEqual(watch.runIds, [created.id]);
    assert.equal(runs.addWatchMembers('owner-a', watch.id, [created.id]), 0);
    assert.deepEqual(runs.updateWatch('owner-a', watch.id, [sibling.id], { version: 1, kind: 'quorum', count: 2 })?.runIds, [created.id, sibling.id]);
    assert.throws(() => runs.updateWatch('owner-a', watch.id, ['missing-run']), /watch Run not found/);
    assert.deepEqual(runs.getWatch('owner-a', watch.id)?.runIds, [created.id, sibling.id]);
    assert.deepEqual(runs.fireWatch('owner-a', watch.id), { fired: true, wakeId: null }, 'a notify Watch owes no wake');
    assert.deepEqual(runs.fireWatch('owner-a', watch.id), { fired: false, wakeId: null });
    assert.equal(runs.deleteRun('owner-a', created.id), true);
    assert.equal(runs.deleteRun('owner-a', sibling.id), true);
    assert.deepEqual(runs.getWatch('owner-a', watch.id)?.runIds, []);
  });

  test('a Watch is replayed only to its own owner, whatever the key order', () => {
    const runs = repo();
    const created = runs.createRun(createInput());
    const parent = { parentRunId: null, parentNodeId: null, parentTurnId: null };
    const watch = runs.createWatch('owner-a', 'ws-a', [created.id], { version: 1, kind: 'all' }, 'notify', parent, 'watch-op');
    assert.deepEqual(runs.createWatch('owner-a', 'ws-a', [created.id], { kind: 'all', version: 1 }, 'notify',
      { parentTurnId: null, parentNodeId: null, parentRunId: null }, 'watch-op'), watch);
    assert.throws(() => runs.createWatch('owner-b', 'ws-a', [created.id], { version: 1, kind: 'all' }, 'notify', parent, 'watch-op'),
      /workspace not found/);
  });

  test('a member Run identifies only its active Watches and their owner', () => {
    const runs = repo();
    const member = runs.createRun(createInput('member'));
    const sibling = runs.createRun(createInput('sibling'));
    const other = runs.createRun({ ...createInput('other'), ownerUserId: 'owner-b', workspaceId: 'ws-b' });
    const watch = (run: typeof member, operationId: string) => runs.createWatch(run.ownerUserId, run.workspaceId, [run.id],
      { version: 1, kind: 'all' }, 'notify', { parentRunId: null, parentNodeId: null, parentTurnId: null }, operationId);
    const single = watch(member, 'single');
    const shared = watch(sibling, 'shared');
    runs.addWatchMembers(member.ownerUserId, shared.id, [member.id]);
    const fired = watch(member, 'fired');
    runs.fireWatch(member.ownerUserId, fired.id);
    const unrelated = watch(other, 'unrelated');

    const members = (runId: string) => runs.listActiveWatchesForRun(runId).map(({ id, ownerUserId }) => [id, ownerUserId]).sort();
    assert.deepEqual(members(member.id), [[single.id, 'owner-a'], [shared.id, 'owner-a']].sort());
    assert.deepEqual(members(sibling.id), [[shared.id, 'owner-a']]);
    assert.deepEqual(members(other.id), [[unrelated.id, 'owner-b']]);
    assert.deepEqual(members('missing'), []);
  });

  test('startup recovery discovery pages active and fired Watches with pending delivery across owners', () => {
    const runs = repo();
    const activeRun = runs.createRun(createInput('active-run'));
    const pendingRun = runs.createRun(createInput('pending-run'));
    const deliveredRun = runs.createRun(createInput('delivered-run'));
    const ownerBRun = runs.createRun({ ...createInput('owner-b-run'), ownerUserId: 'owner-b', workspaceId: 'ws-b' });
    const active = runs.createWatch('owner-a', 'ws-a', [activeRun.id], { version: 1, kind: 'deadline', at: 10 }, 'notify',
      { parentRunId: null, parentNodeId: null, parentTurnId: null }, 'active-watch');
    const pending = runs.createWatch('owner-a', 'ws-a', [pendingRun.id], { version: 1, kind: 'all' }, 'wake',
      { parentRunId: pendingRun.id, parentNodeId: null, parentTurnId: null }, 'pending-watch');
    const delivered = runs.createWatch('owner-a', 'ws-a', [deliveredRun.id], { version: 1, kind: 'all' }, 'wake',
      { parentRunId: deliveredRun.id, parentNodeId: null, parentTurnId: null }, 'delivered-watch');
    const ownerB = runs.createWatch('owner-b', 'ws-b', [ownerBRun.id], { version: 1, kind: 'manual' }, 'notify',
      { parentRunId: null, parentNodeId: null, parentTurnId: null }, 'owner-b-watch');
    runs.fireWatch('owner-a', pending.id);
    runs.fireWatch('owner-a', delivered.id);
    runs.markWatchDelivery('owner-a', delivered.id, 'delivered');
    runs.deleteRun('owner-a', activeRun.id);

    const firstActivePage = runs.listActiveWatchesForRecovery(null, 1);
    const secondActivePage = runs.listActiveWatchesForRecovery(firstActivePage[0].id, 10);
    assert.deepEqual([...firstActivePage, ...secondActivePage].map((watch) => watch.id), [active.id, ownerB.id]);
    assert.deepEqual(firstActivePage[0].runIds, [], 'historical empty membership remains discoverable for an inert audit');
    assert.deepEqual(runs.listFiredWatchesPendingDelivery().map((watch) => watch.id), [pending.id]);
    assert.equal(runs.listFiredWatchesPendingDelivery()[0].ownerUserId, 'owner-a');
  });

  test('prunes terminal events at seven days in bounded pages, preserving results across backup', () => {
    const runs = repo();
    const manual = runs.createRun(createInput('manual'));
    const attempt = runs.createAttempt({ ownerUserId: 'owner-a', runId: manual.id, operationId: 'attempt',
      profileIndex: 0, runtimeProfile: effectiveDefinition.runtimeProfile, recoveryEnvelope: null });
    const child = runs.createRun({ ...createInput('child'), invocationMode: AgentRunInvocationMode.Delegated,
      parentRunId: manual.id, parentAttemptId: attempt.id });
    const active = runs.createRun(createInput('active'));
    const bundle = { version: 1, source: 'submitted', status: 'completed', handoff: { conclusion: 'Kept result',
      artifactsOrChanges: '', unresolvedIssues: '' }, artifacts: [], externalActions: [], resourceMutations: [] };
    getDb().prepare("UPDATE agent_runs SET status='completed', completed_at=2000, result_bundle=? WHERE id IN (?, ?)")
      .run(JSON.stringify(bundle), manual.id, child.id);
    const due = 604_802_000;
    assert.deepEqual(pruneAgentRunEvents(due - 1), { changed: 0, more: false });
    assert.deepEqual(pruneAgentRunEvents(due, 1), { changed: 1, more: true });
    assert.deepEqual(pruneAgentRunEvents(due, 1), { changed: 1, more: false });
    assert.deepEqual(pruneAgentRunEvents(due), { changed: 0, more: false });
    assert.ok(runs.listEvents('owner-a', active.id).length);
    for (const id of [manual.id, child.id]) {
      const kept = runs.getRun('owner-a', id)!;
      assert.equal(kept.eventsClearedAt, due);
      assert.deepEqual(kept.resultBundle, bundle);
      assert.deepEqual(runs.listEvents('owner-a', id), []);
      assert.deepEqual(readRunEventsThrough(runs, 'owner-a', kept.id, kept.latestEventSeq), []);
    }
    const fragment = exportAgentRunBackup('owner-a', 'ws-a');
    const imported = importAgentRunBackup({ ownerUserId: 'owner-b', workspaceIdMap: new Map([['ws-a', 'ws-b']]), fragment });
    const restored = runs.getRun('owner-b', imported.runIds.get(manual.id)!)!;
    assert.equal(restored.eventsClearedAt, due);
    assert.equal(restored.latestEventSeq, manual.latestEventSeq);
    assert.deepEqual(restored.resultBundle, bundle);
    assert.deepEqual(runs.listEvents('owner-b', restored.id), []);
  });

  test('a Run with many events is marked cleared at once, and its events go a bounded number per call', () => {
    const runs = repo();
    const big = runs.createRun(createInput('big'));
    const small = runs.createRun(createInput('small'));
    getDb().prepare("UPDATE agent_runs SET status='completed', completed_at=2000 WHERE id IN (?, ?)").run(big.id, small.id);
    getDb().prepare("UPDATE agent_runs SET completed_at=3000 WHERE id = ?").run(small.id);
    const insert = getDb().prepare("INSERT INTO agent_run_events (run_id, seq, attempt_id, type, payload, created_at) VALUES (?, ?, NULL, 'note', '{}', 1)");
    const first = (id: string) => (getDb().prepare('SELECT COALESCE(MAX(seq), -1) + 1 AS seq FROM agent_run_events WHERE run_id = ?').get(id) as { seq: number }).seq;
    for (let i = 0, seq = first(big.id); i < 5; i += 1) insert.run(big.id, seq + i);
    const left = (id: string) => (getDb().prepare('SELECT count(*) AS n FROM agent_run_events WHERE run_id = ?').get(id) as { n: number }).n;
    const bigEvents = left(big.id);
    assert.ok(bigEvents > 4);
    const due = 604_803_000;

    assert.deepEqual(pruneAgentRunEvents(due, 10, 4), { changed: 1, more: true });
    assert.equal(runs.getRun('owner-a', big.id)!.eventsClearedAt, due, 'cleared before its last events go');
    assert.equal(left(big.id), bigEvents - 4);
    assert.equal(runs.getRun('owner-a', small.id)!.eventsClearedAt, undefined, 'the next Run waits for the first to finish');
    const total = () => left(big.id) + left(small.id);
    for (let more = true; more;) {
      const before = total();
      more = pruneAgentRunEvents(due, 10, 4).more;
      assert.ok(before - total() <= 4, 'one call deletes at most rowLimit events');
    }
    assert.equal(left(big.id), 0);
    assert.equal(left(small.id), 0);
    assert.equal(runs.getRun('owner-a', small.id)!.eventsClearedAt, due);
  });

  test('the event retention candidates are read through their partial index, not every ended Run', (t) => {
    repo();
    const db = getDb();
    const prepare = db.prepare.bind(db);
    const seen: string[] = [];
    t.mock.method(db, 'prepare', (sql: string) => { seen.push(sql); return prepare(sql); });
    pruneAgentRunEvents(604_803_000);
    t.mock.restoreAll();
    const candidates = seen.find((sql) => sql.startsWith('SELECT id FROM agent_runs WHERE events_cleared_at IS NULL'));
    assert.ok(candidates);
    const plan = (prepare(`EXPLAIN QUERY PLAN ${candidates}`).all(1, 1) as Array<{ detail: string }>).map((row) => row.detail).join('\n');
    assert.match(plan, /USING INDEX idx_agent_runs_event_retention/);
  });

  test('a Run outlives its deleted Parent chat: it reads with no Parent and stays a retention candidate', () => {
    getDb().exec(`INSERT INTO nodes (id, workspace_id, kind, status, created_at) VALUES ('chat', 'ws-a', 'chat', 'idle', 1);
      INSERT INTO messages (id, node_id, role, content, seq, created_at) VALUES ('reply', 'chat', 'assistant', '', 0, 1);
      INSERT INTO turns (turn_id, node_id, assistant_message_id, status, last_seq, started_at, updated_at)
        VALUES ('turn', 'chat', 'reply', 'completed', 0, 1, 1)`);
    const runs = repo();
    const worktree = { version: 1 as const, kind: 'git_worktree' as const, cwd: '/tmp/run-wt', sourceWorkspaceId: 'ws-a',
      snapshotHash: HASH, createdAt: 1, baseCommit: 'base' };
    const run = runs.createRun({ ...createInput('orphan'), invocationMode: AgentRunInvocationMode.Delegated,
      parentNodeId: 'chat', parentTurnId: 'turn', parentMessageId: 'reply', parentToolCallId: 'tool', executionEnvironment: worktree, expiresAt: 5 });
    getDb().prepare("UPDATE agent_runs SET status = 'completed', completed_at = 2 WHERE id = ?").run(run.id);
    getDb().prepare("DELETE FROM nodes WHERE id = 'chat'").run();

    const none = { parentRunId: null, parentAttemptId: null, parentNodeId: null, parentTurnId: null, parentMessageId: null, parentToolCallId: null };
    const read = runs.getRun('owner-a', run.id)!;
    assert.deepEqual({ parentRunId: read.parentRunId, parentAttemptId: read.parentAttemptId, parentNodeId: read.parentNodeId,
      parentTurnId: read.parentTurnId, parentMessageId: read.parentMessageId, parentToolCallId: read.parentToolCallId }, none);
    assert.deepEqual(runs.listCheckoutCandidates('owner-a', 'ws-a', 10, null).map((row) => ({ ...row })), [{ id: run.id, cwd: '/tmp/run-wt' }]);
    assert.deepEqual(runs.listTtlCandidates('owner-a', 'ws-a', 10).map((candidate) => candidate.id), [run.id]);
  });

  test('a Run row that does not parse is left out of Run lists, not the whole page', () => {
    const runs = repo();
    const good = runs.createRun(createInput('good'));
    const bad = runs.createRun(createInput('bad'));
    getDb().prepare("UPDATE agent_runs SET status = 'completed', completed_at = 2, expires_at = 5").run();
    getDb().prepare("UPDATE agent_runs SET effective_definition = '{\"version\":1}' WHERE id = ?").run(bad.id);
    const later = runs.createRun(createInput('later'));
    getDb().prepare("UPDATE agent_runs SET status = 'completed', completed_at = 2, expires_at = 5 WHERE id = ?").run(later.id);
    assert.deepEqual(runs.listRuns('owner-a', { version: 1, workspaceId: 'ws-a' }).map((run) => run.id), [good.id, later.id]);
    assert.deepEqual(runs.listTtlCandidates('owner-a', 'ws-a', 10).map((run) => run.id), [good.id, later.id]);
    // A full page still reads on past the row it left out, so paging does not stop early.
    assert.deepEqual(runs.listRuns('owner-a', { version: 1, workspaceId: 'ws-a', limit: 2 }).map((run) => run.id), [good.id, later.id]);
  });

  test('a listed Run is the Run read alone, page by page in id order', () => {
    const runs = repo();
    const ids = ['a', 'b', 'c'].map((op) => runs.createRun({ ...createInput(op), title: `Title ${op}` }).id);
    getDb().prepare(`UPDATE agent_runs SET status = 'completed', completed_at = 2, archived_at = 3, expires_at = 5, events_cleared_at = 4,
      service_tier = '{"requested":"ultrafast","actual":null}' WHERE id = ?`).run(ids[1]);
    const page = (limit: number, cursor?: string) => runs.listRuns('owner-a', { version: 1, workspaceId: 'ws-a', includeArchived: true, limit, cursor });
    const listed = [...page(2), ...page(2, [...ids].sort()[1])];
    assert.deepEqual(listed, [...ids].sort().map((id) => runs.getRun('owner-a', id)));
    const { title, eventsClearedAt, archivedAt, serviceTier } = listed.find((run) => run.id === ids[1])!;
    assert.deepEqual({ title, eventsClearedAt, archivedAt, serviceTier },
      { title: 'Title b', eventsClearedAt: 4, archivedAt: 3, serviceTier: { requested: 'ultrafast', actual: null } });
  });

  test('a lean list leaves out the capabilities a Run resolved to, and nothing else', () => {
    const runs = repo();
    const entry = { kind: 'tool' as const, id: 'read', revision: '1', schemaHash: HASH, contentHash: null, configHash: HASH, publicConfig: {}, credentialBindingIds: [] };
    const run = runs.createRun({ ...createInput('caps'), effectiveDefinition: { ...effectiveDefinition, capabilitySnapshot: { version: 1, entries: [entry] } } });
    const [whole] = runs.listRuns('owner-a', { version: 1, workspaceId: 'ws-a' });
    assert.equal(whole.effectiveDefinition.capabilitySnapshot.entries.length, 1);
    const [lean] = runs.listRuns('owner-a', { version: 1, workspaceId: 'ws-a', lean: true });
    assert.deepEqual(lean, { ...whole, effectiveDefinition: { ...whole.effectiveDefinition, capabilitySnapshot: { version: 1, entries: [] } } });
    assert.deepEqual(runs.getRun('owner-a', run.id), whole);
  });

  test('a list of what changed since a time brings new, changed and cleared Runs, and those just before it', () => {
    now = 1_000_000;
    const runs = repo();
    const [quiet, archived, cleared, recent] = ['quiet', 'archived', 'cleared', 'recent'].map((op) => runs.createRun(createInput(op)).id);
    getDb().prepare("UPDATE agent_runs SET status = 'completed', completed_at = 2, updated_at = 500000").run();
    getDb().prepare('UPDATE agent_runs SET updated_at = ? WHERE id = ?').run(now - 60_000, recent);
    getDb().prepare('UPDATE agent_runs SET updated_at = ? WHERE id = ?').run(now - 60_001, quiet);
    const since = now;
    now += 100_000;
    assert.equal(runs.archiveRun('owner-a', archived), true);
    // As pruneAgentRunEvents marks it: updated_at stays.
    getDb().prepare('UPDATE agent_runs SET events_cleared_at = ? WHERE id = ?').run(now, cleared);
    const created = runs.createRun(createInput('created')).id;
    const listed = (changedSince?: number) => runs.listRuns('owner-a', { version: 1, workspaceId: 'ws-a', includeArchived: true, changedSince })
      .map((run) => run.id).sort();
    assert.deepEqual(listed(since), [archived, cleared, created, recent].sort());
    assert.deepEqual(listed(), [archived, cleared, created, quiet, recent].sort());
    assert.deepEqual(listed(now + 60_001), []);
  });

  test('a Watch row that does not parse is left out of a recovery page, which still reads on past it', () => {
    const runs = repo();
    const member = runs.createRun(createInput('member'));
    const none = { parentRunId: null, parentNodeId: null, parentTurnId: null };
    const [first, bad, last] = ['first', 'bad', 'last'].map((op) =>
      runs.createWatch('owner-a', 'ws-a', [member.id], { version: 1, kind: 'manual' }, 'notify', none, op));
    getDb().prepare("UPDATE agent_run_watches SET condition = '{\"version\":1}' WHERE id = ?").run(bad.id);
    assert.deepEqual(runs.listActiveWatchesForRecovery(null, 2).map((watch) => watch.id), [first.id, last.id]);
  });

  test('bounded search includes archived terminal Runs and TTL candidates without cross-owner leakage', () => {
    const runs = repo();
    const created = runs.createRun({ ...createInput(), expiresAt: 900 });
    getDb().prepare(`UPDATE agent_runs SET status='completed', completed_at=1100, archived_at=1100,
      handoff_search_text='sqlite complete' WHERE id = ?`).run(created.id);
    const hidden = runs.listRuns('owner-a', { version: 1, workspaceId: 'ws-a', q: 'sqlite', includeArchived: false });
    const visible = runs.listRuns('owner-a', { version: 1, workspaceId: 'ws-a', q: 'sqlite', includeArchived: true, limit: 500 });
    assert.equal(hidden.length, 0);
    assert.equal(visible.length, 1);
    assert.equal(runs.listTtlCandidates('owner-a', 'ws-a', 1000).length, 0);
    assert.throws(() => runs.listRuns('owner-b', { version: 1, workspaceId: 'ws-a' }), /workspace not found/);
  });
});
