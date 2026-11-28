/**
 * The review tray on the wire: the drafts a person queues on review cards, and the one Send that
 * takes them out (backend/src/routes/reviewDrafts.ts). The draft itself is review.ts's ReviewDraft;
 * this adds what its row stores, the approval preview and the Send's answer.
 *
 * Send is two calls. `prepare` re-reads every CR revision the tray touches and answers the exact list
 * that would go out, the drafts already in review service that PublishComments would take with it, and a
 * digest of both. `send` takes the ids the person approved with that digest and answers 409 when the
 * tray changed in between.
 */

import type { ReviewAnchor, ReviewDraft, ReviewDraftKind, ReviewDraftState } from './review';

export const REVIEW_DRAFT_LIMITS = Object.freeze({
  /** A draft's id, a thread or finding id. */
  idMax: 128,
  sourceKeyMax: 512,
  /** A reply, comment or question. */
  textMax: 8000,
  /** A CR description replaces the whole description. */
  descriptionMax: 20000,
  pathMax: 1024,
  lineTextMax: 2000,
  contextLinesMax: 10,
  /** Drafts one chat may hold at once. */
  perChatMax: 200,
});

/** A review service comment ref: revision 2, post 6. CR threads are named by their first comment's ref. */
export const REMOTE_COMMENT_REF = /^r(\d{1,6})p(\d{1,9})$/;

/** What a card adds. The id is the card's own, so an optimistic chip and its row are one draft. */
export interface ReviewDraftInput {
  id: string;
  kind: ReviewDraftKind;
  sourceKey: string;
  chatNodeId: string;
  threadId?: string;
  findingId?: string;
  anchor?: ReviewAnchor;
  text?: string;
  fromMichiDraft?: boolean;
}

/** Why a draft did not go out: dropped as stale before any request, or refused by review service. */
export type ReviewDropReason = 'merged' | 'closed' | 'newer_revision' | 'already_made' | 'unreadable' | 'old_side';
/** refused: review service answered no; unavailable: it could not be reached, so nothing was sent; remote_drafts_changed: Send stopped before publishing. */
export type ReviewDraftOutcome = ReviewDropReason | 'refused' | 'unavailable' | 'remote_drafts_changed';

/** A draft as its row stores it. */
export interface ReviewDraftRecord extends ReviewDraft {
  workspaceId: string;
  updatedAt: number;
  /** The last Send's word on it, when it did not go. */
  outcome?: ReviewDraftOutcome;
  /** The comment it made in review service (r3p7), once created there. */
  remoteRef?: string;
  sentAt?: number;
}

export interface ReviewSendCr {
  crId: string;
  /** The re-read worked; when it did not, nothing goes to this CR. */
  readable: boolean;
  merged: boolean;
  latestRevision: number | null;
  /** Aliases (and team ids) who will see what is published. */
  reviewers: string[];
}

/** A draft of the person's in review service that is not in the tray: publishing its revision publishes it too. */
export interface ReviewForeignDraft {
  crId: string;
  revision: number;
  ref: string;
  /** `file:line`, when review service placed it on a line. Untrusted. */
  where: string | null;
  /** Untrusted. */
  text: string;
}

export const reviewForeignKey = (draft: Pick<ReviewForeignDraft, 'crId' | 'ref'>): string => `${draft.crId}#${draft.ref}`;

/** prepare's answer: what the approval dialog shows. */
export interface ReviewSendPreview {
  chatNodeId: string;
  /** Every draft Send would take, in tray order: what the digest covers. */
  tray: ReviewDraftRecord[];
  /** Tray drafts the freshness check would leave behind, and why. */
  drops: { id: string; reason: ReviewDropReason }[];
  crs: ReviewSendCr[];
  foreign: ReviewForeignDraft[];
  /** Send would refuse: an earlier write's outcome is still unknown, or a Send is running. */
  blocked: null | 'unknown_outcome' | 'send_running';
  digest: string;
}

export interface ReviewSendRequest {
  chatNodeId: string;
  /** The tray as approved. */
  ids: string[];
  /** reviewForeignKey of each review service draft the dialog listed. */
  foreign: string[];
  digest: string;
}

export type ReviewSendConflict = 'tray_changed' | 'unknown_outcome' | 'send_running';

export interface ReviewSendItemResult {
  id: string;
  state: ReviewDraftState;
  outcome?: ReviewDraftOutcome;
}

/** Michi's items, as the next message of the chat (sent by the window through its own chat path). */
export interface ReviewHandoff {
  /** The message the agent reads. */
  text: string;
  /** What the person's bubble shows. */
  display: string;
  /** The drafts it carries: acknowledged once the chat took the message. */
  ids: string[];
  /** Items left in the tray because the message was full. */
  omitted: number;
}

export interface ReviewSendResult {
  results: ReviewSendItemResult[];
  /** CR writes stopped early: an outcome is unknown, review service drafts appeared that were not approved, or review service could not be reached. */
  stopped: null | 'unknown_outcome' | 'remote_drafts_changed' | 'remote_unavailable';
  handoff: ReviewHandoff | null;
}

export interface ReviewHandoffAck {
  chatNodeId: string;
  ids: string[];
  /** delivered: the chat took the message; released: it did not, so they wait in the tray again. */
  outcome: 'delivered' | 'released';
}

/** The CR and revisions a `cr:` source key names; null for other sources. */
export function crSourceOf(sourceKey: string): { crId: string; from: number | 'base'; to: number } | null {
  const match = /^cr:(CR-\d{1,12}):(base|\d{1,6})\.\.(\d{1,6})$/.exec(sourceKey);
  if (!match) return null;
  return { crId: match[1], from: match[2] === 'base' ? 'base' : Number(match[2]), to: Number(match[3]) };
}

/** A review service ref's revision (r2p6 → 2), or null. */
export function remoteRefRevision(ref: string | undefined | null): number | null {
  const match = ref ? REMOTE_COMMENT_REF.exec(ref) : null;
  return match ? Number(match[1]) : null;
}

/** Kinds that toggle on a card: at most one live draft of each per thread or finding. */
export const REVIEW_TOGGLE_KINDS: ReadonlySet<ReviewDraftKind> = new Set(['resolve', 'reopen', 'fix', 'apply', 'dismiss', 'post', 'desc']);
