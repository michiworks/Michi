/**
 * GET /workspaces/:workspaceId/page-directory (unified pages): every live
 * page of the workspace, saved and native, newest first, paged and searched
 * by title, old @name and path; and the unifiedPages capability that tells a
 * frontend the backend has it.
 */
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, beforeEach, test } from 'node:test';
import { PAGE_DIRECTORY_LIMIT, savedPageIdFor, type PageDirectoryResult } from 'michi-shared';
import { LOCAL_AGENT_OWNER_ID } from '../src/services/agentOwner';
import { closeDb, getDb, initDb } from '../src/services/db';
import { saveContext, saveWorkspace, type ContextRow } from '../src/services/dbRepository';
import { createPage, deletePage } from '../src/services/pages/repository';
import { unifiedPagesFeature } from '../src/services/pages/savedPages';
import { setupPagesRoutes } from '../src/routes/pages';
import { setupPersistenceRoutes } from '../src/routes/persistence';

let dataDir: string;
let server: Server | undefined;
let baseUrl = '';

beforeEach(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-page-directory-'));
  process.env.MICHI_DATA_DIR = dataDir;
  delete process.env.MICHI_CLOUD;
  closeDb();
  initDb();
  saveWorkspace({ id: 'ws-a', name: 'A', created_at: 1, updated_at: 1 });
  saveWorkspace({ id: 'ws-b', name: 'B', created_at: 1, updated_at: 1 });
  unifiedPagesFeature.apply({ enableUnifiedPages: true });
  const app = express();
  app.use(express.json());
  app.use('/api', setupPagesRoutes());
  app.use('/api', setupPersistenceRoutes());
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

function artifact(id: string, overrides: Partial<ContextRow>): ContextRow {
  return { id, workspace_id: 'ws-a', name: id, file_path: '', size: 1, auto_inject: 0, source: 'user', created_at: 1, updated_at: 1, ...overrides };
}

async function directory(query = '', workspaceId = 'ws-a'): Promise<{ status: number; body: PageDirectoryResult }> {
  const response = await fetch(`${baseUrl}/workspaces/${workspaceId}/page-directory${query}`);
  return { status: response.status, body: await response.json() as PageDirectoryResult };
}

test('lists saved and native pages of the workspace, newest first, with what each shows as', async () => {
  createPage({ workspaceId: 'ws-a', ownerUserId: LOCAL_AGENT_OWNER_ID, title: 'Plans', now: 300 });
  const trashed = createPage({ workspaceId: 'ws-a', ownerUserId: LOCAL_AGENT_OWNER_ID, title: 'Old', now: 50 });
  deletePage(trashed.id, LOCAL_AGENT_OWNER_ID);
  createPage({ workspaceId: 'ws-b', ownerUserId: LOCAL_AGENT_OWNER_ID, title: 'Elsewhere', now: 900 });
  saveContext(artifact('ctx-proto', { name: 'prototype', file_path: 'out/prototype.html', origin_node_id: 'n-chat', updated_at: 400 }));
  saveContext(artifact('ctx-spec', { name: 'spec', file_path: '', url: 'https://example.com/spec', type: 'link', updated_at: 200 }));
  saveContext(artifact('ctx-shot', { name: 'shot', file_path: '.attachments/shot.png', type: 'image', updated_at: 100 }));
  const { status, body } = await directory();
  assert.equal(status, 200);
  assert.equal(body.nextCursor, null);
  assert.deepEqual(body.items.map((item) => [item.title, item.kind, item.collection]), [
    ['prototype', 'html', 'saved'], ['Plans', 'page', null], ['spec', 'link', 'saved'], ['shot', 'image', 'saved'],
  ]);
  assert.deepEqual(body.items[0], {
    id: savedPageIdFor('ctx-proto'), workspaceId: 'ws-a', title: 'prototype', kind: 'html', collection: 'saved',
    path: 'out/prototype.html', aliases: ['prototype'], originNodeId: 'n-chat', notesCount: 0, updatedAt: 400,
  });
  assert.equal(body.items[2]?.url, 'https://example.com/spec');
  assert.deepEqual(body.items[1]?.aliases, []);
});

test('q matches a title, an old @name or a path, ignoring case', async () => {
  createPage({ workspaceId: 'ws-a', ownerUserId: LOCAL_AGENT_OWNER_ID, title: 'Release Plan', now: 300 });
  saveContext(artifact('ctx-proto', { name: 'prototype', file_path: 'out/Landing.html', updated_at: 400 }));
  getDb().prepare('UPDATE pages SET title=? WHERE id=?').run('Landing page', savedPageIdFor('ctx-proto'));
  const ids = async (q: string) => (await directory(`?q=${encodeURIComponent(q)}`)).body.items.map((item) => item.title);
  assert.deepEqual(await ids('release'), ['Release Plan']);
  assert.deepEqual(await ids('PROTOTYPE'), ['Landing page']);
  assert.deepEqual(await ids('out/landing'), ['Landing page']);
  assert.deepEqual(await ids('nothing'), []);
  assert.equal((await directory(`?q=${'x'.repeat(201)}`)).status, 400);
  assert.equal((await directory('?limit=5')).status, 400);
});

test('pages through with nextCursor, PAGE_DIRECTORY_LIMIT at a time', async () => {
  const insert = getDb().prepare(`INSERT INTO pages(id,owner_user_id,workspace_id,parent_id,position,title,blocks,updated_at,created_at)
    VALUES(?,?,?,NULL,?,?,'[]',?,1)`);
  const total = PAGE_DIRECTORY_LIMIT + 5;
  for (let index = 0; index < total; index++) insert.run(`pg-${String(index).padStart(3, '0')}`, LOCAL_AGENT_OWNER_ID, 'ws-a', index, `Page ${index}`, index % 3);
  const first = await directory();
  assert.equal(first.body.items.length, PAGE_DIRECTORY_LIMIT);
  assert.ok(first.body.nextCursor);
  const second = await directory(`?cursor=${encodeURIComponent(first.body.nextCursor!)}`);
  assert.equal(second.body.nextCursor, null);
  const all = [...first.body.items, ...second.body.items];
  assert.equal(new Set(all.map((item) => item.id)).size, total);
  assert.deepEqual(all.map((item) => item.updatedAt), [...all.map((item) => item.updatedAt)].sort((a, b) => b - a));
  assert.equal((await directory('?cursor=nope')).status, 400);
});

test('another owner\'s workspace is not found; the tree list still leaves saved pages out', async () => {
  saveWorkspace({ id: 'ws-cloud', name: 'Cloud', created_at: 1, updated_at: 1, owner_user_id: 'alice' });
  process.env.MICHI_CLOUD = '1';
  try {
    assert.equal((await directory('', 'ws-cloud')).status, 404);
  } finally {
    delete process.env.MICHI_CLOUD;
  }
  saveContext(artifact('ctx-doc', { file_path: '.contexts/doc.md' }));
  const tree = await (await fetch(`${baseUrl}/workspaces/ws-a/pages`)).json() as { items: unknown[] };
  assert.deepEqual(tree.items, []);
});

test('the capability says unifiedPages v1 only while the switch is on', async () => {
  const capabilities = async () => await (await fetch(`${baseUrl}/persistence/capabilities`)).json() as Record<string, unknown>;
  assert.equal((await capabilities()).unifiedPages, 'v1');
  unifiedPagesFeature.apply({ enableUnifiedPages: false });
  assert.equal('unifiedPages' in await capabilities(), false);
});
