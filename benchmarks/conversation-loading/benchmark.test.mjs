import assert from 'node:assert/strict';
import { access, chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { checkSnapshot, withBackend } from './backend.mjs';
import { messagesPath, readCases } from './cases.mjs';
import { measureAPI } from './api.mjs';

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'michi-conversation-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const snapshot = path.join(root, 'sample.db');
  const db = new DatabaseSync(snapshot);
  db.exec('CREATE TABLE visits (id INTEGER); INSERT INTO visits VALUES (1)');
  db.close();
  return { root, snapshot };
}

test('case paths encode workspace and tree IDs and a pending WAL is rejected', async t => {
  const { root, snapshot } = await fixture(t);
  const file = path.join(root, 'cases.json');
  const item = { folder: 'Folder', title: 'Large', workspace: 'a/b', tree: 'hello there', messageIds: ['m'] };
  await writeFile(file, JSON.stringify({ big: item, control: item, small: { folder: 'Folder', title: 'Small' } }));
  assert.equal(messagesPath((await readCases(file)).big), '/api/workspaces/a%2Fb/trees/hello%20there/messages');
  await checkSnapshot(snapshot);
  await writeFile(`${snapshot}-wal`, 'pending');
  await assert.rejects(checkSnapshot(snapshot), /WAL/);
});

test('restart preserves the isolated copy and cleanup on failure leaves the input untouched', async t => {
  const { root, snapshot } = await fixture(t);
  await chmod(snapshot, 0o400);
  const checkout = path.join(root, 'checkout with spaces');
  await mkdir(path.join(checkout, 'backend/dist'), { recursive: true });
  await mkdir(path.join(checkout, 'frontend/build'), { recursive: true });
  await writeFile(path.join(checkout, 'frontend/build/index.html'), '');
  await writeFile(path.join(checkout, 'backend/dist/server.js'), `
    const { createServer } = require('node:http');
    const { createHash } = require('node:crypto');
    const { DatabaseSync } = require('node:sqlite');
    const path = require('node:path');
    const data = process.env.MICHI_DATA_DIR;
    const db = new DatabaseSync(path.join(data, 'data.db'));
    db.exec('INSERT INTO visits VALUES (1)');
    const serverId = createHash('sha256').update(data).digest('hex').slice(0, 16);
    const server = createServer((req, res) => res.end(JSON.stringify(
      req.url === '/api/health' ? { service: 'michi-backend', serverId } :
      req.url === '/state' ? { data, visits: db.prepare('SELECT count(*) AS n FROM visits').get().n } :
      { pages: [{ before: 'earlier' }, { before: null }] }
    )));
    server.listen(Number(process.env.PORT), process.env.MICHI_BIND_HOST);
    process.on('SIGTERM', () => { db.close(); process.exit(0); });
  `);
  const cases = { big: { workspace: 'w', tree: 'b' }, control: { workspace: 'w', tree: 'c' } };
  let data, origin;
  await assert.rejects(withBackend({ checkout, snapshot, executable: process.execPath }, async ({ url, restart }) => {
    origin = url;
    const state = await (await fetch(`${url}/state`)).json();
    data = state.data;
    assert.equal(state.visits, 2);
    assert.equal((await measureAPI('api', url, cases)).warmMs.length, 5);
    const caps = await measureAPI('caps', url, cases);
    assert.equal(caps.length, 10);
    assert.equal(caps[0].partialNodes, 1);
    await restart();
    assert.equal((await (await fetch(`${url}/state`)).json()).visits, 3);
    throw new Error('measurement failed');
  }), /measurement failed/);
  await assert.rejects(access(data), { code: 'ENOENT' });
  await assert.rejects(fetch(`${origin}/api/health`));
  const source = new DatabaseSync(snapshot, { readOnly: true });
  try { assert.equal(source.prepare('SELECT count(*) AS n FROM visits').get().n, 1); } finally { source.close(); }
});
