import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { log } from '../../logger';
import { quickjsWasmPath } from '../scriptMeta';
import type { WorkerEvent, WorkerRequest } from './protocol';

declare const __MICHIBUNDLE__: boolean | undefined;

/**
 * The main thread's side of the sandbox worker (runner/worker.ts): one
 * worker for every run, started on first use. Each open is a VM of its own
 * in the worker, whose events reach that open's listener only, so when a
 * run replaces its VM (edit and continue) the old one's late snapshot,
 * effect or idle is dropped. When the worker dies, every open VM hears
 * `failed` (with `crashed`), and the next open starts a new worker.
 */
export interface VmListener {
  (event: Exclude<WorkerEvent, { type: 'ready' }>, crashed?: boolean): void;
}

export interface VmPool {
  open(runId: string, listener: VmListener): VmSession;
  /** Stops the worker (shutdown, tests). */
  close(): Promise<void>;
}

export interface VmSession {
  send(request: WorkerRequest): void;
  /** Disposes the run's VM and stops listening. */
  close(): void;
}

function bundled(): boolean {
  return typeof __MICHIBUNDLE__ !== 'undefined' && __MICHIBUNDLE__;
}

/** The prelude's file: dist/workflowPrelude.js beside the bundle, else this directory's prelude.js. */
export function preludePath(): string {
  const beside = join(__dirname, 'workflowPrelude.js');
  return bundled() && existsSync(beside) ? beside : join(__dirname, 'prelude.js');
}

let version: string | undefined;

/**
 * A snapshot restores only into the same engine and prelude (its pointers
 * and function table refer to them): the sha256 of quickjs.wasm and of the
 * prelude, 16 hex each.
 */
export function runnerVersion(): string {
  const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16);
  version ??= `qjs:${hash(quickjsWasmPath())}+prelude:${hash(preludePath())}`;
  return version;
}

export class WorkerVmPool implements VmPool {
  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  /** By VM id (`<runId>#<n>`), each open its own: a closed VM's late events find no listener. */
  private readonly listeners = new Map<string, { runId: string; listener: VmListener }>();
  private opened = 0;

  constructor(private readonly options: { prelude?: string } = {}) {}

  private start(): { worker: Worker; ready: Promise<void> } {
    if (this.worker && this.ready) return { worker: this.worker, ready: this.ready };
    const file = join(__dirname, bundled() ? 'workflowRunnerWorker.js' : 'worker.ts');
    const worker = new Worker(file, {
      workerData: { wasmPath: quickjsWasmPath(), prelude: this.options.prelude ?? readFileSync(preludePath(), 'utf8') },
      ...(!bundled() ? { execArgv: ['--require', 'ts-node/register/transpile-only'] } : {}),
    });
    this.worker = worker;
    this.ready = new Promise<void>((resolve) => {
      const onReady = (event: WorkerEvent) => {
        if (event.type !== 'ready') return;
        worker.off('message', onReady);
        resolve();
      };
      worker.on('message', onReady);
    });
    worker.on('message', (event: WorkerEvent) => {
      if (event.type === 'ready') return;
      const entry = this.listeners.get(event.runId);
      entry?.listener({ ...event, runId: entry.runId });
    });
    const crash = (error: unknown) => {
      if (this.worker !== worker) return;
      this.worker = null;
      this.ready = null;
      const listeners = [...this.listeners.values()];
      this.listeners.clear();
      if (listeners.length) log.warn('chat', 'workflow sandbox worker ended', { error: String((error as Error)?.message ?? error), runs: listeners.length });
      for (const { runId, listener } of listeners) listener({ type: 'failed', runId, error: 'The workflow sandbox stopped' }, true);
    };
    worker.on('error', crash);
    worker.on('exit', (code) => crash(new Error(`exit ${code}`)));
    worker.unref();
    return { worker, ready: this.ready };
  }

  open(runId: string, listener: VmListener): VmSession {
    const { worker, ready } = this.start();
    const vmId = `${runId}#${++this.opened}`;
    this.listeners.set(vmId, { runId, listener });
    let closed = false;
    return {
      send: (request) => {
        if (closed) return;
        // Copied, not transferred: a snapshot read from the database may share its buffer.
        void ready.then(() => { if (this.worker === worker) worker.postMessage({ ...request, runId: vmId }); });
      },
      close: () => {
        if (closed) return;
        closed = true;
        this.listeners.delete(vmId);
        void ready.then(() => { if (this.worker === worker) worker.postMessage({ type: 'dispose', runId: vmId } satisfies WorkerRequest); });
      },
    };
  }

  async close(): Promise<void> {
    const worker = this.worker;
    this.worker = null;
    this.ready = null;
    this.listeners.clear();
    if (worker) await worker.terminate();
  }
}
