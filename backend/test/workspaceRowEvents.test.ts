import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  WORKSPACE_PATCH_FIELDS, WORKSPACE_SETTINGS_PATCH_FIELDS, TREE_PATCH_FIELDS,
  isWorkspaceStructureChange, type WorkspaceStructureChange,
} from 'michi-shared';
import { closeDb, initDb } from '../src/services/db';
import { saveWorkspace, saveTree } from '../src/services/dbRepository';
import { setAiGlobalContext } from '../src/services/repository/workspaceSettings';
import { recordWorkspaceRowChange, recordTreeRowChange, structureEvents } from '../src/services/structureEvents';

const workspace = {
  id: 'ws', name: 'Workspace', cwd: '/one', folders: '["/one"]', pinned_at: 1,
  settings: '{"instructions":"One","aiGlobalContext":false}',
  archived_at: null, deleted_at: null, created_at: 1, updated_at: 1,
};
const tree = { id: 'tree', workspace_id: 'ws', root_node_id: 'root', name: 'Tree',
  archived_at: null, pinned_at: 1, last_active_at: 1, created_at: 1 };
let dir: string;
let stop: () => void;
let changes: WorkspaceStructureChange[];
const delivered = () => {
  structureEvents.flush();
  return changes.splice(0);
};
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-row-events-'));
  process.env.MICHI_DATA_DIR = dir;
  closeDb(); initDb();
  saveWorkspace(workspace); saveTree(tree);
  structureEvents.flush();
  changes = [];
  stop = structureEvents.subscribe({ send: frame => changes.push(...frame.changes) });
});
afterEach(() => {
  stop(); structureEvents.flush(); closeDb(); fs.rmSync(dir, { recursive: true, force: true });
});

// This window's active tree is intentionally local; every other contract key must announce.
const unannounced: Record<string, string> = { active_tree_id: 'Each window keeps its own open tree.' };
const workspaceEdits: Record<string, { value: unknown; op: string }> = {
  name: { value: 'Two', op: 'renamed' }, cwd: { value: '/two', op: 'updated' },
  folders: { value: '["/one","/two"]', op: 'updated' }, pinned_at: { value: null, op: 'updated' },
  archived_at: { value: 2, op: 'archived' }, deleted_at: { value: 2, op: 'deleted' },
  settings: { value: '{"instructions":"Two"}', op: 'updated' },
};
for (const key of WORKSPACE_PATCH_FIELDS) test(`workspace contract announces ${key}`, () => {
  if (unannounced[key]) {
    const after = { ...workspace, active_tree_id: 'another' };
    recordWorkspaceRowChange(workspace, after);
    assert.deepEqual(delivered(), []);
    return;
  }
  const edit = workspaceEdits[key];
  assert.ok(edit, `No announcement case for workspace.${key}`);
  recordWorkspaceRowChange(workspace, { ...workspace, [key]: edit.value });
  assert.deepEqual(delivered().map(c => c.op), [edit.op]);
});
for (const key of WORKSPACE_SETTINGS_PATCH_FIELDS) test(`settings contract announces ${key}`, () => {
  const edits: Record<string, unknown> = { instructions: 'Two', aiGlobalContext: null };
  assert.ok(key in edits, `No announcement case for settings.${key}`);
  const settings = { ...JSON.parse(workspace.settings), [key]: edits[key] };
  recordWorkspaceRowChange(workspace, { ...workspace, settings: JSON.stringify(settings) });
  assert.deepEqual(delivered().map(c => c.op), ['updated']);
});
for (const key of TREE_PATCH_FIELDS) test(`tree contract announces ${key}`, () => {
  const edits: Record<string, { value: unknown; op: string }> = {
    name: { value: 'Two', op: 'renamed' }, archived_at: { value: 2, op: 'archived' },
    pinned_at: { value: null, op: 'updated' }, root_node_id: { value: 'another', op: 'updated' },
  };
  assert.ok(edits[key], `No announcement case for tree.${key}`);
  recordTreeRowChange(tree, { ...tree, [key]: edits[key].value });
  const result = delivered();
  assert.deepEqual(result.map(c => c.op), [edits[key].op]);
  assert.ok(result.every(isWorkspaceStructureChange));
});

test('omitted row fields announce nothing; one write emits at most one updated', () => {
  recordWorkspaceRowChange(workspace, { id: 'ws', name: workspace.name });
  recordTreeRowChange(tree, { id: 'tree', workspace_id: 'ws' });
  assert.deepEqual(delivered(), []);
  recordWorkspaceRowChange(workspace, { ...workspace, cwd: '/two', folders: null, pinned_at: null, settings: null });
  recordTreeRowChange(tree, { ...tree, root_node_id: 'another', pinned_at: null });
  assert.deepEqual(delivered().map(c => [c.entity, c.op]), [['workspace', 'updated'], ['tree', 'updated']]);
});

test('row saves compare stored fields, including clears supplied by SQL defaults', () => {
  saveWorkspace(workspace); saveTree(tree);
  assert.deepEqual(delivered(), []);
  const { cwd: _cwd, folders: _folders, pinned_at: _pin, ...clearedWorkspace } = workspace;
  const { pinned_at: _treePin, ...clearedTree } = tree;
  saveWorkspace(clearedWorkspace); saveTree(clearedTree);
  assert.deepEqual(delivered().map(c => [c.entity, c.op]), [['workspace', 'updated'], ['tree', 'updated']]);
});

test('direct AI context writes announce changes, but not no-ops or missing rows', () => {
  setAiGlobalContext('ws', true);
  assert.deepEqual(delivered().map(c => c.op), ['updated']);
  setAiGlobalContext('ws', true);
  setAiGlobalContext('missing', false);
  assert.deepEqual(delivered(), []);
  setAiGlobalContext('ws', false);
  assert.deepEqual(delivered().map(c => c.op), ['updated']);
});
