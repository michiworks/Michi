/**
 * A window's context.upsert with `edited` writes only those fields of an
 * artifact already here (shared/src/workspaceWrites.ts ARTIFACT_EDIT_FIELDS).
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

const dir = mkdtempSync(path.join(tmpdir(), 'michi-artifact-edits-'));
process.env.MICHI_DATA_DIR = dir;

import { closeDb, getDb } from '../src/services/db';
import { applyWorkspaceCommands } from '../src/services/domainCommands';
import { listContexts, upsertAgentContextMetadata } from '../src/services/dbRepository';

let operation = 0;
const apply = (...commands: Array<[string, Record<string, unknown>]>) => applyWorkspaceCommands('ws', {
  operationId: `op-${operation += 1}`, artifactIdentity: 'id',
  commands: commands.map(([type, payload]) => ({ type, payload })) as never,
});
/** What a window that last read the artifact as `notes`, unpinned and 3 bytes long, holds of it. */
const stale = (change: Record<string, unknown>) => ({
  id: 'a', workspace_id: 'ws', name: 'notes', file_path: '/notes.md', size: 3, source: 'user', type: 'doc', kind: null, url: null,
  origin_node_id: null, origin_message_id: null, pinned_at: null, created_at: 1, updated_at: 1, ...change,
});
const artifact = (id = 'a') => listContexts('ws').find((row) => row.id === id)!;

beforeEach(() => {
  getDb().exec('DELETE FROM contexts; DELETE FROM context_tombstones; DELETE FROM workspaces;');
  apply(['workspace.create', { id: 'ws', name: 'W', created_at: 1, updated_at: 1 }], ['node.upsert', { id: 'n', workspace_id: 'ws', tree_id: null, kind: 'chat', created_at: 1 }],
    ['context.upsert', stale({ edited: [] })]);
});
after(() => { closeDb(); rmSync(dir, { recursive: true, force: true }); });

test('makes an artifact that is missing with everything it carries', () => {
  const row = artifact();
  assert.deepEqual([row.name, row.file_path, row.size, row.created_at], ['notes', '/notes.md', 3, 1]);
});

test('two windows that each changed one field keep both', () => {
  apply(['context.upsert', stale({ name: 'plan', updated_at: 5, edited: ['name'] })]);
  apply(['context.upsert', stale({ pinned_at: 7, updated_at: 7, edited: ['pinned_at'] })]);
  assert.deepEqual([artifact().name, artifact().pinned_at, artifact().updated_at], ['plan', 7, 7]);
  apply(['context.upsert', stale({ pinned_at: null, updated_at: 6, edited: ['pinned_at'] })]);
  assert.deepEqual([artifact().name, artifact().pinned_at, artifact().updated_at], ['plan', null, 7]);
});

test('what an agent saved since stays under a pin or a rename', () => {
  upsertAgentContextMetadata({ workspaceId: 'ws', nodeId: 'n', name: 'notes', filePath: '/v2/notes.md', size: 900 });
  apply(['context.upsert', stale({ name: 'plan', pinned_at: 7, edited: ['name', 'pinned_at'] })]);
  const row = artifact();
  assert.deepEqual([row.name, row.pinned_at, row.file_path, row.size, row.source, row.kind, row.origin_node_id],
    ['plan', 7, '/v2/notes.md', 900, 'agent', 'embedded', 'n']);
});

test('one with no edits writes nothing, and answers only for an artifact that is gone', () => {
  apply(['context.upsert', stale({ name: 'plan', pinned_at: 7, edited: ['name', 'pinned_at'] })]);
  const before = artifact();
  // Another artifact took the name it had: no matter, it is not renamed to it.
  apply(['context.upsert', stale({ id: 'b', edited: [] })]);
  const answer = apply(['context.upsert', stale({ size: 1, edited: [] })]);
  assert.deepEqual(artifact(), before);
  assert.deepEqual([answer.nameTakenContextIds, answer.goneContextIds], [undefined, undefined]);
  apply(['context.delete', { id: 'a' }]);
  assert.deepEqual(apply(['context.upsert', stale({ edited: [] })]).goneContextIds, ['a']);
});

test('a name another artifact holds is answered, and the pin beside it is written', () => {
  apply(['context.upsert', stale({ id: 'b', name: 'plan', edited: [] })]);
  const answer = apply(['context.upsert', stale({ name: 'plan', pinned_at: 7, edited: ['name', 'pinned_at'] })]);
  assert.deepEqual(answer.nameTakenContextIds, ['a']);
  assert.deepEqual([artifact().name, artifact().pinned_at], ['notes', 7]);
});

test('two artifacts can swap names in one batch by way of a third', () => {
  apply(['context.upsert', stale({ id: 'b', name: 'plan', edited: [] })]);
  const answer = apply(['context.upsert', stale({ name: 'plan', edited: ['name'] })], ['context.upsert', stale({ id: 'b', name: 'old plan', edited: ['name'] })]);
  assert.equal(answer.nameTakenContextIds, undefined);
  assert.deepEqual([artifact().name, artifact('b').name], ['plan', 'old plan']);
});

test('an older window, which names no edits, writes the whole row as before', () => {
  apply(['context.upsert', stale({ size: 4, pinned_at: 7 })]);
  assert.deepEqual([artifact().size, artifact().pinned_at], [4, 7]);
});

test('refuses a field no window edits', () => {
  assert.throws(() => apply(['context.upsert', stale({ size: 4, edited: ['size'] })]), /does not edit/);
  assert.equal(artifact().size, 3);
});
