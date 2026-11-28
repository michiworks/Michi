/**
 * Delivers the wakes Michi owes chats (wakeStore.ts): one requested turn per
 * wakes row, started through ChatHub.startRequestedSelfTurn with the row's id
 * as the turn id, so a turn is never started twice.
 *
 * A delivery resolves once the turn has begun (its turns row is committed),
 * never when it ends. Busy is not a failure: a chat that is not free
 * (ParentSessionBusyError) is waited for with ChatHub.whenFree, and a session
 * released or replaced before the start (SessionChangedError) is opened again
 * at once; neither counts an attempt. Any other failure counts one, and is
 * retried with jittered backoff that starts at one minute and doubles (capped
 * at an hour, which five attempts never reach: about a quarter of an hour in
 * all); the fifth settles
 * the wake undeliverable and raises one notice. Shutdown and a Stop are not
 * failures: shutdown leaves the wake pending, a Stop withdraws it.
 *
 * Nothing is delivered before open(), the boot gate (server.ts): schedule()
 * before it only records the id. Session opens are bounded dispatcher-wide
 * (WAKE_SESSION_OPENS), whatever the boot stagger.
 *
 * `committing` holds the ids whose start passed shouldStart and has not yet
 * resolved or rejected: their turn is about to begin, so a Stop cancels the
 * turn (ChatHub.cancel reserves the id) instead of settling the row, and a
 * structure settle leaves them to their delivery. settleWake itself does not
 * know these ids, and markBegun cannot undo a settle of a run_end wake (its
 * Watch stays undeliverable), so every settle of a pending wake after open()
 * goes through this dispatcher: a source's own withdrawal through withdraw()
 * or withdrawSource().
 */
import type { WorkspaceStructureChangedEvent, WorkspaceStructureOp } from 'michi-shared';
import { TurnGuardError, type ChatHub } from '../../agents/chatHub';
import { ParentSessionBusyError, SessionChangedError, startUnderRestoreLock } from '../../agents/requestedTurnStart';
import type { AgentSession } from '../../agents/types';
import type { ChatTargetUnavailable } from '../chatTarget';
import { log } from '../logger';
import type { RenderedWake, WakeSource, WakeSourceRegistry, WakeVerdict } from './wakeSources';
import {
  WAKE_SOURCE_KINDS, getWake, listPendingWakes, markBegun, recordWakeFailure, settleOrphanedWakeWatches, settleWake,
  withdrawCallerWakes, withdrawSourceWakes, type WakeRecord, type WakeSourceKind,
} from './wakeStore';

export interface WakeDispatcherDeps {
  hub: Pick<ChatHub, 'startRequestedSelfTurn' | 'whenFree' | 'isShuttingDown' | 'requestedTurnStatus' | 'cancel'>;
  ensureSession(input: { ownerUserId: string; workspaceId: string; nodeId: string }): Promise<AgentSession | null>;
  acquireRestoreLock(nodeId: string): Promise<() => void>;
  isLiveSession(session: AgentSession): boolean;
  /** chatTargetUnavailable(getNode(nodeId), workspaceId) in production. */
  targetUnavailable(nodeId: string, workspaceId: string): ChatTargetUnavailable | null;
  sources: WakeSourceRegistry;
  /** The notice for a wake that ran out of attempts (AttentionService.wakeUndeliverable). */
  notifyUndeliverable(wake: WakeRecord, detail: string): void;
  now?(): number;
  /** Arms a one-shot timer that must not hold the process open; returns its cancel. */
  setTimer?(fn: () => void, ms: number): () => void;
  random?(): number;
}

export const WAKE_MAX_ATTEMPTS = 5;
/** The same first delay as the Agent Run delivery retries had (agentRunRetention.ts). */
export const WAKE_BACKOFF_INITIAL_MS = 60_000;
export const WAKE_BACKOFF_MAX_MS = 60 * 60_000;
/** ±20 %: a shared failure (expired auth) does not retry every wake in lockstep. */
export const WAKE_BACKOFF_JITTER = 0.2;
/** open() starts the pending wakes this far apart, in creation order. */
export const WAKE_BOOT_STAGGER_MS = 100;
/** Concurrent ensureSession calls, dispatcher-wide: each can spawn a runtime. */
export const WAKE_SESSION_OPENS = 3;
/** Consecutive SessionChangedError re-opens in one delivery before one counts as a failure. */
export const WAKE_SESSION_CHANGED_LIMIT = 5;

const PAGE = 100;
/** Structure changes that can leave a wake's target archived, in the Trash, moved or gone. */
const RETIRING_OPS: ReadonlySet<WorkspaceStructureOp> = new Set<WorkspaceStructureOp>(['archived', 'deleted', 'purged', 'moved']);

/** What one attempt asks the delivery loop to do next. */
type AttemptNext = 'done' | 'again' | 'session_changed';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isVerdict(value: RenderedWake | WakeVerdict): value is WakeVerdict {
  return typeof (value as WakeVerdict).state === 'string';
}

function defaultTimer(fn: () => void, ms: number): () => void {
  const timer = setTimeout(fn, Math.max(0, ms));
  timer.unref?.();
  return () => clearTimeout(timer);
}

/** A counting semaphore: at most `size` holders, the rest wait in arrival order. */
class Semaphore {
  private held = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly size: number) {}

  async acquire(): Promise<() => void> {
    if (this.held >= this.size) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.held += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      // The slot passes straight to the next waiter, so `held` stays counted for it.
      if (next) next();
      else this.held -= 1;
    };
  }
}

export class WakeDispatcher {
  private readonly hub: WakeDispatcherDeps['hub'];
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => () => void;
  private readonly random: () => number;
  private readonly sessionOpens = new Semaphore(WAKE_SESSION_OPENS);
  /** Deliveries in flight, by wake id: a second schedule() joins the first. */
  private readonly inFlight = new Map<string, Promise<void>>();
  /** One armed timer per wake id (a backoff retry or the boot stagger). */
  private readonly timers = new Map<string, () => void>();
  /** Wake id -> chat id, from shouldStart returning true until the start settles. */
  private readonly committing = new Map<string, string>();
  /** Ids scheduled before open(). */
  private readonly deferred = new Set<string>();
  private opened = false;
  private stopped = false;

  constructor(private readonly deps: WakeDispatcherDeps) {
    this.hub = deps.hub;
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? defaultTimer;
    this.random = deps.random ?? Math.random;
  }

  /**
   * Starts (or joins) delivery of a pending wake. Before open() it records
   * the id only. A wake in backoff keeps its not_before: the call re-arms
   * its one timer instead of starting early. Never throws, never awaits the turn.
   */
  schedule(id: string): void {
    if (this.stopped) return;
    if (!this.opened) {
      this.deferred.add(id);
      return;
    }
    if (this.inFlight.has(id)) return;
    let notBefore: number | null = null;
    try {
      notBefore = getWake(id)?.notBefore ?? null;
    } catch (error) {
      log.warn('chat', 'wake not scheduled', { id, error: errorMessage(error) });
      return;
    }
    const wait = notBefore === null ? 0 : notBefore - this.now();
    if (wait > 0) this.arm(id, wait);
    else this.start(id);
  }

  /**
   * The boot gate: flushes the ids scheduled before it, then every pending
   * wake created at or before `bootAt` (which includes the rows boot
   * reconciliation wrote), in creation order, WAKE_BOOT_STAGGER_MS apart and
   * never before its not_before. Returns synchronously.
   */
  open(bootAt: number): void {
    if (this.opened || this.stopped) return;
    this.opened = true;
    const order: WakeRecord[] = [];
    const seen = new Set<string>();
    try {
      for (let after: { createdAt: number; id: string } | null = null; ;) {
        const page = listPendingWakes(bootAt, after, PAGE);
        for (const wake of page) {
          order.push(wake);
          seen.add(wake.id);
        }
        if (page.length < PAGE) break;
        const last = page[page.length - 1]!;
        after = { createdAt: last.createdAt, id: last.id };
      }
      for (const id of this.deferred) {
        if (seen.has(id)) continue;
        const wake = getWake(id);
        if (wake?.state === 'pending') order.push(wake);
      }
    } catch (error) {
      log.warn('chat', 'pending wakes not listed at open', { error: errorMessage(error) });
    }
    this.deferred.clear();
    const now = this.now();
    order.forEach((wake, index) => {
      const wait = Math.max((wake.notBefore ?? 0) - now, index * WAKE_BOOT_STAGGER_MS);
      if (wait > 0) this.arm(wake.id, wait);
      else this.start(wake.id);
    });
    if (order.length > 0) log.info('chat', 'pending wakes scheduled', { count: order.length });
  }

  /** A source switched on (Agent Runs): schedules its pending wakes, which were parked while it was off. */
  resumeKind(kind: WakeSourceKind): void {
    if (!this.opened || this.stopped) return;
    try {
      for (let after: { createdAt: number; id: string } | null = null; ;) {
        const page = listPendingWakes(Number.MAX_SAFE_INTEGER, after, PAGE);
        for (const wake of page) if (wake.sourceKind === kind) this.schedule(wake.id);
        if (page.length < PAGE) break;
        const last = page[page.length - 1]!;
        after = { createdAt: last.createdAt, id: last.id };
      }
    } catch (error) {
      log.warn('chat', 'parked wakes not resumed', { kind, error: errorMessage(error) });
    }
  }

  /**
   * ChatHub.onCancel: a Stop of `turnId` withdraws the pending wakes owed to
   * it whose source says so (withdrawOnCallerStop), silently. A wake already
   * committing is not settled: its turn is cancelled instead, so it begins
   * and ends stopped. Never throws.
   */
  callerStopped(turnId: string): void {
    try {
      const kinds = WAKE_SOURCE_KINDS.filter((kind) => this.deps.sources.get(kind)?.withdrawOnCallerStop === true);
      if (kinds.length === 0) return;
      const withdrawn = withdrawCallerWakes(turnId, kinds, new Set(this.committing.keys()), this.now());
      for (const id of withdrawn) this.disarm(id);
      for (const [id, chatId] of [...this.committing]) {
        const wake = getWake(id);
        if (wake?.callerTurnId === turnId && kinds.includes(wake.sourceKind)) this.hub.cancel(chatId, id);
      }
    } catch (error) {
      log.warn('chat', 'wakes not withdrawn on stop', { turnId, error: errorMessage(error) });
    }
  }

  /**
   * A source says the wake is no longer owed (wait_agent took the Run's
   * result, a Run's question was answered): it settles withdrawn with
   * `detail`, silently, and its retry timer goes. A wake already committing
   * is left to begin: its turn is about to run, and a withdrawn run_end
   * wake would leave its Watch undeliverable while that turn ran (markBegun
   * cannot undo that settle). True when this call withdrew it. Never throws.
   */
  withdraw(id: string, detail: string): boolean {
    if (this.committing.has(id)) return false;
    try {
      if (!settleWake(id, 'withdrawn', detail, this.now())) return false;
      this.disarm(id);
      return true;
    } catch (error) {
      log.warn('chat', 'wake not withdrawn', { id, detail, error: errorMessage(error) });
      return false;
    }
  }

  /**
   * A source's own withdrawal of every pending wake for `sourceRef` (a retry
   * that reopens a workflow run), inside the source's transaction: those not
   * committing settle withdrawn with `detail`, silently. Returns what to do
   * once that transaction commits: their retry timers go, and a wake already
   * committing has its turn cancelled (ChatHub.cancel reserves the id), so it
   * begins and ends stopped instead of saying what is no longer owed. Never throws.
   */
  withdrawSource(kind: WakeSourceKind, sourceRef: string, detail: string): () => void {
    let withdrawn: string[] = [];
    const cancelling: Array<[string, string]> = [];
    try {
      withdrawn = withdrawSourceWakes(kind, sourceRef, detail, new Set(this.committing.keys()), this.now());
      for (const [id, chatId] of this.committing) {
        const wake = getWake(id);
        if (wake?.sourceKind === kind && wake.sourceRef === sourceRef) cancelling.push([id, chatId]);
      }
    } catch (error) {
      log.warn('chat', 'source wakes not withdrawn', { kind, sourceRef, detail, error: errorMessage(error) });
    }
    return () => {
      for (const id of withdrawn) this.disarm(id);
      for (const [id, chatId] of cancelling) {
        try {
          this.hub.cancel(chatId, id);
        } catch (error) {
          log.warn('chat', 'committing wake not cancelled', { id, error: errorMessage(error) });
        }
      }
    };
  }

  /**
   * A structure frame archived, trashed, moved or purged something: every
   * pending wake whose target can no longer take the turn settles
   * undeliverable with the reason, silently. Committing wakes are left to
   * their delivery. A purge or delete can also leave a fired Watch with no
   * Parent at all (its chat's wakes row cascaded): those settle too
   * (settleOrphanedWakeWatches). Never throws.
   */
  structureChanged(frame: WorkspaceStructureChangedEvent): void {
    if (this.stopped) return;
    const retiring = frame.resync === true || frame.changes.some((change) => RETIRING_OPS.has(change.op));
    if (!retiring) return;
    if (frame.resync === true || frame.changes.some((change) => change.op === 'purged' || change.op === 'deleted')) {
      try {
        settleOrphanedWakeWatches(this.now());
      } catch (error) {
        log.warn('chat', 'orphaned wake Watches not settled', { error: errorMessage(error) });
      }
    }
    try {
      let settled = 0;
      for (let after: { createdAt: number; id: string } | null = null; ;) {
        const page = listPendingWakes(Number.MAX_SAFE_INTEGER, after, PAGE);
        for (const wake of page) {
          if (this.committing.has(wake.id)) continue;
          const reason = this.deps.targetUnavailable(wake.targetNodeId, wake.workspaceId);
          if (!reason || !settleWake(wake.id, 'undeliverable', reason, this.now())) continue;
          this.disarm(wake.id);
          settled += 1;
        }
        if (page.length < PAGE) break;
        const last = page[page.length - 1]!;
        after = { createdAt: last.createdAt, id: last.id };
      }
      if (settled > 0) log.info('chat', 'wakes of retired chats settled', { count: settled });
    } catch (error) {
      log.warn('chat', 'wakes of retired chats not settled', { error: errorMessage(error) });
    }
  }

  /** Shutdown: clears every timer and refuses new starts. Pending wakes stay pending for the next boot. */
  stop(): void {
    this.stopped = true;
    for (const cancel of this.timers.values()) cancel();
    this.timers.clear();
    this.deferred.clear();
  }

  private halted(): boolean {
    return this.stopped || this.hub.isShuttingDown();
  }

  private arm(id: string, ms: number): void {
    this.disarm(id);
    const cancel = this.setTimer(() => {
      if (this.timers.get(id) !== cancel) return;
      this.timers.delete(id);
      // The attempt that armed this retry may still be finishing: start once it has.
      const running = this.inFlight.get(id);
      if (running) void running.then(() => this.start(id));
      else this.start(id);
    }, ms);
    this.timers.set(id, cancel);
  }

  private disarm(id: string): void {
    const cancel = this.timers.get(id);
    if (!cancel) return;
    this.timers.delete(id);
    cancel();
  }

  /**
   * Starts the delivery now, unless one is in flight. A delivery that throws
   * (a store call failing past its retries) counts as one failed attempt, so
   * the wake is retried with backoff rather than left pending with no timer.
   */
  private start(id: string): void {
    if (this.stopped || this.inFlight.has(id)) return;
    this.disarm(id);
    const delivery = this.deliver(id)
      .catch((error) => {
        log.warn('chat', 'wake delivery stopped unexpectedly', { id, error: errorMessage(error) });
        this.fail(id, `dispatch_error: ${errorMessage(error)}`);
      })
      .finally(() => this.inFlight.delete(id));
    this.inFlight.set(id, delivery);
  }

  private async deliver(id: string): Promise<void> {
    let sessionChanges = 0;
    for (;;) {
      const next = await this.attempt(id);
      if (next === 'done') return;
      if (next === 'again') {
        sessionChanges = 0;
        continue;
      }
      sessionChanges += 1;
      if (sessionChanges > WAKE_SESSION_CHANGED_LIMIT) {
        this.fail(id, 'session_changed');
        return;
      }
    }
  }

  /** Settles a verdict, raising the notice when it asks for one. */
  private settleVerdict(wake: WakeRecord, verdict: WakeVerdict): void {
    const settled = settleWake(wake.id, verdict.state, verdict.detail, this.now());
    if (settled && verdict.notify && verdict.state === 'undeliverable') this.notify(wake, verdict.detail);
  }

  private notify(wake: WakeRecord, detail: string): void {
    try {
      this.deps.notifyUndeliverable(wake, detail);
    } catch (error) {
      log.warn('chat', 'undeliverable wake notice failed', { id: wake.id, error: errorMessage(error) });
    }
  }

  private async attempt(id: string): Promise<AttemptNext> {
    const wake = getWake(id);
    if (!wake || wake.state !== 'pending') return 'done';
    if (this.hub.requestedTurnStatus(id) !== null) {
      markBegun(id);
      return 'done';
    }
    if (this.halted()) return 'done';
    if (!this.opened) {
      this.deferred.add(id);
      return 'done';
    }
    const source = this.deps.sources.get(wake.sourceKind);
    // Parked: no attempt counts while its source is missing or switched off (resumeKind).
    if (!source || !source.enabled()) return 'done';
    const target = wake.targetNodeId;
    const unavailable = this.deps.targetUnavailable(target, wake.workspaceId);
    if (unavailable) {
      settleWake(id, 'undeliverable', unavailable, this.now());
      return 'done';
    }
    const unwanted = source.stillWanted(wake);
    if (unwanted) {
      this.settleVerdict(wake, unwanted);
      return 'done';
    }

    let rendered: RenderedWake | WakeVerdict;
    try {
      rendered = await source.render(wake);
    } catch (error) {
      this.fail(id, `render_failed: ${errorMessage(error)}`);
      return 'done';
    }
    if (isVerdict(rendered)) {
      this.settleVerdict(wake, rendered);
      return 'done';
    }
    if (this.halted()) return 'done';

    const sessionOwner = rendered.sessionOwnerUserId ?? wake.ownerUserId;
    if (!sessionOwner) {
      settleWake(id, 'undeliverable', 'owner_unknown', this.now());
      return 'done';
    }
    let session: AgentSession | null;
    const releaseOpen = await this.sessionOpens.acquire();
    try {
      session = await this.deps.ensureSession({ ownerUserId: sessionOwner, workspaceId: wake.workspaceId, nodeId: target });
    } catch (error) {
      releaseOpen();
      if (error instanceof ParentSessionBusyError) {
        const free = await this.hub.whenFree(target);
        return free === 'free' ? 'again' : 'done';
      }
      this.fail(id, `session_unavailable: ${errorMessage(error)}`);
      return 'done';
    }
    releaseOpen();
    if (!session) {
      this.fail(id, 'session_unavailable');
      return 'done';
    }
    if (this.halted()) return 'done';

    const release = await this.deps.acquireRestoreLock(target);
    if (this.halted()) {
      release();
      return 'done';
    }
    return this.startTurn(wake, source, rendered, session, release);
  }

  private async startTurn(
    wake: WakeRecord,
    source: WakeSource,
    rendered: RenderedWake,
    session: AgentSession,
    release: () => void,
  ): Promise<AttemptNext> {
    const id = wake.id;
    let vetoed: 'shutdown' | 'withdrawn' | null = null;
    try {
      const started = await startUnderRestoreLock(release, session, this.deps.isLiveSession, () => {
        rendered.beforeStart?.(session);
        return this.hub.startRequestedSelfTurn({
          chatId: session.id,
          nodeId: wake.targetNodeId,
          ownerUserId: wake.ownerUserId,
          turnId: id,
          text: rendered.text,
          ...(rendered.displayText !== undefined ? { displayText: rendered.displayText } : {}),
          ...(rendered.userMetadata !== undefined ? { userMetadata: rendered.userMetadata } : {}),
          session,
          shouldStart: () => {
            if (this.halted()) {
              vetoed = 'shutdown';
              return false;
            }
            const now = getWake(id);
            const verdict: WakeVerdict | null = now?.state === 'pending'
              ? source.stillWanted(now)
              : { state: 'withdrawn', detail: now?.detail ?? 'withdrawn' };
            if (verdict) {
              // A settle that throws rejects the start with no veto: a transient failure.
              if (now?.state === 'pending') this.settleVerdict(now, verdict);
              vetoed = 'withdrawn';
              return false;
            }
            this.committing.set(id, session.id);
            return true;
          },
        });
      });
      this.committing.delete(id);
      void started.done.catch(() => {});
      if (!markBegun(id, rendered.beganDetail)) {
        log.warn('chat', 'wake turn started without a turns row', { id, kind: wake.sourceKind });
      }
      return 'done';
    } catch (error) {
      this.committing.delete(id);
      if (vetoed !== null) return 'done';
      if (this.hub.requestedTurnStatus(id) !== null) {
        markBegun(id, rendered.beganDetail);
        return 'done';
      }
      if (error instanceof SessionChangedError) return 'session_changed';
      if (error instanceof TurnGuardError) {
        settleWake(id, 'undeliverable', `guard:${error.code}`, this.now());
        return 'done';
      }
      this.fail(id, `begin_failed: ${errorMessage(error)}`);
      return 'done';
    }
  }

  /**
   * Counts one failed attempt and arms the retry, or settles the wake
   * undeliverable with one notice once WAKE_MAX_ATTEMPTS have failed.
   * Shutdown counts nothing.
   */
  private fail(id: string, detail: string): void {
    if (this.halted()) return;
    try {
      const wake = getWake(id);
      if (!wake || wake.state !== 'pending') return;
      const now = this.now();
      const base = Math.min(WAKE_BACKOFF_INITIAL_MS * 2 ** wake.attempts, WAKE_BACKOFF_MAX_MS);
      const delay = Math.round(base * (1 + WAKE_BACKOFF_JITTER * (2 * this.random() - 1)));
      const attempts = recordWakeFailure(id, detail, now + delay, now);
      if (attempts === null) return;
      if (attempts >= WAKE_MAX_ATTEMPTS) {
        log.warn('chat', 'wake delivery failed; giving up', { id, kind: wake.sourceKind, attempt: attempts, detail });
        this.disarm(id);
        if (settleWake(id, 'undeliverable', `attempts_exhausted: ${detail}`, now)) this.notify(wake, detail);
        return;
      }
      log.warn('chat', 'wake delivery failed; will retry', { id, kind: wake.sourceKind, attempt: attempts, detail });
      this.arm(id, delay);
    } catch (error) {
      log.warn('chat', 'wake failure not recorded', { id, error: errorMessage(error) });
    }
  }
}
