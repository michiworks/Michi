/**
 * The wake dispatcher (services/wakes/wakeDispatcher.ts) against a fresh
 * temporary data.db per test, with a fake ChatHub, sessions, sources and
 * timers: a wake row is delivered once its turn begins, busy and a changed
 * session are not failures, failures back off and end with one notice, and
 * nothing is delivered before open().
 */
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { TurnGuardError, type StartRequestedSelfTurnArgs, type StartedRequestedSelfTurn } from '../src/agents/chatHub';
import { ParentSessionBusyError } from '../src/agents/requestedTurnStart';
import type { AgentSession } from '../src/agents/types';
import { closeDb, getDb, initDb } from '../src/services/db';
import type { ChatTargetUnavailable } from '../src/services/chatTarget';
import {
  WAKE_BACKOFF_INITIAL_MS, WAKE_BACKOFF_JITTER, WAKE_BOOT_STAGGER_MS, WAKE_MAX_ATTEMPTS, WAKE_SESSION_OPENS,
  WakeDispatcher, type WakeDispatcherDeps,
} from '../src/services/wakes/wakeDispatcher';
import { WakeSourceRegistry, type RenderedWake, type WakeSource, type WakeVerdict } from '../src/services/wakes/wakeSources';
import { getWake, oweWake, recordWakeFailure, type NewWake, type WakeRecord, type WakeSourceKind } from '../src/services/wakes/wakeStore';

const WS = 'ws-1';
const NODE = 'chat-1';
const T0 = 10_000_000;

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-wake-dispatcher-'));
  process.env.MICHI_DATA_DIR = tmpDir;
  closeDb();
  initDb();
  const db = getDb();
  db.prepare("INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES (?, 'W', 'owner-a', 1, 1)").run(WS);
  db.prepare("INSERT INTO nodes (id, workspace_id, kind, status, created_at) VALUES (?, ?, 'chat', 'idle', 1)").run(NODE, WS);
});

afterEach(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function owe(id: string, overrides: Partial<NewWake> = {}, now = T0): void {
  assert.equal(oweWake({
    id, ownerUserId: 'owner-a', workspaceId: WS, targetNodeId: NODE,
    sourceKind: 'workflow_end', sourceRef: `run-${id}:0`, callerTurnId: 'caller-turn',
    ...overrides,
  }, now), true);
}

/** The begin commit of a requested turn: its turns row. */
function beginTurn(turnId: string, nodeId = NODE): void {
  getDb().prepare(`INSERT INTO turns (turn_id, node_id, assistant_message_id, status, started_at, updated_at)
    VALUES (?, ?, ?, 'active', 1, 1)`).run(turnId, nodeId, `assistant-${turnId}`);
}

function session(id = NODE): AgentSession {
  return {
    id, runtimeId: 'pi',
    getHistory: () => [], getPendingAssistant: () => undefined,
    send: () => { throw new Error('the fake hub never sends'); }, cancel: () => {},
  } as unknown as AgentSession;
}

/** A ChatHub that begins a turn (writes its turns row) when shouldStart allows, and never ends it. */
class FakeHub {
  starts: StartRequestedSelfTurnArgs[] = [];
  cancels: Array<[string, string]> = [];
  whenFreeCalls: string[] = [];
  shuttingDown = false;
  /** Replaces the default start, after shouldStart has allowed it. */
  onStart: ((args: StartRequestedSelfTurnArgs) => Promise<void>) | null = null;
  startError: (() => Error) | null = null;

  requestedTurnStatus(turnId: string): 'active' | 'completed' | 'cancelled' | 'error' | null {
    const row = getDb().prepare('SELECT status FROM turns WHERE turn_id = ?').get(turnId) as { status: 'active' } | undefined;
    return row?.status ?? null;
  }

  async startRequestedSelfTurn(args: StartRequestedSelfTurnArgs): Promise<StartedRequestedSelfTurn> {
    await Promise.resolve();
    if (args.shouldStart && !args.shouldStart()) throw new Error('The requested turn was withdrawn');
    if (this.startError) throw this.startError();
    if (this.onStart) await this.onStart(args);
    this.starts.push(args);
    beginTurn(args.turnId, args.nodeId);
    return { turnId: args.turnId, assistantId: `assistant-${args.turnId}`, existing: false, done: new Promise(() => {}) };
  }

  async whenFree(chatId: string): Promise<'free' | 'shutdown' | 'aborted'> {
    this.whenFreeCalls.push(chatId);
    return this.shuttingDown ? 'shutdown' : 'free';
  }

  isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  cancel(chatId: string, turnId?: string): boolean {
    this.cancels.push([chatId, turnId ?? '']);
    return false;
  }
}

/** Timers fired only by the test, on a clock it moves. */
class ManualTimers {
  now = T0;
  private next = 0;
  readonly armed = new Map<number, { fn: () => void; at: number; ms: number }>();

  setTimer = (fn: () => void, ms: number): (() => void) => {
    const key = ++this.next;
    this.armed.set(key, { fn, at: this.now + ms, ms });
    return () => { this.armed.delete(key); };
  };

  delays(): number[] {
    return [...this.armed.values()].map((timer) => timer.ms).sort((a, b) => a - b);
  }

  /** Moves the clock to the earliest timer and fires it. */
  fireNext(): number {
    const [key, timer] = [...this.armed.entries()].sort((a, b) => a[1].at - b[1].at)[0]!;
    this.armed.delete(key);
    this.now = Math.max(this.now, timer.at);
    timer.fn();
    return timer.ms;
  }

  fireAll(): void {
    while (this.armed.size > 0) this.fireNext();
  }
}

type SourceOverrides = Partial<Omit<WakeSource, 'kind'>>;

function source(kind: WakeSourceKind, overrides: SourceOverrides = {}): WakeSource {
  return {
    kind,
    enabled: () => true,
    withdrawOnCallerStop: kind === 'workflow_end' || kind === 'thread_reply',
    stillWanted: () => null,
    render: async (wake: WakeRecord): Promise<RenderedWake | WakeVerdict> => ({ text: `wake ${wake.id}` }),
    ...overrides,
  };
}

interface Harness {
  dispatcher: WakeDispatcher;
  hub: FakeHub;
  timers: ManualTimers;
  sources: WakeSourceRegistry;
  notices: Array<{ id: string; detail: string }>;
  opens: Array<{ ownerUserId: string; workspaceId: string; nodeId: string }>;
}

function harness(options: {
  sources?: WakeSource[];
  ensureSession?: WakeDispatcherDeps['ensureSession'];
  acquireRestoreLock?: WakeDispatcherDeps['acquireRestoreLock'];
  isLiveSession?: WakeDispatcherDeps['isLiveSession'];
  targetUnavailable?: (nodeId: string, workspaceId: string) => ChatTargetUnavailable | null;
  random?: () => number;
  open?: boolean;
} = {}): Harness {
  const hub = new FakeHub();
  const timers = new ManualTimers();
  const sources = new WakeSourceRegistry();
  sources.register(...(options.sources ?? [source('workflow_end')]));
  const notices: Harness['notices'] = [];
  const opens: Harness['opens'] = [];
  const dispatcher = new WakeDispatcher({
    hub: hub as unknown as WakeDispatcherDeps['hub'],
    ensureSession: async (input) => {
      opens.push(input);
      return options.ensureSession ? options.ensureSession(input) : session(input.nodeId);
    },
    acquireRestoreLock: options.acquireRestoreLock ?? (async () => () => {}),
    isLiveSession: options.isLiveSession ?? (() => true),
    targetUnavailable: options.targetUnavailable ?? (() => null),
    sources,
    notifyUndeliverable: (wake, detail) => notices.push({ id: wake.id, detail }),
    now: () => timers.now,
    setTimer: timers.setTimer,
    random: options.random ?? (() => 0.5),
  });
  if (options.open !== false) dispatcher.open(T0);
  return { dispatcher, hub, timers, sources, notices, opens };
}

/** Lets every pending delivery step run (each awaits only promises the fakes settle). */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('WakeDispatcher delivery', () => {
  test('a wake is delivered once its turn begins, while the turn never ends', async () => {
    owe('w1');
    const h = harness();
    h.dispatcher.schedule('w1');
    await settle();
    assert.equal(h.hub.starts.length, 1);
    const start = h.hub.starts[0]!;
    assert.equal(start.turnId, 'w1');
    assert.equal(start.chatId, NODE);
    assert.equal(start.text, 'wake w1');
    assert.equal(getWake('w1'), null, 'markBegun deleted the row');
  });

  test('a wake whose turns row exists starts nothing and is recorded as begun', async () => {
    owe('w1');
    beginTurn('w1');
    const h = harness();
    h.dispatcher.schedule('w1');
    await settle();
    assert.equal(h.hub.starts.length, 0);
    assert.equal(h.opens.length, 0);
    assert.equal(getWake('w1'), null);
  });

  test('two schedule() calls deliver once', async () => {
    owe('w1');
    const gate = deferred();
    const h = harness({ ensureSession: async () => { await gate.promise; return session(); } });
    h.dispatcher.schedule('w1');
    h.dispatcher.schedule('w1');
    await settle();
    gate.resolve();
    await settle();
    h.dispatcher.schedule('w1');
    await settle();
    assert.equal(h.opens.length, 1);
    assert.equal(h.hub.starts.length, 1);
  });

  test('a busy parent waits for whenFree and tries again without counting an attempt', async () => {
    owe('w1');
    let calls = 0;
    let attemptsSeen: number | undefined;
    const h = harness({
      ensureSession: async () => {
        calls += 1;
        if (calls === 1) throw new ParentSessionBusyError();
        attemptsSeen = getWake('w1')?.attempts;
        return session();
      },
    });
    h.dispatcher.schedule('w1');
    await settle();
    assert.deepEqual(h.hub.whenFreeCalls, [NODE]);
    assert.equal(attemptsSeen, 0);
    assert.equal(h.hub.starts.length, 1);
    assert.equal(h.timers.armed.size, 0, 'no retry timer');
  });

  test('a changed session re-opens at once; the sixth change in a row counts one failure', async () => {
    owe('w1');
    let live = 0;
    const h = harness({ isLiveSession: () => ++live > 2 });
    h.dispatcher.schedule('w1');
    await settle();
    assert.equal(h.opens.length, 3, 'opened again after each change');
    assert.deepEqual(h.hub.whenFreeCalls, []);
    assert.equal(h.hub.starts.length, 1);

    owe('w2');
    const never = harness({ isLiveSession: () => false });
    never.dispatcher.schedule('w2');
    await settle();
    assert.equal(never.opens.length, 6);
    assert.deepEqual(never.hub.whenFreeCalls, []);
    assert.equal(getWake('w2')?.attempts, 1);
    assert.equal(getWake('w2')?.state, 'pending');
    assert.equal(never.timers.armed.size, 1, 'the retry is armed');
  });

  test('failures back off 1, 2, 4 and 8 minutes within the jitter; the fifth is undeliverable with one notice', async () => {
    owe('w1');
    const randoms = [0, 1, 0.25, 0.75, 0.5];
    let renders = 0;
    const h = harness({
      sources: [source('workflow_end', { render: async () => { renders += 1; throw new Error('model catalog down'); } })],
      random: () => randoms.shift() ?? 0.5,
    });
    h.dispatcher.schedule('w1');
    await settle();
    const delays: number[] = [];
    for (let failure = 1; failure < WAKE_MAX_ATTEMPTS; failure += 1) {
      assert.equal(getWake('w1')?.attempts, failure);
      assert.equal(h.timers.armed.size, 1);
      const [delay] = h.timers.delays();
      const base = WAKE_BACKOFF_INITIAL_MS * 2 ** (failure - 1);
      assert.ok(delay! >= base * (1 - WAKE_BACKOFF_JITTER) && delay! <= base * (1 + WAKE_BACKOFF_JITTER), `failure ${failure}: ${delay}`);
      assert.equal(getWake('w1')?.notBefore, h.timers.now + delay!);
      if (failure === 1) {
        // A backoff is kept: schedule() again arms the one timer again, and starts nothing.
        h.dispatcher.schedule('w1');
        h.dispatcher.schedule('w1');
        await settle();
        assert.equal(h.timers.armed.size, 1);
        assert.equal(renders, 1);
      }
      delays.push(h.timers.fireNext());
      await settle();
    }
    assert.deepEqual(delays, [48_000, 144_000, 216_000, 528_000]);
    const wake = getWake('w1')!;
    assert.equal(wake.state, 'undeliverable');
    assert.match(wake.detail ?? '', /^attempts_exhausted: render_failed: model catalog down/);
    assert.deepEqual(h.notices, [{ id: 'w1', detail: 'render_failed: model catalog down' }]);
    assert.equal(h.timers.armed.size, 0);
    assert.equal(renders, WAKE_MAX_ATTEMPTS);
  });

  test('a null session is a failure with backoff', async () => {
    owe('w1');
    const h = harness({ ensureSession: async () => null });
    h.dispatcher.schedule('w1');
    await settle();
    assert.equal(getWake('w1')?.attempts, 1);
    assert.equal(getWake('w1')?.detail, 'session_unavailable');
    assert.equal(h.timers.armed.size, 1);
  });

  test('a delivery that throws outside its handled steps counts one failure and is retried', async () => {
    owe('w1');
    let locks = 0;
    const h = harness({ acquireRestoreLock: async () => {
      locks += 1;
      if (locks === 1) throw new Error('lock table gone');
      return () => {};
    } });
    h.dispatcher.schedule('w1');
    await settle();
    assert.equal(getWake('w1')?.attempts, 1);
    assert.equal(getWake('w1')?.detail, 'dispatch_error: lock table gone');
    assert.equal(h.timers.armed.size, 1, 'one retry armed, not left pending with no timer');

    h.timers.fireNext();
    await settle();
    assert.equal(h.hub.starts.length, 1);
    assert.equal(getWake('w1'), null, 'the retry delivered it');
  });
});

describe('WakeDispatcher settles', () => {
  test('an unavailable target is undeliverable, silently', async () => {
    owe('w1');
    const h = harness({ targetUnavailable: () => 'archived' });
    h.dispatcher.schedule('w1');
    await settle();
    assert.equal(getWake('w1')?.state, 'undeliverable');
    assert.equal(getWake('w1')?.detail, 'archived');
    assert.deepEqual(h.notices, []);
    assert.equal(h.opens.length, 0);
  });

  test('a stillWanted veto inside shouldStart withdraws the wake and sends nothing', async () => {
    owe('w1');
    let asked = 0;
    const h = harness({
      sources: [source('workflow_end', { stillWanted: () => (++asked > 1 ? { state: 'withdrawn', detail: 'superseded' } : null) })],
    });
    h.dispatcher.schedule('w1');
    await settle();
    assert.equal(asked, 2);
    assert.equal(h.hub.starts.length, 0);
    assert.equal(getWake('w1')?.state, 'withdrawn');
    assert.equal(getWake('w1')?.detail, 'superseded');
    assert.equal(h.timers.armed.size, 0);
  });

  test('a settle that throws inside shouldStart is a transient failure; the wake stays pending', async () => {
    owe('w1');
    let asked = 0;
    const h = harness({
      // An invalid state fails the wakes CHECK constraint: the settle throws.
      sources: [source('workflow_end', { stillWanted: () => (++asked > 1 ? { state: 'bogus' as 'withdrawn', detail: 'x' } : null) })],
    });
    h.dispatcher.schedule('w1');
    await settle();
    assert.equal(h.hub.starts.length, 0);
    assert.equal(getWake('w1')?.state, 'pending');
    assert.equal(getWake('w1')?.attempts, 1);
    assert.equal(h.timers.armed.size, 1);
  });

  test('a TurnGuardError is undeliverable at once', async () => {
    owe('w1');
    const h = harness();
    h.hub.startError = () => new TurnGuardError('checkin_node', 'Check-in nodes take no turns');
    h.dispatcher.schedule('w1');
    await settle();
    assert.equal(getWake('w1')?.state, 'undeliverable');
    assert.equal(getWake('w1')?.detail, 'guard:checkin_node');
    assert.equal(getWake('w1')?.attempts, 0);
    assert.deepEqual(h.notices, []);
  });

  test('shutdown during an attempt leaves the wake pending and counts nothing', async () => {
    owe('w1');
    let hub!: FakeHub;
    const h = harness({ ensureSession: async () => { hub.shuttingDown = true; throw new Error('runtime closing'); } });
    hub = h.hub;
    h.dispatcher.schedule('w1');
    await settle();
    assert.equal(getWake('w1')?.state, 'pending');
    assert.equal(getWake('w1')?.attempts, 0);
    assert.equal(h.timers.armed.size, 0);

    owe('w2');
    const stopped = harness({ open: false });
    stopped.dispatcher.stop();
    stopped.dispatcher.open(T0);
    stopped.dispatcher.schedule('w2');
    await settle();
    assert.equal(stopped.opens.length, 0);
    assert.equal(getWake('w2')?.state, 'pending');
  });

  test('a structure frame settles the wakes of retired targets, and only retiring frames do', async () => {
    owe('w1');
    owe('w2', { targetNodeId: NODE });
    let gone = false;
    const h = harness({ open: false, targetUnavailable: () => (gone ? 'trashed' : null) });
    const frame = (op: 'renamed' | 'deleted') => ({
      epoch: 'e', seq: 1, changes: [{ entity: 'node' as const, op, workspaceId: WS, nodeId: NODE }],
    });
    gone = true;
    h.dispatcher.structureChanged(frame('renamed'));
    assert.equal(getWake('w1')?.state, 'pending');
    h.dispatcher.structureChanged(frame('deleted'));
    assert.equal(getWake('w1')?.state, 'undeliverable');
    assert.equal(getWake('w1')?.detail, 'trashed');
    assert.equal(getWake('w2')?.state, 'undeliverable');
    assert.deepEqual(h.notices, []);
  });
});

describe('WakeDispatcher gate, parking and session opens', () => {
  test('schedule() before open() starts nothing; open() flushes it and pages the pending rows with stagger and not_before', async () => {
    owe('a', {}, T0 - 3);
    owe('b', {}, T0 - 2);
    owe('c', {}, T0 - 1);
    owe('later', {}, T0 + 50);
    recordWakeFailure('c', 'earlier failure', T0 + 5_000, T0 - 1);
    const h = harness({ open: false });
    h.dispatcher.schedule('later');
    await settle();
    assert.equal(h.opens.length, 0);
    assert.equal(h.timers.armed.size, 0);

    h.dispatcher.open(T0);
    await settle();
    assert.deepEqual(h.hub.starts.map((start) => start.turnId), ['a'], 'the first starts at once');
    // b one stagger later, c at its not_before, the deferred id after the rows open() listed.
    assert.deepEqual(h.timers.delays(), [WAKE_BOOT_STAGGER_MS, 3 * WAKE_BOOT_STAGGER_MS, 5_000]);
    h.timers.fireAll();
    await settle();
    assert.deepEqual(h.hub.starts.map((start) => start.turnId).sort(), ['a', 'b', 'c', 'later']);
  });

  test('a disabled source parks its wakes; resumeKind delivers them', async () => {
    owe('w1', { sourceKind: 'run_end', sourceRef: 'watch-1' });
    let on = false;
    let renders = 0;
    const h = harness({
      sources: [source('run_end', { enabled: () => on, render: async (wake) => { renders += 1; return { text: wake.id }; } })],
    });
    h.dispatcher.schedule('w1');
    await settle();
    assert.equal(renders, 0);
    assert.equal(getWake('w1')?.state, 'pending');
    assert.equal(getWake('w1')?.attempts, 0);
    on = true;
    h.dispatcher.resumeKind('run_end');
    await settle();
    assert.equal(h.hub.starts.length, 1);
    assert.equal(getWake('w1'), null);
  });

  test(`at most ${WAKE_SESSION_OPENS} session opens run at once across 20 wakes`, async () => {
    const ids = Array.from({ length: 20 }, (_, index) => `w${String(index).padStart(2, '0')}`);
    for (const id of ids) owe(id);
    let running = 0;
    let peak = 0;
    const gates: Array<() => void> = [];
    const h = harness({
      ensureSession: async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise<void>((resolve) => gates.push(resolve));
        running -= 1;
        return session();
      },
    });
    for (const id of ids) h.dispatcher.schedule(id);
    for (let round = 0; round < 20 && h.hub.starts.length < ids.length; round += 1) {
      await settle();
      assert.ok(running <= WAKE_SESSION_OPENS, `${running} opens at once`);
      gates.splice(0).forEach((open) => open());
    }
    await settle();
    assert.equal(peak, WAKE_SESSION_OPENS);
    assert.equal(h.hub.starts.length, ids.length);
  });

  test('the session opens as sessionOwnerUserId; the turn starts as the wake owner', async () => {
    owe('w1', { ownerUserId: null });
    owe('w2', { ownerUserId: 'owner-a' });
    const h = harness({
      sources: [source('workflow_end', { render: async (wake) => ({ text: wake.id, sessionOwnerUserId: 'sender-owner' }) })],
    });
    h.dispatcher.schedule('w1');
    h.dispatcher.schedule('w2');
    await settle();
    assert.deepEqual(h.opens.map((open) => open.ownerUserId), ['sender-owner', 'sender-owner']);
    assert.deepEqual(h.hub.starts.map((start) => [start.turnId, start.ownerUserId]), [['w1', null], ['w2', 'owner-a']]);
  });
});

describe('WakeDispatcher and a Stop', () => {
  test('a Stop withdraws pending caller wakes of withdrawing kinds; run_end and run_question stay', async () => {
    owe('wf', { sourceKind: 'workflow_end' });
    owe('end', { sourceKind: 'run_end', sourceRef: 'watch-1' });
    owe('ask', { sourceKind: 'run_question', sourceRef: 'run-1:i-1' });
    owe('other', { sourceKind: 'workflow_end', callerTurnId: 'another-turn' });
    const parked = { enabled: () => false };
    const h = harness({ sources: [source('workflow_end', parked), source('run_end', parked), source('run_question', parked)] });
    h.dispatcher.callerStopped('caller-turn');
    assert.equal(getWake('wf')?.state, 'withdrawn');
    assert.equal(getWake('wf')?.detail, 'caller_stopped');
    assert.equal(getWake('end')?.state, 'pending');
    assert.equal(getWake('ask')?.state, 'pending');
    assert.equal(getWake('other')?.state, 'pending');
    assert.deepEqual(h.hub.cancels, []);
  });

  test('a Stop while the wake commits its start cancels the turn instead of settling it; it then begins', async () => {
    owe('w1');
    const h = harness();
    const committed = deferred();
    const proceed = deferred();
    h.hub.onStart = async () => { committed.resolve(); await proceed.promise; };
    h.dispatcher.schedule('w1');
    await committed.promise;
    h.dispatcher.callerStopped('caller-turn');
    assert.deepEqual(h.hub.cancels, [[NODE, 'w1']]);
    assert.equal(getWake('w1')?.state, 'pending', 'a committing wake is not settled');
    proceed.resolve();
    await settle();
    assert.equal(h.hub.starts.length, 1);
    assert.equal(getWake('w1'), null, 'markBegun ran');
  });
});

describe('WakeDispatcher and a source\'s withdrawal', () => {
  test('withdraw settles a pending wake silently and disarms its retry; a committing one is left to begin', async () => {
    let failing = true;
    const h = harness({ sources: [
      source('run_question', { enabled: () => false }),
      source('workflow_end', { render: async (wake) => {
        if (failing && wake.id === 'backing-off') throw new Error('not yet');
        return { text: wake.id };
      } }),
    ] });
    owe('parked', { sourceKind: 'run_question', sourceRef: 'run-1:i-1' });
    owe('backing-off');
    owe('committing', { sourceRef: 'run-c:0' });
    assert.equal(h.dispatcher.withdraw('parked', 'answered'), true);
    assert.deepEqual([getWake('parked')?.state, getWake('parked')?.detail], ['withdrawn', 'answered']);
    assert.equal(h.dispatcher.withdraw('parked', 'answered'), false, 'a settled wake is withdrawn once');

    h.dispatcher.schedule('backing-off');
    await settle();
    assert.equal(h.timers.armed.size, 1, 'the failure armed its retry');
    assert.equal(h.dispatcher.withdraw('backing-off', 'consumed_by_wait'), true);
    assert.equal(h.timers.armed.size, 0, 'and the withdrawal disarmed it');

    const committed = deferred();
    const proceed = deferred();
    h.hub.onStart = async () => { committed.resolve(); await proceed.promise; };
    h.dispatcher.schedule('committing');
    await committed.promise;
    assert.equal(h.dispatcher.withdraw('committing', 'answered'), false);
    assert.equal(getWake('committing')?.state, 'pending');
    proceed.resolve();
    await settle();
    assert.equal(getWake('committing'), null, 'its turn began');
    assert.deepEqual(h.notices, []);
    failing = false;
  });
});
