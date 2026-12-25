import type { Prefs } from './prefs';
import type { Tree, ChatNodeState, ProjectEdge, Project } from './chatTypes';
import { buildBranchChildrenOf, type TreeNode } from './tree';
import { cachedBranchChildrenOf, cachedBranchTargetsOf } from './branchChildrenCache';
import { isSystemWorkspace } from './assistant/systemWorkspace';
import { isSidebarConversationNode, isSidebarListedThread, isVisibleConversationNode } from './conversationVisibility';
import { EVERY_JOB_ROW, newestJobRuns, recentKindOf, type JobRowShown } from './conversationOrigin';
import { hasUnseenCompletion } from './completionFacts';
import { nodeAwaiting } from './spaceConversations/liveStatus';
import { interruptionCauseOfKind } from './turnInterruption';


type ExpandedMaps = Prefs['sidebarExpanded'];

/** The threads of `project` that Select all takes: the ones the sidebar lists, merge chats aside. */
export function selectableTreeIds(project: Pick<Project, 'trees'>, nodes: Record<string, ChatNodeState>): string[] {
  return project.trees
    .filter((tree) => tree.kind !== 'merge' && isSidebarListedThread(tree, nodes[tree.rootNodeId]))
    .map((tree) => tree.id);
}

// When the focused branch is hidden by a fold, the thread carries its highlight.
export function showsFocusedBranch(root: TreeNode, focusedId: string | null, expanded: (id: string) => boolean): boolean {
  if (!focusedId || root.nodeId === focusedId) return false;
  return root.children.some(child => child.nodeId === focusedId ||
    (child.children.length > 0 && expanded(child.nodeId) && showsFocusedBranch(child, focusedId, expanded)));
}

/** Explicit user toggle wins; otherwise the active workspace defaults open. */
export function isWorkspaceExpanded(
  expanded: ExpandedMaps,
  projectId: string,
  activeProjectId: string | null,
): boolean {
  const explicit = expanded.workspaces[projectId];
  if (explicit !== undefined) return explicit;
  return projectId === activeProjectId;
}

/** Explicit user toggle wins; otherwise the active thread defaults open.
 *  Switching the active tree should not collapse the previous one — callers
 *  are expected to persist `threads[prevActiveId] = true` at the activation
 *  site so the previously-active row keeps its open state. */
export function isThreadExpanded(
  expanded: ExpandedMaps,
  treeId: string,
  activeTreeId: string | null,
): boolean {
  const explicit = expanded.threads[treeId];
  if (explicit !== undefined) return explicit;
  return treeId === activeTreeId;
}

/** Branches default to collapsed; an explicit user toggle in
 *  `sidebarExpanded.branches` overrides. */
export function isBranchExpanded(
  expanded: ExpandedMaps,
  branchNodeId: string,
): boolean {
  return expanded.branches[branchNodeId] ?? false;
}

/** Render order: pinned live trees first (most recently pinned first), then
 *  remaining live trees by recent activity (`lastActiveAt` DESC), then
 *  archived trees at the end (also recent activity first among themselves).
 *  Active tree is NOT pulled to the top. */
export function sortTrees(trees: readonly Tree[], _activeTreeId: string | null): Tree[] {
  const recency = (t: Tree) => t.lastActiveAt ?? t.createdAt ?? 0;
  const byRecentDesc = (a: Tree, b: Tree) =>
    recency(b) - recency(a) || (b.createdAt ?? 0) - (a.createdAt ?? 0);
  const byPinnedDesc = (a: Tree, b: Tree) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0);
  const live = trees.filter((t) => !t.archivedAt);
  const pinned = live
    .filter((t) => !!t.pinnedAt)
    .slice()
    .sort((a, b) => byPinnedDesc(a, b) || byRecentDesc(a, b));
  const unpinned = live.filter((t) => !t.pinnedAt).slice().sort(byRecentDesc);
  const archived = trees.filter((t) => !!t.archivedAt).slice().sort(byRecentDesc);
  return [...pinned, ...unpinned, ...archived];
}

/** Lookup for a node's `pinnedAt`; undefined/0 = not pinned. */
export type NodePinnedAt = (nodeId: string) => number | undefined;

/**
 * Reorder a structure tree so that, within every sibling group, pinned nodes
 * come first (most recently pinned first) and unpinned nodes keep their
 * original relative order. The node-level analogue of `sortTrees`. Returns
 * the same `TreeNode` instance when nothing in the subtree is pinned so
 * memoized consumers don't see a spurious identity change.
 */
export function orderPinnedFirst(root: TreeNode, pinnedAt: NodePinnedAt): TreeNode {
  const visit = (node: TreeNode): TreeNode => {
    if (node.children.length === 0) return node;
    const children = node.children.map(visit);
    const changedChild = children.some((c, i) => c !== node.children[i]);
    const anyPinned = children.some((c) => !!pinnedAt(c.nodeId));
    if (!changedChild && !anyPinned) return node;
    if (!anyPinned) return { ...node, children };
    const pinned = children
      .filter((c) => !!pinnedAt(c.nodeId))
      .sort((a, b) => (pinnedAt(b.nodeId) ?? 0) - (pinnedAt(a.nodeId) ?? 0));
    const unpinned = children.filter((c) => !pinnedAt(c.nodeId));
    return { ...node, children: [...pinned, ...unpinned] };
  };
  return visit(root);
}

export type OpenState = 'none' | 'idle' | 'streaming';

const RANK: Record<OpenState, number> = { none: 0, idle: 1, streaming: 2 };
const RANK_TO_STATE: OpenState[] = ['none', 'idle', 'streaming'];

/**
 * Per-node contribution to the sidebar indicator.
 *
 * - 'streaming' — status === 'streaming', or `workRunning` (work the
 *   conversation started runs on after its turn ended: an open workflow
 *   run), regardless of open panes, focus, or which workspace/thread is
 *   currently active. A running turn stays visible in the sidebar even after
 *   you navigate to a different thread or workspace (where the node is no
 *   longer one of the active slot's panes).
 * - 'idle' — open in the active slot's panes, unfocused, non-streaming
 *   (a background pane you have open in the current view).
 * - 'none' — not streaming, and either not an open pane or the focused pane
 *   (the focused-row highlight already conveys it). 'error' falls here when
 *   unopened; the row's Failed chip (RowAttention) says it, not the bar.
 *
 * A turn waiting on you is still 'streaming' here: RowAttention says it waits.
 */
export function nodeOpenState(
  nodeId: string,
  openPanes: readonly string[],
  focusedPane: string | null,
  status: ChatNodeState['status'],
  workRunning = false,
): OpenState {
  // Streaming surfaces globally — independent of open panes, focus, and the
  // active workspace/thread slot. Navigating away must not hide a running turn.
  if (status === 'streaming' || workRunning) return 'streaming';
  if (!openPanes.includes(nodeId)) return 'none';
  // Idle is suppressed on the focused row (its highlight already conveys it).
  if (nodeId === focusedPane) return 'none';
  return 'idle';
}

/**
 * Max of `perNode` over the subtree at `rootNodeId` (branch edges), skipping
 * dead nodes with their subtrees and stopping once `top` is reached.
 */
function subtreeMax(
  rootNodeId: string,
  edges: readonly ProjectEdge[],
  isAlive: (nodeId: string) => boolean,
  perNode: (nodeId: string) => number,
  top: number,
  childrenOf?: ReadonlyMap<string, readonly string[]>,
): number {
  if (!isAlive(rootNodeId)) return 0;

  // Use the shared map when provided; otherwise build one locally.
  const children: ReadonlyMap<string, readonly string[]> =
    childrenOf ?? buildBranchChildrenOf(edges);

  let bestRank = perNode(rootNodeId);
  if (bestRank >= top) return bestRank;
  const stack = [rootNodeId];
  const seen = new Set<string>([rootNodeId]);
  while (stack.length > 0) {
    const cur = stack.pop()!;
    for (const child of children.get(cur) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      if (!isAlive(child)) continue;
      const r = perNode(child);
      if (r > bestRank) bestRank = r;
      if (bestRank >= top) return bestRank; // short-circuit on max
      stack.push(child);
    }
  }
  return bestRank;
}

/**
 * Roll up `perNode` over the subtree rooted at `rootNodeId`. Dead nodes
 * (per `isAlive`) are skipped along with their entire subtree. Aggregator
 * is max under `streaming > idle > none`, so any streaming descendant
 * dominates.
 *
 * When multiple subtrees share the same `edges`, pass a pre-built
 * `childrenOf` map (from `buildBranchChildrenOf`) to avoid rebuilding the
 * adjacency table on each call.
 */
export function subtreeOpenState(
  rootNodeId: string,
  edges: readonly ProjectEdge[],
  isAlive: (nodeId: string) => boolean,
  perNode: (nodeId: string) => OpenState,
  childrenOf?: ReadonlyMap<string, readonly string[]>,
): OpenState {
  return RANK_TO_STATE[subtreeMax(rootNodeId, edges, isAlive, (id) => RANK[perNode(id)], RANK.streaming, childrenOf)];
}

/**
 * What a sidebar row says beside running and open (R2, the re-entry review):
 * 'waiting' — the conversation's turn waits on you, a permission request or a
 * question, or its reply's card waits on your answer; 'failed' — its last
 * turn failed and you have not looked since; 'paused' — its failed turn
 * waits for its machine's Auth sign-in, and carries on by itself after it.
 * The sidebar decides this for itself (F65: each surface picks the states it
 * shows): a chip after the title, and for waiting a steady rail.
 */
export type RowAttention = 'none' | 'paused' | 'failed' | 'waiting';

const ATTENTION_RANK: Record<RowAttention, number> = { none: 0, paused: 1, failed: 2, waiting: 3 };
const RANK_TO_ATTENTION: RowAttention[] = ['none', 'paused', 'failed', 'waiting'];

/**
 * How long a failure stays marked. Older ones are left to the conversation
 * itself: when this shipped, 42 of 47 failed conversations had failed more
 * than 30 days before, and nobody had opened 43 of them since.
 */
export const FAILED_MARK_MS = 7 * 24 * 60 * 60 * 1000;

const NO_QUESTIONS: ReadonlySet<string> = new Set();

/** The node fields `nodeAttention` reads. */
type AttentionFacts = Pick<
  ChatNodeState,
  'status' | 'pendingPermission' | 'pendingUserInput' | 'errorKind' | 'errorCompletedAt' | 'errorPlan' | 'viewedAt'
  | 'pageId' | 'maintenanceJobId' | 'scheduledOnlyJobId'
>;

/**
 * A node's RowAttention. Waiting holds while the request is open, focused
 * or not, as running does: a permission request or a question of its running
 * turn, or a question held open for it after its turn (`questions`,
 * useWaitingOnYouNodeIds): a backend's, as for a reply whose form, poll or
 * choice waits on an answer, or one of its Agent Runs' or workflows'. Failed needs a failure time newer than the
 * user's last view of the node and inside FAILED_MARK_MS, and the node not
 * focused: looking at it clears it. Focus stamps viewedAt (chatStore), and so
 * does a pane on screen while the window is in front (useFailureSeen.ts). A turn
 * a restart or expired credentials cut short is left to the Interrupted
 * notice, which offers Resume; an outcome hydration could not confirm has no
 * time and is not marked. A conversation no thread list shows (a page's, a
 * job's) is never marked here: its own surface reports it.
 *
 * A failed turn Michi will continue by itself (errorPlan) has not failed
 * yet: one waiting for a reset or a backoff is not marked, and one waiting
 * for Auth's sign-in is Paused, focused or not, while it waits.
 *
 * `errorCompletedAt` is the backend's clock and `viewedAt` this window's, so a
 * remote gateway running ahead of the client can hold a mark past a focus
 * view that should have cleared it — until the next view, or the window
 * closes. A pane on screen stamps at least the failure's time, so it clears.
 * Error turns carry no completion sequence, so there is no identity to compare
 * instead (unlike unread, see completionFacts).
 */
export function nodeAttention(
  nodeId: string,
  node: AttentionFacts | undefined,
  focusedNodeId: string | null,
  now: number,
  questions: ReadonlySet<string> = NO_QUESTIONS,
): RowAttention {
  if (!node || !isVisibleConversationNode(node)) return 'none';
  if (nodeAwaiting(node) || questions.has(nodeId)) return 'waiting';
  if (node.status === 'error' && node.errorPlan) return node.errorPlan.reason === 'auth' ? 'paused' : 'none';
  if (node.status !== 'error' || nodeId === focusedNodeId) return 'none';
  const failedAt = node.errorCompletedAt;
  if (failedAt === undefined || failedAt <= (node.viewedAt ?? 0) || now - failedAt > FAILED_MARK_MS) return 'none';
  return interruptionCauseOfKind(node.errorKind) ? 'none' : 'failed';
}

/** Roll up `perNode` attention over a subtree, as `subtreeOpenState` does: waiting beats failed. */
export function subtreeAttention(
  rootNodeId: string,
  edges: readonly ProjectEdge[],
  isAlive: (nodeId: string) => boolean,
  perNode: (nodeId: string) => RowAttention,
  childrenOf?: ReadonlyMap<string, readonly string[]>,
): RowAttention {
  return RANK_TO_ATTENTION[subtreeMax(rootNodeId, edges, isAlive, (id) => ATTENTION_RANK[perNode(id)], ATTENTION_RANK.waiting, childrenOf)];
}

/** The stronger of two attentions (`waiting > failed > none`). */
export function maxAttention(a: RowAttention, b: RowAttention): RowAttention {
  return ATTENTION_RANK[b] > ATTENTION_RANK[a] ? b : a;
}

/**
 * The strongest RowAttention in `project`: what a FOLDED workspace row says
 * (a thread waiting on you, else one whose last turn failed). Only the threads
 * its rows can lead to — a mark the user cannot trace to a row is noise, so
 * archived and trashed threads are skipped, as in `workspaceHasUnread`. Pass
 * the workspace's `childrenOf` (from `buildBranchChildrenOf`) when it has one,
 * and the open `questions` nodeAttention reads.
 */
export function workspaceAttention(
  project: Pick<Project, 'trees' | 'edges'>,
  nodes: Record<string, ChatNodeState>,
  focusedNodeId: string | null,
  now: number = Date.now(),
  childrenOf?: ReadonlyMap<string, readonly string[]>,
  questions: ReadonlySet<string> = NO_QUESTIONS,
): RowAttention {
  const children = childrenOf ?? buildBranchChildrenOf(project.edges);
  const isAlive = (id: string) => !nodes[id]?.deletedAt && isSidebarConversationNode(nodes[id]);
  const perNode = (id: string) => nodeAttention(id, nodes[id], focusedNodeId, now, questions);
  let best: RowAttention = 'none';
  for (const tree of project.trees) {
    if (!isSidebarListedThread(tree, nodes[tree.rootNodeId])) continue;
    best = maxAttention(best, subtreeAttention(tree.rootNodeId, project.edges, isAlive, perNode, children));
    if (best === 'waiting') return best;
  }
  return best;
}

/**
 * Sort live workspaces (not deleted, not archived) for the sidebar.
 *
 * Layout: pinned workspaces first (most recently pinned at top), then
 * projects not in `workspaceOrder` sorted by `createdAt` DESC (newest at
 * top — so any freshly-created workspace floats above the explicit
 * drag-saved order). Projects present in `workspaceOrder` render after,
 * in the user's explicit drag order. Stale IDs in `workspaceOrder`
 * (referencing a deleted/archived/unknown project) are ignored at sort
 * time so the caller doesn't have to prune them eagerly. System workspaces
 * (the assistant's) are never listed.
 */
export function sortLiveProjects(
  projects: readonly Project[],
  workspaceOrder: readonly string[],
): Project[] {
  const live = projects.filter((p) => !p.deletedAt && !p.archivedAt && !isSystemWorkspace(p));
  const pinned = live
    .filter((p) => !!p.pinnedAt)
    .sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0));
  const unpinned = live.filter((p) => !p.pinnedAt);
  const orderIndex = new Map<string, number>();
  workspaceOrder.forEach((id, i) => orderIndex.set(id, i));
  const unknown = unpinned
    .filter((p) => !orderIndex.has(p.id))
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  const known = unpinned
    .filter((p) => orderIndex.has(p.id))
    .sort((a, b) => orderIndex.get(a.id)! - orderIndex.get(b.id)!);
  return [...pinned, ...unknown, ...known];
}

/**
 * A node is unread iff it has a completion the user has not seen: the
 * server's completion facts when the backend sends them, else its last
 * assistant `done` against the user's last view (see completionFacts.ts).
 * Focused node is treated as read (the focused-pane highlight already
 * tells the user "you are looking at this"; flashing unread on it is noise).
 * Digest nodes have their own unread model (see digest.ts) and are excluded.
 */
export function isNodeUnread(
  node: ChatNodeState,
  focusedNodeId: string | null,
): boolean {
  if (node.kind === 'digest') return false;
  if (focusedNodeId !== null && node.nodeId === focusedNodeId) return false;
  return hasUnseenCompletion(node);
}

/**
 * What Recent lists unread, its tab's count: the unread nodes of the person's
 * threads (recentKindOf 'yours', claimed ones included: a live workspace that
 * is not the assistant's, an unarchived thread whose root is a live
 * conversation, and the live branches below their roots), plus one for each
 * job row of its Scheduled section whose newest run is unread. The store
 * also holds nodes no list shows (archived threads, trash, a branch no edge
 * reaches, a job's older runs, Michi's own unclaimed work); counting one
 * would put a number on the badge with nothing to open. A claimed newest run,
 * listed in both places, counts once. `jobRowShown`: the jobs that have a row
 * (jobRowsShownBy; every job while their lists are unknown).
 */
export function selectUnreadTotal(
  projects: readonly Project[],
  nodes: Record<string, ChatNodeState>,
  focusedNodeId: string | null,
  jobRowShown: JobRowShown = EVERY_JOB_ROW,
): number {
  let count = 0;
  for (const project of projects) {
    if (project.deletedAt || project.archivedAt || isSystemWorkspace(project)) continue;
    count += projectUnreadCount(project, nodes, focusedNodeId, buildBranchChildrenOf(project.edges));
  }
  return count + jobRowsUnread(projects, nodes, focusedNodeId, null, jobRowShown);
}

/** The job rows selectUnreadTotal counts: each shown job whose newest run, not one of the person's threads, is unread. */
function jobRowsUnread(
  projects: readonly Project[],
  nodes: Record<string, ChatNodeState>,
  focusedNodeId: string | null,
  candidates: ReadonlySet<string> | null,
  jobRowShown: JobRowShown,
): number {
  let count = 0;
  for (const { jobId, tree, project } of newestJobRuns(projects, nodes).values()) {
    if (recentKindOf(nodes[tree.rootNodeId]) === 'yours' || !jobRowShown(jobId)) continue;
    if (treeHasUnreadAmong(tree, project.edges, nodes, focusedNodeId, candidates, cachedBranchChildrenOf(project.edges))) count++;
  }
  return count;
}

/**
 * Visits the person's threads' unread nodes in one workspace the lists show:
 * the one walk behind Recent's count (projectUnreadCount) and Home's "Since
 * you left" (state/home/homeNow.ts), so the two never disagree on what unread is.
 */
export function visitProjectUnread(
  project: Pick<Project, 'trees'>,
  nodes: Record<string, ChatNodeState>,
  focusedNodeId: string | null,
  childrenOf: ReadonlyMap<string, readonly string[]>,
  visit: (node: ChatNodeState, tree: Tree) => void,
): void {
  const seen = new Set<string>();
  for (const tree of project.trees) {
    if (!isSidebarListedThread(tree, nodes[tree.rootNodeId]) || recentKindOf(nodes[tree.rootNodeId]) !== 'yours') continue;
    const stack = [tree.rootNodeId];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const node = nodes[id];
      // A deleted node's subtree leaves the list with it (buildTree's isAlive).
      if (node?.deletedAt) continue;
      if (node && isSidebarConversationNode(node) && isNodeUnread(node, focusedNodeId)) visit(node, tree);
      for (const child of childrenOf.get(id) ?? []) stack.push(child);
    }
  }
}

/** The person's threads' unread nodes selectUnreadTotal counts in one workspace it lists. */
function projectUnreadCount(
  project: Pick<Project, 'trees'>,
  nodes: Record<string, ChatNodeState>,
  focusedNodeId: string | null,
  childrenOf: ReadonlyMap<string, readonly string[]>,
): number {
  let count = 0;
  visitProjectUnread(project, nodes, focusedNodeId, childrenOf, () => { count++; });
  return count;
}

/**
 * A node every unread check above can find unread for some focus: a
 * visible conversation, not a digest, with an unseen completion. Trashed
 * ones too (a thread's own root counts in treeHasUnread). The node status
 * index keeps these, so a workspace holding none of them skips the walk.
 */
export function isUnreadCandidate(node: ChatNodeState): boolean {
  return node.kind !== 'digest' && isVisibleConversationNode(node) && hasUnseenCompletion(node);
}

/**
 * Whether a walk of `project`'s threads can meet one of the `candidates`
 * (isUnreadCandidate): one is a thread root or a branch edge's target. The
 * walks visit nothing else, so false means none of them finds an unread node.
 */
function mayHaveUnread(
  project: { trees: readonly Pick<Tree, 'rootNodeId'>[]; edges: readonly ProjectEdge[] },
  candidates: ReadonlySet<string>,
): boolean {
  if (candidates.size === 0) return false;
  for (const tree of project.trees) if (candidates.has(tree.rootNodeId)) return true;
  const targets = cachedBranchTargetsOf(project.edges);
  for (const id of candidates) if (targets.has(id)) return true;
  return false;
}

/**
 * {@link selectUnreadTotal}, skipping the workspaces that hold no unread
 * candidate. `candidates` is the node status index's set (null: no index,
 * count every workspace).
 */
export function countUnread(
  projects: readonly Project[],
  nodes: Record<string, ChatNodeState>,
  focusedNodeId: string | null,
  candidates: ReadonlySet<string> | null,
  jobRowShown: JobRowShown = EVERY_JOB_ROW,
): number {
  if (!candidates) return selectUnreadTotal(projects, nodes, focusedNodeId, jobRowShown);
  if (candidates.size === 0) return 0;
  let count = 0;
  for (const project of projects) {
    if (project.deletedAt || project.archivedAt || isSystemWorkspace(project)) continue;
    if (!mayHaveUnread(project, candidates)) continue;
    count += projectUnreadCount(project, nodes, focusedNodeId, cachedBranchChildrenOf(project.edges));
  }
  return count + jobRowsUnread(projects, nodes, focusedNodeId, candidates, jobRowShown);
}

/** {@link workspaceHasUnread}, false without a walk when `project` holds none of the `candidates` (null: walk). */
export function workspaceHasUnreadAmong(
  project: Project,
  nodes: Record<string, ChatNodeState>,
  focusedNodeId: string | null,
  candidates: ReadonlySet<string> | null,
  childrenOf?: ReadonlyMap<string, readonly string[]>,
): boolean {
  if (candidates && !mayHaveUnread(project, candidates)) return false;
  return workspaceHasUnread(project, nodes, focusedNodeId, childrenOf);
}

/** {@link treeHasUnread}, false without a walk when the thread can reach none of the `candidates` (null: walk). */
export function treeHasUnreadAmong(
  tree: Pick<Tree, 'rootNodeId'>,
  edges: readonly ProjectEdge[],
  nodes: Record<string, ChatNodeState>,
  focusedNodeId: string | null,
  candidates: ReadonlySet<string> | null,
  childrenOf?: ReadonlyMap<string, readonly string[]>,
): boolean {
  if (candidates && !mayHaveUnread({ trees: [tree], edges }, candidates)) return false;
  return treeHasUnread(tree, edges, nodes, focusedNodeId, childrenOf);
}

/** Equal node status maps (selectProjectNodeStatuses' output): same ids, same statuses. */
export function nodeStatusesEqual(
  a: Readonly<Record<string, ChatNodeState['status']>>,
  b: Readonly<Record<string, ChatNodeState['status']>>,
): boolean {
  if (a === b) return true;
  const ak = Object.keys(a);
  if (ak.length !== Object.keys(b).length) return false;
  for (const id of ak) if (a[id] !== b[id]) return false;
  return true;
}

/**
 * Statuses needed by one workspace row's open/streaming indicators. Idle and
 * foreign-workspace nodes are omitted because callers already default a
 * missing entry to idle.
 */
export function selectProjectNodeStatuses(
  chatIds: readonly string[],
  nodes: Readonly<Record<string, Pick<ChatNodeState, 'status' | 'pageId' | 'maintenanceJobId' | 'scheduledOnlyJobId'> | undefined>>,
): Record<string, ChatNodeState['status']> {
  const statuses: Record<string, ChatNodeState['status']> = {};
  for (const id of chatIds) {
    const status = nodes[id]?.status;
    if (status && status !== 'idle' && isVisibleConversationNode(nodes[id])) statuses[id] = status;
  }
  return statuses;
}

/**
 * True iff any node in the subtree rooted at `tree.rootNodeId` (traversed via
 * branch edges) is unread. Mirrors the pattern used by `subtreeOpenState`.
 *
 * When multiple trees share the same `edges`, pass a pre-built `childrenOf`
 * map (from `buildBranchChildrenOf`) to avoid rebuilding the adjacency table
 * on each call.
 */
export function treeHasUnread(
  tree: Pick<Tree, 'rootNodeId'>,
  edges: readonly ProjectEdge[],
  nodes: Record<string, ChatNodeState>,
  focusedNodeId: string | null,
  childrenOf?: ReadonlyMap<string, readonly string[]>,
): boolean {
  const root = nodes[tree.rootNodeId];
  if (root && isSidebarConversationNode(root) && isNodeUnread(root, focusedNodeId)) return true;
  // Use the shared map when provided; otherwise build one locally.
  const children: ReadonlyMap<string, readonly string[]> =
    childrenOf ?? buildBranchChildrenOf(edges);
  const stack = [...(children.get(tree.rootNodeId) ?? [])];
  const seen = new Set<string>([tree.rootNodeId]);
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = nodes[id];
    // Deleted branches are in the trash, not under the thread (buildTree's isAlive).
    if (node?.deletedAt) continue;
    if (node && isSidebarConversationNode(node) && isNodeUnread(node, focusedNodeId)) return true;
    for (const child of children.get(id) ?? []) stack.push(child);
  }
  return false;
}

/**
 * True iff a listed thread of `project` has an unread node: the threads and
 * branches selectUnreadTotal counts. A collapsed workspace's ring must lead to
 * a row with a dot; an archived or trashed thread has none. Pass the
 * workspace's `childrenOf` (from `buildBranchChildrenOf`) when it has one.
 */
export function workspaceHasUnread(
  project: Project,
  nodes: Record<string, ChatNodeState>,
  focusedNodeId: string | null,
  childrenOf?: ReadonlyMap<string, readonly string[]>,
): boolean {
  const children = childrenOf ?? buildBranchChildrenOf(project.edges);
  return project.trees.some((tree) => isSidebarListedThread(tree, nodes[tree.rootNodeId])
    && treeHasUnread(tree, project.edges, nodes, focusedNodeId, children));
}
