import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { WorkflowRunDtoV1 } from 'michi-shared';
import { MultiModelError } from '../src/agents/multiModelTool';
import { setupMultiModelRunRoutes, type MultiModelRunRouteDeps } from '../src/routes/multiModelRuns';
import type { StepDetail, StepPartPage } from '../src/services/multiModel/graph/stepInspection';

const RUN = { id: 'wfr_1', runtime: 'michi' } as WorkflowRunDtoV1;
const PAGE: StepPartPage = { part: 'output', partial: true, text: 'So far', totalBytes: 12, nextCursor: '6' };
const DETAIL = { record: { stepId: 'review-a' } } as StepDetail;

describe('multi-model run routes', () => {
  const calls: unknown[][] = [];
  let server: Server;
  let base = '';

  /** alice owns wfr_1; every other owner gets 404, as the store's owner-scoped lookup gives. */
  const owned = (owner: string, runId: string) => {
    if (owner !== 'alice' || runId !== 'wfr_1') throw new MultiModelError('not_found', 'not_found', 404);
  };
  const orchestrator: MultiModelRunRouteDeps['orchestrator'] = {
    readyModelsFor: async (owner, workspaceId) => { calls.push(['ready', owner, workspaceId]); return { version: 1, runtimes: [] }; },
    editPlan: async (owner, runId, edit) => { owned(owner, runId); calls.push(['edit', edit]); return RUN; },
    startRun: async (owner, runId) => {
      owned(owner, runId);
      throw new MultiModelError('already_running', 'Another multi-model run is already running in this chat', 409);
    },
    cancelProposal: async (owner, runId) => { owned(owner, runId); calls.push(['cancel']); return RUN; },
    stopAll: async (owner, runId) => { owned(owner, runId); throw new Error('boom'); },
    retryRun: async (owner, runId) => { owned(owner, runId); throw new MultiModelError('thread_busy', 'Still stopping', 409); },
    stopThread: async (owner, runId, key) => { owned(owner, runId); calls.push(['stopThread', key]); return RUN; },
    retryThread: async (owner, runId, key) => { owned(owner, runId); calls.push(['retryThread', key]); return RUN; },
    replaceThread: async (owner, runId, key, pick) => { owned(owner, runId); calls.push(['replace', key, pick]); return RUN; },
    startRunV2: async (owner, runId, start) => {
      owned(owner, runId);
      if (start.expectedRevision !== 2) throw new MultiModelError('revision_mismatch', 'The plan changed; review revision 2 before starting it', 409);
      calls.push(['startV2', start]);
      return RUN;
    },
    skipStep: async (owner, runId, stepId) => { owned(owner, runId); calls.push(['skip', stepId]); return RUN; },
    continueBudget: async (owner, runId) => { owned(owner, runId); calls.push(['continue']); return RUN; },
    confirmPresetDraft: async (owner, runId, draftRevision) => { owned(owner, runId); calls.push(['confirm', draftRevision]); return RUN; },
    discardPresetDraft: async (owner, runId, draftRevision) => { owned(owner, runId); calls.push(['discard', draftRevision]); return RUN; },
    inspection: {
      stepDetail: (owner, runId, stepId) => { owned(owner, runId); calls.push(['detail', stepId]); return DETAIL; },
      pagePart: (owner, runId, stepId, part, cursor, limitBytes) => { owned(owner, runId); calls.push(['page', stepId, part, cursor, limitBytes]); return PAGE; },
    },
  };

  before(async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { id: unknown } }).user = { id: req.headers['x-user'] }; next(); });
    app.use('/api', setupMultiModelRunRoutes({ orchestrator, hub: { workspaceOwnedBy: (owner, workspaceId) => owner === 'alice' && workspaceId === 'ws-a' } }));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });
  after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const request = async (method: string, path: string, body?: unknown, user = 'alice') => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'x-user': user },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };

  test('ready models need a workspace the caller owns', async () => {
    assert.equal((await request('GET', '/multi-model/ready-models')).status, 400);
    assert.equal((await request('GET', '/multi-model/ready-models?workspaceId=ws-a', undefined, 'bob')).status, 404);
    const ok = await request('GET', '/multi-model/ready-models?workspaceId=ws-a');
    assert.deepEqual([ok.status, ok.body], [200, { version: 1, runtimes: [] }]);
    assert.deepEqual(calls.at(-1), ['ready', 'alice', 'ws-a']);
  });

  test('plan edits are parsed with the shared parser', async () => {
    assert.equal((await request('PATCH', '/multi-model-runs/wfr_1/plan', { op: 'explode', key: 't1' })).status, 400);
    const ok = await request('PATCH', '/multi-model-runs/wfr_1/plan', { op: 'remove', key: 't1' });
    assert.deepEqual([ok.status, ok.body], [200, { run: RUN }]);
    assert.deepEqual(calls.at(-1), ['edit', { op: 'remove', key: 't1' }]);
  });

  test('errors map to their status and code; unknown errors to 502', async () => {
    assert.deepEqual(await request('POST', '/multi-model-runs/wfr_1/start'),
      { status: 409, body: { error: 'Another multi-model run is already running in this chat', code: 'already_running' } });
    assert.deepEqual(await request('POST', '/multi-model-runs/wfr_1/retry'), { status: 409, body: { error: 'Still stopping', code: 'thread_busy' } });
    assert.deepEqual(await request('POST', '/multi-model-runs/wfr_1/stop'), { status: 502, body: { error: 'boom' } });
    assert.equal((await request('POST', '/multi-model-runs/wfr_1/cancel')).status, 200);
  });

  test("another owner's run is 404", async () => {
    for (const path of ['/start', '/cancel', '/stop', '/retry', '/threads/t1/stop', '/threads/t1/retry', '/steps/review-a/skip', '/budget/continue']) {
      assert.equal((await request('POST', `/multi-model-runs/wfr_1${path}`, undefined, 'bob')).status, 404, path);
    }
    assert.equal((await request('POST', '/multi-model-runs/wfr_1/start', { expectedRevision: 2, autonomy: 'ask' }, 'bob')).status, 404);
    assert.equal((await request('PATCH', '/multi-model-runs/wfr_1/plan', { op: 'remove', key: 't1' }, 'bob')).status, 404);
    for (const query of ['', '?part=output']) {
      assert.equal((await request('GET', `/multi-model-runs/wfr_1/steps/review-a${query}`, undefined, 'bob')).status, 404, query);
    }
  });

  test('a workflow plan\'s Start maps the permission choice and answers a stale revision with 409 revision_mismatch', async () => {
    const ok = await request('POST', '/multi-model-runs/wfr_1/start', { expectedRevision: 2, autonomy: 'approve', budgetTokens: 50_000 });
    assert.deepEqual([ok.status, ok.body], [200, { run: RUN }]);
    assert.deepEqual(calls.at(-1), ['startV2', { expectedRevision: 2, autonomy: { mode: 'ask', approveForMe: true }, budgetTokens: 50_000 }]);
    assert.equal((await request('POST', '/multi-model-runs/wfr_1/start', { expectedRevision: 2, autonomy: 'trust' })).status, 200);
    assert.deepEqual(calls.at(-1), ['startV2', { expectedRevision: 2, autonomy: { mode: 'trust', approveForMe: false } }]);
    assert.deepEqual(await request('POST', '/multi-model-runs/wfr_1/start', { expectedRevision: 1, autonomy: 'ask' }),
      { status: 409, body: { error: 'The plan changed; review revision 2 before starting it', code: 'revision_mismatch' } });
    for (const body of [{ expectedRevision: 2 }, { autonomy: 'ask' }, { expectedRevision: 2, autonomy: 'always' }, { expectedRevision: 2, autonomy: 'ask', budgetTokens: '9' }]) {
      assert.equal((await request('POST', '/multi-model-runs/wfr_1/start', body)).status, 400, JSON.stringify(body));
    }
  });

  test('a preset draft\'s Save and Discard name the draft revision they answer, for the run\'s owner only', async () => {
    for (const answer of ['confirm', 'discard']) {
      assert.deepEqual(await request('POST', `/multi-model-runs/wfr_1/preset-draft/${answer}`, { draftRevision: 2 }), { status: 200, body: { run: RUN } });
      assert.deepEqual(calls.at(-1), [answer, 2]);
      for (const body of [undefined, {}, { draftRevision: 0 }, { draftRevision: '2' }]) {
        assert.equal((await request('POST', `/multi-model-runs/wfr_1/preset-draft/${answer}`, body)).status, 400, `${answer} ${JSON.stringify(body)}`);
      }
      assert.equal((await request('POST', `/multi-model-runs/wfr_1/preset-draft/${answer}`, { draftRevision: 2 }, 'bob')).status, 404);
    }
  });

  test('Skip and Continue reach the run; a step id is validated', async () => {
    assert.deepEqual(await request('POST', '/multi-model-runs/wfr_1/steps/review-a/skip'), { status: 200, body: { run: RUN } });
    assert.deepEqual(await request('POST', '/multi-model-runs/wfr_1/budget/continue'), { status: 200, body: { run: RUN } });
    assert.deepEqual(calls.slice(-2), [['skip', 'review-a'], ['continue']]);
    for (const stepId of ['finish', 'Review', '1st']) {
      assert.equal((await request('POST', `/multi-model-runs/wfr_1/steps/${stepId}/skip`)).status, 400, stepId);
      assert.equal((await request('GET', `/multi-model-runs/wfr_1/steps/${stepId}`)).status, 400, stepId);
    }
  });

  test('a step\'s part is the inspection\'s page as it is; without a part, its detail', async () => {
    assert.deepEqual(await request('GET', '/multi-model-runs/wfr_1/steps/review-a?part=output&cursor=6&limitBytes=4096'), { status: 200, body: PAGE });
    assert.deepEqual(calls.at(-1), ['page', 'review-a', 'output', '6', 4096]);
    await request('GET', '/multi-model-runs/wfr_1/steps/review-a?part=prompt');
    assert.deepEqual(calls.at(-1), ['page', 'review-a', 'prompt', undefined, undefined]);
    assert.deepEqual(await request('GET', '/multi-model-runs/wfr_1/steps/review-a'), { status: 200, body: DETAIL });
    assert.deepEqual(calls.at(-1), ['detail', 'review-a']);
    for (const query of ['?part=output&limitBytes=0', '?part=output&limitBytes=many', '?part=output&part=log']) {
      assert.equal((await request('GET', `/multi-model-runs/wfr_1/steps/review-a${query}`)).status, 400, query);
    }
  });

  test('thread keys and picks are validated', async () => {
    assert.equal((await request('POST', '/multi-model-runs/wfr_1/threads/x1/stop')).status, 400);
    assert.equal((await request('POST', '/multi-model-runs/wfr_1/threads/t0/retry')).status, 400);
    assert.equal((await request('POST', '/multi-model-runs/wfr_1/threads/t100/retry')).status, 400);
    assert.equal((await request('POST', '/multi-model-runs/wfr_1/threads/a1/replace', { pick: {} })).status, 400);
    assert.equal((await request('POST', '/multi-model-runs/wfr_1/threads/t2/stop')).status, 200);
    assert.equal((await request('POST', '/multi-model-runs/wfr_1/threads/a12/retry')).status, 200);
    const replaced = await request('POST', '/multi-model-runs/wfr_1/threads/a1/replace', { pick: { runtimeId: 'codex', modelId: 'gpt' } });
    assert.equal(replaced.status, 200);
    assert.deepEqual(calls.slice(-3), [['stopThread', 't2'], ['retryThread', 'a12'], ['replace', 'a1', { runtimeId: 'codex', modelId: 'gpt' }]]);
  });
});
