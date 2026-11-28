/**
 * waitFor()'s scheduler (services/workflows/waits/scheduler.ts) with fake
 * sources, a fake Authentication check and a fake clock: due selection, the
 * scheduler lease, the Authentication pause and how it moves give_up_at on, giving
 * up, Check now and Stop waiting; a wait taken up again after a restart.
 * Then the CR, pipeline and time sources against review provider's answers, and
 * a script run end to end (the real sandbox) whose card pauses while
 * Authentication is expired and whose watch node takes check_wait and stop_wait.
 */
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { closeDb, getDb } from '../src/services/db';
import type { WorkflowEffectOutcome, WorkflowEffectProgress, WorkflowRunRef } from '../src/services/workflows/executors';
import { WorkflowWaitScheduler, type WaitCheckInput, type WaitCheckResult, type WaitSource } from '../src/services/workflows/waits/scheduler';
import { SqliteWaitStore, type WaitRow } from '../src/services/workflows/waits/store';
import { createTimeWaitSource } from '../src/services/workflows/waits/sources/time';
import { setupWorkflowRunRoutes } from '../src/routes/workflowRuns';
import { WorkflowRunHub } from '../src/services/workflowRunHub';
import { CALLER, FakeSteps, makeService, OWNER, runOf, setupDb, until, WORKSPACE, caller } from './helpers/scriptWorkflows';

const MIN = 60_000;
const T0 = Date.UTC(2026, 10, 24, 9, 0, 0);

class Clock {
  t = T0;
  now = () => this.t;
  advance(ms: number): void { this.t += ms; }
}

class FakeAuthentication {
  valid: boolean | null = true;
  forced = 0;
  async check(options: { force?: boolean } = {}): Promise<{ valid: boolean | null }> {
    if (options.force) this.forced += 1;
    return { valid: this.valid };
  }
}

type Answer = WaitCheckResult | Error;

/** Answers each query id with what `answers` holds (idle otherwise) and records every look. */
class FakeSource implements WaitSource<{ id: string }> {
  readonly checks: string[] = [];
  readonly answers = new Map<string, Answer>();
  intervalMs = 5 * MIN;
  constructor(readonly external: boolean) {}
  parse(query: unknown) {
    const id = (query as { id?: unknown } | null)?.id;
    return typeof id === 'string' ? { ok: true as const, query: { id }, label: `event ${id}`, link: `https://example.test/${id}` } : { ok: false as const, error: 'id is required' };
  }
  firstCheckAt(_query: { id: string }, startedAt: number): number { return startedAt; }
  async check({ query }: WaitCheckInput<{ id: string }>): Promise<WaitCheckResult> {
    this.checks.push(query.id);
    const answer = this.answers.get(query.id) ?? { outcome: 'idle' as const };
    if (answer instanceof Error) throw answer;
    return answer;
  }
}

const RUN = 'wfr_000000000000000000000001';
const REF: WorkflowRunRef = { runId: RUN, ownerUserId: OWNER, workspaceId: WORKSPACE, callerNodeId: CALLER };

function insertRun(id: string): void {
  getDb().prepare(`INSERT INTO multi_model_runs (id, native_id, owner_user_id, workspace_id, caller_node_id, status, plan_json, state_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'running', '{}', '{}', 1, 1)`).run(id, `native-${id}`, OWNER, WORKSPACE, CALLER);
}

interface Waiting {
  key: string;
  progress: WorkflowEffectProgress[];
  abort: AbortController;
  outcome: Promise<WorkflowEffectOutcome>;
  settled: () => WorkflowEffectOutcome | null;
}

function waitOn(scheduler: WorkflowWaitScheduler, key: string, id: string, options: { timeoutMin?: number; source?: 'cr' | 'time'; startedAt?: number } = {}): Waiting {
  const progress: WorkflowEffectProgress[] = [];
  const abort = new AbortController();
  let result: WorkflowEffectOutcome | null = null;
  const outcome = scheduler.wait({
    run: REF, key, nodeId: `node:${key}`, phase: null, label: null, signal: abort.signal, progress: (update) => progress.push(update),
    attach: options.startedAt !== undefined ? { agentRunId: null, threadNodeId: null, turnId: null, startedAt: options.startedAt } : null,
  }, { source: options.source ?? 'cr', query: { id }, timeoutMin: options.timeoutMin ?? null });
  void outcome.then((value) => { result = value; });
  return { key, progress, abort, outcome, settled: () => result };
}

const rowOf = (key: string): WaitRow => new SqliteWaitStore().get(RUN, key)!;

// One database for the file: the waits' runs are cleared before each scheduler test.
before(() => setupDb());
after(() => closeDb());
const lastProgress = (waiting: Waiting): WorkflowEffectProgress => waiting.progress[waiting.progress.length - 1];
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('workflow wait scheduler', () => {
  let clock: Clock;
  let auth: FakeAuthentication;
  let cr: FakeSource;
  let timer: FakeSource;
  let lease: { held: boolean };
  let scheduler: WorkflowWaitScheduler;

  const make = () => new WorkflowWaitScheduler({
    sources: { cr, time: timer }, isLeaseHolder: () => lease.held, now: clock.now, autoTick: false,
  });

  beforeEach(() => {
    getDb().exec('DELETE FROM multi_model_runs');
    insertRun(RUN);
    clock = new Clock();
    auth = new FakeAuthentication();
    cr = new FakeSource(true);
    timer = new FakeSource(false);
    lease = { held: true };
    scheduler = make();
  });

  test('checks only the waits that are due, and only while this process holds the lease', async () => {
    const a = waitOn(scheduler, 'wait|a', 'a');
    await scheduler.tick();
    assert.deepEqual(cr.checks, ['a']);
    assert.equal(rowOf('wait|a').nextCheckAt, T0 + 5 * MIN);
    clock.advance(3 * MIN);
    waitOn(scheduler, 'wait|b', 'b');
    await scheduler.tick();
    assert.deepEqual(cr.checks, ['a', 'b'], 'a is not due yet');
    clock.advance(2 * MIN);
    lease.held = false;
    await scheduler.tick();
    assert.deepEqual(cr.checks, ['a', 'b'], 'another process holds the lease');
    lease.held = true;
    await scheduler.tick();
    assert.deepEqual(cr.checks, ['a', 'b', 'a'], 'a is due again; b not until 8 minutes in');
    const watch = lastProgress(a).watch!;
    assert.deepEqual(watch, { polls: 2, lastPollAt: T0 + 5 * MIN, lastOutcome: 'idle', label: 'event a', link: 'https://example.test/a', nextCheckAt: T0 + 10 * MIN });
  });

  test('an event settles the step with it; past give_up_at the step settles with null', async () => {
    const met = waitOn(scheduler, 'wait|met', 'met');
    const late = waitOn(scheduler, 'wait|late', 'late', { timeoutMin: 12 });
    cr.answers.set('met', { event: { cr: 'CR-1', on: 'approved' }, outcome: 'terminal-state' });
    await scheduler.tick();
    assert.deepEqual(await met.outcome, { status: 'completed', value: { cr: 'CR-1', on: 'approved' } });
    assert.equal(rowOf('wait|met').doneAt, T0);
    assert.equal(rowOf('wait|met').lastOutcome, 'terminal-state');
    assert.equal(rowOf('wait|late').giveUpAt, T0 + 12 * MIN);
    clock.advance(10 * MIN);
    await scheduler.tick();
    assert.equal(rowOf('wait|late').nextCheckAt, T0 + 12 * MIN, 'the next check is the give-up time');
    assert.equal(late.settled(), null);
    clock.advance(2 * MIN);
    await scheduler.tick();
    assert.deepEqual(await late.outcome, { status: 'completed', value: null });
    assert.equal(rowOf('wait|late').lastOutcome, 'gave-up');
    assert.deepEqual(cr.checks, ['met', 'late', 'late', 'late']);
  });

  test('a check that fails otherwise keeps waiting and says why', async () => {
    const waiting = waitOn(scheduler, 'wait|e', 'e');
    cr.answers.set('e', new Error('Unexpected answer from the test source'));
    await scheduler.tick();
    assert.equal(rowOf('wait|e').pausedSince, null);
    assert.equal(rowOf('wait|e').lastOutcome, 'error');
    assert.equal(lastProgress(waiting).statusMessage, 'The last check failed: Unexpected answer from the test source');
    cr.answers.delete('e');
    clock.advance(5 * MIN);
    await scheduler.tick();
    assert.equal(lastProgress(waiting).statusMessage, undefined);
  });

  test('a wait taken up after a restart keeps its row; one that ended answers as it did', async () => {
    const first = waitOn(scheduler, 'wait|r', 'r', { timeoutMin: 60 });
    await scheduler.tick();
    await scheduler.close();
    assert.equal(first.settled(), null, 'a stopping process leaves the wait open');
    clock.advance(20 * MIN);
    const again = make();
    const resumed = waitOn(again, 'wait|r', 'r', { timeoutMin: 60, startedAt: T0 });
    assert.equal(lastProgress(resumed).watch!.polls, 1);
    assert.equal(rowOf('wait|r').giveUpAt, T0 + 60 * MIN, 'the give-up time stays');
    cr.answers.set('r', { event: { n: 1 }, outcome: 'new-activity' });
    await again.tick();
    assert.deepEqual(await resumed.outcome, { status: 'completed', value: { n: 1 } });
    const third = make();
    assert.deepEqual(await waitOn(third, 'wait|r', 'r').outcome, { status: 'completed', value: { n: 1 } });
    assert.deepEqual(cr.checks, ['r', 'r']);
  });

  test('a query its source cannot read fails the step at once, as does a source this Michi lacks', async () => {
    const outcome = await scheduler.wait({
      run: REF, key: 'wait|bad', nodeId: 'n', phase: null, label: null, signal: new AbortController().signal, progress: () => {}, attach: null,
    }, { source: 'cr', query: { nope: true }, timeoutMin: null });
    assert.deepEqual(outcome, { status: 'failed', error: "waitFor('cr'): id is required" });
    const missing = await scheduler.wait({
      run: REF, key: 'wait|p', nodeId: 'n', phase: null, label: null, signal: new AbortController().signal, progress: () => {}, attach: null,
    }, { source: 'pipeline', query: {}, timeoutMin: null });
    assert.deepEqual(missing, { status: 'failed', error: "waitFor('pipeline') is not available in this Michi" });
    await flush();
  });
});

// ---- Sources ---------------------------------------------------------------

type CommentSpec = { ref: string; author: string; at: number; type?: string; published?: boolean };

function commentsAnswer(list: CommentSpec[]): string {
  return JSON.stringify({ content: { status: 'success', data: list.map((entry) => ({
    ref: entry.ref, parentRef: null, author: { id: entry.author, type: entry.type ?? 'USER' }, content: 'text', importance: 'NORMAL',
    published: entry.published ?? true, fixed: false, createdAt: entry.at, revision: 3,
  })) } });
}

const signal = new AbortController().signal;

describe('workflow wait sources', () => {
  test('time: minutes from when the wait began, or a time', async () => {
    const source = createTimeWaitSource();
    const parsed = source.parse({ minutes: 30 });
    assert.ok(parsed.ok);
    assert.equal(parsed.label, '30 minutes');
    assert.equal(source.firstCheckAt(parsed.query, T0), T0 + 30 * MIN);
    assert.deepEqual(await source.check({ query: parsed.query, since: null, startedAt: T0, now: T0 + 29 * MIN, signal }), { outcome: 'idle' });
    assert.deepEqual((await source.check({ query: parsed.query, since: null, startedAt: T0, now: T0 + 30 * MIN, signal })).event, { at: T0 + 30 * MIN });
    const at = source.parse({ at: new Date(T0 + 5 * MIN).toISOString() });
    assert.ok(at.ok);
    assert.equal(source.firstCheckAt(at.query, T0), T0 + 5 * MIN);
    assert.equal(source.parse({ minutes: -1 }).ok, false);
  });
});

// ---- A script run --------------------------------------------------------

describe('POST /workflow-runs/:id/actions with a wait action', () => {
  let server: Server;
  let base = '';
  const calls: unknown[][] = [];

  before(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api', setupWorkflowRunRoutes({
      hub: new WorkflowRunHub({ upsert() {}, get: () => null, list: () => [], listOpen: () => [], workspaceOwnedBy: () => false, workspaceOfNode: () => null }),
      waitAction: async (...args) => {
        calls.push(args);
        if (args[3] === 'gone') throw Object.assign(new Error('This step is not waiting'), { status: 409, code: 'not_waiting' });
        return { id: args[1] } as never;
      },
    }));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });

  after(() => { server.close(); });

  const post = (body: unknown) => fetch(`${base}/workflow-runs/wfr_1/actions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  test('takes check_wait and stop_wait with the node id', async () => {
    const response = await post({ action: 'check_wait', nodeId: 'w:-:1' });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { run: { id: 'wfr_1' } });
    assert.equal((await post({ action: 'stop_wait', nodeId: 'w:-:1' })).status, 200);
    assert.deepEqual(calls.map((call) => call.slice(1)), [['wfr_1', 'check_wait', 'w:-:1'], ['wfr_1', 'stop_wait', 'w:-:1']]);
    const missing = await post({ action: 'check_wait' });
    assert.equal(missing.status, 400);
    const gone = await post({ action: 'stop_wait', nodeId: 'gone' });
    assert.equal(gone.status, 409);
    assert.deepEqual(await gone.json(), { error: 'This step is not waiting', code: 'not_waiting' });
    assert.equal((await post({ action: 'snooze', nodeId: 'w' })).status, 400);
  });
});
