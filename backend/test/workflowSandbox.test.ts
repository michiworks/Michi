/**
 * The workflow script sandbox the Michi Workflows P1 spike chose (snapshot + effect log), run on the real
 * runner/worker.ts and runner/prelude.js: one QuickJS VM (quickjs-wasi) per run in a worker thread; effects
 * are guest Promises keyed by content and settled by key; a gzip snapshot when the guest is idle; the effect
 * log answers whatever the guest asks again after it. A run killed halfway through its pipeline finishes in
 * another process from its snapshot (fixtures/workflowSandbox/relay.cjs), or from the log alone, and no effect
 * it started is started again. The service-level runner tests (workflowRunner.test.ts) build on this.
 */
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

const RUNNER = path.join(__dirname, '..', 'src', 'services', 'workflows', 'runner');
const RELAY = path.join(__dirname, 'fixtures', 'workflowSandbox', 'relay.cjs');
const WORKER_DATA = { wasmPath: require.resolve('quickjs-wasi/quickjs.wasm'), prelude: fs.readFileSync(path.join(RUNNER, 'prelude.js'), 'utf8') };
// As scriptMeta.ts makes the body: meta loses its export; the worker runs the body inside an async function.
const TEMPLATE = fs.readFileSync(path.join(__dirname, 'fixtures', 'workflowRunner', 'reviewLoop.js'), 'utf8').replace(/^export const meta/m, 'const meta');
const ARGS = { task: 'workflow sandbox', modules: ['runner', 'effects', 'snapshots', 'projection', 'waits'] };
const CONFIG = { roles: ['author', 'codexRev', 'kiroRev', 'worker'], uses: ['loop', 'gate'], tokens: 3_000_000 };

type Message = { type: string; runId?: string; [field: string]: any };

class Sandbox {
  private queue: Message[] = [];
  private waiter: ((message: Message) => void) | null = null;
  constructor(readonly send: (message: Message) => void, readonly close: () => Promise<void>) {}
  push(message: Message) {
    const waiter = this.waiter;
    this.waiter = null;
    if (waiter) waiter(message);
    else this.queue.push(message);
  }
  receive(): Promise<Message> {
    const message = this.queue.shift();
    return message ? Promise.resolve(message) : new Promise((resolve) => { this.waiter = resolve; });
  }
  async ready() {
    const message = await this.receive();
    assert.equal(message.type, 'ready', JSON.stringify(message));
    return this;
  }
}

function inThread(): Promise<Sandbox> {
  const worker = new Worker(path.join(RUNNER, 'worker.ts'), { workerData: WORKER_DATA, execArgv: ['--require', 'ts-node/register/transpile-only'] });
  const sandbox = new Sandbox((message) => worker.postMessage(message), async () => { await worker.terminate(); });
  worker.on('message', (message) => sandbox.push(message));
  worker.on('error', (error) => sandbox.push({ type: 'crash', error: String(error) }));
  return sandbox.ready();
}

/** Another OS process, whose own worker thread holds the VM. */
function inProcess(): Promise<Sandbox> {
  const child = fork(RELAY, [], { serialization: 'advanced', execArgv: [], stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const sandbox = new Sandbox((message) => child.send(message), async () => { child.kill('SIGKILL'); await exited; });
  child.on('message', (message: Message) => sandbox.push(message));
  return sandbox.ready();
}

const paragraphs = (topic: string, count: number) => Array.from({ length: count }, (_, i) =>
  `Paragraph ${i + 1} on ${topic}: the runner keeps one QuickJS VM per run, records every effect under a content key, and snapshots the VM whenever its job queue is empty.`).join('\n');

/** The fake executors: what the Agent Run, branch turn or gate would have returned. */
function answer(row: Row): unknown {
  const request = row.request as { prompt?: string; schema?: unknown };
  if (row.kind === 'gate') return 'Hand back';
  if (row.kind === 'say') return paragraphs(String(request.prompt).slice(0, 40), 60);
  if (row.label === 'codex round 1') {
    return { verdict: 'CHANGES_REQUESTED', findings: Array.from({ length: 6 }, (_, i) => `Finding ${i + 1}: ${paragraphs('a gap', 1)}`) };
  }
  if (request.schema) return { verdict: 'APPROVED', findings: [] };
  return paragraphs(String(row.label), 20);
}

/** What workflow_effects holds for a run, plus the now()/random() values. */
interface Row { key: string; kind: string; request: unknown; label: string | null; status: 'running' | 'completed'; result?: unknown; seq?: number; startedAfter: number }
interface EffectLog { rows: Map<string, Row>; sync: Record<string, number>; completed: number }
const emptyLog = (): EffectLog => ({ rows: new Map(), sync: {}, completed: 0 });

interface Drive {
  /** Keys handed to an executor, across every process of the run. */
  started: string[];
  /** Ask for a snapshot at the idle after this many completions. */
  snapshotAt?: number;
  snapshotEvery?: boolean;
  /** Stop (the caller kills the sandbox) at the idle after this many completions. */
  stopAfter?: number;
  /** Logged completions after this seq are delivered again, in seq order, once the guest asks for them. */
  replayAfter?: number;
}

interface Outcome {
  end?: Message;
  snapshot?: { bytes: Uint8Array; seq: number };
  snapshots: { raw: number; gz: number; ms: number }[];
  restored?: Message;
  /** Keys the guest asked for that the log already had. */
  askedAgain: string[];
}

/**
 * The runner's main-thread side, in brief: log every effect before starting it, settle one effect per
 * guest idle, deliver logged completions in their original order, and re-attach logged effects that
 * were still running instead of starting them again. On replay the guest must take the logged path:
 * while logged completions remain it may only ask for logged effects, and after the slice that
 * delivered logged completion k it has asked for every effect that last time started right after k
 * (startedAfter = k). Otherwise the run has diverged, and the runner pauses instead of starting anything.
 */
async function drive(sandbox: Sandbox, begin: Message, log: EffectLog, options: Drive): Promise<Outcome> {
  const runId = begin.runId!;
  const replay = options.replayAfter === undefined ? []
    : [...log.rows.values()].filter((row) => row.status === 'completed' && row.seq! > options.replayAfter!).sort((a, b) => a.seq! - b.seq!);
  const asked = new Set<string>();
  const live: string[] = [];
  const outcome: Outcome = { snapshots: [], askedAgain: [] };
  let snapshotSeq: number | undefined;
  let snapshotAsked = 0;
  const began = performance.now();
  // The logged completion whose consequences the guest's current slice replays (0: the script's start).
  let slice: number | undefined = options.replayAfter === 0 ? 0 : undefined;
  const ask = (key: string) => {
    asked.add(key);
    const row = log.rows.get(key);
    assert.ok(row, `the guest waits on ${key}, which the log never had`);
    if (row.status === 'running') live.push(key);
  };
  const onPath = (keep: (row: Row) => boolean, where: string) => {
    for (const row of log.rows.values()) {
      if (keep(row)) assert.ok(asked.has(row.key), `${row.key} started ${where} last time, not this time: the run left the log's path`);
    }
  };
  const pump = () => {
    const logged = replay.shift();
    if (logged) {
      assert.ok(asked.has(logged.key), `the guest went idle without asking for ${logged.key}: it left the log's path`);
      slice = logged.seq;
      sandbox.send({ type: 'settle', runId, key: logged.key, ok: true, value: logged.result });
      return;
    }
    slice = undefined;
    const key = live.shift();
    assert.ok(key, 'the guest is idle with nothing running');
    const row = log.rows.get(key)!;
    Object.assign(row, { status: 'completed', result: answer(row), seq: ++log.completed });
    sandbox.send({ type: 'settle', runId, key, ok: true, value: row.result });
  };
  sandbox.send(begin);
  for (;;) {
    const message = await sandbox.receive();
    switch (message.type) {
      case 'effect':
        if (log.rows.has(message.key)) {
          outcome.askedAgain.push(message.key);
        } else {
          // Only the last logged completion may lead to effects the log lacks (the crash beat their rows).
          assert.equal(replay.length, 0, `${message.key} is not in the log while logged completions remain: the run left the log's path`);
          log.rows.set(message.key, { key: message.key, kind: message.kind, request: message.request, label: message.view?.label ?? null, status: 'running', startedAfter: log.completed });
          options.started.push(message.key);
        }
        ask(message.key);
        break;
      case 'record':
        log.sync[message.key] = message.value;
        break;
      case 'note':
        break;
      case 'restored': {
        outcome.restored = { ...message, ms: performance.now() - began };
        for (const key of message.pending) ask(key);
        const at = options.replayAfter!;
        onPath((row) => row.startedAfter <= at && (row.status === 'running' || row.seq! > at), `before the snapshot (after effect ${at}) and was still waiting`);
        pump();
        break;
      }
      case 'idle':
        if (slice !== undefined) onPath((row) => row.startedAfter === slice, `right after effect ${slice}`);
        if (options.stopAfter !== undefined && log.completed >= options.stopAfter) return outcome;
        if (options.snapshotEvery || options.snapshotAt === log.completed) {
          if (options.snapshotAt === log.completed) snapshotSeq = log.completed;
          snapshotAsked = performance.now();
          sandbox.send({ type: 'snapshot', runId, seq: log.completed });
        }
        pump();
        break;
      case 'snapshot':
        outcome.snapshots.push({ raw: message.rawSize, gz: message.bytes.byteLength, ms: performance.now() - snapshotAsked });
        if (snapshotSeq !== undefined && !outcome.snapshot) outcome.snapshot = { bytes: message.bytes, seq: snapshotSeq };
        break;
      case 'done':
      case 'failed':
        outcome.end = message;
        return outcome;
      default:
        assert.fail(`unexpected ${message.type}: ${message.error ?? ''}`);
    }
  }
}

const start = (runId: string, body = TEMPLATE, args: unknown = ARGS, sync: Record<string, number> = {}): Message =>
  ({ type: 'create', runId, body, args, config: CONFIG, sync });
const keysOf = (log: EffectLog, keep: (row: Row) => boolean) => [...log.rows.values()].filter(keep).map((row) => row.key).sort();
const nowKeys = (log: EffectLog) => Object.keys(log.sync).filter((key) => key.startsWith('now|')).sort();
const withoutClock = ({ tag, elapsed, ...rest }: Record<string, unknown>) => { void tag; void elapsed; return rest; };

describe('workflow script sandbox: snapshot + effect log', () => {
  const SNAPSHOT_AT = 8;
  const CRASH_AFTER = 10;
  let reference: Outcome;
  let referenceStarted: string[];
  let atCrash: { log: EffectLog; started: string[]; snapshot: { bytes: Uint8Array; seq: number } };

  before(async () => {
    const sandbox = await inThread();
    try {
      referenceStarted = [];
      reference = await drive(sandbox, start('reference'), emptyLog(), { started: referenceStarted, snapshotEvery: true });
      assert.equal(reference.end?.type, 'done', JSON.stringify(reference.end));
      assert.equal(reference.end?.ok, true, JSON.stringify(reference.end));

      const log = emptyLog();
      const started: string[] = [];
      const first = await drive(sandbox, start('r1'), log, { started, snapshotAt: SNAPSHOT_AT, stopAfter: CRASH_AFTER });
      assert.equal(first.end, undefined, 'the run was still going when its process went away');
      assert.ok(first.snapshot);
      atCrash = structuredClone({ log, started, snapshot: first.snapshot });
    } finally {
      await sandbox.close();
    }
  });

  test('the realistic template runs 17 effects; its snapshots are small and quick', (t) => {
    assert.deepEqual(reference.end!.value.notes, ['APPROVED', 'APPROVED', 'APPROVED', 'APPROVED', 'APPROVED']);
    assert.equal(reference.end!.value.rounds, 2);
    assert.equal(referenceStarted.length, 17);
    assert.equal(reference.snapshots.length, 17);
    const gz = reference.snapshots.map((s) => s.gz);
    const raw = reference.snapshots.map((s) => s.raw);
    const ms = reference.snapshots.map((s) => s.ms);
    t.diagnostic(`snapshot gzip ${Math.min(...gz)}–${Math.max(...gz)} B, raw ${Math.min(...raw)}–${Math.max(...raw)} B, ` +
      `request to receipt ${Math.min(...ms).toFixed(1)}–${Math.max(...ms).toFixed(1)} ms`);
    // plan.md §3.1: a snapshot over 8 MB after gzip is not stored.
    assert.ok(Math.max(...gz) < 8 * 1024 * 1024);
  });

  test('a snapshot taken with effects in flight restores in another process and finishes the run', async (t) => {
    const { log, started, snapshot } = structuredClone(atCrash);
    // Started before the snapshot and not complete by it: the restored guest is still waiting on these.
    const waitingAtSnapshot = keysOf(log, (row) => row.startedAfter <= snapshot.seq && (row.status === 'running' || row.seq! > snapshot.seq));
    // Started after the snapshot, before the crash: the restored guest asks for these again.
    const startedAfterSnapshot = keysOf(log, (row) => row.startedAfter > snapshot.seq);
    assert.ok(waitingAtSnapshot.length >= 3 && startedAfterSnapshot.length >= 2, 'the crash left work in flight on both sides of the snapshot');

    const sandbox = await inProcess();
    try {
      const second = await drive(sandbox, { type: 'restore', runId: 'r1', bytes: snapshot.bytes, sync: log.sync }, log,
        { started, replayAfter: snapshot.seq });
      t.diagnostic(`restore in a new process: ${second.restored!.ms.toFixed(1)} ms (start the worker, gunzip, instantiate, copy)`);
      assert.deepEqual([...second.restored!.pending].sort(), waitingAtSnapshot);
      assert.deepEqual([...second.askedAgain].sort(), startedAfterSnapshot);
      assert.equal(second.end?.type, 'done', JSON.stringify(second.end));
      assert.deepEqual(withoutClock(second.end!.value), withoutClock(reference.end!.value));
      // now() from before the crash lives on in the restored VM.
      const [firstNow, secondNow] = nowKeys(log);
      assert.equal(second.end!.value.elapsed, log.sync[secondNow] - log.sync[firstNow]);
    } finally {
      await sandbox.close();
    }
    assert.equal(new Set(started).size, started.length, 'an effect was started twice');
    assert.equal(started.length, referenceStarted.length);
  });

  test('without a usable snapshot, replaying the log from the start reaches the same result', async () => {
    const { log, started } = structuredClone(atCrash);
    const logged = log.rows.size;
    const preloaded = { ...log.sync };
    const sandbox = await inThread();
    try {
      const replay = await drive(sandbox, start('r1', TEMPLATE, ARGS, log.sync), log, { started, replayAfter: 0 });
      assert.equal(replay.end?.type, 'done', JSON.stringify(replay.end));
      assert.deepEqual(withoutClock(replay.end!.value), withoutClock(reference.end!.value));
      assert.equal(replay.askedAgain.length, logged);
      for (const [key, value] of Object.entries(preloaded)) assert.equal(log.sync[key], value, `${key} changed on replay`);
    } finally {
      await sandbox.close();
    }
    assert.equal(new Set(started).size, started.length, 'an effect was started twice');
    assert.equal(started.length, referenceStarted.length);
  });

  test('a replay that asks for other effects than the log is caught before it starts any', async () => {
    const { log, started } = structuredClone(atCrash);
    const before = started.length;
    const edited = TEMPLATE.replace('Check this outline of', 'Verify this outline of');
    const sandbox = await inThread();
    try {
      await assert.rejects(drive(sandbox, start('r1', edited, ARGS, log.sync), log, { started, replayAfter: 0 }), /left the log's path/);
    } finally {
      await sandbox.close();
    }
    assert.equal(started.length, before);
  });
});

describe('workflow script sandbox: limits and missing APIs', () => {
  async function finish(sandbox: Sandbox, runId: string, body: string): Promise<Message & { ms: number }> {
    const began = performance.now();
    sandbox.send(start(runId, body, {}));
    for (;;) {
      const message = await sandbox.receive();
      if (message.type === 'done' || message.type === 'failed') return { ...message, ms: performance.now() - began };
      assert.ok(['idle', 'note', 'record'].includes(message.type), JSON.stringify(message));
    }
  }

  test('a 200 ms slice is interrupted, memory stops at 32 MB, recursion is bounded; also after a restore elsewhere', async (t) => {
    const thread = await inThread();
    const waiting = "const v = await agent('next'); if (v === 'spin') while (true) {} " +
      "if (v === 'grow') { const big = []; while (true) big.push('x'.repeat(4 << 20) + big.length) } return v";
    let bytes: Uint8Array;
    try {
      const spin = await finish(thread, 'spin', 'try { while (true) {} } catch (error) { return String(error) }');
      assert.equal(spin.type, 'failed');
      assert.match(spin.error, /interrupted/);
      assert.ok(spin.ms >= 200, `interrupted after ${spin.ms} ms`);
      t.diagnostic(`busy loop interrupted after ${spin.ms.toFixed(0)} ms, not catchable by the script`);

      const grow = await finish(thread, 'grow', "const big = []; while (true) big.push('x'.repeat(4 << 20) + big.length)");
      assert.deepEqual([grow.type, grow.ok, grow.value], ['done', false, 'out of memory']);
      const deep = await finish(thread, 'deep', 'function f(n) { return f(n + 1) + 1 } return f(0)');
      assert.deepEqual([deep.type, deep.ok, deep.value], ['done', false, 'Maximum call stack size exceeded']);
      const fine = await finish(thread, 'fine', 'return 6 * 7');
      assert.deepEqual([fine.type, fine.value], ['done', 42]);

      thread.send(start('waiting', waiting, {}));
      assert.equal((await thread.receive()).type, 'effect');
      assert.equal((await thread.receive()).type, 'idle');
      thread.send({ type: 'snapshot', runId: 'waiting', seq: 0 });
      bytes = (await thread.receive()).bytes;
    } finally {
      await thread.close();
    }

    const other = await inProcess();
    try {
      for (const [runId, expected] of [['spin', /interrupted/], ['grow', /out of memory/]] as const) {
        other.send({ type: 'restore', runId, bytes, sync: {} });
        const restored = await other.receive();
        other.send({ type: 'settle', runId, key: restored.pending[0], ok: true, value: runId });
        const end = await other.receive();
        assert.match(String(end.error ?? end.value), expected, JSON.stringify(end));
      }
    } finally {
      await other.close();
    }
  });

  test('a script has no clock, randomness, timers, files, network or host functions of its own', async () => {
    const thread = await inThread();
    try {
      const probe = await finish(thread, 'probe', `
        const missing = ['setTimeout', 'setInterval', 'fetch', 'XMLHttpRequest', 'WebSocket', 'require', 'process', 'std', 'os',
          'WebAssembly', 'performance', 'console', 'Atomics', 'WeakRef', 'FinalizationRegistry', 'crypto',
          '__michi_key', '__michi_hash', '__michi_dispatch', '__michi_sync', '__michi_note', '__michi_done', '__michi_cancel'].filter(name => typeof globalThis[name] !== 'undefined')
        const error = (fn) => { try { fn(); return 'no error' } catch (e) { return String(e) } }
        return {
          missing,
          dateNow: error(() => Date.now()),
          newDate: error(() => new Date()),
          dateCall: error(() => Date()),
          random: error(() => Math.random()),
          constructor: new Date(0).constructor === Date,
          fixedDate: new Date('2026-11-24T12:00:00Z').toISOString(),
          importFs: await import('fs').then(() => 'loaded', e => String(e)),
        }`);
      assert.equal(probe.type, 'done', JSON.stringify(probe));
      assert.deepEqual(probe.value, {
        missing: [],
        dateNow: 'Error: Date.now() is not available in workflows; use now()',
        newDate: 'Error: new Date() without arguments is not available in workflows; use new Date(now())',
        dateCall: 'Error: Date() is not available in workflows; use new Date(now())',
        random: 'Error: Math.random() is not available in workflows; use random()',
        constructor: true,
        fixedDate: '2026-11-24T12:00:00.000Z',
        importFs: "ReferenceError: could not load module 'fs'",
      });
    } finally {
      await thread.close();
    }
  });
});
