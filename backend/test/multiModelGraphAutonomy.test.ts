/**
 * Plan v2 autonomy (design §3.3, §6): each lane's branch is seeded with the
 * run's snapshot, and once the run has ended it gets back what it had: a
 * branch the run created the caller's own stored setting, a reused one its
 * prior. A branch the user changed meanwhile keeps the change; nothing is
 * given back while the run is open; each branch is given back once.
 */
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PlanV2 } from 'michi-shared';
import { closeDb, getDb, initDb } from '../src/services/db';
import { readChatPermissionSettings, readNodePermissionSetting, writeChatPermissionSettings, writeNodePermissionMode } from '../src/services/chatPermissions';
import { restoreAutonomy, seedLane, snapshotAutonomy } from '../src/services/multiModel/graph/autonomy';
import { MultiModelOrchestrator, type MultiModelOrchestratorDeps } from '../src/services/multiModel/orchestrator';
import { ReadyModelsService } from '../src/services/multiModel/readyModels';
import { SqliteMultiModelStore, type GraphRunRecord } from '../src/services/multiModel/store';
import type { RunStateV2 } from '../src/services/multiModel/types';
import { WorkflowRunHub } from '../src/services/workflowRunHub';

const caller = { nodeId: 'n-caller', ownerUserId: null };
const setting = (nodeId: string) => readNodePermissionSetting(nodeId);
const originalDataDir = process.env.MICHI_DATA_DIR;
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-graph-autonomy-'));
  process.env.MICHI_DATA_DIR = dir;
  delete process.env.MICHI_CLOUD;
  closeDb();
  initDb();
  getDb().exec(`
    INSERT INTO workspaces (id, name, created_at, updated_at) VALUES ('ws', 'W', 1, 1);
    INSERT INTO nodes (id, workspace_id, kind, status, created_at) VALUES
      ('n-caller', 'ws', 'chat', 'idle', 1), ('n-new', 'ws', 'chat', 'idle', 2), ('n-reused', 'ws', 'chat', 'idle', 3);
  `);
  readChatPermissionSettings();
  writeNodePermissionMode('n-caller', 'trust');
  writeNodePermissionMode('n-reused', 'yolo');
});

afterEach(() => {
  closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.MICHI_DATA_DIR;
  else process.env.MICHI_DATA_DIR = originalDataDir;
});

test('once the run has ended, a branch it created gets the caller\'s own setting and a reused one what it had; not while it is open', () => {
  const autonomy = snapshotAutonomy(caller, { mode: 'ask', approveForMe: false }, 1);
  seedLane(autonomy, { nodeId: 'n-new', created: true }, null);
  seedLane(autonomy, { nodeId: 'n-reused', created: false }, null);
  seedLane(autonomy, { nodeId: 'n-reused', created: false }, null);
  assert.deepEqual([...autonomy.restore], [
    { nodeId: 'n-new', prior: { mode: null, approveForMe: false }, seeded: { mode: 'ask', approveForMe: false }, created: true },
    { nodeId: 'n-reused', prior: { mode: 'yolo', approveForMe: false }, seeded: { mode: 'ask', approveForMe: false }, created: false },
  ], 'a branch seeded again keeps what it had first');
  assert.deepEqual([setting('n-new').mode, setting('n-reused').mode], ['ask', 'ask']);

  for (const phase of ['running', 'paused']) assert.equal(restoreAutonomy({ phase, autonomy }, caller), false, phase);
  assert.deepEqual([setting('n-new').mode, setting('n-reused').mode], ['ask', 'ask']);

  // The caller's own stored setting, not its effective one: a v1 branch is seeded with it.
  writeChatPermissionSettings({ global: true, mode: 'yolo' });
  assert.equal(restoreAutonomy({ phase: 'completed', autonomy }, caller), true);
  assert.deepEqual([setting('n-new').mode, setting('n-reused').mode], ['trust', 'yolo']);
  assert.ok(autonomy.restore.every((entry) => entry.done));
});

test('a branch the user changed during the run keeps the change; a second restore (recovery) changes nothing', () => {
  const autonomy = snapshotAutonomy(caller, { mode: 'ask', approveForMe: false }, 1);
  seedLane(autonomy, { nodeId: 'n-new', created: true }, null);
  seedLane(autonomy, { nodeId: 'n-reused', created: false }, null);
  writeNodePermissionMode('n-reused', 'trust');
  assert.equal(restoreAutonomy({ phase: 'cancelled', autonomy }, caller), true);
  assert.deepEqual([setting('n-new').mode, setting('n-reused').mode], ['trust', 'trust'], 'the user\'s change stays');

  // The user sets the branch the run created back to what the run wrote: a later restore leaves it.
  writeNodePermissionMode('n-new', 'ask');
  assert.equal(restoreAutonomy({ phase: 'cancelled', autonomy }, caller), false);
  assert.equal(setting('n-new').mode, 'ask');
});

test('a branch createChild already seeded keeps the setting it had before as its prior, and is not written again', () => {
  const autonomy = snapshotAutonomy(caller, { mode: 'ask', approveForMe: false }, 1);
  writeNodePermissionMode('n-new', 'trust');
  seedLane(autonomy, { nodeId: 'n-new', created: true, prior: { mode: null, approveForMe: false } }, null);
  assert.deepEqual(autonomy.restore, [{ nodeId: 'n-new', prior: { mode: null, approveForMe: false }, seeded: { mode: 'ask', approveForMe: false }, created: true }]);
  assert.equal(setting('n-new').mode, 'trust', 'left as createChild wrote it');
});

// ---- Through the orchestrator: a restart ------------------------------------

const store = new SqliteMultiModelStore();
const PLAN: PlanV2 = {
  version: 2, title: 'Review', task: 'Review it', planRevision: 1, limits: { budgetTokens: 10 }, finish: { kind: 'deliver', step: 'look' },
  lanes: [{ key: 'reader', label: 'Reader', runtime: 'codex', context: 'fresh', access: 'read-only' }],
  steps: [{ id: 'look', lane: 'reader', prompt: 'Look.', inputs: [], minInputs: 0, quorumWaitMin: 0, timeoutMin: 20 }],
};

/** A started run whose lanes the snapshot seeded, as the last process left it. */
function storedRun(id: string, extra: Partial<RunStateV2>): void {
  const autonomy = snapshotAutonomy(caller, { mode: 'ask', approveForMe: false }, 1);
  seedLane(autonomy, { nodeId: 'n-new', created: true }, null);
  seedLane(autonomy, { nodeId: 'n-reused', created: false }, null);
  const state: RunStateV2 = {
    version: 2, phase: 'running', autonomy, lanes: {},
    budget: { limitTokens: 10, usedTokens: 0, extensions: 0, unknownSteps: [] },
    steps: { look: { status: 'pending', attempt: 0, attempts: [], activeMs: 0, waitingMs: 0, segments: [] } },
    finish: { status: 'pending', attempt: 0 },
    ...extra,
  };
  store.insertRun({
    id, nativeId: `mm_${id}`, ownerUserId: 'local-user', workspaceId: 'ws', callerNodeId: 'n-caller', callerTurnId: null, callerMessageId: null,
    askMessageId: null, status: 'running', plan: PLAN, state, createdAt: 1, startedAt: 2, endedAt: null,
  } as GraphRunRecord, 3);
}

/** A new process: the orchestrator recovers the stored runs. */
function restart(): MultiModelOrchestrator {
  const chat = {
    subscribeBackground: () => () => {}, onCancel: () => () => {}, requestedTurnStatus: () => null, isShuttingDown: () => false,
    holdsSession: () => false, isActive: () => false, getPendingPermission: () => null, cancel: () => true,
  };
  const orchestrator = new MultiModelOrchestrator({
    hub: new WorkflowRunHub(), store, chat, readyModels: new ReadyModelsService({ catalogCache: null, runtimes: () => [] }),
    subscribePermissionAnswered: () => () => {}, turnError: () => null,
  } as unknown as MultiModelOrchestratorDeps);
  orchestrator.start();
  return orchestrator;
}

test('recovery completes the restore of a run it interrupts', () => {
  storedRun('wfr_cut', {});
  assert.deepEqual([setting('n-new').mode, setting('n-reused').mode], ['ask', 'ask']);
  restart();
  const run = store.getAnyRunById('wfr_cut') as GraphRunRecord;
  assert.equal(run.status, 'interrupted');
  assert.ok(run.state.autonomy!.restore.every((entry) => entry.done));
  assert.deepEqual([setting('n-new').mode, setting('n-reused').mode], ['trust', 'yolo']);
});

test('a run paused for its budget keeps its seeds across a restart, and gives them back once it is stopped', async () => {
  storedRun('wfr_paused', { phase: 'paused', pauseReason: 'budget', budget: { limitTokens: 10, usedTokens: 12, extensions: 0, unknownSteps: [] } });
  const orchestrator = restart();
  assert.equal((store.getAnyRunById('wfr_paused') as GraphRunRecord).state.phase, 'paused');
  assert.deepEqual([setting('n-new').mode, setting('n-reused').mode], ['ask', 'ask'], 'nothing is given back while it is paused');
  await orchestrator.stopAll('local-user', 'wfr_paused');
  assert.equal(store.getAnyRunById('wfr_paused')!.status, 'cancelled');
  assert.deepEqual([setting('n-new').mode, setting('n-reused').mode], ['trust', 'yolo']);
});
