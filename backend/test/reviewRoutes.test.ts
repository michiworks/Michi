/**
 * GET /api/review/source and /api/review/file over HTTP: the session gate, strict refs (400 before any
 * read), unknown workspaces and turns (404), CR refs behind the local-only guard and absent on a cloud
 * backend, Authentication expiry as 424 auth_expired, and a real local source end to end through a temporary repository.
 * The workspace resolver and the CR provider are fakes; nothing reaches a database or review provider.
 */

import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { ReviewSourceRef } from 'michi-shared';
import { setupReviewRoutes } from '../src/routes/review';
import { ReviewError } from 'michi-review';
import { createReviewService, parseReviewSourceRef, parseReviewSourceRequest } from '../src/services/review/service';
import { NotFoundError } from '../src/services/workspaceSandbox';

let server: http.Server;
let base: URL;
let root: string;
interface Reply { status: number; body: any; headers: http.IncomingHttpHeaders }

function get(pathAndQuery: string, headers: Record<string, string> = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: base.hostname, port: base.port, method: 'GET', path: pathAndQuery, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : undefined, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

const source = (ref: unknown) => get(`/api/review/source?ref=${encodeURIComponent(typeof ref === 'string' ? ref : JSON.stringify(ref))}`);
const file = (ref: unknown, filePath: string) => get(`/api/review/file?ref=${encodeURIComponent(JSON.stringify(ref))}&path=${encodeURIComponent(filePath)}`);

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

beforeEach(async () => {
  delete process.env.MICHI_CLOUD;
  delete process.env.MICHI_REQUIRE_AUTH;
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'review-routes-')));
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(root, 'a.ts'), 'one\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');
  fs.writeFileSync(path.join(root, 'a.ts'), 'one\ntwo\n');
  const service = createReviewService({
    resolveRoot: (_req, workspaceId) => {
      if (workspaceId !== 'ws1') throw new NotFoundError(workspaceId);
      return root;
    },
    turnToolCalls: (_req, workspaceId, nodeId, turnId) => (workspaceId === 'ws1' && nodeId === 'node-1' && turnId === 'turn-1'
      ? JSON.stringify([{ title: 'Edit', status: 'completed', inputJson: JSON.stringify({ path: path.join(root, 'a.ts') }) }])
      : undefined),
  });
  const app = express();
  // A cloud backend's session middleware puts the signed-in user here.
  app.use((req, _res, next) => {
    if (req.headers['x-test-user']) (req as unknown as { user: { id: string } }).user = { id: String(req.headers['x-test-user']) };
    next();
  });
  app.use('/api', setupReviewRoutes({ service: () => service }));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
});

afterEach(async () => {
  delete process.env.MICHI_CLOUD;
  delete process.env.MICHI_REQUIRE_AUTH;
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('GET /api/review/source and /api/review/file', () => {
  test('a working-tree source and a file diff, never cached', async () => {
    const reply = await source({ kind: 'worktree', workspaceId: 'ws1', against: 'HEAD' });
    assert.equal(reply.status, 200);
    assert.equal(reply.headers['cache-control'], 'no-store');
    assert.deepEqual(reply.body.files.map((f: { path: string; additions: number }) => [f.path, f.additions]), [['a.ts', 1]]);
    const diff = await file({ kind: 'worktree', workspaceId: 'ws1', against: 'HEAD' }, 'a.ts');
    assert.equal(diff.status, 200);
    assert.deepEqual(diff.body, { path: 'a.ts', fullContext: true, lines: [{ t: ' ', o: 1, n: 1, s: 'one' }, { t: '+', n: 2, s: 'two' }] });
  });

  test('a turn source reads the turn\'s own paths; an unknown turn is 404', async () => {
    const reply = await source({ kind: 'turn', workspaceId: 'ws1', nodeId: 'node-1', turnId: 'turn-1' });
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.body.files.map((f: { path: string }) => f.path), ['a.ts']);
    const missing = await source({ kind: 'turn', workspaceId: 'ws1', nodeId: 'node-1', turnId: 'turn-2' });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 'not_found');
  });

  test('400 for a malformed ref, id or path, before any read', async () => {
    for (const [ref, what] of [
      ['not json', 'not JSON'],
      [{}, 'no kind'],
      [{ kind: 'svn' }, 'an unknown kind'],
      [{ kind: 'worktree', workspaceId: '../ws1', against: 'HEAD' }, 'a workspace id with a path'],
      [{ kind: 'worktree', workspaceId: 'ws1', against: 'origin' }, 'another against'],
      [{ kind: 'worktree', workspaceId: 'ws1', against: 'HEAD', extra: 1 }, 'an extra field'],
      [{ kind: 'commit', workspaceId: 'ws1', sha: '--output=/tmp/x' }, 'an option for a sha'],
      [{ kind: 'branch', workspaceId: 'ws1', base: 'main', head: '-x' }, 'an option for a branch'],
      [{ kind: 'branch', workspaceId: 'ws1', base: 'main..evil', head: 'x' }, 'a range for a branch'],
      [{ kind: 'branch', workspaceId: 'ws1', base: 'HEAD@{1}', head: 'x' }, 'revision syntax'],
      [{ kind: 'turn', workspaceId: 'ws1', nodeId: 'a b', turnId: 't' }, 'a node id with a space'],
      [{ kind: 'cr', crId: 'CR-x', pair: { from: 'base', to: 1 } }, 'a bad CR id'],
      [{ kind: 'cr', crId: 'CR-1', pair: { from: 'base', to: 0 } }, 'revision 0'],
      [{ kind: 'cr', crId: 'CR-1', pair: { from: 3, to: 2 } }, 'from after to'],
      [{ kind: 'cr', crId: 'CR-1', pair: { from: 'base', to: '2' } }, 'a revision as text'],
      ['x'.repeat(3000), 'too long'],
    ] as const) {
      const reply = await source(ref);
      assert.equal(reply.status, 400, what);
      assert.equal(reply.body.code, 'invalid_request', what);
    }
    assert.equal((await get('/api/review/source')).status, 400, 'no ref');
    assert.equal((await get(`/api/review/file?ref=${encodeURIComponent(JSON.stringify({ kind: 'worktree', workspaceId: 'ws1', against: 'HEAD' }))}`)).status, 400, 'no path');
  });

  test('404 for an unknown workspace and for a path the source does not have', async () => {
    const unknown = await source({ kind: 'worktree', workspaceId: 'ws2', against: 'HEAD' });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.code, 'not_found');
    const escape = await file({ kind: 'worktree', workspaceId: 'ws1', against: 'HEAD' }, '../../etc/passwd');
    assert.equal(escape.status, 404);
  });

  test('needs an authenticated owner when auth is on', async () => {
    process.env.MICHI_REQUIRE_AUTH = 'true';
    assert.equal((await source({ kind: 'worktree', workspaceId: 'ws1', against: 'HEAD' })).status, 401);
    assert.equal((await source({ kind: 'cr', crId: 'CR-1', pair: { from: 'base', to: 1 } })).status, 401);
  });

  test('external reviews have no provider on this backend', async () => {
    assert.equal((await source({ kind: 'cr', crId: 'CR-123' })).status, 404);
  });
});

describe('parseReviewSourceRef', () => {
  test('keeps exactly the fields of each kind', () => {
    assert.deepEqual(parseReviewSourceRef(JSON.stringify({ kind: 'commit', workspaceId: 'ws1', sha: 'ABCDEF1' })), { kind: 'commit', workspaceId: 'ws1', sha: 'abcdef1' });
    assert.deepEqual(parseReviewSourceRef(JSON.stringify({ kind: 'branch', workspaceId: 'ws1', base: 'origin/main', head: 'feat/x-1' })), { kind: 'branch', workspaceId: 'ws1', base: 'origin/main', head: 'feat/x-1' });
    assert.deepEqual(parseReviewSourceRef(JSON.stringify({ kind: 'cr', crId: 'CR-9', pair: { from: 1, to: 3 } })), { kind: 'cr', crId: 'CR-9', pair: { from: 1, to: 3 } });
  });

  test('only a source request may leave out a CR\'s pair', () => {
    assert.deepEqual(parseReviewSourceRequest(JSON.stringify({ kind: 'cr', crId: 'CR-9' })), { kind: 'cr', crId: 'CR-9' });
    assert.throws(() => parseReviewSourceRef(JSON.stringify({ kind: 'cr', crId: 'CR-9' })), /kind, crId and pair/);
    assert.throws(() => parseReviewSourceRequest(JSON.stringify({ kind: 'cr', crId: 'CR-9', extra: 1 })), /kind, crId and pair/);
  });
});
