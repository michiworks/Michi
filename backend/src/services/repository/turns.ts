import { isAgentRunChatTurn, AGENT_RUN_CHAT_RESTARTED } from '../agentRunChatIdentity';
import type { DurableTurnSnapshot } from 'michi-shared';
import { prepareCached, runInTransaction } from '../db';
import { BACKEND_RESTARTED_ERROR } from '../turnPersistence.recipes';
import { mainThreadDb } from '../turnPersistence.mainAdapter';
import { coreBeginTurn, coreCheckpointTurn, coreFinalizeTurn } from '../turnPersistence.core';
import type { MessageRow } from './messages';
import { lastTurnStreamEvent, readTurnStreamEvents, type TurnWriteSnapshot } from '../turnStreamEvents';

// ── Turn lifecycle — delegated to turnPersistence.core ──────────────────────
//
// The business logic lives in turnPersistence.core.ts. This file provides
// the main-thread adapter (DbPrimitives over prepareCached / runInTransaction)
// and thin wrappers that preserve the existing export signatures.

export interface TurnRow {
  turn_id: string;
  node_id: string;
  user_message_id: string | null;
  assistant_message_id: string;
  status: DurableTurnSnapshot['status'];
  last_seq: number;
  stop_reason: string | null;
  error: string | null;
  started_at: number;
  checkpoint_at: number | null;
  completed_at: number | null;
  completion_seq: number | null;
  updated_at: number;
}

/** Insert deterministic provisional messages and the turn receipt atomically. */
export function beginTurn(snapshot: DurableTurnSnapshot): TurnRow {
  return coreBeginTurn(mainThreadDb, snapshot) as unknown as TurnRow;
}

/** Persist a bounded partial snapshot without marking the turn terminal; payloadBytes as coreCheckpointTurn. */
export function checkpointTurn(snapshot: TurnWriteSnapshot): { turn: TurnRow; payloadBytes: number | null } {
  const { turn, payloadBytes } = coreCheckpointTurn(mainThreadDb, snapshot);
  return { turn: turn as unknown as TurnRow, payloadBytes };
}

/** Atomically materialize the canonical terminal snapshot before SSE success. */
export function finalizeTurn(snapshot: TurnWriteSnapshot): TurnRow {
  return coreFinalizeTurn(mainThreadDb, snapshot) as unknown as TurnRow;
}

/**
 * Whether a foreground turn's stored stream events (turnStreamEvents.ts) can
 * replay it to the end, owner-scoped like getSavedTurn: the turn ended, its
 * rows reach its last_seq, and they end with its own done or error, or the
 * turn was interrupted by a restart (startup recovery adds no frame; the route
 * sends the restart error). Null when they were never stored (a self-turn, a
 * turn before migration 0132), were pruned, or the turn has not ended: a
 * replay that stopped short of the end would only reconnect again.
 */
export function turnStreamReplayState(
  nodeId: string,
  turnId: string,
  userId?: string,
): { turn: TurnRow; restarted: boolean } | null {
  const turn = getSavedTurn(nodeId, turnId, userId)?.turn;
  if (!turn || turn.status === 'active' || turn.user_message_id === null) return null;
  const last = lastTurnStreamEvent(mainThreadDb, turnId);
  if (!last || last.seq !== turn.last_seq) return null;
  if (last.event === 'done' || last.event === 'error') return { turn, restarted: false };
  return turn.error === BACKEND_RESTARTED_ERROR ? { turn, restarted: true } : null;
}

/** turnStreamReplayState with the stored events from `fromSeq` (inclusive). */
export function getTurnStreamReplay(nodeId: string, turnId: string, fromSeq: number, userId?: string) {
  const state = turnStreamReplayState(nodeId, turnId, userId);
  if (!state) return null;
  return { ...state, events: readTurnStreamEvents(mainThreadDb, turnId, Math.max(0, fromSeq)) };
}

/** One turn receipt of this node and its stored assistant row, owner-scoped
 *  like listMessages. Read when the turn's live replay is gone. */
export function getSavedTurn(
  nodeId: string,
  turnId: string,
  userId?: string,
): { turn: TurnRow; message: MessageRow | null } | null {
  const turn = (process.env.MICHI_CLOUD === '1' && userId !== undefined
    ? prepareCached(`SELECT t.* FROM turns t JOIN nodes n ON t.node_id = n.id JOIN workspaces w ON n.workspace_id = w.id
        WHERE t.node_id = ? AND t.turn_id = ? AND w.owner_user_id = ?`).get(nodeId, turnId, userId)
    : prepareCached('SELECT * FROM turns WHERE node_id = ? AND turn_id = ?').get(nodeId, turnId)) as TurnRow | undefined;
  if (!turn) return null;
  const message = prepareCached('SELECT * FROM messages WHERE id = ? AND node_id = ?')
    .get(turn.assistant_message_id, nodeId) as MessageRow | undefined;
  return { turn, message: message ?? null };
}

/** Whether the node has a turn receipt besides `turnId`, of any status. */
export function hasOtherTurn(nodeId: string, turnId: string): boolean {
  return prepareCached('SELECT 1 FROM turns WHERE node_id = ? AND turn_id <> ? LIMIT 1').get(nodeId, turnId) !== undefined;
}

/** Newest turn first: by start, then by last write when two started at once. */
export const LATEST_TURN_ORDER = 't.started_at DESC, t.updated_at DESC';

/** This node's newest turn receipt, or its newest with `status`; owner-scoped like getSavedTurn. */
export function getLatestTurn(nodeId: string, userId?: string, status?: TurnRow['status']): TurnRow | null {
  const statusClause = status === undefined ? '' : ' AND t.status = ?';
  const statusArgs = status === undefined ? [] : [status];
  const row = process.env.MICHI_CLOUD === '1' && userId !== undefined
    ? prepareCached(`SELECT t.* FROM turns t JOIN nodes n ON t.node_id = n.id JOIN workspaces w ON n.workspace_id = w.id
        WHERE t.node_id = ? AND w.owner_user_id = ?${statusClause} ORDER BY ${LATEST_TURN_ORDER} LIMIT 1`).get(nodeId, userId, ...statusArgs)
    : prepareCached(`SELECT t.* FROM turns t WHERE t.node_id = ?${statusClause} ORDER BY ${LATEST_TURN_ORDER} LIMIT 1`)
      .get(nodeId, ...statusArgs);
  return (row as TurnRow | undefined) ?? null;
}

/**
 * A Stop asked of a turn that is still running: its stop reason says so
 * before the runtime settles, so a process that dies in between leaves the
 * turn stopped, not interrupted (recoverInterruptedTurns), and nothing
 * continues it. Finalize writes the turn's own stop reason over it. False
 * when the turn is not active here.
 */
export function recordStopRequested(turnId: string, now = Date.now()): boolean {
  return prepareCached(`UPDATE turns SET stop_reason = 'cancelled', updated_at = ?
    WHERE turn_id = ? AND status = 'active'`).run(now, turnId).changes > 0;
}

/**
 * Mark checkpointed turns left active by a previous process as interrupted,
 * or as stopped when a Stop was asked of them first (recordStopRequested).
 *
 * The receipt gets the same restart marker `chatHub.persistError` writes when
 * the shutdown path finalizes before the database closes. `last_seq` stays at
 * the last checkpoint: after a restart no stream frame of the turn exists to
 * name, and readers of an error receipt (the hydration summary, the saved-turn
 * read) do not use it.
 */
export function recoverInterruptedTurns(now = Date.now()): number {
  return runInTransaction(() => {
    const interrupted = prepareCached("SELECT turn_id, node_id, stop_reason FROM turns WHERE status = 'active'")
      .all() as Array<{ turn_id: string; node_id: string; stop_reason: string | null }>;
    if (interrupted.length === 0) return 0;
    const updateTurn = prepareCached(`UPDATE turns
      SET status = ?, error = ?, completed_at = ?, updated_at = ?
      WHERE turn_id = ? AND status = 'active'`);
    const updateNode = prepareCached(`
      UPDATE nodes SET status = ? WHERE id = ? AND status = 'streaming'
    `);
    for (const turn of interrupted) {
      const stopped = turn.stop_reason === 'cancelled';
      updateTurn.run(stopped ? 'cancelled' : 'error', stopped ? null : isAgentRunChatTurn(turn.turn_id) ? AGENT_RUN_CHAT_RESTARTED : BACKEND_RESTARTED_ERROR, now, now, turn.turn_id);
      updateNode.run(stopped ? 'idle' : 'error', turn.node_id);
    }
    return interrupted.length;
  });
}
