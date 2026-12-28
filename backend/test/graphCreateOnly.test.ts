import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, getDb, getDbPath, initDb } from '../src/services/db';
import { dbWorker, initDbWorker, shutdownDbWorker } from '../src/services/dbWorkerClient';
import { ensureDurableGraphNode } from '../src/services/graphCommands';
import type { EnsureDurableGraphNodeInput } from '../src/services/graphCommandTypes';
import { saveTree, saveWorkspace } from '../src/services/dbRepository';
import { structureEvents } from '../src/services/structureEvents';

test('main and worker create prerequisites without overwriting existing rows', async () => {
  const results: unknown[] = [];
  for (const worker of [false, true]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-graph-create-'));
    const previous = process.env.MICHI_DATA_DIR;
    process.env.MICHI_DATA_DIR = dir;
    closeDb(); initDb();
    if (worker) await initDbWorker(getDbPath());
    const ensure = (input: EnsureDurableGraphNodeInput) => worker
      ? dbWorker.ensureDurableGraphNode(input) : ensureDurableGraphNode(input);
    try {
      const stale: EnsureDurableGraphNodeInput = {
        workspace: { id: 'ws', name: 'Old', cwd: '/old', createdAt: 1, activeTreeId: 'tree', settings: { instructions: 'Old' } },
        tree: { id: 'tree', rootNodeId: 'root', name: 'Old tree', createdAt: 1, lastActiveAt: 2 },
        node: { id: 'root', treeId: 'tree', createdAt: 1 }, edges: [],
      };
      await ensure(stale);
      saveWorkspace({ id: 'ws', name: 'Current', cwd: '/current', folders: '["/current","/second"]',
        created_at: 1, updated_at: 3, active_tree_id: null, owner_user_id: 'owner',
        settings: '{"instructions":"Current","aiGlobalContext":false}', pinned_at: 4, archived_at: 5, deleted_at: 6 });
      saveTree({ id: 'tree', workspace_id: 'ws', root_node_id: 'root', name: 'Current tree',
        created_at: 1, last_active_at: 7, archived_at: 8, pinned_at: 9, rev: 10 });
      structureEvents.flush();
      const ops: string[] = [];
      const stop = structureEvents.subscribe({ send: frame => ops.push(...frame.changes.map(c => c.op)) });
      const before = getDb().prepare('SELECT * FROM workspaces WHERE id = ?').get('ws')!;
      const beforeTree = getDb().prepare('SELECT * FROM trees WHERE id = ?').get('tree')!;
      try {
        await ensure({ ...stale, ownerUserId: 'different', node: { id: 'child', treeId: 'tree', parentNodeId: 'root', createdAt: 11 } });
        structureEvents.flush();
        assert.deepEqual(ops, ['created'], 'only the new node is announced');
        const after = getDb().prepare('SELECT * FROM workspaces WHERE id = ?').get('ws')!;
        assert.deepEqual({ ...after, updated_at: before.updated_at }, { ...before, active_tree_id: 'tree' });
        assert.ok(Number(after.updated_at) >= 3);
        assert.deepEqual(getDb().prepare('SELECT * FROM trees WHERE id = ?').get('tree'), beforeTree);
        results.push({ workspace: { ...after, updated_at: 0 }, tree: beforeTree });
      } finally { stop(); }
      getDb().prepare('UPDATE workspaces SET owner_user_id = NULL WHERE id = ?').run('ws');
      await ensure({ ...stale, ownerUserId: 'owner' });
      assert.equal(getDb().prepare('SELECT owner_user_id FROM workspaces WHERE id = ?').get('ws')!.owner_user_id, 'owner');
    } finally {
      if (worker) await shutdownDbWorker();
      closeDb();
      if (previous === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = previous;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  assert.deepEqual(results[0], results[1]);
});
