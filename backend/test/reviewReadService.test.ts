/**
 * Starting, storing and serving Michi's reads (services/review/read/service.ts,
 * repository.ts, routes/reviewReads.ts) and the automatic reads' guards
 * (autoRead.ts). The source loader and the model are fakes; the reads go to a
 * temporary data.db.
 */

import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { CompanionItemDto, ReviewFileDiff, ReviewRead, ReviewSource, ReviewSourceRef } from 'michi-shared';
import { closeDb, initDb } from '../src/services/db';
import { setupReviewReadRoutes } from '../src/routes/reviewReads';
import { AutoReviewReads, autoReadCandidates, DAILY_CAP, FAILURES_BEFORE_ALERT, ROUND_CAP, type AutoReviewReadsDeps } from '../src/services/review/read/autoRead';
import { countAutoReviewReads, latestCrReviewRead, latestReviewRead } from '../src/services/review/read/repository';
import { failureOf, ReviewReadService, validateStartRequest } from 'michi-review';
import { ReviewError } from 'michi-review';
import { ReviewReadError, type ReviewModelCall, type ReviewReadModel, type ReviewReadSourceLoader } from 'michi-review';
import { reviewReadStore } from '../src/services/review/host';

const PATH = 'Pkg/src/a.ts';
const diff: ReviewFileDiff = { path: PATH, fullContext: false, lines: [{ t: '+', n: 1, s: 'export const answer = compute(41) + 1;' }] };

function sourceFor(ref: ReviewSourceRef): ReviewSource {
  return { ref, files: [{ path: PATH, status: 'M', additions: 1, deletions: 0 }], threads: [] };
}

class FakeLoader implements ReviewReadSourceLoader {
  loads: ReviewSourceRef[] = [];
  fail = false;
  async load(ref: ReviewSourceRef) {
    this.loads.push(ref);
    if (this.fail) throw new Error('review service is down');
    return { source: sourceFor(ref), diffs: [diff] };
  }
}

const brief = {
  purpose: { text: 'Adds one.', sources: [], confidence: 'likely' }, asks: [], approach: { text: 'Inline.', notChosen: '', source: '' },
  behavior: [], sameBehavior: '', impact: [], risk: { level: 'low', text: 'Small.', rollback: '', watch: '' }, tests: [],
  descriptionGap: '', effortMinutes: 2, focus: '', checked: [], notChecked: [], readingOrder: [],
};

class FakeModel implements ReviewReadModel {
  calls: ReviewModelCall[] = [];
  async complete(call: ReviewModelCall) {
    this.calls.push(call);
    return { value: call.stage === 'finder' ? { findings: [], questions: [], priorLabels: [], brief } : { verdicts: [] }, model: 'fake' };
  }
}

let dir: string;
let now = 1_000_000;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-review-reads-'));
  process.env.MICHI_DATA_DIR = dir;
  delete process.env.MICHI_CLOUD;
  delete process.env.MICHI_REQUIRE_AUTH;
  closeDb();
  initDb();
  now = 1_000_000;
});
afterEach(() => {
  closeDb();
  delete process.env.MICHI_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

const cr = (to: number, from: number | 'base' = 'base'): ReviewSourceRef => ({ kind: 'cr', crId: 'CR-77', pair: { from, to } });

function service(loader = new FakeLoader(), model: ReviewReadModel = new FakeModel()) {
  return new ReviewReadService({ loader: () => loader, model: () => model, store: reviewReadStore, now: () => now });
}

describe('the read service', () => {
  test('a read runs in the background, is stored for its owner only, and is served as ready', async () => {
    const reads = service();
    const started = reads.start('owner-a', { ref: cr(3) });
    assert.equal(started.state, 'reading');
    assert.equal(reads.status('owner-a', 'cr:CR-77:base..3').state, 'reading');
    // A second start while it runs joins it.
    assert.equal(reads.start('owner-a', { ref: cr(3) }).state, 'reading');
    await reads.idle();
    const ready = reads.status('owner-a', 'cr:CR-77:base..3');
    assert.equal(ready.state, 'ready');
    assert.equal(ready.read?.revision, 3);
    assert.equal(reads.status('owner-b', 'cr:CR-77:base..3').state, 'none');
    assert.equal(latestReviewRead('owner-b', 'cr:CR-77:base..3'), null);
  });

  test('an interdiff read loads only what changed and is stored under the CR\'s base pair', async () => {
    const loader = new FakeLoader();
    const reads = service(loader);
    reads.start('owner-a', { ref: cr(4), mode: 'interdiff', fromRevision: 3 }, { origin: 'auto' });
    await reads.idle();
    assert.deepEqual(loader.loads, [cr(4, 3)]);
    const read = latestReviewRead('owner-a', 'cr:CR-77:base..4');
    assert.equal(read?.mode, 'interdiff');
    assert.equal(read?.fromRevision, 3);
    assert.equal(latestCrReviewRead('owner-a', 'CR-77')?.revision, 4);
    assert.equal(countAutoReviewReads('owner-a', 0), 1);
  });

  test('a failure names its cause without the error\'s own text', () => {
    assert.deepEqual(failureOf(new ReviewError('auth_expired', 'cookie at /home/x/.auth expired')), { code: 'auth_expired', error: 'Authentication sign-in expired' });
    assert.deepEqual(failureOf(new ReviewReadError(409, 'no_structured_model', 'This runtime cannot read changes')), { code: 'no_structured_model', error: 'This runtime cannot read changes' });
    assert.deepEqual(failureOf(new Error('Bedrock: ExpiredTokenException: The security token included in the request is expired')), { code: 'runtime_credentials', error: 'The model runtime is not signed in' });
    assert.deepEqual(failureOf(new Error('answer did not match the schema at brief.purpose')), { code: 'invalid_answer', error: 'The model\'s answer could not be used' });
    assert.deepEqual(failureOf(new Error('socket hang up at /tmp/secret/path')), { code: 'model_error', error: 'The model call failed' });
  });

  test('a failed read is reported beside the stored one; a stopped read leaves no failure', async () => {
    const loader = new FakeLoader();
    const reads = service(loader);
    reads.start('owner-a', { ref: cr(3) });
    await reads.idle();
    loader.fail = true;
    now += 1;
    let settled: boolean | null = null;
    reads.start('owner-a', { ref: cr(3) }, { onSettled: (ok) => { settled = ok; } });
    await reads.idle();
    const failed = reads.status('owner-a', 'cr:CR-77:base..3');
    assert.equal(failed.state, 'failed');
    assert.equal(failed.code, 'source_unavailable', 'a change that would not load says so, not "could not read"');
    assert.equal(failed.error, 'The change could not be loaded');
    assert.ok(failed.read, 'the older read is still served');
    assert.equal(settled, false);

    let stoppedSettled: boolean | null = null;
    reads.start('owner-a', { ref: cr(5) }, { onSettled: (ok) => { stoppedSettled = ok; } });
    reads.stop();
    await reads.idle();
    assert.equal(reads.status('owner-a', 'cr:CR-77:base..5').state, 'none');
    assert.equal(stoppedSettled, null);
  });

  test('no source provider or no structured model refuses to start', () => {
    const none = new ReviewReadService({ loader: () => null, store: reviewReadStore, model: () => new FakeModel() });
    assert.throws(() => none.start('o', { ref: cr(3) }), (error: unknown) => error instanceof ReviewReadError && error.code === 'no_source_provider');
    const noModel = new ReviewReadService({ loader: () => new FakeLoader(), store: reviewReadStore, model: () => { throw new ReviewReadError(409, 'no_structured_model', 'x'); } });
    assert.throws(() => noModel.start('o', { ref: cr(3) }), (error: unknown) => error instanceof ReviewReadError && error.code === 'no_structured_model');
  });

  test('start requests are checked field by field', () => {
    assert.deepEqual(validateStartRequest({ ref: cr(3) }), { ref: cr(3) });
    for (const body of [
      null, {}, { ref: cr(3), extra: 1 }, { ref: { kind: 'cr', crId: 'CR-1; rm', pair: { from: 'base', to: 1 } } },
      { ref: cr(3, 3) }, { ref: cr(3), mode: 'interdiff' }, { ref: cr(3), mode: 'interdiff', fromRevision: 3 },
      { ref: { kind: 'worktree', workspaceId: 'w', against: 'HEAD' }, mode: 'interdiff', fromRevision: 1 },
      { ref: { kind: 'commit', workspaceId: 'w', sha: 'not-a-sha' } }, { ref: { kind: 'worktree', workspaceId: '../x y', against: 'HEAD' } },
    ]) {
      assert.throws(() => validateStartRequest(body), ReviewReadError, JSON.stringify(body));
    }
  });
});

describe('routes', () => {
  let server: http.Server;
  let base: URL;
  let reads: ReviewReadService;
  beforeEach(async () => {
    reads = service();
    const app = express();
    app.use(express.json());
    app.use('/api', setupReviewReadRoutes({ service: () => reads }));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  });
  afterEach(async () => {
    await reads.idle();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const call = async (method: string, route: string, body?: unknown) => {
    const response = await fetch(new URL(route, base), { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };

  test('POST starts a read and GET serves it', async () => {
    const started = await call('POST', '/api/review/reads', { ref: cr(3) });
    assert.equal(started.status, 202);
    assert.equal(started.body.state, 'reading');
    await reads.idle();
    const latest = await call('GET', `/api/review/reads/latest?sourceKey=${encodeURIComponent('cr:CR-77:base..3')}`);
    assert.equal(latest.status, 200);
    assert.equal(latest.body.state, 'ready');
    assert.equal((latest.body.read as ReviewRead).sourceKey, 'cr:CR-77:base..3');
  });

  test('refuses bad keys and bodies, and sources in a workspace that is not there', async () => {
    assert.equal((await call('GET', '/api/review/reads/latest')).status, 400);
    assert.equal((await call('GET', '/api/review/reads/latest?sourceKey=evil')).status, 400);
    assert.equal((await call('GET', '/api/review/reads/latest?sourceKey=cr:CR-1:base..1&x=1')).status, 400);
    assert.equal((await call('GET', `/api/review/reads/latest?sourceKey=${encodeURIComponent('worktree:missing-ws:HEAD')}`)).status, 404);
    assert.equal((await call('POST', '/api/review/reads', { ref: { kind: 'worktree', workspaceId: 'missing-ws', against: 'HEAD' } })).status, 404);
    const bad = await call('POST', '/api/review/reads', { ref: { kind: 'cr', crId: 'nope' } });
    assert.deepEqual([bad.status, bad.body.code], [400, 'invalid_request']);
  });
});

describe('automatic reads', () => {
  const read = (revision: number): ReviewRead => ({ sourceKey: `cr:x:base..${revision}`, revision, createdAt: 0, findings: [], brief: brief as unknown as ReviewRead['brief'] });

  function harness(patch: Partial<AutoReviewReadsDeps> = {}) {
    const starts: { owner: string; request: unknown; settle?: (ok: boolean) => void }[] = [];
    const stops: (string | undefined)[] = [];
    const alerts: string[] = [];
    const deps: AutoReviewReadsDeps = {
      ownerUserId: 'local',
      service: {
        start: (owner, request, options) => { starts.push({ owner, request, settle: options?.onSettled }); return { sourceKey: 'k', state: 'reading', read: null }; },
        stop: (origin) => { stops.push(origin); },
      },
      viewer: () => 'me',
      latestCrRead: (_owner, crId) => (crId === 'CR-1' || crId === 'CR-2' || crId === 'CR-3' ? read(2) : null),
      countToday: () => 0,
      alert: (message) => { alerts.push(message); },
      now: () => 0,
      ...patch,
    };
    const auto = new AutoReviewReads(deps);
    return { auto, starts, stops, alerts };
  }
  const candidate = (crId: string, revision = 3, author: string | null = 'sam') => ({ crId, revision, author });

  test('off by default; on, it reads only what changed since Michi\'s last read, skipping the user\'s own CRs', () => {
    const { auto, starts } = harness();
    assert.equal(auto.offer([candidate('CR-1')]), 0);
    auto.apply({ reviewAutoRead: true });
    assert.equal(auto.offer([candidate('CR-1', 3, 'ME'), candidate('CR-9'), candidate('CR-2', 2), candidate('CR-3')]), 1);
    assert.deepEqual(starts.map((s) => s.request), [{ ref: { kind: 'cr', crId: 'CR-3', pair: { from: 'base', to: 3 } }, mode: 'interdiff', fromRevision: 2 }]);
  });

  test('at most ROUND_CAP per offer and DAILY_CAP a day', () => {
    const { auto, starts } = harness();
    auto.apply({ reviewAutoRead: true });
    assert.equal(auto.offer([candidate('CR-1'), candidate('CR-2'), candidate('CR-3')]), ROUND_CAP);
    const full = harness({ countToday: () => DAILY_CAP - 1 });
    full.auto.apply({ reviewAutoRead: true });
    assert.equal(full.auto.offer([candidate('CR-1'), candidate('CR-2')]), 1);
    const spent = harness({ countToday: () => DAILY_CAP });
    spent.auto.apply({ reviewAutoRead: true });
    assert.equal(spent.auto.offer([candidate('CR-1')]), 0);
    assert.equal(starts.length, ROUND_CAP);
  });

  test(`${FAILURES_BEFORE_ALERT} failures in a row alert once and halt until the switch goes off and on`, () => {
    const { auto, starts, stops, alerts } = harness();
    auto.apply({ reviewAutoRead: true });
    for (let i = 0; i < FAILURES_BEFORE_ALERT; i++) {
      auto.offer([candidate('CR-1')]);
      starts.at(-1)!.settle!(false);
    }
    assert.equal(alerts.length, 1);
    assert.equal(auto.state, 'halted');
    assert.ok(stops.includes('auto'));
    assert.equal(auto.offer([candidate('CR-1')]), 0);
    auto.apply({ reviewAutoRead: false });
    auto.apply({ reviewAutoRead: true });
    assert.equal(auto.state, 'on');
    assert.equal(auto.offer([candidate('CR-1')]), 1);
  });

  test('a success resets the count; the stop switch stops running automatic reads', () => {
    const { auto, starts, stops, alerts } = harness();
    auto.apply({ reviewAutoRead: true });
    auto.offer([candidate('CR-1')]); starts.at(-1)!.settle!(false);
    auto.offer([candidate('CR-1')]); starts.at(-1)!.settle!(true);
    auto.offer([candidate('CR-1')]); starts.at(-1)!.settle!(false);
    auto.offer([candidate('CR-1')]); starts.at(-1)!.settle!(false);
    assert.equal(alerts.length, 0);
    auto.stop();
    assert.equal(auto.state, 'off');
    assert.deepEqual(stops, ['auto']);
  });

  test('candidates are the CRs waiting on the user\'s review, with their revision and author', () => {
    const item = (subtype: string, facts: Record<string, unknown>) => ({ subtype, facts } as unknown as CompanionItemDto);
    assert.deepEqual(autoReadCandidates([
      item('cr_review_requested', { cr: 'CR-5', revision: 4, author: 'sam' }),
      item('cr_review_stale', { cr: 'CR-6', revision: 2, author: null }),
      item('cr_watched', { cr: 'CR-7', revision: 3, author: 'sam' }),
      item('cr_review_requested', { cr: 'CR-8', revision: 1, author: 'sam' }),
      item('cr_review_requested', { cr: 'bad', revision: 3 }),
    ]), [{ crId: 'CR-5', revision: 4, author: 'sam' }, { crId: 'CR-6', revision: 2, author: null }]);
  });
});
