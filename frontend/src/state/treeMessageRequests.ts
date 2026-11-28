import { fetchTreeMessagePage, type TreeMessagePage } from '../services/api';
import type { ChatNodeState, Project } from './chatTypes';
import { findTreeIdForNode } from './tree';
import { noteMessageRequest } from './messageLoadDiagnostics';
import { isLocalConnectionId, LOCAL_BACKEND_CONNECTION_ID, projectConnectionId } from '../config/backendConnections';
import { isPhoneLayout } from '../hooks/usePhoneLayout';

export const TREE_PREFETCH_LIMIT = 4;
export const TREE_PREFETCH_CONCURRENCY = 2;
export const TREE_PREFETCH_TTL_MS = 15_000;
const REQUEST_TIMEOUT_MS = 15_000;
/**
 * Messages per node on a remote tree's first page, or any in the phone layout.
 * Over a tunnel the bytes are the wait (tool calls dominate them); on a phone
 * it is mounting them. A pane shows the last screenful first; older history
 * pages in on scroll (historyBefore) or when a send needs all of it
 * (ensureCompleteHistory).
 */
export const TREE_FIRST_PAGE_LIMIT = 15;

/**
 * A tree's first page: per node, whole turns up to the limit above or this
 * many bytes, whichever comes first; the newest turn comes whole. Finished
 * calls come without their bodies (DeferredToolCalls loads them).
 */
export const TREE_FIRST_PAGE = { limit: TREE_FIRST_PAGE_LIMIT, maxBytes: 128 * 1024, leanToolCalls: true } as const;

/**
 * A thread read ahead of a click (the sidebar preload) reads fewer: the newest
 * few messages per node, enough for what opening it shows first. Reading
 * upward pages in the rest, as after any first page.
 */
export const TREE_PRELOAD_PAGE = { ...TREE_FIRST_PAGE, limit: 6 } as const;

/**
 * A local desktop tree's first page: room for a whole ordinary thread (the
 * server reads at most 200 messages a node). Bytes, not message counts, set
 * what reading a tree costs: an 81-message tree was 25.6 MB whole. A node
 * past the cap opens on its newest part, as on a remote tree; the rest come
 * complete, so find, sends and scroll restore have their history at once.
 */
export const LOCAL_TREE_FIRST_PAGE = { limit: 200, maxBytes: 2 * 1024 * 1024, leanToolCalls: true } as const;

export type TreeFirstPage = typeof TREE_FIRST_PAGE | typeof LOCAL_TREE_FIRST_PAGE;

/**
 * The first page opening a tree of `project` reads: TREE_FIRST_PAGE for a
 * remote tree, or any in the phone layout (`phone`: a phone through the mobile
 * gateway counts as local); LOCAL_TREE_FIRST_PAGE otherwise.
 */
export function treeFirstPage(project: Project, phone: boolean): TreeFirstPage {
  return phone || !isLocalConnectionId(projectConnectionId(project)) ? TREE_FIRST_PAGE : LOCAL_TREE_FIRST_PAGE;
}

/** A tree's first page (`page`); a local tree's `connectionId` is its workspace's (undefined). */
export function fetchTreeFirstPage(workspaceId: string, treeId: string, connectionId: string | undefined,
  signal?: AbortSignal, page: TreeFirstPage = TREE_FIRST_PAGE) {
  return fetchTreeMessagePage(workspaceId, treeId, connectionId, signal, { ...page });
}

interface TreeRequest {
  promise: Promise<TreeMessagePage>;
  nodes: Map<string, ChatNodeState>;
  controller: AbortController;
  expiresAt: number;
  pending: boolean;
  foreground: boolean;
  /** Foreground acquisitions still awaiting this read. */
  holders: number;
  /** Handed over before its nodes were known: the first caller's waiting nodes are what it covers. */
  seeded?: boolean;
  /** A preload: its caller installs it. Not a view, so it stays out of the remote snapshot cache. */
  preload?: boolean;
  settle?: (error?: unknown, unclaimed?: boolean) => void;
  timeout?: ReturnType<typeof setTimeout>;
}

// Activating a tree stamps viewedAt (and the seen completion count, with what
// a pane has yet to show of it) before its pending read resolves. That
// presentation-only change must not invalidate an otherwise identical snapshot.
const VIEW_MARK_FIELDS: ReadonlySet<keyof ChatNodeState> = new Set(['viewedAt', 'seenCompletionSeq', 'unreadOnOpen']);
export function sameTreeMessageNode(before: ChatNodeState | undefined, after: ChatNodeState | undefined): boolean {
  if (!before || !after) return false;
  return (Object.keys({ ...before, ...after }) as Array<keyof ChatNodeState>)
    .every((key) => VIEW_MARK_FIELDS.has(key) || before[key] === after[key]);
}

/** What a tree read answers for: the node's messages, where it is, and its replay cursors. */
const MESSAGE_ANCHOR_FIELDS = [
  'projectId', 'messagesLoaded', 'historyBefore', 'deletedAt', 'activeTurnId',
  'lastAppliedTurnId', 'lastAppliedSeq', 'lastAppliedBackgroundTurnId', 'lastAppliedBackgroundSeq',
] as const satisfies ReadonlyArray<keyof ChatNodeState>;

/**
 * True when a read that began at `before` still answers for the node as it is
 * now: only fields beside its messages changed (status, title, counts, follow
 * ups: what the watch feed and structure re-reads update). A local send, a
 * trim, a loaded page or an applied turn event (cursors) is a change.
 */
export function sameTreeMessageAnchor(before: ChatNodeState | undefined, after: ChatNodeState | undefined): boolean {
  if (!before || !after) return false;
  if (before.messages !== after.messages && (before.messages.length !== after.messages.length
    || before.messages.some((message, index) => message.id !== after.messages[index]?.id))) return false;
  return MESSAGE_ANCHOR_FIELDS.every((key) => before[key] === after[key]);
}

function unloadedNodes(project: Project, treeId: string, nodes: Record<string, ChatNodeState>) {
  return new Map(project.chatIds.flatMap((id) => {
    const node = nodes[id];
    return node && node.messagesLoaded === false && !node.historyBefore && !node.deletedAt
      && !(node.status === 'streaming' && node.messages.length > 0)
      && findTreeIdForNode(id, project) === treeId ? [[id, node] as const] : [];
  }));
}

function requestKey(connectionId: string | undefined, projectId: string, treeId: string): string {
  return JSON.stringify([connectionId ?? LOCAL_BACKEND_CONNECTION_ID, projectId, treeId]);
}

export interface TreeMessageRequestsOptions {
  /** Every remote tree page this pool reads, as received (the remote snapshot cache keeps the recent ones). */
  onRemotePage?: (project: Project, treeId: string, page: TreeMessagePage) => void;
  /** Whether the window has the phone layout as a read starts (treeFirstPage); isPhoneLayout by default. */
  phoneLayout?: () => boolean;
}

/** Short-lived speculative reads, scoped to one ChatProvider/user, never UI state. */
export class TreeMessageRequests {
  private entries = new Map<string, TreeRequest>();

  constructor(private readonly options: TreeMessageRequestsOptions = {}) {}

  private drop(key: string, entry: TreeRequest) {
    if (this.entries.get(key) === entry) this.entries.delete(key);
    clearTimeout(entry.timeout);
    entry.controller.abort();
    entry.settle?.(new DOMException('Aborted', 'AbortError'));
  }

  private request(project: Project, treeId: string, nodes: Record<string, ChatNodeState>, foreground: boolean, preload = false) {
    if (project.deletedAt || !project.trees.some((tree) => tree.id === treeId)) return null;
    const snapshot = unloadedNodes(project, treeId, nodes);
    if (snapshot.size === 0) return null;
    // Live checkpoints must be read on activation, not speculatively cached.
    if (!foreground && [...snapshot.values()].some((node) => node.status === 'streaming')) return null;
    const key = requestKey(project.backendConnectionId, project.id, treeId);
    for (const [id, entry] of this.entries) {
      if (!entry.foreground && entry.expiresAt <= Date.now()) this.drop(id, entry);
    }
    const existing = this.entries.get(key);
    if (existing) {
      if (existing.seeded) {
        // Started before these nodes were in the store: it reads them as they are now.
        existing.seeded = false;
        existing.nodes = snapshot;
      }
      const covers = (same: typeof sameTreeMessageNode) => [...snapshot].every(([id, node]) => same(existing.nodes.get(id), node));
      // The read already covers every node still waiting, as they were when
      // it started (nodes it loaded since have simply left the snapshot). One
      // still on its way answers for the server as it is now: a change beside
      // the messages (status, title, a count) is reconciled when it lands
      // (installTreeMessagePage), never by dropping a read half done.
      if (covers(sameTreeMessageNode) || (existing.pending && covers(sameTreeMessageAnchor))) {
        existing.foreground ||= foreground;
        existing.preload ||= preload;
        if (foreground) clearTimeout(existing.timeout);
        return { key, entry: existing };
      }
      // An intent event must never cancel a foreground read.
      if (existing.foreground && !foreground) return null;
      this.drop(key, existing);
    }
    const speculative = [...this.entries].filter(([, entry]) => !entry.foreground);
    if (!foreground && speculative.filter(([, entry]) => entry.pending).length >= TREE_PREFETCH_CONCURRENCY) return null;
    if (speculative.length >= TREE_PREFETCH_LIMIT) {
      const oldest = speculative.find(([, entry]) => !entry.pending) ?? speculative[0];
      this.drop(...oldest);
    }

    const controller = new AbortController();
    const entry: TreeRequest = {
      controller, nodes: snapshot, expiresAt: Date.now() + TREE_PREFETCH_TTL_MS,
      pending: true, foreground, preload, holders: 0, promise: Promise.resolve({ messages: [] }),
    };
    if (!foreground) entry.timeout = setTimeout(() => this.drop(key, entry), REQUEST_TIMEOUT_MS);
    this.entries.set(key, entry);
    entry.settle = noteMessageRequest(snapshot.keys(), foreground ? 'tree' : 'prefetch');
    const connectionId = projectConnectionId(project);
    const remote = !isLocalConnectionId(connectionId);
    const page = treeFirstPage(project, (this.options.phoneLayout ?? isPhoneLayout)());
    const pageConnectionId = remote ? connectionId : project.backendConnectionId;
    entry.promise = (async () => {
      try {
        const rows = preload
          ? await fetchTreeMessagePage(project.id, treeId, pageConnectionId, controller.signal, { ...TREE_PRELOAD_PAGE })
          : await fetchTreeFirstPage(project.id, treeId, pageConnectionId, controller.signal, page);
        if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        entry.settle?.(undefined, !entry.foreground && !entry.preload);
        if (remote && (entry.foreground || !entry.preload)) {
          try { this.options.onRemotePage?.(project, treeId, rows); } catch { /* the cache is best effort */ }
        }
        return rows;
      } catch (error) {
        entry.settle?.(error);
        this.drop(key, entry);
        throw error;
      } finally {
        entry.pending = false;
        clearTimeout(entry.timeout);
      }
    })();
    // A hover-only request has no awaiting component to handle its rejection.
    void entry.promise.catch(() => {});
    return { key, entry };
  }

  prefetch(project: Project, treeId: string, nodes: Record<string, ChatNodeState>): void {
    this.request(project, treeId, nodes, false);
  }

  /**
   * A speculative read of the tree's newest messages (TREE_PRELOAD_PAGE) that
   * its caller installs: the sidebar preload. Like prefetch it never cancels a
   * foreground read, waits its turn behind the speculative concurrency cap
   * (null) and leaves a tree with a live turn to its activation. A foreground
   * read that joins it marks it `foreground` and installs it itself.
   */
  preload(project: Project, treeId: string, nodes: Record<string, ChatNodeState>):
    Pick<TreeRequest, 'promise' | 'nodes' | 'foreground'> | null {
    return this.request(project, treeId, nodes, false, true)?.entry ?? null;
  }

  /**
   * A foreground read for the tree's waiting nodes, shared by every caller
   * whose nodes it covers. It is cancelled on the microtask after the last of
   * their signals aborts: a caller that restarts synchronously (an effect
   * re-run for the same placeholders) picks the same read back up instead of
   * starting over.
   */
  acquire(project: Project, treeId: string, nodes: Record<string, ChatNodeState>, signal: AbortSignal) {
    if (signal.aborted) return null;
    const request = this.request(project, treeId, nodes, true);
    if (!request) return null;
    const { key, entry } = request;
    entry.holders += 1;
    signal.addEventListener('abort', () => {
      entry.holders -= 1;
      if (entry.holders === 0) queueMicrotask(() => { if (entry.holders === 0) this.drop(key, entry); });
    }, { once: true });
    return entry;
  }

  /**
   * Hand over a read begun before its nodes were in the store (boot reads the
   * visible thread alongside its metadata). The first caller for that tree
   * takes it as covering its waiting nodes as they are then, so the tree is
   * not read twice; unclaimed, it expires like a speculative read. With its
   * `project`, a remote page goes to onRemotePage as the pool's own reads do.
   */
  seed(connectionId: string | undefined, projectId: string, treeId: string, promise: Promise<TreeMessagePage>,
    controller = new AbortController(), project?: Project): void {
    const key = requestKey(connectionId, projectId, treeId);
    if (this.entries.has(key)) return;
    if (project && !isLocalConnectionId(projectConnectionId(project))) {
      void promise.then((page) => {
        try { this.options.onRemotePage?.(project, treeId, page); } catch { /* the cache is best effort */ }
      }, () => {});
    }
    const entry: TreeRequest = {
      controller, nodes: new Map(), expiresAt: Date.now() + TREE_PREFETCH_TTL_MS,
      pending: true, foreground: false, holders: 0, seeded: true, promise,
    };
    this.entries.set(key, entry);
    void promise.then(() => { entry.pending = false; }, () => {
      entry.pending = false;
      if (this.entries.get(key) === entry) this.entries.delete(key);
    });
  }

  /** A read in flight that covers `nodeId` as it is now, foreground or speculative. */
  pendingFor(nodeId: string, node: ChatNodeState): Pick<TreeRequest, 'promise' | 'nodes'> | null {
    for (const entry of this.entries.values()) {
      if (entry.pending && sameTreeMessageAnchor(entry.nodes.get(nodeId), node)) return entry;
    }
    return null;
  }

  clear(): void {
    for (const [key, entry] of this.entries) this.drop(key, entry);
  }
}
