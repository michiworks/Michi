/**
 * waitFor() (design §5, plan §3.1): the wait executor and its scheduler.
 *
 * A wait is a workflow_waits row (store.ts) and, while this process drives
 * its run, a waiter here that settles the step. Every 30 s the scheduler
 * takes the open waits of those runs that are due (next_check_at) and asks
 * their source (sources/cr.ts, pipeline.ts, time.ts); a wait whose event
 * came settles with it, one past give_up_at settles with null. Only the
 * process holding the scheduler lease checks (the scheduled jobs' lease, as
 * the Companion does), so two backends on one data directory never both poll.
 *
 * CR and pipeline checks go through review provider, which needs the Authentication
 * session. While it is expired (this computer's Authentication check, the one the
 * Companion and the Topbar read, says so, or a check fails the way an
 * expired session does: runExternalPoll answers auth_expired, or the
 * source's own error reads so to looksLikeAuthenticationFailure) their waits pause:
 * no checks, paused_since set, the card says "Paused · Authentication expired".
 * Once Authentication is back (the check says valid, or a check goes through),
 * give_up_at moves on by the time paused and checks go on. A review provider
 * that is missing or will not start while Authentication's state is unknown is a
 * failed check, not a pause: it still counts toward give_up_at.
 * Timers (`time`) need no Authentication and never pause.
 *
 * Check now and Stop waiting (U5) come from the watch node: checkNow checks
 * one wait at once, a paused one after checking Authentication again; stop settles
 * it skipped, so waitFor() returns null.
 */
import type { WorkflowWaitSource, WorkflowWatchDto } from 'michi-shared';
import { log } from '../../logger';
import type {
  WorkflowEffectContext,
  WorkflowEffectOutcome,
  WorkflowRunRef,
  WorkflowWaitCheckNow,
  WorkflowWaitExecutor,
  WorkflowWaitRequest,
} from '../executors';
import { SqliteWaitStore, type WaitRow, type WaitStore } from './store';

/** What a source makes of a script's query: the query it keeps and what the card says it waits for, or why it cannot. */
export type WaitQueryCheck<Q> = { ok: true; query: Q; label: string; link: string | null } | { ok: false; error: string };

export interface WaitCheckInput<Q> {
  query: Q;
  /** What the first look saw, kept between checks; null before it. */
  since: unknown;
  /** When the wait began. */
  startedAt: number;
  now: number;
  signal: AbortSignal;
}

export interface WaitCheckResult {
  /** The event waitFor() returns; absent while it has not come. */
  event?: unknown;
  /** What later checks compare with, when it changed. */
  since?: unknown;
  outcome: WorkflowWatchDto['lastOutcome'];
}

export interface WaitSource<Q = unknown> {
  /** Checked through review provider, behind Authentication: its checks pause while the session is expired. */
  external: boolean;
  /** Between two checks. */
  intervalMs: number;
  parse(query: unknown): WaitQueryCheck<Q>;
  /** When the first check is due: at once, or the time a timer waits for. */
  firstCheckAt(query: Q, startedAt: number): number;
  /** Throws CompanionToolError (or any error) when it could not look. */
  check(input: WaitCheckInput<Q>): Promise<WaitCheckResult>;
}

export interface WaitSchedulerDeps {
  /** A source left out (cr and pipeline in cloud mode) fails its waits with a sentence. */
  sources: Partial<Record<WorkflowWaitSource, WaitSource>>;
  /** This computer's Authentication check (authStatus.ts). */
  /** Whether this process holds the scheduler lease. */
  isLeaseHolder: () => boolean;
  store?: WaitStore;
  now?: () => number;
  /** 30 s. */
  tickMs?: number;
  /** Ticks on their own (default); tests call tick(). */
  autoTick?: boolean;
  /** Run on close, after the last check (the MCP pool). */
  dispose?: () => Promise<void>;
}

const TICK_MS = 30_000;
/** Checks one tick makes at most; the rest are still due on the next. */
const CHECKS_PER_TICK = 10;
const MINUTE_MS = 60_000;

interface Waiter {
  id: string;
  run: WorkflowRunRef;
  row: WaitRow;
  source: WaitSource;
  ctx: Omit<WorkflowEffectContext, 'role' | 'roleName'>;
  resolve: (outcome: WorkflowEffectOutcome) => void;
  done: boolean;
  /** Why the last check could not look, until one does. */
  failure: string | null;
}

function waiterId(runId: string, key: string): string {
  return `${runId}\u0000${key}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A span to the minute: "45m", "22h 48m", "3d 4h". */
export function spanText(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / MINUTE_MS));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  return hours % 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : `${Math.floor(hours / 24)}d`;
}

const OUTCOMES: ReadonlySet<string> = new Set(['idle', 'new-activity', 'terminal-state']);

function watchOf(row: WaitRow): WorkflowWatchDto {
  return {
    polls: row.polls,
    lastPollAt: row.lastCheckAt ?? 0,
    lastOutcome: row.lastOutcome && OUTCOMES.has(row.lastOutcome) ? row.lastOutcome as WorkflowWatchDto['lastOutcome'] : 'idle',
    label: row.label,
    ...(row.link ? { link: row.link } : {}),
    ...(row.pausedSince === null && row.doneAt === null ? { nextCheckAt: row.nextCheckAt } : {}),
    ...(row.giveUpAt !== null ? { giveUpAt: row.giveUpAt } : {}),
  };
}

/** The card's lines while checks are paused: the time left to give up is kept, not spent. */
function pausedText(row: WaitRow): { node: string; run: string } {
  const left = row.giveUpAt !== null && row.pausedSince !== null ? spanText(row.giveUpAt - row.pausedSince) : null;
  return {
    node: left ? `Authentication expired · checks paused, ${left} left kept` : 'Authentication expired · checks paused',
    run: left ? `Authentication expired · the ${left} left resumes after you sign in` : 'Authentication expired · checks resume after you sign in',
  };
}

export class WorkflowWaitScheduler implements WorkflowWaitExecutor {
  private readonly store: WaitStore;
  private readonly now: () => number;
  private readonly waiters = new Map<string, Waiter>();
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Ticks and Check now, one at a time. */
  private chain: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(private readonly deps: WaitSchedulerDeps) {
    this.store = deps.store ?? new SqliteWaitStore();
    this.now = deps.now ?? Date.now;
  }

  async wait(ctx: Omit<WorkflowEffectContext, 'role' | 'roleName'>, request: WorkflowWaitRequest): Promise<WorkflowEffectOutcome> {
    const source = this.deps.sources[request.source];
    if (!source) return { status: 'failed', error: `waitFor('${request.source}') is not available in this Michi` };
    const parsed = source.parse(request.query);
    if (!parsed.ok) return { status: 'failed', error: `waitFor('${request.source}'): ${parsed.error}` };
    if (ctx.signal.aborted) return { status: 'cancelled', error: 'cancelled' };
    const id = waiterId(ctx.run.runId, ctx.key);
    let row = this.store.get(ctx.run.runId, ctx.key);
    // Taken up again after it ended (the process stopped before the step settled): the same answer.
    if (row && row.doneAt !== null) return row.query.end ?? { status: 'completed', value: null };
    if (!row) {
      const startedAt = ctx.attach?.startedAt ?? this.now();
      const timeoutMs = request.source !== 'time' && request.timeoutMin && request.timeoutMin > 0 ? Math.round(request.timeoutMin * MINUTE_MS) : null;
      row = {
        runId: ctx.run.runId, effectKey: ctx.key, source: request.source, query: { query: parsed.query, startedAt, since: null },
        label: parsed.label, link: parsed.link, nextCheckAt: source.firstCheckAt(parsed.query, startedAt),
        giveUpAt: timeoutMs !== null ? startedAt + timeoutMs : null, lastCheckAt: null, lastOutcome: null, polls: 0, pausedSince: null, doneAt: null,
      };
      this.store.insert(row);
    }
    const previous = this.waiters.get(id);
    if (previous) {
      // Asked again while one waits (a sandbox that restarted): the newer one answers.
      previous.done = true;
      previous.resolve({ status: 'cancelled', error: 'cancelled' });
    }
    const known = row;
    return new Promise<WorkflowEffectOutcome>((resolve) => {
      const waiter: Waiter = { id, run: ctx.run, row: known, source, ctx, resolve, done: false, failure: null };
      this.waiters.set(id, waiter);
      ctx.signal.addEventListener('abort', () => this.finish(waiter, { status: 'cancelled', error: 'cancelled' }, 'stopped'), { once: true });
      this.report(waiter);
      this.startTimer();
      // The first look comes now rather than a tick later.
      if (this.deps.autoTick !== false) setImmediate(() => { void this.tick(); });
    });
  }

  async checkNow(run: WorkflowRunRef, key: string): Promise<WorkflowWaitCheckNow> {
    const waiter = this.waiters.get(waiterId(run.runId, key));
    if (!waiter || waiter.done) return 'not_waiting';
    if (!this.deps.isLeaseHolder()) return 'not_owner';
    return this.serial(async (): Promise<WorkflowWaitCheckNow> => {
      if (waiter.done) return 'not_waiting';
      await this.check(waiter);
      return 'checked';
    });
  }

  stop(run: WorkflowRunRef, key: string): boolean {
    const waiter = this.waiters.get(waiterId(run.runId, key));
    if (!waiter || waiter.done) return false;
    this.finish(waiter, { status: 'skipped', error: 'Stopped waiting' }, 'stopped');
    return true;
  }

  /** One pass: follow Authentication, then check what is due. */
  tick(): Promise<void> {
    return this.serial(() => this.runTick());
  }

  /** Stops ticking; open waits stay as stored for the next process. */
  async close(): Promise<void> {
    this.closed = true;
    this.stopTimer();
    await this.chain.catch(() => {});
    await this.deps.dispose?.();
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.then(work, work);
    this.chain = next.catch(() => {});
    return next;
  }

  private async runTick(): Promise<void> {
    if (this.closed || this.waiters.size === 0 || !this.deps.isLeaseHolder()) return;
    const runIds = [...new Set([...this.waiters.values()].map((waiter) => waiter.run.runId))];
    for (const { runId, effectKey } of this.store.due(this.now(), runIds, CHECKS_PER_TICK)) {
      const waiter = this.waiters.get(waiterId(runId, effectKey));
      if (!waiter || waiter.done) continue;
      await this.check(waiter);
    }
  }

  /** One look at one wait. */
  private async check(waiter: Waiter): Promise<void> {
    const { row, source } = waiter;
    const input = { query: row.query.query, since: row.query.since ?? null, startedAt: row.query.startedAt, now: this.now(), signal: waiter.ctx.signal };
    const looked: { result?: WaitCheckResult; error?: string } = {};
    let failure: { category: string; detail: string } | null = null;
    try { looked.result = await source.check(input); } catch (error) { failure = { category: 'tool_error', detail: errorText(error) }; }
    if (waiter.done) return;
    const at = this.now();
    if (failure?.category === 'aborted') return;
    // A look went through: Authentication is back, if it was out.
    if (row.pausedSince !== null) this.resume(waiter, at, false);
    row.polls += 1;
    row.lastCheckAt = at;
    const result = looked.result;
    if (failure || !result) {
      row.lastOutcome = 'error';
      waiter.failure = failure?.detail ?? 'The check did not answer';
      log.warn('chat', 'workflow wait check failed', { runId: row.runId, source: row.source, category: failure?.category ?? 'none' });
    } else {
      row.lastOutcome = result.outcome;
      waiter.failure = null;
      if (result.since !== undefined) row.query = { ...row.query, since: result.since };
      if (result.event !== undefined) {
        this.finish(waiter, { status: 'completed', value: result.event }, result.outcome);
        return;
      }
    }
    if (row.giveUpAt !== null && at >= row.giveUpAt) {
      this.finish(waiter, { status: 'completed', value: null }, 'gave-up');
      return;
    }
    row.nextCheckAt = Math.min(at + source.intervalMs, row.giveUpAt ?? Number.POSITIVE_INFINITY);
    this.save(waiter);
  }

  /** Checks stop until Authentication is back; a look is tried again an interval on, in case Authentication's own check cannot tell. */
  private pause(waiter: Waiter, at: number): void {
    const { row } = waiter;
    row.nextCheckAt = at + waiter.source.intervalMs;
    if (row.pausedSince === null) row.pausedSince = at;
    this.save(waiter);
  }

  /** Authentication is back: give_up_at moves on by the time paused; `now` checks it this tick. */
  private resume(waiter: Waiter, at: number, now: boolean): void {
    const { row } = waiter;
    if (row.pausedSince === null) return;
    if (row.giveUpAt !== null) row.giveUpAt += Math.max(0, at - row.pausedSince);
    row.pausedSince = null;
    if (now) row.nextCheckAt = at;
    this.save(waiter);
  }

  private finish(waiter: Waiter, outcome: WorkflowEffectOutcome, lastOutcome: string): void {
    if (waiter.done) return;
    waiter.done = true;
    if (this.waiters.get(waiter.id) === waiter) this.waiters.delete(waiter.id);
    const { row } = waiter;
    row.doneAt = this.now();
    row.lastOutcome = lastOutcome;
    row.query = { ...row.query, end: outcome };
    try { this.store.save(row); } catch (error) {
      log.warn('chat', 'workflow wait could not be saved', { runId: row.runId, error: errorText(error) });
    }
    if (this.waiters.size === 0) this.stopTimer();
    waiter.resolve(outcome);
  }

  private save(waiter: Waiter): void {
    try { this.store.save(waiter.row); } catch (error) {
      log.warn('chat', 'workflow wait could not be saved', { runId: waiter.row.runId, error: errorText(error) });
    }
    this.report(waiter);
  }

  private report(waiter: Waiter): void {
    if (waiter.done) return;
    const { row } = waiter;
    waiter.ctx.progress({
      watch: watchOf(row),
      paused: row.pausedSince !== null ? pausedText(row) : undefined,
      statusMessage: waiter.failure ? `The last check failed: ${waiter.failure}` : undefined,
    });
  }

  private startTimer(): void {
    if (this.timer || this.closed || this.deps.autoTick === false) return;
    this.timer = setInterval(() => { void this.tick(); }, this.deps.tickMs ?? TICK_MS);
    this.timer.unref?.();
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
