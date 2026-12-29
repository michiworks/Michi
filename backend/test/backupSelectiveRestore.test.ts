/**
 * Selective backups (services/backupArchive.ts, routes/backup.ts): an import
 * that restores only the chosen Workspaces and refuses a file cut short, and
 * maintenance transcripts, which neither an export nor a restore carries.
 * The picker and the exports' parts: backupSelectiveExport.test.ts.
 */
import assert from 'node:assert/strict';
import { gunzipSync, gzipSync } from 'node:zlib';
import { test } from 'node:test';
import { getDb } from '../src/services/db';
import { saveMessage, saveNode, saveTree } from '../src/services/dbRepository';
import { contents, count, exportArchive, importArchive, records, seedWorkspace, useBackupServer } from './helpers/selectiveBackup';

useBackupServer();

test('a restore takes only the Workspaces chosen from the file', async () => {
  seedWorkspace('ws-a', 'Alpha');
  seedWorkspace('ws-b', 'Beta');
  const archive = await exportArchive(['ws-a', 'ws-b']);
  const result = await importArchive(archive, ['ws-b']);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.workspaceCount, 1);
  const restored = result.body.workspaceIds['ws-b'] as string;
  assert.equal(count("SELECT COUNT(*) AS n FROM workspaces WHERE name = 'Beta'"), 2);
  assert.equal(count("SELECT COUNT(*) AS n FROM workspaces WHERE name = 'Alpha'"), 1);
  assert.equal(count('SELECT COUNT(*) AS n FROM messages m JOIN nodes n ON n.id = m.node_id WHERE n.workspace_id = ?', restored), 2);
});

/** A thread with a branch, both carrying the job marker the scheduler sets (saveNode keeps none). */
function seedJobThread(workspaceId: string, name: string, column: 'maintenance_job_id' | 'scheduled_only_job_id'): void {
  const root = `${workspaceId}-${name}`;
  const tree = `${workspaceId}-tree-${name}`;
  saveNode({ id: root, workspace_id: workspaceId, kind: 'chat', title: name, status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
  saveNode({ id: `${root}-branch`, workspace_id: workspaceId, parent_node_id: root, kind: 'chat', title: `${name} branch`, status: 'idle',
    minimized: 0, spawned_by_agent: 0, created_at: 2 });
  saveTree({ id: tree, workspace_id: workspaceId, root_node_id: root, name, last_active_at: 1, created_at: 1, archived_at: null });
  getDb().prepare(`UPDATE nodes SET tree_id = ?, ${column} = ? WHERE id IN (?, ?)`).run(tree, `job-${name}`, root, `${root}-branch`);
  saveMessage({ id: `${root}-m1`, node_id: root, role: 'user', content: `turns for ${name}`, seq: 0, created_at: 1 });
}

test('an export and its picker leave out maintenance transcripts and keep Scheduled-only runs', async () => {
  seedWorkspace('ws-a', 'Alpha');
  seedJobThread('ws-a', 'memory', 'maintenance_job_id');
  seedJobThread('ws-a', 'digest', 'scheduled_only_job_id');
  const measured = (await contents()).workspaces.find((workspace) => workspace.id === 'ws-a')!;
  assert.equal(measured.conversations, 2);
  const lines = records(await exportArchive(['ws-a']));
  assert.deepEqual(lines[0].workspaces, [{ id: 'ws-a', name: 'Alpha', conversations: 2, messages: 3 }]);
  const workspace = lines.find((line) => line.type === 'workspace')!;
  assert.deepEqual(workspace.trees.map((tree: { id: string }) => tree.id).sort(), ['ws-a-tree-digest', 'ws-a-tree-live']);
  assert.deepEqual(workspace.nodes.map((node: { id: string }) => node.id).sort(), ['ws-a-digest', 'ws-a-digest-branch', 'ws-a-live']);
  const rows = lines.filter((line) => line.type === 'messages').flatMap((line) => line.rows);
  assert.deepEqual(rows.map((row: { id: string }) => row.id).sort(), ['ws-a-digest-m1', 'ws-a-live-m1', 'ws-a-live-m2']);
});

test('a restore leaves out the maintenance transcripts a file made before still holds', async () => {
  seedWorkspace('ws-a', 'Alpha');
  const lines = records(await exportArchive(['ws-a']));
  const workspace = lines.find((line) => line.type === 'workspace')!;
  const [node] = workspace.nodes;
  const [tree] = workspace.trees;
  workspace.nodes.push(
    { ...node, id: 'ws-a-memory', tree_id: 'ws-a-tree-memory', title: 'Automatic memory · Dec 2, 05:20', maintenance_job_id: 'job-memory' },
    { ...node, id: 'ws-a-memory-branch', tree_id: 'ws-a-tree-memory', parent_node_id: 'ws-a-memory', title: 'branch',
      maintenance_job_id: 'job-memory' },
  );
  workspace.trees.push({ ...tree, id: 'ws-a-tree-memory', root_node_id: 'ws-a-memory', name: 'Automatic memory' });
  workspace.workspace.active_tree_id = 'ws-a-tree-memory';
  const messages = lines.find((line) => line.type === 'messages')!;
  messages.rows.push({ ...messages.rows[0], id: 'ws-a-memory-m1', node_id: 'ws-a-memory', content: 'turns' });
  const result = await importArchive(gzipSync(Buffer.from(`${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)));
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const restored = result.body.workspaceIds['ws-a'] as string;
  assert.deepEqual(getDb().prepare('SELECT title FROM nodes WHERE workspace_id = ? ORDER BY title').all(restored)
    .map((row) => (row as { title: string }).title), ['live']);
  assert.equal(count('SELECT COUNT(*) AS n FROM trees WHERE workspace_id = ?', restored), 1);
  assert.equal(count('SELECT COUNT(*) AS n FROM messages m JOIN nodes n ON n.id = m.node_id WHERE n.workspace_id = ?', restored), 2);
  assert.equal(count('SELECT COUNT(*) AS n FROM workspaces WHERE id = ? AND active_tree_id IS NULL', restored), 1);
});

test('a file cut short, damaged or naming no chosen Workspace is refused whole', async () => {
  seedWorkspace('ws-a', 'Alpha');
  const archive = await exportArchive(['ws-a']);
  const text = gunzipSync(archive).toString('utf8').trim().split('\n');
  const before = count('SELECT COUNT(*) AS n FROM workspaces');

  const cut = await importArchive(gzipSync(Buffer.from(`${text.slice(0, -1).join('\n')}\n`)));
  assert.equal(cut.status, 400);
  assert.match(cut.body.error, /incomplete/);
  const damaged = await importArchive(Buffer.concat([archive.subarray(0, 20), Buffer.from('not gzip at all')]));
  assert.equal(damaged.status, 400);
  const elsewhere = await importArchive(archive, ['ws-missing']);
  assert.equal(elsewhere.status, 400);
  assert.equal(count('SELECT COUNT(*) AS n FROM workspaces'), before);
});
