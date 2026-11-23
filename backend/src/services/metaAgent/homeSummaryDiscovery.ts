import { getDb } from '../db';
import { homeSummaryInput, homeSummaryNextCheckAt, type HomeSummaryInput } from './globalSummary';
import type { HomeState } from './firstRunStore';

/** Safety audit for old writers or damaged projections; ordinary idle checks only read the counter. */
export const HOME_SUMMARY_AUDIT_MS = 30 * 60_000;

interface DiscoveryRow {
  input_version: number;
  checked_version: number;
  input_json: string | null;
  audience: string | null;
  validated_at: number | null;
}

function parseInput(raw: string | null): HomeSummaryInput | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as HomeSummaryInput;
    const time = (at: unknown) => at === null || (typeof at === 'number' && Number.isFinite(at));
    return value && typeof value.fingerprint === 'string' && typeof value.ready === 'boolean'
      && Array.isArray(value.workspaces) && time(value.lastWriteAt) && time(value.firstRunEndedAt) && time(value.manualRunAt)
      ? value : null;
  } catch { return null; }
}

/**
 * What a discovery pass on a read-only connection (backgroundReadWorker.ts)
 * found to persist; the coordinator applies it on the main thread.
 */
export interface HomeSummaryDiscoveryWrites {
  /** Owners whose discovery row was missing. */
  rows: string[];
  /** Inputs computed for a version, acknowledged only while that version is current. */
  inputs: Array<{ ownerUserId: string; version: number; input: HomeSummaryInput; audience: string; validatedAt: number }>;
  deadlines: Array<{ ownerUserId: string; at: number | null }>;
  /** The earliest future cadence deadline this pass saw. */
  nextCheckAt: number | null;
}

/** Persist a deferred pass's writes; each is guarded as the immediate write would be. */
export function applyHomeSummaryDiscoveryWrites(writes: HomeSummaryDiscoveryWrites): void {
  const db = getDb();
  const ensure = db.prepare(`INSERT OR IGNORE INTO home_summary_discovery(owner_user_id)
    SELECT owner_user_id FROM meta_agent_home_state WHERE owner_user_id=?`);
  for (const ownerUserId of writes.rows) ensure.run(ownerUserId);
  const acknowledge = db.prepare(`UPDATE home_summary_discovery SET checked_version=?,input_json=?,audience=?,validated_at=?
    WHERE owner_user_id=? AND input_version=?`);
  for (const write of writes.inputs) {
    acknowledge.run(write.version, JSON.stringify(write.input), write.audience, write.validatedAt, write.ownerUserId, write.version);
  }
  const deadline = db.prepare('UPDATE home_summary_discovery SET next_check_at=? WHERE owner_user_id=? AND next_check_at IS NOT ?');
  for (const write of writes.deadlines) deadline.run(write.at, write.ownerUserId, write.at);
}

/**
 * One coordinator check owns one instance. Inputs are reused across its
 * workspace records, then discarded before any start callback can write.
 * The durable version survives restarts, missed wakeups and admission refusal.
 * `deferWrites`: read only, and collect the writes for writes() (a worker's
 * read-only connection); otherwise each write runs at once.
 */
export class HomeSummaryDiscovery {
  private readonly inputs = new Map<string, HomeSummaryInput>();
  private readonly deadlines = new Map<string, number | null>();
  private earliest: number | null = null;
  private readonly deferred: Omit<HomeSummaryDiscoveryWrites, 'nextCheckAt'> = { rows: [], inputs: [], deadlines: [] };

  constructor(private readonly readInput = homeSummaryInput, private readonly deferWrites = false) {}

  input(ownerUserId: string, now: number): HomeSummaryInput {
    const cached = this.inputs.get(ownerUserId);
    if (cached) return cached;
    const db = getDb();
    const select = db.prepare(`SELECT input_version,checked_version,input_json,audience,validated_at
      FROM home_summary_discovery WHERE owner_user_id=?`);
    let row = select.get(ownerUserId) as DiscoveryRow | undefined;
    if (!row) {
      if (this.deferWrites) this.deferred.rows.push(ownerUserId);
      else {
        db.prepare(`INSERT OR IGNORE INTO home_summary_discovery(owner_user_id)
          SELECT owner_user_id FROM meta_agent_home_state WHERE owner_user_id=?`).run(ownerUserId);
        row = select.get(ownerUserId) as DiscoveryRow | undefined;
      }
    }
    const audience = process.env.MICHI_CLOUD === '1' ? 'cloud' : 'desktop';
    let input = row && row.input_version === row.checked_version && row.audience === audience
      && row.validated_at !== null && now >= row.validated_at && now - row.validated_at < HOME_SUMMARY_AUDIT_MS
      ? parseInput(row.input_json) : null;
    if (!input) {
      input = this.readInput(ownerUserId);
      if (row) {
        // A newer write must never be acknowledged by an older computation.
        if (this.deferWrites) {
          this.deferred.inputs.push({ ownerUserId, version: row.input_version, input, audience, validatedAt: now });
        } else {
          db.prepare(`UPDATE home_summary_discovery SET checked_version=?,input_json=?,audience=?,validated_at=?
            WHERE owner_user_id=? AND input_version=?`)
            .run(row.input_version, JSON.stringify(input), audience, now, ownerUserId, row.input_version);
        }
      }
    }
    this.inputs.set(ownerUserId, input);
    return input;
  }

  due(state: HomeState, now: number): boolean {
    const at = homeSummaryNextCheckAt(state, this.input(state.ownerUserId, now), now);
    if (!this.deadlines.has(state.ownerUserId) || this.deadlines.get(state.ownerUserId) !== at) {
      if (this.deferWrites) this.deferred.deadlines.push({ ownerUserId: state.ownerUserId, at });
      else {
        getDb().prepare('UPDATE home_summary_discovery SET next_check_at=? WHERE owner_user_id=? AND next_check_at IS NOT ?')
          .run(at, state.ownerUserId, at);
      }
      this.deadlines.set(state.ownerUserId, at);
    }
    if (at !== null && at > now) this.earliest = Math.min(this.earliest ?? at, at);
    return at !== null && at <= now;
  }

  nextCheckAt(): number | null { return this.earliest; }
  /** What a deferred instance read but did not write. */
  writes(): HomeSummaryDiscoveryWrites {
    return { rows: [...this.deferred.rows], inputs: [...this.deferred.inputs], deadlines: [...this.deferred.deadlines], nextCheckAt: this.earliest };
  }
  clear(): void { this.inputs.clear(); this.deadlines.clear(); }
}
