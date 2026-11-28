import type { ChatNodeState, Project } from '../chatTypes';
import { isListedThread } from '../conversationVisibility';

type UseNode = Pick<ChatNodeState, 'deletedAt' | 'pageId' | 'maintenanceJobId' | 'scheduledOnlyJobId' | 'viewedAt'>;
type UseProject = Pick<Project, 'id' | 'createdAt' | 'trees' | 'chatIds'>;

/**
 * When the user last used a workspace: the newest activity in a thread its
 * lists show, the last time they looked at one of its conversations, or its
 * creation. Maintenance and Scheduled-only runs happen without them and do
 * not count.
 */
export function workspaceLastUsedAt(project: UseProject, nodes: Readonly<Record<string, UseNode | undefined>>): number {
  let latest = project.createdAt ?? 0;
  for (const tree of project.trees ?? []) {
    if (isListedThread(tree, nodes[tree.rootNodeId])) latest = Math.max(latest, tree.lastActiveAt ?? 0);
  }
  for (const id of project.chatIds ?? []) {
    const node = nodes[id];
    if (node && !node.deletedAt) latest = Math.max(latest, node.viewedAt ?? 0);
  }
  return latest;
}

/** The workspace chip's order: the active workspace, then the rest most recently used first. */
export function workspacesByRecentUse<P extends UseProject>(
  projects: readonly P[],
  nodes: Readonly<Record<string, UseNode | undefined>>,
  activeId: string | null,
): P[] {
  const usedAt = new Map(projects.map((p) => [p.id, p.id === activeId ? Infinity : workspaceLastUsedAt(p, nodes)]));
  return [...projects].sort((a, b) => usedAt.get(b.id)! - usedAt.get(a.id)!);
}
