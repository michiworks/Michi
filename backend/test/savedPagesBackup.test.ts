/**
 * Backup v3 (routes/backup.ts, unified pages): an export carries the notes
 * on Artifacts' pages by context id and says version 3 only when it has
 * some; an import restores the Artifacts as before and puts the notes back
 * on their pages through the new context ids. Version 2 is unchanged.
 */
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, beforeEach, test } from 'node:test';
import { CHECKIN_NODE_PREFIX, savedPageIdFor } from 'michi-shared';
import { setupBackupRoutes, type BackupPayload } from '../src/routes/backup';
import { LOCAL_AGENT_OWNER_ID } from '../src/services/agentOwner';
import { closeDb, getDb, initDb } from '../src/services/db';
import { listContexts, saveContext, saveWorkspace, type ContextRow } from '../src/services/dbRepository';
import { unifiedPagesFeature } from '../src/services/pages/savedPages';
import { SAVED_SOURCE_BLOCK_ID } from 'michi-shared';

let dataDir: string;
let server: Server | undefined;
let baseUrl = '';

beforeEach(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-saved-backup-'));
  process.env.MICHI_DATA_DIR = dataDir;
  delete process.env.MICHI_CLOUD;
  closeDb();
  initDb();
  saveWorkspace({ id: 'ws-a', name: 'A', created_at: 1, updated_at: 1 });
  unifiedPagesFeature.apply({ enableUnifiedPages: true });
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use('/api', setupBackupRoutes());
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server!.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/api`;
});

afterEach(async () => {
  if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
  server = undefined;
  unifiedPagesFeature.apply(null);
  closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function artifact(id: string): void {
  saveContext({ id, workspace_id: 'ws-a', name: id, file_path: `.contexts/${id}.md`, size: 1, auto_inject: 0, source: 'user',
    type: 'doc', kind: 'embedded', created_at: 1, updated_at: 2 } as ContextRow);
}

function setBlocks(pageId: string, blocks: unknown[]): void {
  getDb().prepare('UPDATE pages SET blocks=? WHERE id=?').run(JSON.stringify(blocks), pageId);
}

function blocksOf(pageId: string): Array<Record<string, unknown>> {
  return JSON.parse((getDb().prepare('SELECT blocks FROM pages WHERE id=?').get(pageId) as { blocks: string }).blocks);
}

async function exported(): Promise<BackupPayload> {
  const response = await fetch(`${baseUrl}/backup/export`);
  assert.equal(response.status, 200);
  return await response.json() as BackupPayload;
}

async function imported(body: unknown): Promise<{ status: number; body: { workspaceIds: Record<string, string>; error?: string } }> {
  const response = await fetch(`${baseUrl}/backup/import`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() as { workspaceIds: Record<string, string> } };
}

const source = (id: string) => blocksOf(savedPageIdFor(id))[0];
const note = { id: 'note-1', rev: 1, type: 'markdown', text: 'Check the totals', sources: [{ nodeId: 'n-chat', turnId: 't', assistantId: 'a' }] };

test('v3 carries the notes of Artifacts\' pages, and an import puts them back on the new pages', async () => {
  artifact('ctx-noted');
  artifact('ctx-bare');
  setBlocks(savedPageIdFor('ctx-noted'), [source('ctx-noted'), note,
    { id: 'note-link', rev: 1, type: 'page-link', pageId: 'pg-elsewhere' },
    { id: 'note-checkin', rev: 1, type: 'markdown', text: 'From a check-in', sources: [{ nodeId: `${CHECKIN_NODE_PREFIX}x`, turnId: 't', assistantId: 'a' }] },
  ]);
  const backup = await exported();
  assert.equal(backup.version, 3);
  assert.deepEqual(backup.workspaces[0]?.savedPageNotes, { 'ctx-noted': [{ id: 'note-1', rev: 1, type: 'markdown', text: 'Check the totals' }] });

  const result = await imported(backup);
  assert.equal(result.status, 200);
  const restoredWorkspace = result.body.workspaceIds['ws-a']!;
  const restored = listContexts(restoredWorkspace).find((row) => row.name === 'ctx-noted')!;
  assert.notEqual(restored.id, 'ctx-noted');
  const blocks = blocksOf(savedPageIdFor(restored.id));
  assert.deepEqual(blocks.map((block) => block.id), [SAVED_SOURCE_BLOCK_ID, 'note-1']);
  assert.equal(blocks[1]?.text, 'Check the totals');
  const bare = listContexts(restoredWorkspace).find((row) => row.name === 'ctx-bare')!;
  assert.equal(blocksOf(savedPageIdFor(bare.id)).length, 1);
});

test('pinned and done notes travel with their marks beside them, so a backend without the fields keeps the notes', async () => {
  artifact('ctx-noted');
  const anchor = { kind: 'text', exact: 'Check the totals' };
  setBlocks(savedPageIdFor('ctx-noted'), [source('ctx-noted'), { ...note, anchor, resolved: true }, { id: 'note-2', rev: 1, type: 'markdown', text: 'Plain' }]);
  const backup = await exported();
  // The note blocks themselves are what an older backend reads, and takes.
  assert.deepEqual(backup.workspaces[0]?.savedPageNotes?.['ctx-noted'],
    [{ id: 'note-1', rev: 1, type: 'markdown', text: 'Check the totals' }, { id: 'note-2', rev: 1, type: 'markdown', text: 'Plain' }]);
  assert.deepEqual(backup.workspaces[0]?.savedPageNoteMarks, { 'ctx-noted': { 'note-1': { anchor, resolved: true } } });

  const restoredId = (result: Awaited<ReturnType<typeof imported>>) =>
    listContexts(result.body.workspaceIds['ws-a']!).find((row) => row.name === 'ctx-noted')!.id;
  const withMarks = blocksOf(savedPageIdFor(restoredId(await imported(backup))));
  assert.deepEqual(withMarks[1], { id: 'note-1', rev: 1, type: 'markdown', text: 'Check the totals', anchor, resolved: true });
  // As a backend that knows nothing of marks reads it: the notes come back, on the whole page.
  const { savedPageNoteMarks: _marks, ...older } = backup.workspaces[0]!;
  const withoutMarks = blocksOf(savedPageIdFor(restoredId(await imported({ ...backup, workspaces: [older] }))));
  assert.deepEqual(withoutMarks.slice(1).map((block) => [block.id, block.anchor, block.resolved]), [['note-1', undefined, undefined], ['note-2', undefined, undefined]]);
});

test('without notes an export is still version 2, and a v2 import restores Artifacts as before', async () => {
  artifact('ctx-bare');
  const backup = await exported();
  assert.equal(backup.version, 2);
  assert.equal('savedPageNotes' in backup.workspaces[0]!, false);
  unifiedPagesFeature.apply({ enableUnifiedPages: false });
  const result = await imported(backup);
  assert.equal(result.status, 200);
  const restored = listContexts(result.body.workspaceIds['ws-a']!);
  assert.deepEqual(restored.map((row) => [row.name, row.page_id]), [['ctx-bare', null]]);
});

test('a v3 import restores notes with the switch off, skipping what is not a note', async () => {
  artifact('ctx-noted');
  setBlocks(savedPageIdFor('ctx-noted'), [source('ctx-noted'), note]);
  const backup = await exported();
  unifiedPagesFeature.apply({ enableUnifiedPages: false });
  backup.workspaces[0]!.savedPageNotes!['ctx-noted']!.push({ id: 'bad', rev: 1, type: 'nope' }, { id: 'note-1', rev: 1, type: 'markdown', text: 'dup' });
  backup.workspaces[0]!.savedPageNotes!['ctx-missing'] = [note];
  const result = await imported(backup);
  assert.equal(result.status, 200);
  const restored = listContexts(result.body.workspaceIds['ws-a']!)[0]!;
  assert.deepEqual(blocksOf(savedPageIdFor(restored.id)).map((block) => block.id), [SAVED_SOURCE_BLOCK_ID, 'note-1']);
  assert.equal((await imported({ ...backup, version: 4 })).status, 400);
  assert.equal(LOCAL_AGENT_OWNER_ID, (getDb().prepare('SELECT owner_user_id FROM pages WHERE id=?').get(savedPageIdFor(restored.id)) as { owner_user_id: string }).owner_user_id);
});
