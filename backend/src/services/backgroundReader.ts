import path from 'node:path';
import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from 'node:worker_threads';
import { log } from './logger';
import type { HumanActivity, MaintenanceWork, MaintenanceWorkQuery } from './metaAgent/maintenanceCoordinator';
import type { ConversationRow } from './companion/sources/michi';

declare const __MICHIBUNDLE__: boolean | undefined;
/** From when the worker starts it: a later answer misses its round, and the next read takes it instead of reading again. */
const SOFT_DEADLINE_MS = 20_000;
/** From when it is sent: a read still running then holds a native statement that may never end, so the worker stops. */
const HARD_DEADLINE_MS = 120_000;
const RESTART_DELAY_MS = 5_000;
const SLOW_MS = 1_000;

export type BackgroundReadRequest =
  | { id: number; kind: 'maintenanceWork'; records: readonly MaintenanceWorkQuery[]; now: number; activity: HumanActivity }
  | { id: number; kind: 'companionConversations'; ownerUserId: string; now: number };
type BackgroundRead = BackgroundReadRequest extends infer Request ? Request extends unknown ? Omit<Request, 'id'> : never : never;
export type BackgroundReadReply = { id: number; started: true } | { id: number; result?: unknown; error?: string; durationMs: number };

interface PendingRead {
  id: number;
  kind: BackgroundRead['kind'];
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  /** Failed by its soft deadline; the worker still runs it. */
  missed: boolean;
  soft?: NodeJS.Timeout;
  hard: NodeJS.Timeout;
}

/**
 * Background discovery in a worker thread with its own read-only connection
 * (backgroundReadWorker.ts), so a slow database, e.g. on a computer that is
 * swapping, delays background work instead of every request a window waits
 * for. A reader serves one consumer and runs one read at a time; a read that
 * answers late fails its round and its answer serves the next one, and
 * nothing runs on this thread.
 */
export class BackgroundReader {
  private worker: Worker | null = null;
  private port: MessagePort | null = null;
  private stopping: Promise<void> | null = null;
  private retryAfter = 0;
  private closed = false;
  private nextId = 0;
  private current: PendingRead | null = null;
  /** The answer of a read that missed its round, for the next read; a read slower than the soft deadline still delivers. */
  private late: { kind: BackgroundRead['kind']; at: number; value: unknown } | null = null;

  constructor(private readonly dbPath: string, private readonly options: {
    clock?: () => number;
    /** The worker answers on `replies` (it gets it in workerData.port). */
    workerFactory?: (dbPath: string, replies: MessagePort) => Worker;
    softDeadlineMs?: number;
    hardDeadlineMs?: number;
  } = {}) {}

  maintenanceWork(records: readonly MaintenanceWorkQuery[], now: number, activity: HumanActivity): Promise<MaintenanceWork> {
    return this.read({ kind: 'maintenanceWork', records, now, activity }) as Promise<MaintenanceWork>;
  }

  companionConversations(ownerUserId: string, now: number): Promise<ConversationRow[]> {
    return this.read({ kind: 'companionConversations', ownerUserId, now }) as Promise<ConversationRow[]>;
  }

  /** Fails what is pending at once; waits at most 250 ms for the worker, which a native statement can keep running. */
  async close(): Promise<void> {
    this.closed = true;
    this.stop(new Error('Background reader stopped'));
    await Promise.race([this.stopping, new Promise<void>((resolve) => { setTimeout(resolve, 250).unref(); })]);
  }

  private clock(): number { return (this.options.clock ?? Date.now)(); }

  private read(request: BackgroundRead): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('Background reader is closed'));
    this.drain();
    const late = this.late;
    this.late = null;
    if (late && late.kind === request.kind && this.clock() - late.at <= (this.options.hardDeadlineMs ?? HARD_DEADLINE_MS)) return Promise.resolve(late.value);
    if (this.current) return Promise.reject(new Error('Background read still running'));
    let worker: Worker;
    try { worker = this.start(); } catch (error) { return Promise.reject(error); }
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const hard = setTimeout(() => this.expire(id, 'hard'), this.options.hardDeadlineMs ?? HARD_DEADLINE_MS);
      this.current = { id, kind: request.kind, resolve, reject, missed: false, hard };
      worker.ref();
      try { worker.postMessage({ ...request, id }); }
      catch (error) { this.stop(error instanceof Error ? error : new Error(String(error))); }
    });
  }

  private start(): Worker {
    if (this.worker) return this.worker;
    if (this.stopping || this.clock() < this.retryAfter) throw new Error('Background reader is recovering');
    const { port1, port2 } = new MessageChannel();
    const bundled = typeof __MICHIBUNDLE__ !== 'undefined' && __MICHIBUNDLE__;
    const worker = this.options.workerFactory?.(this.dbPath, port2) ?? new Worker(path.join(__dirname, bundled ? 'backgroundReadWorker.js' : 'backgroundReadWorker.ts'), {
      workerData: { dbPath: this.dbPath, port: port2 },
      transferList: [port2],
      ...(!bundled ? { execArgv: ['--require', 'ts-node/register/transpile-only'] } : {}),
    });
    this.worker = worker;
    this.port = port1;
    port1.on('message', (reply: BackgroundReadReply) => this.receive(reply));
    port1.unref();
    worker.unref();
    worker.on('error', error => this.stop(error, worker));
    worker.on('exit', code => this.stop(new Error(`Background read worker exited (${code})`), worker));
    return worker;
  }

  private receive(reply: BackgroundReadReply): void {
    const current = this.current;
    if (!current || current.id !== reply.id) return;
    if ('started' in reply) {
      current.soft = setTimeout(() => this.expire(reply.id, 'soft'), this.options.softDeadlineMs ?? SOFT_DEADLINE_MS);
      return;
    }
    clearTimeout(current.hard);
    clearTimeout(current.soft);
    this.current = null;
    this.worker?.unref();
    if (reply.durationMs >= SLOW_MS) log.warn('performance', 'background read slow', { kind: current.kind, durationMs: Math.round(reply.durationMs), missed: current.missed });
    if (!current.missed) {
      if (reply.error) current.reject(new Error(reply.error)); else current.resolve(reply.result);
    } else if (!reply.error) {
      this.late = { kind: current.kind, at: this.clock(), value: reply.result };
    }
  }

  /** Replies already delivered to the port but not yet dispatched, e.g. while this thread was blocked. */
  private drain(): void {
    for (let message = this.port && receiveMessageOnPort(this.port); message; message = this.port && receiveMessageOnPort(this.port)) {
      this.receive(message.message as BackgroundReadReply);
    }
  }

  /** A deadline judges the worker, not this thread: an answer already delivered while this thread was blocked still counts. */
  private expire(id: number, deadline: 'soft' | 'hard'): void {
    this.drain();
    const current = this.current;
    if (!current || current.id !== id) return;
    if (deadline === 'hard') { this.stop(new Error('Background read timed out')); return; }
    if (!current.missed) { current.missed = true; current.reject(new Error('Background read timed out')); }
  }

  private stop(error: Error, worker = this.worker): void {
    if (!worker || this.worker !== worker) return;
    this.worker = null;
    this.port?.close();
    this.port = null;
    this.retryAfter = this.clock() + RESTART_DELAY_MS;
    const current = this.current;
    this.current = null;
    if (current) {
      clearTimeout(current.hard);
      clearTimeout(current.soft);
      if (!current.missed) current.reject(error);
    }
    this.stopping = worker.terminate().then(() => {}, () => {}).finally(() => { this.stopping = null; });
  }
}
