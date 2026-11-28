/**
 * What the Companion's outside sources (CR, pipeline, email, calendar) share:
 * the error categories a poll reports, poll results, workday arithmetic for
 * stale timers, timestamp parsing, and the text helpers that keep third-party
 * text short, single-line and inert before it is stored or shown to a model.
 *
 * Nothing here logs and nothing here keeps content: callers pass text in and
 * get a cleaned copy back.
 */

import type { CompanionSourceKind } from 'michi-shared';
import { stableHash } from '../observations';
import type { Observation } from '../types';

/**
 * The source's own "looked, and this is what the list held" object, in
 * every successful poll and never drafted. It keeps a list that legitimately
 * empties (inbox zero, a day with no meetings left, the last CR merged) from
 * reading as the repository's suspicious drop to zero (applySourcePoll), which
 * would otherwise fail every such poll; the sources judge their own empties
 * (shape checks, and fail-once rules where a broken answer could look empty).
 * Its key cannot collide with a real object's key.
 */
export function listObservation(source: CompanionSourceKind, objectKey: string, counts: Record<string, number | boolean>, observedAt: number): Observation {
  const state = { kind: 'list', ...counts };
  return { source, objectKey, fingerprint: stableHash(state), state, observedAt };
}

export function plural(count: number, noun: string, pluralNoun = `${noun}s`): string {
  return `${count} ${count === 1 ? noun : pluralNoun}`;
}

// ── Values ──────────────────────────────────────────────────────────────────

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Epoch ms from an epoch (seconds or milliseconds) or a date string. Strings
 * without a zone are local time, as Date.parse reads them.
 */
export function parseTimestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  if (typeof value !== 'string' || value.trim() === '') return null;
  const trimmed = value.trim();
  if (/^\d{9,13}$/.test(trimmed)) return parseTimestamp(Number(trimmed));
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

// ── Text ────────────────────────────────────────────────────────────────────


export const AUTH_EXPIRED_DETAIL = 'Auth session expired — refresh your credentials';
export const MINUTE_MS = 60 * 1000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

export { inertText, cleanLine as oneLine, untrustedBlock, UNTRUSTED_BLOCK_OPEN, UNTRUSTED_BLOCK_CLOSE } from 'michi-shared';

export function localClock(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** Local `YYYY-MM-DD HH:MM` of an epoch. */
export function localDateTime(at: number): string {
  const date = new Date(at);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${localClock(at)}`;
}
