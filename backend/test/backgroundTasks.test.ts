import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { parseWorkflowRunSseEnvelope, type BackgroundTaskInfo, type WorkflowRunDtoV1 } from 'michi-shared';
import type { BackgroundTaskControls } from 'michi-runtime';
import { BackgroundTaskRegistry, ENDED_SOURCE_TTL_MS } from '../src/services/backgroundTaskRegistry';
import { WorkflowRunHub } from '../src/services/workflowRunHub';
import type { WorkflowRunStore } from '../src/services/workflowRunsRepository';
import { setupWorkflowRunRoutes } from '../src/routes/workflowRuns';
import { setupBackgroundTaskRoutes } from '../src/routes/backgroundTasks';
import { michiBackgroundTaskSink } from '../src/agents/michiRuntimeHost';
import { chatOwner, runOwner } from './helpers/owners';

const A = { ownerUserId: 'owner-a', workspaceId: 'ws-a', nodeId: 'node-1' };

const shell = (taskId: string, extra: Partial<BackgroundTaskInfo> = {}): BackgroundTaskInfo => ({
  taskId, kind: 'shell', description: `Run ${taskId}`, status: 'running', startedAt: 100, ...extra,
});

function controls(log: string[] = []): BackgroundTaskControls {
  return {
    output: async (taskId) => { log.push(`output ${taskId}`); return { output: `tail of ${taskId}`, totalBytes: 12, truncated: false }; },
    stop: async (taskId) => { log.push(`stop ${taskId}`); },
  };
}

function registry(now = { value: 1_000 }) {
  return new BackgroundTaskRegistry({ resolveWorkspace: () => 'ws-a', now: () => now.value });
}

describe('BackgroundTaskRegistry', () => {
  it('lists a node\'s tasks across sources, live while their process runs', () => {
    const tasks = registry();
    const updates: Array<Record<string, BackgroundTaskInfo[]>> = [];
    tasks.subscribe((_owner, _workspace, nodes) => updates.push(nodes));
    tasks.report(A, 'p1', [shell('b1')], controls());
    tasks.report(A, 'p2', [shell('b2', { startedAt: 200 })], controls());
    assert.deepEqual(tasks.tasksOf('owner-a', 'node-1').map((task) => [task.taskId, task.live]), [['b1', true], ['b2', true]]);
    assert.equal(updates.length, 2);
    // The same list again changes nothing a reader shows.
    tasks.report(A, 'p1', [shell('b1')], controls());
    assert.equal(updates.length, 2);
  });

  it('keeps an ended process\'s tasks, stopped and no longer live, until its TTL', async () => {
    const now = { value: 1_000 };
    const tasks = registry(now);
    tasks.report(A, 'p1', [shell('b1'), shell('b0', { status: 'completed', endedAt: 900 })], controls());
    tasks.end(A, 'p1');
    const [b1] = tasks.tasksOf('owner-a', 'node-1').filter((task) => task.taskId === 'b1');
    assert.deepEqual([b1.status, b1.live, b1.endedAt, b1.summary], ['stopped', false, 1_000, 'Ended with the agent process']);
    await assert.rejects(tasks.output('owner-a', 'node-1', 'b1'), { status: 409 });
    now.value += ENDED_SOURCE_TTL_MS + 1;
    assert.deepEqual(tasks.snapshot('owner-a', 'ws-a'), {});
  });

  it('reads output and stops through the reporting process, for its owner only', async () => {
    const tasks = registry();
    const log: string[] = [];
    tasks.report(A, 'p1', [shell('b1'), shell('b2', { status: 'completed', endedAt: 300 })], controls(log));
    assert.deepEqual(await tasks.output('owner-a', 'node-1', 'b1'), { output: 'tail of b1', totalBytes: 12, truncated: false });
    await tasks.stop('owner-a', 'node-1', 'b1');
    await assert.rejects(tasks.stop('owner-a', 'node-1', 'b2'), { status: 409 }, 'an ended task is not stopped');
    await assert.rejects(tasks.output('owner-b', 'node-1', 'b1'), { status: 404 }, 'another owner\'s node is not found');
    assert.deepEqual(log, ['output b1', 'stop b1']);
  });

  it('withdraws a source that reports an empty list', () => {
    const tasks = registry();
    tasks.report(A, 'p1', [shell('b1')], controls());
    tasks.report(A, 'p1', [], controls());
    assert.deepEqual(tasks.tasksOf('owner-a', 'node-1'), []);
  });
});

describe('michiBackgroundTaskSink', () => {
  it('shows a chat session\'s tasks on its node and ignores other owners', () => {
    const tasks = registry();
    const sink = michiBackgroundTaskSink(() => tasks);
    sink.report({ ownerUserId: 'owner-a', workspaceId: 'ws-a', owner: chatOwner('node-7') }, 'p1', [shell('b1')], controls());
    sink.report({ ownerUserId: 'owner-a', workspaceId: 'ws-a', owner: runOwner('run-1', 'attempt-1') }, 'p2', [shell('b2')], controls());
    assert.deepEqual(Object.keys(tasks.snapshot('owner-a', 'ws-a')), ['node-7']);
  });
});

describe('background task routes and feed', () => {
  let server: ReturnType<express.Express['listen']> | undefined;
  afterEach(async () => {
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  });

  const store: WorkflowRunStore = {
    upsert() {},
    get() { return null; },
    list() { return [] as WorkflowRunDtoV1[]; },
    listOpen() { return []; },
    workspaceOwnedBy(ownerUserId, workspaceId) { return ownerUserId === 'owner-a' && workspaceId === 'ws-a'; },
    workspaceOfNode() { return 'ws-a'; },
  };

  async function start(tasks: BackgroundTaskRegistry): Promise<string> {
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => { const owner = req.header('x-user'); if (owner) req.user = { id: owner }; next(); });
    app.use('/api', setupWorkflowRunRoutes({ hub: new WorkflowRunHub(store), heartbeatMs: 60_000, backgroundTasks: tasks }));
    app.use('/api', setupBackgroundTaskRoutes({ registry: tasks }));
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server!.once('listening', () => resolve()));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  }

  it('streams a snapshot of the caller\'s tasks, then each changed node', async () => {
    const tasks = registry();
    tasks.report(A, 'p1', [shell('b1')], controls());
    tasks.report({ ...A, ownerUserId: 'owner-b' }, 'p9', [shell('not-yours')], controls());
    const base = await start(tasks);
    const controller = new AbortController();
    const response = await fetch(`${base}/workflow-runs/subscribe?workspaceId=ws-a`, { headers: { 'x-user': 'owner-a' }, signal: controller.signal });
    const reader = response.body!.getReader();
    let buffer = '';
    const next = async () => {
      while (!buffer.includes('\n\n')) { const chunk = await reader.read(); if (chunk.done) throw new Error('closed'); buffer += new TextDecoder().decode(chunk.value); }
      const frame = buffer.slice(0, buffer.indexOf('\n\n'));
      buffer = buffer.slice(buffer.indexOf('\n\n') + 2);
      return parseWorkflowRunSseEnvelope(JSON.parse(frame.split('\n').find((line) => line.startsWith('data: '))!.slice(6)));
    };
    try {
      const snapshot = await next();
      assert.equal(snapshot?.event, 'background_tasks');
      assert.equal(snapshot?.backgroundTasks?.snapshot, true);
      assert.deepEqual(Object.keys(snapshot?.backgroundTasks?.nodes ?? {}), ['node-1']);
      tasks.report({ ...A, nodeId: 'node-2' }, 'p2', [shell('b2')], controls());
      const change = await next();
      assert.deepEqual(change?.backgroundTasks, { snapshot: false, nodes: { 'node-2': [{ ...shell('b2'), live: true }] } });
    } finally {
      controller.abort();
    }
  });

  it('reads output and stops a task for its owner, and refuses others', async () => {
    const tasks = registry();
    const log: string[] = [];
    tasks.report(A, 'p1', [shell('b1')], controls(log));
    const base = await start(tasks);
    const output = await fetch(`${base}/background-tasks/node-1/b1/output`, { headers: { 'x-user': 'owner-a' } });
    assert.equal(output.status, 200);
    assert.deepEqual(await output.json(), { output: 'tail of b1', totalBytes: 12, truncated: false });
    const other = await fetch(`${base}/background-tasks/node-1/b1/output`, { headers: { 'x-user': 'owner-b' } });
    assert.equal(other.status, 404);
    const stop = await fetch(`${base}/background-tasks/node-1/b1/stop`, { method: 'POST', headers: { 'x-user': 'owner-a' } });
    assert.equal(stop.status, 200);
    const missing = await fetch(`${base}/background-tasks/node-1/nope/stop`, { method: 'POST', headers: { 'x-user': 'owner-a' } });
    assert.equal(missing.status, 404);
    assert.deepEqual(log, ['output b1', 'stop b1']);
  });

  it('answers 502 when the agent process refuses', async () => {
    const tasks = registry();
    tasks.report(A, 'p1', [shell('b1')], { output: async () => { throw new Error('Claude did not return the task output'); }, stop: async () => {} });
    const base = await start(tasks);
    const response = await fetch(`${base}/background-tasks/node-1/b1/output`, { headers: { 'x-user': 'owner-a' } });
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: 'Claude did not return the task output' });
  });
});
