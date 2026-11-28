/**
 * ChatHub.isFree / whenFree: a chat is free when nothing holds it and
 * nothing is queued on it, including a person's turn claiming it before its
 * begin commits. whenFree resolves on the chat's release signals, never by
 * polling and never from an onTurnFinalized listener, and leaves no listener
 * behind. A force-finished turn, a person's or a requested one, releases
 * the chat and the requested turns, runtime self-turns and posts queued
 * behind it. A requested turn waits for an idle compaction, also one begun
 * while its begin commits; a second start of one turn id never runs it
 * again, and ensureParentSession reports a chat that is not free as
 * ParentSessionBusyError.
 */
// Isolate configuration before importing runtime modules (the chatManager guard tests open a database).
import { isolatedIntegrationDataDir, resetIntegrationConfig } from './isolatedIntegrationEnvironment';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { DurableTurnSnapshot } from 'michi-shared';
import { ChatHub, chatHub, type StartedRequestedSelfTurn } from '../src/agents/chatHub';
import { ParentSessionBusyError } from '../src/agents/requestedTurnStart';
import { registerRuntime } from '../src/agents/registry';
import { clearAllSessions, dropSession } from '../src/agents/sessionRegistry';
import type { AgentRuntime, AgentSession, NewAgentSessionOptions } from '../src/agents/types';
import type { NormalizedEvent } from '../src/services/chatEvents';
import { ChatManager } from '../src/services/chatManager';
import { closeDb, getDb, initDb } from '../src/services/db';
import { getNode, updateNodeResumeBinding } from '../src/services/dbRepository';
import { loadAgentConfig } from '../src/services/agentConfig';
import { NativeResumeFailedError } from '../src/services/nativeResume';
import { CANCEL_TIMEOUT_MS } from '../src/config/constants';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/core/descriptors';
import { chatOwner } from './helpers/owners';

type DurableTurnIdentity = NonNullable<ReturnType<NonNullable<NonNullable<ConstructorParameters<typeof ChatHub>[0]>['lookupDurableTurn']>>>;

const CHAT = 'chat';

const macrotask = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Waits on macrotasks only, so it also runs while a test mocks setTimeout. */
async function until(condition: () => boolean, what: string, turns = 20_000): Promise<void> {
  for (let i = 0; i < turns; i++) {
    if (condition()) return;
    await macrotask();
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** A promise's outcome, readable without awaiting it. */
function track<T>(promise: Promise<T>): { readonly settled: boolean; readonly value: T | undefined } {
  const state = { settled: false, value: undefined as T | undefined };
  void promise.then((value) => { state.settled = true; state.value = value; });
  return state;
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** A session whose turns for the held texts run until released, and whose `stuck` texts never return. */
function scriptedSession(id = CHAT) {
  const sent: string[] = [];
  const held = new Set<string>();
  const stuck = new Set<string>();
  const releases = new Map<string, () => void>();
  const session: AgentSession = {
    id,
    runtimeId: 'kiro',
    getHistory: () => [],
    getPendingAssistant: () => undefined,
    cancel: () => {},
    send: (text) => (async function* (): AsyncIterableIterator<NormalizedEvent> {
      sent.push(text);
      if (stuck.has(text)) await new Promise<void>(() => {});
      if (held.has(text)) await new Promise<void>((resolve) => releases.set(text, resolve));
      yield { kind: 'chunk', text: `reply to ${text}` };
      yield { kind: 'turn_end', stopReason: 'end_turn' };
    })(),
  };
  return {
    session,
    sent,
    hold: (text: string) => { held.add(text); },
    stick: (text: string) => { stuck.add(text); },
    release: async (text: string) => {
      await until(() => releases.has(text), `${text} to be sent`);
      releases.get(text)!();
    },
  };
}

/**
 * A hub whose turns table is a map: begin inserts once (as the real begin
 * does), finalize sets the status. `assistant` makes every chat an assistant
 * conversation, which postSelfMessage needs.
 */
function testHub(opts: { begin?: (snapshot: DurableTurnSnapshot) => void | Promise<void>; assistant?: boolean } = {}) {
  const durable = new Map<string, DurableTurnIdentity>();
  const hub = new ChatHub({
    retentionMs: 1_000,
    workspaceIdForNode: () => 'ws-test',
    lookupDurableTurn: (turnId) => durable.get(turnId) ?? null,
    pageManifestBuilder: () => '',
    ...(opts.assistant ? { isAssistantNode: () => true, assistantPurposeOf: () => '', recordUntrustedSource: () => {} } : {}),
    persistence: {
      begin: async (snapshot) => {
        await opts.begin?.(snapshot);
        if (!durable.has(snapshot.turnId)) {
          durable.set(snapshot.turnId, {
            turnId: snapshot.turnId, nodeId: snapshot.nodeId, assistantId: snapshot.assistantMessage.id, status: 'active',
          });
        }
      },
      checkpoint: () => {},
      finalize: (snapshot) => {
        const row = durable.get(snapshot.turnId);
        if (row) durable.set(snapshot.turnId, { ...row, status: snapshot.status });
      },
      beginAndFinalize: (snapshot) => {
        if (durable.has(snapshot.turnId)) return 'existing';
        durable.set(snapshot.turnId, {
          turnId: snapshot.turnId, nodeId: snapshot.nodeId, assistantId: snapshot.assistantMessage.id, status: 'completed',
        });
        return 'posted';
      },
    },
  });
  return { hub, durable };
}

function requested(hub: ChatHub, session: AgentSession, turnId: string, text: string, chatId = CHAT): Promise<StartedRequestedSelfTurn> {
  return hub.startRequestedSelfTurn({ chatId, nodeId: chatId, turnId, text, session });
}

const freeWaiterCount = (hub: ChatHub, chatId = CHAT): number => (hub as any).freeWaiters.get(chatId)?.size ?? 0;

describe('ChatHub.whenFree', () => {
  it('resolves at once when the chat is free', async () => {
    const { hub } = testHub();
    assert.equal(hub.isFree(CHAT), true);
    assert.equal(await hub.whenFree(CHAT), 'free');
    assert.equal((hub as any).freeWaiters.size, 0);
  });

  it("waits through a person's begin window, while isBusy is still false", async () => {
    const gate = deferred();
    const { hub } = testHub({ begin: (snapshot) => (snapshot.turnId === 'person-1' ? gate.promise : undefined) });
    const runtime = scriptedSession();
    const starting = hub.startTurn({ chatId: CHAT, nodeId: CHAT, turnId: 'person-1', text: 'person', session: runtime.session, humanOrigin: true });
    assert.equal(hub.isBusy(CHAT), false, 'the begin has not committed');
    assert.equal(hub.isFree(CHAT), false, 'the person turn claims the chat');

    const free = track(hub.whenFree(CHAT));
    for (let i = 0; i < 5; i++) await macrotask();
    assert.equal(free.settled, false);

    gate.resolve();
    await (await starting).done;
    await until(() => free.settled, 'whenFree');
    assert.equal(free.value, 'free');
    assert.equal(hub.isFree(CHAT), true);
  });

  it('waits for a queued requested turn and resolves a macrotask after its release', async () => {
    const { hub } = testHub();
    const runtime = scriptedSession();
    runtime.hold('wake');
    const started = await requested(hub, runtime.session, 'wake-1', 'wake');
    const free = track(hub.whenFree(CHAT));
    for (let i = 0; i < 5; i++) await macrotask();
    assert.equal(free.settled, false);

    await runtime.release('wake');
    await started.done;
    assert.equal(free.settled, false, 'not in the microtasks that resolve done');
    await until(() => free.settled, 'whenFree');
    assert.equal(free.value, 'free');
    assert.equal(hub.isFree(CHAT), true);
  });

  it('waits for an idle compaction', async () => {
    const { hub } = testHub();
    const runtime = scriptedSession();
    const compacting = deferred();
    runtime.session.compact = async () => { await compacting.promise; return { started: true }; };
    const compaction = hub.compact(CHAT, undefined, runtime.session);
    assert.equal(hub.isFree(CHAT), false);
    const free = track(hub.whenFree(CHAT));
    for (let i = 0; i < 5; i++) await macrotask();
    assert.equal(free.settled, false);

    compacting.resolve();
    await compaction;
    await until(() => free.settled, 'whenFree');
    assert.equal(free.value, 'free');
  });

  it("resolves 'aborted' and 'shutdown', and removes its listeners", async () => {
    const { hub } = testHub();
    const runtime = scriptedSession();
    runtime.hold('wake');
    const started = await requested(hub, runtime.session, 'wake-1', 'wake');

    const controller = new AbortController();
    const aborted = hub.whenFree(CHAT, controller.signal);
    await macrotask();
    assert.equal(getEventListeners(controller.signal, 'abort').length, 1);
    controller.abort();
    assert.equal(await aborted, 'aborted');
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    assert.equal(await hub.whenFree(CHAT, controller.signal), 'aborted', 'an aborted signal answers at once');

    const stopping = hub.whenFree(CHAT);
    await macrotask();
    hub.prepareForShutdown();
    assert.equal(await stopping, 'shutdown');
    assert.equal(await hub.whenFree('another-chat'), 'shutdown', 'after prepareForShutdown, even a free chat');
    assert.equal((hub as any).freeWaiters.size, 0);
    assert.equal((hub as any).shutdownWaiters.size, 0);

    await runtime.release('wake');
    await started.done;
  });

  it('never resolves from inside an onTurnFinalized listener', async (t) => {
    const { hub } = testHub();
    const runtime = scriptedSession();
    runtime.hold('wake');
    const notes = t.mock.method(hub as any, 'noteMaybeFree');
    const started = await requested(hub, runtime.session, 'wake-1', 'wake');
    const free = track(hub.whenFree(CHAT));
    await macrotask();
    const seen: Array<{ settled: boolean; isFree: boolean; notes: number }> = [];
    hub.onTurnFinalized(() => { seen.push({ settled: free.settled, isFree: hub.isFree(CHAT), notes: notes.mock.callCount() }); });

    await runtime.release('wake');
    await started.done;
    await until(() => free.settled, 'whenFree');
    assert.deepEqual(seen, [{ settled: false, isFree: false, notes: 0 }], 'finalization signals no release');
    assert.ok(notes.mock.callCount() > 0, 'the release sites after it do');
  });

  it('keeps at most one listener on its signal across 30 releases, and none once it returns', async () => {
    const { hub } = testHub();
    const runtime = scriptedSession();
    const turns: Array<Promise<StartedRequestedSelfTurn>> = [];
    for (let i = 0; i < 30; i++) {
      runtime.hold(`wake ${i}`);
      turns.push(requested(hub, runtime.session, `wake-${i}`, `wake ${i}`));
    }
    const controller = new AbortController();
    const free = track(hub.whenFree(CHAT, controller.signal));
    for (let i = 0; i < 30; i++) {
      await runtime.release(`wake ${i}`);
      await (await turns[i]).done;
      await macrotask();
      assert.ok(getEventListeners(controller.signal, 'abort').length <= 1, `release ${i}: one abort listener at most`);
      assert.ok(freeWaiterCount(hub) <= 1, `release ${i}: one release signal at most`);
    }
    await until(() => free.settled, 'whenFree');
    assert.equal(free.value, 'free');
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    assert.equal((hub as any).freeWaiters.size, 0);
    assert.equal((hub as any).shutdownWaiters.size, 0);

    // Thirty calls that each return leave nothing behind either.
    for (let i = 0; i < 30; i++) assert.equal(await hub.whenFree(CHAT, controller.signal), 'free');
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    assert.equal((hub as any).freeWaiters.size, 0);
  });
});

describe('ChatHub force-finish releases the chat', () => {
  it('lets whenFree resolve, a later wake run and a later person send in once a stuck turn is force-finished', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { hub } = testHub();
    const runtime = scriptedSession();
    runtime.stick('stuck');
    const person = await hub.startTurn({ chatId: CHAT, nodeId: CHAT, turnId: 'person-stuck', text: 'stuck', session: runtime.session, humanOrigin: true });
    await until(() => runtime.sent.includes('stuck'), 'the stuck turn to be sent');
    const free = track(hub.whenFree(CHAT));

    hub.cancel(CHAT, person.turnId);
    t.mock.timers.tick(CANCEL_TIMEOUT_MS);
    await until(() => !hub.isActive(CHAT) && !hub.isOwnerTurnActive(CHAT), 'the force-finish');
    await until(() => free.settled, 'whenFree after the force-finish');
    assert.equal(free.value, 'free');
    assert.equal(hub.isFree(CHAT), true);

    // A wake on the live fast path runs; its queue does not wait for the stuck turn's promise.
    const wake = await requested(hub, runtime.session, 'wake-1', 'wake');
    await wake.done;
    assert.deepEqual(runtime.sent, ['stuck', 'wake']);

    assert.equal(await hub.whenFree(CHAT), 'free');
    assert.equal(hub.refusesPersonTurn(CHAT), false, 'a person send is admitted, not answered 409');
    const next = await hub.startTurn({ chatId: CHAT, nodeId: CHAT, turnId: 'person-2', text: 'person', session: runtime.session, humanOrigin: true });
    await next.done;
    assert.deepEqual(runtime.sent, ['stuck', 'wake', 'person']);
  });

  it('lets a wake queued behind the stuck turn run once it is force-finished', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { hub } = testHub();
    const runtime = scriptedSession();
    runtime.stick('stuck');
    const person = await hub.startTurn({ chatId: CHAT, nodeId: CHAT, turnId: 'person-stuck', text: 'stuck', session: runtime.session, humanOrigin: true });
    const wake = requested(hub, runtime.session, 'wake-1', 'wake');
    for (let i = 0; i < 5; i++) await macrotask();
    assert.deepEqual(runtime.sent, ['stuck'], 'the wake waits for the person turn');
    assert.equal(hub.refusesPersonTurn(CHAT), true);

    hub.cancel(CHAT, person.turnId);
    t.mock.timers.tick(CANCEL_TIMEOUT_MS);
    await (await wake).done;
    assert.deepEqual(runtime.sent, ['stuck', 'wake']);
    await until(() => hub.isFree(CHAT), 'the queue to be released');
    assert.equal(hub.refusesPersonTurn(CHAT), false, 'the queued wake no longer makes every person send 409');
  });

  it('lets a runtime self-turn queued behind the stuck turn run once it is force-finished', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { hub } = testHub();
    const runtime = scriptedSession();
    runtime.stick('stuck');
    const person = await hub.startTurn({ chatId: CHAT, nodeId: CHAT, turnId: 'person-stuck', text: 'stuck', session: runtime.session, humanOrigin: true });
    let ran = false;
    hub.startSelfTurn({
      chatId: CHAT, nodeId: CHAT,
      events: (async function* (): AsyncIterableIterator<NormalizedEvent> {
        ran = true;
        yield { kind: 'chunk', text: 'on its own' };
        yield { kind: 'turn_end', stopReason: 'end_turn' };
      })(),
    });
    for (let i = 0; i < 5; i++) await macrotask();
    assert.equal(ran, false, 'the self-turn waits for the person turn');

    hub.cancel(CHAT, person.turnId);
    t.mock.timers.tick(CANCEL_TIMEOUT_MS);
    await until(() => ran && hub.isFree(CHAT), 'the self-turn to run and its queue to be released');
    assert.equal(hub.refusesPersonTurn(CHAT), false);
  });

  it('lets a post queued behind the stuck turn commit once it is force-finished', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { hub, durable } = testHub({ assistant: true });
    const runtime = scriptedSession();
    runtime.stick('stuck');
    const person = await hub.startTurn({ chatId: CHAT, nodeId: CHAT, turnId: 'person-stuck', text: 'stuck', session: runtime.session, humanOrigin: true });
    const post = track(hub.postSelfMessage({ chatId: CHAT, nodeId: CHAT, turnId: 'mna-1', text: 'A note.' }));
    for (let i = 0; i < 5; i++) await macrotask();
    assert.equal(post.settled, false, 'the post waits for the person turn');

    hub.cancel(CHAT, person.turnId);
    t.mock.timers.tick(CANCEL_TIMEOUT_MS);
    await until(() => post.settled, 'the post');
    assert.equal(post.value, 'posted');
    assert.equal(durable.get('mna-1')?.status, 'completed');
    await until(() => hub.isFree(CHAT), 'the queue to be released');
    assert.equal(hub.refusesPersonTurn(CHAT), false);
  });

  it('lets a stuck requested turn go: once force-finished, the chat is free, the next wake runs and a person send is admitted', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { hub } = testHub();
    const runtime = scriptedSession();
    runtime.stick('stuck wake');
    await requested(hub, runtime.session, 'wake-stuck', 'stuck wake');
    await until(() => runtime.sent.includes('stuck wake'), 'the stuck wake to be sent');
    const next = requested(hub, runtime.session, 'wake-2', 'wake');
    const free = track(hub.whenFree(CHAT));
    for (let i = 0; i < 5; i++) await macrotask();
    assert.deepEqual(runtime.sent, ['stuck wake'], 'the next wake waits for the stuck one');
    assert.equal(hub.refusesPersonTurn(CHAT), true);

    hub.cancel(CHAT, 'wake-stuck');
    t.mock.timers.tick(CANCEL_TIMEOUT_MS);
    await (await next).done;
    assert.deepEqual(runtime.sent, ['stuck wake', 'wake']);
    await until(() => free.settled, 'whenFree after the force-finish');
    assert.equal(free.value, 'free');
    assert.equal(hub.isFree(CHAT), true);
    assert.equal(hub.refusesPersonTurn(CHAT), false, 'a person send is admitted, not answered 409');
    const person = await hub.startTurn({ chatId: CHAT, nodeId: CHAT, turnId: 'person-2', text: 'person', session: runtime.session, humanOrigin: true });
    await person.done;
    assert.deepEqual(runtime.sent, ['stuck wake', 'wake', 'person']);
  });
});

describe('ChatHub requested turns', () => {
  it('does not prompt a compacting session: a requested turn started during an idle compaction waits for it', async () => {
    const { hub } = testHub();
    const runtime = scriptedSession();
    const compacting = deferred();
    runtime.session.compact = async () => { await compacting.promise; return { started: true }; };
    const compaction = hub.compact(CHAT, undefined, runtime.session);
    const wake = track(requested(hub, runtime.session, 'wake-1', 'wake'));
    for (let i = 0; i < 10; i++) await macrotask();
    assert.deepEqual(runtime.sent, [], 'no send while the compaction runs');
    assert.equal(wake.settled, false);

    compacting.resolve();
    await compaction;
    await until(() => wake.settled, 'the wake to begin');
    await wake.value!.done;
    assert.deepEqual(runtime.sent, ['wake']);
  });

  it("does not prompt a session whose idle compaction began while the turn's begin committed", async () => {
    const gate = deferred();
    let beginning = false;
    const { hub } = testHub({ begin: (snapshot) => {
      if (snapshot.turnId !== 'wake-1') return undefined;
      beginning = true;
      return gate.promise;
    } });
    const runtime = scriptedSession();
    const compacting = deferred();
    runtime.session.compact = async () => { await compacting.promise; return { started: true }; };
    const wake = track(requested(hub, runtime.session, 'wake-1', 'wake'));
    await until(() => beginning, 'the begin to start');
    const compaction = hub.compact(CHAT, undefined, runtime.session);
    assert.equal((hub as any).idleCompactions.has(CHAT), true, 'the chat had no active session yet: an idle compaction');

    gate.resolve();
    await until(() => wake.settled, 'the wake to begin');
    for (let i = 0; i < 10; i++) await macrotask();
    assert.deepEqual(runtime.sent, [], 'no send while the compaction runs');

    compacting.resolve();
    await compaction;
    await wake.value!.done;
    assert.deepEqual(runtime.sent, ['wake']);
  });

  it('runs one turn for two concurrent starts of one id; the second is existing', async () => {
    const { hub, durable } = testHub();
    const runtime = scriptedSession();
    const first = requested(hub, runtime.session, 'wake-1', 'wake');
    const second = requested(hub, runtime.session, 'wake-1', 'wake');
    const [a, b] = [await first, await second];
    await a.done;
    await b.done;
    assert.deepEqual(runtime.sent, ['wake'], 'one session.send');
    assert.equal(a.existing, false);
    assert.equal(b.existing, true);
    assert.equal(b.turnId, 'wake-1');
    assert.equal(b.assistantId, a.assistantId);
    assert.equal(durable.get('wake-1')?.status, 'completed');
  });
});

describe('ensureParentSession on a chat that is not free', () => {
  let directory: string;
  let manager: ChatManager;
  let loads = 0;

  before(() => {
    directory = fs.mkdtempSync(path.join(isolatedIntegrationDataDir, 'when-free-'));
    process.env.MICHI_DATA_DIR = directory;
    resetIntegrationConfig();
    closeDb(); initDb(); clearAllSessions(); loadAgentConfig();
    getDb().prepare("INSERT INTO workspaces (id,name,cwd,created_at,updated_at) VALUES ('ws','Workspace',?,1,1)").run(directory);
    getDb().prepare("INSERT INTO nodes (id,workspace_id,kind,status,created_at) VALUES ('parent','ws','chat','idle',1)").run();
    updateNodeResumeBinding('parent', { runtime_id: 'codex', acp_session_id: 'native-parent', model_id: 'test-model' });
    const session = (opts: NewAgentSessionOptions): AgentSession => ({
      id: opts.sessionId!, nativeSessionId: `native-${opts.sessionId}`, runtimeId: 'codex', currentModelId: 'test-model',
      owner: chatOwner(opts.sessionId!), getHistory: () => [], getPendingAssistant: () => undefined, cancel() {},
      async *send() { yield { kind: 'turn_end', stopReason: 'end_turn' }; },
    });
    const runtime: AgentRuntime = {
      descriptor: UNKNOWN_RUNTIME_DESCRIPTOR,
      id: 'codex', label: 'Test Codex', capabilities: {
        modes: false, permissions: false, models: false, providerModels: false, reasoning: false,
        supportedReasoningLevels: [], apiKeys: false, warmSessions: false, saveContext: false,
        spawnBranches: true, nativeResume: true,
      },
      async warm() {}, async shutdown() {}, async releaseSession(id) { dropSession(id); },
      async newSession(opts) { return session(opts); },
      async loadSession(opts) { loads++; return session(opts); },
    };
    registerRuntime(runtime);
    manager = new ChatManager(undefined, directory);
  });

  after(() => {
    clearAllSessions(); closeDb();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  /** ensureParentSession consults the process hub: let it see the test hub's view of the chat. */
  async function assertBusy(t: { mock: { method: (...args: any[]) => unknown } }, hub: ChatHub): Promise<void> {
    t.mock.method(chatHub, 'isFree', (chatId: string) => hub.isFree(chatId));
    const before = loads;
    await assert.rejects(manager.ensureParentSession({ ownerUserId: 'local-user', workspaceId: 'ws', nodeId: 'parent' }), (error: unknown) => {
      assert.ok(error instanceof ParentSessionBusyError);
      assert.ok(error instanceof NativeResumeFailedError, 'routes still answer it as a failed restore');
      assert.equal((error.cause as Error).message, 'Cannot reload an active parent turn');
      return true;
    });
    assert.equal(loads, before, 'nothing is reloaded');
    assert.equal(getNode('parent')!.acp_session_id, 'native-parent');
  }

  it("throws ParentSessionBusyError during a person's begin window", async (t) => {
    const gate = deferred();
    const { hub } = testHub({ begin: () => gate.promise });
    const runtime = scriptedSession('parent');
    const starting = hub.startTurn({ chatId: 'parent', nodeId: 'parent', turnId: 'person-1', text: 'person', session: runtime.session, humanOrigin: true });
    assert.equal(hub.holdsSession('parent'), false, 'the old guard would have reloaded here');
    assert.equal(hub.isFree('parent'), false);
    await assertBusy(t, hub);
    gate.resolve();
    await (await starting).done;
  });

  it('throws ParentSessionBusyError while a self-turn is queued', async (t) => {
    const gate = deferred();
    const { hub } = testHub({ begin: () => gate.promise });
    const runtime = scriptedSession('parent');
    const wake = requested(hub, runtime.session, 'wake-1', 'wake', 'parent');
    await macrotask();
    assert.equal(hub.holdsSession('parent'), false, 'the old guard would have reloaded here');
    assert.equal(hub.isFree('parent'), false);
    await assertBusy(t, hub);
    gate.resolve();
    await (await wake).done;
  });
});
