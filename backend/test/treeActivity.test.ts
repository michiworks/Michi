import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyTurnEvent, BACKEND_RESTARTED_ERROR, createDurableTurn, type DurableTurnSnapshot } from 'michi-shared';
import { closeDb, getDb, getDbPath, initDb } from '../src/services/db';
import { beginTurn, finalizeTurn, recoverInterruptedTurns, saveNode, saveTree, saveWorkspace } from '../src/services/dbRepository';
import { dbWorker, initDbWorker, shutdownDbWorker } from '../src/services/dbWorkerClient';
import { applyWorkspaceCommands } from '../src/services/domainCommands';
import { AGENT_RUN_CHAT_RESTARTED } from '../src/services/agentRunChatIdentity';
import { coreBeginAndFinalizeTurn } from '../src/services/turnPersistence.core';
import { mainThreadDb } from '../src/services/turnPersistence.mainAdapter';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-tree-activity-'));
  process.env.MICHI_DATA_DIR = dir;
  closeDb(); initDb();
  saveWorkspace({ id: 'ws', name: 'Workspace', created_at: 1, updated_at: 1 });
  saveTree({ id: 'tree', workspace_id: 'ws', root_node_id: 'root', last_active_at: 1, created_at: 1 });
  saveNode({ id: 'root', workspace_id: 'ws', tree_id: 'tree', kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
});
afterEach(async () => {
  await shutdownDbWorker();
  closeDb(); fs.rmSync(dir, { recursive: true, force: true });
});
const activity = () => Number(getDb().prepare('SELECT last_active_at FROM trees WHERE id = ?').get('tree')!.last_active_at);
const turn = (id: string, at: number, extra = {}) => createDurableTurn({
  turnId: id, assistantId: `a-${id}`, workspaceId: 'ws', nodeId: 'root', displayUserText: 'Hello', startedAt: at, ...extra,
});
const done = (snapshot: DurableTurnSnapshot, at: number) => applyTurnEvent(snapshot, {
  event: 'done', data: { seq: 1, stopReason: 'end_turn', completedAt: at },
});

for (const worker of [false, true]) test(`${worker ? 'worker' : 'main'} turns advance tree activity only on new writes`, async () => {
  if (worker) await initDbWorker(getDbPath());
  const begin = worker ? dbWorker.beginTurn : beginTurn;
  const finalize = worker ? dbWorker.finalizeTurn : finalizeTurn;
  const first = turn('first', 100);
  await begin(first);
  assert.equal(activity(), 100);
  await begin({ ...first, startedAt: 900 });
  assert.equal(activity(), 100, 'a replay cannot advance activity');
  const second = turn('second', 300);
  await begin(second);
  await finalize(done(first, 200));
  assert.equal(activity(), 300, 'late completion cannot lower activity');
  await finalize(done(second, 400));
  assert.equal(activity(), 400);
  await finalize(done(second, 900));
  assert.equal(activity(), 400, 'terminal replay cannot advance activity');
});

test('agent turns and posted messages count as activity', () => {
  const agent = turn('agent', 100, { selfInitiated: true, keepUserMessage: true,
    userMetadata: { threadMessage: { fromNodeId: 'source', fromTitle: 'Other agent' } } });
  beginTurn(agent); finalizeTurn(done(agent, 200));
  assert.equal(activity(), 200);
  const post = turn('post', 300, { selfInitiated: true });
  assert.equal(coreBeginAndFinalizeTurn(mainThreadDb, done(post, 400)).posted, true);
  assert.equal(activity(), 400);
});

test('restart recovery and shutdown interruption do not make old conversations active', () => {
  beginTurn(turn('abandoned', 100));
  closeDb(); initDb();
  assert.equal(recoverInterruptedTurns(900), 1);
  assert.equal(activity(), 100);
  for (const [index, error] of [BACKEND_RESTARTED_ERROR, AGENT_RUN_CHAT_RESTARTED].entries()) {
    const snapshot = turn(`shutdown-${index}`, 200 + index);
    beginTurn(snapshot);
    finalizeTurn(applyTurnEvent(snapshot, { event: 'error', data: { seq: 1, message: error, completedAt: 900 } }));
    assert.equal(activity(), 200 + index);
  }
});

test('activity and the turn rows roll back together on a failed write', () => {
  getDb().exec(`CREATE TRIGGER reject_activity BEFORE UPDATE OF last_active_at ON trees
    BEGIN SELECT RAISE(ABORT, 'reject activity'); END`);
  assert.throws(() => beginTurn(turn('fail-begin', 100)), /reject activity/);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM turns').get()!.n, 0);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM messages').get()!.n, 0);
  getDb().exec('DROP TRIGGER reject_activity');
  const snapshot = turn('fail-finalize', 200);
  beginTurn(snapshot);
  getDb().exec(`CREATE TRIGGER reject_activity BEFORE UPDATE OF last_active_at ON trees
    BEGIN SELECT RAISE(ABORT, 'reject activity'); END`);
  assert.throws(() => finalizeTurn(done(snapshot, 300)), /reject activity/);
  assert.equal(getDb().prepare('SELECT status FROM turns WHERE turn_id = ?').get('fail-finalize')!.status, 'active');
  assert.equal(activity(), 200);
});

test('legacy tree saves never lower activity, and a rename is not activity', () => {
  const row = { id: 'tree', workspace_id: 'ws', root_node_id: 'root', created_at: 1 };
  saveTree({ ...row, last_active_at: 300 });
  saveTree({ ...row, last_active_at: 100 });
  assert.equal(activity(), 300);
  const patch = (operationId: string, payload: Record<string, unknown>) => applyWorkspaceCommands('ws', {
    operationId, commands: [{ type: 'node.patch', payload: { id: 'root', ...payload } }],
  });
  patch('title', { title: 'Renamed' });
  patch('layout', { pane_width: 400 });
  assert.equal(activity(), 300);
});
