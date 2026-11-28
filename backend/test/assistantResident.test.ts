/**
 * ChatManager.keepAssistantResident: the Michi assistant's conversation is
 * restored in the background so a message to it does not wait for a
 * runtime process to start, and a process that exited is replaced.
 */
import './isolatedConfigDir';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime';
import type { AgentRuntime, AgentSession, LoadAgentSessionOptions } from '../src/agents/types';
import { registerRuntime } from '../src/agents/registry';
import { clearAllSessions, peekLiveSession, registerSession } from '../src/agents/sessionRegistry';
import { chatHub } from '../src/agents/chatHub';
import { closeDb, initDb } from '../src/services/db';
import { updateNodeResumeBinding } from '../src/services/dbRepository';
import { ensureAssistant, updateAssistantSettings } from '../src/assistant/store';
import { LOCAL_AGENT_OWNER_ID } from '../src/services/agentOwner';
import { pauseMichi, resumeMichi } from '../src/services/michiPause';
import { ChatManager } from '../src/services/chatManager';
import { chatOwner } from './helpers/owners';

const RUNTIME = 'resident-test';

describe('ChatManager.keepAssistantResident', () => {
  let tmpDir: string;
  let loads: LoadAgentSessionOptions[];
  let releases: string[];
  let loadError: Error | null;

  function session(id: string, alive = true): AgentSession & { alive: boolean } {
    const s = {
      id, runtimeId: RUNTIME, nativeSessionId: 'native-v', owner: chatOwner(id), alive,
      isAlive: () => s.alive,
      getHistory: () => [], getPendingAssistant: () => undefined,
      async *send() { /* unused */ }, cancel() {},
    };
    return s;
  }

  registerRuntime({
    id: RUNTIME, label: 'Resident test', descriptor: UNKNOWN_RUNTIME_DESCRIPTOR,
    capabilities: {
      modes: false, permissions: true, models: false, providerModels: false, reasoning: false,
      supportedReasoningLevels: [], apiKeys: false, warmSessions: false, saveContext: false, spawnBranches: false, nativeResume: true,
    },
    async warm() {},
    async newSession() { throw new Error('a resumable conversation is never rebuilt here'); },
    async loadSession(options) {
      loads.push(options);
      if (loadError) throw loadError;
      return session(options.sessionId);
    },
    async releaseSession(id) { releases.push(id); },
    async shutdown() {},
    async listModels() { return []; },
  } as AgentRuntime);

  /** V, bound to a native session of the test runtime unless `bound` is false. */
  function assistant(bound = true): string {
    const { nodeId } = ensureAssistant();
    updateAssistantSettings({ runtimeId: RUNTIME, modelId: null, reasoning: null });
    if (bound) updateNodeResumeBinding(nodeId, { acp_session_id: 'native-v', runtime_id: RUNTIME, runtime_engine: null, model_id: null, reasoning: null });
    return nodeId;
  }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-assistant-resident-'));
    process.env.MICHI_DATA_DIR = tmpDir;
    delete process.env.MICHI_CLOUD;
    closeDb();
    initDb();
    resumeMichi(LOCAL_AGENT_OWNER_ID);
    loads = [];
    releases = [];
    loadError = null;
  });

  afterEach(() => {
    clearAllSessions();
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('restores the conversation natively when it has no live session, then leaves the running one alone', async () => {
    const nodeId = assistant();
    const manager = new ChatManager(undefined, tmpDir);
    assert.equal(await manager.keepAssistantResident(), true);
    assert.deepEqual(loads.map((options) => options.sessionId), [nodeId]);
    assert.ok(peekLiveSession(nodeId));

    assert.equal(await manager.keepAssistantResident(), false);
    assert.equal(loads.length, 1);
    assert.deepEqual(releases, []);
  });

  it('replaces a session whose process exited', async () => {
    const nodeId = assistant();
    const exited = session(nodeId, false);
    registerSession(exited, LOCAL_AGENT_OWNER_ID, chatOwner(nodeId));
    assert.equal(await new ChatManager(undefined, tmpDir).keepAssistantResident(), true);
    assert.deepEqual(releases, [nodeId]);
    assert.equal(loads.length, 1);
    assert.notEqual(peekLiveSession(nodeId), exited);
  });

  it('starts nothing while the conversation has no native session to resume, Michi is paused, or the conversation is busy', async (t) => {
    assistant(false);
    assert.equal(await new ChatManager(undefined, tmpDir).keepAssistantResident(), false);

    const nodeId = assistant();
    pauseMichi(LOCAL_AGENT_OWNER_ID, null);
    assert.equal(await new ChatManager(undefined, tmpDir).keepAssistantResident(), false);
    resumeMichi(LOCAL_AGENT_OWNER_ID);

    t.mock.method(chatHub, 'isBusy', (id: string) => id === nodeId);
    assert.equal(await new ChatManager(undefined, tmpDir).keepAssistantResident(), false);
    assert.deepEqual(loads, []);
  });

  it('backs off after restores that fail or stop soon, and starts over once one keeps running', async () => {
    const nodeId = assistant();
    const manager = new ChatManager(undefined, tmpDir);
    let clock = 1_000_000;
    const now = () => clock;
    loadError = new Error('native restore failed');
    assert.equal(await manager.keepAssistantResident(now), false);
    clock += 59_000;
    assert.equal(await manager.keepAssistantResident(now), false);
    assert.equal(loads.length, 1, 'within a minute of the first attempt');
    clock += 1_000;
    assert.equal(await manager.keepAssistantResident(now), false);
    assert.equal(loads.length, 2);
    clock += 60_000;
    assert.equal(await manager.keepAssistantResident(now), false);
    assert.equal(loads.length, 2, 'the second wait is two minutes');
    clock += 60_000;
    loadError = null;
    assert.equal(await manager.keepAssistantResident(now), true);
    assert.equal(loads.length, 3);

    const stop = () => { (peekLiveSession(nodeId) as AgentSession & { alive: boolean }).alive = false; };
    // Stopped within ten minutes: the third restore's four-minute wait holds.
    stop();
    clock += 60_000;
    assert.equal(await manager.keepAssistantResident(now), false);
    clock += 180_000;
    assert.equal(await manager.keepAssistantResident(now), true);
    assert.equal(loads.length, 4);

    // Kept running for ten minutes: the next exit is replaced at once.
    clock += 10 * 60_000;
    assert.equal(await manager.keepAssistantResident(now), false);
    stop();
    assert.equal(await manager.keepAssistantResident(now), true);
    assert.equal(loads.length, 5);
  });
});
