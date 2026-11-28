import { createHash } from 'node:crypto';
import {
  reviewDraftTarget, type ReviewHandoffAck, type ReviewSendConflict, type ReviewSendItemResult, type ReviewSendPreview,
  type ReviewSendRequest, type ReviewSendResult,
} from 'michi-shared';
import { listReviewDrafts, setReviewDraftState, type StoredReviewDraft } from './draftsRepository';
import { buildReviewHandoff, type HandoffItem } from './handoff';

const HANDOFF_KINDS: ReadonlySet<string> = new Set(['fix', 'ask', 'apply']);
/** A hand-off the window never acknowledged goes back to the tray after this. */
const HANDOFF_ACK_MS = 2 * 60_000;

export interface ReviewSendServiceOptions {
  now?: () => number;
}

export type ReviewSendOutcome =
  | { ok: true; result: ReviewSendResult }
  | { ok: false; conflict: ReviewSendConflict };

export interface ReviewSendService {
  prepare(owner: string, chatNodeId: string, signal?: AbortSignal): Promise<ReviewSendPreview>;
  send(owner: string, request: ReviewSendRequest, signal?: AbortSignal): Promise<ReviewSendOutcome>;
  /** Marks hand-off drafts delivered or back in the tray; answers the ids it moved. */
  ack(owner: string, ack: ReviewHandoffAck): string[];
}

// ── Pure helpers ─────────────────────────────────────────────────────────────

/** The digest of a tray and the review service drafts shown with it: what the person approves. */
export function reviewTrayDigest(chatNodeId: string, tray: readonly StoredReviewDraft[], foreignKeys: readonly string[]): string {
  const items = [...tray].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((d) => [
    d.id, d.kind, d.sourceKey, d.threadId ?? null, d.findingId ?? null, d.text ?? null, !!d.fromMichiDraft,
    d.anchor ? JSON.stringify(d.anchor) : null, d.remoteState ?? null, d.remoteRef ?? null,
  ]);
  const foreign = [...new Set(foreignKeys)].sort();
  return createHash('sha256').update(JSON.stringify({ v: 1, chatNodeId, items, foreign })).digest('hex').slice(0, 40);
}

// ── The service ──────────────────────────────────────────────────────────────

class SendService implements ReviewSendService {
  private readonly running = new Set<string>();
  private readonly now: () => number;

  constructor(private readonly options: ReviewSendServiceOptions) {
    this.now = options.now ?? Date.now;
  }

  async prepare(owner: string, chatNodeId: string, signal?: AbortSignal): Promise<ReviewSendPreview> {
    const busy = this.running.has(this.key(owner, chatNodeId));
    if (!busy) this.settleStale(owner, chatNodeId);
    const after = listReviewDrafts(owner, { chatNodeId });
    const nextTray = after.filter((d) => d.state === 'pending' || d.state === 'failed');
    const drops: ReviewSendPreview['drops'] = nextTray.filter(d => reviewDraftTarget(d.kind) === 'cr').map(d => ({ id: d.id, reason: 'unreadable' }));
    return {
      chatNodeId,
      tray: nextTray,
      drops,
      crs: [],
      foreign: [],
      blocked: busy ? 'send_running' : after.some((d) => d.state === 'unknown') ? 'unknown_outcome' : null,
      digest: reviewTrayDigest(chatNodeId, nextTray, []),
    };
  }

  async send(owner: string, request: ReviewSendRequest, signal?: AbortSignal): Promise<ReviewSendOutcome> {
    const key = this.key(owner, request.chatNodeId);
    if (this.running.has(key)) return { ok: false, conflict: 'send_running' };
    this.running.add(key);
    try {
      this.settleStale(owner, request.chatNodeId);
      const live = listReviewDrafts(owner, { chatNodeId: request.chatNodeId });
      if (live.some((d) => d.state === 'unknown')) return { ok: false, conflict: 'unknown_outcome' };
      const tray = live.filter((d) => d.state === 'pending' || d.state === 'failed');
      const asked = new Set(request.ids);
      const same = asked.size === tray.length && request.ids.length === asked.size && tray.every((d) => asked.has(d.id));
      const storedDigest = reviewTrayDigest(request.chatNodeId, tray, request.foreign);
      if (!same || storedDigest !== request.digest) return { ok: false, conflict: 'tray_changed' };

      const results = new Map<string, ReviewSendItemResult>();
      // Local items are done; Michi's go out as the chat's next message.
      for (const draft of tray) {
        if (draft.kind !== 'dismiss') continue;
        setReviewDraftState(owner, draft.id, { state: 'sent', outcome: null }, this.now());
        results.set(draft.id, { id: draft.id, state: 'sent' });
      }
      const handoffItems: HandoffItem[] = tray.filter((d) => HANDOFF_KINDS.has(d.kind)).map((draft) => ({ draft }));
      const handoff = buildReviewHandoff(handoffItems);
      for (const id of handoff?.ids ?? []) {
        setReviewDraftState(owner, id, { state: 'sending', outcome: null }, this.now());
        results.set(id, { id, state: 'sending' });
      }

      return { ok: true, result: { results: tray.map((d) => results.get(d.id) ?? { id: d.id, state: d.state }), stopped: null, handoff } };
    } finally {
      this.running.delete(key);
    }
  }

  ack(owner: string, ack: ReviewHandoffAck): string[] {
    const wanted = new Set(ack.ids);
    const moved: string[] = [];
    for (const draft of listReviewDrafts(owner, { chatNodeId: ack.chatNodeId })) {
      if (!wanted.has(draft.id) || !HANDOFF_KINDS.has(draft.kind) || draft.state !== 'sending') continue;
      setReviewDraftState(owner, draft.id, ack.outcome === 'delivered' ? { state: 'sent' } : { state: 'pending' }, this.now());
      moved.push(draft.id);
    }
    return moved;
  }

  // ── State ──

  /**
   * A CR item left sending (a backend that stopped mid-Send) is unknown; a
   * hand-off the window never acknowledged goes back to the tray.
   */
  private settleStale(owner: string, chatNodeId: string): void {
    const now = this.now();
    for (const draft of listReviewDrafts(owner, { chatNodeId })) {
      if (draft.state !== 'sending') continue;
      if (reviewDraftTarget(draft.kind) === 'cr') setReviewDraftState(owner, draft.id, { state: 'unknown' }, now);
      else if (now - draft.updatedAt > HANDOFF_ACK_MS) setReviewDraftState(owner, draft.id, { state: 'pending' }, now);
    }
  }

  private key(owner: string, chatNodeId: string): string {
    return `${owner}\u0000${chatNodeId}`;
  }
}

export function createReviewSendService(options: ReviewSendServiceOptions = {}): ReviewSendService {
  return new SendService(options);
}
