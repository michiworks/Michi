import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { AgentRunCompletionMode, AgentRunEventType, AgentRunStatus } from 'michi-shared';
import { LOCAL_AGENT_OWNER_ID } from '../src/services/agentOwner';
import { AgentRunsRepository, type CreateAgentRunInput } from '../src/services/agentRunsRepository';
import { closeDb, getDb, initDb, runInTransaction } from '../src/services/db';
import { log } from '../src/services/logger';
import { SqliteMultiModelStore } from '../src/services/multiModel/store';
import { syncRunHeader } from '../src/services/runs/runDualWrite';
import { subscribeRunChanges, type RunChange } from '../src/services/runs/runEvents';
import { importRunHeaders } from '../src/services/runs/runImporter';
import { chatBranchRunId, sayStepRunId } from '../src/services/runs/runSources';
import { WorkflowRunHub } from '../src/services/workflowRunHub';
import { SqliteEffectLogStore } from '../src/services/workflows/runner/effects';
import { SqliteScriptRunStore } from '../src/services/workflows/store';

const owner = 'owner';
const scope = { ownerUserId: owner, workspaceId: 'w', callerNodeId: 'caller', callerTurnId: null, callerMessageId: null };
const context = { ...scope, nodeId: scope.callerNodeId };
const timestamps = { createdAt: 10, startedAt: null, endedAt: null };
const oldDir = process.env.MICHI_DATA_DIR;
let dir: string;
beforeEach(() => {
  closeDb();
  dir = mkdtempSync(join(tmpdir(), 'run-dual-write-'));
  process.env.MICHI_DATA_DIR = dir;
  initDb().exec(`
    INSERT INTO workspaces(id, name, owner_user_id, created_at) VALUES ('w', 'Workspace', 'owner', 1);
    INSERT INTO nodes(id, workspace_id) VALUES ('caller', 'w');
  `);
});
afterEach(() => {
  closeDb();
  if (oldDir === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = oldDir;
  rmSync(dir, { recursive: true, force: true });
});

const rows = () => getDb().prepare('SELECT * FROM runs ORDER BY id').all();
function header(id: string) {
  const row = getDb().prepare('SELECT * FROM runs WHERE id = ?').get(id);
  assert.ok(row, id);
  return row;
}

function createAgent(repo: AgentRunsRepository, operationId: string, overrides: Partial<CreateAgentRunInput> = {}) {
  return repo.createRun({
    operationId, ownerUserId: owner, workspaceId: 'w', definitionId: null, definitionRevision: null,
    effectiveDefinition: {
      version: 1, name: 'Worker', description: 'Run a task', instructions: 'Run it',
      runtimeProfile: { version: 1, runtimeId: 'pi' }, fallbackChain: [],
      capabilitySnapshot: { version: 1, entries: [] },
      permissionPolicy: { version: 1, preset: 'research', categories: {}, maxDelegationDepth: 2,
        maxConcurrentRuns: 3, maxWallTimeMs: 1000, maxAttempts: 2 },
      contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true,
        allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 1000 },
    },
    task: operationId, title: operationId, invocationMode: 'manual', completionMode: AgentRunCompletionMode.Detach,
    parentRunId: null, parentAttemptId: null, parentNodeId: null, parentTurnId: null, parentMessageId: null, parentToolCallId: null,
    contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 }, expectedResult: null,
    executionEnvironment: { version: 1, kind: 'shared_workspace', cwd: '/tmp/w', sourceWorkspaceId: 'w',
      snapshotHash: 'a'.repeat(64), createdAt: 1 },
    expiresAt: 500, initialEvent: { type: AgentRunEventType.RunStatusChanged, payload: { version: 1, from: null, to: 'queued' } },
    ...overrides,
  });
}

function insertCompare(id: string, nativeId: string) {
  const store = new SqliteMultiModelStore();
  store.insertRun({
    ...scope, ...timestamps, id, nativeId, askMessageId: null, status: 'proposed',
    plan: { version: 1, title: 'Compare', askPreview: '', reviewRounds: 0, sharedPrompt: '', sharedContext: 'fork',
      threads: [], nextAddedKey: 1, caller: { runtimeId: 'pi', runtimeLabel: 'Pi', modelLabel: 'Default' } },
    state: { version: 1, currentStep: 0, permissionMode: 'ask', approveForMe: false, threads: {}, addenda: [],
      cancelRequested: false, statusDetail: null, synthesis: { status: 'pending', turnId: null, attempt: 0,
        startedAt: null, endedAt: null, summary: null, error: null, messageId: null, totalTokens: null } },
  }, 10);
  return store;
}

test('mixed committed writes match a fresh import column for column', async () => {
  let now = 10;
  const agents = new AgentRunsRepository({ now: () => now });
  const hub = new WorkflowRunHub(undefined, () => now);
  const scripts = new SqliteScriptRunStore();
  scripts.insert({
    ...scope, ...timestamps, id: 'workflow', nativeId: 'script', status: 'proposed',
    plan: { version: 3, kind: 'script', script: '', body: '', meta: { name: 'Workflow', description: '', agents: {}, phases: [] },
      args: {}, planRevision: 1, scriptRevision: 1, roles: {} },
    state: { version: 3, phase: 'proposed', pause: null, log: [], logSeq: 0, currentPhase: null, nestedRoles: {},
      limits: { agents: null, tokens: null, wallMin: null } },
  }, now);
  assert.equal(header('workflow').status, 'proposed');
  const workflow = scripts.get(owner, 'workflow')!;
  for (const phase of ['running', 'paused', 'running'] as const) {
    workflow.status = 'running';
    workflow.state.phase = phase;
    workflow.state.pause = phase === 'paused' ? { reason: 'user', at: now } : null;
    scripts.save(workflow, now);
    const row = header('workflow');
    assert.deepEqual([row.status, row.revision, row.waiting_reason], [phase, workflow.revision, workflow.state.pause?.reason ?? null]);
  }

  const step = createAgent(agents, 'step', { workflow: { runId: workflow.id, effectKey: 'step' } });
  assert.deepEqual([header(step.id).parent_run_id, header(step.id).root_run_id, header(step.id).expires_at], ['workflow', 'workflow', 500]);
  const claim = agents.claimRun(owner, step.id, 'instance', 'lease', 100, step.latestEventSeq)!;
  const attempt = agents.createAttempt({ ownerUserId: owner, operationId: 'attempt', runId: step.id, profileIndex: 0,
    runtimeProfile: { version: 1, runtimeId: 'codex' }, recoveryEnvelope: null });
  assert.deepEqual([header(step.id).revision, header(step.id).active_attempt_id, header(step.id).runtime], [claim.seq + 1, attempt.id, 'codex']);
  assert.ok(agents.heartbeat(owner, step.id, 'lease', 200));
  now++;
  assert.ok(agents.checkpointAttempt(owner, step.id, attempt.id, 'lease', null));
  assert.equal(header(step.id).updated_at, now);
  agents.appendEventAndProject(owner, step.id, claim.seq,
    { type: AgentRunEventType.RunStatusChanged, payload: { version: 1, from: 'preparing', to: 'running' } },
    { status: AgentRunStatus.Running, startedAt: now });
  assert.equal(header(step.id).status, 'running');
  now++;
  assert.ok(agents.releaseLease(owner, step.id, 'lease'));
  assert.equal(header(step.id).updated_at, now);

  // A card can precede its driver. Their unrelated clocks must not strand
  // the header at the history card's much larger revision.
  const card = hub.update(context, 'michi', 'compare', r => ({ ...r, name: 'Card' }))!;
  assert.equal(header(card.id).driver, 'history');
  const compares = insertCompare(card.id, card.nativeId);
  const compare = compares.getRunById(card.id)!;
  assert.deepEqual([header(card.id).driver, header(card.id).status, header(card.id).revision], ['multi_model_v1', 'proposed', 0]);
  for (const status of ['running', 'completed'] as const) {
    compare.status = status;
    compare.startedAt = 20;
    compare.endedAt = status === 'completed' ? 30 : null;
    assert.ok(compares.saveRun(compare, compare.revision, compare.endedAt ?? 20));
    assert.deepEqual([header(card.id).status, header(card.id).revision], [status, compare.revision]);
  }
  assert.equal(compares.saveRun(compare, 0, 999), false);
  hub.update(context, 'michi', 'compare', r => ({ ...r, status: 'paused' }));
  hub.flush();
  assert.equal(header(card.id).status, 'completed');

  const observed = hub.update(context, 'claude', 'observed', r => ({ ...r, name: 'Observed' }))!;
  const finished = hub.update(context, 'claude', 'observed', r => ({ ...r, status: 'completed', endedAt: now }))!;
  assert.deepEqual([header(observed.id).status, header(observed.id).revision], ['completed', finished.revision]);
  const history = hub.update(context, 'michi', 'orphan', r => ({ ...r, name: 'History' }))!;
  assert.equal(header(history.id).status, 'interrupted');
  const removed = createAgent(agents, 'expire');
  assert.ok(agents.cancelRunWithoutHandle(owner, removed.id, 'finished'));
  now++;
  assert.ok(agents.archiveRun(owner, removed.id));
  assert.equal(header(removed.id).updated_at, now);
  assert.ok(agents.deleteRun(owner, removed.id));

  const before = rows();
  const counts = await importRunHeaders(2);
  assert.deepEqual(counts, { written: 0, unchanged: 5, collisions: 0, cycles: 0, missingParents: 0,
    crossScopeParents: 0, invalidScope: 0, invalidHeaders: 0, sourceChanged: 0,
    parity: { agent_run: { source: 1, imported: 1 }, multi_model_v1: { source: 1, imported: 1 },
      workflow_v3: { source: 1, imported: 1 }, observed_hub: { source: 1, imported: 1 }, history: { source: 1, imported: 1 },
      chat_branch: { source: 0, imported: 0 } } });
  assert.deepEqual(rows(), before);
  getDb().exec('DELETE FROM runs');
  assert.equal((await importRunHeaders()).written, 5);
  assert.deepEqual(rows(), before);
});

test('deleting an agent re-roots children and grandchildren without advancing their event sequence', async () => {
  const agents = new AgentRunsRepository({ now: () => 10 });
  const parent = createAgent(agents, 'parent');
  function childOf(id: string, name: string) {
    const attempt = agents.createAttempt({ ownerUserId: owner, runId: id, operationId: `attempt-${id}`, profileIndex: 0,
      runtimeProfile: { version: 1, runtimeId: 'pi' }, recoveryEnvelope: null });
    if (id === parent.id) getDb().exec('DELETE FROM runs'); // A pre-wave parent whose boot import has not reached it yet.
    return createAgent(agents, name, { invocationMode: 'delegated', parentRunId: id, parentAttemptId: attempt.id });
  }
  const child = childOf(parent.id, 'child');
  const grandchild = childOf(child.id, 'grandchild');
  assert.equal(header(grandchild.id).root_run_id, parent.id);
  assert.ok(agents.deleteRun(owner, parent.id));
  assert.deepEqual([header(child.id).parent_run_id, header(child.id).parent_attempt_id, header(child.id).root_run_id], [null, null, child.id]);
  assert.deepEqual([header(grandchild.id).parent_run_id, header(grandchild.id).root_run_id], [child.id, child.id]);
  assert.equal((await importRunHeaders()).written, 0);
});

test('reconciles node cascades including the surviving Michi card and observed caller at the same revision', async () => {
  const hub = new WorkflowRunHub(undefined, () => 10);
  const card = hub.update(context, 'michi', 'compare', r => ({ ...r, name: 'Compare history' }))!;
  insertCompare(card.id, card.nativeId);
  insertCompare('gone', 'no-card');
  const observed = hub.update(context, 'kiro', 'kiro', r => ({ ...r, name: 'Kiro' }))!;
  getDb().exec("DELETE FROM nodes WHERE id = 'caller'");
  await importRunHeaders();
  assert.equal(rows().length, 2);
  assert.deepEqual([header(card.id).driver, header(card.id).status, header(card.id).node_id], ['history', 'interrupted', null]);
  assert.deepEqual([header(observed.id).driver, header(observed.id).caller_node_id, header(observed.id).revision],
    ['observed_hub', null, observed.revision]);
  assert.equal((await importRunHeaders()).written, 0);
});

test('a failing header rolls back its partial changes, logs once, and commits the legacy write', async t => {
  const warns = t.mock.method(log, 'warn', () => {});
  const store = insertCompare('compare', 'mm');
  const before = rows();
  getDb().exec(`CREATE TEMP TRIGGER fail_header AFTER UPDATE ON runs
    BEGIN SELECT RAISE(FAIL, 'header failed after update'); END`);
  const run = store.getRun(owner, 'compare')!;
  run.status = 'running';
  assert.equal(store.saveRun(run, 0, 20), true);
  assert.equal(store.getRun(owner, run.id)?.revision, 1);
  assert.equal(store.getRun(owner, run.id)?.status, 'running');
  assert.deepEqual(rows(), before);
  assert.equal(warns.mock.callCount(), 1);
  assert.match(String(warns.mock.calls[0].arguments[2]?.error), /header failed after update/);
  getDb().exec('DROP TRIGGER fail_header');
  assert.equal((await importRunHeaders()).written, 1);
  assert.equal(header('compare').status, 'running');

  assert.throws(() => runInTransaction(() => {
    insertCompare('rolled-back', 'mm-rollback');
    assert.equal(header('rolled-back').status, 'proposed');
    throw new Error('outer rollback');
  }), /outer rollback/);
  assert.equal(store.getRunById('rolled-back'), null);
  assert.equal(rows().length, 1);
});

test('Runs called from a branch chat join its thread Run whichever header comes first, and a fresh import matches', async t => {
  // The desktop owner: a spawned chat's header is the local user's.
  const local = { ...scope, ownerUserId: LOCAL_AGENT_OWNER_ID };
  let now = 25;
  const agents = new AgentRunsRepository({ now: () => now });
  const scripts = new SqliteScriptRunStore();
  scripts.insert({
    ...local, ...timestamps, id: 'workflow', nativeId: 'script', status: 'running',
    plan: { version: 3, kind: 'script', script: '', body: '', meta: { name: 'Workflow', description: '', agents: {}, phases: [] },
      args: {}, planRevision: 1, scriptRevision: 1, roles: {} },
    state: { version: 3, phase: 'running', pause: null, log: [], logSeq: 0, currentPhase: null, nestedRoles: {},
      limits: { agents: null, tokens: null, wallMin: null } },
  }, 10);
  getDb().exec(`INSERT INTO nodes(id, workspace_id, parent_node_id, multi_model_run_id, title, created_at)
      VALUES ('say-node', 'w', 'caller', 'workflow', 'writer', 15);
    INSERT INTO nodes(id, workspace_id, parent_node_id, spawned_by_agent, created_at)
      VALUES ('spawned', 'w', 'say-node', 1, 26), ('unsynced', 'w', 'caller', 1, 26);
    INSERT INTO messages(id, node_id, role, seq) SELECT 'm-' || id, id, 'assistant', 0 FROM nodes WHERE id <> 'caller';
    INSERT INTO turns(turn_id, node_id, assistant_message_id, status, started_at, updated_at)
      SELECT 't-' || id, id, 'm-' || id, 'active', 26, 26 FROM nodes WHERE id <> 'caller'`);
  const key = 'say|writer|1|0';
  const step = sayStepRunId('workflow', key);
  new SqliteEffectLogStore().insert({ runId: 'workflow', seq: -1, key, kind: 'say', role: 'writer', phase: null, nodeId: 'card',
    parentNodeId: null, status: 'running', agentRunId: null, threadNodeId: null, turnId: null, input: {}, view: null, error: null,
    usage: null, startedAt: 20, endedAt: null });
  syncRunHeader(step);
  const tree = (id: string) => [header(id).parent_run_id, header(id).root_run_id];
  const create = (name: string, parentNodeId: string) =>
    createAgent(agents, name, {
      ownerUserId: LOCAL_AGENT_OWNER_ID, invocationMode: 'delegated',
      parentNodeId, parentTurnId: `t-${parentNodeId}`, parentMessageId: `m-${parentNodeId}`,
    }).id;

  // Before the step names its branch, the branch chat's calls are roots.
  const early = create('early', 'say-node');
  syncRunHeader(chatBranchRunId('spawned'));
  now = 27;
  const inSpawned = create('in-spawned', 'spawned');
  assert.deepEqual([tree(early), tree(chatBranchRunId('spawned')), tree(inSpawned)],
    [[null, early], [null, chatBranchRunId('spawned')], [chatBranchRunId('spawned'), chatBranchRunId('spawned')]]);
  // A spawned chat whose own header never came: the call's projection writes it first.
  const inUnsynced = create('in-unsynced', 'unsynced');
  assert.deepEqual([tree(inUnsynced), tree(chatBranchRunId('unsynced'))],
    [[chatBranchRunId('unsynced'), chatBranchRunId('unsynced')], [null, chatBranchRunId('unsynced')]]);

  // The step's progress names the branch: everything called from it joins, down to the spawned chat's own call.
  getDb().prepare('UPDATE workflow_effects SET thread_node_id = ? WHERE run_id = ? AND key = ?').run('say-node', 'workflow', key);
  const seen: RunChange[] = [];
  t.after(subscribeRunChanges(change => seen.push(change)));
  runInTransaction(() => {
    // Refresh the step through its workflow, then sync it directly in the same transaction.
    syncRunHeader('workflow');
    syncRunHeader(step);
    assert.deepEqual(seen, []);
  });
  assert.deepEqual(seen.map(change => change.runId).sort(), [step, 'workflow', early, chatBranchRunId('spawned'), inSpawned].sort());
  assert.equal(header(step).node_id, 'say-node');
  assert.deepEqual([tree(early), tree(chatBranchRunId('spawned')), tree(inSpawned)],
    [[step, 'workflow'], [step, 'workflow'], [chatBranchRunId('spawned'), 'workflow']]);

  const before = rows();
  const counts = await importRunHeaders();
  assert.deepEqual([counts.written, counts.unchanged], [0, before.length]);
  getDb().exec('DELETE FROM runs');
  assert.equal((await importRunHeaders()).written, before.length);
  assert.deepEqual(rows(), before);
});

test('thread children follow their writers, a fresh import matches them, and a failing child never undoes its run', async t => {
  // Compare v1: each save of the run carries its branches.
  const compares = insertCompare('compare', 'mm');
  getDb().exec(`INSERT INTO nodes(id, workspace_id, parent_node_id, spawned_by_agent, multi_model_run_id, title, created_at)
    VALUES ('branch', 'w', 'caller', 1, 'compare', 'Codex', 5)`);
  const compare = compares.getRunById('compare')!;
  const step = (status: 'running' | 'completed') => ({ status, turnId: null, attempt: 1, startedAt: 20, endedAt: status === 'completed' ? 30 : null,
    summary: null, excerpt: null, error: null, totalTokens: null });
  compare.status = 'running';
  compare.state.threads.t1 = { key: 't1', childNodeId: 'branch', previousChildNodeIds: [], generation: 0, steps: [step('running')],
    stopRequested: false, late: false, addendumTurnId: null };
  assert.ok(compares.saveRun(compare, compare.revision, 20));
  const branch = 'compare-branch:compare:g0:t1';
  assert.deepEqual([header(branch).status, header(branch).revision, header(branch).parent_run_id], ['running', compare.revision, 'compare']);

  // Workflow say(): the run's save carries its open steps.
  const scripts = new SqliteScriptRunStore();
  scripts.insert({
    ...scope, ...timestamps, id: 'workflow', nativeId: 'script', status: 'running',
    plan: { version: 3, kind: 'script', script: '', body: '', meta: { name: 'Workflow', description: '', agents: {}, phases: [] },
      args: {}, planRevision: 1, scriptRevision: 1, roles: {} },
    state: { version: 3, phase: 'running', pause: null, log: [], logSeq: 0, currentPhase: null, nestedRoles: {},
      limits: { agents: null, tokens: null, wallMin: null } },
  }, 10);
  new SqliteEffectLogStore().insert({ runId: 'workflow', seq: -1, key: 'say|writer|1|0', kind: 'say', role: 'writer', phase: null, nodeId: 'card',
    parentNodeId: null, status: 'running', agentRunId: null, threadNodeId: 'branch', turnId: null, input: {}, view: null, error: null, usage: null,
    startedAt: 21, endedAt: null });
  scripts.save(scripts.get(owner, 'workflow')!, 22);
  assert.deepEqual([header('say:workflow:say|writer|1|0').status, header('say:workflow:say|writer|1|0').root_run_id], ['running', 'workflow']);

  // spawn_branches: the child's own sync, as spawnChild.ts calls it.
  getDb().exec("INSERT INTO nodes(id, workspace_id, parent_node_id, spawned_by_agent, created_at) VALUES ('spawned', 'w', 'caller', 1, 6)");
  syncRunHeader('chat-branch:spawned');
  assert.deepEqual([header('chat-branch:spawned').status, header('chat-branch:spawned').driver], ['queued', 'chat_branch']);

  const before = rows();
  const counts = await importRunHeaders();
  assert.deepEqual([counts.written, counts.unchanged], [0, 5]);
  assert.deepEqual([counts.parity.multi_model_v1, counts.parity.workflow_v3, counts.parity.chat_branch],
    [{ source: 2, imported: 2 }, { source: 2, imported: 2 }, { source: 1, imported: 1 }]);
  getDb().exec('DELETE FROM runs');
  assert.equal((await importRunHeaders()).written, 5);
  assert.deepEqual(rows(), before);

  const warns = t.mock.method(log, 'warn', () => {});
  getDb().exec(`CREATE TEMP TRIGGER fail_thread BEFORE UPDATE ON runs WHEN NEW.executor = 'thread'
    BEGIN SELECT RAISE(FAIL, 'thread header failed'); END`);
  compare.state.threads.t1.steps = [step('completed')];
  assert.ok(compares.saveRun(compare, compare.revision, 30));
  assert.equal(header('compare').revision, compare.revision, 'the run\'s own header still follows');
  assert.equal(header(branch).status, 'running');
  assert.deepEqual(warns.mock.calls.map(call => call.arguments[1]), ['thread run header refresh failed']);
  getDb().exec('DROP TRIGGER fail_thread');
  assert.equal((await importRunHeaders()).written, 1);
  assert.equal(header(branch).status, 'completed');

  const seen: RunChange[] = [];
  t.after(subscribeRunChanges(change => seen.push(change)));
  delete compare.state.threads.t1;
  assert.ok(compares.saveRun(compare, compare.revision, 31));
  assert.deepEqual(seen.map(change => [change.runId, change.kind]), [['compare', 'upsert'], [branch, 'delete']]);
});
