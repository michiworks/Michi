import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ParentSessionBusyError } from '../src/agents/requestedTurnStart';
import type { AgentSession } from '../src/agents/types';
import { startPlanTurn, type PlanTurnDeps, type PlanTurnRequest } from '../src/services/multiModel/turnRunner';

const tick = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 5; i += 1) await tick(); };

const request: PlanTurnRequest = {
  ownerUserId: 'owner',
  workspaceId: 'workspace',
  nodeId: 'caller',
  turnId: 'mm-syn',
  text: 'Write the synthesis.',
  userMetadata: { threadMessage: { fromNodeId: 'caller', fromTitle: 'Caller', hop: 2 } },
  shouldStart: () => true,
};

/** Fake deps: `opens` are ensureSession's answers in turn (a session, or an error it throws), then `session`. */
function deps(opts: { opens?: Array<AgentSession | Error>; live?: (session: AgentSession) => boolean; whenFree?: PlanTurnDeps['whenFree'] } = {}) {
  const sessions: AgentSession[] = [];
  const started: AgentSession[] = [];
  const waits: Array<{ nodeId: string; signal?: AbortSignal }> = [];
  const opens = [...opts.opens ?? []];
  let n = 0;
  const turnDeps: PlanTurnDeps = {
    startTurn: async (args) => {
      started.push(args.session);
      return { turnId: args.turnId!, assistantId: `a-${args.turnId}`, done: Promise.resolve(), existing: false };
    },
    ensureSession: async () => {
      const next = opens.shift();
      if (next instanceof Error) throw next;
      const session = next ?? ({ id: request.nodeId, runtimeId: 'claude', n: ++n } as unknown as AgentSession);
      sessions.push(session);
      return session;
    },
    serialOpen: (fn) => fn(),
    hasLiveSession: () => false,
    acquireRestoreLock: async () => () => {},
    ...(opts.live ? { isLiveSession: opts.live } : {}),
    requestedTurnStatus: () => 'completed',
    turnError: () => null,
    whenFree: async (nodeId, signal) => {
      waits.push({ nodeId, ...(signal ? { signal } : {}) });
      return opts.whenFree ? opts.whenFree(nodeId, signal) : 'free';
    },
  };
  return { turnDeps, sessions, started, waits };
}

test('a chat that is not free (ParentSessionBusyError) is waited for with whenFree, past ten minutes, then opened again', async (t) => {
  let free!: () => void;
  const freed = new Promise<'free'>((resolve) => { free = () => resolve('free'); });
  const d = deps({ opens: [new ParentSessionBusyError()], whenFree: () => freed });
  const carried: AgentSession[] = [];
  const signal = new AbortController().signal;
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const handle = startPlanTurn(d.turnDeps, { ...request, signal, beforeStart: (session) => { carried.push(session); } });
  await settle();
  assert.deepEqual(d.waits, [{ nodeId: request.nodeId, signal }], 'it waits on the node, with the request signal');
  t.mock.timers.tick(11 * 60_000);
  await settle();
  assert.equal(d.started.length, 0, 'no deadline: still waiting');
  assert.equal(d.waits.length, 1, 'one wait, no polling');
  free();
  assert.deepEqual(await handle.outcome, { kind: 'completed' });
  t.mock.timers.reset();
  assert.equal(d.sessions.length, 1);
  assert.deepEqual(d.started, d.sessions);
  assert.deepEqual(carried, d.sessions, 'trust is carried onto the turn once');
});

for (const [ended, kind] of [['aborted', 'withdrawn'], ['shutdown', 'interrupted']] as const) {
  test(`a wait for a busy chat that ends ${ended} gives ${kind}; nothing starts`, async () => {
    const d = deps({ opens: [new ParentSessionBusyError()], whenFree: async () => ended });
    assert.deepEqual(await startPlanTurn(d.turnDeps, request).outcome, { kind });
    assert.equal(d.started.length, 0);
    assert.equal(d.sessions.length, 0);
  });
}

test('a Stop while it waits for a busy chat withdraws the turn without opening a session', async () => {
  let wanted = true;
  const d = deps({ opens: [new ParentSessionBusyError()], whenFree: async () => { wanted = false; return 'free'; } });
  assert.deepEqual(await startPlanTurn(d.turnDeps, { ...request, shouldStart: () => wanted }).outcome, { kind: 'withdrawn' });
  assert.equal(d.sessions.length, 0);
});

test('a session that changed before the start (SessionChangedError) is opened again at once, never reused', async () => {
  const stale = { id: 'caller', runtimeId: 'claude', stale: true } as unknown as AgentSession;
  const released: string[] = [];
  const d = deps({ live: (session) => session !== stale });
  const handle = startPlanTurn(d.turnDeps, { ...request, opened: { session: stale, release: () => { released.push('opened'); } } });
  assert.deepEqual(await handle.outcome, { kind: 'completed' });
  assert.deepEqual(released, ['opened'], 'the lock of the session it was given is released');
  assert.equal(d.waits.length, 0, 'not a busy wait');
  assert.equal(d.sessions.length, 1);
  assert.deepEqual(d.started, d.sessions, 'it started on the fresh session');
});

test('a session that keeps changing fails the turn after five re-opens in a row', async () => {
  const d = deps({ live: () => false });
  const outcome = await startPlanTurn(d.turnDeps, request).outcome;
  assert.equal(outcome.kind, 'failed');
  assert.match((outcome as { error: string }).error, /session changed before its turn could start/);
  assert.equal(d.sessions.length, 6);
  assert.equal(d.started.length, 0);
});

test('a wait for the chat to free ends a run of session changes, as the wake dispatcher does', async () => {
  const stale = () => ({ id: 'caller', runtimeId: 'claude', stale: true } as unknown as AgentSession);
  const stales = [stale(), stale(), stale(), stale(), stale(), stale()];
  const d = deps({ opens: [...stales.slice(0, 3), new ParentSessionBusyError(), ...stales.slice(3)], live: (session) => !stales.includes(session) });
  assert.deepEqual(await startPlanTurn(d.turnDeps, request).outcome, { kind: 'completed' });
  assert.equal(d.waits.length, 1);
  assert.equal(d.sessions.length, 7, 'six changes in all, never five in a row');
  assert.equal(d.started.length, 1);
});

test('an opened start whose session changed lets the open queue go before it opens again, so a holder awaiting began cannot deadlock', async () => {
  const stale = { id: 'caller', runtimeId: 'claude', stale: true } as unknown as AgentSession;
  const d = deps({ live: (session) => session !== stale });
  // One open queue, as the kernel's: the re-open must wait for the job that holds it.
  let queue: Promise<unknown> = Promise.resolve();
  d.turnDeps.serialOpen = (fn) => {
    const next = queue.catch(() => {}).then(fn);
    queue = next.catch(() => {});
    return next;
  };
  let handle!: ReturnType<typeof startPlanTurn>;
  // The holder, as orchestrator.launchChild: it passes `opened` and keeps the queue until `began`.
  const holder = d.turnDeps.serialOpen(async () => {
    handle = startPlanTurn(d.turnDeps, { ...request, opened: { session: stale, release: () => {} } });
    await handle.began;
  });
  await holder;
  assert.deepEqual(await handle.outcome, { kind: 'completed' });
  assert.equal(d.sessions.length, 1, 'it opened again through the queue');
});

test('a start the chat refuses with 409 turn_active is not retried in process; it fails after a single start', async (t) => {
  const d = deps();
  const startTurn = t.mock.method(d.turnDeps, 'startTurn', async () => {
    throw Object.assign(new Error('Caller is busy'), { status: 409, code: 'turn_active' });
  });
  assert.deepEqual(await startPlanTurn(d.turnDeps, request).outcome, { kind: 'failed', error: 'Caller is busy' });
  assert.equal(startTurn.mock.callCount(), 1);
});

test('another open failure fails the turn with its message, and no wait', async () => {
  const d = deps({ opens: [new Error('runtime is down')] });
  assert.deepEqual(await startPlanTurn(d.turnDeps, request).outcome,
    { kind: 'failed', error: "Could not open the thread's session: runtime is down" });
  assert.equal(d.waits.length, 0);
});
