import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import express from 'express';
import { NO_APPLIED_TURN_CURSOR } from 'michi-shared';
import { chatHub } from '../src/agents/chatHub';
import { trackSessionState, untrackSessionState } from '../src/agents/sessionStateFeed';
import type { AgentSession } from '../src/agents/types';
import { setupMichiRoutes } from '../src/routes/michi';
import type { ChatManager } from '../src/services/chatManager';
import { closeDb, getDb, initDb } from '../src/services/db';
import { saveNode, saveTree, saveWorkspace } from '../src/services/dbRepository';

async function listen(t: { after: (fn: () => Promise<void> | void) => void }, ownerUserId?: string): Promise<string> {
  const app = express();
  app.use(express.json());
  if (ownerUserId) {
    app.use((req, _res, next) => {
      req.user = { id: ownerUserId, email: `${ownerUserId}@example.test` };
      next();
    });
  }
  app.use('/api', setupMichiRoutes({} as ChatManager));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
}

/** Read SSE frames until `done` holds or the stream ends; resolves the frames read. */
async function readFrames(response: Response, done: (frames: string[]) => boolean): Promise<{ frames: string[]; ended: boolean }> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const frames: string[] = [];
  for (;;) {
    let chunk: Awaited<ReturnType<typeof reader.read>>;
    try {
      chunk = await reader.read();
    } catch {
      return { frames, ended: true };
    }
    if (chunk.done) return { frames, ended: true };
    buffer += decoder.decode(chunk.value, { stream: true });
    let split = buffer.indexOf('\n\n');
    while (split >= 0) {
      frames.push(buffer.slice(0, split));
      buffer = buffer.slice(split + 2);
      split = buffer.indexOf('\n\n');
    }
    if (done(frames)) {
      await reader.cancel();
      return { frames, ended: false };
    }
  }
}

// 2026-11-09: the feed's opening replay (one ~54 KB session_state per live
// Claude session) passed 1 MiB in one tick; the old limit destroyed every
// subscription ~100 ms in, so self-turns never reached a window.
test('the background feed keeps a multi-megabyte opening replay over a real socket', async (t) => {
  const text = 'x'.repeat(52_000);
  const subscribe = t.mock.method(chatHub, 'subscribeBackground', (sub: Parameters<typeof chatHub.subscribeBackground>[0]) => {
    for (let seq = 0; seq < 100; seq += 1) {
      sub.send('n-burst', { event: 'chunk', data: { chatId: 'n-burst', nodeId: 'n-burst', turnId: 'self-burst', assistantId: 'a', seq, text } }, true);
    }
    return () => {};
  });
  t.after(() => subscribe.mock.restore());
  const base = await listen(t);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const response = await fetch(`${base}/chats/background/subscribe`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cursors: {}, includeForeground: true }), signal: controller.signal,
  });
  assert.equal(response.status, 200);
  const chunks = (frames: string[]) => frames.filter((frame) => frame.startsWith('event: chunk\n')).length;
  const { frames, ended } = await readFrames(response, (read) => chunks(read) === 100);
  assert.equal(ended, false, 'the subscription is still open');
  assert.equal(chunks(frames), 100, 'every replayed frame arrived');
});

test('the feed sends each session\'s state without prompts or skill descriptions', async (t) => {
  const session = {
    id: 'n-state', runtimeId: 'claude', getHistory: () => [], getPendingAssistant: () => undefined,
    send: () => { throw new Error('not sent'); }, cancel: () => {},
    getSessionState: () => ({ runtimeId: 'claude', modelId: 'opus', commands: [
      { name: 'status', description: 'Show the session', kind: 'command' },
      { name: 'review', description: 'Review a change in depth', kind: 'skill', argumentHint: '<pr>' },
      { name: 'notes', description: 'A saved prompt', kind: 'prompt' },
    ] }),
  } as AgentSession;
  trackSessionState(session, null);
  t.after(() => untrackSessionState('n-state'));
  const base = await listen(t);
  const response = await fetch(`${base}/chats/background/subscribe`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cursors: {} }),
  });
  const isState = (frame: string) => frame.startsWith('event: session_state\n') && frame.includes('"n-state"');
  const { frames } = await readFrames(response, (read) => read.some(isState));
  const data = JSON.parse(frames.find(isState)!.split('\ndata: ')[1]);
  assert.deepEqual(data, {
    runtimeId: 'claude', modelId: 'opus', nodeId: 'n-state', chatId: 'n-state',
    commands: [
      { name: 'status', description: 'Show the session', kind: 'command' },
      { name: 'review', kind: 'skill', argumentHint: '<pr>' },
    ],
  });
  assert.equal(session.getSessionState!().commands?.length, 3, 'in-process subscribers keep the whole state');
});

test('a no-applied-turn cursor is answered with a gap when SQLite holds a turn', () => {
  const gaps: Array<[string, { turnId: string; seq: number }]> = [];
  const detach = chatHub.subscribeBackground({
    includeForeground: true,
    send: () => {},
    gap: (chatId, cursor) => { gaps.push([chatId, cursor]); },
    close: () => {},
  }, {
    cursors: { 'chat-ran-away': { ...NO_APPLIED_TURN_CURSOR }, 'chat-never-ran': { ...NO_APPLIED_TURN_CURSOR } },
    durableCursors: { 'chat-ran-away': { turnId: 'turn-1', seq: 7 } },
  });
  detach();
  assert.deepEqual(gaps, [['chat-ran-away', { turnId: 'turn-1', seq: 7 }]]);
});

describe('durable cursors over HTTP', () => {
  let dir = '';
  const previousDataDir = process.env.MICHI_DATA_DIR;
  const previousCloud = process.env.MICHI_CLOUD;

  before(() => {
    delete process.env.MICHI_CLOUD;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-feed-catch-up-'));
    process.env.MICHI_DATA_DIR = dir;
    closeDb();
    initDb();
    saveWorkspace({ id: 'ws', name: 'Workspace', owner_user_id: 'alice', created_at: 1, updated_at: 1 });
    saveTree({ id: 'tree', workspace_id: 'ws', root_node_id: 'n-ran', created_at: 1, last_active_at: 1 });
    saveNode({ id: 'n-ran', workspace_id: 'ws', tree_id: 'tree', parent_node_id: null, kind: 'chat', title: 'ran',
      status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1, last_applied_turn_id: 'turn-9', last_applied_seq: 12 });
    saveNode({ id: 'n-new', workspace_id: 'ws', tree_id: 'tree', parent_node_id: 'n-ran', kind: 'chat', title: 'new',
      status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 2 });
    const largeText = 'unused node content '.repeat(50_000);
    saveNode({ id: 'n-heavy', workspace_id: 'ws', tree_id: 'tree', parent_node_id: 'n-ran', kind: 'chat', title: 'heavy',
      status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 3, last_applied_turn_id: 'turn-heavy', last_applied_seq: 0,
      acp_session_id: 'acp-heavy', external_session_id: 'native-heavy',
      branch_overview: largeText, digest: largeText, composer_draft: largeText, follow_ups: largeText });
    saveNode({ id: 'n-purged', workspace_id: 'ws', tree_id: 'tree', parent_node_id: 'n-ran', kind: 'chat', title: 'purged',
      status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 4, last_applied_turn_id: 'turn-purged', last_applied_seq: 8,
      acp_session_id: 'acp-purged' });
    getDb().prepare('UPDATE nodes SET purged_at = ? WHERE id = ?').run(5, 'n-purged');
    saveWorkspace({ id: 'ws-bob', name: 'Bob workspace', owner_user_id: 'bob', created_at: 1, updated_at: 1 });
    saveTree({ id: 'tree-bob', workspace_id: 'ws-bob', root_node_id: 'n-bob', created_at: 1, last_active_at: 1 });
    saveNode({ id: 'n-bob', workspace_id: 'ws-bob', tree_id: 'tree-bob', parent_node_id: null, kind: 'chat', title: 'private',
      status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1, last_applied_turn_id: 'turn-bob', last_applied_seq: 9,
      acp_session_id: 'acp-bob', external_session_id: 'native-bob' });
  });

  after(() => {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
    if (previousDataDir === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = previousDataDir;
    if (previousCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = previousCloud;
  });

  test('POST /chats/background/cursors answers what SQLite applied, for known chats only', async (t) => {
    const base = await listen(t);
    const response = await fetch(`${base}/chats/background/cursors`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatIds: ['n-ran', 'n-new', 'n-missing', 42, ''] }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { cursors: { 'n-ran': { turnId: 'turn-9', seq: 12, nodeId: 'n-ran' } } });

    const invalid = await fetch(`${base}/chats/background/cursors`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chatIds: 'n-ran' }),
    });
    assert.equal(invalid.status, 400);
  });

  test('cloud mode answers only an authenticated owner', async (t) => {
    process.env.MICHI_CLOUD = '1';
    t.after(() => { delete process.env.MICHI_CLOUD; });
    const base = await listen(t);
    const response = await fetch(`${base}/chats/background/cursors`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chatIds: ['n-ran'] }),
    });
    assert.equal(response.status, 401);
  });

  test('cursors resolve runtime aliases without exposing large node content or purged chats', async (t) => {
    const base = await listen(t);
    const response = await fetch(`${base}/chats/background/cursors`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatIds: ['n-heavy', 'acp-heavy', 'native-heavy', 'n-purged', 'acp-purged'] }),
    });
    assert.equal(response.status, 200);
    const cursor = { turnId: 'turn-heavy', seq: 0, nodeId: 'n-heavy' };
    assert.deepEqual(await response.json(), { cursors: { 'n-heavy': cursor, 'acp-heavy': cursor, 'native-heavy': cursor } });
  });

  test('cloud cursor reads resolve aliases only within the authenticated owner', async (t) => {
    process.env.MICHI_CLOUD = '1';
    t.after(() => { delete process.env.MICHI_CLOUD; });
    const base = await listen(t, 'alice');
    const response = await fetch(`${base}/chats/background/cursors`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatIds: ['acp-heavy', 'n-new', 'n-bob', 'acp-bob', 'native-bob', 'n-purged'] }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { cursors: { 'acp-heavy': { turnId: 'turn-heavy', seq: 0, nodeId: 'n-heavy' } } });
  });

  test('cloud subscription recovery excludes other owners and purged chats before replay', async (t) => {
    process.env.MICHI_CLOUD = '1';
    t.after(() => { delete process.env.MICHI_CLOUD; });
    const subscribeBackground = chatHub.subscribeBackground.bind(chatHub);
    let recovery: Parameters<typeof chatHub.subscribeBackground>[1];
    t.mock.method(chatHub, 'subscribeBackground', (...[subscriber, options]: Parameters<typeof chatHub.subscribeBackground>) => {
      recovery = options;
      return subscribeBackground(subscriber, options);
    });
    const base = await listen(t, 'alice');
    const response = await fetch(`${base}/chats/background/subscribe`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cursors: {
        'native-heavy': NO_APPLIED_TURN_CURSOR, 'n-new': NO_APPLIED_TURN_CURSOR,
        'n-bob': NO_APPLIED_TURN_CURSOR, 'acp-bob': NO_APPLIED_TURN_CURSOR, 'acp-purged': NO_APPLIED_TURN_CURSOR,
      }, includeForeground: true }),
    });
    assert.equal(response.status, 200);
    const isGap = (frame: string) => frame.startsWith('event: background_sync_required\n');
    const { frames } = await readFrames(response, (read) => read.some(isGap));
    assert.deepEqual(recovery, {
      cursors: { 'native-heavy': NO_APPLIED_TURN_CURSOR, 'n-new': NO_APPLIED_TURN_CURSOR },
      durableCursors: { 'native-heavy': { turnId: 'turn-heavy', seq: 0 } },
    });
    const gaps = frames.filter(isGap).map((frame) => JSON.parse(frame.split('\ndata: ')[1]));
    assert.deepEqual(gaps, [{ chatId: 'native-heavy', nodeId: 'n-heavy', turnId: 'turn-heavy', seq: 0 }]);
  });

  test('a window that knows a chat without its turn gets a replay gap on subscribe', async (t) => {
    const base = await listen(t);
    const controller = new AbortController();
    t.after(() => controller.abort());
    const response = await fetch(`${base}/chats/background/subscribe`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cursors: { 'n-ran': NO_APPLIED_TURN_CURSOR, 'n-new': NO_APPLIED_TURN_CURSOR }, includeForeground: true }),
      signal: controller.signal,
    });
    assert.equal(response.status, 200);
    const isGap = (frame: string) => frame.startsWith('event: background_sync_required\n');
    const { frames } = await readFrames(response, (read) => read.some(isGap));
    const gaps = frames.filter(isGap).map((frame) => JSON.parse(frame.split('\ndata: ')[1]));
    assert.deepEqual(gaps, [{ chatId: 'n-ran', nodeId: 'n-ran', turnId: 'turn-9', seq: 12 }]);
  });
});
