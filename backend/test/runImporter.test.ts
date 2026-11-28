import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { closeDb, getDb, initDb } from '../src/services/db';
import { importRunHeaders, runImportParity } from '../src/services/runs/runImporter';
import { RunsRepository } from '../src/services/runs/runsRepository';

const repo = new RunsRepository();
const oldDir = process.env.MICHI_DATA_DIR;
const oldCloud = process.env.MICHI_CLOUD;
let dir: string;

beforeEach(() => {
  closeDb();
  dir = mkdtempSync(join(tmpdir(), 'run-import-'));
  process.env.MICHI_DATA_DIR = dir;
  process.env.MICHI_CLOUD = '1';
  initDb().exec(`
    INSERT INTO workspaces(id, name, owner_user_id, created_at)
      VALUES ('w', 'Workspace', 'alice', 1), ('other', 'Other', 'alice', 1), ('b', 'Bob', 'bob', 1);
    INSERT INTO nodes(id, workspace_id) VALUES ('caller', 'w'), ('foreign-node', 'b');
    INSERT INTO messages(id, node_id, role, seq) VALUES ('message', 'caller', 'assistant', 0);
    INSERT INTO turns(turn_id, node_id, assistant_message_id, status, started_at, updated_at)
      VALUES ('turn', 'caller', 'message', 'completed', 1, 2);
  `);
});
afterEach(() => {
  closeDb();
  if (oldDir === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = oldDir;
  if (oldCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = oldCloud;
  rmSync(dir, { force: true, recursive: true });
});

function agent(id: string, parent: string | null = null, workspace = 'w', owner = 'alice') {
  getDb().prepare(`INSERT INTO agent_runs(id, owner_user_id, workspace_id, effective_definition, invocation_mode, completion_mode,
    parent_run_id, task, context_manifest, execution_environment, created_at, updated_at, started_at, expires_at,
    title, status, waiting_reason, latest_event_seq) VALUES (?, ?, ?, '{"version":1,"runtimeProfile":{"runtimeId":"pi"}}',
    'manual', 'detach', ?, 'task', '{"version":1}', '{"version":1}', 10, 20, 12, 50, ?, 'waiting', 'permission', 8)`)
    .run(id, owner, workspace, parent, `Task ${id}`);
}

function script(id: string, version: number, phase: string) {
  getDb().prepare(`INSERT INTO multi_model_runs(id, native_id, owner_user_id, workspace_id, caller_node_id,
    caller_turn_id, caller_message_id, status, plan_json, state_json, revision, created_at, started_at, updated_at)
    VALUES (?, ?, 'alice', 'w', 'caller', 'turn', 'message', ?, ?, ?, 5, 11, 12, 20)`)
    .run(id, `native-${id}`, phase === 'paused' ? 'running' : phase,
      JSON.stringify({ version, title: 'Compare', meta: { name: 'Script' } }),
      JSON.stringify({ version, phase, pause: phase === 'paused' ? { reason: 'user' } : null }));
}

function card(id: string, runtime: string, status: string, fields: Record<string, unknown> = {}, nativeId = `native-${id}`) {
  getDb().prepare(`INSERT INTO workflow_runs(id, owner_user_id, workspace_id, node_id, runtime, native_id,
    status, run_json, started_at, updated_at) VALUES (?, 'alice', 'w', 'caller', ?, ?, ?, ?, 12, 20)`)
    .run(id, runtime, nativeId, status, JSON.stringify({ version: 1, name: 'Workflow card', revision: 42, parentToolCallId: 'tool', ...fields }));
}

function stored(id: string) {
  const row = getDb().prepare('SELECT * FROM runs WHERE id = ?').get(id);
  assert.ok(row, id);
  return { ...row };
}
const allRows = () => getDb().prepare('SELECT * FROM runs ORDER BY id').all();

test('imports all drivers, anchors, nested/wrapped Agent Runs and thread children once', async () => {
  script('compare', 1, 'completed');
  script('workflow', 3, 'paused');
  script('retired', 2, 'completed');
  for (const id of ['compare', 'workflow', 'retired']) card(id, 'michi', 'completed');
  card('claude', 'claude', 'completed', { endedAt: 19 });
  card('kiro', 'kiro', 'cancelled', { interrupted: true });
  card('history', 'michi', 'running', { multiModel: { callerMessageId: 'message' } });
  card('finished-history', 'michi', 'failed', { endedAt: 18 });
  agent('z-root');
  agent('m-middle', 'z-root');
  agent('a-leaf', 'm-middle');
  agent('step', 'z-root');
  agent('nested-step', 'step');
  getDb().exec(`
    UPDATE agent_runs SET parent_node_id = 'caller', parent_turn_id = 'turn', parent_message_id = 'message',
      parent_tool_call_id = 'tool' WHERE id = 'z-root';
    INSERT INTO agent_run_attempts(id, run_id, attempt_index, profile_index, runtime_profile, status, public_session_id, started_at)
      VALUES ('attempt', 'z-root', 0, 1, '{"version":1,"runtimeId":"codex"}', 'waiting', 'attempt', 12);
    UPDATE agent_runs SET active_attempt_id = 'attempt' WHERE id = 'z-root';
    UPDATE agent_runs SET parent_attempt_id = 'attempt' WHERE id IN ('m-middle', 'step');
    UPDATE agent_runs SET workflow_run_id = 'workflow', workflow_effect_key = 'agent-step' WHERE id = 'step';
    UPDATE agent_runs SET status = 'completed', waiting_reason = NULL, completed_at = 19 WHERE id = 'a-leaf';
    INSERT INTO nodes(id, workspace_id, multi_model_run_id) VALUES ('compare-branch', 'w', 'compare'), ('say-branch', 'w', 'workflow');
    INSERT INTO multi_model_turns(turn_id, run_id, node_id, role, created_at) VALUES ('answer', 'compare', 'compare-branch', 'answer', 10);
    INSERT INTO workflow_effects(run_id, seq, key, kind, node_id, status, thread_node_id, turn_id, request_json)
      VALUES ('workflow', 1, 'say-step', 'say', 'step-node', 'completed', 'say-branch', 'say-turn', '{}');
  `);
  const first = await importRunHeaders(1);
  assert.deepEqual(first, {
    written: 12, unchanged: 0, collisions: 0, cycles: 0, missingParents: 0, crossScopeParents: 0,
    invalidScope: 0, invalidHeaders: 0, sourceChanged: 0,
    parity: {
      agent_run: { source: 5, imported: 5 }, multi_model_v1: { source: 1, imported: 1 },
      workflow_v3: { source: 2, imported: 2 }, observed_hub: { source: 2, imported: 2 }, history: { source: 2, imported: 2 },
      chat_branch: { source: 0, imported: 0 },
    },
  });
  // The say() step is a thread child of its workflow; a node the Compare marked but its state does not name is none.
  const say = stored('say:workflow:say-step');
  assert.deepEqual([say.executor, say.skin, say.driver, say.parent_run_id, say.root_run_id, say.node_id, say.status, say.caller_node_id],
    ['thread', 'workflow', 'workflow_v3', 'workflow', 'workflow', 'say-branch', 'completed', 'caller']);
  assert.equal(allRows().some(row => String(row.id).startsWith('compare-branch:')), false);
  assert.deepEqual(repo.getRun('alice', 'z-root'), {
    version: 1, id: 'z-root', workspaceId: 'w', executor: 'headless', skin: 'task', parentRunId: null, rootRunId: 'z-root',
    nodeId: null, caller: { nodeId: 'caller', turnId: 'turn', messageId: 'message', toolCallId: 'tool' },
    title: 'Task z-root', runtime: 'codex', status: 'waiting', waitingReason: 'permission', activeAttemptId: 'attempt',
    revision: 9, latestEventSeq: 8, createdAt: 10, startedAt: 12, updatedAt: 20, endedAt: null,
  });
  assert.equal(stored('z-root').expires_at, 50);
  assert.equal(stored('m-middle').parent_attempt_id, 'attempt');
  assert.equal(stored('a-leaf').root_run_id, 'z-root');
  assert.equal(stored('a-leaf').ended_at, 19);
  assert.equal(stored('step').parent_run_id, 'workflow');
  assert.equal(stored('step').parent_attempt_id, null);
  assert.equal(stored('nested-step').root_run_id, 'workflow');
  const projections = ['compare', 'workflow', 'claude', 'kiro', 'history', 'finished-history'].map(id => {
    const r = stored(id);
    return [r.driver, r.executor, r.skin, r.title, r.status, r.ended_at, r.revision, r.native_id];
  });
  assert.deepEqual(projections, [
    ['multi_model_v1', 'script', 'compare', 'Compare', 'completed', 20, 5, 'native-compare'],
    ['workflow_v3', 'script', 'workflow', 'Script', 'paused', null, 5, 'native-workflow'],
    ['observed_hub', 'observed', 'workflow', 'Workflow card', 'completed', 19, 42, 'native-claude'],
    ['observed_hub', 'observed', 'workflow', 'Workflow card', 'interrupted', 20, 42, 'native-kiro'],
    ['history', 'observed', 'compare', 'Workflow card', 'interrupted', 20, 42, 'native-history'],
    ['history', 'observed', 'workflow', 'Workflow card', 'failed', 18, 42, 'native-finished-history'],
  ]);
  assert.equal(stored('workflow').waiting_reason, 'user');
  assert.equal(stored('claude').caller_tool_call_id, 'tool');
  assert.equal(stored('compare').caller_turn_id, 'turn');
  assert.equal(stored('history').caller_message_id, 'message');
  const before = allRows();
  const second = await importRunHeaders(3);
  assert.deepEqual(allRows(), before);
  assert.equal(second.written, 0);
  assert.equal(second.unchanged, 12);
});

test('Runs called from a branch chat join its thread Run: by lifetime among say() steps, never across owners or in a loop', async () => {
  script('compare', 1, 'running');
  script('bobs', 1, 'running');
  script('workflow', 3, 'running');
  const lane = (node: string) => JSON.stringify({ version: 1, threads: { t1: { childNodeId: node, steps: [{ status: 'running' }] } } });
  getDb().prepare("UPDATE multi_model_runs SET state_json = ? WHERE id = 'compare'").run(lane('compare-node'));
  getDb().prepare("UPDATE multi_model_runs SET state_json = ?, owner_user_id = 'bob' WHERE id = 'bobs'").run(lane('bob-node'));
  getDb().exec(`
    INSERT INTO nodes(id, workspace_id, parent_node_id, multi_model_run_id, title, created_at) VALUES
      ('compare-node', 'w', 'caller', 'compare', 'Codex', 5), ('bob-node', 'w', 'caller', 'bobs', 'Codex', 5),
      ('say-node', 'w', 'caller', 'workflow', 'writer', 5), ('overlap-node', 'w', 'caller', 'workflow', 'reviewer', 5);
    INSERT INTO workflow_effects(run_id, seq, key, kind, node_id, status, thread_node_id, request_json, started_at, ended_at) VALUES
      ('workflow', 1, 'first', 'say', 'card', 'completed', 'say-node', '{}', 20, 30),
      ('workflow', 2, 'second', 'say', 'card', 'running', 'say-node', '{}', 40, NULL),
      ('workflow', 3, 'long', 'say', 'card', 'running', 'overlap-node', '{}', 20, NULL),
      ('workflow', 4, 'short', 'say', 'card', 'completed', 'overlap-node', '{}', 30, 32);
    INSERT INTO nodes(id, workspace_id, parent_node_id, spawned_by_agent, created_at) VALUES
      ('spawned', 'w', 'say-node', 1, 42), ('loop-a', 'w', 'caller', 1, 60), ('loop-b', 'w', 'loop-a', 1, 60);
    UPDATE nodes SET parent_node_id = 'loop-b' WHERE id = 'loop-a';
  `);
  const calledFrom: Record<string, [string, number]> = {
    'in-compare': ['compare-node', 15], 'in-bobs': ['bob-node', 15], 'before-steps': ['say-node', 15], 'in-first': ['say-node', 25],
    'between-steps': ['say-node', 35], 'in-second': ['say-node', 45], 'in-spawned': ['spawned', 50], 'in-long': ['overlap-node', 35],
  };
  for (const [id, [node, at]] of Object.entries(calledFrom)) {
    agent(id);
    getDb().prepare('UPDATE agent_runs SET parent_node_id = ?, created_at = ?, started_at = ?, updated_at = ? WHERE id = ?')
      .run(node, at, at, at + 1, id);
  }
  agent('nested', 'in-compare'); // Its own parent Run still wins.
  getDb().exec("UPDATE agent_runs SET parent_node_id = 'compare-node', created_at = 16 WHERE id = 'nested'");

  const counts = await importRunHeaders(2);
  assert.deepEqual([counts.cycles, counts.crossScopeParents, counts.invalidScope, counts.missingParents], [0, 0, 1, 1],
    "only Bob's Compare in Alice's workspace, and its branch");
  const tree = (id: string) => [stored(id).parent_run_id, stored(id).root_run_id];
  const branch = 'compare-branch:compare:g0:t1';
  assert.deepEqual(Object.fromEntries([...Object.keys(calledFrom), 'nested', 'chat-branch:spawned', 'chat-branch:loop-a',
    'chat-branch:loop-b'].map(id => [id, tree(id)])), {
    'in-compare': [branch, 'compare'],
    'in-bobs': [null, 'in-bobs'],
    'before-steps': [null, 'before-steps'],
    'in-first': ['say:workflow:first', 'workflow'],
    'between-steps': ['say:workflow:first', 'workflow'],
    'in-second': ['say:workflow:second', 'workflow'],
    'in-long': ['say:workflow:long', 'workflow'],
    'chat-branch:spawned': ['say:workflow:second', 'workflow'],
    'in-spawned': ['chat-branch:spawned', 'workflow'],
    nested: ['in-compare', 'compare'],
    'chat-branch:loop-a': [null, 'chat-branch:loop-a'],
    'chat-branch:loop-b': [null, 'chat-branch:loop-b'],
  });
  const repeat = await importRunHeaders();
  assert.deepEqual([repeat.written, repeat.unchanged], [0, counts.written]);
});

test('quarantines collisions, cycles, invalid phases, missing parents and cross-scope edges', async () => {
  agent('duplicate');
  card('duplicate', 'claude', 'running');
  agent('cycle-a');
  agent('cycle-b', 'cycle-a');
  agent('dependent', 'cycle-a');
  agent('root');
  agent('other-workspace', 'root', 'other');
  agent('other-owner', 'root', 'b', 'bob');
  agent('wrong-workspace-owner', null, 'w', 'bob');
  agent('anchor');
  agent('attempt-anchor');
  agent('missing');
  agent('child-of-duplicate', 'duplicate');
  script('ambiguous', 1, 'proposed');
  card('mismatched-card', 'michi', 'completed', {}, 'native-ambiguous');
  script('bad-phase', 3, 'running');
  getDb().exec(`
    UPDATE multi_model_runs SET state_json = '{"phase":"unknown"}' WHERE id = 'bad-phase';
    UPDATE agent_runs SET parent_node_id = 'foreign-node' WHERE id = 'anchor';
    INSERT INTO agent_run_attempts(id, run_id, attempt_index, profile_index, runtime_profile, status, public_session_id, started_at)
      VALUES ('foreign-attempt', 'other-owner', 0, 0, '{"version":1}', 'waiting', 'foreign-attempt', 12);
    UPDATE agent_runs SET active_attempt_id = 'foreign-attempt' WHERE id = 'attempt-anchor';
    UPDATE agent_runs SET parent_run_id = 'cycle-b' WHERE id = 'cycle-a';
    INSERT INTO workflow_effects(run_id, seq, key, kind, node_id, status, request_json)
      VALUES ('bad-phase', 1, 'say-step', 'say', 'card', 'running', '{}');
    INSERT INTO multi_model_runs(id, native_id, owner_user_id, workspace_id, caller_node_id, status, plan_json, state_json,
      revision, created_at, updated_at) VALUES ('cross-branch', 'native-cross-branch', 'alice', 'w', 'caller', 'running',
      '{"version":1,"title":"Compare"}', '{"version":1,"threads":{"t1":{"childNodeId":"foreign-branch","steps":[{"status":"running"}]}}}', 1, 1, 2);
    INSERT INTO nodes(id, workspace_id, multi_model_run_id) VALUES ('foreign-branch', 'b', 'cross-branch');
    PRAGMA foreign_keys = OFF;
    UPDATE agent_runs SET parent_run_id = 'gone' WHERE id = 'missing';
    PRAGMA foreign_keys = ON;
  `);
  const counts = await importRunHeaders(2);
  assert.equal(counts.collisions, 3);
  assert.equal(counts.cycles, 2);
  assert.equal(counts.missingParents, 4, 'with the say() step of the unreadable workflow');
  assert.equal(counts.crossScopeParents, 2);
  assert.equal(counts.invalidScope, 4, 'with the Compare branch whose node is in another workspace');
  assert.equal(counts.invalidHeaders, 1);
  assert.deepEqual(allRows().map(row => row.id), ['cross-branch', 'root']);
});

test('repository scopes reads and writes, pages tied timestamps, and preserves a newer revision on replay', async () => {
  agent('a');
  agent('b', 'a');
  agent('c', 'a');
  agent('same-owner-elsewhere', null, 'other');
  agent('bob-run', null, 'b', 'bob');
  getDb().exec("UPDATE agent_runs SET parent_node_id = 'caller' WHERE workspace_id = 'w'");
  await importRunHeaders();
  const first = repo.listForWorkspace('alice', 'w', { limit: 2 });
  assert.deepEqual(first.map(r => r.id), ['c', 'b']);
  assert.deepEqual(repo.listForWorkspace('alice', 'w', { cursor: first[1], limit: 2 }).map(r => r.id), ['a']);
  assert.deepEqual(repo.listChildren('alice', 'a').map(r => r.id), ['b', 'c']);
  assert.deepEqual(repo.listByCallerNode('alice', 'caller').map(r => r.id), ['c', 'b', 'a']);
  assert.equal(repo.getRun('bob', 'a'), null);
  assert.deepEqual(repo.listForWorkspace('bob', 'w'), []);
  assert.deepEqual(repo.listChildren('bob', 'a'), []);
  assert.deepEqual(repo.listByCallerNode('bob', 'caller'), []);
  const a = repo.getRun('alice', 'a')!;
  const header = {
    summary: { ...a, revision: a.revision + 1, title: 'Newer header' }, ownerUserId: 'alice',
    driver: 'agent_run' as const, parentAttemptId: null, nativeId: null, expiresAt: 50,
  };
  assert.equal(repo.upsertHeader(header), 'written');
  assert.equal(repo.upsertHeader({ ...header, ownerUserId: 'bob', summary: { ...header.summary, workspaceId: 'b' } }), 'collisions');
  assert.equal(repo.upsertHeader({ ...header, summary: { ...header.summary, workspaceId: 'other' } }), 'collisions');
  getDb().exec("UPDATE agent_runs SET updated_at = 25 WHERE id IN ('a', 'c')");
  const counts = await importRunHeaders();
  assert.equal(counts.written, 1, 'newer metadata with the same event sequence');
  assert.equal(counts.unchanged, 4);
  assert.equal(repo.getRun('alice', 'c')?.updatedAt, 25);
  assert.deepEqual(repo.getRun('alice', 'a'), header.summary);
});

test('observed identities cannot be reassigned by a second id', async () => {
  card('first', 'claude', 'running');
  await importRunHeaders();
  getDb().exec("UPDATE workflow_runs SET id = 'second' WHERE id = 'first'");
  assert.equal((await importRunHeaders()).collisions, 1);
  assert.deepEqual(allRows().map(row => row.id), ['first']);
});

test('an interrupted import resumes from committed pages and rolls back its unfinished page', async () => {
  for (const id of ['a', 'b', 'c', 'd']) agent(id);
  getDb().exec(`CREATE TEMP TRIGGER stop_import BEFORE INSERT ON runs WHEN NEW.id = 'd'
    BEGIN SELECT RAISE(ABORT, 'simulated stop'); END`);
  await assert.rejects(importRunHeaders(2), /simulated stop/);
  assert.deepEqual(allRows().map(row => row.id), ['a', 'b']);
  closeDb();
  initDb();
  const resumed = await importRunHeaders(2);
  assert.equal(resumed.written, 2);
  assert.equal(resumed.unchanged, 2);
  assert.deepEqual(resumed.parity.agent_run, { source: 4, imported: 4 });
});

test('reconciles an orphaned header after a missed dual-write delete', async () => {
  agent('gone');
  await importRunHeaders();
  getDb().exec("DELETE FROM agent_runs WHERE id = 'gone'");
  const repeat = await importRunHeaders();
  assert.equal(repeat.written, 1);
  assert.equal(repeat.unchanged, 0);
  assert.deepEqual(repeat.parity.agent_run, { source: 0, imported: 0 });
  assert.equal((await importRunHeaders()).written, 0);
  assert.deepEqual(allRows(), []);
  assert.deepEqual(runImportParity().agent_run, { source: 0, imported: 0 });
});
