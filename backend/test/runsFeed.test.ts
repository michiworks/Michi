import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import express from 'express';
import { AgentRunCompletionMode, AgentRunEventType, parseRunSummaryV1 } from 'michi-shared';
import { setupRunsFeedRoutes } from '../src/routes/runsFeed';
import { AgentRunsRepository } from '../src/services/agentRunsRepository';
import { closeDb, getDb, initDb, runInTransaction } from '../src/services/db';
import { log } from '../src/services/logger';
import { SqliteMultiModelStore } from '../src/services/multiModel/store';
import { publishRunChange, subscribeRunChanges, type RunChange } from '../src/services/runs/runEvents';
import { listRunFeedSnapshot } from '../src/services/runs/runFeedReads';
import { RunsRepository } from '../src/services/runs/runsRepository';
import { WorkflowRunHub } from '../src/services/workflowRunHub';

const A = 'owner-a';
const B = 'owner-b';
const oldDir = process.env.MICHI_DATA_DIR;
const oldCloud = process.env.MICHI_CLOUD;
let dir: string;

beforeEach(() => {
  closeDb();
  dir = mkdtempSync(join(tmpdir(), 'runs-feed-'));
  process.env.MICHI_DATA_DIR = dir;
  // Cloud mode: a workspace belongs to its stored owner only.
  process.env.MICHI_CLOUD = '1';
  initDb().exec(`
    INSERT INTO workspaces(id, name, owner_user_id, created_at) VALUES ('w', 'A', '${A}', 1), ('w-b', 'B', '${B}', 1);
    INSERT INTO nodes(id, workspace_id) VALUES ('caller', 'w'), ('caller-b', 'w-b');
  `);
});
afterEach(() => {
  closeDb();
  if (oldDir === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = oldDir;
  if (oldCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = oldCloud;
  rmSync(dir, { recursive: true, force: true });
});

const terminal = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
/** A header row as the importer would leave it; publishes nothing. */
function insertHeader(id: string, updatedAt: number, { owner = A, workspace = 'w', status = 'completed' } = {}) {
  getDb().prepare(`INSERT INTO runs (id, owner_user_id, workspace_id, root_run_id, executor, skin, driver, runtime, title,
    status, revision, created_at, updated_at, ended_at) VALUES (?, ?, ?, ?, 'script', 'compare', 'multi_model_v1', 'michi', ?, ?, 0, 1, ?, ?)`)
    .run(id, owner, workspace, id, id, status, updatedAt, terminal.has(status) ? updatedAt : null);
}

function compareStore() {
  return new SqliteMultiModelStore();
}

function insertCompare(id: string, { owner = A, workspace = 'w', caller = 'caller', nativeId = `native-${id}` } = {}) {
  compareStore().insertRun({
    ownerUserId: owner, workspaceId: workspace, callerNodeId: caller, callerTurnId: null, callerMessageId: null,
    createdAt: 10, startedAt: null, endedAt: null, id, nativeId, askMessageId: null, status: 'proposed',
    plan: { version: 1, title: 'Compare', askPreview: '', reviewRounds: 0, sharedPrompt: '', sharedContext: 'fork',
      threads: [], nextAddedKey: 1, caller: { runtimeId: 'pi', runtimeLabel: 'Pi', modelLabel: 'Default' } },
    state: { version: 1, currentStep: 0, permissionMode: 'ask', approveForMe: false, threads: {}, addenda: [],
      cancelRequested: false, statusDetail: null, synthesis: { status: 'pending', turnId: null, attempt: 0,
        startedAt: null, endedAt: null, summary: null, error: null, messageId: null, totalTokens: null } },
  }, 10);
}

function setCompareStatus(id: string, status: 'running' | 'completed', at: number) {
  const store = compareStore();
  const run = store.getRunById(id)!;
  run.status = status;
  run.startedAt = 10;
  run.endedAt = status === 'completed' ? at : null;
  assert.ok(store.saveRun(run, run.revision, at));
}

function createAgent(repo: AgentRunsRepository, operationId: string) {
  return repo.createRun({
    operationId, ownerUserId: A, workspaceId: 'w', definitionId: null, definitionRevision: null,
    effectiveDefinition: {
      version: 1, name: 'Worker', description: 'Run a task', instructions: 'Run it',
      runtimeProfile: { version: 1, runtimeId: 'pi' }, fallbackChain: [],
      capabilitySnapshot: { version: 1, entries: [] },
      permissionPolicy: { version: 1, preset: 'research', categories: {}, maxDelegationDepth: 2,
        maxConcurrentRuns: 3, maxWallTimeMs: 1000, maxAttempts: 2 },
      contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true,
        allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 1000 },
    },
    task: operationId, title: operationId, invocationMode: 'manual', completionMode: AgentRunCompletionMode.Detach,
    parentRunId: null, parentAttemptId: null, parentNodeId: null, parentTurnId: null, parentMessageId: null, parentToolCallId: null,
    contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 }, expectedResult: null,
    executionEnvironment: { version: 1, kind: 'shared_workspace', cwd: '/tmp/w', sourceWorkspaceId: 'w',
      snapshotHash: 'a'.repeat(64), createdAt: 1 },
    expiresAt: null, initialEvent: { type: AgentRunEventType.RunStatusChanged, payload: { version: 1, from: null, to: 'queued' } },
  });
}

interface Frame { event: string; data: any }

function within<T>(promise: Promise<T>, what: string, ms = 5_000): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms); }),
  ]);
}

async function until(predicate: () => boolean) {
  for (let i = 0; i < 200 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(predicate(), 'condition did not become true');
}

/** Every summary the feed writes is exactly a RunSummaryV1. */
function assertSummary(run: unknown) {
  assert.deepEqual(parseRunSummaryV1(run), run);
}

async function start(t: TestContext, options: Partial<Parameters<typeof setupRunsFeedRoutes>[0]> = {}) {
  let listeners = 0;
  const subscribe = (listener: (change: RunChange) => void) => {
    listeners++;
    const off = subscribeRunChanges(listener);
    return () => { listeners--; off(); };
  };
  const app = express();
  app.use((req: any, _res, next) => { const user = req.header('x-user'); if (user) req.user = { id: user }; next(); });
  app.use('/api', setupRunsFeedRoutes({ workspaces: new WorkflowRunHub(), subscribe, heartbeatMs: 60_000, ...options }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const controllers: AbortController[] = [];
  t.after(async () => {
    for (const controller of controllers) controller.abort();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const request = (workspaceId: string | null, user: string | null = A) => {
    const controller = new AbortController();
    controllers.push(controller);
    const query = workspaceId === null ? '' : `?workspaceId=${encodeURIComponent(workspaceId)}`;
    return fetch(`${base}/runs/subscribe${query}`, { headers: user ? { 'x-user': user } : {}, signal: controller.signal });
  };
  const open = async (workspaceId = 'w', user = A) => {
    const response = await request(workspaceId, user);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'text/event-stream');
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    /** The next frame, or null once the server closed the stream. */
    const next = (): Promise<Frame | null> => within((async () => {
      for (;;) {
        const end = buffer.indexOf('\n\n');
        if (end >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = /^data: (.*)$/m.exec(block)?.[1];
          return { event: /^event: (.*)$/m.exec(block)?.[1] ?? 'message', data: data === undefined ? undefined : JSON.parse(data) };
        }
        const chunk = await reader.read().catch(() => ({ done: true as const, value: undefined }));
        if (chunk.done) return null;
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    })(), 'an SSE frame');
    const frame = async (): Promise<Frame> => {
      const value = await next();
      assert.ok(value, 'the feed closed');
      if (value.event === 'summary') assertSummary(value.data);
      return value;
    };
    const snapshot = async () => {
      const first = await frame();
      assert.equal(first.event, 'snapshot');
      assert.deepEqual(Object.keys(first.data), ['runs']);
      for (const run of first.data.runs) assertSummary(run);
      return first.data.runs as ReturnType<typeof parseRunSummaryV1>[];
    };
    return { next, frame, snapshot, cancel: () => reader.cancel().catch(() => {}) };
  };
  return { request, open, listeners: () => listeners };
}

test('dual writes publish after commit, and never for a rolled-back write', t => {
  const warns = t.mock.method(log, 'warn', () => {});
  const seen: RunChange[] = [];
  const off = subscribeRunChanges(change => seen.push(change));
  t.after(off);

  runInTransaction(() => {
    insertCompare('kept');
    setCompareStatus('kept', 'running', 12);
    assert.deepEqual(seen, [], 'nothing before the commit');
  });
  assert.deepEqual(seen, [{ ownerUserId: A, workspaceId: 'w', runId: 'kept', kind: 'upsert' }]);

  seen.length = 0;
  assert.throws(() => runInTransaction(() => {
    insertCompare('rolled-back');
    throw new Error('outer rollback');
  }), /outer rollback/);
  assert.deepEqual(seen, []);

  // The header savepoint fails and rolls back alone; the legacy write commits, unannounced.
  getDb().exec(`CREATE TEMP TRIGGER fail_header AFTER UPDATE ON runs BEGIN SELECT RAISE(FAIL, 'header failed'); END`);
  setCompareStatus('kept', 'running', 20);
  assert.deepEqual(seen, []);
  assert.equal(warns.mock.callCount(), 1);
  getDb().exec('DROP TRIGGER fail_header');

  // A fenced write that changes nothing projects nothing.
  const store = compareStore();
  assert.equal(store.saveRun(store.getRunById('kept')!, 99, 30), false);
  assert.deepEqual(seen, []);
});

test('scopes the snapshot and live changes to the owner and workspace', async t => {
  insertHeader('mine', 5);
  insertHeader('foreign-owner', 6, { owner: B });
  insertHeader('theirs', 7, { owner: B, workspace: 'w-b' });
  insertHeader('mine-in-theirs', 8, { workspace: 'w-b' });
  const f = await start(t);

  assert.equal((await f.request('w-b', A)).status, 404);
  assert.equal((await f.request('missing', A)).status, 404);
  assert.equal((await f.request('w', null)).status, 401);
  assert.equal((await f.request(null, A)).status, 400);
  assert.equal(f.listeners(), 0);

  const mine = await f.open('w', A);
  assert.deepEqual((await mine.snapshot()).map(run => run.id), ['mine']);
  const theirs = await f.open('w-b', B);
  assert.deepEqual((await theirs.snapshot()).map(run => run.id), ['theirs']);

  // Other scopes' changes, and one that names another owner's run, reach neither feed.
  publishRunChange({ ownerUserId: B, workspaceId: 'w', runId: 'foreign-owner', kind: 'upsert' });
  publishRunChange({ ownerUserId: A, workspaceId: 'w-b', runId: 'mine-in-theirs', kind: 'upsert' });
  publishRunChange({ ownerUserId: A, workspaceId: 'w', runId: 'foreign-owner', kind: 'upsert' });
  insertCompare('b-live', { owner: B, workspace: 'w-b', caller: 'caller-b' });
  const live = await theirs.frame();
  assert.deepEqual([live.event, live.data.id, live.data.workspaceId], ['summary', 'b-live', 'w-b']);

  insertCompare('a-live');
  const next = await mine.frame();
  assert.deepEqual([next.event, next.data.id, next.data.workspaceId], ['summary', 'a-live', 'w']);
});

test('the snapshot holds at most 50 runs, active first, then the most recently updated', async t => {
  for (let i = 0; i < 55; i++) insertHeader(`done-${String(i).padStart(2, '0')}`, 100 + i);
  insertHeader('active-old', 1, { status: 'running' });
  insertHeader('active-new', 3, { status: 'proposed' });
  insertHeader('active-mid', 2, { status: 'paused' });
  insertHeader('active-elsewhere', 4, { status: 'running', owner: B, workspace: 'w-b' });
  const f = await start(t);
  const runs = await (await f.open()).snapshot();
  assert.equal(runs.length, 50);
  assert.deepEqual(runs.slice(0, 3).map(run => run.id), ['active-new', 'active-mid', 'active-old']);
  assert.deepEqual(runs.slice(3).map(run => run.id), Array.from({ length: 47 }, (_, i) => `done-${String(54 - i).padStart(2, '0')}`));
});

test('the snapshot adds shared ancestors once and counts direct children within scope', () => {
  for (let i = 0; i < 50; i++) insertHeader(`new-${i}`, 100 + i);
  insertHeader('root', 1);
  insertHeader('middle', 2);
  insertHeader('leaf', 3, { status: 'waiting' });
  insertHeader('sibling', 4, { status: 'running' });
  insertHeader('foreign', 5, { owner: B });
  insertHeader('elsewhere', 5, { workspace: 'w-b' });
  getDb().exec(`UPDATE runs SET parent_run_id = 'root', root_run_id = 'root' WHERE id = 'middle';
    UPDATE runs SET parent_run_id = 'middle', root_run_id = 'root' WHERE id IN ('leaf', 'sibling', 'foreign', 'elsewhere')`);
  const snapshot = listRunFeedSnapshot(A, 'w', 50);
  assert.equal(snapshot.length, 52);
  assert.deepEqual(snapshot.slice(50).map(run => [run.id, run.childCounts]), [
    ['middle', { total: 2, active: 2 }], ['root', { total: 1, active: 0 }],
  ]);
});

test('a deep chain adds at most 200 ancestors', () => {
  for (let i = 0; i <= 205; i++) {
    insertHeader(`r${i}`, i);
    if (i) getDb().prepare("UPDATE runs SET parent_run_id = ?, root_run_id = 'r0' WHERE id = ?").run(`r${i - 1}`, `r${i}`);
  }
  const snapshot = listRunFeedSnapshot(A, 'w', 1);
  assert.deepEqual(snapshot.map(run => run.id), Array.from({ length: 201 }, (_, i) => `r${205 - i}`));
});

test('streams a moved child and counts for both parents at unchanged revisions', async t => {
  insertHeader('old', 1);
  insertHeader('new', 1);
  insertHeader('child', 2, { status: 'queued' });
  getDb().exec("UPDATE runs SET parent_run_id = 'old', root_run_id = 'old' WHERE id = 'child'");
  const feed = await (await start(t)).open();
  const snapshot = await feed.snapshot();
  const child = snapshot.find(run => run.id === 'child')!;
  const repo = new RunsRepository();
  const move = { summary: { ...child, parentRunId: 'new', rootRunId: 'new' }, driver: 'multi_model_v1' as const,
    ownerUserId: A, parentAttemptId: null, nativeId: null, expiresAt: null };
  assert.equal(repo.upsertHeader(move, 'live'), 'written');
  const delivered = new Map<string, ReturnType<typeof parseRunSummaryV1>>();
  for (let i = 0; i < 3; i++) {
    const { data } = await feed.frame();
    delivered.set(data.id, data);
  }
  assert.equal(delivered.get('child')!.parentRunId, 'new');
  assert.deepEqual(delivered.get('old')!.childCounts, { total: 0, active: 0 });
  assert.deepEqual(delivered.get('new')!.childCounts, { total: 1, active: 1 });
  assert.equal(repo.upsertHeader({ ...move, summary: { ...move.summary, status: 'failed', endedAt: 2 } }, 'live'), 'written');
  assert.equal((await feed.frame()).data.status, 'failed');
  assert.deepEqual((await feed.frame()).data.childCounts, { total: 1, active: 0 });
});

test('streams upserts and deletes of dual-written legacy changes, and nothing for a rolled-back write', async t => {
  t.mock.method(log, 'warn', () => {});
  const f = await start(t);
  const feed = await f.open();
  assert.deepEqual(await feed.snapshot(), []);

  insertCompare('compare');
  const created = await feed.frame();
  assert.deepEqual([created.event, created.data.id, created.data.status, created.data.revision], ['summary', 'compare', 'proposed', 0]);

  assert.throws(() => runInTransaction(() => {
    insertCompare('rolled-back');
    throw new Error('outer rollback');
  }), /outer rollback/);
  setCompareStatus('compare', 'running', 20);
  const running = await feed.frame();
  assert.deepEqual([running.event, running.data.id, running.data.status, running.data.revision], ['summary', 'compare', 'running', 1]);

  let now = 50;
  const agents = new AgentRunsRepository({ now: () => now });
  const agent = createAgent(agents, 'agent');
  const queued = await feed.frame();
  assert.deepEqual([queued.event, queued.data.id, queued.data.status, queued.data.executor], ['summary', agent.id, 'queued', 'headless']);
  assert.ok(agents.cancelRunWithoutHandle(A, agent.id, 'finished'));
  const cancelled = await feed.frame();
  assert.deepEqual([cancelled.data.status, cancelled.data.revision], ['cancelled', queued.data.revision + 1]);
  now++;
  assert.ok(agents.archiveRun(A, agent.id));
  // Same revision, later updatedAt: an Agent Run's header changes between events too.
  const archived = await feed.frame();
  assert.deepEqual([archived.data.revision, archived.data.updatedAt], [cancelled.data.revision, now]);
  assert.ok(agents.deleteRun(A, agent.id));
  assert.deepEqual(await feed.frame(), { event: 'removed', data: { id: agent.id } });
});

test('dedupes by revision against the snapshot and earlier frames', async t => {
  insertCompare('compare');
  const f = await start(t);
  const feed = await f.open();
  const [snapshotted] = await feed.snapshot();
  assert.deepEqual([snapshotted.id, snapshotted.revision], ['compare', 0]);

  // Announced again at the revision the subscriber already has: nothing goes out.
  publishRunChange({ ownerUserId: A, workspaceId: 'w', runId: 'compare', kind: 'upsert' });
  await new Promise(resolve => setImmediate(resolve));
  publishRunChange({ ownerUserId: A, workspaceId: 'w', runId: 'compare', kind: 'upsert' });
  setCompareStatus('compare', 'running', 20);
  // Two changes before the flush collapse to the current header.
  setCompareStatus('compare', 'completed', 30);
  const done = await feed.frame();
  assert.deepEqual([done.event, done.data.status, done.data.revision], ['summary', 'completed', 2]);
  publishRunChange({ ownerUserId: A, workspaceId: 'w', runId: 'compare', kind: 'upsert' });

  // A Michi card replaced by its script driver restarts the revision clock under another executor.
  const hub = new WorkflowRunHub(undefined, () => 40);
  const context = { ownerUserId: A, workspaceId: 'w', callerNodeId: 'caller', callerTurnId: null, callerMessageId: null, nodeId: 'caller' };
  let card = hub.update(context, 'michi', 'card', r => ({ ...r, name: 'Card' }))!;
  card = hub.update(context, 'michi', 'card', r => ({ ...r, name: 'Card, renamed' }))!;
  hub.flush();
  let history = await feed.frame();
  while (history.data.revision < card.revision) history = await feed.frame();
  assert.deepEqual([history.data.id, history.data.executor], [card.id, 'observed']);
  assert.ok(history.data.revision > 0);
  insertCompare(card.id, { nativeId: card.nativeId });
  const driver = await feed.frame();
  assert.deepEqual([driver.data.id, driver.data.executor, driver.data.revision], [card.id, 'script', 0]);
});

test('closes a subscriber whose pending changes overflow, and removes its listener', async t => {
  t.mock.method(log, 'warn', () => {});
  const f = await start(t, { maxPendingRuns: 2 });
  const feed = await f.open();
  await feed.snapshot();
  assert.equal(f.listeners(), 1);
  // Repeated changes to one run take one slot.
  for (let i = 0; i < 5; i++) publishRunChange({ ownerUserId: A, workspaceId: 'w', runId: 'r-1', kind: 'upsert' });
  publishRunChange({ ownerUserId: A, workspaceId: 'w', runId: 'r-2', kind: 'upsert' });
  assert.equal(f.listeners(), 1);
  publishRunChange({ ownerUserId: A, workspaceId: 'w', runId: 'r-3', kind: 'delete' });
  assert.equal(f.listeners(), 0);
  assert.equal(await feed.next(), null);
  // The client resubscribes for a new snapshot.
  assert.deepEqual(await (await f.open()).snapshot(), []);
});

test('a disconnect removes the listener; a quiet feed sends heartbeats', async t => {
  const f = await start(t, { heartbeatMs: 20 });
  const feed = await f.open();
  await feed.snapshot();
  assert.deepEqual(await feed.frame(), { event: 'heartbeat', data: {} });
  assert.equal(f.listeners(), 1);
  await feed.cancel();
  await until(() => f.listeners() === 0);
  // Later changes find no subscriber.
  insertCompare('after-close');
  assert.equal(f.listeners(), 0);
});
