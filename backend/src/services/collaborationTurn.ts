/**
 * Collaboration turns: turns whose user message no person wrote. A thread
 * message or a thread reply (`threadMessage` metadata, agents/threadMessageTool.ts
 * and agents/threadMessageWakes.ts). Not one: a multi-model plan's step
 * (`threadMessage.plan`), a Companion follow-up (`companionSend`) and a
 * Scheduled Job's run (`scheduledJobId`), which the person started or set up
 * to read.
 *
 * The user's view folds collaboration turns, so an agent's answer in one
 * stays in the fold; what the user needs to know from such a turn the agent
 * shows with show_to_user (agents/showToUser.ts). A message a person steered
 * into the turn makes it theirs, shown as any turn is. An automatic
 * continuation (`autoContinue`) is Michi's, not the person's: it counts as
 * the turn it continues.
 *
 * The same rules as the windows' (shared collaborationTurn:
 * isCollaborationInput, continuedTurnId, isSilentCollaborationTurn); this module reads them from data.db for the
 * turn running now. A steer reaches data.db with the turn's next checkpoint,
 * so one sent moments before a call may not count yet.
 */

import { CONTINUATION_LOOKBACK, continuedTurnId, isCollaborationInput, isPersonChatMessage } from 'michi-shared';
import { openDbOrNull } from './db';

/** How the user's view shows a turn's answer: inside a fold, or as it is. */
type TurnView = 'folded' | 'shown';

interface TurnMessageRow {
  user_message_id: string | null;
  metadata: string | null;
  found: number;
  user_seq: number | null;
  assistant_seq: number | null;
}

function metadataRecord(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** The user messages stored between a turn's own message and its reply (what was steered into it) include a person's. */
function personSteered(nodeId: string, row: TurnMessageRow): boolean {
  if (row.user_seq === null || row.assistant_seq === null) return false;
  const steers = openDbOrNull()?.prepare(`SELECT metadata FROM messages
      WHERE node_id = ? AND role = 'user' AND seq > ? AND seq < ?`).all(nodeId, row.user_seq, row.assistant_seq) as
    Array<{ metadata: string | null }> | undefined;
  return (steers ?? []).some((steer) => isPersonChatMessage(metadataRecord(steer.metadata)));
}

/**
 * How the user's view shows the answer of this chat's turn: `turnId`, or the
 * chat's running turn when the runtime does not name one. A turn without a
 * user message (a backend continuation such as an Agent Run's wake) is shown
 * as it is. Null when it cannot be read: no database, no such turn, or a
 * message that is gone. Never throws.
 */
export function turnViewOf(nodeId: string | null | undefined, turnId?: string | null): TurnView | null {
  const db = openDbOrNull();
  if (!db || typeof nodeId !== 'string' || !nodeId) return null;
  try {
    let current = typeof turnId === 'string' && turnId ? turnId : null;
    if (!current) {
      const running = db.prepare(
        "SELECT turn_id FROM turns WHERE node_id = ? AND status = 'active' ORDER BY started_at DESC, rowid DESC LIMIT 1",
      ).get(nodeId) as { turn_id: string } | undefined;
      current = running?.turn_id ?? null;
    }
    for (let hop = 0; current && hop <= CONTINUATION_LOOKBACK; hop++) {
      const row = db.prepare(`SELECT t.user_message_id, m.metadata, m.id IS NOT NULL AS found, m.seq AS user_seq, a.seq AS assistant_seq
          FROM turns t
          LEFT JOIN messages m ON m.id = t.user_message_id AND m.node_id = t.node_id
          LEFT JOIN messages a ON a.id = t.assistant_message_id AND a.node_id = t.node_id
         WHERE t.turn_id = ? AND t.node_id = ?`).get(current, nodeId) as TurnMessageRow | undefined;
      if (!row) return null;
      if (!row.user_message_id) return 'shown';
      if (!row.found) return null;
      // Only the turn running now: a person who steered into it reads its answer.
      if (hop === 0 && personSteered(nodeId, row)) return 'shown';
      const metadata = metadataRecord(row.metadata);
      const continued = continuedTurnId(metadata);
      if (continued) {
        current = continued;
        continue;
      }
      return isCollaborationInput(metadata) ? 'folded' : 'shown';
    }
    return null;
  } catch {
    return null;
  }
}
