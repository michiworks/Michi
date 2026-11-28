/**
 * The review tray's routes (routes/reviewDrafts.ts) over HTTP, with the real
 * Send service and an in-memory review service: what a card may add, one live toggle
 * per thread, drafts that stay while their write may have landed, a chat the
 * caller does not own reading as absent, and Send's 409 when the tray
 * changed after the approval.
 */

import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { closeDb, getDb, initDb } from '../src/services/db';
import { setupReviewDraftRoutes } from '../src/routes/reviewDrafts';
import { LOCAL_REVIEW_OWNER, setReviewDraftState } from '../src/services/review/draftsRepository';
import { createReviewSendService } from '../src/services/review/send';

let dataDir: string;
let server: ReturnType<typeof express.application.listen>;
let base: string;
let seq = 0;

async function start(): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const owner = req.header('x-user');
    if (owner) req.user = { id: owner, email: `${owner}@example.com` };
    next();
  });
  const send = createReviewSendService();
  app.use('/api', setupReviewDraftRoutes({ send: () => send }));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
}

async function call(method: string, route: string, body?: unknown, owner?: string): Promise<{ status: number; json: any }> {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: { 'content-type': 'application/json', ...(owner ? { 'x-user': owner } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : null };
}

const input = (patch: Record<string, unknown> = {}) => {
  seq += 1;
  return { id: `card-draft-${seq}`, kind: 'reply', sourceKey: 'cr:CR-100:base..3', chatNodeId: 'chat-1', threadId: 'r2p6', text: 'Fixed.', ...patch };
};

beforeEach(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-review-routes-'));
  process.env.MICHI_DATA_DIR = dataDir;
  closeDb();
  initDb();
  getDb().prepare("INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES ('ws-1', 'W', NULL, 1, 1)").run();
  getDb().prepare("INSERT INTO nodes (id, workspace_id) VALUES ('chat-1', 'ws-1')").run();
  seq = 0;
  await start();
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeDb();
  delete process.env.MICHI_CLOUD;
  delete process.env.MICHI_DATA_DIR;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('review draft routes', () => {
  test('adds, lists, edits and removes a draft in its chat', async () => {
    const added = await call('POST', '/review-drafts', input());
    assert.equal(added.status, 201);
    assert.equal(added.json.draft.state, 'pending');
    assert.equal(added.json.draft.workspaceId, 'ws-1');
    // The same add again (a retried request) answers the same draft.
    assert.equal((await call('POST', '/review-drafts', input({ id: added.json.draft.id }))).status, 200);
    assert.equal((await call('GET', '/review-drafts?chatNodeId=chat-1')).json.drafts.length, 1);
    const edited = await call('PATCH', `/review-drafts/${added.json.draft.id}`, { text: 'Fixed in r3.' });
    assert.equal(edited.json.draft.text, 'Fixed in r3.');
    assert.equal((await call('DELETE', `/review-drafts/${added.json.draft.id}`)).status, 204);
    assert.deepEqual((await call('GET', '/review-drafts')).json.drafts, []);
  });

  test('validates what a card may add', async () => {
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ kind: 'merge' }, /kind/],
      [{ threadId: 'thread-1' }, /ref, like r2p6/],
      [{ sourceKey: 'worktree:ws-1:HEAD' }, /CR source/],
      [{ text: '' }, /needs its text/],
      [{ kind: 'resolve', text: 'no' }, /has no text/],
      [{ kind: 'dismiss', threadId: undefined, text: undefined }, /names its finding/],
      [{ id: 'x' }, /id must be/],
      [{ extra: 1 }, /Unknown field/],
      [{ anchor: { path: 'a', side: 'up', startLine: 1, endLine: 1, lineText: '', contextBefore: [], contextAfter: [] } }, /side/],
      [{ text: 'x'.repeat(8001) }, /at most 8000/],
    ];
    for (const [patch, error] of cases) {
      const res = await call('POST', '/review-drafts', input(patch));
      assert.equal(res.status, 400, JSON.stringify(patch));
      assert.match(res.json.error, error);
    }
  });

  test('one live toggle per thread or finding', async () => {
    const first = await call('POST', '/review-drafts', input({ kind: 'resolve', text: undefined }));
    const again = await call('POST', '/review-drafts', input({ kind: 'resolve', text: undefined }));
    assert.equal(again.status, 200);
    assert.equal(again.json.draft.id, first.json.draft.id);
    const fix = await call('POST', '/review-drafts', input({ kind: 'fix', text: undefined, sourceKey: 'worktree:ws-1:HEAD', threadId: undefined, findingId: 'f1' }));
    assert.equal(fix.status, 201);
  });

  test('a draft whose write may have landed cannot be edited or removed', async () => {
    const { json } = await call('POST', '/review-drafts', input());
    for (const state of ['sending', 'unknown'] as const) {
      setReviewDraftState(LOCAL_REVIEW_OWNER, json.draft.id, { state }, 2);
      assert.equal((await call('PATCH', `/review-drafts/${json.draft.id}`, { text: 'Changed.' })).json.code, 'draft_busy');
      assert.equal((await call('DELETE', `/review-drafts/${json.draft.id}`)).json.code, 'draft_busy');
    }
    setReviewDraftState(LOCAL_REVIEW_OWNER, json.draft.id, { state: 'pending', remoteState: 'drafted', remoteRef: 'r2p8' }, 3);
    assert.equal((await call('DELETE', `/review-drafts/${json.draft.id}`)).status, 409);
  });

  test('a chat that does not exist, or another owner\'s, reads as absent', async () => {
    assert.equal((await call('POST', '/review-drafts', input({ chatNodeId: 'chat-nope' }))).status, 404);
    assert.equal((await call('GET', '/review-drafts?chatNodeId=chat-nope')).status, 404);
    assert.equal((await call('POST', '/review-drafts/send/prepare', { chatNodeId: 'chat-nope' })).status, 404);

    process.env.MICHI_CLOUD = '1';
    getDb().prepare("INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES ('ws-bob', 'B', 'bob', 1, 1)").run();
    getDb().prepare("INSERT INTO nodes (id, workspace_id) VALUES ('chat-bob', 'ws-bob')").run();
    const bobs = await call('POST', '/review-drafts', input({ chatNodeId: 'chat-bob' }), 'bob');
    assert.equal(bobs.status, 201);
    assert.equal((await call('POST', '/review-drafts', input({ chatNodeId: 'chat-bob' }), 'alice')).status, 404);
    assert.equal((await call('GET', '/review-drafts', undefined, 'alice')).json.drafts.length, 0);
    assert.equal((await call('DELETE', `/review-drafts/${bobs.json.draft.id}`, undefined, 'alice')).status, 404);
    assert.equal((await call('GET', '/review-drafts')).status, 401);
  });

  test('Send answers 409 when the tray changed after the approval, and sends the approved list', async () => {
    await call('POST', '/review-drafts', input({ kind: 'fix', findingId: 'finding-1', threadId: undefined, text: 'Fix the spelling.' }));
    const preview = (await call('POST', '/review-drafts/send/prepare', { chatNodeId: 'chat-1' })).json;
    assert.equal(preview.tray.length, 1);
    await call('POST', '/review-drafts', input({ kind: 'ask', threadId: undefined, text: 'Why is it optional?' }));
    const stale = await call('POST', '/review-drafts/send', { chatNodeId: 'chat-1', ids: preview.tray.map((d: { id: string }) => d.id), foreign: [], digest: preview.digest });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.code, 'tray_changed');

    const fresh = (await call('POST', '/review-drafts/send/prepare', { chatNodeId: 'chat-1' })).json;
    const sent = await call('POST', '/review-drafts/send', { chatNodeId: 'chat-1', ids: fresh.tray.map((d: { id: string }) => d.id), foreign: [], digest: fresh.digest });
    assert.equal(sent.status, 200);
    assert.deepEqual(sent.json.results.map((r: { state: string }) => r.state), ['sending', 'sending']);
  });
});
