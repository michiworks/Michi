/**
 * The workflow script sandbox (Michi Workflows P1 spike, p1-spike.md): one
 * worker thread holds every running script's QuickJS VM (quickjs-wasi), one
 * VM per run, so a script that spins never holds up the backend's requests.
 * Each VM gets 32 MB, a 256 KB stack, and 200 ms per slice of execution;
 * an interrupt or engine error ends that run and only that VM is dropped.
 * The VM has no clock, randomness, timers, files or network: the WASI clock
 * and seed are constants behind the prelude's own errors, and the engine
 * imports no file or socket calls.
 *
 * The main thread (runner/vmPool.ts) and this thread speak WorkerRequest and
 * WorkerEvent. Messages of one run are handled in order; `create` and
 * `restore` are async, so later messages wait for them.
 */
import { gzip, gunzip } from 'node:zlib';
import { createHash, randomBytes } from 'node:crypto';
import { effectKeyPrefix } from './keys';
import { readFileSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { promisify } from 'node:util';
import { Intrinsics, QuickJS } from 'quickjs-wasi';
import type { GuestEffectKind, WorkerEvent, WorkerRequest, WorkerStartConfig } from './protocol';

const SLICE_MS = 200;
const MEMORY_LIMIT = 32 * 1024 * 1024;
/** Without it deep recursion overruns the WASM shadow stack in a worker ("memory access out of bounds"). */
const MAX_STACK = 256 * 1024;

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

interface WorkerData { wasmPath: string; prelude: string }

interface Run {
  runId: string;
  vm: QuickJS;
  sync: Record<string, number>;
  finished: boolean;
}

function sandbox(): void {
  const port = parentPort!;
  const data = workerData as WorkerData;
  // Compiled once; every VM of this worker instantiates the same module. (The backend's lib has no WebAssembly types.)
  const { WebAssembly: wasmApi } = globalThis as unknown as { WebAssembly: { Module: new (bytes: Uint8Array) => object } };
  const wasm = new wasmApi.Module(readFileSync(data.wasmPath));
  const runs = new Map<string, Run>();
  const queues = new Map<string, Promise<unknown>>();
  let deadline = Infinity;

  const options = {
    wasm,
    memoryLimit: MEMORY_LIMIT,
    maxStackSize: MAX_STACK,
    interruptHandler: () => performance.now() > deadline,
    // performance.now() is a clock; WeakRef and FinalizationRegistry let a script observe the GC.
    intrinsics: Intrinsics.ALL & ~Intrinsics.PERFORMANCE & ~Intrinsics.WEAK_REF,
    timezoneOffset: 0,
    // Behind the prelude's own errors: a script that reaches the engine's clock or seed still sees constants.
    wasi: (memory: { buffer: ArrayBuffer }) => ({
      clock_time_get(_id: number, _precision: bigint, resultPtr: number) { new DataView(memory.buffer).setBigUint64(resultPtr, 0n, true); return 0; },
      random_get(ptr: number, len: number) { new Uint8Array(memory.buffer, ptr, len).fill(0); return 0; },
      // The engine's own stdout/stderr writes are dropped.
      fd_write(_fd: number, iovs: number, iovsLen: number, nwrittenPtr: number) {
        const view = new DataView(memory.buffer);
        let total = 0;
        for (let i = 0; i < iovsLen; i++) total += view.getUint32(iovs + i * 8 + 4, true);
        view.setUint32(nwrittenPtr, total, true);
        return 0;
      },
    }),
  };

  const post = (event: WorkerEvent, transfer?: ArrayBuffer[]) => port.postMessage(event, transfer);

  function slice<T>(fn: () => T): T {
    deadline = performance.now() + SLICE_MS;
    try { return fn(); } finally { deadline = Infinity; }
  }

  type Handle = { toString(): string; toBoolean(): boolean };
  function bind(run: Run): Record<string, (...args: Handle[]) => unknown> {
    const { vm, runId } = run;
    const text = (handle: Handle) => handle.toString();
    return {
      __michi_key: (kind, role, json) => vm.newString(effectKeyPrefix(text(kind), text(role), JSON.parse(text(json)))),
      __michi_hash: (value) => vm.newString(createHash('sha256').update(text(value)).digest('hex').slice(0, 12)),
      __michi_dispatch: (key, kind, role, json, view) => {
        post({ type: 'effect', runId, key: text(key), kind: text(kind) as GuestEffectKind, role: text(role), request: JSON.parse(text(json)), view: JSON.parse(text(view)) });
        return vm.undefined;
      },
      __michi_sync: (key, kind) => {
        const k = text(key);
        if (!(k in run.sync)) {
          const value = text(kind) === 'now' ? Date.now() : randomBytes(6).readUIntBE(0, 6) / 2 ** 48;
          run.sync[k] = value;
          post({ type: 'record', runId, key: k, kind: text(kind) as 'now' | 'random', value });
        }
        return vm.newNumber(run.sync[k]);
      },
      __michi_note: (kind, json) => {
        post({ type: 'note', runId, kind: text(kind), data: JSON.parse(text(json)) });
        return vm.undefined;
      },
      __michi_cancel: (json) => {
        post({ type: 'cancel', runId, keys: JSON.parse(text(json)) });
        return vm.undefined;
      },
      __michi_done: (ok, json) => {
        run.finished = true;
        post({ type: 'done', runId, ok: ok.toBoolean(), value: JSON.parse(text(json)) });
        return vm.undefined;
      },
    };
  }

  function drop(run: Run): void {
    runs.delete(run.runId);
    try { run.vm.dispose(); } catch { /* already broken */ }
  }

  function fail(run: Run, error: unknown): void {
    run.finished = true;
    post({ type: 'failed', runId: run.runId, error: String((error as Error)?.message ?? error) });
    // An interrupt or engine error leaves the VM unusable.
    drop(run);
  }

  /** Runs the guest until its job queue is empty; an interrupt or uncaught engine error ends the run. */
  function drain(run: Run, fn?: () => void): void {
    try {
      slice(() => { fn?.(); run.vm.executePendingJobs(); });
    } catch (error) {
      fail(run, error);
      return;
    }
    if (!run.finished) post({ type: 'idle', runId: run.runId });
  }

  async function create(message: Extract<WorkerRequest, { type: 'create' }>): Promise<void> {
    const vm = await QuickJS.create(options);
    const run: Run = { runId: message.runId, vm, sync: { ...message.sync }, finished: false };
    runs.set(run.runId, run);
    for (const [name, fn] of Object.entries(bind(run))) {
      vm.newFunction(name, fn as never).consume((handle) => vm.setProp(vm.global, name, handle));
    }
    const config: WorkerStartConfig = message.config;
    drain(run, () => {
      vm.evalCode(data.prelude, '<prelude>').dispose();
      vm.evalCode(`__michi_start(async (args) => {\n${message.body}\n}, ${JSON.stringify(message.args)}, ${JSON.stringify(config)})`, '<workflow>').dispose();
    });
  }

  async function restore(message: Extract<WorkerRequest, { type: 'restore' }>): Promise<void> {
    const raw = await gunzipAsync(message.bytes);
    const vm = await QuickJS.restore(QuickJS.deserializeSnapshot(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)), options);
    const run: Run = { runId: message.runId, vm, sync: { ...message.sync }, finished: false };
    runs.set(run.runId, run);
    for (const [name, fn] of Object.entries(bind(run))) vm.registerHostCallback(name, fn as never);
    const pending = vm.evalCode('__michi_pending()').consume((handle) => JSON.parse(handle.toString())) as string[];
    post({ type: 'restored', runId: run.runId, pending });
  }

  function settle(message: Extract<WorkerRequest, { type: 'settle' }>): void {
    const run = runs.get(message.runId);
    if (!run || run.finished) return;
    drain(run, () => {
      const fn = run.vm.global.getProp('__michi_settle');
      const args = [run.vm.newString(message.key), message.ok ? run.vm.true : run.vm.false,
        run.vm.newString(JSON.stringify(message.value ?? null)), run.vm.newNumber(message.tokens ?? 0)];
      try { run.vm.callFunction(fn, run.vm.undefined, ...args).dispose(); } finally {
        fn.dispose();
        args[0].dispose();
        args[2].dispose();
        args[3].dispose();
      }
    });
  }

  async function snapshot(message: Extract<WorkerRequest, { type: 'snapshot' }>): Promise<void> {
    const run = runs.get(message.runId);
    if (!run || run.finished) return;
    run.vm.runGC();
    // Synchronous here: the copy of memory. The gzip runs on the thread pool, so other runs go on meanwhile.
    const raw = QuickJS.serializeSnapshot(run.vm.snapshot());
    const gz = await gzipAsync(raw, { level: 1 });
    const bytes = new Uint8Array(gz.buffer, gz.byteOffset, gz.byteLength).slice();
    post({ type: 'snapshot', runId: run.runId, seq: message.seq, bytes, rawSize: raw.byteLength }, [bytes.buffer as ArrayBuffer]);
  }

  port.on('message', (message: WorkerRequest) => {
    const work = (): unknown => {
      switch (message.type) {
        case 'create': return create(message);
        case 'restore': return restore(message);
        case 'settle': return settle(message);
        case 'snapshot': return snapshot(message);
        case 'dispose': {
          const run = runs.get(message.runId);
          if (run) drop(run);
          post({ type: 'disposed', runId: message.runId });
          return undefined;
        }
      }
    };
    const previous = queues.get(message.runId) ?? Promise.resolve();
    const next = previous.then(work).catch((error) => {
      const run = runs.get(message.runId);
      if (run) fail(run, error);
      else post({ type: 'failed', runId: message.runId, error: String((error as Error)?.stack ?? error) });
    });
    queues.set(message.runId, next);
    void next.then(() => { if (queues.get(message.runId) === next) queues.delete(message.runId); });
  });
  post({ type: 'ready' });
}

if (parentPort && (workerData as WorkerData | undefined)?.prelude) sandbox();
