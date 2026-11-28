import { useCallback, useContext, useRef, useSyncExternalStore } from 'react';
import { shallowArrayEqual, useNodesSelector, useStructuralSelector } from './chatStore';
import type { ChatNodeState } from './chatTypes';
import { pendingWaitsEqual, selectPendingWaits, type PendingWait } from './askUserSelectors';
import { selectTurnOutcomes, turnOutcomesEqual, type TurnOutcome } from './turnOutcomes';
import { nodeStatusesEqual, selectProjectNodeStatuses } from './sidebarSelectors';
import {
  NodeStatusIndexContext,
  nodeStatusesAmong,
  paneStatusOf,
  selectDeletedNodeIds,
  selectLiveNodeIds,
  selectPendingSubagentWorkspaceIds,
  selectWorkspaceTurnRunning,
  workspaceTurnRunningIn,
  type NodeStatusIndex,
  type NodeStatusSlice,
  type PaneStatus,
  type UnreadCandidates,
} from './nodeStatusIndex';

type Nodes = Record<string, ChatNodeState>;
type Status = ChatNodeState['status'];
type StoreSelection = <T>(selector: (nodes: Nodes) => T, equalityFn?: (a: T, b: T) => boolean) => T;

const NONE = (): undefined => undefined;
const NO_IDS: ReadonlySet<string> = new Set();

function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((n, i) => n === b[i]);
}

/** Two id sets with the same members. */
export function sameIdSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

/**
 * A value from the chat store's node status index: `select` runs again only
 * when one of `slices` moves (or `select` itself changes), and an equal
 * result keeps the previous one. A consumer re-renders only when it changes.
 *
 * Outside a ChatProvider's index (provider-free component tests, stores a
 * test builds) it is `fallback`, the whole-map scan the index replaces, read
 * through the store as before (useStructuralSelector, or `useStoreSelection`).
 */
export function useIndexed<T>(
  slices: readonly NodeStatusSlice[],
  select: (index: NodeStatusIndex) => T,
  fallback: (nodes: Nodes) => T,
  equality: (a: T, b: T) => boolean,
  useStoreSelection: StoreSelection = useStructuralSelector,
): T {
  const index = useContext(NodeStatusIndexContext);
  // Called either way, so the hooks keep their order; with an index it reads nothing.
  const scanned = useStoreSelection<T | undefined>(index ? NONE : fallback, index ? undefined : equality as (a: T | undefined, b: T | undefined) => boolean);
  // Equal scans keep one value even where the store hands back a new one per render (test doubles).
  const held = useRef<{ value: T } | null>(null);
  if (!index && (!held.current || !equality(held.current.value, scanned as T))) held.current = { value: scanned as T };

  const last = useRef<{ index: NodeStatusIndex; select: (index: NodeStatusIndex) => T; versions: number[]; value: T } | null>(null);
  const slicesKey = slices.join(' ');
  const subscribe = useCallback((listener: () => void) => {
    if (!index) return () => {};
    const offs = (slicesKey.split(' ') as NodeStatusSlice[]).map((slice) => index.subscribe(slice, listener));
    return () => { for (const off of offs) off(); };
  }, [index, slicesKey]);
  const getSnapshot = (): T | undefined => {
    if (!index) return undefined;
    const versions = slices.map((slice) => index.version(slice));
    const cached = last.current;
    if (cached && cached.index === index && cached.select === select && sameNumbers(cached.versions, versions)) return cached.value;
    const value = select(index);
    const kept = cached && cached.index === index && equality(cached.value, value) ? cached.value : value;
    last.current = { index, select, versions, value: kept };
    return kept;
  };
  const indexed = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return index ? indexed as T : held.current!.value;
}

export const STREAMING: readonly NodeStatusSlice[] = ['streaming'];
const TURN_OUTCOMES: readonly NodeStatusSlice[] = ['turnOutcomes'];
const WAITS: readonly NodeStatusSlice[] = ['pendingWaits'];
const DELETED: readonly NodeStatusSlice[] = ['deleted'];
const UNREAD: readonly NodeStatusSlice[] = ['unread'];
const NON_IDLE: readonly NodeStatusSlice[] = ['nonIdleStatuses'];
const PANES: readonly NodeStatusSlice[] = ['paneStatuses'];
const LIVE: readonly NodeStatusSlice[] = ['liveIds'];
const SUBAGENTS: readonly NodeStatusSlice[] = ['pendingSubagentWorkspaces'];
const RUNNING_IN_WORKSPACE: readonly NodeStatusSlice[] = ['paneStatuses', 'liveIds'];

export const readStreaming = (index: NodeStatusIndex) => index.streamingNodeIds();
const readTurnOutcomes = (index: NodeStatusIndex) => index.turnOutcomes();
const readWaits = (index: NodeStatusIndex) => index.pendingWaits();
const readDeleted = (index: NodeStatusIndex) => index.deletedNodeIds();
const readUnread = (index: NodeStatusIndex): UnreadCandidates | null => index.unreadCandidates();
const readSubagents = (index: NodeStatusIndex) => index.pendingSubagentWorkspaceIds();
const noCandidates = (): UnreadCandidates | null => null;

/** Every unanswered question and tool approval, oldest wait first (selectPendingWaits). */
export function usePendingWaits(): readonly PendingWait[] {
  return useIndexed(WAITS, readWaits, selectPendingWaits, pendingWaitsEqual);
}

/** Every running or failed node's outcome (selectTurnOutcomes). */
export function useTurnOutcomes(): Readonly<Record<string, TurnOutcome>> {
  return useIndexed(TURN_OUTCOMES, readTurnOutcomes, selectTurnOutcomes, turnOutcomesEqual);
}

/** The nodes in Trash or Archived. */
export function useDeletedNodeIds(): ReadonlySet<string> {
  return useIndexed(DELETED, readDeleted, selectDeletedNodeIds, sameIdSet);
}

/** The live (not deleted) nodes of a workspace; none without one. */
export function useLiveNodeIds(projectId: string | undefined): ReadonlySet<string> {
  const select = useCallback((index: NodeStatusIndex) => (projectId === undefined ? NO_IDS : index.liveNodeIds(projectId)), [projectId]);
  const fallback = useCallback((nodes: Nodes) => (projectId === undefined ? NO_IDS : selectLiveNodeIds(nodes, projectId)), [projectId]);
  return useIndexed(LIVE, select, fallback, sameIdSet);
}

/** A turn of the workspace runs, its answer still coming (selectWorkspaceTurnRunning); false without one. */
export function useWorkspaceTurnRunning(projectId: string | null | undefined): boolean {
  const select = useCallback((index: NodeStatusIndex) => !!projectId && workspaceTurnRunningIn(index, projectId), [projectId]);
  const fallback = useCallback((nodes: Nodes) => !!projectId && selectWorkspaceTurnRunning(nodes, projectId), [projectId]);
  return useIndexed(RUNNING_IN_WORKSPACE, select, fallback, Object.is);
}

/** Each of `ids`' mark on the phone pane switcher (paneStatusOf), in order. */
export function usePaneStatuses(ids: readonly string[]): readonly PaneStatus[] {
  const select = useCallback((index: NodeStatusIndex) => {
    const marks = index.paneStatuses();
    return ids.map((id) => marks.get(id) ?? 'idle');
  }, [ids]);
  const fallback = useCallback((nodes: Nodes) => ids.map((id) => paneStatusOf(nodes[id])), [ids]);
  return useIndexed(PANES, select, fallback, shallowArrayEqual);
}

/** The non-idle statuses of `chatIds`' visible conversations (selectProjectNodeStatuses). */
export function useProjectNodeStatuses(chatIds: readonly string[]): Readonly<Record<string, Status>> {
  const select = useCallback((index: NodeStatusIndex) => nodeStatusesAmong(index.nonIdleStatuses(), chatIds), [chatIds]);
  const fallback = useCallback((nodes: Nodes) => selectProjectNodeStatuses(chatIds, nodes), [chatIds]);
  return useIndexed(NON_IDLE, select, fallback, nodeStatusesEqual);
}

/**
 * The unread candidates (isUnreadCandidate), a new object each time they or
 * what a thread's walk reaches change; null outside a ChatProvider's index.
 */
export function useUnreadCandidates(): UnreadCandidates | null {
  return useIndexed(UNREAD, readUnread, noCandidates, Object.is);
}

/**
 * A value an unread check derives (countUnread, workspaceHasUnreadAmong,
 * treeHasUnreadAmong): `select` gets the nodes and the unread candidates
 * (null without an index: walk everything) and runs again only when they
 * move or `select` changes. Keep `select` stable.
 */
export function useUnreadSelector<T>(
  select: (nodes: Nodes, candidates: ReadonlySet<string> | null) => T,
  equality: (a: T, b: T) => boolean = Object.is,
): T {
  const fromIndex = useCallback((index: NodeStatusIndex) => select(index.nodes(), index.unreadCandidates().candidates), [select]);
  const fallback = useCallback((nodes: Nodes) => select(nodes, null), [select]);
  return useIndexed(UNREAD, fromIndex, fallback, equality);
}

/**
 * Sorted ids of the workspaces holding a conversation whose background
 * agent is still pending: what useHoldBackgroundSubagentFeeds keeps live.
 * Its roster changes with streamed events, so without an index it reads
 * every nodes change, as that hook does.
 */
export function usePendingSubagentWorkspaceIds(): readonly string[] {
  return useIndexed(SUBAGENTS, readSubagents, selectPendingSubagentWorkspaceIds, shallowArrayEqual, useNodesSelector);
}
