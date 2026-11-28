/**
 * People first (ChatHub.notePersonWaiting / yieldToPeople): when several
 * threads message one thread, each message is its own queued requested
 * turn. A person's send that was refused as busy (POST /message answered 409
 * turn_active, and the client retries the same request and turn id) goes
 * next once the turn running now ends, ahead of the queued agent turns that
 * have not begun. The running turn is never interrupted, the agent turns
 * keep their order, a stopped send releases its place without cancelling
 * anything, and a queued turn already committed before a restart keeps its
 * place and identity.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ChatHub, type StartedRequestedSelfTurn, type StartedTurn, type TurnFinalizedEvent } from '../src/agents/chatHub';
import type { AgentSession } from '../src/agents/types';
import type { NormalizedEvent } from '../src/services/chatEvents';
import type { DurableTurnSnapshot } from 'michi-shared';

type DurableTurnIdentity = NonNullable<ReturnType<NonNullable<NonNullable<ConstructorParameters<typeof ChatHub>[0]>['lookupDurableTurn']>>>;

const CHAT = 'target';

/** A session whose turns for the held texts run until released. */
function scriptedSession() {
  const sent: string[] = [];
  const held = new Set<string>();
  const releases = new Map<string, () => void>();
  const cancels: string[] = [];
  const session: AgentSession = {
    id: CHAT,
    runtimeId: 'kiro',
    getHistory: () => [],
    getPendingAssistant: () => undefined,
    cancel: () => { cancels.push(sent[sent.length - 1] ?? ''); },
    send: (text) => (async function* (): AsyncIterableIterator<NormalizedEvent> {
      sent.push(text);
      if (held.has(text)) await new Promise<void>((resolve) => releases.set(text, resolve));
      yield { kind: 'chunk', text: `reply to ${text}` };
      yield { kind: 'turn_end', stopReason: 'end_turn' };
    })(),
  };
  return {
    session,
    sent,
    cancels,
    hold: (text: string) => { held.add(text); },
    release: async (text: string) => {
      await until(() => releases.has(text), `${text} to be sent`);
      releases.get(text)!();
    },
  };
}

function personFirstHub(opts: {
  begins: DurableTurnSnapshot[];
  personWaitMs?: number;
  lookupDurableTurn?: (turnId: string) => DurableTurnIdentity | null;
  onBegin?: (snapshot: DurableTurnSnapshot) => void;
}): ChatHub {
  return new ChatHub({
    retentionMs: 1_000,
    workspaceIdForNode: () => 'ws-test',
    lookupDurableTurn: opts.lookupDurableTurn ?? (() => null),
    pageManifestBuilder: () => '',
    personWaitMs: opts.personWaitMs ?? 60_000,
    persistence: {
      begin: (snapshot) => { opts.begins.push(snapshot); opts.onBegin?.(snapshot); },
      checkpoint: () => {},
      finalize: () => {},
    },
  });
}

async function until(condition: () => boolean, what: string, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

/** POST /message as the route answers it: 409 turn_active (null) and a kept place, or the started turn. */
async function personSend(hub: ChatHub, session: AgentSession, turnId: string, text: string): Promise<StartedTurn | null> {
  if (hub.refusesPersonTurn(CHAT)) {
    hub.notePersonWaiting(CHAT, turnId);
    return null;
  }
  return hub.startTurn({ chatId: CHAT, nodeId: CHAT, turnId, text, displayText: text, session, humanOrigin: true });
}

/** The client's silent retry loop for a 409 turn_active: the same request and turn id until it starts. */
async function personSendRetrying(hub: ChatHub, session: AgentSession, turnId: string, text: string): Promise<StartedTurn> {
  for (;;) {
    const started = await personSend(hub, session, turnId, text);
    if (started) return started;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

function threadMessage(hub: ChatHub, session: AgentSession, turnId: string, text: string): Promise<StartedRequestedSelfTurn> {
  return hub.startRequestedSelfTurn({
    chatId: CHAT, nodeId: CHAT, turnId, text, displayText: text, session,
    userMetadata: { threadMessage: { fromNodeId: `from-${turnId}`, fromTitle: `Thread ${turnId}`, hop: 1 } },
  });
}

describe('ChatHub people first', () => {
  // A queue held for a place that lapses waits on yieldToPeople's unref'd
  // timer alone: without a live handle the runner finds the event loop empty
  // and cancels the rest of the file.
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  before(() => { keepAlive = setInterval(() => {}, 1_000); });
  after(() => clearInterval(keepAlive));

  it('holds the queue for messages a person queued in a window before the window sends them', async () => {
    const begins: DurableTurnSnapshot[] = [];
    const hub = personFirstHub({ begins });
    const runtime = scriptedSession();
    runtime.hold('from A');
    runtime.hold('person');

    const a = await threadMessage(hub, runtime.session, 'msg-a', 'from A');
    const b = threadMessage(hub, runtime.session, 'msg-b', 'from B');
    const c = threadMessage(hub, runtime.session, 'msg-c', 'from C');
    await until(() => runtime.sent.includes('from A'), 'A to run');
    // The window renews its place while the person's messages wait in its composer queue.
    assert.equal(hub.notePersonQueued(CHAT, 'win-1'), true);

    await runtime.release('from A');
    await a.done;
    await until(() => hub.admitsPersonTurn(CHAT), 'the queue to hold for the person');
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(runtime.sent, ['from A'], 'B waits for the window to send');

    // The window sends what it queued once A ended: the first try goes in, and serves the queued place.
    const started = await personSend(hub, runtime.session, 'person-1', 'person');
    assert.ok(started, 'the queued send is not refused');
    assert.equal((hub as any).waitingPeople.has(CHAT), false, 'no place is left once the person turn began');
    await runtime.release('person');
    await started.done;
    await (await b).done;
    await (await c).done;
    assert.deepEqual(runtime.sent, ['from A', 'person', 'from B', 'from C']);
    assert.deepEqual(begins.map((snapshot) => snapshot.turnId), ['msg-a', 'person-1', 'msg-b', 'msg-c']);
  });

  it('lets a person in after an idle compaction ends, not while it holds the session', async () => {
    const begins: DurableTurnSnapshot[] = [];
    const hub = personFirstHub({ begins });
    const runtime = scriptedSession();
    runtime.hold('from A');
    let endCompaction!: () => void;
    runtime.session.compact = () => new Promise((resolve) => { endCompaction = () => resolve({ started: true }); });

    const a = await threadMessage(hub, runtime.session, 'msg-a', 'from A');
    const b = threadMessage(hub, runtime.session, 'msg-b', 'from B');
    await until(() => runtime.sent.includes('from A'), 'A to run');
    hub.notePersonQueued(CHAT, 'win-1');
    await runtime.release('from A');
    await a.done;
    await until(() => hub.admitsPersonTurn(CHAT), 'the queue to hold for the person');

    // /compact while the queue holds: the session is the compaction's until it ends.
    const compaction = hub.compact(CHAT, undefined, runtime.session);
    assert.equal(hub.admitsPersonTurn(CHAT), false);
    assert.equal(await personSend(hub, runtime.session, 'person-1', 'person'), null, 'the send is refused as busy');
    endCompaction();
    assert.equal((await compaction).started, true);

    const started = await personSendRetrying(hub, runtime.session, 'person-1', 'person');
    await started.done;
    await (await b).done;
    assert.deepEqual(runtime.sent, ['from A', 'person', 'from B']);
    assert.deepEqual(begins.map((snapshot) => snapshot.turnId), ['msg-a', 'person-1', 'msg-b']);
  });

  it('lets the queue go on when the window takes its place back, or stops renewing it', async () => {
    const begins: DurableTurnSnapshot[] = [];
    const hub = personFirstHub({ begins, personWaitMs: 60 });
    const runtime = scriptedSession();
    runtime.hold('from A');

    const a = await threadMessage(hub, runtime.session, 'msg-a', 'from A');
    const b = threadMessage(hub, runtime.session, 'msg-b', 'from B');
    const c = threadMessage(hub, runtime.session, 'msg-c', 'from C');
    await until(() => runtime.sent.includes('from A'), 'A to run');
    hub.notePersonQueued(CHAT, 'win-1');
    await runtime.release('from A');
    await a.done;
    await until(() => hub.admitsPersonTurn(CHAT), 'the queue to hold for the person');
    // The person removed the queued message: B goes at once.
    hub.releasePersonQueued(CHAT, 'win-1');
    await (await b).done;
    assert.deepEqual(runtime.sent, ['from A', 'from B']);

    // A window that stops renewing (closed) holds C no longer than its place lasts.
    runtime.hold('from C');
    hub.notePersonQueued(CHAT, 'win-2');
    const startedC = await c;
    await runtime.release('from C');
    await startedC.done;
    assert.deepEqual(runtime.sent, ['from A', 'from B', 'from C']);
    assert.deepEqual(begins.map((snapshot) => snapshot.turnId), ['msg-a', 'msg-b', 'msg-c']);
  });

  it('takes only window keys, and a bounded number of windows per chat', () => {
    const hub = personFirstHub({ begins: [] });
    assert.equal(hub.notePersonQueued(CHAT, ''), false);
    assert.equal(hub.notePersonQueued(CHAT, 'has space'), false);
    assert.equal(hub.notePersonQueued(CHAT, 'x'.repeat(65)), false);
    for (let i = 0; i < 8; i++) assert.equal(hub.notePersonQueued(CHAT, `win-${i}`), true);
    assert.equal(hub.notePersonQueued(CHAT, 'win-8'), false, 'a ninth window keeps no place');
    assert.equal(hub.notePersonQueued(CHAT, 'win-0'), true, 'a window renews its own');
    hub.releasePersonQueued(CHAT, 'win-0');
    assert.equal(hub.notePersonQueued(CHAT, 'win-8'), true);
  });

  it('runs a waiting person send right after the running agent turn, ahead of the two queued behind it', async () => {
    const begins: DurableTurnSnapshot[] = [];
    const hub = personFirstHub({ begins });
    const finalized: TurnFinalizedEvent[] = [];
    hub.onTurnFinalized((turn) => { finalized.push(turn); });
    const runtime = scriptedSession();
    runtime.hold('from A');
    runtime.hold('person');

    const a = await threadMessage(hub, runtime.session, 'msg-a', 'from A');
    const b = threadMessage(hub, runtime.session, 'msg-b', 'from B');
    const c = threadMessage(hub, runtime.session, 'msg-c', 'from C');
    await until(() => runtime.sent.includes('from A'), 'A to run');

    // The person's send waits silently, as the route answers it while A runs.
    const person = personSendRetrying(hub, runtime.session, 'person-1', 'person');
    await until(() => (hub as any).waitingPeople.has(CHAT), 'the person to keep a place');
    assert.equal(hub.admitsPersonTurn(CHAT), false, 'nothing passes the running turn');

    await runtime.release('from A');
    await a.done;
    const started = await person;
    await until(() => runtime.sent.includes('person'), 'the person turn to run');
    assert.deepEqual(runtime.sent, ['from A', 'person'], 'B and C wait for the person');
    assert.equal(hub.isBusy(CHAT), true, 'the queued agent turns still hold the chat for everyone else');

    await runtime.release('person');
    await started.done;
    await (await b).done;
    await (await c).done;

    assert.deepEqual(runtime.sent, ['from A', 'person', 'from B', 'from C'], 'agent turns keep their order');
    assert.deepEqual(begins.map((snapshot) => snapshot.turnId), ['msg-a', 'person-1', 'msg-b', 'msg-c']);
    assert.deepEqual(runtime.cancels, [], 'no turn was interrupted');
    assert.deepEqual(finalized.map((turn) => [turn.turnId, turn.status, turn.humanOrigin]), [
      ['msg-a', 'ended', false], ['person-1', 'ended', true], ['msg-b', 'ended', false], ['msg-c', 'ended', false],
    ]);
    await until(() => !hub.isBusy(CHAT), 'the chat to be free');
  });

  it('gives the delayed thread message its own identity and reply for the sender waiting on its turn id', async () => {
    const begins: DurableTurnSnapshot[] = [];
    const hub = personFirstHub({ begins });
    const finalized: TurnFinalizedEvent[] = [];
    hub.onTurnFinalized((turn) => { finalized.push(turn); });
    const runtime = scriptedSession();
    runtime.hold('from A');

    const a = await threadMessage(hub, runtime.session, 'msg-a', 'from A');
    // The sender awaits its message's start (threadMessageTool.waitForStart / watchThreadWake).
    let senderSaw: StartedRequestedSelfTurn | null = null;
    const delivery = threadMessage(hub, runtime.session, 'msg-b', 'from B').then((started) => { senderSaw = started; return started; });
    await until(() => runtime.sent.includes('from A'), 'A to run');
    const person = personSendRetrying(hub, runtime.session, 'person-1', 'person');
    await until(() => (hub as any).waitingPeople.has(CHAT), 'the person to keep a place');

    await runtime.release('from A');
    await a.done;
    await (await person).done;
    const started = await delivery;
    await started.done;

    assert.ok(senderSaw, 'the sender learned its message started');
    assert.equal(started.turnId, 'msg-b');
    assert.equal(started.assistantId, `self-${CHAT}-msg-b`);
    assert.equal(started.existing, false);
    const reply = finalized.find((turn) => turn.turnId === 'msg-b');
    assert.equal(reply?.assistantText, 'reply to from B', 'the reply the sender reads by turn id');
    assert.deepEqual(begins.map((snapshot) => snapshot.turnId), ['msg-a', 'person-1', 'msg-b']);
  });

  it('a stopped waiting send releases its place at once and cancels nothing else', async () => {
    const begins: DurableTurnSnapshot[] = [];
    const hub = personFirstHub({ begins });
    const runtime = scriptedSession();
    runtime.hold('from A');
    const finalized: TurnFinalizedEvent[] = [];
    hub.onTurnFinalized((turn) => { finalized.push(turn); });

    const a = await threadMessage(hub, runtime.session, 'msg-a', 'from A');
    const b = threadMessage(hub, runtime.session, 'msg-b', 'from B');
    await until(() => runtime.sent.includes('from A'), 'A to run');
    assert.equal(await personSend(hub, runtime.session, 'person-1', 'person'), null);

    await runtime.release('from A');
    await a.done;
    await until(() => hub.admitsPersonTurn(CHAT), 'the queue to hold for the person');
    assert.equal(hub.holdsSession(CHAT), true, 'nothing releases or replaces the session the queued turns will prompt');
    // Stop on the waiting send: the running turn named is not this one, so nothing running is cancelled.
    assert.equal(hub.cancel(CHAT, 'person-1'), false);
    const started = await b;
    await started.done;
    assert.deepEqual(runtime.sent, ['from A', 'from B'], 'B went without waiting out the place (60 s)');
    assert.deepEqual(runtime.cancels, []);
    assert.deepEqual(finalized.map((turn) => [turn.turnId, turn.status]), [['msg-a', 'ended'], ['msg-b', 'ended']]);

    // A retry already on its way after the Stop keeps no place, and its turn never starts.
    hub.notePersonWaiting(CHAT, 'person-1');
    assert.equal((hub as any).waitingPeople.has(CHAT), false);
    await until(() => !hub.isBusy(CHAT), 'the chat to be free');
    await assert.rejects(
      hub.startTurn({ chatId: CHAT, nodeId: CHAT, turnId: 'person-1', text: 'person', session: runtime.session, humanOrigin: true }),
      /cancelled before it started/,
    );
    assert.deepEqual(begins.map((snapshot) => snapshot.turnId), ['msg-a', 'msg-b']);
  });

  it('lets the queue go on when the waiting send is no longer retried', async () => {
    const begins: DurableTurnSnapshot[] = [];
    const beganAt = new Map<string, number>();
    const hub = personFirstHub({ begins, personWaitMs: 150, onBegin: (snapshot) => { beganAt.set(snapshot.turnId, Date.now()); } });
    const runtime = scriptedSession();
    runtime.hold('from A');

    const a = await threadMessage(hub, runtime.session, 'msg-a', 'from A');
    const b = threadMessage(hub, runtime.session, 'msg-b', 'from B');
    await until(() => runtime.sent.includes('from A'), 'A to run');
    // One refusal, then the window went away.
    assert.equal(await personSend(hub, runtime.session, 'person-gone', 'person'), null);
    const refusedAt = Date.now();
    await runtime.release('from A');
    await a.done;
    // The sleep keeps the event loop alive past the lapse (the hold's own timer does not).
    const [started] = await Promise.all([b, new Promise((resolve) => setTimeout(resolve, 250))]);
    await started.done;
    assert.deepEqual(runtime.sent, ['from A', 'from B']);
    assert.ok(beganAt.get('msg-b')! >= refusedAt + 148, 'B waited for the place to lapse');
    assert.equal((hub as any).waitingPeople.has(CHAT), false, 'the lapsed place is dropped');
  });

  it('a queued turn committed before a restart keeps its place and durable identity', async () => {
    const begins: DurableTurnSnapshot[] = [];
    const recovered: DurableTurnIdentity = { turnId: 'msg-recovered', nodeId: CHAT, assistantId: `self-${CHAT}-msg-recovered`, status: 'active' };
    const hub = personFirstHub({ begins, lookupDurableTurn: (turnId) => turnId === recovered.turnId ? recovered : null });
    const runtime = scriptedSession();
    runtime.hold('from A');
    runtime.hold('person');

    const a = await threadMessage(hub, runtime.session, 'msg-a', 'from A');
    // A retry of a turn whose rows the previous process committed (status active, not in memory): it queues.
    const retried = threadMessage(hub, runtime.session, 'msg-recovered', 'recovered');
    const c = threadMessage(hub, runtime.session, 'msg-c', 'from C');
    await until(() => runtime.sent.includes('from A'), 'A to run');
    const person = personSendRetrying(hub, runtime.session, 'person-1', 'person');
    await until(() => (hub as any).waitingPeople.has(CHAT), 'the person to keep a place');

    await runtime.release('from A');
    await a.done;
    const resumed = await retried;
    assert.equal(resumed.existing, true);
    assert.equal(resumed.assistantId, recovered.assistantId);
    await resumed.done;
    const started = await person;
    await runtime.release('person');
    await started.done;
    await (await c).done;

    assert.deepEqual(runtime.sent, ['from A', 'recovered', 'person', 'from C'],
      'the committed turn runs in its place; the person still goes before the next uncommitted one');
    assert.deepEqual(begins.map((snapshot) => snapshot.turnId), ['msg-a', 'msg-recovered', 'person-1', 'msg-c']);
  });

  it('keeps the queue in order when a runtime self-turn waits in it', async () => {
    const begins: DurableTurnSnapshot[] = [];
    const hub = personFirstHub({ begins });
    const runtime = scriptedSession();
    runtime.hold('from A');

    const a = await threadMessage(hub, runtime.session, 'msg-a', 'from A');
    const b = threadMessage(hub, runtime.session, 'msg-b', 'from B');
    await until(() => runtime.sent.includes('from A'), 'A to run');
    assert.equal(await personSend(hub, runtime.session, 'person-1', 'person'), null);
    // The runtime started a turn on its own: it is already running there, so no person's prompt may pass it.
    const own: NormalizedEvent[] = [{ kind: 'chunk', text: 'own work' }, { kind: 'turn_end', stopReason: 'end_turn' }];
    let i = 0;
    hub.startSelfTurn({
      chatId: CHAT, nodeId: CHAT,
      events: { [Symbol.asyncIterator]() { return this; }, async next() { return i < own.length ? { done: false, value: own[i++] } : { done: true, value: undefined }; } },
    });

    await runtime.release('from A');
    await a.done;
    const started = await b;
    assert.equal(hub.admitsPersonTurn(CHAT), false);
    await started.done;
    await until(() => !hub.isBusy(CHAT), 'the queue to drain');
    assert.deepEqual(begins.map((snapshot) => snapshot.turnId).slice(0, 2), ['msg-a', 'msg-b']);
    assert.equal(begins.length, 3, 'A, B, then the runtime self-turn; the person goes after');
    assert.equal(begins[2].assistantId.startsWith(`self-${CHAT}-`), true);
    const person = await personSend(hub, runtime.session, 'person-1', 'person');
    assert.ok(person);
    await person.done;
  });
});
