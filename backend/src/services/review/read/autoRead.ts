/**
 * Automatic reads (off by default: server pref reviewAutoRead). When a CR
 * someone asked the user to review gets a new revision, and Michi has read an
 * earlier one, Michi reads only what changed since (an interdiff read), so
 * the Overview is ready when the user opens it. Guards:
 *
 *   - never the user's own CRs;
 *   - at most ROUND_CAP started per offer and DAILY_CAP in a rolling day
 *     (counted from stored reads, so a restart does not reset it);
 *   - the stop switch (the pref turned off, or stop()) stops running reads;
 *   - FAILURES_BEFORE_ALERT failures in a row raise one alert and halt
 *     automatic reads until the switch is turned off and on again.
 */

import type { CompanionItemDto, ReviewRead } from 'michi-shared';
import { log } from '../../logger';
import type { ReviewReadService } from 'michi-review';

export const AUTO_READ_PREF = 'reviewAutoRead';
export const DAILY_CAP = 10;
export const ROUND_CAP = 2;
export const FAILURES_BEFORE_ALERT = 3;
const DAY_MS = 24 * 3_600_000;

export interface AutoReadCandidate {
  crId: string;
  revision: number;
  author: string | null;
}

export interface AutoReviewReadsDeps {
  ownerUserId: string;
  service: Pick<ReviewReadService, 'start' | 'stop'>;
  /** The user's alias, to skip their own CRs; null when unknown (then nothing is read). */
  viewer(): string | null;
  latestCrRead(ownerUserId: string, crId: string): ReviewRead | null;
  countToday(ownerUserId: string, since: number): number;
  /** Told once when automatic reads halt after failures. */
  alert(message: string): void;
  now(): number;
}

/** The CRs waiting on the user's review in Today's items, with the revision and author the CR source saw. */
export function autoReadCandidates(items: readonly CompanionItemDto[]): AutoReadCandidate[] {
  const out: AutoReadCandidate[] = [];
  for (const item of items) {
    if (item.subtype !== 'cr_review_requested' && item.subtype !== 'cr_review_stale') continue;
    const { cr, revision, author } = item.facts;
    if (typeof cr !== 'string' || !/^CR-\d{1,12}$/.test(cr) || typeof revision !== 'number' || !Number.isInteger(revision) || revision < 2) continue;
    out.push({ crId: cr, revision, author: typeof author === 'string' ? author : null });
  }
  return out;
}

export class AutoReviewReads {
  private enabled = false;
  private halted = false;
  private failures = 0;

  constructor(private readonly deps: AutoReviewReadsDeps) {}

  /** Reads the switch from the server prefs; turning it off is the stop switch, turning it on clears a halt. */
  apply(prefs: Record<string, unknown> | null): void {
    const on = prefs?.[AUTO_READ_PREF] === true;
    if (on === this.enabled) return;
    this.enabled = on;
    if (!on) this.deps.service.stop('auto');
    else { this.halted = false; this.failures = 0; }
  }

  /** Stops running automatic reads and starts no more until the switch is turned on again. */
  stop(): void {
    this.enabled = false;
    this.deps.service.stop('auto');
  }

  get state(): 'off' | 'on' | 'halted' {
    return !this.enabled ? 'off' : this.halted ? 'halted' : 'on';
  }

  /** Starts interdiff reads for the candidates it may; returns how many it started. */
  offer(candidates: readonly AutoReadCandidate[]): number {
    if (!this.enabled || this.halted || !candidates.length) return 0;
    const viewer = this.deps.viewer()?.toLowerCase();
    if (!viewer) return 0;
    const owner = this.deps.ownerUserId;
    let room = Math.min(ROUND_CAP, DAILY_CAP - this.deps.countToday(owner, this.deps.now() - DAY_MS));
    let started = 0;
    for (const candidate of candidates) {
      if (room <= 0) break;
      if (candidate.author?.toLowerCase() === viewer) continue;
      const previous = this.deps.latestCrRead(owner, candidate.crId);
      // Interdiff only: without an earlier read there is nothing to read on from, and a read as new as this revision is done.
      if (!previous || previous.revision === undefined || previous.revision >= candidate.revision) continue;
      const ref = { kind: 'cr' as const, crId: candidate.crId, pair: { from: 'base' as const, to: candidate.revision } };
      try {
        this.deps.service.start(owner, { ref, mode: 'interdiff', fromRevision: previous.revision }, {
          origin: 'auto',
          onSettled: (ok) => this.settled(ok),
        });
        room--;
        started++;
      } catch (error) {
        log.warn('scheduler', 'automatic review read did not start', { crId: candidate.crId, err: error instanceof Error ? error.message : String(error) });
        this.settled(false);
        if (this.halted) break;
      }
    }
    return started;
  }

  private settled(ok: boolean): void {
    if (ok) { this.failures = 0; return; }
    this.failures++;
    if (this.failures < FAILURES_BEFORE_ALERT || this.halted) return;
    this.halted = true;
    this.deps.service.stop('auto');
    this.deps.alert(`Michi stopped reading CRs automatically after ${this.failures} failed reads`);
  }
}
