import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import type { DatabaseSync } from 'node:sqlite';
import { log } from './logger';

const contexts = new AsyncLocalStorage<string>();
let nextContext = 0;
const recent: Array<{ operation: string; durationMs: number; context?: string; endedAt: number }> = [];
type Sink = (event: string, details: Record<string, unknown>) => void;
const sink: Sink = (event, details) => log.warn('performance', event, details);
// Diagnostics must never replace a successful result or the original failure.
function reportSafely(report: Sink, event: string, details: Record<string, unknown>): void {
  try { report(event, details); } catch { /* Logging failure cannot break database operations. */ }
}
export function nextPerformanceContext(): string { return `request-${++nextContext}`; }
export function withPerformanceContext<T>(id: string, action: () => T): T { return contexts.run(id, action); }

/** Time actual synchronous work, without recording SQL parameters or credential commands. */
export function timedSync<T>(operation: string, action: () => T, report: Sink = sink, thresholdMs = 100): T {
  const start = performance.now();
  let failed = false;
  try { return action(); }
  catch (error) { failed = true; throw error; }
  finally {
    const durationMs = performance.now() - start;
    if (durationMs >= thresholdMs) {
      const detail = { operation, durationMs: Math.round(durationMs), context: contexts.getStore(), endedAt: Date.now() };
      recent.push(detail); if (recent.length > 16) recent.shift();
      // Stack identifies the owning code; SQL strings and their values stay private.
      const stack = new Error().stack?.split('\n').slice(2, 7).join('\n');
      reportSafely(report, 'slow synchronous operation', { ...detail, failed, stack });
    }
  }
}

const instrumented = new WeakSet<DatabaseSync>();
export function instrumentDatabase(database: DatabaseSync, name: string, report: Sink = sink, thresholdMs = 100): DatabaseSync {
  if (instrumented.has(database)) return database;
  instrumented.add(database);
  const prepare = database.prepare.bind(database);
  const exec = database.exec.bind(database);
  const label = (sql: string) => createHash('sha256').update(sql).digest('hex').slice(0, 12);
  database.exec = sql => timedSync(`${name}.exec:${label(sql)}`, () => exec(sql), report, thresholdMs);
  database.prepare = sql => {
    const query = label(sql);
    const statement = timedSync(`${name}.prepare:${query}`, () => prepare(sql), report, thresholdMs);
    for (const method of ['get', 'all', 'run'] as const) {
      const original = statement[method].bind(statement);
      // Native SQLite methods require the native receiver. Preserve overloads
      // while timing both direct prepares and the application's statement cache.
      Object.defineProperty(statement, method, { value: (...args: unknown[]) => timedSync(
        `${name}.${method}:${query}`, () => Reflect.apply(original, statement, args), report, thresholdMs,
      ), configurable: true });
    }
    return statement;
  };
  return database;
}

const stalls: Array<{ start: number; end: number }> = [];
let monitorDueAt: number | undefined;
let monitorThresholdMs = 250;

/** A timer may run before the monitor's delayed callback. Include that outstanding interval. */
export function stalledDuring(start: number, end = Date.now()): boolean {
  return stalledTimeDuring(start, end) > 0;
}

/** Wall-clock time unavailable for keepalives. Clip both recorded and outstanding stalls
 * to the caller's observation window so repeated sweeps cannot credit the same time twice. */
export function stalledTimeDuring(start: number, end: number): number {
  if (end <= start) return 0;
  let elapsed = 0;
  let cursor = start;
  for (const stall of stalls) {
    elapsed += Math.max(0, Math.min(end, stall.end) - Math.max(cursor, stall.start));
    cursor = Math.max(cursor, stall.end);
  }
  if (monitorDueAt !== undefined && end - monitorDueAt >= monitorThresholdMs) {
    elapsed += Math.max(0, end - Math.max(cursor, monitorDueAt));
  }
  return elapsed;
}

function readThreadCpu(): NodeJS.CpuUsage | undefined {
  try { return process.threadCpuUsage?.(); } catch { return undefined; }
}

/** Logs long event-loop stalls alongside recent synchronous operations, including idle stalls. */
export function startEventLoopDiagnostics(report: Sink = sink, intervalMs = 1000, thresholdMs = 250): () => void {
  const histogram = monitorEventLoopDelay({ resolution: 20 });
  histogram.enable();
  let previous = performance.now();
  let previousUtilization = performance.eventLoopUtilization();
  let cpu = readThreadCpu();
  let faults = process.resourceUsage().majorPageFault;
  monitorDueAt = Date.now() + intervalMs; monitorThresholdMs = thresholdMs;
  const timer = setInterval(() => {
    const now = performance.now();
    const delayMs = Math.max(histogram.max / 1e6, now - previous - intervalMs);
    const utilization = performance.eventLoopUtilization(previousUtilization);
    previousUtilization = performance.eventLoopUtilization();
    const wallMs = now - previous;
    previous = now; histogram.reset();
    const end = Date.now();
    const thread = readThreadCpu();
    const majorFaults = process.resourceUsage().majorPageFault;
    monitorDueAt = end + intervalMs;
    if (delayMs >= thresholdMs) {
      stalls.push({ start: end - Math.min(wallMs, delayMs), end });
      if (stalls.length > 64) stalls.shift();
      const { rss, heapUsed } = process.memoryUsage();
      reportSafely(report, 'event loop stalled', {
        delayMs: Math.round(delayMs), utilization: utilization.utilization,
        wallMs: Math.round(wallMs), majorPageFaults: majorFaults - faults, rss, heapUsed,
        ...(thread && cpu ? { threadCpuMs: Math.round((thread.user + thread.system - cpu.user - cpu.system) / 1000) } : {}),
        recentSync: recent.filter(item => end - item.endedAt < 60_000),
      });
    }
    cpu = thread; faults = majorFaults;
  }, intervalMs);
  timer.unref();
  return () => { clearInterval(timer); histogram.disable(); monitorDueAt = undefined; stalls.length = 0; };
}
