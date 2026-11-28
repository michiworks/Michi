/**
 * Michi's read meets the review sources (services/review/readSourceLoader.ts): the loader reads the
 * source and its text files' diffs through the review service as the read's owner, and a source that
 * cannot be read fails the read with its code. The read routes keep CR reads to this machine's app, as
 * GET /review/source does.
 */

import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { ReviewFile, ReviewReadStatusDto, ReviewSourceRef } from 'michi-shared';
import { setupReviewReadRoutes } from '../src/routes/reviewReads';
import { ReviewError } from 'michi-review';
import { ReviewReadError } from 'michi-review';
import type { ReviewReadService } from 'michi-review';
import { createReviewReadSourceLoader } from '../src/services/review/readSourceLoader';
import type { ReviewService } from '../src/services/review/service';

const CR: ReviewSourceRef = { kind: 'cr', crId: 'CR-7', pair: { from: 'base', to: 2 } };
const file = (path: string, patch: Partial<ReviewFile> = {}): ReviewFile => ({ path, status: 'M', additions: 1, deletions: 0, ...patch });

function fakeService(failOn?: string) {
  const calls: Array<{ what: 'source' | 'file'; owner: string | undefined; path?: string }> = [];
  const service: ReviewService = {
    async source(req) {
      calls.push({ what: 'source', owner: req.user?.id });
      return { ref: CR, files: [file('Pkg/a.ts'), file('Pkg/logo.png', { binary: true }), file('Pkg/package-lock.json', { generated: true }), file('Pkg/b.ts')], threads: [] };
    },
    async file(req, _ref, path) {
      calls.push({ what: 'file', owner: req.user?.id, path });
      if (path === failOn) throw new ReviewError('auth_expired', 'Authentication session expired: refresh your credentials');
      return { path, lines: [{ t: '+', n: 1, s: 'x' }], fullContext: true };
    },
  };
  return { service, calls };
}

describe('review read source loader', () => {
  test("reads the source and each text file's diff as the read's owner", async () => {
    const { service, calls } = fakeService();
    const loaded = await createReviewReadSourceLoader(() => service).load(CR, { ownerUserId: 'owner-1', signal: new AbortController().signal });
    assert.deepEqual(loaded.diffs.map((diff) => diff.path), ['Pkg/a.ts', 'Pkg/b.ts'], 'binary and generated files are listed, not read');
    assert.equal(loaded.source.files.length, 4);
    assert.ok(calls.every((call) => call.owner === 'owner-1'));
  });

  test('a source that cannot be read fails the read with its code and message', async () => {
    const { service } = fakeService('Pkg/b.ts');
    await assert.rejects(
      createReviewReadSourceLoader(() => service).load(CR, { ownerUserId: 'owner-1', signal: new AbortController().signal }),
      (error: unknown) => error instanceof ReviewReadError && error.status === 424 && error.code === 'auth_expired' && /refresh your credentials/.test(error.message),
    );
  });
});

describe('review read routes: CR reads', () => {
  let server: http.Server;
  let base: URL;
  let started: unknown[];

  function request(method: 'GET' | 'POST', pathAndQuery: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = http.request({
        host: base.hostname, port: base.port, method, path: pathAndQuery,
        headers: { ...(payload ? { 'content-type': 'application/json' } : {}), ...headers },
      }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : undefined }));
      });
      req.on('error', reject);
      req.end(payload);
    });
  }

  beforeEach(async () => {
    delete process.env.MICHI_CLOUD;
    delete process.env.MICHI_REQUIRE_AUTH;
    started = [];
    const reads = {
      status: (_owner: string, sourceKey: string): ReviewReadStatusDto => ({ sourceKey, state: 'none', read: null }),
      start: (_owner: string, startRequest: unknown): ReviewReadStatusDto => {
        started.push(startRequest);
        return { sourceKey: 'cr:CR-7:base..2', state: 'reading', read: null, startedAt: 1 };
      },
    } as unknown as ReviewReadService;
    const app = express();
    app.use(express.json());
    app.use('/api', setupReviewReadRoutes({ service: () => reads }));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  test("start and status for a CR answer this machine's app only", async () => {
    assert.equal((await request('POST', '/api/review/reads', { ref: CR })).status, 202);
    assert.equal((await request('GET', '/api/review/reads/latest?sourceKey=cr%3ACR-7%3Abase..2')).status, 200);

    assert.equal((await request('POST', '/api/review/reads', { ref: CR }, { host: 'evil.example' })).status, 403);
    assert.equal((await request('POST', '/api/review/reads', { ref: CR }, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await request('GET', '/api/review/reads/latest?sourceKey=cr%3ACR-7%3Abase..2', undefined, { host: 'evil.example' })).status, 403);
    assert.equal(started.length, 1, 'no read started from a refused request');
  });
});
