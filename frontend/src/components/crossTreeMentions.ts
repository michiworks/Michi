import type { ChatNodeState, Project } from '../state/chatTypes';
import { chatLabel } from '../state/chatStore';
import { findTreeIdForNode } from '../state/tree';
import { isSidebarConversationNode } from '../state/conversationVisibility';
import { hasMentionableContent, type CrossTreeGroup } from './mentionItems';

/**
 * Collect @-mentionable nodes from threads OTHER than `excludeTreeId`, grouped
 * by thread and ordered by the thread's `lastActiveAt` descending. Archived
 * threads, deleted nodes, non-chat nodes, empty nodes, page helpers, Meta
 * agent maintenance runs and Bots' conversations are skipped. All of them are
 * returned: the menu caps what it lists once it has matched what was typed
 * (buildAtMentionItems), so typing also finds an old thread.
 *
 * Pass `excludeTreeId: null` to include every thread — the Home composer has
 * no current thread, so every conversation in the workspace is "cross-tree".
 */
export function collectCrossTreeGroups(
  nodesMap: Record<string, ChatNodeState>,
  project: Project,
  excludeTreeId: string | null,
): CrossTreeGroup[] {
  const groups: CrossTreeGroup[] = [];
  const otherTrees = project.trees
    .filter((t) => t.id !== excludeTreeId && !t.archivedAt)
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt);
  // One pass over the workspace's nodes, bucketed by thread in chatIds order.
  // Every node's state is read fresh from nodesMap on each call.
  const byTree = new Map<string, ChatNodeState[]>();
  for (const nid of project.chatIds) {
    const nd = nodesMap[nid];
    if (!nd || nd.deletedAt || nd.kind !== 'chat' || !isSidebarConversationNode(nd)) continue;
    if (!hasMentionableContent(nd)) continue;
    const treeId = findTreeIdForNode(nid, project);
    if (!treeId) continue;
    const bucket = byTree.get(treeId);
    if (bucket) bucket.push(nd);
    else byTree.set(treeId, [nd]);
  }
  for (const tree of otherTrees) {
    const treeNodes = byTree.get(tree.id) ?? [];
    if (treeNodes.length > 0) {
      const rootNode = nodesMap[tree.rootNodeId];
      const treeTitle = tree.name || rootNode?.title || chatLabel(rootNode) || `Thread ${tree.id.slice(0, 6)}`;
      groups.push({ treeTitle, nodes: treeNodes });
    }
  }
  return groups;
}
