/**
 * RunningWorkIndex: the owner's running-work list (shared/src/runningWork.ts)
 * kept from events alone. Unit cases drive the index with a placement map;
 * the connected cases wire the real registry, workflow hub and structure
 * bus, as server.ts does, over an isolated database.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test, type TestContext } from 'node:test';
import {
  RUNNING_WORK_LIMITS,
  parseRunningWorkFrame,
  type BackgroundTaskInfo,
  type RunningWorkFrameV1,
  type WorkflowRunDtoV1,
  type WorkspaceStructureChangedEvent,
} from 'michi-shared';
import { assistantPurposeKey, assistantPurposeOf } from '../src/assistant/identity';
import { BackgroundSubagentRegistry } from '../src/services/backgroundSubagentRegistry';
import { BackgroundTaskRegistry } from '../src/services/backgroundTaskRegistry';
import { closeDb, getDb, initDb } from '../src/services/db';
import { moveTreeToWorkspace } from '../src/services/dbRepository';
import { applyWorkspaceCommands } from '../src/services/domainCommands';
import { RunningWorkIndex, connectRunningWorkIndex, type NodePlacement } from '../src/services/runningWork/runningWorkIndex';
import { nodePlacement } from '../src/services/runningWork/runningWorkService';
import { structureEvents } from '../src/services/structureEvents';
import { WorkflowRunHub } from '../src/services/workflowRunHub';
import type { WorkflowRunRecord, WorkflowRunStore } from '../src/services/workflowRunsRepository';

type Frame = RunningWorkFrameV1;

function run(patch: Partial<WorkflowRunDtoV1> = {}): WorkflowRunDtoV1 {
  return {
    version: 1, id: 'wfr_1', runtime: 'claude', nativeId: 'wf', workspaceId: 'ws-a', nodeId: 'n-1', parentToolCallId: null,
    name: 'probe', status: 'running', nodes: [], log: [], actions: [], startedAt: 1, updatedAt: 1, revision: 1,
    ...patch,
  };
}

function unit(opts: { ownerScoped?: boolean; placements?: Record<string, NodePlacement | null> } = {}) {
  const placements = new Map<string, NodePlacement | null>(Object.entries(opts.placements ?? {}));
  const lookups: string[] = [];
  const errors: unknown[] = [];
  const index = new RunningWorkIndex({
    epoch: 'e1',
    ownerScoped: () => opts.ownerScoped ?? false,
    ownerMatches: (stored, owner) => stored === owner,
    resolvePlacement: (nodeId) => {
      lookups.push(nodeId);
      return placements.has(nodeId) ? placements.get(nodeId)! : { workspaceId: 'ws-a', ownerUserId: 'alice', live: true };
    },
    onError: (_message, error) => errors.push(error),
  });
  const frames = (owner = 'alice') => {
    const out: Frame[] = [];
    index.subscribe(owner, (frame) => out.push(frame));
    return out;
  };
  return { index, placements, lookups, errors, frames };
}

const ids = (frame: Frame) => (frame.type === 'snapshot' ? frame.entries.map((entry) => entry.nodeId).sort() : []);

describe('RunningWorkIndex', () => {
  test('a subscription opens with the snapshot, then gets each change numbered in order', () => {
    const { index, frames } = unit();
    index.setSubagents('alice', 'n-1', 'ws-a', 2);
    const seen = frames();
    assert.deepEqual(seen, [{
      protocol: 'v1', epoch: 'e1', seq: 1, type: 'snapshot',
      entries: [{ nodeId: 'n-1', workspaceId: 'ws-a', subagents: 2, workflows: 0 }],
    }]);
    index.observeRun('alice', run());
    index.setSubagents('alice', 'n-1', 'ws-a', 0);
    index.observeRun('alice', run({ status: 'completed' }));
    assert.deepEqual(seen.slice(1).map((frame) => [frame.seq, frame.type]), [[2, 'upsert'], [3, 'upsert'], [4, 'remove']]);
    assert.deepEqual(seen[1].type === 'upsert' && seen[1].entry, { nodeId: 'n-1', workspaceId: 'ws-a', subagents: 2, workflows: 1 });
    assert.deepEqual(seen[2].type === 'upsert' && seen[2].entry, { nodeId: 'n-1', workspaceId: 'ws-a', subagents: 0, workflows: 1 });
    assert.deepEqual(index.snapshot('alice'), { protocol: 'v1', epoch: 'e1', seq: 4, type: 'snapshot', entries: [] });
  });

  test('nothing changes and nothing is sent for a repeated fact; a node is looked up once', () => {
    const { index, frames, lookups } = unit();
    const seen = frames();
    index.setSubagents('alice', 'n-1', 'ws-a', 1);
    index.setSubagents('alice', 'n-1', 'ws-a', 1);
    index.observeRun('alice', run());
    index.observeRun('alice', run({ revision: 2, log: [{ at: 2, level: 'info', text: 'progress' }] as never }));
    index.setSubagents('alice', 'n-2', 'ws-a', 0);
    assert.deepEqual(seen.map((frame) => frame.type), ['snapshot', 'upsert', 'upsert']);
    assert.deepEqual(lookups, ['n-1'], 'only a conversation joining the list is looked up');
  });

  test('a workflow run counts while active: running or paused, not a proposed plan or a finished run', () => {
    const { index } = unit();
    const listed = () => ids(index.snapshot('alice'));
    index.observeRun('alice', run({ id: 'r1', status: 'paused' }));
    assert.deepEqual(listed(), ['n-1']);
    index.observeRun('alice', run({ id: 'r2', nodeId: 'n-2', runtime: 'michi', multiModel: { phase: 'proposed' } as never }));
    assert.deepEqual(listed(), ['n-1'], 'a plan waiting for Start is not running work');
    index.observeRun('alice', run({ id: 'r2', nodeId: 'n-2', runtime: 'michi', multiModel: { phase: 'running' } as never }));
    assert.deepEqual(listed(), ['n-1', 'n-2']);
    index.observeRun('alice', run({ id: 'r4', nodeId: 'n-4', runtime: 'michi', scriptPlan: { phase: 'proposed' } as never }));
    assert.deepEqual(listed(), ['n-1', 'n-2'], 'a script plan waiting for Start is not running work');
    index.observeRun('alice', run({ id: 'r4', nodeId: 'n-4', runtime: 'michi', scriptPlan: { phase: 'started' } as never }));
    assert.deepEqual(listed(), ['n-1', 'n-2', 'n-4']);
    index.observeRun('alice', run({ id: 'r4', nodeId: 'n-4', status: 'completed', runtime: 'michi', scriptPlan: { phase: 'started' } as never }));
    index.observeRun('alice', run({ id: 'r3', nodeId: null }));
    assert.deepEqual(listed(), ['n-1', 'n-2'], 'a run without a conversation counts for none');
    index.observeRun('alice', run({ id: 'r1', status: 'cancelled' }));
    index.observeRun('alice', run({ id: 'r2', nodeId: 'n-2', status: 'failed', runtime: 'michi' }));
    assert.deepEqual(listed(), []);
  });

  test('a run that changes conversation moves its count with it', () => {
    const { index } = unit();
    index.observeRun('alice', run({ nodeId: 'n-1' }));
    index.observeRun('alice', run({ nodeId: 'n-2' }));
    assert.deepEqual(index.snapshot('alice').entries, [{ nodeId: 'n-2', workspaceId: 'ws-a', subagents: 0, workflows: 1 }]);
  });

  test('trashed, purged and missing conversations stay off the list until restored', () => {
    const { index, placements } = unit({ placements: { 'n-gone': null } });
    const seen: Frame[] = [];
    index.subscribe('alice', (frame) => seen.push(frame));
    index.setSubagents('alice', 'n-gone', 'ws-a', 1);
    index.setSubagents('alice', 'n-1', 'ws-a', 1);
    assert.deepEqual(ids(index.snapshot('alice')), ['n-1']);

    placements.set('n-1', { workspaceId: 'ws-a', ownerUserId: 'alice', live: false });
    const frame = (changes: WorkspaceStructureChangedEvent['changes']): WorkspaceStructureChangedEvent => ({ epoch: 's', seq: 1, changes });
    index.structureChanged(frame([{ entity: 'node', op: 'renamed', workspaceId: 'ws-a', nodeId: 'n-1' }]));
    assert.deepEqual(ids(index.snapshot('alice')), ['n-1'], 'a rename is not looked at');
    index.structureChanged(frame([{ entity: 'node', op: 'deleted', workspaceId: 'ws-a', nodeId: 'n-1' }]));
    assert.deepEqual(ids(index.snapshot('alice')), []);
    assert.deepEqual(seen.at(-1), { protocol: 'v1', epoch: 'e1', seq: 2, type: 'remove', nodeId: 'n-1' });

    placements.set('n-1', { workspaceId: 'ws-a', ownerUserId: 'alice', live: true });
    index.structureChanged(frame([{ entity: 'node', op: 'restored', workspaceId: 'ws-a', nodeId: 'n-1' }]));
    assert.deepEqual(ids(index.snapshot('alice')), ['n-1'], 'restored while its agent still runs');
  });

  test('a conversation moved with its tree or workspace is listed under its new workspace', () => {
    const { index, placements } = unit();
    index.setSubagents('alice', 'n-1', 'ws-a', 1);
    index.setSubagents('alice', 'n-2', 'ws-a', 1);
    index.observeRun('alice', run({ id: 'r-b', nodeId: 'n-b', workspaceId: 'ws-b' }));
    placements.set('n-b', { workspaceId: 'ws-b', ownerUserId: 'alice', live: true });
    placements.set('n-1', { workspaceId: 'ws-c', ownerUserId: 'alice', live: true });
    index.structureChanged({ epoch: 's', seq: 1, changes: [{ entity: 'tree', op: 'moved', workspaceId: 'ws-c', fromWorkspaceId: 'ws-a', treeId: 't-1' }] });
    const entries = Object.fromEntries(index.snapshot('alice').entries.map((entry) => [entry.nodeId, entry.workspaceId]));
    assert.deepEqual(entries, { 'n-1': 'ws-c', 'n-2': 'ws-a', 'n-b': 'ws-b' });

    placements.set('n-2', { workspaceId: 'ws-a', ownerUserId: 'alice', live: false });
    placements.set('n-b', { workspaceId: 'ws-b', ownerUserId: 'alice', live: false });
    index.structureChanged({ epoch: 's', seq: 2, changes: [], resync: true });
    assert.deepEqual(ids(index.snapshot('alice')), ['n-1'], 'a resync looks every listed conversation up again');
  });

  test('cloud lists are per owner: another owner\'s changes never reach a subscription, nor a node of another owner\'s workspace', () => {
    const { index, placements } = unit({ ownerScoped: true });
    const alice: Frame[] = [];
    const bob: Frame[] = [];
    index.subscribe('alice', (frame) => alice.push(frame));
    index.subscribe('bob', (frame) => bob.push(frame));
    index.setSubagents('alice', 'n-1', 'ws-a', 1);
    placements.set('n-x', { workspaceId: 'ws-a', ownerUserId: 'alice', live: true });
    index.setSubagents('bob', 'n-x', 'ws-a', 1);
    assert.deepEqual(alice.map((frame) => [frame.seq, frame.type]), [[0, 'snapshot'], [1, 'upsert']]);
    assert.deepEqual(bob.map((frame) => [frame.seq, frame.type]), [[0, 'snapshot']], 'bob\'s report on alice\'s node lists nothing');
    assert.deepEqual(ids(index.snapshot('bob')), []);
    assert.deepEqual(ids(index.snapshot('alice')), ['n-1']);
  });

  test('a check-in\'s conversation never joins the list: its id, a recorded purpose, or an unreadable one', () => {
    const errors: unknown[] = [];
    const asked: string[] = [];
    const index = new RunningWorkIndex({
      ownerScoped: () => false, ownerMatches: () => true, onError: (_message, error) => errors.push(error),
      resolvePlacement: () => ({ workspaceId: 'ws-sys', ownerUserId: null, live: true }),
      refuses: (nodeId) => {
        asked.push(nodeId);
        if (nodeId === 'n-unreadable') throw new Error('meta unreadable');
        return nodeId === 'n-recorded';
      },
    });
    const seen: Frame[] = [];
    index.subscribe('local-user', (frame) => seen.push(frame));
    index.setSubagents('local-user', 'n-cmph-run-1', 'ws-sys', 1);
    index.observeRun('local-user', run({ id: 'r-checkin', nodeId: 'n-cmph-run-2' }));
    index.setSubagents('local-user', 'n-recorded', 'ws-sys', 1);
    index.setSubagents('local-user', 'n-unreadable', 'ws-sys', 1);
    index.setSubagents('local-user', 'n-plain', 'ws-sys', 1);
    index.setSubagents('local-user', 'n-recorded', 'ws-sys', 2);
    assert.deepEqual(ids(index.snapshot('local-user')), ['n-plain']);
    assert.deepEqual(seen.filter((frame) => frame.type !== 'snapshot').map((frame) => frame.type === 'upsert' && frame.entry.nodeId), ['n-plain']);
    assert.deepEqual(asked, ['n-recorded', 'n-unreadable', 'n-plain'], 'the prefix is refused without asking; an answer is kept');
    assert.equal(errors.length, 1);
  });

  test('an entry the wire cannot carry is left out and logged once, so a snapshot always parses', () => {
    const long = 'n'.repeat(RUNNING_WORK_LIMITS.idLength + 1);
    const { index, errors } = unit({ placements: { 'n-empty-ws': { workspaceId: '', ownerUserId: 'alice', live: true } } });
    const seen: Frame[] = [];
    index.subscribe('alice', (frame) => seen.push(frame));
    index.setSubagents('alice', long, 'ws-a', 1);
    index.setSubagents('alice', long, 'ws-a', 2);
    index.setSubagents('alice', 'n-empty-ws', 'ws-a', 1);
    index.setSubagents('alice', 'n-1', 'ws-a', 1);
    assert.deepEqual(ids(index.snapshot('alice')), ['n-1']);
    assert.deepEqual(seen.map((frame) => frame.type), ['snapshot', 'upsert']);
    assert.deepEqual(parseRunningWorkFrame(JSON.parse(JSON.stringify(index.snapshot('alice'))))?.type, 'snapshot');
    assert.equal(errors.length, 2, 'once per conversation');
  });

  test('on the desktop every owner id is the local user', () => {
    const { index } = unit({ ownerScoped: false });
    index.setSubagents('some-session-owner', 'n-1', 'ws-a', 1);
    assert.deepEqual(ids(index.snapshot('local-user')), ['n-1']);
  });

  test('on the desktop the owners reporting for one conversation add up, and one\'s withdrawal keeps the other\'s', () => {
    const { index } = unit({ ownerScoped: false });
    const counted = () => index.snapshot('local-user').entries.map((entry) => entry.subagents);
    index.setSubagents('local-user', 'n-1', 'ws-a', 2);
    index.setSubagents('u-other', 'n-1', 'ws-a', 0);
    assert.deepEqual(counted(), [2]);
    index.setSubagents('u-other', 'n-1', 'ws-a', 1);
    assert.deepEqual(counted(), [3]);
    index.setSubagents('local-user', 'n-1', 'ws-a', 0);
    assert.deepEqual(counted(), [1]);
    index.setSubagents('u-other', 'n-1', 'ws-a', 0);
    assert.deepEqual(counted(), []);
  });

  test('a failing lookup lists the conversation where its facts say, and a broken subscriber stops no other', () => {
    const errors: unknown[] = [];
    const index = new RunningWorkIndex({
      ownerScoped: () => false, ownerMatches: () => true, onError: (_message, error) => errors.push(error),
      resolvePlacement: () => { throw new Error('db gone'); },
    });
    index.subscribe('local-user', () => { throw new Error('broken stream'); });
    const seen: Frame[] = [];
    index.subscribe('local-user', (frame) => seen.push(frame));
    index.setSubagents('local-user', 'n-1', 'ws-hint', 1);
    assert.deepEqual(seen.at(-1)?.type === 'upsert' && seen.at(-1), {
      protocol: 'v1', epoch: index.epoch, seq: 1, type: 'upsert', entry: { nodeId: 'n-1', workspaceId: 'ws-hint', subagents: 1, workflows: 0 },
    });
    assert.equal(errors.length, 3, 'two subscriber failures and one lookup');
  });

  test('a full list leaves the next conversation off until a place opens', () => {
    const { index } = unit();
    for (let i = 0; i < RUNNING_WORK_LIMITS.entries; i += 1) index.setSubagents('alice', `n-${i}`, 'ws-a', 1);
    index.setSubagents('alice', 'n-extra', 'ws-a', 1);
    let snapshot = index.snapshot('alice');
    assert.equal(snapshot.entries.length, RUNNING_WORK_LIMITS.entries);
    assert.equal(snapshot.entries.some((entry) => entry.nodeId === 'n-extra'), false);
    index.setSubagents('alice', 'n-0', 'ws-a', 0);
    snapshot = index.snapshot('alice');
    assert.equal(snapshot.entries.length, RUNNING_WORK_LIMITS.entries);
    assert.equal(snapshot.entries.some((entry) => entry.nodeId === 'n-extra'), true);
  });

  test('an opened place goes to the first waiting conversation still shown, past ones that are not', () => {
    const { index, placements } = unit();
    for (let i = 0; i < RUNNING_WORK_LIMITS.entries; i += 1) index.setSubagents('alice', `n-${i}`, 'ws-a', 1);
    index.setSubagents('alice', 'n-trashed', 'ws-a', 1);
    index.setSubagents('alice', 'n-gone', 'ws-a', 1);
    index.setSubagents('alice', 'n-next', 'ws-a', 1);
    placements.set('n-trashed', { workspaceId: 'ws-a', ownerUserId: 'alice', live: false });
    index.structureChanged({ epoch: 's', seq: 1, changes: [{ entity: 'node', op: 'deleted', workspaceId: 'ws-a', nodeId: 'n-trashed' }] });
    index.setSubagents('alice', 'n-gone', 'ws-a', 0);
    index.setSubagents('alice', 'n-0', 'ws-a', 0);
    const listed = new Set(ids(index.snapshot('alice')));
    assert.equal(listed.size, RUNNING_WORK_LIMITS.entries, 'the place is taken');
    assert.equal(listed.has('n-next'), true);
    assert.equal(listed.has('n-trashed') || listed.has('n-gone'), false);
  });
});

// ── Connected to the real sources ──────────────────────────────────────────

const GRACE = 1_000;

class MemoryRunStore implements WorkflowRunStore {
  readonly rows = new Map<string, WorkflowRunRecord>();
  upsert(ownerUserId: string, value: WorkflowRunDtoV1): void { this.rows.set(value.id, { ownerUserId, run: value }); }
  get(ownerUserId: string, id: string): WorkflowRunDtoV1 | null {
    const row = this.rows.get(id);
    return row && row.ownerUserId === ownerUserId ? row.run : null;
  }
  list(): WorkflowRunDtoV1[] { return []; }
  listOpen(): WorkflowRunRecord[] { return [...this.rows.values()].filter((row) => row.run.status === 'running' || row.run.status === 'paused'); }
  workspaceOwnedBy(): boolean { return true; }
  workspaceOfNode(): string | null { return 'ws-a'; }
}

let dir: string;
let previousData: string | undefined;
let previousCloud: string | undefined;
let detach: Array<() => void> = [];
let op = 0;

function connected(t: TestContext, store = new MemoryRunStore()) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const registry = new BackgroundSubagentRegistry({ graceMs: GRACE, resolveWorkspace: () => 'ws-a' });
  const tasks = new BackgroundTaskRegistry({ resolveWorkspace: () => 'ws-a' });
  const hub = new WorkflowRunHub(store, () => 1_000);
  const index = new RunningWorkIndex({ ownerScoped: () => process.env.MICHI_CLOUD === '1', ownerMatches: (stored, owner) => stored === owner, resolvePlacement: nodePlacement });
  hub.recover();
  hub.settleDeferred(new Set());
  const disconnect = connectRunningWorkIndex(index, { registry, tasks, hub, structure: structureEvents });
  detach.push(() => { structureEvents.flush(); disconnect(); hub.flush(); });
  const listed = (owner = 'local-user') => ids(index.snapshot(owner));
  return { registry, tasks, hub, index, store, listed, tick: (ms: number) => t.mock.timers.tick(ms) };
}

const CTX = { ownerUserId: 'local-user', workspaceId: 'ws-a', nodeId: 'n-1' };
const shell = (taskId: string, status: BackgroundTaskInfo['status'] = 'running'): BackgroundTaskInfo =>
  ({ taskId, kind: 'shell', description: 'Run the suite', status, startedAt: 1 });
const TASK_CONTROLS = { output: async () => ({ output: '', totalBytes: 0, truncated: false }), stop: async () => {} };
const command = (workspaceId: string, type: string, payload: Record<string, unknown>) =>
  applyWorkspaceCommands(workspaceId, { operationId: `op-${++op}`, commands: [{ type, payload }] as never });

describe('RunningWorkIndex connected to the registry, the hub and the structure feed', () => {
  beforeEach(() => {
    previousData = process.env.MICHI_DATA_DIR;
    previousCloud = process.env.MICHI_CLOUD;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-running-work-'));
    process.env.MICHI_DATA_DIR = dir;
    delete process.env.MICHI_CLOUD;
    closeDb();
    initDb();
    const workspace = getDb().prepare('INSERT INTO workspaces(id,name,owner_user_id,created_at,updated_at) VALUES (?,?,?,1,1)');
    for (const id of ['ws-a', 'ws-b']) workspace.run(id, id, null);
    const tree = getDb().prepare('INSERT INTO trees(id,workspace_id,root_node_id,last_active_at,created_at) VALUES (?,?,?,1,1)');
    tree.run('t-1', 'ws-a', 'n-1');
    tree.run('t-2', 'ws-a', 'n-2');
    const node = getDb().prepare("INSERT INTO nodes(id,workspace_id,tree_id,parent_node_id,kind,status,title,created_at) VALUES (?,?,?,?,'chat','idle',?,1)");
    node.run('n-1', 'ws-a', 't-1', null, 'Slow suite');
    node.run('n-2', 'ws-a', 't-2', null, 'Release notes');
  });

  afterEach(() => {
    for (const fn of detach.reverse()) fn();
    detach = [];
    closeDb();
    if (previousData === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = previousData;
    if (previousCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = previousCloud;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('a running background agent is listed at once; one that finished while idle leaves after the grace', (t) => {
    const { registry, listed, tick } = connected(t);
    registry.report(CTX, 'claude:a', ['bg-1'], ['bg-1']);
    assert.deepEqual(listed(), ['n-1']);
    registry.report(CTX, 'claude:a', ['bg-1'], []);
    assert.deepEqual(listed(), ['n-1'], 'within the grace');
    tick(GRACE);
    assert.deepEqual(listed(), []);
    assert.deepEqual(registry.snapshot('local-user', 'ws-a'), { 'n-1': ['bg-1'] }, 'still tracked for the workspace feed');
  });

  test('a process that ends with its agents leaves the list after the grace', (t) => {
    const { registry, listed, tick } = connected(t);
    registry.report(CTX, 'claude:a', ['bg-1']);
    registry.end(CTX, 'claude:a', [{ sessionId: 'bg-1', outcome: 'cancelled', endedAt: 5 } as never]);
    assert.deepEqual(listed(), ['n-1']);
    tick(GRACE);
    assert.deepEqual(listed(), []);
  });

  test('what the sources held before the index connected is read once', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const registry = new BackgroundSubagentRegistry({ graceMs: GRACE, resolveWorkspace: () => 'ws-a' });
    registry.report(CTX, 'claude:a', ['bg-1']);
    const tasks = new BackgroundTaskRegistry({ resolveWorkspace: () => 'ws-a' });
    tasks.report({ ...CTX, nodeId: 'n-2' }, 'claude:b', [shell('b1')], TASK_CONTROLS);
    const hub = new WorkflowRunHub(new MemoryRunStore(), () => 1_000);
    hub.update({ ownerUserId: 'local-user', workspaceId: 'ws-a', nodeId: 'n-2' }, 'claude', 'wf-1', (value) => ({ ...value, name: 'probe' }));
    const index = new RunningWorkIndex({ ownerScoped: () => false, ownerMatches: () => true, resolvePlacement: nodePlacement });
    detach.push(connectRunningWorkIndex(index, { registry, tasks, hub, structure: structureEvents }));
    detach.push(() => hub.flush());
    assert.deepEqual(index.snapshot('local-user').entries.sort((a, b) => a.nodeId.localeCompare(b.nodeId)), [
      { nodeId: 'n-1', workspaceId: 'ws-a', subagents: 1, workflows: 0 },
      { nodeId: 'n-2', workspaceId: 'ws-a', subagents: 0, workflows: 1, commands: 1 },
    ]);
  });

  test('a background command lists its conversation while it runs; it leaves once the commands complete or their process ends', (t) => {
    const { tasks, index, listed } = connected(t);
    tasks.report(CTX, 'claude:a', [shell('b1'), shell('b2')], TASK_CONTROLS);
    assert.deepEqual(index.snapshot('local-user').entries, [{ nodeId: 'n-1', workspaceId: 'ws-a', subagents: 0, workflows: 0, commands: 2 }]);
    tasks.report(CTX, 'claude:a', [shell('b1', 'completed'), shell('b2', 'completed')], TASK_CONTROLS);
    assert.deepEqual(listed(), [], 'completed while idle');
    assert.equal(tasks.tasksOf('local-user', 'n-1').length, 2, 'the drawer still lists them');
    tasks.report(CTX, 'claude:a', [shell('b3')], TASK_CONTROLS);
    assert.deepEqual(listed(), ['n-1']);
    tasks.end(CTX, 'claude:a');
    assert.deepEqual(listed(), [], 'stopped with the agent process');
  });

  test('a restarted backend lists nothing: no agent survives it and the runs it left open are closed', (t) => {
    const store = new MemoryRunStore();
    store.upsert('local-user', run({ id: 'wfr_old', nodeId: 'n-2', status: 'running' }));
    const { listed } = connected(t, store);
    assert.deepEqual(listed(), []);
    assert.equal(store.rows.get('wfr_old')?.run.status, 'cancelled', 'recovery closed it');
  });

  test('a workflow run joins the list while it runs and leaves when it ends', (t) => {
    const { hub, listed } = connected(t);
    const context = { ownerUserId: 'local-user', workspaceId: 'ws-a', nodeId: 'n-2' };
    hub.update(context, 'claude', 'wf-1', (value) => ({ ...value, name: 'probe' }));
    assert.deepEqual(listed(), ['n-2']);
    hub.update(context, 'claude', 'wf-1', (value) => ({ ...value, status: 'paused' }));
    assert.deepEqual(listed(), ['n-2']);
    hub.update(context, 'claude', 'wf-1', (value) => ({ ...value, status: 'completed' }));
    assert.deepEqual(listed(), []);
  });

  test('trashing a conversation takes it off; restoring it while its agent runs puts it back', (t) => {
    const { registry, listed } = connected(t);
    registry.report(CTX, 'claude:a', ['bg-1']);
    command('ws-a', 'node.patch', { id: 'n-1', deleted_at: 5, deletion_group_id: 'g-1' });
    structureEvents.flush();
    assert.deepEqual(listed(), []);
    command('ws-a', 'node.patch', { id: 'n-1', deleted_at: null, deletion_group_id: null });
    structureEvents.flush();
    assert.deepEqual(listed(), ['n-1']);
  });

  test('a tree moved to another workspace moves its running conversation along', (t) => {
    const { registry, index } = connected(t);
    registry.report(CTX, 'claude:a', ['bg-1']);
    moveTreeToWorkspace('t-1', 'ws-a', 'ws-b');
    structureEvents.flush();
    assert.deepEqual(index.snapshot('local-user').entries, [{ nodeId: 'n-1', workspaceId: 'ws-b', subagents: 1, workflows: 0 }]);
  });

  test('a node recorded as a check-in\'s stays off the list, as the background feed refuses it', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const registry = new BackgroundSubagentRegistry({ graceMs: GRACE, resolveWorkspace: () => 'ws-a' });
    const hub = new WorkflowRunHub(new MemoryRunStore(), () => 1_000);
    const index = new RunningWorkIndex({
      ownerScoped: () => false, ownerMatches: () => true, resolvePlacement: nodePlacement,
      refuses: (nodeId) => assistantPurposeOf(nodeId) === 'checkin',
    });
    detach.push(connectRunningWorkIndex(index, { registry, hub, structure: structureEvents }));
    getDb().prepare('INSERT INTO meta(key, value) VALUES (?, ?)').run(assistantPurposeKey('n-2'), 'checkin');
    registry.report({ ...CTX, nodeId: 'n-2' }, 'claude:a', ['bg-2']);
    registry.report(CTX, 'claude:a', ['bg-1']);
    assert.deepEqual(ids(index.snapshot('local-user')), ['n-1']);
  });

  test('a trashed workspace takes its conversations off', (t) => {
    const { registry, listed } = connected(t);
    registry.report(CTX, 'claude:a', ['bg-1']);
    command('ws-a', 'workspace.upsert', { id: 'ws-a', name: 'ws-a', deleted_at: 9 });
    structureEvents.flush();
    assert.deepEqual(listed(), []);
  });
});
