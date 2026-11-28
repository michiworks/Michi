import { createContext } from 'react';
import type { ChatNodeState } from './chatTypes';
import { byWaitStart, pendingWaitsEqual, pendingWaitsOf, type PendingWait } from './askUserSelectors';
import { turnOutcomeEqual, turnOutcomeOf, turnOutcomesEqual, type TurnOutcome } from './turnOutcomes';
import { isUnreadCandidate } from './sidebarSelectors';
import { isVisibleConversationNode } from './conversationVisibility';
import { hasPendingBackgroundSubagent } from './backgroundWork';
import { NodeChangeTracker, nodeIndexSelfCheckInterval } from './nodeChanges';

type Nodes = Record<string, ChatNodeState>;
type Status = ChatNodeState['status'];

/** A pane's status mark on the phone pane switcher. */
export type PaneStatus = 'streaming' | 'error' | 'idle';

/**
 * One kind of node status the index keeps. Each has its own version and
 * listeners, so a reader re-renders only when its slice changes.
 */
export type NodeStatusSlice =
  /** Nodes whose status is 'streaming'. */
  | 'streaming'
  /** Running or failed nodes' outcomes (selectTurnOutcomes). */
  | 'turnOutcomes'
  /** Unanswered questions and tool approvals, oldest first (selectPendingWaits). */
  | 'pendingWaits'
  /** Nodes in Trash or Archived (deletedAt). */
  | 'deleted'
  /**
   * Unread candidates (isUnreadCandidate). Its version also moves when a
   * node appears, goes, is trashed or restored, or changes visibility while
   * there are candidates: that changes which ones a thread's walk reaches.
   */
  | 'unread'
  /** Visible conversations whose status is not idle (selectProjectNodeStatuses). */
  | 'nonIdleStatuses'
  /** The phone pane switcher's working/error marks. */
  | 'paneStatuses'
  /** Live (not deleted) nodes by workspace. */
  | 'liveIds'
  /** Workspaces with a conversation whose background agent is still pending. */
  | 'pendingSubagentWorkspaces';

const SLICES: readonly NodeStatusSlice[] = [
  'streaming', 'turnOutcomes', 'pendingWaits', 'deleted', 'unread',
  'nonIdleStatuses', 'paneStatuses', 'liveIds', 'pendingSubagentWorkspaces',
];

/** The unread slice's value: a new object each time its version moves. */
export interface UnreadCandidates {
  readonly candidates: ReadonlySet<string>;
}

const NO_NODES: Nodes = {};
const NO_IDS: ReadonlySet<string> = new Set();
const NO_LIST: readonly never[] = [];
const NO_OUTCOMES: Readonly<Record<string, TurnOutcome>> = {};
const NO_STATUSES: ReadonlyMap<string, never> = new Map<string, never>();
const NO_STATUS_RECORD: Readonly<Record<string, Status>> = {};

// ── The whole-map scans the index replaces: the reference it is checked against ──

/** Nodes in Trash or Archived: TerminalShell's former scan. */
export function selectDeletedNodeIds(nodes: Nodes): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const [id, node] of Object.entries(nodes)) if (node.deletedAt) ids.add(id);
  return ids;
}

/** Nodes of `projectId` not deleted: the phone pane switcher's former scan. */
export function selectLiveNodeIds(nodes: Nodes, projectId: string): ReadonlySet<string> {
  return new Set(Object.keys(nodes).filter((key) => nodes[key].projectId === projectId && !nodes[key].deletedAt));
}

/** The phone pane switcher's mark for one pane. */
export function paneStatusOf(node: Pick<ChatNodeState, 'status' | 'visibleResponseComplete'> | undefined): PaneStatus {
  return node?.status === 'streaming' && !node.visibleResponseComplete ? 'streaming' : node?.status === 'error' ? 'error' : 'idle';
}

/** A live node of `projectId` runs a turn whose answer is still coming (paneStatusOf): the browser tab's running mark. */
export function selectWorkspaceTurnRunning(nodes: Nodes, projectId: string): boolean {
  for (const node of Object.values(nodes)) {
    if (node.projectId === projectId && !node.deletedAt && paneStatusOf(node) === 'streaming') return true;
  }
  return false;
}

/** selectWorkspaceTurnRunning from the index's pane marks and live ids. */
export function workspaceTurnRunningIn(index: NodeStatusIndex, projectId: string): boolean {
  const live = index.liveNodeIds(projectId);
  if (live.size === 0) return false;
  for (const [id, mark] of index.paneStatuses()) if (mark === 'streaming' && live.has(id)) return true;
  return false;
}

/** Sorted ids of the workspaces holding a conversation whose background agent is pending (useHoldBackgroundSubagentFeeds' scan). */
export function selectPendingSubagentWorkspaceIds(nodes: Nodes): readonly string[] {
  let ids: Set<string> | undefined;
  for (const node of Object.values(nodes)) {
    if (node.kind !== 'chat' || node.deletedAt || ids?.has(node.projectId)) continue;
    if (hasPendingBackgroundSubagent(node)) (ids ??= new Set()).add(node.projectId);
  }
  return ids ? [...ids].sort() : NO_LIST;
}

const chatIdSets = new WeakMap<readonly string[], ReadonlySet<string>>();

/** selectProjectNodeStatuses over the index's non-idle nodes: only they can be listed. */
export function nodeStatusesAmong(nonIdle: ReadonlyMap<string, Status>, chatIds: readonly string[]): Readonly<Record<string, Status>> {
  if (nonIdle.size === 0) return NO_STATUS_RECORD;
  const statuses: Record<string, Status> = {};
  if (nonIdle.size < chatIds.length) {
    let ids = chatIdSets.get(chatIds);
    if (!ids) { ids = new Set(chatIds); chatIdSets.set(chatIds, ids); }
    for (const [id, status] of nonIdle) if (ids.has(id)) statuses[id] = status;
  } else {
    for (const id of chatIds) {
      const status = nonIdle.get(id);
      if (status) statuses[id] = status;
    }
  }
  return statuses;
}

// ── Per node: what each slice holds for one node ──

function nonIdleStatusOf(node: ChatNodeState | undefined): Status | undefined {
  const status = node?.status;
  return status && status !== 'idle' && isVisibleConversationNode(node) ? status : undefined;
}

function liveProjectOf(node: ChatNodeState | undefined): string | undefined {
  return node && !node.deletedAt ? node.projectId : undefined;
}

function pendingSubagentProjectOf(node: ChatNodeState | undefined): string | undefined {
  return node && node.kind === 'chat' && !node.deletedAt && hasPendingBackgroundSubagent(node) ? node.projectId : undefined;
}

/** What a thread walk sees of a node besides its own unread state: there, trashed, shown. */
function livenessOf(node: ChatNodeState | undefined): number {
  if (!node) return 0;
  if (node.deletedAt) return 1;
  return isVisibleConversationNode(node) ? 2 : 3;
}

function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

function sameMap<V>(a: ReadonlyMap<string, V>, b: ReadonlyMap<string, V>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [key, value] of a) if (b.get(key) !== value || !b.has(key)) return false;
  return true;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/**
 * Node statuses the shell asks of every node (which stream, wait on a
 * question, failed, are trashed, unread, ...), kept up to date from the nodes
 * that change instead of from a scan of every node per change.
 *
 * The chat store notes each dispatch (`note`) with the ids its action
 * touches; the index catches up with the store's nodes map when read or at
 * commit (`commit`), looking only at those nodes, or at every node that
 * differs after any other write (hydration, installs, trash, moves). Values
 * keep their identity until they change.
 *
 * The scans above and the ones it names (selectPendingWaits,
 * selectTurnOutcomes, selectProjectNodeStatuses, selectStreamingNodeIds)
 * are the reference: nodeStatusIndex.property.test.ts holds it to them, and
 * the dev self-check (window.__MICHI_NODE_INDEX_SELF_CHECK__ = N) rebuilds it
 * every N commits and logs a difference.
 */
export class NodeStatusIndex {
  private readonly source: () => Nodes;
  private readonly changes = new NodeChangeTracker(NO_NODES);
  private readonly versions = Object.fromEntries(SLICES.map((slice) => [slice, 0])) as Record<NodeStatusSlice, number>;
  private readonly notified = { ...this.versions };
  private readonly listeners = Object.fromEntries(SLICES.map((slice) => [slice, new Set<() => void>()])) as Record<NodeStatusSlice, Set<() => void>>;
  private commits = 0;

  private streaming: ReadonlySet<string> = NO_IDS;
  private outcomes: Readonly<Record<string, TurnOutcome>> = NO_OUTCOMES;
  private readonly waitsById = new Map<string, readonly PendingWait[]>();
  private waits: readonly PendingWait[] = NO_LIST;
  private deleted: ReadonlySet<string> = NO_IDS;
  private unread: UnreadCandidates = { candidates: NO_IDS };
  private nonIdle: ReadonlyMap<string, Status> = NO_STATUSES;
  private panes: ReadonlyMap<string, Exclude<PaneStatus, 'idle'>> = NO_STATUSES;
  private readonly liveByProject = new Map<string, ReadonlySet<string>>();
  private readonly liveProject = new Map<string, string>();
  private readonly subagentProject = new Map<string, string>();
  private subagentWorkspaces: readonly string[] = NO_LIST;

  constructor(source: () => Nodes) {
    this.source = source;
  }

  /** An index of `nodes` built from scratch (the self-check's and tests' reference). */
  static of(nodes: Nodes): NodeStatusIndex {
    const index = new NodeStatusIndex(() => nodes);
    index.sync();
    return index;
  }

  /** A dispatch took the store's map from `previous` to `next`, changing at most `touched` (null: any node). */
  note(previous: Nodes, next: Nodes, touched: readonly string[] | null): void {
    this.changes.note(previous, next, touched);
  }

  /** The nodes map the index describes: the store's current one. */
  nodes(): Nodes {
    this.sync();
    return this.changes.from;
  }

  version(slice: NodeStatusSlice): number {
    this.sync();
    return this.versions[slice];
  }

  subscribe(slice: NodeStatusSlice, listener: () => void): () => void {
    const listeners = this.listeners[slice];
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }

  /** After a commit of the store: catch up, and tell each slice's readers whether it changed. */
  commit(): void {
    this.sync();
    if (import.meta.env.DEV) {
      const every = nodeIndexSelfCheckInterval();
      if (every > 0 && ++this.commits % every === 0) this.selfCheck();
    }
    for (const slice of SLICES) {
      const version = this.versions[slice];
      if (version === this.notified[slice]) continue;
      this.notified[slice] = version;
      this.listeners[slice].forEach((listener) => listener());
    }
  }

  streamingNodeIds(): ReadonlySet<string> { this.sync(); return this.streaming; }
  turnOutcomes(): Readonly<Record<string, TurnOutcome>> { this.sync(); return this.outcomes; }
  pendingWaits(): readonly PendingWait[] { this.sync(); return this.waits; }
  deletedNodeIds(): ReadonlySet<string> { this.sync(); return this.deleted; }
  unreadCandidates(): UnreadCandidates { this.sync(); return this.unread; }
  nonIdleStatuses(): ReadonlyMap<string, Status> { this.sync(); return this.nonIdle; }
  paneStatuses(): ReadonlyMap<string, Exclude<PaneStatus, 'idle'>> { this.sync(); return this.panes; }
  liveNodeIds(projectId: string): ReadonlySet<string> { this.sync(); return this.liveByProject.get(projectId) ?? NO_IDS; }
  pendingSubagentWorkspaceIds(): readonly string[] { this.sync(); return this.subagentWorkspaces; }

  /** Catch up with the store's map: look again at the nodes that changed since the last catch-up. */
  sync(): void {
    const current = this.source();
    const previous = this.changes.from;
    if (current === previous) return;
    const { ids, full } = this.changes.take(current);
    this.apply(previous, current, ids, full);
  }

  private bump(slice: NodeStatusSlice): void {
    this.versions[slice] += 1;
  }

  /** The workspace's live ids, copied once per catch-up into `drafts`. */
  private liveDraft(drafts: Map<string, Set<string>>, projectId: string): Set<string> {
    let draft = drafts.get(projectId);
    if (!draft) {
      draft = new Set(this.liveByProject.get(projectId));
      drafts.set(projectId, draft);
    }
    return draft;
  }

  private apply(previous: Nodes, current: Nodes, ids: ReadonlySet<string>, full: boolean): void {
    // Copied on the first change of this catch-up, so a value read before keeps its contents.
    let streaming: Set<string> | null = null;
    let outcomes: Record<string, TurnOutcome> | null = null;
    let waitsChanged = false;
    let deleted: Set<string> | null = null;
    let candidates: Set<string> | null = null;
    let livenessChanged = false;
    let nonIdle: Map<string, Status> | null = null;
    let panes: Map<string, Exclude<PaneStatus, 'idle'>> | null = null;
    const live = new Map<string, Set<string>>();
    let subagentsChanged = false;

    for (const id of ids) {
      const before = previous[id];
      const node = current[id];

      if ((node?.status === 'streaming') !== this.streaming.has(id)) {
        streaming ??= new Set(this.streaming);
        if (node?.status === 'streaming') streaming.add(id); else streaming.delete(id);
      }

      const outcome = node ? turnOutcomeOf(node) : null;
      const heldOutcome = Object.hasOwn(this.outcomes, id) ? this.outcomes[id] : undefined;
      if (outcome ? !turnOutcomeEqual(outcome, heldOutcome) : heldOutcome !== undefined) {
        outcomes ??= { ...this.outcomes };
        if (outcome) outcomes[id] = outcome; else delete outcomes[id];
      }

      const waits = pendingWaitsOf(id, node);
      const heldWaits = this.waitsById.get(id);
      if (waits.length > 0 ? !heldWaits || !pendingWaitsEqual(waits, heldWaits) : heldWaits !== undefined) {
        waitsChanged = true;
        if (waits.length > 0) this.waitsById.set(id, waits); else this.waitsById.delete(id);
      }

      if (!!node?.deletedAt !== this.deleted.has(id)) {
        deleted ??= new Set(this.deleted);
        if (node?.deletedAt) deleted.add(id); else deleted.delete(id);
      }

      const candidate = !!node && isUnreadCandidate(node);
      if (candidate !== this.unread.candidates.has(id)) {
        candidates ??= new Set(this.unread.candidates);
        if (candidate) candidates.add(id); else candidates.delete(id);
      }
      if (livenessOf(before) !== livenessOf(node)) livenessChanged = true;

      const status = nonIdleStatusOf(node);
      if (status !== this.nonIdle.get(id)) {
        nonIdle ??= new Map(this.nonIdle);
        if (status) nonIdle.set(id, status); else nonIdle.delete(id);
      }

      const pane = paneStatusOf(node);
      if ((pane === 'idle' ? undefined : pane) !== this.panes.get(id)) {
        panes ??= new Map(this.panes);
        if (pane === 'idle') panes.delete(id); else panes.set(id, pane);
      }

      const liveIn = liveProjectOf(node);
      const wasLiveIn = this.liveProject.get(id);
      if (liveIn !== wasLiveIn) {
        if (wasLiveIn !== undefined) this.liveDraft(live, wasLiveIn).delete(id);
        if (liveIn !== undefined) this.liveDraft(live, liveIn).add(id);
        if (liveIn !== undefined) this.liveProject.set(id, liveIn); else this.liveProject.delete(id);
      }

      const pendingIn = pendingSubagentProjectOf(node);
      if (pendingIn !== this.subagentProject.get(id)) {
        subagentsChanged = true;
        if (pendingIn !== undefined) this.subagentProject.set(id, pendingIn); else this.subagentProject.delete(id);
      }
    }

    if (streaming) { this.streaming = streaming; this.bump('streaming'); }
    if (outcomes) { this.outcomes = outcomes; this.bump('turnOutcomes'); }
    // A full comparison can follow a write that reordered the map: order again.
    if (waitsChanged || (full && this.waitsById.size > 0)) {
      const waits: PendingWait[] = [];
      if (this.waitsById.size > 0) for (const id in current) { const held = this.waitsById.get(id); if (held) waits.push(...held); }
      waits.sort(byWaitStart);
      if (!pendingWaitsEqual(waits, this.waits)) { this.waits = waits.length > 0 ? waits : NO_LIST; this.bump('pendingWaits'); }
    }
    if (deleted) { this.deleted = deleted; this.bump('deleted'); }
    const nextCandidates: ReadonlySet<string> = candidates ?? this.unread.candidates;
    if (candidates || (livenessChanged && nextCandidates.size > 0)) {
      this.unread = { candidates: nextCandidates };
      this.bump('unread');
    }
    if (nonIdle) { this.nonIdle = nonIdle; this.bump('nonIdleStatuses'); }
    if (panes) { this.panes = panes; this.bump('paneStatuses'); }
    if (live.size > 0) {
      for (const [projectId, ids] of live) {
        if (ids.size > 0) this.liveByProject.set(projectId, ids); else this.liveByProject.delete(projectId);
      }
      this.bump('liveIds');
    }
    if (subagentsChanged) {
      const workspaces = [...new Set(this.subagentProject.values())].sort();
      if (!sameList(workspaces, this.subagentWorkspaces)) {
        this.subagentWorkspaces = workspaces.length > 0 ? workspaces : NO_LIST;
        this.bump('pendingSubagentWorkspaces');
      }
    }
  }

  /**
   * Rebuild from the whole map and compare: the slices that differ are
   * logged and replaced. Dev builds only, every N commits (see
   * nodeIndexSelfCheckInterval).
   */
  selfCheck(): readonly NodeStatusSlice[] {
    const fresh = NodeStatusIndex.of(this.nodes());
    const differ: NodeStatusSlice[] = [];
    if (!sameIds(this.streaming, fresh.streaming)) { this.streaming = fresh.streaming; differ.push('streaming'); }
    if (!turnOutcomesEqual(this.outcomes, fresh.outcomes)) { this.outcomes = fresh.outcomes; differ.push('turnOutcomes'); }
    if (!pendingWaitsEqual(this.waits, fresh.waits) || !sameWaits(this.waitsById, fresh.waitsById)) {
      replaceMap(this.waitsById, fresh.waitsById);
      this.waits = fresh.waits;
      differ.push('pendingWaits');
    }
    if (!sameIds(this.deleted, fresh.deleted)) { this.deleted = fresh.deleted; differ.push('deleted'); }
    if (!sameIds(this.unread.candidates, fresh.unread.candidates)) { this.unread = fresh.unread; differ.push('unread'); }
    if (!sameMap(this.nonIdle, fresh.nonIdle)) { this.nonIdle = fresh.nonIdle; differ.push('nonIdleStatuses'); }
    if (!sameMap(this.panes, fresh.panes)) { this.panes = fresh.panes; differ.push('paneStatuses'); }
    if (!sameMap(this.liveProject, fresh.liveProject) || !sameLive(this.liveByProject, fresh.liveByProject)) {
      replaceMap(this.liveProject, fresh.liveProject);
      replaceMap(this.liveByProject, fresh.liveByProject);
      differ.push('liveIds');
    }
    if (!sameMap(this.subagentProject, fresh.subagentProject) || !sameList(this.subagentWorkspaces, fresh.subagentWorkspaces)) {
      replaceMap(this.subagentProject, fresh.subagentProject);
      this.subagentWorkspaces = fresh.subagentWorkspaces;
      differ.push('pendingSubagentWorkspaces');
    }
    for (const slice of differ) this.bump(slice);
    if (differ.length > 0) console.error(`[nodeStatusIndex] self-check: ${differ.join(', ')} differed from a rebuild of the nodes map; replaced.`);
    return differ;
  }
}

function sameWaits(a: ReadonlyMap<string, readonly PendingWait[]>, b: ReadonlyMap<string, readonly PendingWait[]>): boolean {
  if (a.size !== b.size) return false;
  for (const [id, waits] of a) {
    const other = b.get(id);
    if (!other || !pendingWaitsEqual(waits, other)) return false;
  }
  return true;
}

function sameLive(a: ReadonlyMap<string, ReadonlySet<string>>, b: ReadonlyMap<string, ReadonlySet<string>>): boolean {
  if (a.size !== b.size) return false;
  for (const [projectId, ids] of a) {
    const other = b.get(projectId);
    if (!other || !sameIds(ids, other)) return false;
  }
  return true;
}

function replaceMap<K, V>(target: Map<K, V>, source: ReadonlyMap<K, V>): void {
  target.clear();
  for (const [key, value] of source) target.set(key, value);
}

/** The chat store's index (ChatProvider provides it); null outside a ChatProvider. */
export const NodeStatusIndexContext = createContext<NodeStatusIndex | null>(null);
