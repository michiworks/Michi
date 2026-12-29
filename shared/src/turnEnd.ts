/**
 * How a finished turn ended when it did not finish its answer: the user
 * stopped it, or it completed early (its output or step limit, or the agent
 * declining). The shared projection writes the mark on the turn's assistant
 * message (`DurableMessageMetadata.turnEnd`) when its `done` frame says so,
 * so a reload reads what the live stream showed.
 *
 * Also here: what Michi's automatic continuation of such a turn records on
 * the user message it sends (`DurableMessageMetadata.autoContinue`, backend
 * services/autoContinue.ts).
 */

export type TurnEndMark = 'stopped' | 'max_tokens' | 'max_turn_requests' | 'refusal';

const TURN_END_MARKS: readonly TurnEndMark[] = ['stopped', 'max_tokens', 'max_turn_requests', 'refusal'];

/** Turns that completed without finishing their work, as Michi words them everywhere it lists them. */
export const TURN_ENDED_EARLY: Readonly<Record<Exclude<TurnEndMark, 'stopped'>, string>> = Object.freeze({
  max_tokens: 'Stopped early: it reached its output limit',
  max_turn_requests: 'Stopped early: it reached its step limit',
  refusal: 'Stopped: the agent declined to continue',
});

/** The mark a `done` frame's stop reason leaves; undefined for a turn that finished. */
export function turnEndMarkOf(stopReason: string | null | undefined): TurnEndMark | undefined {
  if (stopReason === 'cancel' || stopReason === 'cancelled') return 'stopped';
  return stopReason === 'max_tokens' || stopReason === 'max_turn_requests' || stopReason === 'refusal' ? stopReason : undefined;
}

export function parseTurnEndMark(value: unknown): TurnEndMark | undefined {
  return (TURN_END_MARKS as readonly unknown[]).includes(value) ? value as TurnEndMark : undefined;
}

/** The line under an answer that carries a mark. */
export function turnEndNote(mark: TurnEndMark): string {
  return mark === 'stopped' ? 'Stopped' : TURN_ENDED_EARLY[mark];
}

/**
 * Why Michi continued a turn by itself: an early stop, a failure that clears
 * up on its own, a backend restart that cut the turn short (`restart`), or
 * the machine's sign-in session lapsing under it, continued once the user
 * signed in again (`auth`).
 * `limited`: a usage window ran out and the provider said when it resets;
 * `throttled`: the provider turned the request away for now (a 429,
 * overloaded); `quota`: a usage limit with no reset time.
 */
export type AutoContinueReason = 'max_tokens' | 'max_turn_requests' | 'transient' | 'connection' | 'quota' | 'limited' | 'throttled' | 'restart' | 'auth';

const AUTO_CONTINUE_REASONS: readonly AutoContinueReason[] = ['max_tokens', 'max_turn_requests', 'transient', 'connection', 'quota', 'limited', 'throttled', 'restart', 'auth'];

/** On a user message Michi sent to continue the turn before it: which continuation in a row it is, and why. */
export interface AutoContinueSource {
  /** 1 for the first continuation since the user last wrote. */
  n: number;
  /** The most there may be in a row. */
  of: number;
  reason: AutoContinueReason;
  /** The turn it continued. */
  fromTurnId: string;
}

export function parseAutoContinueSource(value: unknown): AutoContinueSource | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { n, of, reason, fromTurnId } = value as Record<string, unknown>;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || typeof of !== 'number' || !Number.isInteger(of) || of < n) return undefined;
  if (!(AUTO_CONTINUE_REASONS as readonly unknown[]).includes(reason) || typeof fromTurnId !== 'string' || !fromTurnId) return undefined;
  return { n, of, reason: reason as AutoContinueReason, fromTurnId };
}

/**
 * How long a throttled turn's continuations wait, the nth in a row the nth
 * (backend services/autoContinue.ts): 1, 2, 4, 8 and 16 minutes, so five at
 * most. The failed line draws them as its backoff steps.
 */
export const THROTTLED_BACKOFF_MS: readonly number[] = Object.freeze([60_000, 2 * 60_000, 4 * 60_000, 8 * 60_000, 16 * 60_000]);

/** The reasons whose continuation waits for a time of its own, which the failed turn's answer records (AutoContinuePlan). */
export type PlannedAutoContinueReason = Extract<AutoContinueReason, 'limited' | 'throttled'>;

/**
 * On the assistant message of a failed turn: Michi will continue it by
 * itself at `at` (epoch ms), as continuation `n` of `of` in a row, for
 * `reason` (backend services/autoContinue.ts); `resetsAt` is when the
 * provider said the limit resets (limited). Written when the continuation
 * is scheduled and removed when it starts, is withdrawn (the user wrote or
 * stopped, the chat was archived or deleted, the user chose not to resume)
 * or expires, so it is there only while one waits. A backend restart reads
 * it back to keep the time. `auth`: the turn waits for this machine's
 * sign-in from `at` on, not for a time; the wait is the process's, so a
 * restart drops the record. The failed line reads the record, live and
 * after a reload.
 */
export interface AutoContinuePlan {
  reason: PlannedAutoContinueReason | 'auth';
  at: number;
  n: number;
  of: number;
  resetsAt?: number;
}

export function parseAutoContinuePlan(value: unknown): AutoContinuePlan | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { reason, at, n, of, resetsAt } = value as Record<string, unknown>;
  if (reason !== 'limited' && reason !== 'throttled' && reason !== 'auth') return undefined;
  if (typeof at !== 'number' || !Number.isFinite(at)) return undefined;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || typeof of !== 'number' || !Number.isInteger(of) || of < n) return undefined;
  return { reason, at, n, of, ...(typeof resetsAt === 'number' && Number.isFinite(resetsAt) ? { resetsAt } : {}) };
}
