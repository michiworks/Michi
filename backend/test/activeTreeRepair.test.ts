import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeDb, getDb, initDb } from '../src/services/db';
import { deleteTree, emptyWorkspaceTrash, getWorkspace } from '../src/services/dbRepository';
import { applyWorkspaceCommands } from '../src/services/domainCommands';
import { ensureDurableGraphNode } from '../src/services/graphCommands';

const MIGRATION = path.join(__dirname, '../src/db/migrations/0119_active_tree_follows_deleted_tree.sql');

function workspace(id: string, activeTreeId: string | null = null): void {
  getDb().prepare('INSERT INTO workspaces(id,name,active_tree_id,created_at,updated_at) VALUES (?,?,?,1,1)')
    .run(id, id, activeTreeId);
}

function tree(workspaceId: string, id: string, lastActiveAt: number): void {
  const root = `root-${id}`;
  getDb().prepare('INSERT INTO trees(id,workspace_id,root_node_id,last_active_at,created_at) VALUES (?,?,?,?,1)')
    .run(id, workspaceId, root, lastActiveAt);
  getDb().prepare("INSERT INTO nodes(id,workspace_id,tree_id,kind,status,created_at) VALUES (?,?,?,'chat','idle',1)")
    .run(root, workspaceId, id);
}

const activeTree = (id: string) => getWorkspace(id)?.active_tree_id ?? null;

/** What the Meta agent's conversations send: the workspace row's own active tree. */
function ensureNodeIn(workspaceId: string, nodeId: string, activeTreeId = activeTree(workspaceId)) {
  return ensureDurableGraphNode({
    workspace: { id: workspaceId, name: workspaceId, createdAt: 1, activeTreeId },
    tree: { id: `t-${nodeId}`, rootNodeId: nodeId, createdAt: 3, lastActiveAt: 3 },
    node: { id: nodeId, treeId: `t-${nodeId}`, kind: 'chat', createdAt: 3 },
    edges: [],
  });
}

describe('a workspace never keeps a deleted tree as its active tree', () => {
  let dir: string;
  let oldData: string | undefined;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-active-tree-repair-'));
    oldData = process.env.MICHI_DATA_DIR;
    process.env.MICHI_DATA_DIR = dir;
    closeDb(); initDb();
  });
  afterEach(() => {
    closeDb();
    if (oldData === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = oldData;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('deleting the active tree lands on the most recent other tree, and leaves other workspaces alone', () => {
    workspace('ws', 'active');
    tree('ws', 'active', 9);
    tree('ws', 'older', 1);
    tree('ws', 'newer', 2);
    workspace('other', 'mine');
    tree('other', 'mine', 1);
    deleteTree('active');
    assert.equal(activeTree('ws'), 'newer');
    assert.equal(activeTree('other'), 'mine');
    deleteTree('older');
    assert.equal(activeTree('ws'), 'newer');
  });

  test('one statement deleting the active tree and its first pick ends on a tree that is left, else none', () => {
    workspace('ws', 'active');
    tree('ws', 'active', 9);
    tree('ws', 'pick', 5);
    tree('ws', 'last', 1);
    getDb().prepare("DELETE FROM trees WHERE id IN ('active','pick')").run();
    assert.equal(activeTree('ws'), 'last');
    getDb().prepare("DELETE FROM trees WHERE workspace_id = 'ws'").run();
    assert.equal(activeTree('ws'), null);
  });

  test('emptying the Trash that held the active tree\'s root lets the next graph write in the workspace succeed', () => {
    workspace('ws', 'active');
    tree('ws', 'active', 9);
    tree('ws', 'rest', 1);
    getDb().prepare("UPDATE nodes SET deleted_at = 5 WHERE id = 'root-active'").run();
    emptyWorkspaceTrash('ws');
    assert.equal(activeTree('ws'), 'rest');
    assert.doesNotThrow(() => ensureNodeIn('ws', 'fresh'));
  });

  test('a graph write carrying an active tree no workspace has lands on the landing tree', () => {
    workspace('ws');
    tree('ws', 'rest', 1);
    getDb().prepare("UPDATE workspaces SET active_tree_id = 'gone' WHERE id = 'ws'").run();
    assert.doesNotThrow(() => ensureNodeIn('ws', 'fresh'));
    // The ensured tree is the most recently active now.
    assert.equal(activeTree('ws'), 't-fresh');
  });

  test('a graph write naming another workspace\'s tree is still refused', () => {
    workspace('ws');
    tree('ws', 'rest', 1);
    workspace('other', 'theirs');
    tree('other', 'theirs', 1);
    assert.throws(() => ensureNodeIn('ws', 'fresh', 'theirs'), { code: 'active_tree_workspace_mismatch' });
    assert.equal(activeTree('ws'), null);
  });

  test('workspace commands repair a stale window\'s deleted active tree and refuse a foreign one', () => {
    workspace('other', 'theirs');
    tree('other', 'theirs', 1);
    applyWorkspaceCommands('ws', {
      operationId: 'seed',
      commands: [
        { type: 'workspace.upsert', payload: { id: 'ws', name: 'ws', active_tree_id: 'tree-1' } },
        { type: 'tree.upsert', payload: { id: 'tree-1', workspace_id: 'ws', root_node_id: 'root', last_active_at: 1 } },
        { type: 'node.upsert', payload: { id: 'root', workspace_id: 'ws', tree_id: 'tree-1', parent_node_id: null } },
      ],
    });
    assert.doesNotThrow(() => applyWorkspaceCommands('ws', {
      operationId: 'stale',
      commands: [{ type: 'workspace.upsert', payload: { id: 'ws', name: 'renamed', active_tree_id: 'deleted-elsewhere' } }],
    }));
    assert.equal(getWorkspace('ws')?.name, 'renamed');
    assert.equal(activeTree('ws'), 'tree-1');
    assert.throws(() => applyWorkspaceCommands('ws', {
      operationId: 'foreign',
      commands: [{ type: 'workspace.upsert', payload: { id: 'ws', name: 'foreign', active_tree_id: 'theirs' } }],
    }), { code: 'active_tree_workspace_mismatch' });
    assert.equal(getWorkspace('ws')?.name, 'renamed');
  });

  test('the migration repairs workspaces already left dangling', () => {
    workspace('dangling', 'gone');
    tree('dangling', 'rest', 1);
    workspace('foreign', 'theirs');
    workspace('other');
    workspace('empty', 'gone');
    workspace('healthy', 'mine');
    tree('healthy', 'mine', 1);
    tree('healthy', 'later', 2);
    tree('other', 'theirs', 1);
    getDb().exec(fs.readFileSync(MIGRATION, 'utf8'));
    assert.equal(activeTree('dangling'), 'rest');
    assert.equal(activeTree('foreign'), null);
    assert.equal(activeTree('empty'), null);
    assert.equal(activeTree('healthy'), 'mine');
  });
});
