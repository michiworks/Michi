/**
 * The wakes Michi owes chats (migration 0121): one row per requested turn a
 * source asks to start once what it waited on has finished. The source writes
 * the row in the same transaction as its terminal state (oweWake); the wake
 * dispatcher delivers it.
 *
 * The row's id is the requested turn id. A wake is delivered once a turns row
 * with that id exists: the turns row is the source of truth, so every
 * "pending" read here also requires that no such row exists (NOT_BEGUN),
 * which covers a crash after the begin commit and before markBegun. markBegun
 * then deletes the row, whatever its state.
 *
 * Each settle is one transaction with its dual write: the registration table
 * of the source (agent_run_watches.delivery_status for run_end,
 * thread_message_wakes.state for thread_reply) is written with raw SQL in the
 * same transaction as the wakes row, and only here (dualWrite). That keeps an
 * older build that reads only the registration tables consistent after a
 * downgrade, and lets boot reconciliation settle rows before any wake source
 * is registered.
 */
import { getDb, runInTransaction } from '../db';

export const WAKE_SOURCE_KINDS = ['run_end', 'run_question', 'workflow_end', 'thread_reply', 'cr_change', 'peer_reply', 'bot'] as const;
export type WakeSourceKind = (typeof WAKE_SOURCE_KINDS)[number];
export type WakeState = 'pending' | 'withdrawn' | 'undeliverable';

export interface WakeRecord {
  id: string;
  ownerUserId: string | null;
  workspaceId: string;
  targetNodeId: string;
  /** A kind this build does not know (written by a newer one) reads as is; no source delivers it. */
  sourceKind: WakeSourceKind;
  sourceRef: string;
  callerTurnId: string | null;
  state: WakeState;
  detail: string | null;
  attempts: number;
  notBefore: number | null;
  createdAt: number;
  updatedAt: number;
}

export type NewWake = Pick<WakeRecord, 'id' | 'ownerUserId' | 'workspaceId' | 'targetNodeId' | 'sourceKind' | 'sourceRef' | 'callerTurnId'>
  & { state?: Exclude<WakeState, 'withdrawn'>; detail?: string | null };

/** What a settle or a begin means for the source's registration table. */
type WakeOutcome =
  | { kind: 'began'; detail: string | null }
  | { kind: 'withdrawn' | 'undeliverable'; detail: string };

const settledListeners = new Set<(wake: WakeRecord, outcome: WakeOutcome) => void>();
/** Synchronous hooks share the source/outbox transaction, including rollback. */
export function onWakeSettled(listener: (wake: WakeRecord, outcome: WakeOutcome) => void): () => void {
  settledListeners.add(listener);
  return () => { settledListeners.delete(listener); };
}

interface WakeRow {
  id: string;
  owner_user_id: string | null;
  workspace_id: string;
  target_node_id: string;
  source_kind: string;
  source_ref: string;
  caller_turn_id: string | null;
  state: WakeState;
  detail: string | null;
  attempts: number;
  not_before: number | null;
  created_at: number;
  updated_at: number;
}

/** No turns row has the wake's id yet: the requested turn has not begun. */
const NOT_BEGUN = 'NOT EXISTS (SELECT 1 FROM turns t WHERE t.turn_id = wakes.id)';
const PENDING = `wakes.state = 'pending' AND ${NOT_BEGUN}`;

/** thread_reply's registration detail for a began wake when the source gave none. */
const BEGAN_DETAIL = 'began';

function isWakeSourceKind(value: string): value is WakeSourceKind {
  return (WAKE_SOURCE_KINDS as readonly string[]).includes(value);
}

function toRecord(row: WakeRow): WakeRecord {
  return {
    id: row.id,
    ownerUserId: row.owner_user_id,
    workspaceId: row.workspace_id,
    targetNodeId: row.target_node_id,
    sourceKind: row.source_kind as WakeSourceKind,
    sourceRef: row.source_ref,
    callerTurnId: row.caller_turn_id,
    state: row.state,
    detail: row.detail,
    attempts: row.attempts,
    notBefore: row.not_before,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * The only writer of a wake's registration table. Raw SQL, synchronous, and
 * always inside the caller's transaction. Each update is a compare-and-set on
 * the registration's open states, so a registration a downgraded build
 * already settled stays as it is; a began write on thread_reply also
 * overrides an earlier undeliverable settle, because the turn did begin.
 */
function dualWrite(wake: WakeRecord, outcome: WakeOutcome, now: number): void {
  for (const listener of settledListeners) listener(wake, outcome);
  const db = getDb();
  switch (wake.sourceKind) {
    case 'run_end': {
      // The same CAS as WatchDeliveryRecordStore.markTerminal (agents/agentRunAssembly.ts).
      const status = outcome.kind === 'began' ? 'delivered' : 'undeliverable';
      db.prepare(`UPDATE agent_run_watches SET delivery_status = ?, delivered_at = ?, updated_at = ?
        WHERE id = ? AND delivery_status = 'pending'`).run(status, now, now, wake.sourceRef);
      return;
    }
    case 'thread_reply': {
      if (outcome.kind === 'began') {
        db.prepare(`UPDATE thread_message_wakes SET state = 'delivered', detail = ?, delivered_at = ?, updated_at = ?
          WHERE target_turn_id = ? AND state IN ('pending', 'delivering', 'undeliverable')`)
          .run(outcome.detail ?? BEGAN_DETAIL, now, now, wake.sourceRef);
      } else {
        const detail = outcome.kind === 'withdrawn' ? 'caller_cancelled' : outcome.detail;
        db.prepare(`UPDATE thread_message_wakes SET state = 'undeliverable', detail = ?, updated_at = ?
          WHERE target_turn_id = ? AND state IN ('pending', 'delivering')`).run(detail, now, wake.sourceRef);
      }
      return;
    }
    case 'run_question':
    case 'workflow_end':
    case 'cr_change':
    case 'peer_reply':
    case 'bot':
      // No registration column: the wakes row is the only record (a CR follow's events name the wake, crFollow/store.ts;
      // a cross-machine reply's record names it, crossMachine/crossMachineWrites.ts).
      return;
    default:
      // A kind a newer build wrote: this build has no registration to keep in step.
      return;
  }
}

export function getWake(id: string): WakeRecord | null {
  const row = getDb().prepare('SELECT * FROM wakes WHERE id = ?').get(id) as WakeRow | undefined;
  return row ? toRecord(row) : null;
}

/**
 * INSERT OR IGNORE; true when this call wrote the row. Call inside the
 * source's transaction. A row inserted as undeliverable applies the dual
 * write in the same transaction.
 */
export function oweWake(wake: NewWake, now = Date.now()): boolean {
  if (!isWakeSourceKind(wake.sourceKind)) throw new Error(`Unknown wake source kind: ${String(wake.sourceKind)}`);
  const state = wake.state ?? 'pending';
  const detail = wake.detail ?? null;
  return runInTransaction(() => {
    const inserted = getDb().prepare(`INSERT OR IGNORE INTO wakes
      (id, owner_user_id, workspace_id, target_node_id, source_kind, source_ref, caller_turn_id,
       state, detail, attempts, not_before, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`)
      .run(wake.id, wake.ownerUserId, wake.workspaceId, wake.targetNodeId, wake.sourceKind, wake.sourceRef,
        wake.callerTurnId, state, detail, now, now).changes === 1;
    if (inserted && state === 'undeliverable') {
      const record = getWake(wake.id);
      if (record) dualWrite(record, { kind: 'undeliverable', detail: detail ?? 'undeliverable' }, now);
    }
    return inserted;
  });
}

/** CAS pending (and not begun) -> `state`, then the dual write; the caller holds the transaction. */
function settleInTransaction(wake: WakeRecord, state: 'withdrawn' | 'undeliverable', detail: string, now: number): boolean {
  const changed = getDb().prepare(`UPDATE wakes SET state = ?, detail = ?, updated_at = ?
    WHERE id = ? AND ${PENDING}`).run(state, detail, now, wake.id).changes === 1;
  if (changed) dualWrite(wake, { kind: state, detail }, now);
  return changed;
}

/**
 * One transaction: CAS pending -> `state`, then the dual write. False when
 * the wake is not pending, or its turn has begun (markBegun records that).
 * It does not know the wake dispatcher's committing deliveries: after boot,
 * settle through the dispatcher, which skips or cancels those.
 */
export function settleWake(id: string, state: 'withdrawn' | 'undeliverable', detail: string, now = Date.now()): boolean {
  return runInTransaction(() => {
    const wake = getWake(id);
    return !!wake && settleInTransaction(wake, state, detail, now);
  });
}

/**
 * One transaction: the 'began' dual write, then DELETE the row by id,
 * whatever its state. Only when a turns row with this id exists; false
 * otherwise (and when there is no row).
 */
export function markBegun(id: string, detail?: string): boolean {
  const now = Date.now();
  return runInTransaction(() => {
    const db = getDb();
    if (!db.prepare('SELECT 1 FROM turns WHERE turn_id = ?').get(id)) return false;
    const wake = getWake(id);
    if (!wake) return false;
    dualWrite(wake, { kind: 'began', detail: detail ?? null }, now);
    db.prepare('DELETE FROM wakes WHERE id = ?').run(id);
    return true;
  });
}

/** attempts+1 and not_before; the new attempts count, or null when the wake is not pending. */
export function recordWakeFailure(id: string, detail: string, notBefore: number, now = Date.now()): number | null {
  const row = getDb().prepare(`UPDATE wakes SET attempts = attempts + 1, detail = ?, not_before = ?, updated_at = ?
    WHERE id = ? AND ${PENDING} RETURNING attempts`).get(detail, notBefore, now, id) as { attempts: number } | undefined;
  return row ? row.attempts : null;
}

/**
 * Pending rows created at or before `atOrBefore`, in (created_at, id) order,
 * after the `after` cursor (exclusive). Inclusive of `atOrBefore`, so rows
 * boot reconciliation writes with created_at = bootAt are listed.
 */
export function listPendingWakes(
  atOrBefore: number,
  after: { createdAt: number; id: string } | null,
  limit: number,
): WakeRecord[] {
  const rows = after
    ? getDb().prepare(`SELECT * FROM wakes WHERE ${PENDING} AND created_at <= ?
        AND (created_at > ? OR (created_at = ? AND id > ?))
        ORDER BY created_at, id LIMIT ?`).all(atOrBefore, after.createdAt, after.createdAt, after.id, limit)
    : getDb().prepare(`SELECT * FROM wakes WHERE ${PENDING} AND created_at <= ?
        ORDER BY created_at, id LIMIT ?`).all(atOrBefore, limit);
  return (rows as unknown as WakeRow[]).map(toRecord);
}

/** Settles each pending row `select` lists as withdrawn with `detail`, in one transaction; their ids. */
function withdrawWhere(select: () => WakeRow[], skip: ReadonlySet<string>, detail: string, now: number): string[] {
  return runInTransaction(() => {
    const withdrawn: string[] = [];
    for (const row of select()) {
      if (skip.has(row.id)) continue;
      if (settleInTransaction(toRecord(row), 'withdrawn', detail, now)) withdrawn.push(row.id);
    }
    return withdrawn;
  });
}

/**
 * Pending, not-begun wakes owed to `callerTurnId` whose kind is in `kinds`,
 * except the ids in `skip` (deliveries already committing): settled
 * withdrawn 'caller_stopped' with their dual write. Their ids.
 */
export function withdrawCallerWakes(
  callerTurnId: string,
  kinds: readonly WakeSourceKind[],
  skip: ReadonlySet<string>,
  now = Date.now(),
): string[] {
  if (kinds.length === 0) return [];
  const marks = kinds.map(() => '?').join(', ');
  return withdrawWhere(
    () => getDb().prepare(`SELECT * FROM wakes WHERE caller_turn_id = ? AND source_kind IN (${marks}) AND ${PENDING}
      ORDER BY created_at, id`).all(callerTurnId, ...kinds) as unknown as WakeRow[],
    skip, 'caller_stopped', now,
  );
}

/**
 * The source's pending, not-begun wakes for `sourceRef`, except the ids in
 * `skip` (deliveries already committing), settled withdrawn with `detail`
 * and their dual write. Call inside the source's own transaction (a
 * workflow run reopened by a retry). Their ids.
 */
export function withdrawSourceWakes(
  kind: WakeSourceKind,
  sourceRef: string,
  detail: string,
  skip: ReadonlySet<string>,
  now = Date.now(),
): string[] {
  return withdrawWhere(
    () => getDb().prepare(`SELECT * FROM wakes WHERE source_kind = ? AND source_ref = ? AND ${PENDING}
      ORDER BY created_at, id`).all(kind, sourceRef) as unknown as WakeRow[],
    skip, detail, now,
  );
}

const PRUNE_PAGE = 100;

/**
 * Boot: markBegun for every row whose turn exists, then deletes withdrawn
 * and undeliverable rows last updated before `settledBefore`. Pending rows
 * are never aged out. The number of rows removed.
 */
export function pruneWakes(settledBefore: number): number {
  const db = getDb();
  let removed = 0;
  let after = '';
  for (;;) {
    const ids = (db.prepare(`SELECT id FROM wakes WHERE id > ?
      AND EXISTS (SELECT 1 FROM turns t WHERE t.turn_id = wakes.id) ORDER BY id LIMIT ?`)
      .all(after, PRUNE_PAGE) as Array<{ id: string }>).map((row) => row.id);
    if (ids.length === 0) break;
    removed += runInTransaction(() => ids.filter((id) => markBegun(id)).length);
    after = ids[ids.length - 1]!;
  }
  removed += Number(db.prepare(`DELETE FROM wakes WHERE state IN ('withdrawn', 'undeliverable') AND updated_at < ?`)
    .run(settledBefore).changes);
  return removed;
}

/** The Run id expression is a SQL column name or a bound parameter. */
export function pendingRunWakeSql(runId: 'agent_runs.id' | '?'): string {
  return `EXISTS (SELECT 1 FROM agent_run_watch_members m
    JOIN agent_run_watches w ON w.id = m.watch_id
    JOIN wakes ON wakes.id = w.requested_turn_id AND wakes.source_kind = 'run_end'
    WHERE m.run_id = ${runId} AND ${PENDING})`;
}

export function runHeldByPendingWake(runId: string): boolean {
  return !!getDb().prepare(`SELECT 1 WHERE ${pendingRunWakeSql('?')}`).get(runId);
}

/**
 * Fired wake Watches with neither a Parent chat nor a Parent Run (a hard
 * delete of the chat cascaded its wakes row and nulled the Watch's parent
 * columns): nothing can deliver them, so their registration settles
 * undeliverable. The number settled.
 */
export function settleOrphanedWakeWatches(now = Date.now()): number {
  return Number(getDb().prepare(`UPDATE agent_run_watches SET delivery_status = 'undeliverable', delivered_at = ?, updated_at = ?
    WHERE status = 'fired' AND delivery_status = 'pending' AND completion_behavior = 'wake'
      AND parent_node_id IS NULL AND parent_run_id IS NULL`).run(now, now).changes);
}

/** Attention / Today: a pending, not-begun wake targets the node (and, when given, is owed to `callerTurnId`). */
export function hasPendingWake(nodeId: string, callerTurnId?: string): boolean {
  const row = callerTurnId === undefined
    ? getDb().prepare(`SELECT 1 FROM wakes WHERE target_node_id = ? AND ${PENDING} LIMIT 1`).get(nodeId)
    : getDb().prepare(`SELECT 1 FROM wakes WHERE target_node_id = ? AND caller_turn_id = ? AND ${PENDING} LIMIT 1`)
      .get(nodeId, callerTurnId);
  return !!row;
}

const SQL_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** SQL fragment for Today/Home: EXISTS a pending, not-begun wake targeting `${nodeAlias}.id`. */
export function pendingWakeSql(nodeAlias: string): string {
  if (!SQL_IDENTIFIER.test(nodeAlias)) throw new Error(`Invalid SQL alias: ${nodeAlias}`);
  return `EXISTS (SELECT 1 FROM wakes WHERE wakes.target_node_id = ${nodeAlias}.id AND ${PENDING})`;
}
