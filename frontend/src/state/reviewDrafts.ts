import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { ReviewDraftInput, ReviewDraftKind, ReviewDraftRecord } from 'michi-shared';
import { REVIEW_TOGGLE_KINDS } from 'michi-shared';
import {
  addReviewDraft, editReviewDraft, fetchReviewDrafts, removeReviewDraft,
} from '../services/api/reviewDrafts';

/**
 * The review tray in this window: every live draft (pending, sending,
 * unknown, failed) of every chat, read once from the local backend
 * (routes/reviewDrafts.ts), which is the tray's source of truth, and kept
 * current by the cards and the composer that change it. A card adds with an
 * id of its own, so the chip shows at once and the row it becomes is the
 * same draft; a change the backend refuses is put back.
 *
 * Unsupported (a cloud backend) or not loaded reads as an empty tray that
 * takes no drafts: an unavailable backend is never a tray to overwrite.
 */

export type ReviewTrayStatus = 'idle' | 'loading' | 'ready' | 'unsupported' | 'failed';

const LIVE: ReadonlySet<string> = new Set(['pending', 'sending', 'unknown', 'failed']);
const EMPTY: readonly ReviewDraftRecord[] = Object.freeze([]);

let status: ReviewTrayStatus = 'idle';
let loading: Promise<void> | null = null;
const drafts = new Map<string, ReviewDraftRecord>();
let byChat = new Map<string, readonly ReviewDraftRecord[]>();
const listeners = new Set<() => void>();

function publish(): void {
  const next = new Map<string, ReviewDraftRecord[]>();
  for (const draft of drafts.values()) {
    if (!LIVE.has(draft.state)) continue;
    const list = next.get(draft.chatNodeId) ?? [];
    list.push(draft);
    next.set(draft.chatNodeId, list);
  }
  // A chat whose drafts did not change keeps its array, so its readers do not render.
  const stable = new Map<string, readonly ReviewDraftRecord[]>();
  for (const [chat, list] of next) {
    list.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
    const before = byChat.get(chat);
    stable.set(chat, before && before.length === list.length && before.every((d, i) => d === list[i]) ? before : Object.freeze(list));
  }
  byChat = stable;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Reads the tray from the backend (once, unless `force`). */
export function loadReviewDrafts(force = false): Promise<void> {
  if (loading && !force) return loading;
  if (!force && (status === 'ready' || status === 'unsupported')) return Promise.resolve();
  status = 'loading';
  const run = (async () => {
    try {
      const answer = await fetchReviewDrafts();
      if (answer === 'unsupported') {
        status = 'unsupported';
      } else {
        drafts.clear();
        for (const draft of answer) drafts.set(draft.id, draft);
        status = 'ready';
      }
    } catch {
      status = 'failed';
    } finally {
      loading = null;
      publish();
    }
  })();
  loading = run;
  return run;
}

/** Marks drafts with the states a Send answered. */
export function settleReviewDrafts(results: readonly { id: string; state: ReviewDraftRecord['state']; outcome?: ReviewDraftRecord['outcome'] }[]): void {
  for (const result of results) {
    const draft = drafts.get(result.id);
    if (!draft) continue;
    const next: ReviewDraftRecord = { ...draft, state: result.state };
    if (result.outcome) next.outcome = result.outcome;
    else delete next.outcome;
    drafts.set(result.id, next);
  }
  publish();
}

const newId = (): string => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID()
  : `rd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);

export type ReviewDraftAdd = Omit<ReviewDraftInput, 'id' | 'chatNodeId'>;

export interface ReviewDraftTarget {
  threadId?: string;
  findingId?: string;
}

const sameTarget = (draft: ReviewDraftRecord, target: ReviewDraftTarget) =>
  (draft.threadId ?? null) === (target.threadId ?? null) && (draft.findingId ?? null) === (target.findingId ?? null);

export interface ReviewDrafts {
  /** The chat's live drafts, oldest first. */
  drafts: readonly ReviewDraftRecord[];
  status: ReviewTrayStatus;
  /** The tray takes drafts: the backend has the route. */
  available: boolean;
  add: (input: ReviewDraftAdd) => Promise<ReviewDraftRecord | null>;
  edit: (id: string, text: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  /** The live draft of `kind` on a thread or finding (a reply that uses Michi's text when `fromMichiDraft`). */
  find: (kind: ReviewDraftKind, target: ReviewDraftTarget, fromMichiDraft?: boolean) => ReviewDraftRecord | undefined;
  /** Adds the draft, or removes the one already there. */
  toggle: (input: ReviewDraftAdd) => Promise<void>;
}

/** The review tray of one chat: what its cards toggle and its composer shows. */
export function useReviewDrafts(chatNodeId: string | null | undefined): ReviewDrafts {
  useEffect(() => { void loadReviewDrafts(); }, []);
  const list = useSyncExternalStore(subscribe, () => (chatNodeId ? byChat.get(chatNodeId) ?? EMPTY : EMPTY), () => EMPTY);
  const current = useSyncExternalStore(subscribe, () => status, () => status);

  const add = useCallback(async (input: ReviewDraftAdd): Promise<ReviewDraftRecord | null> => {
    if (!chatNodeId || status !== 'ready') return null;
    const now = Date.now();
    const id = newId();
    const optimistic: ReviewDraftRecord = { ...input, id, chatNodeId, workspaceId: '', createdAt: now, updatedAt: now, state: 'pending' };
    drafts.set(id, optimistic);
    publish();
    try {
      const saved = await addReviewDraft({ ...input, id, chatNodeId });
      drafts.delete(id);
      drafts.set(saved.id, saved);
      publish();
      return saved;
    } catch {
      drafts.delete(id);
      publish();
      return null;
    }
  }, [chatNodeId]);

  const edit = useCallback(async (id: string, text: string) => {
    const before = drafts.get(id);
    if (!before) return;
    drafts.set(id, { ...before, text });
    publish();
    try {
      drafts.set(id, await editReviewDraft(id, text));
    } catch {
      drafts.set(id, before);
    }
    publish();
  }, []);

  const remove = useCallback(async (id: string) => {
    const before = drafts.get(id);
    if (!before) return;
    drafts.delete(id);
    publish();
    try {
      await removeReviewDraft(id);
    } catch {
      // Sending, unknown, or already a review service draft: it stays in the tray.
      drafts.set(id, before);
      publish();
    }
  }, []);

  const find = useCallback((kind: ReviewDraftKind, target: ReviewDraftTarget, fromMichiDraft?: boolean) =>
    list.find((draft) => draft.kind === kind && sameTarget(draft, target) && (fromMichiDraft === undefined || !!draft.fromMichiDraft === fromMichiDraft)),
  [list]);

  const toggle = useCallback(async (input: ReviewDraftAdd) => {
    const fromMichi = input.kind === 'reply' ? !!input.fromMichiDraft : undefined;
    const existing = (REVIEW_TOGGLE_KINDS.has(input.kind) || fromMichi) ? find(input.kind, input, fromMichi) : undefined;
    if (existing) await remove(existing.id);
    else await add(input);
  }, [add, find, remove]);

  return useMemo(() => ({ drafts: list, status: current, available: current === 'ready', add, edit, remove, find, toggle }),
    [list, current, add, edit, remove, find, toggle]);
}

/** @testonly Tests start from an empty, unloaded tray. */
export function resetReviewDraftsForTests(): void {
  status = 'idle';
  loading = null;
  drafts.clear();
  byChat = new Map();
  publish();
}
