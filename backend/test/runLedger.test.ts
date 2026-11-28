import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { AgentRunEventType, type AgentRunEventV1, type WorkflowRunDtoV1 } from 'michi-shared';
import { AgentRunEventBus } from '../src/agents/runs/agentRunEventBus';
import { closeDb, getDb, initDb } from '../src/services/db';
import { RunLedger } from '../src/services/runs/ledger';
import { startRunLedgerShadow } from '../src/services/runs/ledgerShadow';
import { syncRunHeader } from '../src/services/runs/runDualWrite';
import type { WorkflowRunListener } from '../src/services/workflowRunHub';

const ledger = new RunLedger();
const dataDir = process.env.MICHI_DATA_DIR;
const disabled = process.env.MICHI_DISABLE_RUN_LEDGER;
let dir: string;
beforeEach(() => {
  closeDb();
  dir = mkdtempSync(join(tmpdir(), 'run-ledger-'));
  process.env.MICHI_DATA_DIR = dir;
  delete process.env.MICHI_DISABLE_RUN_LEDGER;
  initDb().exec(`INSERT INTO workspaces(id, name, owner_user_id, created_at) VALUES ('w', 'Workspace', 'owner', 1);
    INSERT INTO nodes(id, workspace_id) VALUES ('chat', 'w')`);
});
afterEach(() => {
  closeDb();
  if (dataDir === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = dataDir;
  if (disabled === undefined) delete process.env.MICHI_DISABLE_RUN_LEDGER; else process.env.MICHI_DISABLE_RUN_LEDGER = disabled;
  rmSync(dir, { recursive: true, force: true });
});

function header(id: string, parent: string | null = null, root = id, chat: string | null = 'chat') {
  getDb().prepare(`INSERT INTO runs(id, owner_user_id, workspace_id, parent_run_id, root_run_id, caller_node_id,
    executor, skin, driver, status, revision, created_at, updated_at)
    VALUES (?, 'owner', 'w', ?, ?, ?, 'headless', 'task', 'agent_run', 'running', 0, 1, 1)`)
    .run(id, parent, root, chat);
}

function reservation(runId: string, rootRunId = runId, chatScope: string | null = 'chat') {
  return { runId, rootRunId, chatScope, taskKey: runId, attemptId: 'first', limits: { rootConcurrency: 2, chatConcurrency: 2 } };
}

function admissions(runId: string) {
  return getDb().prepare(`SELECT state, attempt_id AS attemptId, root_run_id AS rootRunId, ordinal, released_at AS releasedAt
    FROM run_admissions WHERE run_id = ? ORDER BY ordinal`).all(runId);
}

test('reserved and active work share the chat ceiling across roots, with a separate ceiling per root', () => {
  const first = reservation('first', 'tree');
  assert.equal(ledger.reserve(first).decision, 'admitted');
  ledger.activate(first);
  assert.equal(ledger.reserve(reservation('second', 'tree')).decision, 'admitted');
  assert.deepEqual(ledger.reserve(reservation('third', 'another-tree')), { decision: 'would_refuse', reason: 'chat_concurrency' });
  const fourth = reservation('fourth', 'tree', 'another-chat');
  fourth.limits.rootConcurrency = 20; // The first reservation fixed the tree's ceiling.
  assert.deepEqual(ledger.reserve(fourth), { decision: 'would_refuse', reason: 'root_concurrency' });
  assert.equal(admissions('fourth')[0]?.ordinal, 3);
  assert.equal(admissions('third')[0]?.state, 'reserved');
  ledger.release(first);
  ledger.release(reservation('second', 'tree'));
  assert.equal(ledger.reserve(reservation('fifth', 'new-tree')).decision, 'admitted');
  assert.equal(ledger.reserve(reservation('manual', 'manual', null)).decision, 'admitted');
});

test('repeated reservations and transitions keep one ordinal and the first release time', () => {
  const key = reservation('run');
  ledger.reserve(key);
  ledger.reserve(key);
  ledger.activate(key);
  ledger.activate(key);
  assert.equal(admissions('run')[0].state, 'active');
  ledger.release(key);
  const released = admissions('run');
  ledger.reserve(key);
  ledger.release(key);
  ledger.activate(key);
  assert.deepEqual(admissions('run'), released);
  assert.equal(released.length, 1);
  assert.equal(released[0].state, 'released');
  assert.equal(typeof released[0].releasedAt, 'number');
});

test('a failed reservation rolls back its root budget as well', () => {
  getDb().exec(`CREATE TEMP TRIGGER fail_admission BEFORE INSERT ON run_admissions
    BEGIN SELECT raise(ABORT, 'admission failed'); END`);
  assert.throws(() => ledger.reserve(reservation('run')), /admission failed/);
  assert.equal(getDb().prepare('SELECT 1 FROM run_budgets').get(), undefined);
});

test('charges replace provisional readings, distinguish occurrences of a prompt, and add real retries', () => {
  const charge = { runId: 'run', attemptId: 'attempt-1', sourceKey: 'say|review|hash|1', tokens: 8, spendMicros: 800 };
  ledger.charge(charge);
  ledger.charge(charge);
  assert.deepEqual(ledger.totals('run'), { tokens: 8, spendMicros: 800 });
  ledger.charge({ ...charge, tokens: 6, spendMicros: 600 });
  ledger.charge({ ...charge, sourceKey: 'say|review|hash|2' });
  ledger.charge({ ...charge, attemptId: 'attempt-2' });
  assert.deepEqual(ledger.totals('run'), { tokens: 22, spendMicros: 2200 });
});

test('usage recorded before the header arrives follows it to the root across multiple generations', () => {
  const charge = (runId: string) => ledger.charge({ runId, attemptId: 'try', sourceKey: 'turn', tokens: 7, spendMicros: 10 });
  for (const id of ['root', 'child', 'grandchild', 'unrelated']) charge(id);
  assert.deepEqual(ledger.totals('grandchild'), { tokens: 7, spendMicros: 10 });
  header('root');
  header('child', 'root', 'root');
  header('grandchild', 'child', 'root');
  assert.deepEqual(ledger.totals('root'), { tokens: 21, spendMicros: 30 });
  assert.deepEqual(ledger.totals('child'), { tokens: 0, spendMicros: 0 });
  assert.deepEqual(ledger.totals('grandchild'), { tokens: 0, spendMicros: 0 });
  assert.deepEqual(ledger.totals('unrelated'), { tokens: 7, spendMicros: 10 });
});

test('crash recovery releases terminal and missing Runs and preserves a live slot', () => {
  header('done');
  header('live');
  for (const runId of ['missing', 'done', 'live']) ledger.reserve(reservation(runId));
  ledger.activate(reservation('done'));
  ledger.activate(reservation('live'));
  getDb().exec("UPDATE runs SET status = 'interrupted', ended_at = 10 WHERE id = 'done'");
  closeDb();
  initDb();
  assert.equal(ledger.recover(), 2);
  assert.equal(ledger.recover(), 0);
  assert.equal(admissions('missing')[0].state, 'released');
  assert.equal(admissions('done')[0].state, 'released');
  assert.equal(admissions('live')[0].state, 'active');
});

function subscriptions() {
  const agentEvents = new AgentRunEventBus();
  const listeners = new Set<WorkflowRunListener>();
  const workflowRuns = {
    subscribe(listener: WorkflowRunListener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  const reports: Array<{ root: string; direction: string; reason: string }> = [];
  const stop = startRunLedgerShadow({ agentEvents, workflowRuns, report: (root, direction, reason) => {
    reports.push({ root, direction, reason });
  } });
  return {
    stop, reports,
    event(runId: string, seq: number, attemptId: string | null, type: AgentRunEventType, payload: AgentRunEventV1['payload']) {
      agentEvents.publishCommitted({ version: 1, runId, seq, type, payload, attemptId, createdAt: seq });
    },
    workflow(run: WorkflowRunDtoV1, previous = run) {
      for (const listener of listeners) listener('owner', run, previous);
    },
  };
}

test('committed claims bind to real attempts, count retries and report a shadow refusal once per root', () => {
  header('root');
  header('child', 'root', 'root', null);
  ledger.reserve({ ...reservation('root'), limits: { rootConcurrency: 1, chatConcurrency: 8 } });
  ledger.reserve(reservation('stale'));
  const bus = subscriptions();
  assert.equal(admissions('stale')[0].state, 'released'); // Boot recovery.
  const status = (seq: number, attempt: string | null, from: string, to: string) =>
    bus.event('child', seq, attempt, AgentRunEventType.RunStatusChanged, { version: 1, from, to });
  status(1, null, 'queued', 'preparing');
  assert.equal(admissions('child')[0].state, 'reserved');
  assert.equal(getDb().prepare("SELECT chat_scope FROM run_admissions WHERE run_id = 'child'").get()?.chat_scope,
    JSON.stringify(['owner', 'w', 'chat']));
  status(2, 'a1', 'preparing', 'running');
  assert.equal(admissions('child')[0].attemptId, 'a1');
  assert.equal(admissions('child')[0].state, 'active');
  const usage = { inputTokens: 5, outputTokens: 3, cachedInputTokens: 4, charge: { unit: 'USD', amount: 0.000012 } };
  bus.event('child', 3, 'a1', AgentRunEventType.Usage, usage);
  bus.event('child', 3, 'a1', AgentRunEventType.Usage, usage);
  bus.event('child', 4, 'a1', AgentRunEventType.Usage, { totalTokens: 4, charge: { unit: 'credits', amount: 1 } });
  bus.event('child', 5, 'a1', AgentRunEventType.RecoveryStarted, {});
  status(6, null, 'recovering', 'preparing');
  status(6, null, 'recovering', 'preparing');
  status(7, 'a2', 'preparing', 'running');
  bus.event('child', 8, 'a2', AgentRunEventType.Usage, usage);
  status(9, 'a2', 'running', 'completed');
  assert.deepEqual(admissions('child').map(r => [r.attemptId, r.state]), [['a1', 'released'], ['a2', 'released']]);
  assert.deepEqual(ledger.totals('root'), { tokens: 20, spendMicros: 24 });
  assert.deepEqual(bus.reports, [{ root: 'root', direction: 'shadow_would_refuse', reason: 'root_concurrency' }]);
  bus.stop();
  bus.event('child', 10, 'a2', AgentRunEventType.Usage, usage);
  assert.equal(ledger.totals('root').tokens, 20);
});

test('startup failure before running binds and releases the preparing slot', () => {
  header('run');
  const bus = subscriptions();
  bus.event('run', 1, null, AgentRunEventType.RunStatusChanged, { from: 'queued', to: 'preparing' });
  bus.event('run', 2, 'attempt', AgentRunEventType.RunStatusChanged, { from: 'preparing', to: 'failed' });
  assert.deepEqual(admissions('run').map(r => [r.attemptId, r.state]), [['attempt', 'released']]);
  bus.stop();
});

test('fresh grandchildren share the root chat before header import and survive boot recovery', () => {
  const insert = getDb().prepare(`INSERT INTO agent_runs(id, owner_user_id, workspace_id, parent_run_id, parent_node_id,
    effective_definition, invocation_mode, completion_mode, task, context_manifest, execution_environment, created_at, updated_at)
    VALUES (?, 'owner', 'w', ?, ?, '{"version":1}', 'manual', 'detach', 'task', '{"version":1}', '{"version":1}', 1, 1)`);
  insert.run('root', null, 'chat');
  insert.run('child', 'root', null);
  insert.run('leaf', 'child', null);
  const bus = subscriptions();
  bus.event('leaf', 1, null, AgentRunEventType.RunStatusChanged, { from: 'queued', to: 'preparing' });
  assert.equal(admissions('leaf')[0].rootRunId, 'root');
  assert.equal(getDb().prepare("SELECT chat_scope FROM run_admissions WHERE run_id = 'leaf'").get()?.chat_scope,
    JSON.stringify(['owner', 'w', 'chat']));
  assert.equal(ledger.recover(), 0);
  bus.stop();
});

test('an Agent Run called from a Compare branch is admitted and charged under the Compare root', () => {
  getDb().exec(`INSERT INTO multi_model_runs(id, native_id, owner_user_id, workspace_id, caller_node_id, status, plan_json, state_json,
      revision, created_at, updated_at) VALUES ('compare', 'native', 'owner', 'w', 'chat', 'running', '{"version":1,"title":"Compare"}',
      '{"version":1,"threads":{"t1":{"childNodeId":"branch","steps":[{"status":"running"}]}}}', 1, 1, 2);
    INSERT INTO nodes(id, workspace_id, parent_node_id, multi_model_run_id, title, created_at) VALUES ('branch', 'w', 'chat', 'compare', 'Codex', 1);
    INSERT INTO agent_runs(id, owner_user_id, workspace_id, parent_node_id, effective_definition, invocation_mode, completion_mode,
      task, context_manifest, execution_environment, created_at, updated_at) VALUES ('spawned', 'owner', 'w', 'branch',
      '{"version":1,"runtimeProfile":{"runtimeId":"pi"}}', 'delegated', 'notify', 'task', '{"version":1}', '{"version":1}', 5, 5)`);
  // The Run's own dual write, which writes the Compare's and its branch's headers first.
  syncRunHeader('spawned');
  assert.equal(ledger.header('spawned')?.rootRunId, 'compare');
  const bus = subscriptions();
  bus.event('spawned', 1, null, AgentRunEventType.RunStatusChanged, { from: 'queued', to: 'preparing' });
  bus.event('spawned', 2, 'a1', AgentRunEventType.RunStatusChanged, { from: 'preparing', to: 'running' });
  bus.event('spawned', 3, 'a1', AgentRunEventType.Usage, { inputTokens: 5, outputTokens: 3 });
  assert.deepEqual(admissions('spawned').map(r => [r.rootRunId, r.state]), [['compare', 'active']]);
  assert.deepEqual(ledger.totals('compare'), { tokens: 8, spendMicros: 0 });
  bus.stop();
});

function workflowCard(): WorkflowRunDtoV1 {
  return {
    version: 1, id: 'script', nativeId: 'native', runtime: 'michi', workspaceId: 'w', nodeId: 'chat',
    parentToolCallId: null, name: 'Review', status: 'running', actions: [], nodes: [], log: [],
    scriptPlan: { phase: 'started', planRevision: 1, phases: [], roles: [] }, startedAt: 1, updatedAt: 1, revision: 1,
  };
}

test('script projections replace thread usage, include folded rounds and retries, and never charge a headless step twice', () => {
  getDb().exec(`INSERT INTO multi_model_runs(id, native_id, owner_user_id, workspace_id, caller_node_id,
    status, plan_json, state_json, created_at, updated_at) VALUES ('script','native','owner','w','chat','running','{}','{}',1,1)`);
  header('script');
  header('headless', 'script', 'script');
  const insert = getDb().prepare(`INSERT INTO workflow_effects(run_id, seq, key, kind, node_id, status, started_at, request_json, usage_json)
    VALUES ('script', ?, ?, ?, 'node', ?, ?, '{}', ?)`);
  const first = 'say|writer|hash|1';
  insert.run(1, first, 'say', 'running', 1, null);
  insert.run(2, 'agent|writer|hash|1', 'agent', 'completed', 1, '{"totalTokens":11}');
  const bus = subscriptions();
  bus.event('headless', 3, 'a', AgentRunEventType.Usage, { inputTokens: 10, outputTokens: 1 });
  const card = workflowCard();
  card.usage = { totalTokens: 14 };
  card.nodes = [{ id: 'node', kind: 'agent', title: 'Review', status: 'running', effectKey: first, usage: { totalTokens: 3 } }];
  bus.workflow(card);
  assert.equal(ledger.totals('script').tokens, 14);
  assert.equal(admissions('script')[0].state, 'active');
  getDb().prepare("UPDATE workflow_effects SET status = 'completed', usage_json = ? WHERE key = ?")
    .run('{"totalTokens":4}', first);
  insert.run(3, 'say|writer|hash|2', 'say', 'completed', 2, '{"totalTokens":6}');
  insert.run(4, `${first}|retry1`, 'say', 'completed', 3, '{"totalTokens":8}');
  insert.run(5, 'agent|writer|hash|2', 'agent', 'pending', null, null);
  const held: WorkflowRunDtoV1 = { ...card, status: 'paused', nodes: [], approvals: [{
    id: 'budget', kind: 'budget', title: 'Token limit', options: [], requestedAt: 4,
  }] };
  bus.workflow(held, card);
  bus.workflow(held, card);
  assert.equal(ledger.totals('script').tokens, 29);
  assert.deepEqual(admissions('script').map(row => row.state), ['released', 'released', 'released']);
  assert.deepEqual(bus.reports, [{ root: 'script', direction: 'legacy_would_refuse', reason: 'workflow_budget' }]);
  bus.stop();
});

test('the opt-out skips boot recovery and both subscriptions', () => {
  process.env.MICHI_DISABLE_RUN_LEDGER = '1';
  ledger.reserve(reservation('missing'));
  const unexpected = () => { throw new Error('subscribed while disabled'); };
  startRunLedgerShadow({ agentEvents: { subscribeAll: unexpected }, workflowRuns: { subscribe: unexpected } })();
  assert.equal(admissions('missing')[0].state, 'reserved');
});
