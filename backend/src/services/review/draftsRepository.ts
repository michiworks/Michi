/**
 * review_drafts (migration 0123): the review tray and Send's outbox. Every
 * query is scoped to an owner (`local-user` on the desktop, the signed-in
 * user in cloud mode); a draft of another owner reads as absent.
 *
 * State moves pending → sending → sent, with failed (review service refused it, or the
 * freshness check left it behind; Send may take it again) and unknown (the
 * request may or may not have landed; only a read moves it on). Text edits
 * and removal wait while a draft is sending or unknown.
 */

import { getDb } from '../db';
import type {
  ReviewAnchor, ReviewDraftKind, ReviewDraftOutcome, ReviewDraftRecord, ReviewDraftState,
} from 'michi-shared';

export const LOCAL_REVIEW_OWNER = 'local-user';

interface Row {
  id: string;
  owner_user_id: string;
  workspace_id: string;
  chat_node_id: string;
  kind: ReviewDraftKind;
  source_key: string;
  thread_id: string | null;
  finding_id: string | null;
  anchor_json: string | null;
  text: string | null;
  from_michi_draft: number;
  state: ReviewDraftState;
  remote_state: 'drafted' | 'published' | null;
  remote_ref: string | null;
  remote_revision: number | null;
  outcome: string | null;
  created_at: number;
  updated_at: number;
  sent_at: number | null;
}

/** A stored draft and the outbox columns Send reads. */
export interface StoredReviewDraft extends ReviewDraftRecord {
  remoteRevision?: number;
}

function anchorOf(json: string | null): ReviewAnchor | undefined {
  if (!json) return undefined;
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === 'object' ? parsed as ReviewAnchor : undefined;
  } catch {
    return undefined;
  }
}

function fromRow(row: Row): StoredReviewDraft {
  const anchor = anchorOf(row.anchor_json);
  return {
    id: row.id,
    kind: row.kind,
    sourceKey: row.source_key,
    chatNodeId: row.chat_node_id,
    workspaceId: row.workspace_id,
    ...(row.thread_id ? { threadId: row.thread_id } : {}),
    ...(row.finding_id ? { findingId: row.finding_id } : {}),
    ...(anchor ? { anchor } : {}),
    ...(row.text !== null ? { text: row.text } : {}),
    ...(row.from_michi_draft ? { fromMichiDraft: true } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    state: row.state,
    ...(row.remote_state ? { remoteState: row.remote_state } : {}),
    ...(row.remote_ref ? { remoteRef: row.remote_ref } : {}),
    ...(row.remote_revision !== null ? { remoteRevision: row.remote_revision } : {}),
    ...(row.outcome ? { outcome: row.outcome as ReviewDraftOutcome } : {}),
    ...(row.sent_at !== null ? { sentAt: row.sent_at } : {}),
  };
}

export interface NewReviewDraft {
  id: string;
  workspaceId: string;
  chatNodeId: string;
  kind: ReviewDraftKind;
  sourceKey: string;
  threadId?: string;
  findingId?: string;
  anchor?: ReviewAnchor;
  text?: string;
  fromMichiDraft?: boolean;
}

/** Adds a draft as pending; null when the id is taken. */
export function insertReviewDraft(owner: string, draft: NewReviewDraft, now: number): StoredReviewDraft | null {
  const result = getDb().prepare(`
    INSERT INTO review_drafts
      (id, owner_user_id, workspace_id, chat_node_id, kind, source_key, thread_id, finding_id, anchor_json, text,
       from_michi_draft, state, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
    ON CONFLICT(id) DO NOTHING
  `).run(
    draft.id, owner, draft.workspaceId, draft.chatNodeId, draft.kind, draft.sourceKey,
    draft.threadId ?? null, draft.findingId ?? null, draft.anchor ? JSON.stringify(draft.anchor) : null,
    draft.text ?? null, draft.fromMichiDraft ? 1 : 0, now, now,
  );
  return result.changes ? getReviewDraft(owner, draft.id) : null;
}

export function getReviewDraft(owner: string, id: string): StoredReviewDraft | null {
  const row = getDb().prepare('SELECT * FROM review_drafts WHERE id = ? AND owner_user_id = ?').get(id, owner) as Row | undefined;
  return row ? fromRow(row) : null;
}

/** A chat's drafts, oldest first; sent ones only when asked. */
export function listReviewDrafts(owner: string, filter: { chatNodeId?: string; includeSent?: boolean } = {}): StoredReviewDraft[] {
  const where = ['owner_user_id = ?'];
  const params: Array<string | number> = [owner];
  if (filter.chatNodeId) { where.push('chat_node_id = ?'); params.push(filter.chatNodeId); }
  if (!filter.includeSent) where.push("state <> 'sent'");
  const rows = getDb().prepare(`SELECT * FROM review_drafts WHERE ${where.join(' AND ')} ORDER BY created_at, id LIMIT 2000`).all(...params) as unknown as Row[];
  return rows.map(fromRow);
}

export function countLiveReviewDrafts(owner: string, chatNodeId: string): number {
  const row = getDb().prepare("SELECT count(*) AS n FROM review_drafts WHERE owner_user_id = ? AND chat_node_id = ? AND state <> 'sent'")
    .get(owner, chatNodeId) as { n: number };
  return row.n;
}

/** The live draft of a toggle kind on one thread or finding, if any. */
export function findLiveToggle(owner: string, chatNodeId: string, kind: ReviewDraftKind, threadId: string | null, findingId: string | null): StoredReviewDraft | null {
  const row = getDb().prepare(`
    SELECT * FROM review_drafts
     WHERE owner_user_id = ? AND chat_node_id = ? AND kind = ? AND state <> 'sent'
       AND thread_id IS ? AND finding_id IS ?
     ORDER BY created_at LIMIT 1
  `).get(owner, chatNodeId, kind, threadId, findingId) as Row | undefined;
  return row ? fromRow(row) : null;
}

export type EditRefusal = 'not_found' | 'busy';

/** New text for a pending or failed draft, which goes back to pending. */
export function updateReviewDraftText(owner: string, id: string, text: string, now: number): StoredReviewDraft | EditRefusal {
  const result = getDb().prepare(`
    UPDATE review_drafts SET text = ?, state = 'pending', outcome = NULL, updated_at = ?
     WHERE id = ? AND owner_user_id = ? AND state IN ('pending', 'failed') AND remote_state IS NULL
  `).run(text, now, id, owner);
  if (result.changes) return getReviewDraft(owner, id)!;
  return getReviewDraft(owner, id) ? 'busy' : 'not_found';
}

/**
 * Removes a draft from the tray. One that is sending, unknown, or already
 * drafted in review service stays: its write may have landed, and only Send or a
 * reconciling read may let it go.
 */
export function deleteReviewDraft(owner: string, id: string): true | EditRefusal {
  const result = getDb().prepare(`
    DELETE FROM review_drafts WHERE id = ? AND owner_user_id = ? AND state IN ('pending', 'failed', 'sent') AND remote_state IS NULL
  `).run(id, owner);
  if (result.changes) return true;
  return getReviewDraft(owner, id) ? 'busy' : 'not_found';
}

export interface OutboxPatch {
  state: ReviewDraftState;
  remoteState?: 'drafted' | 'published' | null;
  remoteRef?: string | null;
  remoteRevision?: number | null;
  outcome?: ReviewDraftOutcome | null;
}

/** Writes an outbox step. Fields left out keep their value; null clears one. */
export function setReviewDraftState(owner: string, id: string, patch: OutboxPatch, now: number): void {
  const sets = ['state = ?', 'updated_at = ?'];
  const params: Array<string | number | null> = [patch.state, now];
  if (patch.remoteState !== undefined) { sets.push('remote_state = ?'); params.push(patch.remoteState); }
  if (patch.remoteRef !== undefined) { sets.push('remote_ref = ?'); params.push(patch.remoteRef); }
  if (patch.remoteRevision !== undefined) { sets.push('remote_revision = ?'); params.push(patch.remoteRevision); }
  if (patch.outcome !== undefined) { sets.push('outcome = ?'); params.push(patch.outcome); }
  if (patch.state === 'sent') { sets.push('sent_at = ?'); params.push(now); }
  getDb().prepare(`UPDATE review_drafts SET ${sets.join(', ')} WHERE id = ? AND owner_user_id = ?`).run(...params, id, owner);
}
