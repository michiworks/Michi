import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, getDb, initDb } from '../src/services/db';
import { trimNode, restoreTrimmedNode, runTrashOperation } from '../src/services/repository/nodeTrash';
import { applyWorkspaceCommands } from '../src/services/domainCommands';
import { structureEvents } from '../src/services/structureEvents';
import type { WorkspaceStructureChangedEvent } from 'michi-shared';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trash-plan-')); process.env.MICHI_DATA_DIR = dir;
  closeDb(); initDb();
  getDb().exec(`INSERT INTO workspaces (id, name, created_at, active_tree_id, owner_user_id) VALUES ('w', 'w', 1, 't', 'alice');
    INSERT INTO trees (id, workspace_id, root_node_id, created_at, last_active_at) VALUES ('t', 'w', 'R', 1, 1);
    INSERT INTO nodes (id, workspace_id, tree_id, parent_node_id, created_at) VALUES
      ('R','w','t',NULL,1), ('A','w','t','R',2), ('B','w','t','A',3);
    INSERT INTO edges (id, workspace_id, source_node_id, target_node_id) VALUES ('ra','w','R','A'), ('ab','w','A','B');`);
  structureEvents.flush();
});
afterEach(() => { delete process.env.MICHI_CLOUD; structureEvents.flush(); closeDb(); fs.rmSync(dir, { recursive: true, force: true }); });
const trashNode = (workspaceId: string, id: string, at: number, group_id: string, owner?: string) =>
  runTrashOperation(workspaceId, { type: 'node.trash', id, group_id, at }, owner);
function read(id: string) { return getDb().prepare('SELECT * FROM nodes WHERE id = ?').get(id)!; }

test('successive trims keep B visible and notify all changed nodes and trees', () => {
  const frames: WorkspaceStructureChangedEvent[] = [];
  const stop = structureEvents.subscribe({ send: frame => frames.push(frame) });
  try {
    assert.deepEqual(trimNode('w', 'R', 10, 'r'), { trimmed: 1 });
    assert.deepEqual(trimNode('w', 'R', 99, 'r'), { trimmed: 0 });
    assert.equal(read('R').deleted_at, 10);
    trimNode('w', 'A', 11, 'a');
    assert.deepEqual(restoreTrimmedNode('w', 'R'), { restored: true });
    assert.equal(read('B').parent_node_id, 'R');
    assert.equal(read('B').tree_id, 't');
    assert.equal(getDb().prepare('SELECT root_node_id FROM trees WHERE id = ?').get('t')!.root_node_id, 'R');
    structureEvents.flush();
    const changes = frames.flatMap(f => f.changes);
    for (const id of ['R', 'A', 'B']) assert.ok(changes.some(c => c.nodeId === id));
    assert.ok(changes.some(c => c.treeId === 't' && c.entity === 'tree'));
  } finally { stop(); }
});

test('a deleted conversation keeps its tree, and its restore brings the same one back', () => {
  getDb().exec(`INSERT INTO nodes (id,workspace_id,tree_id,purged_at) VALUES ('old','w','t',1);
    INSERT INTO edges (id,workspace_id,source_node_id,target_node_id,kind) VALUES ('merge','w','R','B','merge');`);
  assert.equal(trashNode('w', 'R', 10, 'sub').ok, true);
  assert.equal(getDb().prepare('SELECT root_node_id FROM trees WHERE id = ?').get('t')!.root_node_id, 'R');
  assert.equal(read('old').tree_id, 't');
  assert.equal(runTrashOperation('w', { type: 'trash.restore', id: 'sub', at: 20 }).ok, true);
  assert.equal(read('B').parent_node_id, 'A');
  assert.equal(read('B').tree_id, 't');
  assert.ok(getDb().prepare("SELECT 1 FROM edges WHERE id = 'merge'").get());
});

test('dropping a tree keeps its tombstones and lands the workspace on another conversation', () => {
  getDb().exec(`INSERT INTO trees (id, workspace_id, root_node_id, created_at, last_active_at) VALUES ('t2','w','S',1,1);
    INSERT INTO nodes (id,workspace_id,tree_id,created_at) VALUES ('S','w','t2',1);
    INSERT INTO nodes (id,workspace_id,tree_id,purged_at) VALUES ('old','w','t2',1);
    UPDATE workspaces SET active_tree_id = 't2' WHERE id = 'w';`);
  assert.deepEqual(trimNode('w', 'S', 10, 's'), { trimmed: 1 });
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM trees WHERE id = 't2'").get()!.n, 0);
  assert.equal(read('old').tree_id, null);
  assert.equal(getDb().prepare("SELECT active_tree_id FROM workspaces WHERE id = 'w'").get()!.active_tree_id, 't');
});

test('relabel notifies the lane change and preserves the trim snapshot', () => {
  trimNode('w', 'A', 10, 'trim-a');
  const snapshot = read('A').trim_snapshot;
  structureEvents.flush();
  const frames: WorkspaceStructureChangedEvent[] = [];
  const stop = structureEvents.subscribe({ send: frame => frames.push(frame) });
  try {
    assert.equal(runTrashOperation('w', { type: 'trash.relabel', id: 'trim-a', group_id: 'arch-a', at: 50 }).ok, true);
    assert.equal(read('A').trim_snapshot, snapshot);
    assert.equal(read('A').deleted_at, 50);
    structureEvents.flush();
    assert.ok(frames.flatMap(f => f.changes).some(c => c.nodeId === 'A' && c.op === 'archived'));
  } finally { stop(); }
});

test('owner, workspace and purged-node guards refuse without writes', () => {
  process.env.MICHI_CLOUD = '1';
  assert.equal(trashNode('w', 'A', 10, 'g', 'bob').ok, false);
  assert.equal(trashNode('w', 'A', 10, 'g').ok, false);
  assert.equal(trashNode('missing', 'A', 10, 'g', 'alice').ok, false);
  getDb().exec("UPDATE nodes SET purged_at = 1 WHERE id = 'A'");
  assert.equal(trashNode('w', 'A', 10, 'g', 'alice').ok, false);
  assert.equal(read('A').deleted_at, null);
});

test('a failed rewire rolls back node marks and emits no events', () => {
  getDb().exec(`CREATE TRIGGER fail_rewire BEFORE UPDATE OF parent_node_id ON nodes
    WHEN NEW.id = 'B' BEGIN SELECT RAISE(ABORT, 'failed rewire'); END;`);
  const frames: WorkspaceStructureChangedEvent[] = [];
  const stop = structureEvents.subscribe({ send: frame => frames.push(frame) });
  try {
    assert.throws(() => trimNode('w', 'A', 10, 'a'), /failed rewire/);
    structureEvents.flush();
    assert.equal(read('A').deleted_at, null);
    assert.equal(read('B').parent_node_id, 'A');
    assert.equal(frames.flatMap(f => f.changes).length, 0);
  } finally { stop(); }
});

const send = (operationId: string, commands: Array<{ type: string; payload: Record<string, unknown> }>) =>
  applyWorkspaceCommands('w', { operationId, commands: commands as Parameters<typeof applyWorkspaceCommands>[1]['commands'] });
const count = (sql: string) => Number(getDb().prepare(sql).get()!.n);

test('a batch runs trash operations in order with its other writes, on what the backend holds', () => {
  // Another window branched off A after this one last looked: its child is trashed with the branch.
  getDb().exec(`INSERT INTO nodes (id,workspace_id,tree_id,parent_node_id,created_at) VALUES ('late','w','t','B',9);
    INSERT INTO edges (id,workspace_id,source_node_id,target_node_id) VALUES ('bl','w','B','late');`);
  const answer = send('op', [
    { type: 'node.trash', payload: { id: 'A', group_id: 'del-a', at: 10 } },
    { type: 'node.patch', payload: { id: 'R', title: 'Renamed' } },
  ]);
  assert.equal(answer.refusedOperations, undefined);
  assert.deepEqual(['A', 'B', 'late'].map((id) => read(id).deletion_group_id), ['del-a', 'del-a', 'del-a']);
  assert.equal(read('R').title, 'Renamed');
  send('undo', [{ type: 'trash.restore', payload: { id: 'del-a', at: 11 } }]);
  assert.equal(count('SELECT COUNT(*) AS n FROM nodes WHERE deleted_at IS NOT NULL'), 0);
  assert.equal(read('late').parent_node_id, 'B');
});

test('an operation sent again in another batch changes nothing more, and one that cannot be done fails no other write', () => {
  const trim = { type: 'node.trim', payload: { id: 'A', group_id: 'trim-a', at: 10 } };
  send('first', [trim]);
  const snapshot = read('A').trim_snapshot;
  assert.equal(send('second', [trim, { type: 'node.patch', payload: { id: 'B', title: 'Still written' } }]).refusedOperations, undefined);
  assert.equal(read('A').trim_snapshot, snapshot);
  const answer = send('third', [
    { type: 'node.trim', payload: { id: 'gone', group_id: 'g', at: 10 } },
    { type: 'trash.restore', payload: { id: 'nothing-there', at: 10 } },
    { type: 'node.patch', payload: { id: 'R', title: 'Written too' } },
  ]);
  assert.deepEqual(answer.refusedOperations, [
    { type: 'node.trim', reason: 'node_missing' }, { type: 'trash.restore', reason: 'group_missing' },
  ]);
  assert.equal(read('B').title, 'Still written');
  assert.equal(read('R').title, 'Written too');
});

test('an operation without a time or a group is refused whole', () => {
  for (const payload of [{ id: 'A', at: 10 }, { id: 'A', group_id: 'g' }, { id: 'A', group_id: ' ', at: 10 }]) {
    assert.throws(() => send(JSON.stringify(payload), [{ type: 'node.trim', payload }]), /needs a time and a deletion group/);
  }
  assert.throws(() => send('no-time', [{ type: 'trash.restore', payload: { id: 'g' } }]), /needs a time/);
  assert.equal(read('A').deleted_at, null);
});
