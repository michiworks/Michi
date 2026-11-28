/**
 * workflow_waits (migration 0111): one row per waitFor() a script run asked
 * for, keyed by the run and the effect key. query_json holds the query as
 * its source checked it, when the wait began, what the first look saw
 * (`since`, a source's baseline) and, once it is done, how it ended (`end`),
 * so an effect taken up again after a restart gets the same answer.
 */
import type { WorkflowWaitSource } from 'michi-shared';
import { getDb } from '../../db';
import type { WorkflowEffectOutcome } from '../executors';

export interface WaitQueryState {
  query: unknown;
  startedAt: number;
  since: unknown;
  end?: WorkflowEffectOutcome;
}

export interface WaitRow {
  runId: string;
  effectKey: string;
  source: WorkflowWaitSource;
  query: WaitQueryState;
  label: string;
  link: string | null;
  nextCheckAt: number;
  giveUpAt: number | null;
  lastCheckAt: number | null;
  lastOutcome: string | null;
  polls: number;
  /** While Authentication is expired: when the checks paused. */
  pausedSince: number | null;
  doneAt: number | null;
}

export interface WaitStore {
  get(runId: string, effectKey: string): WaitRow | null;
  insert(row: WaitRow): void;
  /** Writes every column but the key and the source. */
  save(row: WaitRow): void;
  /** Open waits of these runs due at `now`, the most overdue first (then the oldest). */
  due(now: number, runIds: readonly string[], limit: number): Array<Pick<WaitRow, 'runId' | 'effectKey'>>;
}

interface Row {
  run_id: string; effect_key: string; source: string; query_json: string; label: string; link: string | null; next_check_at: number;
  give_up_at: number | null; last_check_at: number | null; last_outcome: string | null; polls: number; paused_since: number | null; done_at: number | null;
}

function toRow(row: Row): WaitRow {
  let query: WaitQueryState;
  try {
    query = JSON.parse(row.query_json) as WaitQueryState;
  } catch {
    query = { query: null, startedAt: 0, since: null };
  }
  return {
    runId: row.run_id, effectKey: row.effect_key, source: row.source as WorkflowWaitSource, query, label: row.label, link: row.link,
    nextCheckAt: row.next_check_at, giveUpAt: row.give_up_at, lastCheckAt: row.last_check_at, lastOutcome: row.last_outcome,
    polls: row.polls, pausedSince: row.paused_since, doneAt: row.done_at,
  };
}

export class SqliteWaitStore implements WaitStore {
  get(runId: string, effectKey: string): WaitRow | null {
    const row = getDb().prepare('SELECT * FROM workflow_waits WHERE run_id = ? AND effect_key = ?').get(runId, effectKey) as Row | undefined;
    return row ? toRow(row) : null;
  }

  insert(row: WaitRow): void {
    getDb().prepare(`INSERT INTO workflow_waits (run_id, effect_key, source, query_json, label, link, next_check_at, give_up_at,
        last_check_at, last_outcome, polls, paused_since, done_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      row.runId, row.effectKey, row.source, JSON.stringify(row.query), row.label, row.link, row.nextCheckAt, row.giveUpAt,
      row.lastCheckAt, row.lastOutcome, row.polls, row.pausedSince, row.doneAt,
    );
  }

  save(row: WaitRow): void {
    getDb().prepare(`UPDATE workflow_waits SET query_json = ?, label = ?, link = ?, next_check_at = ?, give_up_at = ?, last_check_at = ?,
        last_outcome = ?, polls = ?, paused_since = ?, done_at = ? WHERE run_id = ? AND effect_key = ?`).run(
      JSON.stringify(row.query), row.label, row.link, row.nextCheckAt, row.giveUpAt, row.lastCheckAt, row.lastOutcome, row.polls,
      row.pausedSince, row.doneAt, row.runId, row.effectKey,
    );
  }

  due(now: number, runIds: readonly string[], limit: number): Array<Pick<WaitRow, 'runId' | 'effectKey'>> {
    if (runIds.length === 0) return [];
    return (getDb().prepare(`SELECT run_id, effect_key FROM workflow_waits
      WHERE done_at IS NULL AND next_check_at <= ? AND run_id IN (SELECT value FROM json_each(?))
      ORDER BY next_check_at, rowid LIMIT ?`).all(now, JSON.stringify(runIds), limit) as Array<{ run_id: string; effect_key: string }>)
      .map((row) => ({ runId: row.run_id, effectKey: row.effect_key }));
  }
}
