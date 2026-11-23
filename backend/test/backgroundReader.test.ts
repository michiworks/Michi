import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker, type MessagePort } from 'node:worker_threads';
import { BackgroundReader } from '../src/services/backgroundReader';
import { closeDb, getDb, getDbPath, initDb } from '../src/services/db';
import { findMaintenanceWork, MaintenanceCoordinator } from '../src/services/metaAgent/maintenanceCoordinator';
import { ensureHomeState } from '../src/services/metaAgent/firstRunStore';
import { candidateRows } from '../src/services/companion/sources/michi';
import { ScheduledJobsRepository } from '../src/services/scheduledJobs/repository';
import { seedConversation } from './helpers/homeConversations';

const idle = { turnRunning: false, lastActivityAt: null };

/** A worker that answers on the reply port the reader hands it, after `body` (evaluated with `id` and workerData in scope). */
function fixture(body: string, data: Record<string, unknown> = {}) {
  return (_dbPath: string, replies: MessagePort) => new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    parentPort.on('message', ({ id }) => {
      workerData.port.postMessage({ id, started: true });
      ${body}
    });`, { eval: true, workerData: { ...data, port: replies }, transferList: [replies] });
}

const answer = "workerData.port.postMessage({ id, durationMs: 5, result: { work: ['job'], failures: [] } });";

function withDataDir(run: (database: ReturnType<typeof initDb>, now: number) => Promise<void>) {
  return async () => {
    const original = process.env.MICHI_DATA_DIR;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-background-reads-'));
    process.env.MICHI_DATA_DIR = dir;
    closeDb();
    try { await run(initDb(), Date.now()); } finally {
      closeDb();
      if (original === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = original;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** Pages upkeep enabled in each workspace, Pause Michi off; `finished` workspaces have a conversation past their cursor. */
function seedUpkeep(database: ReturnType<typeof initDb>, now: number, workspaces: string[], finished: string[]) {
  for (const workspace of workspaces) {
    database.prepare('INSERT INTO workspaces(id,name,owner_user_id,created_at,updated_at) VALUES (?,?,?,?,?)').run(workspace, workspace, 'owner', now, now);
    database.prepare(`INSERT INTO scheduled_jobs(id,owner_user_id,workspace_id,name,prompt,schedule,execution_kind,created_at,updated_at)
      VALUES (?,?,?,'maintenance','read','{"kind":"every","minutes":60}','maintenance',?,?)`).run(`job-${workspace}`, 'owner', workspace, now, now);
    database.prepare(`INSERT INTO page_maintenance_configs(workspace_id,owner_user_id,job_id,enabled,completion_cursor,updated_at)
      VALUES (?,?,?,1,0,?)`).run(workspace, 'owner', `job-${workspace}`, now);
  }
  for (const workspace of finished) database.prepare('INSERT INTO meta(key,value) VALUES (?,?)').run(`conversation_completion_seq:${workspace}`, '1');
  database.prepare('INSERT INTO meta_agent_maintenance_state(owner_user_id,paused) VALUES (?,0)').run('owner');
}

test('a read that misses its round still serves the next one; one that never ends stops the worker', async () => {
  const blocker = new SharedArrayBuffer(4);
  const release = () => { Atomics.store(new Int32Array(blocker), 0, 1); Atomics.notify(new Int32Array(blocker), 0); };
  let starts = 0;
  const reader = new BackgroundReader('fixture', { softDeadlineMs: 30, hardDeadlineMs: 10_000, workerFactory: (dbPath, replies) => {
    starts++;
    return fixture("Atomics.wait(new Int32Array(workerData.blocker), 0, 0); workerData.port.postMessage({ id, durationMs: 5, result: { work: ['read-' + id], failures: [] } });", { blocker })(dbPath, replies);
  } });
  try {
    await assert.rejects(reader.maintenanceWork([], 0, idle), /timed out/);
    await assert.rejects(reader.maintenanceWork([], 0, idle), /still running/, 'one read at a time');
    release();
    let next: unknown = null;
    for (let i = 0; i < 100 && !next; i++) {
      next = await reader.maintenanceWork([], 0, idle).catch(() => null);
      if (!next) await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.deepEqual(next, { work: ['read-1'], failures: [] }, 'the late answer, not a new read');
    assert.equal(starts, 1, 'a missed round keeps the worker');
  } finally { release(); await reader.close(); }

  const hung = new BackgroundReader('fixture', { softDeadlineMs: 20, hardDeadlineMs: 60, workerFactory: fixture('') });
  try {
    await assert.rejects(hung.companionConversations('owner', 0), /timed out/);
    await new Promise(resolve => setTimeout(resolve, 80));
    await assert.rejects(hung.companionConversations('owner', 0), /recovering/);
  } finally { await hung.close(); }
  await assert.rejects(hung.companionConversations('owner', 0), /closed/);
});

test('an answer that arrived while this thread was blocked is not a timeout', async () => {
  let starts = 0;
  const options = { hardDeadlineMs: 10_000, workerFactory: (dbPath: string, replies: MessagePort) => { starts++; return fixture(answer)(dbPath, replies); } };
  const reader = new BackgroundReader('fixture', options);
  try {
    await reader.maintenanceWork([], 0, idle);
    options.hardDeadlineMs = 50;
    // Blocked in a setImmediate callback: the next turn runs the expired deadline before it delivers the answer.
    await new Promise(resolve => setImmediate(resolve));
    const read = reader.maintenanceWork([], 0, idle);
    const until = Date.now() + 150;
    while (Date.now() < until) { /* past the deadline, while the worker answers */ }
    assert.deepEqual((await read).work, ['job']);
    assert.equal(starts, 1);
  } finally { await reader.close(); }
});

test('the worker finds what this thread finds, with the activity it is handed', withDataDir(async (database, now) => {
  seedUpkeep(database, now, ['ws-a', 'ws-b'], ['ws-a']);
  seedConversation({ nodeId: 'failed', workspaceId: 'ws-a', turns: [{ status: 'error', startedAt: now - 60_000, error: 'stopped' }] });
  // A reply whose card waits: the worker reads what it asks with the row, so classifying it reads nothing on this thread.
  const card = { id: 'cb-poll', type: 'poll', question: 'When?', options: ['Mon', 'Tue'] };
  seedConversation({ nodeId: 'card', workspaceId: 'ws-b', turns: [{ status: 'completed', startedAt: now - 60_000, replyBlocks: [{ id: 'b1', kind: 'blocks', blocks: [card] }] }] });
  const pages = new BackgroundReader(getDbPath());
  const conversations = new BackgroundReader(getDbPath());
  try {
    const manual = ['ws-a', 'ws-b'].map(workspace => ({ id: `job-${workspace}`, workspaceId: workspace, ownerUserId: 'owner', automatic: false }));
    const automatic = manual.map(record => ({ ...record, automatic: true }));
    const busy = { turnRunning: true, lastActivityAt: now };
    for (const [records, activity, work] of [[manual, idle, ['job-ws-a']], [automatic, idle, ['job-ws-a']], [automatic, busy, []]] as const) {
      const found = await pages.maintenanceWork(records, now, activity);
      assert.deepEqual(found, findMaintenanceWork(records, now, activity));
      assert.deepEqual(found.work, work);
    }
    const rows = await conversations.companionConversations('owner', now);
    assert.deepEqual(rows, candidateRows('owner', now).map(row => ({ ...row })));
    assert.deepEqual(rows.map(row => [row.node_id, row.block_ask?.waiting?.blockId ?? null]).sort(), [['card', 'cb-poll'], ['failed', null]]);

    // The coordinator starts what the worker found; when the worker cannot answer, Pages upkeep waits for the next check.
    const executions = new ScheduledJobsRepository().listMaintenanceExecutions();
    const started: string[] = [];
    await new MaintenanceCoordinator(() => null, async () => { throw new Error('worker stopped'); })
      .check(now, executions, (record) => { started.push(record.id); return true; });
    assert.equal(started.length, 0);
    // An owner whose settings row does not exist yet: the worker's read-only connection could not create it.
    database.prepare("DELETE FROM meta WHERE key='meta_agent_settings:desktop'").run();
    ensureHomeState('owner', now);
    await new MaintenanceCoordinator(() => null, (records, at, activity) => pages.maintenanceWork(records, at, activity))
      .check(now, executions, (record) => { started.push(record.id); return true; });
    assert.deepEqual(started, ['job-ws-a']);
  } finally {
    await Promise.all([pages.close(), conversations.close()]);
  }
}));

test('one discovery pass reads the owner\'s Spaces Home summary input once, however many workspaces', withDataDir(async (database, now) => {
  const workspaces = ['ws-a', 'ws-b', 'ws-c', 'ws-d'];
  seedUpkeep(database, now, workspaces, workspaces);
  ensureHomeState('owner', now);
  const prepare = mock.method(getDb(), 'prepare');
  try {
    findMaintenanceWork(workspaces.map(workspace => ({ id: `job-${workspace}`, workspaceId: workspace, ownerUserId: 'owner', automatic: false })), now, idle);
    const summaryInputs = prepare.mock.calls.filter(call => String(call.arguments[0]).includes('MAX(r.started_at)')).length;
    assert.equal(summaryInputs, 1);
  } finally { prepare.mock.restore(); }
}));

test('Pause Michi pressed while discovery is read holds the start', withDataDir(async (database, now) => {
  seedUpkeep(database, now, ['ws-a'], ['ws-a']);
  const executions = new ScheduledJobsRepository().listMaintenanceExecutions();
  let answer!: () => void;
  const discovered = new Promise<void>(resolve => { answer = resolve; });
  const started: string[] = [];
  const check = new MaintenanceCoordinator(() => null, async () => { await discovered; return { work: ['job-ws-a'], failures: [] }; })
    .check(now, executions, (record) => { started.push(record.id); return true; });
  database.prepare('UPDATE meta_agent_maintenance_state SET paused=1 WHERE owner_user_id=?').run('owner');
  answer();
  await check;
  assert.equal(started.length, 0);
}));

test('a Run now asked while discovery is read waits for the next check, and then starts as manual', withDataDir(async (database, now) => {
  seedUpkeep(database, now, ['ws-a'], ['ws-a']);
  const executions = new ScheduledJobsRepository().listMaintenanceExecutions();
  let answer!: () => void;
  const discovered = new Promise<void>(resolve => { answer = resolve; });
  const starts: Array<[string, boolean]> = [];
  const coordinator = new MaintenanceCoordinator(() => null, async (records) => {
    await discovered;
    return { work: records.map(record => record.id), failures: [] };
  });
  const check = coordinator.check(now, executions, (record, manual) => { starts.push([record.id, manual]); return true; });
  coordinator.ask('job-ws-a');
  answer();
  await check;
  assert.equal(starts.length, 0);
  coordinator.wake();
  await coordinator.check(now, executions, (record, manual) => { starts.push([record.id, manual]); return true; });
  assert.deepEqual(starts, [['job-ws-a', true]]);
}));
