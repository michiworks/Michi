import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { closeDb, getDb, initDb } from '../src/services/db';
import { saveMessage, saveNode, saveWorkspace } from '../src/services/dbRepository';
import { setupPersistenceRoutes } from '../src/routes/persistence';
import { loadThreadLines } from '../src/services/threadLines';

// Exercise the real route, middleware and indexed reads together.
describe('workspace thread lines', () => {
  let directory: string;
  let server: ReturnType<typeof express.application.listen>;
  let base: string;
  const previous = { cloud: process.env.MICHI_CLOUD, data: process.env.MICHI_DATA_DIR };

  beforeEach(async () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-thread-lines-'));
    process.env.MICHI_DATA_DIR = directory;
    process.env.MICHI_CLOUD = '1';
    closeDb();
    initDb();
    for (const [id, owner] of [['ws', 'alice'], ['other', 'alice'], ['foreign', 'bob']]) {
      saveWorkspace({ id, name: id, owner_user_id: owner, created_at: 1, updated_at: 1 });
    }
    const app = express();
    app.use((req, _res, next) => {
      req.user = { id: String(req.headers['x-test-user'] ?? 'alice') } as typeof req.user;
      next();
    });
    app.use('/api', setupPersistenceRoutes());
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/workspaces`;
  });

  afterEach(async () => {
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    closeDb();
    fs.rmSync(directory, { recursive: true, force: true });
    if (previous.cloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = previous.cloud;
    if (previous.data === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = previous.data;
  });

  function node(id: string, workspace = 'ws', overview: string | null = null) {
    saveNode({ id, workspace_id: workspace, tree_id: null, parent_node_id: null, kind: 'chat', title: id,
      status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1, branch_overview: overview });
  }

  function reply(nodeId: string, content: string, seq = 1, status?: string, work?: { blocks: unknown[]; tools: unknown[] }) {
    const id = `${nodeId}-${seq}`;
    saveMessage({ id, node_id: nodeId, role: 'assistant', content, seq, created_at: seq,
      blocks: work ? JSON.stringify(work.blocks) : null, tool_calls: work ? JSON.stringify(work.tools) : null, metadata: null });
    if (status) {
      getDb().prepare(`INSERT INTO turns (turn_id,node_id,assistant_message_id,status,started_at,updated_at)
        VALUES (?,?,?,?,1,1)`).run(`turn-${id}`, nodeId, id, status);
    }
  }

  async function read(query: string, workspace = 'ws', user = 'alice') {
    const response = await fetch(`${base}/${workspace}/thread-lines${query}`, { headers: { 'x-test-user': user } });
    return { status: response.status, body: await response.json() };
  }

  test('overview wins; newest nonblank entry wins with later entries breaking ties', async () => {
    node('overview', 'ws', JSON.stringify([
      { at: 3, text: 'First result. More.' }, { at: 1, text: 'Older result.' },
      { at: 3, text: '**Latest result**. More.' }, { at: 4, text: '   ' },
    ]));
    reply('overview', 'Reply must not win.');
    assert.deepEqual(await read('?nodes=overview'), { status: 200, body: { lines: { overview: 'Latest result.' } } });
  });

  test('falls back through invisible replies to the latest completed visible reply', async () => {
    node('fallback');
    reply('fallback', 'Older answer.', 1, 'completed');
    reply('fallback', 'The last completed answer. More.', 2, 'completed');
    reply('fallback', '```ts\nconst x = 1;\n```', 3, 'completed');
    reply('fallback', 'Half written answer', 4, 'active');
    reply('fallback', 'Cancelled answer', 5, 'cancelled');
    reply('fallback', 'Failed answer', 6, 'error');
    assert.deepEqual(await read('?nodes=fallback'), {
      status: 200, body: { lines: { fallback: 'The last completed answer.' } },
    });
    getDb().prepare('UPDATE messages SET content=? WHERE id=?').run('New completed answer.', 'fallback-4');
    getDb().prepare("UPDATE turns SET status='completed' WHERE assistant_message_id=?").run('fallback-4');
    assert.deepEqual(await read('?nodes=fallback'), {
      status: 200, body: { lines: { fallback: 'New completed answer.' } },
    });
  });

  test('leaves out code-only, empty, deleted, purged, missing and other-workspace nodes', async () => {
    for (const id of ['code', 'empty', 'deleted', 'purged']) node(id);
    reply('code', '```\nhello\n```');
    reply('deleted', 'Deleted answer.');
    reply('purged', 'Purged answer.');
    node('elsewhere', 'other', 'Other workspace result.');
    node('secret', 'foreign', 'Another owner result.');
    getDb().prepare('UPDATE nodes SET deleted_at=1 WHERE id=?').run('deleted');
    getDb().prepare('UPDATE nodes SET purged_at=1 WHERE id=?').run('purged');
    assert.deepEqual(await read('?nodes=code,empty,deleted,purged,missing,elsewhere,secret'), { status: 200, body: { lines: {} } });
    assert.deepEqual(await read('?nodes=one', 'ws', 'bob'), { status: 404, body: { error: 'not_found' } });
    assert.deepEqual(await read('?nodes=secret', 'foreign'), { status: 404, body: { error: 'not_found' } });
  });

  test('accepts 1 and 100 ids and rejects 0, 101, malformed and repeated query parameters', async () => {
    node('one', 'ws', 'One result.');
    assert.deepEqual(await read('?nodes=one'), { status: 200, body: { lines: { one: 'One result.' } } });
    assert.equal((await read(`?nodes=${Array.from({ length: 100 }, (_, i) => `n${i}`).join(',')}`)).status, 200);
    for (const query of ['', '?nodes=', '?nodes=a,,b', '?nodes=bad%20id', '?nodes=a%27', '?nodes=a/b',
      `?nodes=${'a'.repeat(129)}`, '?nodes=a&nodes=b', '?nodes[0]=a',
      `?nodes=${Array.from({ length: 101 }, (_, i) => `n${i}`).join(',')}`]) {
      assert.deepEqual(await read(query), { status: 400, body: { error: 'Invalid thread line parameters' } }, query);
    }
  });

  test('the answer after the last work, not the notes written along the way', async () => {
    node('worked');
    const answer = (id: string, rawText: string) => ({ id, kind: 'answer', rawText });
    reply('worked', 'Now the tests. First the projection.The projection is fixed. More.', 1, 'completed', {
      blocks: [answer('a1', 'Now the tests. First the projection.'), { id: 'b1', kind: 'tool', toolCallId: 't1' }, answer('a2', '[TITLE: Hidden]\nThe projection is fixed. More.\n[FOLLOW-UP 1/3: Next?]')],
      tools: [{ id: 't1', title: 'Bash', status: 'completed' }],
    });
    assert.deepEqual(await read('?nodes=worked'), { status: 200, body: { lines: { worked: 'The projection is fixed.' } } });
  });

  test('other requests get their turn between two conversations', async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `turn${i}`);
    for (const id of ids) { node(id); reply(id, 'The result is ready.'); }
    let turns = 0; let counting = true;
    const count = () => { turns += 1; if (counting) setImmediate(count); };
    setImmediate(count);
    const result = await loadThreadLines('ws', ids, 'alice');
    counting = false;
    assert.equal(Object.keys(result!.lines).length, 20);
    assert.ok(turns >= 19, `${turns} turns`);
  });
});
