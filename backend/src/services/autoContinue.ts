/**
 * Bounded automatic continuation (C81 step 1). A turn that stopped before it
 * finished for a reason outside the task is carried on by Michi, as if the
 * user had typed "continue", instead of waiting for them to:
 *
 * - it completed at a limit: stop reason max_tokens or max_turn_requests
 *   (Kiro's step cap);
 * - it failed on an error that clears up by itself: transient or connection
 *   (classifyAcpError), a usage limit or a throttle, read together by
 *   services/turnFailure.ts (see Limited and Throttled below);
 * - a backend restart cut it short (`restart`, BACKEND_RESTARTED_ERROR), see
 *   below.
 *
 * Never for a Stop, a refusal, or a sign-in or credentials failure: those
 * keep their Interrupted notice or the answer's own line (shared turnEnd).
 * One sign-in failure is the exception, see below.
 *
 * Auth. A turn that failed because this machine's sign-in session lapsed
 * (services/turnFailure.ts `auth`: the runtimes' own words for it, or a
 * credentials failure while the session reads expired, which a check right
 * after the failure tells) pauses until the user signs in again: it is due
 * once this machine's status sees the session renewed after the failure
 * (authStatus.ts renewedAt), checked on each tick through the one checker
 * (at most a credential check a minute), and gives up AUTH_WAIT_MS after the
 * failure. Like a restart, Michi cut it short, not the task, so "Auto-continue
 * your chats" does not gate it (UX-RV-05: what a lapsed sign-in held up goes on
 * once it is back). Once per pause: a Auth continuation that fails on
 * Auth again keeps its Interrupted notice. While it waits, everything below
 * still withdraws it: a Stop, a newer turn, archiving or deleting the chat.
 * The failed turn's answer records the pause (autoContinuePlan, reason
 * `auth`) for the failed line and the sidebar to read; the wait itself is
 * this process's, so the next one drops the record (recoverPlannedTurns).
 *
 * Restart. A turn that ends in this process is a candidate here only (but
 * for the limited and throttled ones its answer records, below); one
 * the process ending cut short is taken up by the next process, at boot
 * (recoverRestartedTurns, once runtimes are registered and the backend
 * listens, so ensureSession can resume natively or rebuild with the
 * history preamble): the conversation's latest turn, ended
 * BACKEND_RESTARTED_ERROR within FRESHNESS_MS of the boot, whether
 * recoverInterruptedTurns marked it or the shutdown path finalized it. A
 * Stop asked before the process died leaves the turn stopped instead
 * (repository recordStopRequested), so it is never continued. Its
 * continuation is due at once, in any chat (Michi cut it short, not the
 * task, so "Auto-continue your chats" does not gate it), and besides the
 * chain of IN_A_ROW at most RESTART_WINDOW_MAX continuations may have
 * started in that conversation within RESTART_WINDOW_MS: no wait paces
 * these, and a turn that keeps taking the backend down must stop. Turns
 * other mechanisms own after a restart are left alone: a thread message
 * or its reply (agents/threadMessageWakes.ts, wakeBoot) and an Agent Run
 * wake (Resume carries it on).
 *
 * Which conversations: those Michi started and still follows (turnGuard
 * isMichiWorkConversation), always; the user's own only when Settings ›
 * Michi's "Auto-continue your chats" is on, or after a restart. Never
 * while Michi is paused, never in a check-in, the assistant's own
 * conversations, Pages upkeep or a scheduled run (their owners retry
 * them), nor for a multi-model plan's step (the plan retries it), a turn
 * without a request, or a chat that may not take a turn the backend starts
 * (chatTargetUnavailable: archived, in the Trash, its workspace archived).
 *
 * When. A work conversation waits WORK_WAIT_MS after the turn ended, the
 * user's own USER_WAIT_MS (a limited or throttled turn its own time, below),
 * and gives up FRESHNESS_MS after that (a laptop
 * that slept past it continues nothing). At its time it still needs: no
 * newer turn in the conversation (the user wrote, or Michi sent something),
 * no Stop in it meanwhile, nothing running or queued there, no approval or
 * question waiting, and no card in its reply waiting on an answer (a form,
 * poll, choice or buttons, pages/chatBlockWait.ts): the turn would go on
 * without the user's answer, and its reply would take the place of the one
 * that asks, where Home, Today and the attention record read the wait.
 * Until then it waits. At most AT_ONCE continuations run at once.
 *
 * How many. Each continuation is a visible user message
 * "[auto-continue n/<of> · <reason>]" with the shared continuation prompt
 * (turnContinuation.ts), sent through ChatHub.startRequestedSelfTurn;
 * `autoContinue` in its metadata records n. A turn that stops again is
 * continued as n + 1 up to its reason's autoContinueInARow (IN_A_ROW, but
 * LIMITED_IN_A_ROW and the throttled waits); a user message, or a continued turn
 * that finishes, starts the count over (the next request has no `n`).
 * shouldStart withdraws a continuation still queued when the user sent
 * something first.
 *
 * Limited. A usage window ran out and the provider said when it resets (the
 * error frame's `resetsAt`, from Claude's rate_limit_event or Codex's account
 * rate limits): the turn is continued once (`limited`, LIMITED_IN_A_ROW),
 * at the reset plus up to RESET_JITTER_MS, so the conversations a reset
 * frees do not all ask at the same second. A usage limit with no reset time
 * (Kiro's, Pi's, a provider that gave none) stays `quota`, paced as above.
 *
 * Throttled. The provider turned the request away for now (a 429, 529,
 * overloaded, throttling): continued after 1, 2, 4, 8 and 16 minutes
 * (THROTTLED_BACKOFF_MS), the nth continuation in a row waiting the nth;
 * at most five. A chain of `limited` or `throttled` counts only its own
 * reason: a throttled continuation that then meets a usage limit still gets
 * its continuation at the reset, and the reverse. The other reasons count
 * the chain whatever its reasons, as before.
 *
 * Both wait for a time of their own, so the failed turn's assistant message
 * records it (DurableMessageMetadata.autoContinuePlan: when, which in a row,
 * the reset) for the conversation's failed line to read, and a backend
 * restart reads it back (recoverPlannedTurns) so the continuation still
 * starts on time; one whose time passed more than FRESHNESS_MS before the
 * boot is dropped. The record goes when the continuation starts or is
 * withdrawn: a newer turn in the conversation, a Stop, the chat archived or
 * deleted, the switch turned off, or the user's Don't resume on the failed
 * line (decline: like a Stop, for the waiting continuation only). The user's
 * own chats follow "Auto-continue your chats" for these as for `quota`.
 *
 * Permissions. The continued turn follows the conversation's own mode, as
 * the user's "continue" would: its message carries no Michi-sent metadata
 * (companionSend, threadMessage), so turnGuard does not make it a
 * Michi-driven turn, and turnGuard and the Michi source do not count it as
 * the user writing in a work conversation either, which keeps that
 * conversation's rules as they were.
 */

import {
  BACKEND_RESTARTED_ERROR,
  THROTTLED_BACKOFF_MS,
  autoContinueLabel,
  buildContinuationPrompt,
  isCheckinNodeId,
  parseAutoContinuePlan,
  parseAutoContinueSource,
  type AutoContinuePlan,
  type AutoContinueReason,
  type AutoContinueSource,
  type ContinuationMessage,
  type DurableMessageMetadata,
  type PlannedAutoContinueReason,
} from 'michi-shared';
import { PROVIDER_RESET_HORIZON_MS } from 'michi-runtime/internal/core/providerTurnError';
import type { ChatHub, TurnFinalizedEvent } from '../agents/chatHub';
import { startUnderRestoreLock } from '../agents/requestedTurnStart';
import type { AgentSession } from '../agents/types';
import { isAssistantNode } from '../assistant/identity';
import { requestAgentOwnerOrNull } from './agentOwner';
import { openDbOrNull } from './db';
import { log } from './logger';
import { isAgentRunChatTurn } from './agentRunChatIdentity';
import { chatTargetUnavailable } from './chatTarget';
import { getNode } from './dbRepository';
import { chatBlockAsk } from './pages/chatBlockWait';
import type { CompanionAuthChecker } from './companion/sources/auth';
import { classifyTurnFailure } from './turnFailure';
import { isMichiWorkConversation } from './turnGuard';

export const AUTO_CONTINUE_LIMITS = Object.freeze({
  IN_A_ROW: 3,
  AT_ONCE: 3,
  WORK_WAIT_MS: 60_000,
  USER_WAIT_MS: 5 * 60_000,
  FRESHNESS_MS: 30 * 60_000,
  TICK_MS: 10_000,
  RESTART_WINDOW_MS: 5 * 60_000,
  RESTART_WINDOW_MAX: 3,
  /** A usage limit's continuation: one, at the provider's reset. */
  LIMITED_IN_A_ROW: 1,
  /** Up to this long after the reset, at random. */
  RESET_JITTER_MS: 2 * 60_000,
  /** A reset further off than this is not believed (the runtimes' own bound, providerResetAt). */
  RESET_HORIZON_MS: PROVIDER_RESET_HORIZON_MS,
  /** The nth throttled continuation in a row waits the nth; there are as many as waits. */
  THROTTLED_BACKOFF_MS,
  /** How long a turn Auth paused waits for the sign-in: past a night, as a session lasts about 20 hours. */
  AUTH_WAIT_MS: 24 * 60 * 60_000,
});

const PLANNED_REASONS: ReadonlySet<AutoContinueReason> = new Set<PlannedAutoContinueReason>(['limited', 'throttled']);

function isPlanned(reason: AutoContinueReason): reason is PlannedAutoContinueReason {
  return PLANNED_REASONS.has(reason);
}

/** What the failed turn's answer records while it waits (AutoContinuePlan): a time, or Auth's sign-in. */
function isRecorded(reason: AutoContinueReason): reason is AutoContinuePlan['reason'] {
  return isPlanned(reason) || reason === 'auth';
}

/** The most continuations of `reason` there may be in a row. */
export function autoContinueInARow(reason: AutoContinueReason): number {
  if (reason === 'limited') return AUTO_CONTINUE_LIMITS.LIMITED_IN_A_ROW;
  if (reason === 'throttled') return AUTO_CONTINUE_LIMITS.THROTTLED_BACKOFF_MS.length;
  return AUTO_CONTINUE_LIMITS.IN_A_ROW;
}

/** A usage limit's reset as the error frame gave it, if it is ahead of `now` and believable. */
function resetAhead(resetsAt: number | null | undefined, now: number): number | undefined {
  return typeof resetsAt === 'number' && Number.isFinite(resetsAt) && resetsAt > now
    && resetsAt <= now + AUTO_CONTINUE_LIMITS.RESET_HORIZON_MS ? resetsAt : undefined;
}

/** Derived from the turn it continues, so the same continuation never starts twice. */
export function autoContinueTurnId(fromTurnId: string): string {
  return `auto-continue-${fromTurnId}`;
}

/** How many of the conversation's latest messages a failed turn's restore reads back. */
const TRANSCRIPT_MESSAGES = 200;
const STOPPED_TURNS_MAX = 1_000;

type Hub = Pick<ChatHub, 'onTurnFinalized' | 'onCancel' | 'startRequestedSelfTurn' | 'isBusy' | 'getPendingPermission'
  | 'getPendingUserInput' | 'isShuttingDown'>;

export interface AutoContinueDeps {
  hub: Hub;
  /** ChatManager.ensureParentSession. */
  ensureSession(input: { ownerUserId: string; workspaceId: string; nodeId: string }): Promise<AgentSession | null>;
  /** nativeResume.acquireSessionRestoreLock; serializes with POST /message. */
  acquireRestoreLock(nodeId: string): Promise<() => void>;
  /** requestedTurnStart.isRegisteredLiveSession; absent: not checked. */
  isLiveSession?(session: AgentSession): boolean;
  /** Settings › Michi's "Auto-continue your chats" (CompanionSettings.autoContinueChats). */
  userChatsOn(): boolean;
  /** Pause Michi holds for this owner (services/michiPause.ts). */
  michiPaused(ownerUserId: string): boolean;
  now?(): number;
  /** In [0, 1): how far into RESET_JITTER_MS a limited continuation waits. Default Math.random. */
  random?(): number;
  /** Runs `tick` every `everyMs` until the returned function is called. Default: an unref'd interval. */
  every?(tick: () => void, everyMs: number): () => void;
  /** This machine's sign-in status (authStatus.ts localAuthStatus); absent: nothing waits for a sign-in. */
  signIn?: { renewedAt(): number | null } & { checker: Pick<CompanionAuthChecker, 'check'> };
}

interface Candidate {
  chatId: string;
  nodeId: string;
  workspaceId: string;
  /** The turn's owner as ChatHub had it: null on the desktop. */
  ownerUserId: string | null;
  /** Whose Michi pause and session it is. */
  agentOwner: string;
  fromTurnId: string;
  /** The failed turn's assistant message, where a planned continuation is recorded. */
  assistantMessageId: string | null;
  reason: AutoContinueReason;
  n: number;
  /** autoContinueInARow(reason). */
  of: number;
  /** Limited: when the provider said the limit resets. */
  resetsAt?: number;
  work: boolean;
  dueAt: number;
  expiresAt: number;
}

/** What candidate() needs of the turn it would continue. */
type CandidateTurn = Pick<Candidate, 'chatId' | 'nodeId' | 'workspaceId' | 'ownerUserId' | 'fromTurnId' | 'assistantMessageId' | 'reason' | 'resetsAt'>
  & { userMessageId: string };

type Check = 'go' | 'wait' | 'drop';

/** A turn the previous process's end cut short, as recoverRestartedTurns reads it. */
interface RestartedTurnRow {
  turn_id: string;
  node_id: string;
  user_message_id: string | null;
  assistant_message_id: string | null;
  workspace_id: string;
  owner_user_id: string | null;
}

/** A failed turn whose answer records a planned continuation, as recoverPlannedTurns reads it. */
interface PlannedTurnRow extends RestartedTurnRow {
  plan: string | null;
  latest: number;
}

interface NodeRow {
  kind: string | null;
  status: string | null;
  deleted_at: number | null;
  maintenance_job_id: string | null;
  scheduled_only_job_id: string | null;
  metadata: string | null;
}

function parseMetadata(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The reason a finished turn may be continued for, or null: a usage limit is
 * `limited` with a reset still ahead of `now`, `quota` without one.
 */
export function autoContinueReasonOf(
  turn: Pick<TurnFinalizedEvent, 'outcome' | 'persisted' | 'stopReason' | 'error' | 'errorCode'> & Partial<Pick<TurnFinalizedEvent, 'errorResetsAt'>>,
  now: number = Date.now(),
): AutoContinueReason | null {
  if (!turn.persisted) return null;
  if (turn.outcome === 'completed') {
    return turn.stopReason === 'max_tokens' || turn.stopReason === 'max_turn_requests' ? turn.stopReason : null;
  }
  if (turn.outcome !== 'error') return null;
  const kind = classifyTurnFailure(turn.error, turn.errorCode);
  if (kind === 'limited') return resetAhead(turn.errorResetsAt, now) !== undefined ? 'limited' : 'quota';
  return kind === 'transient' || kind === 'connection' || kind === 'throttled' || kind === 'auth' ? kind : null;
}

/** The record of a waiting continuation whose reason is recorded (isRecorded). */
function planOf(candidate: Readonly<Candidate>): AutoContinuePlan {
  return {
    reason: candidate.reason as AutoContinuePlan['reason'], at: candidate.dueAt, n: candidate.n, of: candidate.of,
    ...(candidate.resetsAt !== undefined ? { resetsAt: candidate.resetsAt } : {}),
  };
}

export class AutoContinue {
  private readonly candidates = new Map<string, Candidate>();
  /** Continuations being opened, queued or running: what AT_ONCE counts. */
  private readonly running = new Set<string>();
  /** Turns the user stopped here, or chose not to resume, newest last. */
  private readonly stopped = new Set<string>();
  /** Credentials failures whose sign-in check is still running, by conversation (pauseIfSignedOut). */
  private readonly signInChecks = new Map<string, Promise<void>>();
  private readonly unsubscribe: Array<() => void> = [];
  private cancelTimer: (() => void) | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: AutoContinueDeps) {
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    if (this.unsubscribe.length > 0) return;
    this.unsubscribe.push(
      this.deps.hub.onTurnFinalized((turn) => this.turnFinalized(turn)),
      this.deps.hub.onCancel(({ chatId, turnId }) => this.cancelled(chatId, turnId)),
    );
  }

  stop(): void {
    for (const off of this.unsubscribe.splice(0)) off();
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.candidates.clear();
  }

  /** The conversations waiting to be continued (tests, diagnostics). */
  pending(): ReadonlyArray<Readonly<Candidate>> {
    return [...this.candidates.values()];
  }

  /**
   * The continuation waiting in the conversation, as its failed turn's answer
   * records it (GET /nodes/:nodeId/auto-continue), once a sign-in check its
   * last failure started has answered; null when none waits.
   */
  async planFor(nodeId: string): Promise<{ turnId: string; plan: AutoContinuePlan } | null> {
    await this.signInChecks.get(nodeId);
    const candidate = this.candidates.get(nodeId);
    return candidate && isRecorded(candidate.reason) ? { turnId: candidate.fromTurnId, plan: planOf(candidate) } : null;
  }

  /**
   * The user chose not to resume the failed turn (Don't resume on its line):
   * the continuation waiting for it is withdrawn with its record, and it is
   * never continued, as after a Stop. Only this machine's schedule changes.
   * Returns whether one was waiting.
   */
  async decline(nodeId: string, turnId: string): Promise<boolean> {
    this.markStopped(turnId);
    await this.signInChecks.get(nodeId);
    const candidate = this.candidates.get(nodeId);
    if (!candidate || candidate.fromTurnId !== turnId) return false;
    this.withdraw(candidate);
    this.settleTimer();
    log.info('chat', 'auto-continue declined', { nodeId, fromTurnId: turnId, reason: candidate.reason });
    return true;
  }

  /** How many conversations wait for this machine's sign-in before they go on (`auth`), for Today's health area. */
  pausedForSignIn(): number {
    let count = 0;
    for (const candidate of this.candidates.values()) if (candidate.reason === 'auth') count += 1;
    return count;
  }

  /** Starts what is due; the interval calls it, tests call it with their clock. */
  tick(): void {
    // Going away: what waits stays recorded for the next process (recoverPlannedTurns).
    if (this.deps.hub.isShuttingDown()) return;
    const now = this.now();
    const due = [...this.candidates.values()].sort((a, b) => a.dueAt - b.dueAt);
    let waitingForSignIn = false;
    for (const candidate of due) {
      if (now > candidate.expiresAt) {
        this.withdraw(candidate);
        log.info('chat', 'auto-continue expired', { nodeId: candidate.nodeId, fromTurnId: candidate.fromTurnId });
        continue;
      }
      if (now < candidate.dueAt) continue;
      if (candidate.reason === 'auth' && !this.signedInSince(candidate.dueAt)) {
        // Withdrawn while it waits, not only once the sign-in comes.
        if (this.stillCurrent(candidate)) waitingForSignIn = true;
        else this.withdraw(candidate);
        continue;
      }
      if (this.running.size >= AUTO_CONTINUE_LIMITS.AT_ONCE) break;
      const check = this.check(candidate);
      if (check === 'wait') continue;
      if (check === 'go') {
        this.candidates.delete(candidate.nodeId);
        void this.begin(candidate);
      } else {
        this.withdraw(candidate);
      }
    }
    // The checker answers from its cache for a minute, so this runs the credential check at most once a minute.
    if (waitingForSignIn) this.checkSignIn();
    this.settleTimer();
  }

  /**
   * At boot: schedules again the continuations a failed turn's answer
   * records (autoContinuePlan) for the conversation's latest turn, at their
   * own time; one more than FRESHNESS_MS past it, or no longer the latest
   * turn's, is dropped with its record. Returns the turns it scheduled.
   */
  recoverPlannedTurns(bootAt: number = this.now()): string[] {
    const db = openDbOrNull();
    if (!db) return [];
    const scheduled: string[] = [];
    try {
      const rows = db.prepare(`SELECT t.turn_id, t.node_id, t.user_message_id, t.assistant_message_id, n.workspace_id, w.owner_user_id,
            json_extract(m.metadata, '$.autoContinuePlan') AS plan,
            t.turn_id = (SELECT l.turn_id FROM turns l WHERE l.node_id = t.node_id ORDER BY l.started_at DESC, l.rowid DESC LIMIT 1) AS latest
          FROM turns t JOIN messages m ON m.id = t.assistant_message_id AND m.node_id = t.node_id
            JOIN nodes n ON n.id = t.node_id JOIN workspaces w ON w.id = n.workspace_id
          WHERE t.status = 'error' AND t.completed_at >= ? AND json_valid(m.metadata)
            AND json_extract(m.metadata, '$.autoContinuePlan') IS NOT NULL
          ORDER BY t.completed_at, t.rowid`)
        .all(bootAt - AUTO_CONTINUE_LIMITS.RESET_HORIZON_MS - AUTO_CONTINUE_LIMITS.FRESHNESS_MS) as unknown as PlannedTurnRow[];
      for (const row of rows) {
        const plan = parseAutoContinuePlan(parseMetadata(row.plan));
        const turn: CandidateTurn | null = plan && row.latest && row.user_message_id ? {
          chatId: row.node_id, nodeId: row.node_id, workspaceId: row.workspace_id,
          ownerUserId: process.env.MICHI_CLOUD === '1' ? row.owner_user_id : null,
          fromTurnId: row.turn_id, assistantMessageId: row.assistant_message_id, userMessageId: row.user_message_id,
          reason: plan.reason, ...(plan.resetsAt !== undefined ? { resetsAt: plan.resetsAt } : {}),
        } : null;
        if (turn && (this.candidates.has(row.node_id) || this.running.has(autoContinueTurnId(row.turn_id)))) continue;
        // A Auth pause waited in the process that ended: its record goes with it.
        const candidate = turn && plan && plan.reason !== 'auth' && bootAt <= plan.at + AUTO_CONTINUE_LIMITS.FRESHNESS_MS && !this.stopped.has(row.turn_id)
          ? this.candidate(turn, () => plan.at)
          : null;
        if (!candidate) {
          this.clearPlan({ nodeId: row.node_id, assistantMessageId: row.assistant_message_id });
          log.info('chat', 'auto-continue plan dropped at boot', { nodeId: row.node_id, fromTurnId: row.turn_id });
          continue;
        }
        this.candidates.set(row.node_id, candidate);
        scheduled.push(row.turn_id);
        log.info('chat', 'auto-continue scheduled', {
          nodeId: row.node_id, fromTurnId: row.turn_id, reason: candidate.reason, n: candidate.n, inMs: candidate.dueAt - bootAt,
        });
      }
    } catch (error) {
      log.warn('chat', 'auto-continue: planned turns not read', { error: errorMessage(error) });
    }
    this.settleTimer();
    return scheduled;
  }

  /**
   * At boot: schedules the continuation of each conversation whose latest
   * turn a backend restart cut short (see the file comment). Returns the
   * turns it scheduled.
   */
  recoverRestartedTurns(bootAt: number = this.now()): string[] {
    const db = openDbOrNull();
    if (!db) return [];
    const scheduled: string[] = [];
    try {
      const rows = db.prepare(`SELECT t.turn_id, t.node_id, t.user_message_id, t.assistant_message_id, n.workspace_id, w.owner_user_id
          FROM turns t JOIN nodes n ON n.id = t.node_id JOIN workspaces w ON w.id = n.workspace_id
          WHERE t.status = 'error' AND t.error = ? AND t.completed_at >= ?
            AND t.turn_id = (SELECT l.turn_id FROM turns l WHERE l.node_id = t.node_id ORDER BY l.started_at DESC, l.rowid DESC LIMIT 1)
          ORDER BY t.completed_at, t.rowid`)
        .all(BACKEND_RESTARTED_ERROR, bootAt - AUTO_CONTINUE_LIMITS.FRESHNESS_MS) as unknown as RestartedTurnRow[];
      for (const row of rows) {
        if (this.candidates.has(row.node_id) || this.running.has(autoContinueTurnId(row.turn_id))) continue;
        const candidate = this.restartCandidate(row, bootAt);
        if (!candidate) continue;
        this.candidates.set(row.node_id, candidate);
        scheduled.push(row.turn_id);
        log.info('chat', 'auto-continue scheduled', { nodeId: row.node_id, fromTurnId: row.turn_id, reason: 'restart', n: candidate.n, inMs: 0 });
      }
    } catch (error) {
      log.warn('chat', 'auto-continue: restarted turns not read', { error: errorMessage(error) });
    }
    this.settleTimer();
    return scheduled;
  }

  private turnFinalized(turn: TurnFinalizedEvent): void {
    try {
      this.running.delete(turn.turnId);
      // The conversation's latest turn decides: a later one replaces what an earlier one left.
      const earlier = this.candidates.get(turn.nodeId);
      if (earlier) this.withdraw(earlier);
      const candidate = this.candidateOf(turn);
      if (candidate) this.schedule(candidate);
      else this.pauseIfSignedOut(turn);
      this.settleTimer();
    } catch (error) {
      log.warn('chat', 'auto-continue not scheduled', { nodeId: turn.nodeId, turnId: turn.turnId, error: errorMessage(error) });
    }
  }

  /** A Stop: the stopped turn is never continued, and nothing waiting in that conversation starts. */
  private cancelled(chatId: string, turnId: string): void {
    this.markStopped(turnId);
    for (const candidate of this.candidates.values()) {
      if (candidate.chatId === chatId) this.withdraw(candidate);
    }
  }

  private markStopped(turnId: string): void {
    this.stopped.delete(turnId);
    this.stopped.add(turnId);
    if (this.stopped.size > STOPPED_TURNS_MAX) this.stopped.delete(this.stopped.values().next().value!);
  }

  private schedule(candidate: Candidate): void {
    this.candidates.set(candidate.nodeId, candidate);
    this.writePlan(candidate);
    log.info('chat', 'auto-continue scheduled', {
      nodeId: candidate.nodeId, fromTurnId: candidate.fromTurnId, reason: candidate.reason, n: candidate.n, inMs: candidate.dueAt - this.now(),
    });
    // A check now, so the status has seen the session lapse before the user signs in again.
    if (candidate.reason === 'auth') this.checkSignIn();
  }

  private candidateOf(turn: TurnFinalizedEvent): Candidate | null {
    if (this.deps.hub.isShuttingDown() || this.stopped.has(turn.turnId) || !turn.userMessageId) return null;
    const endedAt = this.now();
    const reason = autoContinueReasonOf(turn, endedAt);
    if (!reason) return null;
    return this.finishedCandidate(turn, turn.userMessageId, reason, endedAt);
  }

  private finishedCandidate(turn: TurnFinalizedEvent, userMessageId: string, reason: AutoContinueReason, endedAt: number): Candidate | null {
    const resetsAt = reason === 'limited' ? resetAhead(turn.errorResetsAt, endedAt) : undefined;
    const jitter = Math.floor(Math.min(Math.max(this.random(), 0), 1) * AUTO_CONTINUE_LIMITS.RESET_JITTER_MS);
    return this.candidate({
      chatId: turn.chatId, nodeId: turn.nodeId, workspaceId: turn.workspaceId, ownerUserId: turn.ownerUserId,
      fromTurnId: turn.turnId, assistantMessageId: turn.assistantMessageId, userMessageId, reason,
      ...(resetsAt !== undefined ? { resetsAt } : {}),
    }, (work, n) => {
      if (reason === 'auth') return endedAt;
      if (resetsAt !== undefined) return resetsAt + jitter;
      if (reason === 'throttled') return endedAt + AUTO_CONTINUE_LIMITS.THROTTLED_BACKOFF_MS[n - 1];
      return endedAt + (work ? AUTO_CONTINUE_LIMITS.WORK_WAIT_MS : AUTO_CONTINUE_LIMITS.USER_WAIT_MS);
    });
  }

  /**
   * A credentials failure whose words do not name the sign-in: Auth's when a
   * check right after it reads this machine's session expired (turnFailure.ts).
   */
  private pauseIfSignedOut(turn: TurnFinalizedEvent): void {
    const signIn = this.deps.signIn;
    const userMessageId = turn.userMessageId;
    if (!signIn || !userMessageId || !turn.persisted || turn.outcome !== 'error') return;
    if (this.deps.hub.isShuttingDown() || this.stopped.has(turn.turnId)) return;
    if (classifyTurnFailure(turn.error, turn.errorCode) !== 'credentials') return;
    const endedAt = this.now();
    const checked = signIn.checker.check().then((status) => {
      if (classifyTurnFailure(turn.error, turn.errorCode, { signInExpired: status.valid === false }) !== 'auth') return;
      // A later turn there, or a Stop, while the check ran.
      if (this.candidates.has(turn.nodeId) || this.stopped.has(turn.turnId) || this.deps.hub.isShuttingDown()) return;
      const candidate = this.finishedCandidate(turn, userMessageId, 'auth', endedAt);
      if (!candidate || !this.stillCurrent(candidate)) return;
      this.schedule(candidate);
      this.settleTimer();
    }).catch((error) => {
      log.warn('chat', 'auto-continue: sign-in not checked', { nodeId: turn.nodeId, turnId: turn.turnId, error: errorMessage(error) });
    }).finally(() => {
      if (this.signInChecks.get(turn.nodeId) === checked) this.signInChecks.delete(turn.nodeId);
    });
    this.signInChecks.set(turn.nodeId, checked);
  }

  /** This machine's session was seen renewed after `at`. */
  private signedInSince(at: number): boolean {
    let renewedAt: number | null = null;
    try { renewedAt = this.deps.signIn?.renewedAt() ?? null; } catch { renewedAt = null; }
    return renewedAt !== null && renewedAt > at;
  }

  private checkSignIn(): void {
    const signIn = this.deps.signIn;
    if (!signIn) return;
    void Promise.resolve().then(() => signIn.checker.check()).catch(() => {});
  }

  /** A turn the previous process's end cut short: due at once (see the file comment). */
  private restartCandidate(row: RestartedTurnRow, bootAt: number): Candidate | null {
    if (this.deps.hub.isShuttingDown() || this.stopped.has(row.turn_id) || !row.user_message_id) return null;
    if (this.restartsInWindow(row.node_id, bootAt) >= AUTO_CONTINUE_LIMITS.RESTART_WINDOW_MAX) {
      log.info('chat', 'auto-continue not scheduled: restart window full', { nodeId: row.node_id, fromTurnId: row.turn_id });
      return null;
    }
    return this.candidate({
      // A chat's live session and hub chat are keyed by its node.
      chatId: row.node_id, nodeId: row.node_id, workspaceId: row.workspace_id,
      ownerUserId: process.env.MICHI_CLOUD === '1' ? row.owner_user_id : null,
      fromTurnId: row.turn_id, assistantMessageId: row.assistant_message_id, userMessageId: row.user_message_id, reason: 'restart',
    }, () => bootAt);
  }

  private candidate(turn: CandidateTurn, dueAtFor: (work: boolean, n: number) => number): Candidate | null {
    if (isAgentRunChatTurn(turn.fromTurnId)) return null;
    const row = this.nodeRow(turn.nodeId, turn.userMessageId);
    if (!row || !this.eligibleNode(turn.nodeId, row)) return null;
    const userMetadata = parseMetadata(row.metadata) as DurableMessageMetadata & Record<string, unknown>;
    // Their owners retry these: a scheduled job's run, a multi-model plan's step.
    if (userMetadata.scheduledJobId || userMetadata.threadMessage?.plan) return null;
    // After a restart a thread message's turn and an Agent Run's or a CR follow's wake turn are their own mechanisms' to settle.
    if (turn.reason === 'restart' && (userMetadata.threadMessage || userMetadata.agentRunWake || userMetadata.crWake)) return null;
    const previous = parseAutoContinueSource(userMetadata.autoContinue);
    // Nothing to see the sign-in come back with; and once per pause.
    if (turn.reason === 'auth' && (!this.deps.signIn || previous?.reason === 'auth')) return null;
    // A limited or throttled chain counts its own reason only (see the file comment).
    const n = isPlanned(turn.reason)
      ? (previous?.reason === turn.reason ? previous.n : 0) + 1
      : (previous?.n ?? 0) + 1;
    const of = autoContinueInARow(turn.reason);
    if (n > of) return null;
    const work = isMichiWorkConversation(turn.nodeId);
    if (!this.chatsOn(work, turn.reason)) return null;
    const agentOwner = requestAgentOwnerOrNull(turn.ownerUserId);
    if (!agentOwner || this.paused(agentOwner)) return null;
    const dueAt = dueAtFor(work, n);
    const waitMs = turn.reason === 'auth' ? AUTO_CONTINUE_LIMITS.AUTH_WAIT_MS : AUTO_CONTINUE_LIMITS.FRESHNESS_MS;
    return { ...turn, agentOwner, n, of, work, dueAt, expiresAt: dueAt + waitMs };
  }

  /** Takes a waiting continuation back: it will not start, and its record goes. */
  private withdraw(candidate: Candidate): void {
    if (this.candidates.get(candidate.nodeId) === candidate) this.candidates.delete(candidate.nodeId);
    this.clearPlan(candidate);
  }

  /** Records a planned continuation on the failed turn's answer (DurableMessageMetadata.autoContinuePlan). */
  private writePlan(candidate: Candidate): void {
    if (!isRecorded(candidate.reason) || !candidate.assistantMessageId) return;
    const plan = planOf(candidate);
    try {
      openDbOrNull()?.prepare(`UPDATE messages
          SET metadata = json_set(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END, '$.autoContinuePlan', json(?))
          WHERE id = ? AND node_id = ? AND role = 'assistant'`)
        .run(JSON.stringify(plan), candidate.assistantMessageId, candidate.nodeId);
    } catch (error) {
      log.warn('chat', 'auto-continue plan not recorded', { nodeId: candidate.nodeId, fromTurnId: candidate.fromTurnId, error: errorMessage(error) });
    }
  }

  /** Removes the record; kept while the process goes away, so the next one finds it. */
  private clearPlan(candidate: Pick<Candidate, 'nodeId' | 'assistantMessageId'>): void {
    if (!candidate.assistantMessageId || this.deps.hub.isShuttingDown()) return;
    try {
      openDbOrNull()?.prepare(`UPDATE messages SET metadata = json_remove(metadata, '$.autoContinuePlan')
          WHERE id = ? AND node_id = ? AND json_valid(metadata) AND json_extract(metadata, '$.autoContinuePlan') IS NOT NULL`)
        .run(candidate.assistantMessageId, candidate.nodeId);
    } catch (error) {
      log.warn('chat', 'auto-continue plan not cleared', { nodeId: candidate.nodeId, error: errorMessage(error) });
    }
  }

  /** Continuations started in the conversation within RESTART_WINDOW_MS, of any reason. */
  private restartsInWindow(nodeId: string, at: number): number {
    const db = openDbOrNull();
    if (!db) return Number.POSITIVE_INFINITY;
    const row = db.prepare(`SELECT COUNT(*) AS n FROM turns t JOIN messages m ON m.id = t.user_message_id AND m.node_id = t.node_id
        WHERE t.node_id = ? AND t.started_at >= ? AND json_extract(m.metadata, '$.autoContinue') IS NOT NULL`)
      .get(nodeId, at - AUTO_CONTINUE_LIMITS.RESTART_WINDOW_MS) as { n: number } | undefined;
    return row?.n ?? 0;
  }

  /** The user's own chats continue when they turned it on, or after a restart or a renewed sign-in. */
  private chatsOn(work: boolean, reason: AutoContinueReason): boolean {
    return work || reason === 'restart' || reason === 'auth' || this.userChatsOn();
  }

  private nodeRow(nodeId: string, userMessageId: string | null): NodeRow | null {
    const db = openDbOrNull();
    if (!db) return null;
    const row = db.prepare(`SELECT n.kind, n.status, n.deleted_at, n.maintenance_job_id, n.scheduled_only_job_id, m.metadata
        FROM nodes n LEFT JOIN messages m ON m.id = ? AND m.node_id = n.id WHERE n.id = ?`)
      .get(userMessageId ?? '', nodeId) as unknown as NodeRow | undefined;
    return row ?? null;
  }

  private eligibleNode(nodeId: string, row: NodeRow): boolean {
    if (row.kind !== 'chat' || row.deleted_at !== null || row.status === 'archived') return false;
    if (row.maintenance_job_id || row.scheduled_only_job_id) return false;
    if (isCheckinNodeId(nodeId) || isAssistantNode(nodeId)) return false;
    // Archived with its thread or workspace, or its workspace in the Trash: read-only.
    return chatTargetUnavailable(getNode(nodeId)) === null;
  }

  /** The candidate is still the conversation's latest word and nothing turned it off. */
  private stillCurrent(candidate: Candidate): boolean {
    if (this.deps.hub.isShuttingDown() || this.stopped.has(candidate.fromTurnId)) return false;
    if (!this.chatsOn(candidate.work, candidate.reason)) return false;
    if (this.paused(candidate.agentOwner)) return false;
    const db = openDbOrNull();
    if (!db) return false;
    const latest = db.prepare('SELECT turn_id FROM turns WHERE node_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1')
      .get(candidate.nodeId) as { turn_id: string } | undefined;
    if (latest?.turn_id !== candidate.fromTurnId) return false;
    const row = this.nodeRow(candidate.nodeId, null);
    return !!row && this.eligibleNode(candidate.nodeId, row);
  }

  private check(candidate: Candidate): Check {
    if (!this.stillCurrent(candidate)) return 'drop';
    const { hub } = this.deps;
    if (hub.isBusy(candidate.chatId)) return 'wait';
    if (hub.getPendingPermission(candidate.chatId) || hub.getPendingUserInput(candidate.chatId)) return 'wait';
    // A card or next-step buttons its reply shows are the user's to answer: a continuation would go on without them.
    if (chatBlockAsk(candidate.agentOwner, candidate.nodeId, { offers: true })?.waiting) return 'wait';
    return 'go';
  }

  private async begin(candidate: Candidate): Promise<void> {
    const turnId = autoContinueTurnId(candidate.fromTurnId);
    this.running.add(turnId);
    const meta = { nodeId: candidate.nodeId, fromTurnId: candidate.fromTurnId, turnId, reason: candidate.reason, n: candidate.n };
    try {
      const session = await this.deps.ensureSession({
        ownerUserId: candidate.agentOwner, workspaceId: candidate.workspaceId, nodeId: candidate.nodeId,
      });
      // Opening the session can take a while: the user may have written or stopped meanwhile.
      if (!session || this.check(candidate) === 'drop') {
        this.running.delete(turnId);
        if (!session) log.warn('chat', 'auto-continue skipped: no session', meta);
        return;
      }
      const source: AutoContinueSource = {
        n: candidate.n, of: candidate.of, reason: candidate.reason, fromTurnId: candidate.fromTurnId,
      };
      const label = autoContinueLabel(source);
      const prompt = buildContinuationPrompt(this.transcript(candidate.nodeId), candidate.reason, 'auto');
      const displayText = `${label} Continue from where you stopped.`;
      const release = await this.deps.acquireRestoreLock(candidate.nodeId);
      const started = await startUnderRestoreLock(release, session, this.deps.isLiveSession, () => this.deps.hub.startRequestedSelfTurn({
        chatId: session.id,
        nodeId: candidate.nodeId,
        ownerUserId: candidate.ownerUserId,
        turnId,
        text: prompt ? `${label}\n\n${prompt}` : displayText,
        displayText,
        userMetadata: { autoContinue: source },
        session,
        shouldStart: () => this.stillCurrent(candidate),
      }));
      log.info('chat', 'auto-continue started', meta);
      void started.done.catch(() => {}).finally(() => this.running.delete(turnId));
    } catch (error) {
      this.running.delete(turnId);
      log.info('chat', 'auto-continue not started', { ...meta, error: errorMessage(error) });
    } finally {
      // Started or given up: nothing waits any more.
      this.clearPlan(candidate);
      this.settleTimer();
    }
  }

  /** The conversation's latest messages, for the prompt's restore of a failed turn. */
  private transcript(nodeId: string): ContinuationMessage[] {
    const db = openDbOrNull();
    if (!db) return [];
    const rows = db.prepare('SELECT role, content, tool_calls, metadata FROM messages WHERE node_id = ? ORDER BY seq DESC LIMIT ?')
      .all(nodeId, TRANSCRIPT_MESSAGES) as Array<{ role: string; content: string | null; tool_calls: string | null; metadata: string | null }>;
    return rows.reverse().map((row) => {
      const metadata = parseMetadata(row.metadata);
      let toolCalls: ContinuationMessage['toolCalls'];
      try {
        const parsed = row.tool_calls ? JSON.parse(row.tool_calls) as unknown : null;
        toolCalls = Array.isArray(parsed)
          ? (parsed as Array<Record<string, unknown> | null>).filter((tool): tool is NonNullable<ContinuationMessage['toolCalls']>[number] & Record<string, unknown> =>
            !!tool && typeof tool.id === 'string' && typeof tool.status === 'string')
          : undefined;
      } catch {
        toolCalls = undefined;
      }
      return {
        role: row.role === 'assistant' ? 'assistant' : 'user',
        text: row.content ?? '',
        steered: metadata.steered === true,
        autoContinue: metadata.autoContinue !== undefined,
        toolCalls,
      };
    });
  }

  private userChatsOn(): boolean {
    try {
      return this.deps.userChatsOn();
    } catch {
      return false;
    }
  }

  private paused(owner: string): boolean {
    try {
      return this.deps.michiPaused(owner);
    } catch {
      return true;
    }
  }

  private random(): number {
    return (this.deps.random ?? Math.random)();
  }

  /** The interval runs while something waits or runs. */
  private settleTimer(): void {
    const needed = this.candidates.size > 0;
    if (needed && !this.cancelTimer) {
      const every = this.deps.every ?? ((tick, ms) => {
        const timer = setInterval(tick, ms);
        timer.unref?.();
        return () => clearInterval(timer);
      });
      this.cancelTimer = every(() => this.tick(), AUTO_CONTINUE_LIMITS.TICK_MS);
    } else if (!needed && this.cancelTimer) {
      this.cancelTimer();
      this.cancelTimer = null;
    }
  }
}
