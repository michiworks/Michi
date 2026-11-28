/**
 * Pi SDK transcripts under <data>/pi-sessions stop growing without bound: every
 * scope records its owner (scope.json) and a sweep removes what nothing can
 * read again, while trashed chats, held sessions and live chats stay.
 */
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PiSessionDeps } from '../src/agents/pi/PiSession';
import {
  createPiSdkHarness, piSdkSessionDirectory, piSdkSessionsRoot, readPiScopeIndex, sweepPiSdkSessions, writePiScopeIndex,
  type PiEphemeralSessionDeps, type PiSdkSweepOptions,
} from '../src/agents/pi/piSdkHarness';
import { loadPiAi, loadPiAgentCore } from '../src/agents/pi/piAi';
import { closeDb, getDb, initDb } from '../src/services/db';
import { getNodeLiveness, saveNode } from '../src/services/dbRepository';
import { AgentRunsRepository } from '../src/services/agentRunsRepository';
import { PiRuntime } from '../src/agents/pi/PiRuntime';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { clearAllSessions } from '../src/agents/sessionRegistry';
import { chatOwner, runOwner } from './helpers/owners';

const DAY = 24 * 60 * 60 * 1000;
const RETIRED_TTL = 14 * DAY;
const LEGACY_TTL = 90 * DAY;

let dataDir: string;
let previousDataDir: string | undefined;
before(() => {
  previousDataDir = process.env.MICHI_DATA_DIR;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-pi-retention-'));
  process.env.MICHI_DATA_DIR = dataDir;
});
after(() => {
  if (previousDataDir === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = previousDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});
afterEach(() => { fs.rmSync(path.join(dataDir, 'pi-sessions'), { recursive: true, force: true }); });

const base: PiSessionDeps = {
  bridge: { spawnBranches: async () => [], saveContext: () => null, updateContext: () => null },
  preamble: 'Only follow the host prompt.', cwd: os.tmpdir(), enableFollowUps: false,
  workspaceId: 'ws-1', ownerUserId: 'user-1', owner: chatOwner('n-chat'), profileHash: 'profile-a',
};

/** A scope directory of `id`, with its index unless `indexed` is false; files get `ageMs` of age. */
function makeScope(id: string, overrides: Partial<PiSessionDeps> = {}, { indexed = true, ageMs = 0, files = ['session.jsonl'] } = {}): string {
  const deps = { ...base, owner: chatOwner(id), ...overrides };
  const directory = piSdkSessionDirectory(id, deps);
  fs.mkdirSync(directory, { recursive: true });
  const isRun = deps.owner !== undefined && deps.owner.mode === 'headless';
  if (indexed) {
    writePiScopeIndex(directory, {
      version: 1, id, ownerKind: isRun ? 'run' : 'chat', ownerKey: id, ...(isRun ? { runId: (deps.owner!.hostRef as { runId: string }).runId } : {}), ownerUserId: deps.ownerUserId, workspaceId: deps.workspaceId,
      profileHash: deps.profileHash ?? null, createdAt: Date.now() - ageMs,
    });
  }
  for (const name of files) fs.writeFileSync(path.join(directory, name), '{}\n');
  age(directory, ageMs);
  return directory;
}

/** Makes the directory and everything directly in it `ageMs` old. */
function age(directory: string, ageMs: number): void {
  const when = new Date(Date.now() - ageMs);
  for (const name of fs.readdirSync(directory)) fs.utimesSync(path.join(directory, name), when, when);
  fs.utimesSync(directory, when, when);
}

function sweep(overrides: Partial<PiSdkSweepOptions> = {}) {
  return sweepPiSdkSessions({
    now: Date.now(), retiredTtlMs: RETIRED_TTL, legacyTtlMs: LEGACY_TTL,
    isHeld: () => false, chatNodeState: () => 'live', runAttemptState: () => 'active', runState: () => 'active', ...overrides,
  });
}

test('scope.json is written for a non-ephemeral session on every open, and nothing for an ephemeral one', async () => {
  const ai: any = await loadPiAi();
  const core: any = await loadPiAgentCore();
  const model = ai.getModel('openai', 'gpt-4.1-mini');
  const open = (id: string, deps: PiEphemeralSessionDeps) => createPiSdkHarness(id, deps, core, {
    initialState: { systemPrompt: base.preamble, model, tools: [], messages: [], thinkingLevel: 'off' },
  });

  const harness = await open('n-chat', base);
  await harness.dispose();
  const directory = piSdkSessionDirectory('n-chat', base);
  const first = readPiScopeIndex(directory);
  assert.deepEqual({ ...first, createdAt: 0 }, {
    version: 1, id: 'n-chat', ownerKind: 'chat', ownerKey: 'n-chat', ownerUserId: 'user-1', workspaceId: 'ws-1', profileHash: 'profile-a', createdAt: 0,
    lifetime: { kind: 'chat', nodeId: 'n-chat' },
  });
  assert.equal(fs.statSync(path.join(directory, 'scope.json')).mode & 0o777, 0o600);
  // A scope from before there were indexes gains one when it is opened, keeping its creation time.
  fs.rmSync(path.join(directory, 'scope.json'));
  await (await open('n-chat', base)).dispose();
  assert.equal(readPiScopeIndex(directory)?.id, 'n-chat');
  const created = readPiScopeIndex(directory)!.createdAt;
  await new Promise((resolve) => setTimeout(resolve, 5));
  await (await open('n-chat', base)).dispose();
  assert.equal(readPiScopeIndex(directory)?.createdAt, created);

  const runDeps = { ...base, owner: runOwner('run-1', 'attempt-1') };
  await (await open('attempt-1', runDeps)).dispose();
  const run = readPiScopeIndex(piSdkSessionDirectory('attempt-1', runDeps));
  assert.deepEqual([run?.ownerKind, run?.ownerKey, run?.runId], ['run', 'attempt-1', 'run-1']);

  const scopes = fs.readdirSync(piSdkSessionsRoot()).sort();
  await (await open('n-eph', { ...base, owner: chatOwner('n-eph'), ephemeral: true })).dispose();
  assert.deepEqual(fs.readdirSync(piSdkSessionsRoot()).sort(), scopes, 'an ephemeral session writes no scope');
});

test('retired transcripts older than the TTL go; newer ones, session.jsonl and its scope stay', () => {
  const old = `retired-${Date.now() - 15 * DAY}-1.jsonl`;
  const recent = `retired-${Date.now() - 13 * DAY}-2.jsonl`;
  const directory = makeScope('n-chat', {}, { files: ['session.jsonl', old, recent, 'retired-x-3.jsonl'] });
  // A retired file keeps its last write's mtime: the age comes from the stamp in its name.
  for (const name of [old, recent]) fs.utimesSync(path.join(directory, name), new Date(Date.now() - 30 * DAY), new Date(Date.now() - 30 * DAY));
  // Without a stamp, its mtime counts.
  fs.utimesSync(path.join(directory, 'retired-x-3.jsonl'), new Date(Date.now() - 15 * DAY), new Date(Date.now() - 15 * DAY));
  fs.utimesSync(path.join(directory, 'session.jsonl'), new Date(Date.now() - 200 * DAY), new Date(Date.now() - 200 * DAY));
  const result = sweep();
  assert.equal(result.retiredRemoved, 2);
  assert.deepEqual(fs.readdirSync(directory).sort(), [recent, 'scope.json', 'session.jsonl'].sort(), 'a live chat scope is never aged out');
});

test('a purged or missing chat scope is removed; a trashed one is kept', () => {
  const purged = makeScope('n-purged');
  const missing = makeScope('n-missing');
  const trashed = makeScope('n-trashed');
  const result = sweep({ chatNodeState: (id) => id === 'n-trashed' ? 'live' : 'gone' });
  assert.equal(result.removed.chat, 2);
  assert.equal(fs.existsSync(purged), false);
  assert.equal(fs.existsSync(missing), false);
  assert.equal(fs.existsSync(trashed), true);
});

test('a held id is skipped, whatever its state', () => {
  const chat = makeScope('n-held');
  const run = makeScope('attempt-held', { owner: runOwner('run-1', 'attempt-held') });
  const result = sweep({ isHeld: (id) => id === 'n-held' || id === 'attempt-held', chatNodeState: () => 'gone', runState: () => 'terminal' });
  assert.equal(result.held, 2);
  assert.equal(fs.existsSync(chat), true);
  assert.equal(fs.existsSync(run), true);
});

test('a run scope is removed once its Run is terminal or gone, whatever its Attempts did; an active Run keeps it', () => {
  const scope = (runId: string, attemptId: string) => makeScope(attemptId, { owner: runOwner(runId, attemptId) });
  const done = scope('run-done', 'attempt-done');
  const gone = scope('run-gone', 'attempt-gone');
  // An Attempt that finished while its Run goes on: a later Attempt resumes this scope.
  const shared = scope('run-live', 'attempt-first');
  const states: Record<string, 'active' | 'terminal' | 'gone'> = { 'run-done': 'terminal', 'run-gone': 'gone', 'run-live': 'active' };
  const result = sweep({ runState: (id) => states[id], runAttemptState: () => 'terminal' });
  assert.equal(result.removed.run, 2);
  assert.deepEqual([fs.existsSync(done), fs.existsSync(gone), fs.existsSync(shared)], [false, false, true]);
});

test('a run scope whose index names no Run (an older one) is judged by its Attempt', () => {
  const owner = runOwner('run-1', 'attempt-old');
  const directory = makeScope('attempt-old', { owner });
  // An older index states no lifetime either; the one read back is derived.
  const { lifetime: _derived, ...index } = readPiScopeIndex(directory)!;
  delete index.runId;
  writePiScopeIndex(directory, index);
  sweep({ runState: () => 'active', runAttemptState: () => 'active' });
  assert.equal(fs.existsSync(directory), true);
  sweep({ runState: () => 'active', runAttemptState: () => 'terminal' });
  assert.equal(fs.existsSync(directory), false);
});

const storedIndex = (directory: string) => JSON.parse(fs.readFileSync(path.join(directory, 'scope.json'), 'utf8'));

test('an older build\'s index, without a lifetime, is judged as before: a chat by its node, a Run scope by its Run, one naming no Run by its Attempt', () => {
  const chat = makeScope('n-old');
  const run = makeScope('attempt-run', { owner: runOwner('run-old', 'attempt-run') });
  const attempt = makeScope('attempt-bare', { owner: runOwner('run-other', 'attempt-bare') });
  const { lifetime: _derived, runId: _runId, ...bare } = readPiScopeIndex(attempt)!;
  writePiScopeIndex(attempt, bare);
  const scopes = [chat, run, attempt];
  assert.deepEqual(scopes.map((d) => 'lifetime' in storedIndex(d)), [false, false, false]);
  assert.deepEqual(scopes.map((d) => readPiScopeIndex(d)?.lifetime), [
    { kind: 'chat', nodeId: 'n-old' }, { kind: 'run', runId: 'run-old' }, { kind: 'attempt', attemptId: 'attempt-bare' },
  ]);
  const asked: string[] = [];
  const lookups = (over: boolean): Partial<PiSdkSweepOptions> => ({
    chatNodeState: (id) => { asked.push(`chat:${id}`); return over ? 'gone' : 'live'; },
    runState: (id) => { asked.push(`run:${id}`); return over ? 'terminal' : 'active'; },
    runAttemptState: (id) => { asked.push(`attempt:${id}`); return over ? 'terminal' : 'active'; },
  });
  sweep(lookups(false));
  assert.deepEqual(asked.sort(), ['attempt:attempt-bare', 'chat:n-old', 'run:run-old']);
  assert.deepEqual(scopes.map((d) => fs.existsSync(d)), [true, true, true]);
  const result = sweep(lookups(true));
  assert.deepEqual([result.removed.chat, result.removed.run], [1, 2]);
  assert.deepEqual(scopes.map((d) => fs.existsSync(d)), [false, false, false]);
});

test('an index whose lifetime this build cannot read is judged as an older one', () => {
  const directory = makeScope('attempt-1', { owner: runOwner('run-1', 'attempt-1') });
  const older = storedIndex(directory);
  for (const lifetime of [null, 'run', { kind: 'run' }, { kind: 'run', runId: '' }, { kind: 'run', runId: 7 }, { kind: 'workspace', workspaceId: 'ws-1' }]) {
    fs.writeFileSync(path.join(directory, 'scope.json'), JSON.stringify({ ...older, lifetime }));
    assert.deepEqual(readPiScopeIndex(directory)?.lifetime, { kind: 'run', runId: 'run-1' }, JSON.stringify(lifetime));
  }
  sweep({ runState: () => 'active', runAttemptState: () => 'terminal' });
  assert.equal(fs.existsSync(directory), true);
});

test('the sweep honors the lifetime an index states, whatever its owner fields would say', () => {
  const attemptBound = makeScope('attempt-1', { owner: runOwner('run-1', 'attempt-1') });
  const runBound = makeScope('n-chat');
  writePiScopeIndex(attemptBound, { ...readPiScopeIndex(attemptBound)!, lifetime: { kind: 'attempt', attemptId: 'attempt-1' } });
  writePiScopeIndex(runBound, { ...readPiScopeIndex(runBound)!, lifetime: { kind: 'run', runId: 'run-9' } });
  sweep({ chatNodeState: () => 'gone', runState: (id) => id === 'run-9' ? 'active' : 'terminal', runAttemptState: () => 'active' });
  assert.deepEqual([fs.existsSync(attemptBound), fs.existsSync(runBound)], [true, true]);
  const result = sweep({ chatNodeState: () => 'live', runState: (id) => id === 'run-1' ? 'active' : 'terminal', runAttemptState: () => 'terminal' });
  assert.equal(result.removed.run, 2);
  assert.deepEqual([fs.existsSync(attemptBound), fs.existsSync(runBound)], [false, false]);
});

test('an opened scope states its lifetime, which the sweep honors and an older build would derive alike', async () => {
  const ai: any = await loadPiAi();
  const core: any = await loadPiAgentCore();
  const model = ai.getModel('openai', 'gpt-4.1-mini');
  const open = async (id: string, deps: PiSessionDeps) => (await createPiSdkHarness(id, deps, core, {
    initialState: { systemPrompt: base.preamble, model, tools: [], messages: [], thinkingLevel: 'off' },
  })).dispose();
  const runDeps = { ...base, owner: runOwner('run-1', 'attempt-1') };
  await open('n-chat', base);
  await open('attempt-1', runDeps);
  // A later Attempt resuming the first one's transcript writes to that scope.
  await open('attempt-2', { ...base, owner: runOwner('run-1', 'attempt-2'), runScope: { attemptId: 'attempt-1', profileHash: 'profile-a' } });
  const chat = piSdkSessionDirectory('n-chat', base);
  const run = piSdkSessionDirectory('attempt-1', runDeps);
  assert.deepEqual(fs.readdirSync(piSdkSessionsRoot()).sort(), [chat, run].map((d) => path.basename(d)).sort());
  assert.deepEqual(storedIndex(chat).lifetime, { kind: 'chat', nodeId: 'n-chat' });
  assert.deepEqual(storedIndex(run).lifetime, { kind: 'run', runId: 'run-1' });
  // An older build reads ownerKind and runId: without the lifetime they give the same one.
  for (const directory of [chat, run]) {
    const { lifetime, ...older } = storedIndex(directory);
    fs.writeFileSync(path.join(directory, 'scope.json'), JSON.stringify(older));
    assert.deepEqual(readPiScopeIndex(directory)?.lifetime, lifetime);
    fs.writeFileSync(path.join(directory, 'scope.json'), JSON.stringify({ ...older, lifetime }));
  }
  // Both Attempts are over while the Run goes on: its scope stays, as does the live chat's.
  sweep({ chatNodeState: () => 'live', runState: () => 'active', runAttemptState: () => 'terminal' });
  assert.deepEqual([fs.existsSync(chat), fs.existsSync(run)], [true, true]);
  const result = sweep({ chatNodeState: () => 'gone', runState: () => 'terminal', runAttemptState: () => 'active' });
  assert.deepEqual([result.removed.chat, result.removed.run], [1, 1]);
  assert.deepEqual([fs.existsSync(chat), fs.existsSync(run)], [false, false]);
});

test('only the newest profileHash of an owner key is kept', () => {
  const old = makeScope('n-chat', { profileHash: 'profile-a' }, { ageMs: 5 * DAY });
  const middle = makeScope('n-chat', { profileHash: 'profile-b' }, { ageMs: 3 * DAY });
  const newest = makeScope('n-chat', { profileHash: 'profile-c' }, { ageMs: 1 * DAY });
  const otherWorkspace = makeScope('n-chat', { profileHash: 'profile-a', workspaceId: 'ws-2' }, { ageMs: 9 * DAY });
  const otherChat = makeScope('n-other', { profileHash: 'profile-a' }, { ageMs: 9 * DAY });
  const result = sweep();
  assert.equal(result.removed.superseded, 2);
  assert.deepEqual([old, middle, newest, otherWorkspace, otherChat].map((d) => fs.existsSync(d)), [false, false, true, true, true]);
});

test('a superseded scope that is held stays, and does not displace the newest', () => {
  const old = makeScope('n-chat', { profileHash: 'profile-a' }, { ageMs: 5 * DAY });
  const newest = makeScope('n-chat', { profileHash: 'profile-b' }, { ageMs: 1 * DAY });
  sweep({ isHeld: () => true });
  assert.deepEqual([fs.existsSync(old), fs.existsSync(newest)], [true, true]);
});

test('a scope with no index is removed only after the legacy TTL', () => {
  const recent = makeScope('n-recent', {}, { indexed: false, ageMs: 89 * DAY });
  const stale = makeScope('n-stale', {}, { indexed: false, ageMs: 91 * DAY });
  // Even a state of `gone` cannot name a scope that has no index.
  const result = sweep({ chatNodeState: () => 'gone' });
  assert.equal(result.removed.legacy, 1);
  assert.deepEqual([fs.existsSync(recent), fs.existsSync(stale)], [true, false]);
});

test('the sweep reads only real directories named like a scope id', () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-pi-outside-'));
  fs.writeFileSync(path.join(outside, 'precious'), 'x');
  const root = piSdkSessionsRoot();
  fs.mkdirSync(root, { recursive: true });
  const link = path.join(root, 'a'.repeat(64));
  fs.symlinkSync(outside, link);
  const stray = path.join(root, 'not-a-scope');
  fs.mkdirSync(stray);
  age(stray, 200 * DAY);
  const result = sweep({ now: Date.now() + 400 * DAY });
  assert.equal(result.scanned, 0);
  assert.equal(fs.existsSync(path.join(outside, 'precious')), true);
  assert.equal(fs.existsSync(stray), true);
  fs.rmSync(outside, { recursive: true, force: true });
});

function configureDeps(nodes: Map<string, { id: string; workspace_id: string | null }>, nativeStorage?: any) {
  configureRuntimeDeps({
    dataDir,
    historyStore: {
      getNode: (id: string) => nodes.get(id) ?? null, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null,
    } as any,
    agentConfig: {
      getAgentConfig: () => ({ runtime: 'pi', provider: 'test', modelByRuntime: {}, reasoningByRuntime: {} }),
      resolveModel: () => '', resolveReasoning: () => undefined,
    } as any,
    nativeStorage,
  });
}

test('releaseSession removes no scope: a Run\'s stays for its next Attempt, a chat\'s for its next open', async (t) => {
  configureDeps(new Map());
  const runtime = new PiRuntime(base.bridge);
  t.after(async () => { await runtime.shutdown(); clearAllSessions(); __resetRuntimeDeps(); });
  const owner = runOwner('run-1', 'attempt-1');
  const deps = { ...base, owner };
  await runtime.newSession({ sessionId: 'attempt-1', owner, cwd: dataDir, workspaceId: 'ws-1', ownerUserId: 'user-1', profileHash: 'profile-a' });
  await runtime.newSession({ sessionId: 'n-chat', cwd: dataDir, workspaceId: 'ws-1', ownerUserId: 'user-1', profileHash: 'profile-a' });
  // The harness opens its scope with the first turn; stand in for it.
  const runScope = makeScope('attempt-1', { owner });
  const chatScope = makeScope('n-chat');
  assert.equal(runScope, piSdkSessionDirectory('attempt-1', deps));
  await runtime.releaseSession('n-chat');
  await runtime.releaseSession('attempt-1');
  assert.deepEqual([fs.existsSync(chatScope), fs.existsSync(runScope)], [true, true]);
});

test('discardNativeSession removes a purged node\'s scope, found through its index', async (t) => {
  const nodes = new Map<string, { id: string; workspace_id: string | null }>();
  configureDeps(nodes);
  const runtime = new PiRuntime(base.bridge);
  t.after(async () => { await runtime.shutdown(); clearAllSessions(); __resetRuntimeDeps(); });
  const scope = makeScope('n-purged', { profileHash: 'profile-x', workspaceId: 'ws-gone' });
  const neighbour = makeScope('n-neighbour', { workspaceId: 'ws-gone' });
  const otherUser = makeScope('n-purged', { ownerUserId: 'user-2', workspaceId: 'ws-gone' });
  // The node row is purged (getNode skips it): the index names the workspace and profile.
  const input = { sessionId: 'n-purged', owner: chatOwner('n-purged'), nativeSessionId: null, cwd: dataDir, profileHash: 'profile-a', ownerUserId: 'user-1' };
  assert.equal(await runtime.discardNativeSession(input), 'discarded');
  assert.equal(fs.existsSync(scope), false);
  assert.equal(fs.existsSync(neighbour), true);
  assert.equal(fs.existsSync(otherUser), true, 'another user\'s scope of the same id stays');
  assert.equal(await runtime.discardNativeSession(input), 'absent');
});

test('PiRuntime.sweepNativeStorage asks the host and skips its own sessions', async (t) => {
  configureDeps(new Map(), {
    chatNodeState: (id: string) => id === 'n-held' || id === 'n-trashed' ? 'live' : 'gone',
    runAttemptState: () => 'active',
    runState: (id: string) => id === 'run-live' ? 'active' : 'terminal',
  });
  const runtime = new PiRuntime(base.bridge);
  t.after(async () => { await runtime.shutdown(); clearAllSessions(); __resetRuntimeDeps(); });
  await runtime.newSession({ sessionId: 'n-held', cwd: dataDir, workspaceId: 'ws-1', ownerUserId: 'user-1', profileHash: 'profile-a' });
  const held = makeScope('n-held');
  const trashed = makeScope('n-trashed');
  const purged = makeScope('n-purged');
  const run = makeScope('attempt-1', { owner: runOwner('run-1', 'attempt-1') });
  // A terminal Attempt of a Run that goes on: its scope may be resumed.
  const resumable = makeScope('attempt-2', { owner: runOwner('run-live', 'attempt-2') });
  const result = await runtime.sweepNativeStorage();
  assert.equal(result.removed.chat, 1);
  assert.equal(result.removed.run, 1);
  assert.deepEqual([held, trashed, purged, run, resumable].map((d) => fs.existsSync(d)), [true, true, false, false, true]);
});

test('without host lookups the sweep removes no chat or Run scope', async (t) => {
  configureDeps(new Map());
  const runtime = new PiRuntime(base.bridge);
  t.after(() => { __resetRuntimeDeps(); });
  const chat = makeScope('n-chat');
  const run = makeScope('attempt-1', { owner: runOwner('run-1', 'attempt-1') });
  await runtime.sweepNativeStorage();
  assert.deepEqual([fs.existsSync(chat), fs.existsSync(run)], [true, true]);
});

test('the host lookups: a trashed node is live, a purged or missing one gone; a finished Attempt or Run is terminal', () => {
  closeDb(); initDb();
  try {
    const db = getDb();
    db.prepare('INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES (?, ?, ?, 1, 1)').run('ws-a', 'A', 'owner-a');
    for (const id of ['n-live', 'n-trashed', 'n-purged']) {
      saveNode({ id, workspace_id: 'ws-a', tree_id: null, parent_node_id: null, kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
    }
    db.prepare('UPDATE nodes SET deleted_at = 5 WHERE id = ?').run('n-trashed');
    db.prepare('UPDATE nodes SET deleted_at = 5, purged_at = 6 WHERE id = ?').run('n-purged');
    assert.deepEqual(['n-live', 'n-trashed', 'n-purged', 'n-missing'].map(getNodeLiveness), ['live', 'live', 'gone', 'gone']);

    const runs = new AgentRunsRepository();
    const profile = { version: 1 as const, runtimeId: 'pi' };
    const run = runs.createRun({
      operationId: 'op-1', ownerUserId: 'owner-a', workspaceId: 'ws-a', definitionId: null, definitionRevision: null,
      effectiveDefinition: { version: 1, name: 'R', description: 'Researches', instructions: 'Research', runtimeProfile: profile, fallbackChain: [],
        capabilitySnapshot: { version: 1, entries: [] },
        permissionPolicy: { version: 1, preset: 'research', categories: {}, maxDelegationDepth: 1, maxConcurrentRuns: 2, maxWallTimeMs: 60_000, maxAttempts: 2 },
        contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true, allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 1000 } },
      invocationMode: 'manual', completionMode: 'detach', parentRunId: null, parentAttemptId: null, parentNodeId: null,
      parentTurnId: null, parentMessageId: null, parentToolCallId: null, task: 't',
      contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 }, expectedResult: null,
      executionEnvironment: { version: 1, kind: 'shared_workspace', cwd: '/tmp/ws-a', sourceWorkspaceId: 'ws-a', snapshotHash: 'a'.repeat(64), createdAt: 1 },
      expiresAt: null, initialEvent: { type: 'run_status_changed', payload: { version: 1, from: null, to: 'queued' } },
    } as any);
    const attempt = runs.createAttempt({ operationId: 'att-1', ownerUserId: 'owner-a', runId: run.id, profileIndex: 0, runtimeProfile: profile, recoveryEnvelope: null });
    assert.equal(runs.getAttemptState(attempt.id), 'active');
    db.prepare("UPDATE agent_run_attempts SET status = 'failed', completed_at = 9 WHERE id = ?").run(attempt.id);
    assert.equal(runs.getAttemptState(attempt.id), 'terminal');
    assert.equal(runs.getAttemptState('attempt-missing'), 'gone');
    assert.equal(runs.getRunState(run.id), 'active');
    db.prepare("UPDATE agent_runs SET status = 'failed', completed_at = 9 WHERE id = ?").run(run.id);
    assert.equal(runs.getRunState(run.id), 'terminal');
    assert.equal(runs.getRunState('run-missing'), 'gone');
  } finally { closeDb(); }
});
