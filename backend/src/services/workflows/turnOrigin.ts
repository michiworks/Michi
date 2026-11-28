/**
 * Who asked for the turn that calls run_workflow (design §9 case 4), from
 * what Michi recorded of it: what the turn read (turnTrust.ts), who started
 * it and the user message it answers. Only a turn the user wrote and sent
 * themselves, that read no outside content, may start a trusted recipe
 * without a plan card. A turn Michi requested (chatHub's `self-…` turns: a
 * spawned branch's first turn, a wake, a result Michi delivers), one without
 * a user message, a scheduled job's, a check-in's, an auto-continue, a
 * message from another thread and a turn Michi drives (turnGuard.ts: the
 * first turn of a conversation start_conversation opened, a work
 * conversation the user has not written in) may not. Anything unreadable
 * answers 'unknown', which shows the card.
 */
import type { DurableMessageMetadata } from 'michi-shared';
import { getDb } from '../db';
import { isMichiDrivenTurn } from '../turnGuard';
import { activeTurnTrust, turnTaintOf } from '../turnTrust';
import type { WorkflowTurnOrigin } from './directRun';

function metadataOf(text: string | null): DurableMessageMetadata | null {
  if (!text) return {};
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as DurableMessageMetadata : null;
  } catch {
    return null;
  }
}

/** The origin of `turnId` of the chat, or of its running turn when the caller could not name one. */
export function workflowTurnOrigin(nodeId: string, turnId: string | null): WorkflowTurnOrigin {
  try {
    const turn = turnId ?? activeTurnTrust(nodeId)?.turnId ?? null;
    if (!turn) return { kind: 'unknown' };
    const taint = turnTaintOf({ nodeId, turnId: turn });
    if (taint === 'untrusted') return { kind: 'untrusted' };
    if (taint) return { kind: 'checkin' };
    const row = getDb().prepare(`SELECT t.user_message_id AS messageId, t.assistant_message_id AS assistantId, m.role AS role, m.metadata AS metadata
        FROM turns t LEFT JOIN messages m ON m.id = t.user_message_id AND m.node_id = t.node_id
        WHERE t.turn_id = ? AND t.node_id = ?`).get(turn, nodeId) as {
      messageId: string | null; assistantId: string | null; role: string | null; metadata: string | null;
    } | undefined;
    if (!row) return { kind: 'unknown' };
    if (!row.messageId) return { kind: 'background' };
    if (row.role !== 'user') return { kind: 'unknown' };
    const metadata = metadataOf(row.metadata);
    if (!metadata) return { kind: 'unknown' };
    if (metadata.companionSend || metadata.companionTurn) return { kind: 'checkin' };
    if (metadata.threadMessage) return { kind: 'thread' };
    if (metadata.scheduledJobId || metadata.autoContinue || metadata.agentRunWake) return { kind: 'background' };
    // chatHub names a turn a person started `a-…` and one Michi requested `self-…`.
    if (typeof row.assistantId !== 'string' || !row.assistantId.startsWith('a-')) return { kind: 'background' };
    if (isMichiDrivenTurn(nodeId, turn)) return { kind: 'thread' };
    return { kind: 'user', typed: metadata.skill?.name ?? null };
  } catch {
    return { kind: 'unknown' };
  }
}
