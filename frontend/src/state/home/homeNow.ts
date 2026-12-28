import { firstSentence } from 'michi-shared';
import type { ChatNodeState, Project, Tree } from '../chatTypes';
import { isSystemWorkspace } from '../assistant/systemWorkspace';
import { cachedBranchChildrenOf } from '../branchChildrenCache';
import { recentKindOf } from '../conversationOrigin';
import { isSidebarConversationNode, isSidebarListedThread } from '../conversationVisibility';
import { nodeDisplayTitle, threadDisplayTitle } from '../displayTitle';
import { visitProjectUnread } from '../sidebarSelectors';
import { nodeAwaiting } from '../spaceConversations/liveStatus';

/** A conversation or a branch on Home, under "Since you left" or "Still going": one row that opens it. */
export interface HomeNowRow {
  projectId: string;
  treeId: string;
  nodeId: string;
  title: string;
  /** The first sentence of what its own agent last wrote about it (its newest branch overview entry); null without one. */
  result: string | null;
  /** When it finished, or for a running one when its turn began. */
  at: number;
}

export interface HomeSinceYouLeft {
  /** Every row, newest first. */
  rows: HomeNowRow[];
  /** How many there are: the number beside the heading. */
  total: number;
}

/** Rows Home shows before "N more" opens the rest, and the most "Still going" lists. */
export const HOME_NOW_ROWS = 3;

/** The newest overview entry of one conversation or branch: the last nonblank one, the later of two written at the same time. */
function newestOverview(node: Pick<ChatNodeState, 'branchOverviewEntries'>): string | null {
  const last = (node.branchOverviewEntries ?? []).reduce<{ at: number; text: string } | null>(
    (best, entry) => entry.text.trim() && (!best || entry.at >= best.at) ? entry : best,
    null,
  );
  return last?.text ?? null;
}

const live = (project: Project) => !project.deletedAt && !project.archivedAt && !isSystemWorkspace(project);

function rowOf(project: Project, tree: Tree, node: ChatNodeState, nodes: Record<string, ChatNodeState>, at: number): HomeNowRow {
  const root = nodes[tree.rootNodeId];
  return {
    projectId: project.id,
    treeId: tree.id,
    nodeId: node.nodeId,
    // A thread's root reads by the thread's name; a branch by its own.
    title: node.nodeId === tree.rootNodeId ? threadDisplayTitle(tree, root, 'Untitled') : nodeDisplayTitle(node, 'Untitled'),
    result: firstSentence(newestOverview(node)),
    at,
  };
}

/**
 * "Since you left": the person's conversations and branches that finished and
 * have not been read, newest first. Which rows these are is decided here and
 * nowhere else. Today that is exactly what Recent's tab counts as unread
 * (visitProjectUnread, the walk behind sidebarSelectors' count), less the
 * Scheduled rows that count there and temporary chats, which Home never
 * lists. A change of rule (say, "finished today, read or not") is a change
 * to this function alone.
 */
export function selectHomeSinceYouLeft(
  projects: readonly Project[],
  nodes: Record<string, ChatNodeState>,
  focusedNodeId: string | null,
): HomeSinceYouLeft {
  const rows: HomeNowRow[] = [];
  for (const project of projects) {
    if (!live(project)) continue;
    visitProjectUnread(project, nodes, focusedNodeId, cachedBranchChildrenOf(project.edges), (node, tree) => {
      if (nodes[tree.rootNodeId]?.temporary) return;
      rows.push(rowOf(project, tree, node, nodes, node.lastCompletedAt ?? node.lastAssistantAt ?? 0));
    });
  }
  rows.sort((a, b) => b.at - a.at);
  return { rows, total: rows.length };
}

/**
 * "Still going": the person's conversations and branches with a turn running
 * now, newest first, at most HOME_NOW_ROWS. One that waits on the person is
 * not still going: it is counted in "N need you".
 */
export function selectHomeStillGoing(
  projects: readonly Project[],
  nodes: Record<string, ChatNodeState>,
  waitingNodes: ReadonlySet<string>,
): HomeNowRow[] {
  const rows: HomeNowRow[] = [];
  for (const project of projects) {
    if (!live(project)) continue;
    const childrenOf = cachedBranchChildrenOf(project.edges);
    const seen = new Set<string>();
    for (const tree of project.trees) {
      const root = nodes[tree.rootNodeId];
      if (!isSidebarListedThread(tree, root) || recentKindOf(root) !== 'yours' || root?.temporary) continue;
      const stack = [tree.rootNodeId];
      while (stack.length > 0) {
        const id = stack.pop()!;
        if (seen.has(id)) continue;
        seen.add(id);
        const node = nodes[id];
        if (node?.deletedAt) continue;
        if (node && isSidebarConversationNode(node) && node.status === 'streaming' && !nodeAwaiting(node) && !waitingNodes.has(id)) {
          rows.push(rowOf(project, tree, node, nodes, node.streamingStartedAt ?? 0));
        }
        for (const child of childrenOf.get(id) ?? []) stack.push(child);
      }
    }
  }
  return rows.sort((a, b) => b.at - a.at).slice(0, HOME_NOW_ROWS);
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** When a row finished: "2h ago" today, then "Yesterday", the weekday within a week, and "Nov 3" before. */
export function homeWhen(at: number, now: number): string {
  const day = new Date(now);
  const startOfToday = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  if (at >= startOfToday) {
    const minutes = Math.max(0, Math.floor((now - at) / 60_000));
    if (minutes < 1) return 'Just now';
    return minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`;
  }
  const then = new Date(at);
  if (at >= startOfToday - 86_400_000) return 'Yesterday';
  if (at >= startOfToday - 6 * 86_400_000) return WEEKDAYS[then.getDay()]!;
  return `${MONTHS[then.getMonth()]} ${then.getDate()}`;
}

/** Equal row lists: what a structural selector compares, so Home re-renders only when a row changes. */
export function sameHomeRows(a: readonly HomeNowRow[], b: readonly HomeNowRow[]): boolean {
  return a.length === b.length && a.every((row, i) => {
    const other = b[i];
    return row.nodeId === other.nodeId && row.treeId === other.treeId && row.projectId === other.projectId
      && row.title === other.title && row.result === other.result && row.at === other.at;
  });
}
