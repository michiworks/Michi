import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { runFeedSummaryChanged, type RunSummaryV1 } from 'michi-shared';
import { backendConnectionIdForWorkspace } from '../config/backendConnections';
import { isRunsFeedUnsupported, subscribeRuns } from '../services/api/runs';
import { createReconnectingFeed } from '../services/api/sseFeed';
import { SseHttpError } from '../services/api/sseParser';

/**
 * The unified Runs (shared/src/runs.ts) of the workspaces something on
 * screen watches: one /runs/subscribe feed per backend connection and
 * workspace, shared by its subscribers and reconnected with backoff. A feed's
 * snapshot replaces its workspace's Runs; a summary updates the header, lineage, and
 * counts; a removal drops it. Each workspace's Runs are indexed by id, parent,
 * root and the chat that started them.
 *
 * Headers only: details (a Compare's rows, an Agent Run's steps) still come
 * from the agent and workflow domains. A backend without the feed answers
 * its own 404: the workspace then has no Runs here, and the UI shows what
 * those domains show, as before the feed.
 *
 * State lives in an external store, read through selectors (useRun,
 * useRunChildren, useRunTree, useRunIndex) that keep their value while what
 * they select is unchanged, so a Run's update re-renders only its readers.
 */

export interface RunIndex {
  readonly backendConnectionId: string;
  readonly workspaceId: string;
  readonly byId: Readonly<Record<string, RunSummaryV1>>;
  /** parentRunId → its children's ids, oldest first. */
  readonly byParent: Readonly<Record<string, readonly string[]>>;
  /** rootRunId → every Run of that tree the feed sent, the root included, oldest first. */
  readonly byRoot: Readonly<Record<string, readonly string[]>>;
  /** caller.nodeId → the Runs that chat started, oldest first. */
  readonly byCallerNode: Readonly<Record<string, readonly string[]>>;
}

export interface RunsDomainState {
  /**
   * By feed (backend connection and workspace): present from the feed's
   * first frame, kept while it reconnects, gone once the backend refuses
   * the workspace or has no feed.
   */
  readonly workspaces: Readonly<Record<string, RunIndex>>;
}

interface FeedScope { backendConnectionId: string; workspaceId: string }

export type RunsDomainAction =
  | FeedScope & { type: 'snapshot'; runs: readonly RunSummaryV1[] }
  | FeedScope & { type: 'summary'; run: RunSummaryV1 }
  | FeedScope & { type: 'removed'; id: string }
  | FeedScope & { type: 'clear' };

const EMPTY_STATE: RunsDomainState = { workspaces: {} };
type IdIndex = Readonly<Record<string, readonly string[]>>;

function feedKey(backendConnectionId: string, workspaceId: string): string {
  return JSON.stringify([backendConnectionId, workspaceId]);
}

function byAge(byId: RunIndex['byId']) {
  return (a: string, b: string) => {
    const left = byId[a];
    const right = byId[b];
    return (left?.createdAt ?? 0) - (right?.createdAt ?? 0) || (a < b ? -1 : a > b ? 1 : 0);
  };
}

function withId(index: IdIndex, key: string | null, id: string, byId: RunIndex['byId']): IdIndex {
  if (key === null) return index;
  const ids = index[key] ?? [];
  if (ids.includes(id)) return index;
  return { ...index, [key]: [...ids, id].sort(byAge(byId)) };
}

function withoutId(index: IdIndex, key: string | null, id: string): IdIndex {
  if (key === null || !index[key]?.includes(id)) return index;
  const ids = index[key].filter((other) => other !== id);
  const next = { ...index };
  if (ids.length > 0) next[key] = ids;
  else delete next[key];
  return next;
}

function emptyIndex({ backendConnectionId, workspaceId }: FeedScope): RunIndex {
  return { backendConnectionId, workspaceId, byId: {}, byParent: {}, byRoot: {}, byCallerNode: {} };
}

function indexRuns(scope: FeedScope, runs: readonly RunSummaryV1[]): RunIndex {
  const byId: Record<string, RunSummaryV1> = {};
  for (const run of runs) if (runFeedSummaryChanged(run, byId[run.id])) byId[run.id] = run;
  const byParent: Record<string, string[]> = {};
  const byRoot: Record<string, string[]> = {};
  const byCallerNode: Record<string, string[]> = {};
  for (const id of Object.keys(byId).sort(byAge(byId))) {
    const run = byId[id];
    if (run.parentRunId !== null) (byParent[run.parentRunId] ??= []).push(id);
    (byRoot[run.rootRunId] ??= []).push(id);
    if (run.caller.nodeId !== null) (byCallerNode[run.caller.nodeId] ??= []).push(id);
  }
  return { ...emptyIndex(scope), byId, byParent, byRoot, byCallerNode };
}

function unindex(index: RunIndex, run: RunSummaryV1): Omit<RunIndex, 'byId'> {
  return {
    ...index,
    byParent: withoutId(index.byParent, run.parentRunId, run.id),
    byRoot: withoutId(index.byRoot, run.rootRunId, run.id),
    byCallerNode: withoutId(index.byCallerNode, run.caller.nodeId, run.id),
  };
}

function upsert(index: RunIndex, run: RunSummaryV1): RunIndex {
  const known = index.byId[run.id];
  if (!runFeedSummaryChanged(run, known)) return index;
  const byId = { ...index.byId, [run.id]: run };
  // Lists keep their identity unless the Run moved in them or changed its place in their order.
  const moved = !known || known.parentRunId !== run.parentRunId || known.rootRunId !== run.rootRunId
    || known.caller.nodeId !== run.caller.nodeId || known.createdAt !== run.createdAt;
  if (!moved) return { ...index, byId };
  const rest = known ? unindex(index, known) : index;
  return {
    ...rest,
    byId,
    byParent: withId(rest.byParent, run.parentRunId, run.id, byId),
    byRoot: withId(rest.byRoot, run.rootRunId, run.id, byId),
    byCallerNode: withId(rest.byCallerNode, run.caller.nodeId, run.id, byId),
  };
}

function remove(index: RunIndex, id: string): RunIndex {
  const known = index.byId[id];
  if (!known) return index;
  const byId = { ...index.byId };
  delete byId[id];
  return { ...unindex(index, known), byId };
}

export function runsDomainReducer(state: RunsDomainState, action: RunsDomainAction): RunsDomainState {
  const key = feedKey(action.backendConnectionId, action.workspaceId);
  const current = state.workspaces[key];
  let next: RunIndex | undefined;
  switch (action.type) {
    case 'snapshot': next = indexRuns(action, action.runs); break;
    case 'summary': next = upsert(current ?? emptyIndex(action), action.run); break;
    case 'removed': next = current && remove(current, action.id); break;
    case 'clear': next = undefined; break;
  }
  if (next === current) return state;
  const workspaces = { ...state.workspaces };
  if (next) workspaces[key] = next;
  else delete workspaces[key];
  return { workspaces };
}

export interface RunsDomainStore {
  getState(): RunsDomainState;
  subscribe(listener: () => void): () => void;
}

export interface RunsDomainApi {
  subscribe: typeof subscribeRuns;
}

const defaultApi: RunsDomainApi = { subscribe: subscribeRuns };

export interface RunsDomainContextValue {
  store: RunsDomainStore;
  /** Keep the workspace's Runs live (snapshot, then changes; reconnects) until the returned release. */
  subscribeWorkspace(workspaceId: string): () => void;
}

const RunsDomainContext = createContext<RunsDomainContextValue | null>(null);

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;
/** An open feed this old starts its retry delay over. */
const RETRY_HEALTHY_MS = 4_000;
/**
 * The request can never be valid (400) or the workspace is not ours (403).
 * A 404 for the workspace is retried, as the workflow-runs feed retries it
 * (a workspace created in this window is unknown until its first flush); a
 * 404 for the route, an older backend, is not (isRunsFeedUnsupported).
 */
const FATAL_STATUSES = new Set([400, 403]);

function isFatal(error: Error | undefined): boolean {
  return isRunsFeedUnsupported(error) || (error instanceof SseHttpError && FATAL_STATUSES.has(error.status));
}

export function RunsDomainProvider({ children, api = defaultApi }: { children: React.ReactNode; api?: RunsDomainApi }) {
  const stateRef = useRef(EMPTY_STATE);
  const listeners = useRef(new Set<() => void>());
  const store = useMemo<RunsDomainStore>(() => ({
    getState: () => stateRef.current,
    subscribe: (listener) => {
      listeners.current.add(listener);
      return () => { listeners.current.delete(listener); };
    },
  }), []);
  const dispatch = useCallback((action: RunsDomainAction) => {
    const next = runsDomainReducer(stateRef.current, action);
    if (next === stateRef.current) return;
    stateRef.current = next;
    for (const listener of listeners.current) listener();
  }, []);
  /** One feed per backend connection and workspace, shared by every subscriber. */
  const feeds = useRef(new Map<string, { refs: number; stop: () => void }>());
  useEffect(() => () => {
    for (const feed of feeds.current.values()) feed.stop();
    feeds.current.clear();
  }, []);

  const subscribeWorkspace = useCallback((workspaceId: string) => {
    const backendConnectionId = backendConnectionIdForWorkspace(workspaceId);
    const scope: FeedScope = { backendConnectionId, workspaceId };
    const key = feedKey(backendConnectionId, workspaceId);
    let feed = feeds.current.get(key);
    if (feed) {
      feed.refs += 1;
    } else {
      let stopped = false;
      let attempts = 0;
      const ours = (run: RunSummaryV1) => run.workspaceId === workspaceId;
      const reconnecting = createReconnectingFeed({
        baseMs: RETRY_MIN_MS,
        maxMs: RETRY_MAX_MS,
        healthyMs: RETRY_HEALTHY_MS,
        connectionId: backendConnectionId,
        isFatal,
        // Refused, or no feed on this backend: nothing here speaks for the
        // workspace, so it has no Runs, and the UI reads the older domains.
        onFatal: () => { if (!stopped) dispatch({ type: 'clear', ...scope }); },
        open: ({ onOpen, onDisconnect }) => {
          const attempt = ++attempts;
          // Only the current attempt of a live feed writes; a frame of another
          // workspace's, or of an attempt that ended, is dropped.
          const current = () => !stopped && attempt === attempts;
          return api.subscribe(workspaceId, {
            onOpen,
            onDisconnect,
            onSnapshot: (runs) => { if (current()) dispatch({ type: 'snapshot', ...scope, runs: runs.filter(ours) }); },
            onSummary: (run) => { if (current() && ours(run)) dispatch({ type: 'summary', ...scope, run }); },
            onRemoved: (id) => { if (current()) dispatch({ type: 'removed', ...scope, id }); },
            onMalformed: (error) => console.warn('[runsDomain] skipped a malformed runs frame', error.message),
          });
        },
      });
      feed = { refs: 1, stop: () => { stopped = true; reconnecting.stop(); } };
      feeds.current.set(key, feed);
      reconnecting.start();
    }
    const held = feed;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      held.refs -= 1;
      if (held.refs > 0) return;
      held.stop();
      if (feeds.current.get(key) === held) feeds.current.delete(key);
      // The Runs stay: a new subscription shows them until its snapshot replaces them.
    };
  }, [api, dispatch]);

  const value = useMemo<RunsDomainContextValue>(() => ({ store, subscribeWorkspace }), [store, subscribeWorkspace]);
  return <RunsDomainContext.Provider value={value}>{children}</RunsDomainContext.Provider>;
}

/** The runs domain, or null outside its provider (provider-free tests). */
export function useOptionalRunsDomain(): RunsDomainContextValue | null {
  return useContext(RunsDomainContext);
}

const EMPTY_STORE: RunsDomainStore = { getState: () => EMPTY_STATE, subscribe: () => () => {} };

function useRunsStore(): RunsDomainStore {
  return useOptionalRunsDomain()?.store ?? EMPTY_STORE;
}

/** The indexes to look in: the workspace's, else every watched workspace's. */
function indexesOf(state: RunsDomainState, workspaceId: string | undefined): readonly RunIndex[] {
  if (workspaceId === undefined) return Object.values(state.workspaces);
  const index = state.workspaces[feedKey(backendConnectionIdForWorkspace(workspaceId), workspaceId)];
  return index ? [index] : [];
}

function indexHolding(state: RunsDomainState, id: string, workspaceId: string | undefined): RunIndex | undefined {
  return indexesOf(state, workspaceId).find((index) => index.byId[id] !== undefined || index.byParent[id] !== undefined || index.byRoot[id] !== undefined);
}

const NO_RUNS: readonly RunSummaryV1[] = Object.freeze([]);

function sameItems<T>(a: readonly T[], b: readonly T[], same: (left: T, right: T) => boolean = Object.is): boolean {
  return a.length === b.length && a.every((item, index) => same(item, b[index]));
}

/** The workspace's Runs and their indexes, or null while it has none here (no feed yet, refused, or an older backend). */
export function useRunIndex(workspaceId: string | null | undefined): RunIndex | null {
  const store = useRunsStore();
  const key = workspaceId ? feedKey(backendConnectionIdForWorkspace(workspaceId), workspaceId) : null;
  const select = useCallback(() => (key ? store.getState().workspaces[key] ?? null : null), [store, key]);
  return useSyncExternalStore(store.subscribe, select, select);
}

/** One Run's header, the same object until the Run changes. */
export function useRun(id: string | null | undefined, workspaceId?: string): RunSummaryV1 | undefined {
  const store = useRunsStore();
  const select = useCallback(() => (id ? indexHolding(store.getState(), id, workspaceId)?.byId[id] : undefined), [store, id, workspaceId]);
  return useSyncExternalStore(store.subscribe, select, select);
}

/** A Run's children, oldest first: a new array only when one of them changes, arrives or leaves. */
export function useRunChildren(id: string | null | undefined, workspaceId?: string): readonly RunSummaryV1[] {
  const store = useRunsStore();
  const cache = useRef<{ id: string | null | undefined; value: readonly RunSummaryV1[] }>({ id, value: NO_RUNS });
  const select = useCallback(() => {
    const index = id ? indexHolding(store.getState(), id, workspaceId) : undefined;
    const next = index && id ? (index.byParent[id] ?? []).map((child) => index.byId[child]) : [];
    const cached = cache.current;
    if (cached.id === id && sameItems(cached.value, next)) return cached.value;
    const value = next.length > 0 ? next : NO_RUNS;
    cache.current = { id, value };
    return value;
  }, [store, id, workspaceId]);
  return useSyncExternalStore(store.subscribe, select, select);
}

export interface RunTreeEntry {
  run: RunSummaryV1;
  /** Steps below the root, or below the first Run the feed sent of a branch whose parent it did not send. */
  depth: number;
}

const NO_TREE: readonly RunTreeEntry[] = Object.freeze([]);

/**
 * The Runs of a tree in order, each before its children, siblings oldest
 * first. A branch whose parent the feed did not send (its snapshot reached the
 * ancestor limit) starts at depth 0 after the root's.
 */
export function runTree(index: RunIndex, rootId: string): RunTreeEntry[] {
  const members = index.byRoot[rootId] ?? [];
  if (members.length === 0 && !index.byId[rootId] && !index.byParent[rootId]) return [];
  const entries: RunTreeEntry[] = [];
  const seen = new Set<string>();
  const visit = (id: string, depth: number) => {
    if (seen.has(id)) return;
    seen.add(id);
    const run = index.byId[id];
    if (run) entries.push({ run, depth });
    for (const child of index.byParent[id] ?? []) visit(child, run ? depth + 1 : depth);
  };
  visit(rootId, 0);
  for (const id of members) {
    const parent = index.byId[id]?.parentRunId;
    if (!seen.has(id) && (!parent || !index.byId[parent])) visit(id, 0);
  }
  return entries;
}

/** A tree's Runs (runTree): a new array only when one of them changes, arrives, leaves or moves. */
export function useRunTree(rootId: string | null | undefined, workspaceId?: string): readonly RunTreeEntry[] {
  const store = useRunsStore();
  const cache = useRef<{ rootId: string | null | undefined; value: readonly RunTreeEntry[] }>({ rootId, value: NO_TREE });
  const select = useCallback(() => {
    const index = rootId ? indexHolding(store.getState(), rootId, workspaceId) : undefined;
    const next = index && rootId ? runTree(index, rootId) : [];
    const cached = cache.current;
    if (cached.rootId === rootId && sameItems(cached.value, next, (a, b) => a.run === b.run && a.depth === b.depth)) return cached.value;
    const value = next.length > 0 ? next : NO_TREE;
    cache.current = { rootId, value };
    return value;
  }, [store, rootId, workspaceId]);
  return useSyncExternalStore(store.subscribe, select, select);
}
