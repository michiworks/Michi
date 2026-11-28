/**
 * Boot reconciliation of owed wakes: synchronous, database only, idempotent.
 * It runs on every boot right after recoverInterruptedTurns, which also
 * covers a downgrade followed by a re-upgrade, and needs no registered wake
 * source: every settle goes through wakeStore with its dual write.
 *
 * Each step reads raw columns and runs one transaction per page of rows.
 * Pending wakes rows have no age cutoff: they are explicit owed markers, and
 * backoff, attempts or a source switching on end them.
 *
 * The steps, in order:
 *   0. existing wakes rows (reconcileWakeRows)
 *   1. fired chat-target Watches a pre-wakes build left owed (reconcileFiredWatches)
 *   2. send_to_thread registrations a previous process left open (reconcileThreadWakes)
 * Workflow runs have no marker, so a run that ended before the upgrade
 * counts as handled.
 */
import { getDb, runInTransaction } from '../db';
import { pruneSettledThreadWakes, threadReplyWake } from '../threadMessageWakeStore';
import { BACKEND_RESTARTED_ERROR } from '../turnPersistence.recipes';
import { oweWake, pruneWakes, settleOrphanedWakeWatches, settleWake } from './wakeStore';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Withdrawn and undeliverable rows are kept this long, like thread_message_wakes' settled rows. */
export const WAKE_SETTLED_RETENTION_MS = 14 * DAY_MS;
/**
 * A legacy owed wake (one a pre-wakes build left, never a wakes row) older
 * than this settles undeliverable instead of waking its chat now, like an
 * attention record's age limit: a result from days ago is history, not news.
 */
export const WAKE_STALE_MS = DAY_MS;
const PAGE = 100;

export interface WakeReconciliation {
  /** Rows deleted: begun (with their began dual write) or settled long ago. */
  pruned: number;
  /** Pending rows whose registration a downgraded build had settled: now undeliverable / legacy_settled. */
  legacySettled: number;
  /** Fired chat Watches left pending: now owed a run_end wake (created_at = now). */
  watchesOwed: number;
  /** Fired chat Watches whose wake turn already exists: recorded delivered. */
  watchesDelivered: number;
  /** Fired Watches settled undeliverable: older than WAKE_STALE_MS, or with no Parent left. */
  watchesSettled: number;
  /** Settled send_to_thread registrations deleted after WAKE_SETTLED_RETENTION_MS. */
  threadWakesPruned: number;
  /** Open send_to_thread registrations whose target ended: now owed a thread_reply wake (created_at = now). */
  threadRepliesOwed: number;
  /** Open send_to_thread registrations whose reply turn already exists: recorded delivered. */
  threadRepliesDelivered: number;
  /** Open send_to_thread registrations settled undeliverable: the restart cut the answer short, the message never began, or stale. */
  threadWakesSettled: number;
}

export function reconcileWakesAtBoot(input: { now: number }): WakeReconciliation {
  const rows = reconcileWakeRows(input.now);
  return { ...rows, ...reconcileFiredWatches(input.now), ...reconcileThreadWakes(input.now) };
}

/**
 * Step 0, the existing wakes rows: rows whose turn began are recorded as
 * begun and deleted, old settled rows are deleted, and a pending row whose
 * registration is already settled (by a downgraded build that delivered or
 * gave up on it) is settled undeliverable / legacy_settled.
 */
function reconcileWakeRows(now: number): Pick<WakeReconciliation, 'pruned' | 'legacySettled'> {
  const pruned = pruneWakes(now - WAKE_SETTLED_RETENTION_MS);
  let legacySettled = 0;
  let after: { createdAt: number; id: string } | null = null;
  for (;;) {
    const page = legacySettledPage(after);
    if (page.length === 0) break;
    legacySettled += runInTransaction(() =>
      page.filter((row) => settleWake(row.id, 'undeliverable', 'legacy_settled', now)).length);
    const last = page[page.length - 1]!;
    after = { createdAt: last.created_at, id: last.id };
  }
  return { pruned, legacySettled };
}

/** Pending, not-begun rows whose registration is no longer open, after the cursor. */
function legacySettledPage(after: { createdAt: number; id: string } | null): Array<{ id: string; created_at: number }> {
  return getDb().prepare(`SELECT wakes.id, wakes.created_at FROM wakes
    WHERE wakes.state = 'pending'
      AND NOT EXISTS (SELECT 1 FROM turns t WHERE t.turn_id = wakes.id)
      AND (? IS NULL OR wakes.created_at > ? OR (wakes.created_at = ? AND wakes.id > ?))
      AND (
        (wakes.source_kind = 'run_end' AND EXISTS (SELECT 1 FROM agent_run_watches w
          WHERE w.id = wakes.source_ref AND w.delivery_status IS NOT NULL AND w.delivery_status <> 'pending'))
        OR (wakes.source_kind = 'thread_reply' AND EXISTS (SELECT 1 FROM thread_message_wakes r
          WHERE r.target_turn_id = wakes.source_ref AND r.state IN ('delivered', 'undeliverable')))
      )
    ORDER BY wakes.created_at, wakes.id LIMIT ?`)
    .all(after?.createdAt ?? null, after?.createdAt ?? null, after?.createdAt ?? null, after?.id ?? null, PAGE) as
    Array<{ id: string; created_at: number }>;
}

/**
 * Step 1, fired wake Watches of a Parent chat whose delivery is still
 * pending and that have no wakes row: a pre-wakes build fired them and had
 * not delivered (or recorded) the wake. A Watch whose wake turn exists (it
 * ran, or a pre-wakes build spared it and this boot marked it interrupted)
 * is recorded delivered; one fired more than WAKE_STALE_MS ago settles
 * undeliverable, silently; the rest are owed a run_end wake now. Watches with
 * neither Parent settle undeliverable; those of a Parent Run, notify Watches
 * and active Watches are left to the Watch coordinator.
 */
function reconcileFiredWatches(now: number): Pick<WakeReconciliation, 'watchesOwed' | 'watchesDelivered' | 'watchesSettled'> {
  const db = getDb();
  let watchesOwed = 0;
  let watchesDelivered = 0;
  let watchesSettled = settleOrphanedWakeWatches(now);
  const mark = db.prepare(`UPDATE agent_run_watches SET delivery_status = ?, delivered_at = ?, updated_at = ?
    WHERE id = ? AND delivery_status = 'pending'`);
  let after = '';
  for (;;) {
    const page = db.prepare(`SELECT w.id, w.owner_user_id, w.workspace_id, w.parent_node_id, w.parent_turn_id,
        w.requested_turn_id, w.fired_at,
        EXISTS (SELECT 1 FROM turns t WHERE t.turn_id = w.requested_turn_id) AS begun
      FROM agent_run_watches w
      WHERE w.status = 'fired' AND w.completion_behavior = 'wake' AND w.delivery_status = 'pending'
        AND w.parent_node_id IS NOT NULL AND w.id > ?
        AND NOT EXISTS (SELECT 1 FROM wakes k WHERE k.id = w.requested_turn_id)
      ORDER BY w.id LIMIT ?`).all(after, PAGE) as Array<{
        id: string; owner_user_id: string; workspace_id: string; parent_node_id: string; parent_turn_id: string | null;
        requested_turn_id: string; fired_at: number | null; begun: number;
      }>;
    if (page.length === 0) break;
    runInTransaction(() => {
      for (const watch of page) {
        if (watch.begun) {
          mark.run('delivered', now, now, watch.id);
          watchesDelivered += 1;
        } else if ((watch.fired_at ?? 0) < now - WAKE_STALE_MS) {
          mark.run('undeliverable', now, now, watch.id);
          watchesSettled += 1;
        } else if (oweWake({
          id: watch.requested_turn_id, ownerUserId: watch.owner_user_id, workspaceId: watch.workspace_id,
          targetNodeId: watch.parent_node_id, sourceKind: 'run_end', sourceRef: watch.id, callerTurnId: watch.parent_turn_id,
        }, now)) {
          watchesOwed += 1;
        }
      }
    });
    after = page[page.length - 1]!.id;
    if (page.length < PAGE) break;
  }
  return { watchesOwed, watchesDelivered, watchesSettled };
}

type ThreadWakeCounts = Pick<WakeReconciliation, 'threadWakesPruned' | 'threadRepliesOwed' | 'threadRepliesDelivered' | 'threadWakesSettled'>;

interface OpenThreadWakeRow {
  target_turn_id: string;
  requested_turn_id: string;
  owner_user_id: string | null;
  workspace_id: string;
  caller_node_id: string;
  caller_turn_id: string | null;
  state: 'pending' | 'delivering';
  begun: number;
  owed: number;
  target_status: 'active' | 'completed' | 'cancelled' | 'error' | null;
  target_error: string | null;
  target_ended_at: number | null;
}

/**
 * Step 2, the send_to_thread registrations a previous process left open
 * (pending: the target was still answering or its wake had not fired;
 * delivering: fired, or claimed by a build before the wakes table). This
 * runs after recoverInterruptedTurns, so no target is still answering, and
 * before this process registers any wake.
 *
 * - The reply turn exists: recorded delivered ('began'), as it is not run again.
 * - The message never began, or the restart cut its answer short: nobody
 *   may be at the keyboard, so no turn starts (`not_started`, `interrupted`).
 *   A "never began" reply owed before the restart settles with its wakes row.
 * - A wakes row is owed already: left to the dispatcher (a claim an older
 *   build handed back to pending is taken again, so the row is still wanted).
 * - The target ended more than WAKE_STALE_MS ago (a record a build before the
 *   wakes table left): history, settled `stale`, silently.
 * - Otherwise the wake fires as at runtime: delivering, and a thread_reply
 *   wakes row with created_at = now, so open(bootAt) lists it. A legacy
 *   delivering row counts as fired.
 *
 * Old attempts are not carried over. Settled registrations older than
 * WAKE_SETTLED_RETENTION_MS are deleted first.
 */
function reconcileThreadWakes(now: number): ThreadWakeCounts {
  const db = getDb();
  const counts: ThreadWakeCounts = {
    threadWakesPruned: pruneSettledThreadWakes(now - WAKE_SETTLED_RETENTION_MS),
    threadRepliesOwed: 0,
    threadRepliesDelivered: 0,
    threadWakesSettled: 0,
  };
  const settle = db.prepare(`UPDATE thread_message_wakes SET state = ?, detail = ?, updated_at = ?,
      delivered_at = CASE WHEN ? = 'delivered' THEN ? ELSE delivered_at END
    WHERE target_turn_id = ? AND state IN ('pending', 'delivering')`);
  const claim = db.prepare(`UPDATE thread_message_wakes SET state = 'delivering', updated_at = ?
    WHERE target_turn_id = ? AND state = 'pending'`);
  const mark = (row: OpenThreadWakeRow, state: 'delivered' | 'undeliverable', detail: string) =>
    settle.run(state, detail, now, state, now, row.target_turn_id);
  let after = '';
  for (;;) {
    const page = db.prepare(`SELECT r.target_turn_id, r.requested_turn_id, r.owner_user_id, r.workspace_id,
        r.caller_node_id, r.caller_turn_id, r.state,
        EXISTS (SELECT 1 FROM turns b WHERE b.turn_id = r.requested_turn_id) AS begun,
        EXISTS (SELECT 1 FROM wakes k WHERE k.id = r.requested_turn_id) AS owed,
        t.status AS target_status, t.error AS target_error, COALESCE(t.completed_at, t.updated_at) AS target_ended_at
      FROM thread_message_wakes r LEFT JOIN turns t ON t.turn_id = r.target_turn_id
      WHERE r.state IN ('pending', 'delivering') AND r.target_turn_id > ?
      ORDER BY r.target_turn_id LIMIT ?`).all(after, PAGE) as unknown as OpenThreadWakeRow[];
    if (page.length === 0) break;
    runInTransaction(() => {
      for (const row of page) {
        if (row.begun) {
          mark(row, 'delivered', 'began');
          counts.threadRepliesDelivered += 1;
        } else if (row.owed && row.target_status === null) {
          // Owed at runtime with the "never began" reply, not delivered before the restart:
          // like a message that never began, it starts nothing now. settleWake dual-writes
          // the registration; mark covers one a downgraded build handed back to pending.
          settleWake(row.requested_turn_id, 'undeliverable', 'not_started', now);
          mark(row, 'undeliverable', 'not_started');
          counts.threadWakesSettled += 1;
        } else if (row.owed) {
          claim.run(now, row.target_turn_id);
        } else if (row.target_status === null) {
          mark(row, 'undeliverable', 'not_started');
          counts.threadWakesSettled += 1;
        } else if (row.target_status === 'active') {
          // Still answering (only a turn this boot did not mark interrupted): its end fires it.
          continue;
        } else if (row.target_status === 'error' && row.target_error === BACKEND_RESTARTED_ERROR) {
          mark(row, 'undeliverable', 'interrupted');
          counts.threadWakesSettled += 1;
        } else if ((row.target_ended_at ?? 0) < now - WAKE_STALE_MS) {
          mark(row, 'undeliverable', 'stale');
          counts.threadWakesSettled += 1;
        } else {
          claim.run(now, row.target_turn_id);
          if (oweWake(threadReplyWake(threadWakeOf(row)), now)) counts.threadRepliesOwed += 1;
        }
      }
    });
    after = page[page.length - 1]!.target_turn_id;
    if (page.length < PAGE) break;
  }
  return counts;
}

/** The record fields threadReplyWake reads. */
function threadWakeOf(row: OpenThreadWakeRow): Parameters<typeof threadReplyWake>[0] {
  return {
    requestedTurnId: row.requested_turn_id,
    ownerUserId: row.owner_user_id,
    workspaceId: row.workspace_id,
    callerNodeId: row.caller_node_id,
    targetTurnId: row.target_turn_id,
    callerTurnId: row.caller_turn_id,
  };
}
