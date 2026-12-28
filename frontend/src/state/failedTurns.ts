import type { ChatNodeState, Project } from './chatTypes';
import { isSidebarConversationNode, isSidebarListedThread } from './conversationVisibility';
import { nodeAttention, sortLiveProjects } from './sidebarSelectors';
import { threadTitle } from './spaceConversations/liveStatus';
import { findTreeIdForNode } from './tree';
import { turnErrorAction } from './turnErrorRecovery';

/** A conversation whose last turn failed and can be sent again as it is. */
export interface FailedTurn {
  /** One per failure: a retry that fails again is a new one. */
  key: string;
  nodeId: string;
  workspaceId: string;
  workspaceName: string;
  title: string;
  failedAt: number;
}

/**
 * The conversations the Failed notice offers to retry, newest failure first:
 * the failures you have not looked at since (nodeAttention's 'failed'), in the
 * threads the sidebar lists, across every workspace. Only those whose own
 * button is Retry. A turn a restart or expired credentials cut short is the
 * Interrupted notice's, one Michi continues by itself has not failed yet, one
 * with an unknown outcome is checked first in its chat, a refused one (403)
 * fails again as it is, and a multi-model branch is retried by its plan. After
 * a reload only the error's text is left (persistedErrorState), so a 403 is a
 * plain failure here as it is in its chat.
 */
export function selectFailedTurns(
  projects: readonly Project[],
  nodes: Readonly<Record<string, ChatNodeState>>,
  focusedNodeId: string | null,
  now: number = Date.now(),
): FailedTurn[] {
  const failed = Object.values(nodes).filter((node) => node.status === 'error' && !node.deletedAt
    && !node.multiModelRunId && node.errorKind !== 'provider_forbidden'
    && turnErrorAction(node.errorKind) === 'rerun-prompt'
    && isSidebarConversationNode(node)
    && nodeAttention(node.nodeId, node, focusedNodeId, now) === 'failed');
  if (failed.length === 0) return [];
  const live = new Map(sortLiveProjects(projects, []).map((project) => [project.id, project]));
  return failed.flatMap((node): FailedTurn[] => {
    const project = live.get(node.projectId);
    const treeId = project && findTreeIdForNode(node.nodeId, project);
    const tree = treeId ? project.trees.find((item) => item.id === treeId) : undefined;
    if (!project || !tree || !isSidebarListedThread(tree, nodes[tree.rootNodeId])) return [];
    const failedAt = node.errorCompletedAt!;
    return [{
      key: `${node.nodeId}:${node.errorTurnId ?? failedAt}`,
      nodeId: node.nodeId, workspaceId: project.id, workspaceName: project.name, title: threadTitle(node), failedAt,
    }];
  }).sort((a, b) => b.failedAt - a.failedAt);
}

export function failedTurnsEqual(a: readonly FailedTurn[], b: readonly FailedTurn[]): boolean {
  return a.length === b.length && a.every((item, i) => item.key === b[i].key && item.title === b[i].title
    && item.workspaceId === b[i].workspaceId && item.workspaceName === b[i].workspaceName);
}
