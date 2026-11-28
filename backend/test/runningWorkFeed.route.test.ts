/**
 * The owner's running-work list on the background feed
 * (POST /chats/background/subscribe): its snapshot is the feed's first
 * frame, then each change of that owner's list, until the client goes away.
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { RUNNING_WORK_EVENT, parseRunningWorkFrame, type RunningWorkFrameV1 } from 'michi-shared';
import { chatHub } from '../src/agents/chatHub';
import { setupMichiRoutes } from '../src/routes/michi';
import type { ChatManager } from '../src/services/chatManager';
import { closeDb, getDb, initDb } from '../src/services/db';
import { runningWorkIndex } from '../src/services/runningWork/runningWorkService';

type Handler = (req: unknown, res: unknown) => void;

function backgroundSubscribeHandler(): Handler {
  const router = setupMichiRoutes({} as ChatManager) as unknown as {
    stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Handler }> } }>;
  };
  const layer = router.stack.find((candidate) => candidate.route?.path === '/chats/background/subscribe'
    && candidate.route.methods.post);
  assert.ok(layer?.route, 'the background feed route exists');
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

/** An SSE response that records frames instead of writing to a socket. */
function fakeSseResponse() {
  const res = new EventEmitter() as EventEmitter & Record<string, unknown>;
  const writes: string[] = [];
  const status: number[] = [];
  Object.assign(res, {
    writableEnded: false,
    destroyed: false,
    writableLength: 0,
    headers: {} as Record<string, string>,
    setHeader(name: string, value: string) { (res.headers as Record<string, string>)[name] = value; },
    flushHeaders() {},
    write(chunk: string) { writes.push(chunk); return true; },
    end() { res.writableEnded = true; },
    status(code: number) { status.push(code); return res; },
    json() { return res; },
  });
  const events = () => writes.filter((frame) => frame.startsWith('event: ')).map((frame) => frame.slice(7, frame.indexOf('\n')));
  const runningWork = (): RunningWorkFrameV1[] => writes
    .filter((frame) => frame.startsWith(`event: ${RUNNING_WORK_EVENT}\n`))
    .map((frame) => parseRunningWorkFrame(JSON.parse(frame.split('\ndata: ')[1]))!);
  return { res, events, runningWork, status };
}

let dir: string;
let previousData: string | undefined;
let previousCloud: string | undefined;

beforeEach(() => {
  previousData = process.env.MICHI_DATA_DIR;
  previousCloud = process.env.MICHI_CLOUD;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-running-work-feed-'));
  process.env.MICHI_DATA_DIR = dir;
  closeDb();
  initDb();
  const workspace = getDb().prepare('INSERT INTO workspaces(id,name,owner_user_id,created_at,updated_at) VALUES (?,?,?,1,1)');
  workspace.run('ws-a', 'ws-a', 'alice');
  workspace.run('ws-b', 'ws-b', 'bob');
  const node = getDb().prepare("INSERT INTO nodes(id,workspace_id,kind,status,title,created_at) VALUES (?,?,'chat','idle',?,1)");
  node.run('n-a', 'ws-a', 'Alice\'s');
  node.run('n-b', 'ws-b', 'Bob\'s');
});

afterEach(() => {
  for (const [owner, nodeId] of [['alice', 'n-a'], ['bob', 'n-b'], ['local-user', 'n-a']]) runningWorkIndex.setSubagents(owner, nodeId, null, 0);
  closeDb();
  if (previousData === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = previousData;
  if (previousCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = previousCloud;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a cloud feed opens with its owner\'s running-work snapshot and gets only that owner\'s changes', (t) => {
  process.env.MICHI_CLOUD = '1';
  t.mock.method(chatHub, 'subscribeBackground', () => () => {});
  const handler = backgroundSubscribeHandler();
  runningWorkIndex.setSubagents('alice', 'n-a', 'ws-a', 1);

  const alice = fakeSseResponse();
  handler({ body: { cursors: {}, includeForeground: true }, user: { id: 'alice' }, headers: {} }, alice.res);
  const bob = fakeSseResponse();
  handler({ body: { cursors: {}, includeForeground: true }, user: { id: 'bob' }, headers: {} }, bob.res);
  assert.equal(alice.events()[0], RUNNING_WORK_EVENT, 'the first frame');
  assert.equal(bob.events()[0], RUNNING_WORK_EVENT);
  const [opening] = alice.runningWork();
  assert.equal(opening.type, 'snapshot');
  assert.deepEqual(opening.type === 'snapshot' && opening.entries, [{ nodeId: 'n-a', workspaceId: 'ws-a', subagents: 1, workflows: 0 }]);
  assert.deepEqual(bob.runningWork().map((frame) => frame.type === 'snapshot' && frame.entries), [[]], 'bob sees none of alice\'s list');

  runningWorkIndex.setSubagents('bob', 'n-b', 'ws-b', 2);
  runningWorkIndex.setSubagents('bob', 'n-a', 'ws-a', 1);
  runningWorkIndex.setSubagents('alice', 'n-a', 'ws-a', 0);
  assert.deepEqual(alice.runningWork().slice(1), [{ protocol: 'v1', epoch: opening.epoch, seq: opening.seq + 1, type: 'remove', nodeId: 'n-a' }]);
  assert.deepEqual(bob.runningWork().slice(1).map((frame) => frame.type === 'upsert' && frame.entry.nodeId), ['n-b'],
    'a report on a conversation of another owner\'s workspace lists nothing');

  alice.res.emit('close');
  runningWorkIndex.setSubagents('alice', 'n-a', 'ws-a', 1);
  assert.equal(alice.runningWork().length, 2, 'a closed feed is detached');
  bob.res.emit('close');
});

test('a cloud feed without a user is refused before it subscribes', (t) => {
  process.env.MICHI_CLOUD = '1';
  t.mock.method(chatHub, 'subscribeBackground', () => () => {});
  const subscribe = t.mock.method(runningWorkIndex, 'subscribe');
  const handler = backgroundSubscribeHandler();
  const anonymous = fakeSseResponse();
  handler({ body: { cursors: {} }, headers: {} }, anonymous.res);
  assert.deepEqual(anonymous.status, [401]);
  assert.equal(subscribe.mock.callCount(), 0);
  assert.deepEqual(anonymous.runningWork(), []);
});

test('a desktop feed carries the local user\'s list', (t) => {
  delete process.env.MICHI_CLOUD;
  t.mock.method(chatHub, 'subscribeBackground', () => () => {});
  const handler = backgroundSubscribeHandler();
  const feed = fakeSseResponse();
  handler({ body: { cursors: {} }, headers: {} }, feed.res);
  runningWorkIndex.setSubagents('local-user', 'n-a', 'ws-a', 1);
  assert.deepEqual(feed.runningWork().map((frame) => frame.type), ['snapshot', 'upsert']);
  feed.res.emit('close');
});
