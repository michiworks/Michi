/**
 * waitFor('time', …): a timer the run keeps across restarts. The query is
 * `{ minutes }` (or a number of minutes) from when the wait began, or
 * `{ at }`, an epoch in ms or an ISO date. It returns `{ at }`, the time it
 * waited for. It needs no Authentication and has no give-up time.
 */
import { localDateTime, parseTimestamp } from '../../../companion/sources/common';
import type { WaitQueryCheck, WaitSource } from '../scheduler';

/** A month: a longer wait is more likely a mistake than a plan. */
const MAX_MINUTES = 31 * 24 * 60;
const MINUTE_MS = 60_000;

export type TimeWaitQuery = { minutes: number } | { at: number };

function minutesText(minutes: number): string {
  if (minutes < 120) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  const hours = Math.round((minutes / 60) * 10) / 10;
  return `${hours} hours`;
}

function parse(query: unknown): WaitQueryCheck<TimeWaitQuery> {
  const value = typeof query === 'number' ? { minutes: query } : query;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const raw = value as Record<string, unknown>;
    if (typeof raw.minutes === 'number') {
      if (!Number.isFinite(raw.minutes) || raw.minutes <= 0 || raw.minutes > MAX_MINUTES) {
        return { ok: false, error: `minutes must be more than 0 and at most ${MAX_MINUTES}` };
      }
      const minutes = Math.round(raw.minutes * 100) / 100;
      return { ok: true, query: { minutes }, label: minutesText(minutes), link: null };
    }
    if (raw.at !== undefined) {
      const at = parseTimestamp(raw.at);
      if (at === null) return { ok: false, error: 'at must be a time: epoch milliseconds or an ISO date' };
      return { ok: true, query: { at }, label: `until ${localDateTime(at)}`, link: null };
    }
  }
  return { ok: false, error: 'the query is { minutes: N } or { at: <epoch ms or ISO date> }' };
}

function targetOf(query: TimeWaitQuery, startedAt: number): number {
  return 'at' in query ? query.at : startedAt + Math.round(query.minutes * MINUTE_MS);
}

export function createTimeWaitSource(): WaitSource<TimeWaitQuery> {
  return {
    external: false,
    intervalMs: MINUTE_MS,
    parse,
    firstCheckAt: targetOf,
    async check({ query, startedAt, now }) {
      const at = targetOf(query, startedAt);
      return now >= at ? { event: { at }, outcome: 'terminal-state' } : { outcome: 'idle' };
    },
  };
}
