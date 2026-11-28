/**
 * A Pi Run Attempt that restarts resumes the SDK transcript of the Run's
 * earlier Attempt (PI-RUN-RESUME): its tool history, not a text handoff. The
 * scope is shared across Attempts, found by the token alone; whatever cannot
 * be resumed starts fresh from the handoff instead of failing.
 */
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PiRuntime } from '../src/agents/pi/PiRuntime';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { clearAllSessions } from '../src/agents/sessionRegistry';
import { loadPiAi, loadPiTypebox } from '../src/agents/pi/piAi';
import { PI_UNFINISHED_TOOL_NOTE } from '../src/agents/pi/piToolInterruption';
import { piSdkSessionsRoot, readPiScopeIndex } from '../src/agents/pi/piSdkHarness';
import type { AgentSession, LoadAgentSessionOptions } from '../src/agents/types';
import { runOwner } from './helpers/owners';

const piAi = require('../src/agents/pi/piAi');
const piTools = require('../src/agents/pi/piTools');
const mcp = require('../src/services/piMcpConfig');

const HANDOFF = 'Recovery handoff:\nA found the answer is 42.';
const bridge = { spawnBranches: async () => [], saveContext: () => null, updateContext: () => null };

let dataDir: string;
let previousDataDir: string | undefined;
let previousKind: string | undefined;
let originals: unknown[];
let requests: any[][] = [];
let executions = 0;
let runtimes: PiRuntime[] = [];

beforeEach(async () => {
  previousDataDir = process.env.MICHI_DATA_DIR;
  previousKind = process.env.MICHI_PI_SESSION_SDK;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-pi-run-resume-'));
  process.env.MICHI_DATA_DIR = dataDir;
  delete process.env.MICHI_PI_SESSION_SDK;
  requests = []; executions = 0; runtimes = [];
  const ai: any = await loadPiAi();
  const { Type } = await loadPiTypebox();
  originals = [piAi.loadPiAi, piTools.buildPiTools, mcp.readPiMcpServers];
  configureRuntimeDeps({
    dataDir,
    historyStore: { getNode: () => null, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null } as any,
    providerKeys: { getProviderApiKey: () => 'synthetic-host-key' },
    agentConfig: { getAgentConfig: () => ({ runtime: 'pi', provider: 'openai', modelByRuntime: {}, reasoningByRuntime: {} }),
      resolveModel: () => 'gpt-4.1-mini', resolveReasoning: () => undefined },
  });
  mcp.readPiMcpServers = () => [];
  piTools.buildPiTools = () => [{ name: 'probe', label: 'Probe', description: 'Host probe', parameters: Type.Object({}),
    async execute() {
      executions++;
      return { content: [{ type: 'text', text: 'HOST-TOOL-7391' }], details: {} };
    } }];
  // The model calls the probe tool until it has seen a result, then answers.
  piAi.loadPiAi = async () => ({ ...ai, streamSimple: (model: any, context: any) => {
    requests.push(JSON.parse(JSON.stringify(context.messages)));
    const answered = context.messages.at(-1)?.role === 'toolResult';
    const message: any = { role: 'assistant', api: model.api, provider: model.provider, model: model.id,
      content: answered ? [{ type: 'text', text: 'DONE' }] : [{ type: 'toolCall', id: `call-${requests.length}`, name: 'probe', arguments: {} }],
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: answered ? 'stop' : 'toolUse', timestamp: Date.now() };
    const stream = ai.createAssistantMessageEventStream();
    queueMicrotask(() => {
      stream.push({ type: 'start', partial: message });
      stream.push({ type: 'done', reason: message.stopReason, message });
    });
    return stream;
  } });
});

afterEach(async () => {
  for (const runtime of runtimes) await runtime.shutdown();
  clearAllSessions(); __resetRuntimeDeps();
  [piAi.loadPiAi, piTools.buildPiTools, mcp.readPiMcpServers] = originals as any;
  if (previousDataDir === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = previousDataDir;
  if (previousKind === undefined) delete process.env.MICHI_PI_SESSION_SDK; else process.env.MICHI_PI_SESSION_SDK = previousKind;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function newRuntime(): PiRuntime {
  const runtime = new PiRuntime(bridge as any);
  runtimes.push(runtime);
  return runtime;
}

const profile = { allowedToolNames: ['probe'] };
const broker = { requestPermission: async () => 'allow_once' as const };

function baseOptions(attemptId: string, extra: { runId?: string; ownerUserId?: string; profileHash?: string; bootstrap?: string } = {}) {
  return {
    sessionId: attemptId, owner: runOwner(extra.runId ?? 'run-1', attemptId), cwd: dataDir, workspaceId: 'ws-1',
    ownerUserId: extra.ownerUserId ?? 'user-1', profileHash: extra.profileHash ?? `hash-${attemptId}`,
    provider: 'openai', model: 'gpt-4.1-mini', enableFollowUps: false, toolProfile: profile, permissionBroker: broker,
    bootstrapInstructions: extra.bootstrap ?? `envelope of ${attemptId}`,
  };
}

async function turn(session: AgentSession, text: string): Promise<void> {
  for await (const event of session.send(text)) if (event.kind === 'turn_end') break;
}

/** Attempt A makes a tool call and ends its turn; the transcript is on disk. */
async function runAttemptA(runtime: PiRuntime, release = true): Promise<AgentSession> {
  const session = await runtime.newSession(baseOptions('att-A') as any);
  await turn(session, 'task');
  assert.equal(executions, 1);
  if (release) await runtime.releaseSession('att-A', session.owner);
  return session;
}

function resumeOptions(attemptId: string, token: unknown, extra: Parameters<typeof baseOptions>[1] = {}): LoadAgentSessionOptions {
  return { ...baseOptions(attemptId, extra), replayHistory: [{ role: 'assistant', content: HANDOFF }], nativeResumeToken: token as any } as any;
}

/** The messages the model saw in its next request. */
async function modelSees(session: AgentSession): Promise<any[]> {
  const before = requests.length;
  await turn(session, 'task again');
  assert(requests.length > before);
  return requests[before];
}

const hasHandoff = (messages: any[]) => JSON.stringify(messages).includes('Recovery handoff');
const hasToolHistory = (messages: any[]) => JSON.stringify(messages).includes('HOST-TOOL-7391')
  && messages.some((m) => m.role === 'assistant' && JSON.stringify(m.content).includes('"toolCall"'));

test('a new Attempt, with another profile hash, resumes the earlier Attempt\'s tool history and no handoff', async () => {
  const runtime = newRuntime();
  const a = await runAttemptA(runtime);
  const token = a.getNativeResumeToken?.();
  assert.deepEqual(token, { v: 1, engine: 'pi-sdk', scopeAttemptId: 'att-A', scopeProfileHash: 'hash-att-A' });

  const b = await runtime.loadSession(resumeOptions('att-B', token, { bootstrap: 'a changed recovery envelope' }));
  assert.equal(b.id, 'att-B');
  assert.equal(b.runtimeProfileHash, 'hash-att-B');
  assert.deepEqual(b.getNativeResumeToken?.(), token, 'the token keeps naming the scope that holds the transcript');
  assert.equal(b.nativeSessionId, 'pi-run:v1:att-A');
  const seen = await modelSees(b);
  assert(hasToolHistory(seen), JSON.stringify(seen));
  assert(!hasHandoff(seen), 'the handoff is not replayed over a native transcript');
  // Still one scope, written under the first Attempt's id.
  const indexes = fs.readdirSync(piSdkSessionsRoot()).map((name) => readPiScopeIndex(path.join(piSdkSessionsRoot(), name)));
  assert.deepEqual(indexes.map((index) => [index?.id, index?.runId]), [['att-A', 'run-1']]);

  // A third Attempt resumes through the token B recorded, which is the same one.
  await runtime.releaseSession('att-B', b.owner);
  const c = await runtime.loadSession(resumeOptions('att-C', b.getNativeResumeToken?.(), { profileHash: 'hash-C' }));
  assert(hasToolHistory(await modelSees(c)));
});

async function assertFresh(session: AgentSession, ownToken: string): Promise<void> {
  assert.equal(session.nativeSessionId, `pi-run:v1:${ownToken}`);
  const seen = await modelSees(session);
  assert(hasHandoff(seen), 'a fresh start replays the handoff');
  assert(!hasToolHistory(seen));
}

test('a token naming a scope of another Run falls back to a fresh handoff replay', async () => {
  const runtime = newRuntime();
  const a = await runAttemptA(runtime);
  const b = await runtime.loadSession(resumeOptions('att-B', a.getNativeResumeToken?.(), { runId: 'run-2' }));
  await assertFresh(b, 'att-B');
});

test('a token naming a scope of another user falls back to a fresh handoff replay', async () => {
  const runtime = newRuntime();
  const a = await runAttemptA(runtime);
  const b = await runtime.loadSession(resumeOptions('att-B', a.getNativeResumeToken?.(), { ownerUserId: 'user-2' }));
  await assertFresh(b, 'att-B');
});

test('a forged or malformed token falls back fresh without throwing', async () => {
  const runtime = newRuntime();
  await runAttemptA(runtime);
  const forged = await runtime.loadSession(resumeOptions('att-B', { v: 1, engine: 'pi-sdk', scopeAttemptId: '../../etc', scopeProfileHash: 'x' }));
  await assertFresh(forged, 'att-B');
  for (const [index, token] of ['pi-run:v1:att-A', { v: 2 }, null, 7].entries()) {
    const session = await runtime.loadSession(resumeOptions(`att-M${index}`, token));
    assert.equal(session.nativeSessionId, `pi-run:v1:att-M${index}`);
  }
});

test('an invalidated transcript falls back fresh', async () => {
  const runtime = newRuntime();
  const a = await runAttemptA(runtime);
  const [scope] = fs.readdirSync(piSdkSessionsRoot());
  fs.writeFileSync(path.join(piSdkSessionsRoot(), scope, 'invalidated'), 'agent-core');
  await assertFresh(await runtime.loadSession(resumeOptions('att-B', a.getNativeResumeToken?.())), 'att-B');
});

test('a missing scope falls back fresh', async () => {
  const runtime = newRuntime();
  const a = await runAttemptA(runtime);
  fs.rmSync(piSdkSessionsRoot(), { recursive: true, force: true });
  await assertFresh(await runtime.loadSession(resumeOptions('att-B', a.getNativeResumeToken?.())), 'att-B');
});

test('the agent-core rollback falls back fresh without throwing', async () => {
  const runtime = newRuntime();
  const a = await runAttemptA(runtime);
  process.env.MICHI_PI_SESSION_SDK = '0';
  const b = await runtime.loadSession(resumeOptions('att-B', a.getNativeResumeToken?.()));
  assert.equal(b.id, 'att-B');
  const seen = await modelSees(b);
  assert(hasHandoff(seen));
  assert(!hasToolHistory(seen));
});

test('a live source session in this process is not shared: the new Attempt starts fresh', async () => {
  const runtime = newRuntime();
  const a = await runAttemptA(runtime, false);
  const b = await runtime.loadSession(resumeOptions('att-B', a.getNativeResumeToken?.()));
  await assertFresh(b, 'att-B');
});

test('a crash mid-turn resumes with the tool call and a result that says it was interrupted', async () => {
  const crashed = newRuntime();
  let started!: () => void;
  const reached = new Promise<void>((resolve) => { started = resolve; });
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  // The tool never answers: the process "dies" with the call outstanding.
  piTools.buildPiTools = ((original) => (...args: any[]) => original(...args).map((tool: any) => ({
    // Only the dying process's call hangs; the restarted one's runs.
    ...tool, execute: async (...args: any[]) => {
      if (executions++ > 0) return tool.execute(...args);
      started(); await released; return { content: [{ type: 'text', text: 'late' }], details: {} };
    },
  })))(piTools.buildPiTools);
  const a = await crashed.newSession(baseOptions('att-A') as any);
  const running = turn(a, 'task').catch(() => {});
  await reached;
  const token = a.getNativeResumeToken?.();

  const restarted = newRuntime();
  const b = await restarted.loadSession(resumeOptions('att-B', token));
  const seen = await modelSees(b);
  const result = seen.find((message) => message.role === 'toolResult');
  assert(result, JSON.stringify(seen));
  assert(JSON.stringify(result).includes(PI_UNFINISHED_TOOL_NOTE.slice(0, 40)));
  assert(!hasHandoff(seen));
  release();
  await running;
});

test('discardNativeSession of a Run Attempt removes the scope its token names, once nothing holds it', async () => {
  const runtime = newRuntime();
  const a = await runAttemptA(runtime);
  const b = await runtime.loadSession(resumeOptions('att-B', a.getNativeResumeToken?.()));
  const input = { sessionId: 'att-B', owner: b.owner!, nativeSessionId: b.nativeSessionId ?? null, cwd: dataDir, ownerUserId: 'user-1' };
  assert.equal(await runtime.discardNativeSession(input), 'deferred', 'B still holds the scope');
  await runtime.releaseSession('att-B', b.owner);
  assert.equal(fs.readdirSync(piSdkSessionsRoot()).length, 1, 'a release leaves the scope for the next Attempt');
  assert.equal(await runtime.discardNativeSession({ ...input, ownerUserId: 'user-2' }), 'absent');
  assert.equal(await runtime.discardNativeSession(input), 'discarded');
  assert.equal(fs.readdirSync(piSdkSessionsRoot()).length, 0);
});
