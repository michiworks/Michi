// Must precede application imports: config and credential paths are captured at load time.
import { isolatedIntegrationDataDir, resetIntegrationConfig } from './isolatedIntegrationEnvironment';
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { setupMichiRoutes } from '../src/routes/michi';
import { setupAgentRoutes } from '../src/routes/agent';
import { ChatManager } from '../src/services/chatManager';
import { closeDb, getDb, initDb } from '../src/services/db';
import { getNode, saveEdge, updateNodeResumeBinding } from '../src/services/dbRepository';
import { getAgentConfig, loadAgentConfig, updateAgentConfig } from '../src/services/agentConfig';
import { registerRuntime } from '../src/agents/registry';
import { clearAllSessions, dropSession, getSession, registerSession } from '../src/agents/sessionRegistry';
import { NativeResumeUnavailableError } from '../src/services/nativeResume';
import { tryForkChatSession } from '../src/services/nativeFork';
import { chatHub } from '../src/agents/chatHub';
import type { AgentRuntime, AgentSession, ForkAgentSessionOptions, NewAgentSessionOptions } from '../src/agents/types';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/core/descriptors';
import { PiRuntime } from '../src/agents/pi/PiRuntime';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { loadPiAi, loadPiTypebox } from '../src/agents/pi/piAi';
import { listMessages, getNode as getNodeRow, getWorkspace } from '../src/services/dbRepository';
import { chatOwner } from './helpers/owners';

const originalEnv = { ...process.env };
let directory: string;
let server: ReturnType<typeof express.application.listen>;
let base: string;
let forks: ForkAgentSessionOptions[];
let fresh: NewAgentSessionOptions[];
let loads: string[];
let forkFailure: Error | undefined;
let runtime: AgentRuntime;
let manager: ChatManager;

beforeEach(async () => {
  directory = fs.mkdtempSync(path.join(isolatedIntegrationDataDir, 'native-fork-'));
  process.env.MICHI_DATA_DIR = directory;
  delete process.env.MICHI_CLOUD;
  resetIntegrationConfig();
  closeDb(); initDb(); clearAllSessions(); loadAgentConfig();
  forks = []; fresh = []; loads = []; forkFailure = undefined;
  const session = (opts: NewAgentSessionOptions, token: string): AgentSession => ({
    id: opts.sessionId!, nativeSessionId: token, runtimeId: 'codex', currentModelId: 'test-model',
    parentChatId: opts.parentChatId, getHistory: () => [], getPendingAssistant: () => undefined,
    async *send() { yield { kind: 'chunk', text: 'child response' }; yield { kind: 'turn_end', stopReason: 'end_turn' }; },
    async cancel() {},
  });
  runtime = {
    descriptor: UNKNOWN_RUNTIME_DESCRIPTOR,
    id: 'codex', label: 'Codex', capabilities: { modes: false, permissions: false, models: false,
      providerModels: false, reasoning: false, supportedReasoningLevels: [], apiKeys: false,
      warmSessions: false, saveContext: false, spawnBranches: true, nativeResume: true },
    async warm() {}, async shutdown() {}, async releaseSession(id) { dropSession(id); },
    async newSession(opts) { fresh.push(opts); return session(opts, `fresh-${fresh.length}`); },
    async forkSession(opts) {
      forks.push(opts);
      if (forkFailure) throw forkFailure;
      return session(opts, `fork-${forks.length}`);
    },
    async loadSession(opts) { loads.push(opts.sessionId); return session(opts, getNode(opts.sessionId)!.external_session_id!); },
  };
  registerRuntime(runtime);
  registerRuntime({ ...runtime, id: 'claude', label: 'Claude' });
  updateAgentConfig({ runtime: 'codex', modelByRuntime: { codex: 'test-model' } });
  getDb().prepare('INSERT INTO workspaces (id,name,cwd,created_at,updated_at) VALUES (?,?,?,1,1)').run('ws', 'Fork Test', directory);
  getDb().prepare("INSERT INTO nodes (id,workspace_id,kind,status,created_at) VALUES ('parent','ws','chat','idle',1)").run();
  getDb().prepare("INSERT INTO nodes (id,workspace_id,parent_node_id,kind,status,created_at) VALUES ('child','ws','parent','chat','idle',2)").run();
  updateNodeResumeBinding('parent', { runtime_id: 'codex', acp_session_id: 'native-parent', model_id: 'test-model' });
  getDb().prepare("INSERT INTO messages (id,node_id,role,content,seq,created_at) VALUES ('parent-answer','parent','assistant','Parent answer',1,1)").run();
  const app = express();
  app.use(express.json());
  manager = new ChatManager(undefined, directory);
  app.use('/api', setupAgentRoutes());
  app.use('/api', setupMichiRoutes(manager));
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  clearAllSessions(); closeDb(); process.env = { ...originalEnv };
  fs.rmSync(directory, { recursive: true, force: true });
});

async function post(endpoint: string, body: unknown) {
  return fetch(`${base}${endpoint}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

async function ensure(extra: Record<string, unknown> = {}) {
  const response = await post('/nodes/child/ensure-session', { workspaceId: 'ws', cwd: directory, priorMessages: [], ...extra });
  assert.equal(response.status, 200, await response.clone().text());
  return response.json() as Promise<any>;
}

test('native fork skips textual ancestor replay but retains explicitly attached context', async () => {
  await ensure({ mergeContexts: ['explicit context'], extraContexts: [{ name: 'reference', filePath: 'notes.md' }] });
  assert.deepEqual(forks[0].mergeContexts, ['explicit context']);
  assert.equal(forks[0].extraContexts?.[0].filePath, 'notes.md');
});

for (const scenario of ['other-runtime', 'active-parent', 'no-native-id', 'existing-child', 'custom-agent', 'other-workspace', 'other-owner']) {
  test(`native fork conservatively declines ${scenario}`, async () => {
    if (scenario === 'other-runtime') getDb().prepare("UPDATE nodes SET runtime_id='kiro' WHERE id='parent'").run();
    if (scenario === 'active-parent') getDb().prepare("UPDATE nodes SET status='streaming' WHERE id='parent'").run();
    if (scenario === 'no-native-id') getDb().prepare("UPDATE nodes SET acp_session_id=NULL, external_session_id=NULL WHERE id='parent'").run();
    if (scenario === 'existing-child') getDb().prepare("INSERT INTO messages (id,node_id,role,content,seq,created_at) VALUES ('answer','child','assistant','Already answered',1,2)").run();
    if (scenario === 'custom-agent') getDb().prepare(`UPDATE nodes SET agent_effective_definition='{"version":1}' WHERE id='parent'`).run();
    if (scenario === 'other-workspace') {
      getDb().prepare("INSERT INTO workspaces (id,name,created_at,updated_at) VALUES ('other','Other',1,1)").run();
      getDb().prepare("UPDATE nodes SET workspace_id='other' WHERE id='parent'").run();
    }
    if (scenario === 'other-owner') {
      process.env.MICHI_CLOUD = '1';
      getDb().prepare("UPDATE workspaces SET owner_user_id='other-user' WHERE id='ws'").run();
    }
    assert.equal(await tryForkChatSession(runtime, { sessionId: 'child', cwd: directory, workspaceId: 'ws' }), null);
    assert.equal(forks.length, 0);
  });
}

test('desktop native fork accepts a legacy workspace owner for the local user', async () => {
  getDb().prepare("UPDATE workspaces SET owner_user_id='legacy-cloud-user' WHERE id='ws'").run();
  const result = await tryForkChatSession(runtime, { sessionId: 'child', cwd: directory, workspaceId: 'ws' });
  assert.equal(result?.nativeSessionId, 'fork-1');
  assert.equal(forks.length, 1);
});

test('an anchor before the parent tail forces the exact text fallback', async () => {
  getDb().prepare("INSERT INTO messages (id,node_id,role,content,seq,created_at) VALUES ('parent-question','parent','user','Parent question',0,0)").run();
  getDb().prepare("INSERT INTO messages (id,node_id,role,content,seq,created_at) VALUES ('later-answer','parent','assistant','Later answer',2,2)").run();
  saveEdge({ id: 'parent-child', workspace_id: 'ws', source_node_id: 'parent', target_node_id: 'child',
    kind: 'branch', anchor_message_id: 'parent-answer', created_at: 1 });
  // An adapter without a matching native anchor must fall back to the
  // exact prefix instead of inheriting "Later answer".
  forkFailure = new NativeResumeUnavailableError('anchored fork unavailable');
  const result = await ensure();
  assert.equal(result.resumeReason, 'text_fallback');
  assert.equal(forks.length, 1);
  assert.equal(forks[0].anchorMessageId, 'parent-answer');
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].branchContext?.boundaryMessageId, 'parent-answer');
  assert.deepEqual(fresh[0].branchContext?.messages.map(message => message.content),
    ['Parent question', 'Parent answer']);
  assert.equal(getDb().prepare("SELECT fork_kind FROM edges WHERE id='parent-child'").get()!['fork_kind'], 'text');
});

test('native fork waits while the parent runtime still owns a visibly completed turn', async (t) => {
  t.mock.method(chatHub, 'isOwnerTurnActive', (nodeId: string) => nodeId === 'parent');
  assert.equal(await tryForkChatSession(runtime, { sessionId: 'child', cwd: directory, workspaceId: 'ws' }), null);
  assert.equal(forks.length, 0);
});

/** An unbound live child session (its binding was never persisted), with
 * release and fork order recorded. */
function liveUnboundChild(): { live: AgentSession; steps: string[] } {
  const steps: string[] = [];
  const live: AgentSession = {
    id: 'child', nativeSessionId: 'old-child', runtimeId: 'codex', currentModelId: 'test-model',
    getHistory: () => [], getPendingAssistant: () => undefined,
    async *send() { yield { kind: 'turn_end', stopReason: 'end_turn' }; }, async cancel() {},
  };
  registerSession(live, null);
  const releaseSession = runtime.releaseSession.bind(runtime);
  runtime.releaseSession = async (id) => { steps.push(`release:${id}:${getSession(id)?.nativeSessionId}`); await releaseSession(id); };
  const forkSession = runtime.forkSession!.bind(runtime);
  runtime.forkSession = async (opts) => { steps.push('fork'); return forkSession(opts); };
  return { live, steps };
}

test('native fork waits while the child runtime still owns a visibly completed turn', async (t) => {
  const { live, steps } = liveUnboundChild();
  const cleaningUp = t.mock.method(chatHub, 'isOwnerTurnActive', (nodeId: string) => nodeId === 'child');
  const refused = await post('/nodes/child/ensure-session', { workspaceId: 'ws', cwd: directory, priorMessages: [] });
  assert.equal(refused.status, 409);
  assert.deepEqual(await refused.json(), { code: 'turn_active', error: 'Cannot replace an active turn' });
  assert.deepEqual(steps, []);
  assert.equal(getSession('child'), live);
  cleaningUp.mock.restore();
  assert.equal((await ensure()).resumeReason, 'native_fork');
  assert.equal(getSession('child')?.nativeSessionId, 'fork-1');
});

test('native fork retires an idle live child session before registering the fork', async () => {
  const { steps } = liveUnboundChild();
  assert.equal((await ensure()).resumeReason, 'native_fork');
  assert.deepEqual(steps, ['release:child:old-child', 'fork']);
  assert.equal(getSession('child')?.nativeSessionId, 'fork-1');
});

test('native fork declines a parent with a queued runtime-initiated turn', async (t) => {
  t.mock.method(chatHub, 'hasPendingSelfTurn', (nodeId: string) => nodeId === 'parent');
  assert.equal(await tryForkChatSession(runtime, { sessionId: 'child', cwd: directory, workspaceId: 'ws' }), null);
  assert.equal(forks.length, 0);
});

test('ambiguous fork errors do not silently downgrade or publish a child binding', async () => {
  forkFailure = new Error('connection timed out');
  const response = await post('/nodes/child/ensure-session', { cwd: directory, workspaceId: 'ws' });
  assert.equal(response.status, 500);
  assert.equal(fresh.length, 0);
  assert.equal(getNode('child')?.external_session_id, null);
  assert.equal(getNode('parent')?.external_session_id, 'native-parent');
});

test('Native Resume setting is per-runtime, preserves active sessions, and does not disable native fork', async () => {
  assert.equal((await post('/agent/options', { nativeResumeByRuntime: { codex: false } })).status, 200);
  assert.equal((await post('/agent/options', { nativeResumeByRuntime: { claude: true } })).status, 200);
  assert.deepEqual(getAgentConfig().nativeResumeByRuntime, { codex: false, claude: true });
  const status = await (await fetch(`${base}/agent/status`)).json() as any;
  assert.deepEqual(status.nativeResumeByRuntime, { codex: false, claude: true });
  await ensure();
  assert.equal(forks.length, 1);
  assert.equal((await ensure()).resumeStrategy, 'live');
  clearAllSessions();
  const rebuilt = await ensure();
  assert.equal(rebuilt.resumeStrategy, 'compatible');
  assert.equal(rebuilt.resumeReason, 'native_resume_disabled');
  assert.equal(loads.length, 0);
  assert.equal(fresh.length, 1);
  await post('/agent/options', { nativeResumeByRuntime: { codex: true } });
  clearAllSessions();
  assert.equal((await ensure()).resumeStrategy, 'exact');
  assert.equal(loads.length, 1);
});

test('Native Fork can be re-enabled without changing Native Resume', async () => {
  updateAgentConfig({ nativeForkByRuntime: { codex: false }, nativeResumeByRuntime: { codex: false } });
  assert.equal(await tryForkChatSession(runtime, { sessionId: 'child', cwd: directory, workspaceId: 'ws' }), null);
  assert.equal((await post('/agent/options', { nativeForkByRuntime: { codex: true } })).status, 200);
  assert.deepEqual(getAgentConfig().nativeResumeByRuntime, { codex: false });
  assert.equal((await ensure()).resumeReason, 'native_fork');
  assert.equal(forks.length, 1);
  assert.equal(fresh.length, 0);
});

test('explicit load and background parent recovery also respect Native Resume off', async () => {
  updateAgentConfig({ nativeResumeByRuntime: { codex: false } });
  const response = await post('/chats/parent/load', { nodeId: 'parent', cwd: directory, workspaceId: 'ws' });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(loads.length, 0);
  assert.match(fresh[0].mergeContexts!.join('\n'), /Parent answer/);
  clearAllSessions();
  const session = await manager.ensureParentSession({ ownerUserId: 'local-user', workspaceId: 'ws', nodeId: 'parent' });
  assert.ok(session);
  assert.equal(loads.length, 0);
  assert.match(fresh[1].mergeContexts!.join('\n'), /Parent answer/);
});

test('invalid setting maps are rejected without mutating saved preferences', async () => {
  for (const value of [null, [], true, { codex: 'false' }, { unknown: false }]) {
    assert.equal((await post('/agent/options', { nativeResumeByRuntime: value })).status, 400);
    assert.equal((await post('/agent/options', { nativeForkByRuntime: value })).status, 400);
  }
  assert.deepEqual(getAgentConfig().nativeResumeByRuntime, {});
  assert.deepEqual(getAgentConfig().nativeForkByRuntime, {});
});

test('a blank child bound by a host command keeps its historical cut when native recovery becomes unavailable', async () => {
  getDb().prepare("INSERT INTO messages (id,node_id,role,content,seq,created_at) VALUES ('parent-question','parent','user','Parent question',0,0)").run();
  getDb().prepare("INSERT INTO messages (id,node_id,role,content,seq,created_at) VALUES ('later-answer','parent','assistant','Later answer must stay out',2,2)").run();
  saveEdge({ id: 'parent-child', workspace_id: 'ws', source_node_id: 'parent', target_node_id: 'child',
    kind: 'branch', anchor_message_id: 'parent-answer', created_at: 1 });
  forkFailure = new NativeResumeUnavailableError('anchored native fork unavailable');
  assert.equal((await ensure()).resumeReason, 'text_fallback');
  assert.equal(fresh.length, 1);
  clearAllSessions();
  runtime.loadSession = async () => { throw new NativeResumeUnavailableError('blank session has no persisted native history'); };
  const restored = await ensure();
  assert.equal(restored.resumeReason, 'text_fallback');
  assert.equal(fresh.length, 2);
  assert.equal(fresh[1].branchContext?.boundaryMessageId, 'parent-answer');
  assert.deepEqual(fresh[1].branchContext?.messages.map(message => message.content), ['Parent question', 'Parent answer']);
  assert.doesNotMatch(fresh[1].mergeContexts?.join('\n') ?? '', /Later answer must stay out/);
});

// --- Pi: the SDK transcript is branched, not replayed as text ---

/** A real PiRuntime on a scripted provider: a tool call, then a text answer. */
async function piHost(t: import('node:test').TestContext) {
  const ai: any = await loadPiAi();
  const { Type } = await loadPiTypebox();
  const piAi = require('../src/agents/pi/piAi');
  const piTools = require('../src/agents/pi/piTools');
  const mcp = require('../src/services/piMcpConfig');
  const originals = [piAi.loadPiAi, piTools.buildPiTools, mcp.readPiMcpServers];
  const contexts: any[] = [];
  configureRuntimeDeps({
    dataDir: directory,
    historyStore: { getNode: (id: string) => getNodeRow(id) as any, listMessages: (id: string) => listMessages(id) as any,
      getWorkspace: (id: string) => getWorkspace(id) as any, getWorkspaceInstructions: () => null },
    providerKeys: { getProviderApiKey: () => 'synthetic-host-key' },
    agentConfig: { getAgentConfig: () => ({ runtime: 'pi', provider: 'openai', modelByRuntime: {}, reasoningByRuntime: {} }) as any,
      resolveModel: () => 'gpt-4.1-mini', resolveReasoning: () => undefined },
  });
  mcp.readPiMcpServers = () => [];
  piTools.buildPiTools = () => [{ name: 'probe', label: 'Probe', description: 'Host probe', parameters: Type.Object({}),
    async execute() { return { content: [{ type: 'text', text: 'PI-FORK-TOOL-5521' }], details: {} }; } }];
  piAi.loadPiAi = async () => ({ ...ai, streamSimple: (model: any, context: any) => {
    contexts.push(context);
    const toolCall = !JSON.stringify(context.messages).includes('toolResult') && contexts.length === 1;
    const message: any = { role: 'assistant', api: model.api, provider: model.provider, model: model.id,
      content: toolCall ? [{ type: 'toolCall', id: 'call-1', name: 'probe', arguments: {} }] : [{ type: 'text', text: 'Pi answer' }],
      usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: toolCall ? 'toolUse' : 'stop', timestamp: Date.now() };
    const stream = ai.createAssistantMessageEventStream();
    queueMicrotask(() => {
      stream.push({ type: 'start', partial: message });
      if (!toolCall) stream.push({ type: 'text_delta', delta: 'Pi answer', contentIndex: 0, partial: message });
      stream.push({ type: 'done', reason: message.stopReason, message });
    });
    return stream;
  } });
  const pi = new PiRuntime({ spawnBranches: async () => [], saveContext: () => null, updateContext: () => null });
  registerRuntime(pi);
  updateAgentConfig({ runtime: 'pi', provider: 'openai', modelByRuntime: { pi: 'gpt-4.1-mini' } });
  t.after(async () => {
    await pi.shutdown(); clearAllSessions(); __resetRuntimeDeps();
    [piAi.loadPiAi, piTools.buildPiTools, mcp.readPiMcpServers] = originals;
  });
  // The parent ran one tool turn and settled, as ChatHub leaves it.
  getDb().prepare("UPDATE nodes SET runtime_id='pi', acp_session_id='parent' WHERE id='parent'").run();
  getDb().prepare("DELETE FROM messages WHERE node_id='parent'").run();
  getDb().prepare("INSERT INTO messages (id,node_id,role,content,seq,created_at) VALUES ('parent-question','parent','user','Parent question',0,0)").run();
  const parent = await pi.newSession({ sessionId: 'parent', owner: chatOwner('parent'), ownerUserId: null, workspaceId: 'ws', cwd: directory,
    provider: 'openai', model: 'gpt-4.1-mini', enableFollowUps: false, toolProfile: { allowedToolNames: ['probe'] },
    permissionBroker: { requestPermission: async () => 'allow_once' as const } });
  for await (const event of parent.send('Parent question')) {
    if (event.kind === 'turn_end') {
      getDb().prepare("INSERT INTO messages (id,node_id,role,content,seq,created_at) VALUES ('parent-answer','parent','assistant','Pi answer',1,1)").run();
      break;
    }
  }
  contexts.length = 0;
  return { pi, contexts };
}

/** What the model was told in the system messages of a request. */
const systemText = (context: any) => JSON.stringify(context.messages.filter((message: any) => message.role === 'system'));

test('a Pi branch at the parent tail resumes the parent SDK transcript, not a text replay', async (t) => {
  const { contexts } = await piHost(t);
  const result = await ensure();
  assert.equal(result.resumeReason, 'native_fork');
  const child = getSession('child')!;
  for await (const event of child.send('Child question')) if (event.kind === 'turn_end') break;
  const first = JSON.stringify(contexts[0].messages);
  assert(first.includes('PI-FORK-TOOL-5521'), 'the parent\'s tool result reaches the child');
  assert(first.includes('"toolCall"'), 'and so does its tool call');
  assert.doesNotMatch(systemText(contexts[0]), /Previous conversation chain|Parent question/);
  assert.match(systemText(contexts[0]), /branch of the thread/);
  assert.equal(getNode('child')?.acp_session_id, 'child');
});

test('a rebuilt Pi fork child drops only the merge contexts the host inherited, keeping the caller\'s own', async (t) => {
  const { pi } = await piHost(t);
  const sdkSession = require('../src/agents/pi/PiSdkSession');
  const original = sdkSession.createPiSession;
  const deps: any[] = [];
  t.mock.method(sdkSession, 'createPiSession', (id: string, sessionDeps: any) => { deps.push(sessionDeps); return original(id, sessionDeps); });
  const rebuild = (id: string, inheritedMergeContexts?: number) => pi.newSession({
    sessionId: id, owner: chatOwner(id), ownerUserId: null, workspaceId: 'ws', cwd: directory, parentChatId: 'parent',
    provider: 'openai', model: 'gpt-4.1-mini', enableFollowUps: false,
    replayHistory: [{ role: 'user', content: 'Parent question' }, { role: 'assistant', content: 'Pi answer' }],
    mergeContexts: ['INHERITED-PARENT-TRANSCRIPT', 'LINKED-PEER-CONTEXT'],
    ...(inheritedMergeContexts === undefined ? {} : { inheritedMergeContexts }),
  });
  await rebuild('rebuilt-child', 1);
  assert.match(deps[0].nativeForkPreamble, /LINKED-PEER-CONTEXT/, 'the caller\'s own context stays');
  assert.doesNotMatch(deps[0].nativeForkPreamble, /INHERITED-PARENT-TRANSCRIPT/, 'what the transcript already holds goes');
  assert.match(deps[0].preamble, /INHERITED-PARENT-TRANSCRIPT/, 'a rebuilt transcript keeps both as text');
  await rebuild('rebuilt-child-unknown');
  assert.doesNotMatch(deps[1].nativeForkPreamble, /LINKED-PEER-CONTEXT|INHERITED-PARENT-TRANSCRIPT/, 'unknown: none are kept');
});

test('a Pi branch cut before the parent tail falls back to the exact text prefix', async (t) => {
  await piHost(t);
  getDb().prepare("INSERT INTO messages (id,node_id,role,content,seq,created_at) VALUES ('later-answer','parent','assistant','Later answer',2,2)").run();
  saveEdge({ id: 'parent-child', workspace_id: 'ws', source_node_id: 'parent', target_node_id: 'child',
    kind: 'branch', anchor_message_id: 'parent-answer', created_at: 1 });
  const result = await ensure();
  assert.equal(result.resumeReason, 'text_fallback');
  assert.equal(getDb().prepare("SELECT fork_kind FROM edges WHERE id='parent-child'").get()!['fork_kind'], 'text');
});

test('the agent-core rollback never forks a Pi transcript', async (t) => {
  process.env.MICHI_PI_SESSION_SDK = '0';
  const { pi } = await piHost(t);
  assert.equal(pi.forkByPublicId, false);
  assert.equal(await tryForkChatSession(pi, { sessionId: 'child', cwd: directory, workspaceId: 'ws' }), null);
  assert.notEqual((await ensure()).resumeReason, 'native_fork');
});

test('a runtime without forkByPublicId whose binding token is the node id is not forked', async () => {
  assert.equal(runtime.forkByPublicId, undefined);
  // A binding whose token is the node id itself is not a native token.
  updateNodeResumeBinding('parent', { runtime_id: 'codex', acp_session_id: 'parent', model_id: 'test-model' });
  assert.equal(await tryForkChatSession(runtime, { sessionId: 'child', cwd: directory, workspaceId: 'ws' }), null);
});
