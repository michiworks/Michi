import { useCallback, useSyncExternalStore } from 'react';
import { reviewSourceKey, type ReviewFile, type ReviewSourceRef } from 'michi-shared';
import type { ReviewPaneSource } from '../../../state/paneItems';

/**
 * "Viewed" marks: path → the file's `newBlobId` when it was marked ('' when
 * the source gave none). Small scoped UI state, so localStorage, shared by the
 * windows of this profile and capped to the latest scopes. A later backend copy
 * (one row per scope and path, beside the review drafts) would replace
 * readAll/writeAll; the hook's shape stays.
 */
const VIEWED_KEY = 'michi:review:viewed:v1';
const MAX_SCOPES = 40;

type ViewedStore = Record<string, { at: number; files: Record<string, string> }>;

/** Marks outlive a revision pair: a CR's marks are the CR's, so a later revision can lapse them. */
export function viewedScope(source: ReviewPaneSource): string {
  return source.kind === 'cr' ? `cr:${source.crId}` : reviewSourceKey(source as ReviewSourceRef);
}

export type ViewedState = 'unviewed' | 'viewed' | 'lapsed';

/** Lapsed: the file's blob changed since it was marked. An unknown blob on either side stays viewed. */
export function viewedState(mark: string | undefined, file: Pick<ReviewFile, 'newBlobId'>): ViewedState {
  if (mark === undefined) return 'unviewed';
  if (!mark || !file.newBlobId || mark === file.newBlobId) return 'viewed';
  return 'lapsed';
}

// The parsed store and the text it came from: storage changed by another
// window (or cleared) reads afresh, an unchanged one stays the same snapshot.
let cache: { raw: string | null; store: ViewedStore } | null = null;
const listeners = new Set<() => void>();

function readRaw(): string | null {
  try {
    return window.localStorage.getItem(VIEWED_KEY);
  } catch {
    return null;
  }
}

function readAll(): ViewedStore {
  const raw = readRaw();
  if (cache && cache.raw === raw) return cache.store;
  let store: ViewedStore = {};
  try {
    const parsed: unknown = JSON.parse(raw ?? '{}');
    if (parsed && typeof parsed === 'object') store = parsed as ViewedStore;
  } catch { /* corrupt: start over */ }
  cache = { raw, store };
  return store;
}

function writeAll(next: ViewedStore): void {
  const store: ViewedStore = Object.fromEntries(Object.entries(next).sort(([, a], [, b]) => (b?.at ?? 0) - (a?.at ?? 0)).slice(0, MAX_SCOPES));
  const raw = JSON.stringify(store);
  try {
    window.localStorage.setItem(VIEWED_KEY, raw);
  } catch { /* quota or private browsing: the marks last this session */ }
  // Keyed to what storage holds now: when the write failed, the marks still hold for this session.
  cache = { raw: readRaw(), store };
  for (const listener of listeners) listener();
}

const NO_MARKS: Readonly<Record<string, string>> = Object.freeze({});

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useViewedMarks(scope: string) {
  const read = useCallback(() => {
    const files = readAll()[scope]?.files;
    return files && typeof files === 'object' ? files : NO_MARKS;
  }, [scope]);
  const marks = useSyncExternalStore(subscribe, read, read);
  const setViewed = useCallback((path: string, blobId: string | null) => {
    const all = readAll();
    const files = { ...(all[scope]?.files ?? {}) };
    if (blobId === null) delete files[path];
    else files[path] = blobId;
    writeAll({ ...all, [scope]: { at: Date.now(), files } });
  }, [scope]);
  return { marks, setViewed };
}
