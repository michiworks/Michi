/**
 * Thread Run headers (services/runs/runSources.ts): Compare v1 branches,
 * workflow say() steps and spawn_branches children materialized from their
 * stores by the boot import and by the dual writes at branch creation, the
 * Compare run's saves, say() start and settle, and a spawned child's creation
 * and first turn. The ids are derived from the source, so both writers agree
 * row for row, and a failing header never stops a branch.
 */
// Isolate configuration before importing runtime modules; only the runtimes are faked.
import { isolatedIntegrationDataDir, resetIntegrationConfig } from './isolatedIntegrationEnvironment';
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/core/descriptors';
import { BACKEND_RESTARTED_ERROR } from 'michi-shared';
import { chatHub } from '../src/agents/chatHub';
import { registerRuntime } from '../src/agents/registry';
import { isRegisteredLiveSession } from '../src/agents/requestedTurnStart';
import { clearAllSessions, dropSession } from '../src/agents/sessionRegistry';
import type { AgentRuntime, AgentSession, NewAgentSessionOptions } from '../src/agents/types';
import { loadAgentConfig, updateAgentConfig } from '../src/services/agentConfig';
import { LOCAL_AGENT_OWNER_ID } from '../src/services/agentOwner';
import { closeDb, getDb, initDb } from '../src/services/db';
import { updateNodeResumeBinding } from '../src/services/dbRepository';
import { log } from '../src/services/logger';
import { runMigrations } from '../src/services/migrate';
import { createChildThread, type CreateChildInput } from '../src/services/multiModel/childThreads';
import { SqliteMultiModelStore, type MultiModelRunRecord } from '../src/services/multiModel/store';
import { importRunHeaders } from '../src/services/runs/runImporter';
import { createSpawnChild } from '../src/services/spawnChild';
import type { WorkflowEffectContext } from '../src/services/workflows/executors';
import { CheckoutWriteLock } from '../src/services/workflows/executors/checkoutLock';
import { ThreadExecutor } from '../src/services/workflows/executors/threadExecutor';
import { resolveRole } from '../src/services/workflows/roles';
import { SqliteEffectLogStore, type EffectRow } from '../src/services/workflows/runner/effects';
import { SqliteScriptRunStore } from '../src/services/workflows/store';

const OWNER = LOCAL_AGENT_OWNER_ID;
let directory: string;

function fakeRuntime(id: string): AgentRuntime {
  const session = (opts: NewAgentSessionOptions): AgentSession => ({
    id: opts.sessionId!, nativeSessionId: `native-${opts.sessionId}`, runtimeId: id, currentModelId: opts.model ?? null,
    parentChatId: opts.parentChatId, getHistory: () => [], getPendingAssistant: () => undefined, async cancel() {},
    async *send() { yield { kind: 'turn_end', stopReason: 'end_turn' }; },
  } as AgentSession);
  return {
    descriptor: UNKNOWN_RUNTIME_DESCRIPTOR,
    id, label: id, capabilities: {
      modes: false, permissions: false, models: false, providerModels: false, reasoning: false,
      supportedReasoningLevels: [], apiKeys: false, warmSessions: false, saveContext: false, spawnBranches: true, nativeResume: true,
    },
    async warm() {}, async shutdown() {},
    async releaseSession(sessionId) { dropSession(sessionId); },
    async newSession(opts) { return session(opts); },
    async forkSession(opts) { return session(opts); },
  } as AgentRuntime;
}

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(isolatedIntegrationDataDir, 'thread-headers-'));
  process.env.MICHI_DATA_DIR = directory;
  delete process.env.MICHI_CLOUD;
  resetIntegrationConfig();
  closeDb(); initDb(); clearAllSessions(); loadAgentConfig();
  updateAgentConfig({ runtime: 'codex', modelByRuntime: { codex: 'test-model' } });
  registerRuntime(fakeRuntime('codex'));
  const db = getDb();
  db.prepare("INSERT INTO workspaces (id, name, cwd, created_at, updated_at) VALUES ('ws', 'W', ?, 1, 1)").run(directory);
  db.exec(`
    INSERT INTO workspaces (id, name, created_at, updated_at) VALUES ('other', 'Other', 1, 1);
    INSERT INTO trees (id, workspace_id, root_node_id, last_active_at, created_at) VALUES ('tree', 'ws', 'caller', 1, 1);
    INSERT INTO nodes (id, workspace_id, tree_id, kind, title, status, created_at) VALUES ('caller', 'ws', 'tree', 'chat', 'Caller', 'idle', 1);
    INSERT INTO messages (id, node_id, role, content, seq, created_at) VALUES ('m-ask', 'caller', 'user', 'Compare it', 1, 2);
  `);
  updateNodeResumeBinding('caller', { runtime_id: 'codex', acp_session_id: 'native-caller', model_id: 'test-model' });
});

afterEach(() => {
  clearAllSessions();
  closeDb();
  delete process.env.MICHI_CLOUD;
  fs.rmSync(directory, { recursive: true, force: true });
});

const rows = () => getDb().prepare('SELECT * FROM runs ORDER BY id').all().map(row => ({ ...row }));
function header(id: string) {
  const row = getDb().prepare('SELECT * FROM runs WHERE id = ?').get(id);
  assert.ok(row, id);
  return { ...row };
}
const pick = (id: string, columns: string[]) => columns.map(column => header(id)[column]);
const tick = () => new Promise(resolve => setImmediate(resolve));

/** Clear every header, import again from the sources, and require the same rows. */
async function assertImportMatches(): Promise<void> {
  const before = rows();
  assert.equal(new Set(before.map(row => row.id)).size, before.length);
  assert.equal((await importRunHeaders()).written, 0, 'the dual writes left the import nothing to do');
  getDb().exec('DELETE FROM runs');
  await importRunHeaders();
  assert.deepEqual(rows(), before);
}

function node(id: string, fields: { parent?: string; spawned?: boolean; run?: string; title?: string; createdAt?: number;
  workspace?: string; runtime?: string; purged?: boolean } = {}) {
  getDb().prepare(`INSERT INTO nodes (id, workspace_id, tree_id, parent_node_id, kind, title, status, created_at,
      spawned_by_agent, multi_model_run_id, runtime_id, purged_at) VALUES (?, ?, ?, ?, 'chat', ?, 'idle', ?, ?, ?, ?, ?)`)
    .run(id, fields.workspace ?? 'ws', fields.workspace ? null : 'tree', fields.parent ?? 'caller', fields.title ?? `Title ${id}`,
      fields.createdAt ?? 5, fields.spawned === false ? 0 : 1, fields.run ?? null, fields.runtime ?? 'codex', fields.purged ? 9 : null);
}

let turns = 0;
function turn(nodeId: string, status: string, startedAt: number, fields: { error?: string; completedAt?: number } = {}) {
  const id = `turn-${++turns}`;
  getDb().prepare(`INSERT INTO turns (turn_id, node_id, assistant_message_id, status, error, started_at, completed_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, nodeId, `a-${id}`, status, fields.error ?? null, startedAt,
    fields.completedAt ?? null, fields.completedAt ?? startedAt + 1);
  return id;
}

// ---- Compare v1 --------------------------------------------------------------

function step(status: string, fields: Record<string, unknown> = {}) {
  return { status, turnId: null, attempt: 1, startedAt: null, endedAt: null, summary: null, excerpt: null, error: null, totalTokens: null, ...fields };
}

function lane(key: string, childNodeId: string | null, steps: ReturnType<typeof step>[], previous: string[] = []) {
  return { key, childNodeId, previousChildNodeIds: previous, generation: previous.length, steps, stopRequested: false, late: false, addendumTurnId: null };
}

function comparePlan(keys: string[]): MultiModelRunRecord['plan'] {
  return {
    version: 1, title: 'Compare', askPreview: '', reviewRounds: 1, sharedPrompt: '', sharedContext: 'fork', nextAddedKey: 1,
    threads: keys.map(key => ({ key, runtimeId: 'codex', providerId: null, modelId: null, reasoning: null, runtimeLabel: 'Codex',
      modelLabel: key, context: 'fresh' as const, prompt: 'Answer it', removed: false, addedByUser: false })),
    caller: { runtimeId: 'codex', runtimeLabel: 'Codex', modelLabel: 'Default' },
  };
}

function compareState(lanes: Array<ReturnType<typeof lane>>): MultiModelRunRecord['state'] {
  return {
    version: 1, currentStep: 0, permissionMode: 'ask', approveForMe: false, threads: Object.fromEntries(lanes.map(entry => [entry.key, entry])),
    addenda: [], cancelRequested: false, statusDetail: null,
    synthesis: { status: 'pending', turnId: null, attempt: 0, startedAt: null, endedAt: null, summary: null, error: null, messageId: null, totalTokens: null },
  } as MultiModelRunRecord['state'];
}

function insertCompare(id: string, status: string, lanes: Array<ReturnType<typeof lane>>) {
  getDb().prepare(`INSERT INTO multi_model_runs (id, native_id, owner_user_id, workspace_id, caller_node_id, caller_turn_id,
      caller_message_id, status, plan_json, state_json, revision, created_at, started_at, ended_at, updated_at)
    VALUES (?, ?, ?, 'ws', 'caller', 'caller-turn', 'm-ask', ?, ?, ?, 3, 10, 10, ?, 50)`)
    .run(id, `mm_${id}`, OWNER, status, JSON.stringify(comparePlan(lanes.map(entry => entry.key))), JSON.stringify(compareState(lanes)),
      ['proposed', 'running'].includes(status) ? null : 50);
}

function mmTurn(runId: string, nodeId: string, createdAt: number, outcome: string | null = null, endedAt: number | null = null) {
  getDb().prepare(`INSERT INTO multi_model_turns (turn_id, run_id, node_id, thread_key, role, round, attempt, outcome, created_at, ended_at)
    VALUES (?, ?, ?, 'k', 'answer', 0, 1, ?, ?, ?)`).run(`mm-${++turns}`, runId, nodeId, outcome, createdAt, endedAt);
}

test('Compare v1 branches: one thread/compare header per lane and generation under the Compare run, status from its steps', async () => {
  const keys = ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'];
  insertCompare('wfr_c', 'running', [
    lane('t1', 'n-t1', [step('waiting'), step('pending')]),
    lane('t2', 'n-t2', [step('running', { startedAt: 21 }), step('pending')]),
    lane('t3', 'n-t3', [step('queued'), step('pending')]),
    lane('t4', 'n-t4', [step('completed', { endedAt: 30 }), step('pending')]),
    lane('t5', 'n-t5', [step('completed'), step('completed', { endedAt: 40 })]),
    lane('t6', 'n-t6', [step('failed', { endedAt: 31 }), step('skipped')], ['n-t6-old']),
    lane('t7', 'n-t7', [step('stopped'), step('skipped')], ['n-t7-old']),
    lane('t8', 'n-t8', [step('interrupted'), step('pending')]),
    lane('t9', 'n-unmarked', [step('running')]),
  ]);
  for (const key of keys) node(`n-${key}`, { run: 'wfr_c', createdAt: 20 });
  node('n-t6-old', { run: 'wfr_c', createdAt: 6 });
  node('n-t7-old', { run: 'wfr_c', createdAt: 7 });
  node('n-unmarked', { run: 'wfr_other' });
  node('n-stray', { run: 'wfr_c' });
  mmTurn('wfr_c', 'n-t2', 22);
  mmTurn('wfr_c', 'n-t6-old', 12, 'completed', 13);
  mmTurn('wfr_c', 'n-t6-old', 14, 'failed', 15);
  insertCompare('wfr_e', 'interrupted', [
    lane('e1', 'n-e1', [step('running'), step('pending')]), lane('e2', 'n-e2', [step('completed'), step('pending')]),
  ]);
  insertCompare('wfr_x', 'cancelled', [lane('x1', 'n-x1', [step('queued')]), lane('x2', 'n-x2', [step('pending'), step('pending')])]);
  for (const id of ['n-e1', 'n-e2']) node(id, { run: 'wfr_e' });
  for (const id of ['n-x1', 'n-x2']) node(id, { run: 'wfr_x' });

  const counts = await importRunHeaders();
  assert.deepEqual([counts.collisions, counts.missingParents, counts.invalidHeaders, counts.invalidScope], [0, 0, 0, 0]);
  assert.deepEqual(counts.parity.multi_model_v1, { source: 17, imported: 17 });
  const statuses = Object.fromEntries(rows().filter(row => row.executor === 'thread').map(row => [row.id, [row.status, row.waiting_reason, row.ended_at]]));
  assert.deepEqual(statuses, {
    'compare-branch:wfr_c:g0:t1': ['waiting', 'user_input', null],
    'compare-branch:wfr_c:g0:t2': ['running', null, null],
    'compare-branch:wfr_c:g0:t3': ['queued', null, null],
    'compare-branch:wfr_c:g0:t4': ['idle', null, null],
    'compare-branch:wfr_c:g0:t5': ['completed', null, 40],
    'compare-branch:wfr_c:g0:t6': ['failed', null, 15],
    'compare-branch:wfr_c:g1:t6': ['failed', null, 31],
    'compare-branch:wfr_c:g0:t7': ['cancelled', null, 50],
    'compare-branch:wfr_c:g1:t7': ['cancelled', null, 50],
    'compare-branch:wfr_c:g0:t8': ['interrupted', null, 50],
    'compare-branch:wfr_e:g0:e1': ['interrupted', null, 50],
    'compare-branch:wfr_e:g0:e2': ['completed', null, 50],
    'compare-branch:wfr_x:g0:x1': ['cancelled', null, 50],
    'compare-branch:wfr_x:g0:x2': ['cancelled', null, 50],
  });
  assert.deepEqual(pick('compare-branch:wfr_c:g0:t2', [
    'executor', 'skin', 'driver', 'parent_run_id', 'root_run_id', 'node_id', 'caller_node_id', 'caller_turn_id', 'caller_message_id',
    'title', 'runtime', 'revision', 'latest_event_seq', 'created_at', 'started_at', 'updated_at', 'native_id',
  ]), ['thread', 'compare', 'multi_model_v1', 'wfr_c', 'wfr_c', 'n-t2', 'caller', 'caller-turn', 'm-ask',
    'Title n-t2', 'codex', 3, -1, 20, 22, 50, null]);
  assert.deepEqual(pick('compare-branch:wfr_c:g0:t6', ['node_id', 'started_at']), ['n-t6-old', 12]);
  assert.equal((await importRunHeaders()).written, 0);
});

test('a Compare branch is written at creation, follows each save of its run, and matches a fresh import', async () => {
  const store = new SqliteMultiModelStore();
  store.insertRun({
    id: 'wfr_live', nativeId: 'mm_live', ownerUserId: OWNER, workspaceId: 'ws', callerNodeId: 'caller', callerTurnId: null,
    callerMessageId: 'm-ask', askMessageId: 'm-ask', status: 'running', plan: comparePlan(['t1']),
    state: compareState([lane('t1', 'n-live-1', [step('queued'), step('pending')])]), createdAt: 10, startedAt: 10, endedAt: null,
  }, 10);
  const id = 'compare-branch:wfr_live:g0:t1';
  assert.equal(getDb().prepare('SELECT 1 FROM runs WHERE id = ?').get(id), undefined, 'no branch before its node');
  const input: CreateChildInput = {
    ownerUserId: OWNER, callerNodeId: 'caller', runId: 'wfr_live', childNodeId: 'n-live-1', permissionMode: 'ask', approveForMe: false,
    choice: { runtimeId: 'codex', providerId: null, modelId: 'test-model', reasoning: null, runtimeLabel: 'Codex', modelLabel: 'M1' },
    context: 'fresh', askMessageId: 'm-ask', title: 'Codex · M1',
  };
  (await createChildThread(input, { defaultCwd: directory, store, now: () => 15 })).release();
  assert.deepEqual(pick(id, ['status', 'node_id', 'title', 'runtime', 'parent_run_id', 'root_run_id', 'skin', 'driver']),
    ['queued', 'n-live-1', 'Codex · M1', 'codex', 'wfr_live', 'wfr_live', 'compare', 'multi_model_v1']);

  const run = store.getRunById('wfr_live')!;
  const save = (at: number) => assert.ok(store.saveRun(run, run.revision, at));
  store.recordTurn({ turnId: 'mm-live-t1-g0-s0-a1', runId: run.id, nodeId: 'n-live-1', threadKey: 't1', role: 'answer', round: 0, attempt: 1, createdAt: 20 });
  run.state.threads.t1.steps[0] = step('running', { startedAt: 20, turnId: 'mm-live-t1-g0-s0-a1' }) as never;
  save(21);
  assert.deepEqual(pick(id, ['status', 'revision', 'started_at', 'updated_at']), ['running', run.revision, 20, 21]);
  run.state.threads.t1.steps[0] = step('failed', { startedAt: 20, endedAt: 25 }) as never;
  store.settleTurn('mm-live-t1-g0-s0-a1', 'failed', 'broke', 25);
  save(26);
  assert.deepEqual(pick(id, ['status', 'ended_at']), ['failed', 25]);

  // Replace model: the branch becomes the lane's earlier child, and its successor a new generation.
  Object.assign(run.state.threads.t1, lane('t1', 'n-live-2', [step('queued'), step('pending')], ['n-live-1']));
  save(30);
  assert.deepEqual(pick(id, ['status', 'node_id', 'revision', 'ended_at']), ['failed', 'n-live-1', run.revision, 25]);
  (await createChildThread({ ...input, childNodeId: 'n-live-2' }, { defaultCwd: directory, store, now: () => 15 })).release();
  assert.deepEqual(pick('compare-branch:wfr_live:g1:t1', ['status', 'node_id']), ['queued', 'n-live-2']);
  run.state.threads.t1.steps[0] = step('completed', { startedAt: 31, endedAt: 32 }) as never;
  save(33);
  assert.equal(header('compare-branch:wfr_live:g1:t1').status, 'idle', 'it answered and waits for the review round');
  await assertImportMatches();

  // A branch whose node is gone loses its header with the run's next save.
  getDb().prepare("DELETE FROM nodes WHERE id = 'n-live-2'").run();
  save(40);
  assert.deepEqual(rows().filter(row => row.executor === 'thread').map(row => row.id), [id]);
});

// ---- Workflow say() ----------------------------------------------------------

const scripts = new SqliteScriptRunStore();
const effects = new SqliteEffectLogStore();

function insertWorkflow(id: string) {
  scripts.insert({
    id, nativeId: `wfs_${id}`, ownerUserId: OWNER, workspaceId: 'ws', callerNodeId: 'caller', callerTurnId: null, callerMessageId: 'm-ask',
    status: 'running', createdAt: 10, startedAt: 11, endedAt: null,
    plan: { version: 3, kind: 'script', script: '', body: '', meta: { name: 'Workflow', description: '', agents: {}, phases: [] },
      args: {}, planRevision: 1, scriptRevision: 1, roles: {} },
    state: { version: 3, phase: 'running', pause: null, log: [], logSeq: 0, currentPhase: null, nestedRoles: {},
      limits: { agents: null, tokens: null, wallMin: null } },
  }, 11);
}

function effect(runId: string, key: string, fields: Partial<EffectRow> = {}): EffectRow {
  const row: EffectRow = {
    runId, seq: -(++turns), key, kind: 'say', role: 'author', phase: null, nodeId: 'card-node', parentNodeId: null, status: 'pending',
    agentRunId: null, threadNodeId: null, turnId: null, input: { prompt: 'Write' }, view: null, error: null, usage: null,
    startedAt: null, endedAt: null, ...fields,
  };
  effects.insert(row);
  return row;
}

test('say() steps: one thread/workflow header per effect under the workflow run, status from the step', async () => {
  insertWorkflow('wfr_w');
  node('n-say', { run: 'wfr_w', runtime: 'kiro' });
  const label = { order: 1, phase: null, label: 'Draft it', node: 'card-node', scopes: [] };
  effect('wfr_w', 'say|author|1|0');
  effect('wfr_w', 'say|author|2|0', { status: 'running', startedAt: 20, threadNodeId: 'n-say', turnId: 'mm-wf-1', view: label });
  effect('wfr_w', 'say|author|3|0', { status: 'waiting', startedAt: 20 });
  effect('wfr_w', 'say|author|4|0', { status: 'completed', startedAt: 20, endedAt: 25, threadNodeId: 'n-say' });
  effect('wfr_w', 'say|author|5|0', { status: 'failed', startedAt: 20, endedAt: 26, error: 'no' });
  effect('wfr_w', 'say|author|6|0', { status: 'skipped' });
  effect('wfr_w', 'say|author|7|0', { status: 'cancelled', startedAt: 20, endedAt: 27, error: 'cancelled' });
  effect('wfr_w', 'say|author|8|0', { status: 'cancelled', startedAt: 20, endedAt: 28, error: 'The backend restarted during the turn' });
  effect('wfr_w', 'agent|author|9|0', { kind: 'agent', status: 'running' });

  const counts = await importRunHeaders();
  assert.deepEqual(counts.parity.workflow_v3, { source: 9, imported: 9 });
  const steps = rows().filter(row => row.executor === 'thread').map(row => [row.id, row.status, row.waiting_reason, row.revision, row.ended_at]);
  assert.deepEqual(steps, [
    ['say:wfr_w:say|author|1|0', 'queued', null, 0, null],
    ['say:wfr_w:say|author|2|0', 'running', null, 1, null],
    ['say:wfr_w:say|author|3|0', 'waiting', 'user_input', 1, null],
    ['say:wfr_w:say|author|4|0', 'completed', null, 2, 25],
    ['say:wfr_w:say|author|5|0', 'failed', null, 2, 26],
    ['say:wfr_w:say|author|6|0', 'cancelled', null, 2, 11],
    ['say:wfr_w:say|author|7|0', 'cancelled', null, 2, 27],
    ['say:wfr_w:say|author|8|0', 'interrupted', null, 2, 28],
  ]);
  assert.deepEqual(pick('say:wfr_w:say|author|2|0', [
    'executor', 'skin', 'driver', 'parent_run_id', 'root_run_id', 'node_id', 'caller_node_id', 'caller_message_id', 'title', 'runtime',
    'created_at', 'started_at', 'updated_at',
  ]), ['thread', 'workflow', 'workflow_v3', 'wfr_w', 'wfr_w', 'n-say', 'caller', 'm-ask', 'Draft it', 'kiro', 20, 20, 20]);
  assert.deepEqual(pick('say:wfr_w:say|author|1|0', ['title', 'node_id', 'created_at', 'updated_at']), ['author', null, 11, 11]);
});

function sayContext(runId: string, key: string): WorkflowEffectContext {
  const resolved = resolveRole(null, { runtime: 'codex', executor: 'thread', context: 'fresh' }, 'meta.agents.author');
  assert.ok(resolved.ok);
  return {
    run: { runId, ownerUserId: OWNER, workspaceId: 'ws', callerNodeId: 'caller', nativeId: `wfs_${runId}`, callerTurnId: null, callerMessageId: 'm-ask' },
    key, nodeId: 'card-node', roleName: 'author', role: resolved.role, phase: null, label: null, signal: new AbortController().signal, attach: null,
    // As the runner's onProgress: the step's thread and turn go on its effect row.
    progress: update => effects.update(runId, key, {
      ...(update.threadNodeId ? { threadNodeId: update.threadNodeId } : {}), ...(update.turnId ? { turnId: update.turnId } : {}),
    }),
  };
}

function threadExecutor(done: Promise<void>) {
  const session = { id: 'n-thread', runtimeId: 'codex' } as unknown as AgentSession;
  let ids = 0;
  return new ThreadExecutor({
    createChild: async (input) => {
      node(input.childNodeId, { run: input.runId, createdAt: 15 });
      return { childNodeId: input.childNodeId, session, forkKind: 'fresh', release: () => {} };
    },
    turnDeps: {
      startTurn: async (args) => ({ turnId: args.turnId!, assistantId: `a-${args.turnId}`, done, existing: false }),
      ensureSession: async () => session, serialOpen: (fn) => fn(), hasLiveSession: () => true, acquireRestoreLock: async () => () => {},
      requestedTurnStatus: () => 'completed', turnError: () => null, whenFree: async () => 'free',
    },
    store: { recordTurn: () => {}, settleTurn: () => {}, readAnswer: () => ({ messageId: 'a', content: 'Drafted' }), askMessageIdFor: () => 'm-ask' },
    cancelTurn: () => {}, childAvailable: (nodeId) => nodeId.startsWith('n-'), threadOf: () => null,
    permissionOf: () => ({ mode: 'ask', approveForMe: false }), titleOf: () => 'Caller', runtimeLabel: () => 'Codex',
    writeLock: new CheckoutWriteLock(), newId: () => `id${++ids}`,
  });
}

/** say() as the runner calls it: the step marked running first, its outcome recorded as the promise settles. */
function runnerSay(executor: ThreadExecutor, runId: string, key: string) {
  effect(runId, key, { status: 'running', startedAt: 20 });
  const outcome = executor.say(sayContext(runId, key), { prompt: 'Write', schema: null, timeoutMin: null });
  return outcome.then((result) => {
    effects.update(runId, key, { status: result.status, endedAt: 30 });
    return result;
  });
}

test('say() writes its header at start, once its branch is known, and after the runner settles it, as a fresh import would', async () => {
  insertWorkflow('wfr_say');
  let finish!: () => void;
  const executor = threadExecutor(new Promise<void>(resolve => { finish = resolve; }));
  const id = 'say:wfr_say:say|author|1|0';
  const pending = runnerSay(executor, 'wfr_say', 'say|author|1|0');
  assert.deepEqual(pick(id, ['status', 'revision', 'node_id', 'parent_run_id', 'root_run_id']), ['running', 1, null, 'wfr_say', 'wfr_say']);
  for (let i = 0; i < 50 && header(id).node_id === null; i++) await tick();
  assert.deepEqual(pick(id, ['status', 'node_id', 'runtime']), ['running', 'n-id1', 'codex']);
  finish();
  assert.deepEqual(await pending, { status: 'completed', value: 'Drafted' });
  await tick();
  assert.deepEqual(pick(id, ['status', 'revision', 'ended_at']), ['completed', 2, 30]);

  // The next say() of the role speaks in the same thread, under its own header.
  await runnerSay(executor, 'wfr_say', 'say|author|2|0');
  await tick();
  assert.deepEqual(pick('say:wfr_say:say|author|2|0', ['status', 'node_id']), ['completed', 'n-id1']);
  await assertImportMatches();
});

test('a workflow\'s own saves bring its open say() steps up to date and drop a removed one', async () => {
  insertWorkflow('wfr_flow');
  const run = scripts.get(OWNER, 'wfr_flow')!;
  effect('wfr_flow', 'say|author|1|0');
  effect('wfr_flow', 'say|author|2|0', { status: 'running', startedAt: 20 });
  scripts.save(run, 21);
  assert.deepEqual(rows().filter(row => row.executor === 'thread').map(row => [row.id, row.status]),
    [['say:wfr_flow:say|author|1|0', 'queued'], ['say:wfr_flow:say|author|2|0', 'running']]);
  // The run ends: the runner cancels the steps it did not wait for, then saves.
  effects.update('wfr_flow', 'say|author|1|0', { status: 'cancelled', endedAt: 30, error: 'cancelled' });
  effects.remove('wfr_flow', 'say|author|2|0');
  scripts.save(run, 31);
  assert.deepEqual(rows().filter(row => row.executor === 'thread').map(row => [row.id, row.status, row.ended_at]),
    [['say:wfr_flow:say|author|1|0', 'cancelled', 30]]);
  await assertImportMatches();
});

// ---- spawn_branches ----------------------------------------------------------

test('spawn_branches children: a thread/task root anchored on the parent chat, status from its first turn only', async () => {
  node('n-s0');
  node('n-s1'); turn('n-s1', 'active', 20);
  node('n-s2'); turn('n-s2', 'completed', 20, { completedAt: 24 }); turn('n-s2', 'error', 30, { completedAt: 31, error: 'user turn' });
  node('n-s3'); turn('n-s3', 'cancelled', 20, { completedAt: 22 });
  node('n-s4'); turn('n-s4', 'error', 20, { completedAt: 23, error: 'boom' });
  node('n-s5'); turn('n-s5', 'error', 20, { completedAt: 25, error: BACKEND_RESTARTED_ERROR });
  node('n-hand-made', { spawned: false });
  node('n-plan-branch', { run: 'wfr_none' });
  node('n-purged', { purged: true });
  const counts = await importRunHeaders();
  assert.deepEqual(counts.parity.chat_branch, { source: 6, imported: 6 });
  assert.deepEqual(rows().map(row => [row.id, row.status, row.revision, row.started_at, row.ended_at, row.updated_at]), [
    ['chat-branch:n-s0', 'queued', 0, null, null, 5],
    ['chat-branch:n-s1', 'running', 1, 20, null, 20],
    ['chat-branch:n-s2', 'completed', 2, 20, 24, 24],
    ['chat-branch:n-s3', 'cancelled', 2, 20, 22, 22],
    ['chat-branch:n-s4', 'failed', 2, 20, 23, 23],
    ['chat-branch:n-s5', 'interrupted', 2, 20, 25, 25],
  ]);
  assert.deepEqual(pick('chat-branch:n-s2', [
    'owner_user_id', 'executor', 'skin', 'driver', 'parent_run_id', 'root_run_id', 'node_id', 'caller_node_id', 'caller_turn_id',
    'title', 'runtime', 'created_at',
  ]), [OWNER, 'thread', 'task', 'chat_branch', null, 'chat-branch:n-s2', 'n-s2', 'caller', null, 'Title n-s2', 'codex', 5]);

  // Cloud: the workspace's owner.
  process.env.MICHI_CLOUD = '1';
  getDb().exec("UPDATE workspaces SET owner_user_id = 'alice' WHERE id = 'ws'; DELETE FROM runs");
  await importRunHeaders();
  assert.deepEqual([...new Set(rows().map(row => row.owner_user_id))], ['alice']);
});

test('a spawned child\'s header is written at creation and settles with its first turn; later chat leaves it', async () => {
  let done: Promise<void> | undefined;
  const child = await createSpawnChild(fakeRuntime('codex'), {
    parentChatId: 'caller', cwd: directory, enableFollowUps: true, title: 'Look into it', prompt: 'Find the cause',
  }, {
    startTurn: async (args) => {
      const started = await chatHub.startRequestedSelfTurn(args);
      done = started.done;
      return started;
    },
    isLiveSession: isRegisteredLiveSession,
  });
  await done;
  await tick();
  const id = `chat-branch:${child.nodeId}`;
  assert.deepEqual(pick(id, ['status', 'revision', 'node_id', 'caller_node_id', 'title', 'parent_run_id', 'root_run_id']),
    ['completed', 2, child.nodeId, 'caller', 'Look into it', null, id]);
  const settled = header(id);
  turn(child.nodeId, 'error', Date.now() + 10, { completedAt: Date.now() + 20, error: 'the user\'s own turn' });
  assert.equal((await importRunHeaders()).written, 0);
  assert.deepEqual(header(id), settled);
  await assertImportMatches();
});

// ---- Header failures ---------------------------------------------------------

test('a failing header write never stops a branch: Compare, say() and spawn_branches still create and run theirs', async (t) => {
  const warns = t.mock.method(log, 'warn', () => {});
  const store = new SqliteMultiModelStore();
  store.insertRun({
    id: 'wfr_fail', nativeId: 'mm_fail', ownerUserId: OWNER, workspaceId: 'ws', callerNodeId: 'caller', callerTurnId: null,
    callerMessageId: null, askMessageId: null, status: 'running', plan: comparePlan(['t1']),
    state: compareState([lane('t1', 'n-fail-1', [step('queued')])]), createdAt: 10, startedAt: 10, endedAt: null,
  }, 10);
  insertWorkflow('wfr_fail_say');
  const before = rows();
  getDb().exec(`CREATE TEMP TRIGGER fail_header BEFORE INSERT ON runs BEGIN SELECT RAISE(FAIL, 'header refused'); END;
    CREATE TEMP TRIGGER fail_header_update BEFORE UPDATE ON runs BEGIN SELECT RAISE(FAIL, 'header refused'); END;`);

  const opened = await createChildThread({
    ownerUserId: OWNER, callerNodeId: 'caller', runId: 'wfr_fail', childNodeId: 'n-fail-1', permissionMode: 'ask', approveForMe: false,
    choice: { runtimeId: 'codex', providerId: null, modelId: null, reasoning: null, runtimeLabel: 'Codex', modelLabel: 'M1' },
    context: 'fresh', askMessageId: null, title: 'Codex · M1',
  }, { defaultCwd: directory, store });
  opened.release();
  assert.equal(getDb().prepare("SELECT multi_model_run_id FROM nodes WHERE id = 'n-fail-1'").get()?.multi_model_run_id, 'wfr_fail');

  assert.deepEqual(await runnerSay(threadExecutor(Promise.resolve()), 'wfr_fail_say', 'say|author|1|0'), { status: 'completed', value: 'Drafted' });
  await tick();

  let done: Promise<void> | undefined;
  const child = await createSpawnChild(fakeRuntime('codex'), { parentChatId: 'caller', cwd: directory, enableFollowUps: true, title: 'T', prompt: 'P' }, {
    startTurn: async (args) => { const started = await chatHub.startRequestedSelfTurn(args); done = started.done; return started; },
    isLiveSession: isRegisteredLiveSession,
  });
  await done;
  await tick();
  assert.deepEqual(getDb().prepare('SELECT status FROM turns WHERE node_id = ?').all(child.nodeId).map(row => ({ ...row })), [{ status: 'completed' }]);

  assert.deepEqual(rows(), before, 'no header changed');
  const failures = warns.mock.calls.filter(call => call.arguments[1] === 'unified run header write failed');
  assert.ok(failures.length >= 5, String(failures.length));
  assert.ok(failures.every(call => /header refused/.test(String((call.arguments[2] as { error?: string })?.error))));
  getDb().exec('DROP TRIGGER fail_header; DROP TRIGGER fail_header_update');
  const repaired = await importRunHeaders();
  assert.equal(repaired.invalidHeaders + repaired.collisions + repaired.missingParents, 0);
  assert.deepEqual(rows().filter(row => row.executor === 'thread').map(row => row.id).sort(),
    [`chat-branch:${child.nodeId}`, 'compare-branch:wfr_fail:g0:t1', 'say:wfr_fail_say:say|author|1|0']);
});

// ---- Migration 0118 ----------------------------------------------------------

test('0118 rebuilds runs with the chat_branch driver, keeping every row and index', (t) => {
  const dir = fs.mkdtempSync(path.join(isolatedIntegrationDataDir, 'runs-migration-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(__dirname, '../src/db/migrations');
  const migration = '0118_runs_chat_branch_driver.sql';
  const files = fs.readdirSync(source).filter(name => name.endsWith('.sql')).sort();
  assert.ok(files.includes(migration));
  for (const file of files.filter(name => name < '0118')) fs.copyFileSync(path.join(source, file), path.join(dir, file));
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  runMigrations(db, dir);
  db.exec(`
    INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES ('ws', 'W', NULL, 1, 1);
    INSERT INTO runs (id, owner_user_id, workspace_id, parent_run_id, parent_attempt_id, root_run_id, executor, skin, driver, node_id,
      caller_node_id, caller_turn_id, caller_message_id, caller_tool_call_id, runtime, native_id, title, status, waiting_reason,
      active_attempt_id, revision, latest_event_seq, created_at, updated_at, started_at, ended_at, expires_at) VALUES
      ('a', 'local-user', 'ws', NULL, NULL, 'a', 'headless', 'task', 'agent_run', NULL, 'caller', 't', 'm', 'tool', 'pi', NULL, 'Task',
        'waiting', 'permission', 'attempt', 9, 8, 10, 20, 12, NULL, 50),
      ('wfr', 'local-user', 'ws', NULL, NULL, 'wfr', 'script', 'workflow', 'workflow_v3', NULL, 'caller', NULL, NULL, NULL, 'michi',
        'wfs', 'Flow', 'completed', NULL, NULL, 5, -1, 10, 20, 11, 20, NULL),
      ('say:wfr:k', 'local-user', 'ws', 'wfr', NULL, 'wfr', 'thread', 'workflow', 'workflow_v3', 'n', 'caller', NULL, NULL, NULL, 'kiro',
        NULL, 'author', 'running', NULL, NULL, 1, -1, 11, 11, 11, NULL, NULL),
      ('obs', 'local-user', 'ws', NULL, NULL, 'obs', 'observed', 'workflow', 'observed_hub', NULL, NULL, NULL, NULL, NULL, 'claude',
        'native', 'Observed', 'interrupted', NULL, NULL, 42, -1, 1, 2, 1, 2, NULL);
  `);
  const all = () => db.prepare('SELECT * FROM runs ORDER BY id').all().map(row => ({ ...row }));
  const indexes = () => db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'runs' ORDER BY name").all()
    .map(row => ({ ...row }));
  const before = all();
  const beforeIndexes = indexes();
  assert.throws(() => db.prepare(`INSERT INTO runs (id, owner_user_id, workspace_id, root_run_id, executor, skin, driver, status, revision,
    created_at, updated_at) VALUES ('c', 'local-user', 'ws', 'c', 'thread', 'task', 'chat_branch', 'queued', 0, 1, 1)`).run(), /CHECK/);

  fs.copyFileSync(path.join(source, migration), path.join(dir, migration));
  db.exec('PRAGMA foreign_keys = ON');
  runMigrations(db, dir);
  assert.deepEqual(all(), before, 'every header is copied unchanged');
  assert.deepEqual(indexes(), beforeIndexes, 'with the same indexes');
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'runs_next'").get(), undefined);
  const insert = db.prepare(`INSERT INTO runs (id, owner_user_id, workspace_id, root_run_id, executor, skin, driver, status, revision,
    created_at, updated_at, runtime, native_id) VALUES (?, 'local-user', 'ws', ?, ?, 'task', ?, 'queued', 0, 1, 1, ?, ?)`);
  insert.run('chat-branch:n', 'chat-branch:n', 'thread', 'chat_branch', null, null);
  assert.throws(() => insert.run('x', 'x', 'thread', 'bogus', null, null), /CHECK/);
  assert.throws(() => insert.run('y', 'y', 'observed', 'observed_hub', 'claude', 'native'), /UNIQUE/, 'observed identities stay unique');
  db.prepare("DELETE FROM workspaces WHERE id = 'ws'").run();
  assert.deepEqual(all(), [], 'headers still go with their workspace');
});
