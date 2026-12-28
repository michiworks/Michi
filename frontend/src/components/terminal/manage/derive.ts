import type { ChatNodeState, Project } from '../../../state/chatTypes';
import { isListedThread, isVisibleConversationNode } from '../../../state/conversationVisibility';
import { liveDigestSources, visibleDigestMarkdown } from '../../../state/digest';
import { sortTrees } from '../../../state/sidebarSelectors';
import { cachedBranchChildrenOf } from '../../../state/branchChildrenCache';

export type TreeRow =
  | { kind: 'label'; treeId: string; title: string; lastActiveAt: number }
  | { kind: 'root'; treeId: string; nodeId: string; node: ChatNodeState; branchCount: number; pinned: boolean }
  | { kind: 'branch'; treeId: string; nodeId: string; node: ChatNodeState; isLast: boolean }
  | { kind: 'overflow'; treeId: string; rootNodeId: string; count: number };

export interface DigestSummary {
  nodeId: string;
  title: string;
  excerpt: string;
  sourceCount: number;
  updatedAt: number;
}

const EXCERPT_LEN = 200;

/** A chat the user has, not a page helper or a Meta agent maintenance run. */
function isLiveChatNode(node: ChatNodeState | undefined): node is ChatNodeState {
  return !!node && node.kind === 'chat' && !node.deletedAt && isVisibleConversationNode(node);
}

export function deriveTreeRows(
  project: Project,
  nodes: Record<string, ChatNodeState>,
  filter: string,
): TreeRow[] {
  if (project.trees.length === 0) return [];

  const childrenOf = cachedBranchChildrenOf(project.edges);

  const norm = filter.trim().toLowerCase();
  const rows: TreeRow[] = [];

  for (const tree of sortTrees(project.trees, null)) {
    const rootNode = nodes[tree.rootNodeId];
    if (!rootNode || !isListedThread(tree, rootNode)) continue;

    const directBranchIds = (childrenOf.get(tree.rootNodeId) ?? []).filter((id) => isLiveChatNode(nodes[id]));

    let deeperCount = 0;
    for (const branchId of directBranchIds) {
      const grandKids = childrenOf.get(branchId) ?? [];
      for (const gid of grandKids) {
        if (isLiveChatNode(nodes[gid])) deeperCount += 1;
      }
    }
    if (norm) {
      const titles: string[] = [tree.name ?? '', rootNode.title ?? ''];
      for (const id of directBranchIds) titles.push(nodes[id]?.title ?? '');
      const matched = titles.some((t) => t.toLowerCase().includes(norm));
      if (!matched) continue;
    }

    rows.push({
      kind: 'label',
      treeId: tree.id,
      title: (tree.name?.trim() || rootNode.title || 'Untitled') as string,
      lastActiveAt: tree.lastActiveAt,
    });
    rows.push({
      kind: 'root',
      treeId: tree.id,
      nodeId: rootNode.nodeId,
      node: rootNode,
      branchCount: directBranchIds.length,
      pinned: !!tree.pinnedAt,
    });
    directBranchIds.forEach((id, idx) => {
      const n = nodes[id]!;
      rows.push({
        kind: 'branch',
        treeId: tree.id,
        nodeId: id,
        node: n,
        isLast: idx === directBranchIds.length - 1,
      });
    });
    if (deeperCount > 0) {
      rows.push({
        kind: 'overflow',
        treeId: tree.id,
        rootNodeId: rootNode.nodeId,
        count: deeperCount,
      });
    }
  }
  return rows;
}

export function deriveArchivedTreeRows(
  project: Project,
  nodes: Record<string, ChatNodeState>,
  filter: string,
): TreeRow[] {
  if (project.trees.length === 0) return [];

  const norm = filter.trim().toLowerCase();
  const rows: TreeRow[] = [];

  const archivedTrees = [...project.trees]
    .filter((t) => !!t.archivedAt)
    .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));

  for (const tree of archivedTrees) {
    const rootNode = nodes[tree.rootNodeId];
    if (!rootNode || rootNode.deletedAt || !isVisibleConversationNode(rootNode)) continue;

    if (norm) {
      const title = (tree.name?.trim() || rootNode.title || '').toLowerCase();
      if (!title.includes(norm)) continue;
    }

    rows.push({
      kind: 'label',
      treeId: tree.id,
      title: (tree.name?.trim() || rootNode.title || 'Untitled') as string,
      lastActiveAt: tree.lastActiveAt,
    });
    rows.push({
      kind: 'root',
      treeId: tree.id,
      nodeId: rootNode.nodeId,
      node: rootNode,
      branchCount: 0,
      pinned: false,
    });
  }
  return rows;
}

export function deriveDigests(
  project: Project,
  nodes: Record<string, ChatNodeState>,
): DigestSummary[] {
  const out: DigestSummary[] = [];
  for (const id of project.chatIds) {
    const node = nodes[id];
    if (!node || node.deletedAt) continue;
    if (node.kind !== 'digest') continue;
    const digest = node.digest;
    const content = visibleDigestMarkdown(digest?.content ?? '');
    const excerpt = content.replace(/\s+/g, ' ').slice(0, EXCERPT_LEN);
    out.push({
      nodeId: id,
      title: node.title?.trim() || 'Untitled digest',
      excerpt,
      sourceCount: digest ? liveDigestSources(digest, project, nodes).length : 0,
      updatedAt: digest?.generatedAt ?? 0,
    });
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt);
  return out;
}

/** One thread of the list: its row, its branches and how many lie deeper. */
export interface ThreadGroup {
  treeId: string;
  nodeId: string;
  title: string;
  lastActiveAt: number;
  pinned: boolean;
  branches: Extract<TreeRow, { kind: 'branch' }>[];
  deeper: number;
}

export function groupTreeRows(rows: readonly TreeRow[]): ThreadGroup[] {
  const groups: ThreadGroup[] = [];
  // Each thread's rows follow each other: its label, its root, then its branches.
  let label: Extract<TreeRow, { kind: 'label' }> | undefined;
  for (const row of rows) {
    const current = groups[groups.length - 1];
    if (row.kind === 'label') label = row;
    else if (row.kind === 'root') {
      groups.push({
        treeId: row.treeId, nodeId: row.nodeId, title: label?.title ?? 'Untitled', lastActiveAt: label?.lastActiveAt ?? 0,
        pinned: row.pinned, branches: [], deeper: 0,
      });
    } else if (row.kind === 'branch') current?.branches.push(row);
    else if (current) current.deeper = row.count;
  }
  return groups;
}

export type ThreadBucket = 'Pinned' | 'Today' | 'Yesterday' | 'Earlier';

/** The heading a thread stands under, by the local day it was last active (as Recent's buckets). */
export function threadBucket(group: Pick<ThreadGroup, 'pinned' | 'lastActiveAt'>, now = Date.now()): ThreadBucket {
  if (group.pinned) return 'Pinned';
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  if (group.lastActiveAt >= day.getTime()) return 'Today';
  day.setDate(day.getDate() - 1);
  return group.lastActiveAt >= day.getTime() ? 'Yesterday' : 'Earlier';
}
