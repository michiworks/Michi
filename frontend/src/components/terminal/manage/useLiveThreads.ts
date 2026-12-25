import { useCallback, useMemo } from 'react';
import { cachedBranchChildrenOf } from '../../../state/branchChildrenCache';
import { useStructuralSelector } from '../../../state/chatStore';
import type { ChatNodeState, Project } from '../../../state/chatTypes';
import { isListedThread, isVisibleConversationNode } from '../../../state/conversationVisibility';
import { useWaitingOnYouNodeIds } from '../../../state/attention/waitingNodes';
import { useRunningWorkNodeIds } from '../../../state/runningWork';
import { nodeAttention, nodeOpenState, subtreeAttention, subtreeOpenState } from '../../../state/sidebarSelectors';

export type ThreadLiveState = 'waiting' | 'running';

const NO_PANES: readonly string[] = [];

/**
 * The threads of `project` that wait on the user or run right now, by tree id,
 * as the sidebar's rows say it: its own per-node rules (nodeAttention,
 * nodeOpenState) over each thread and its branches, a Bot's included, which this
 * page lists too. Waiting wins.
 * @testonly exported for tests; the page uses useLiveThreads.
 */
export function selectLiveThreads(
  project: Pick<Project, 'trees' | 'edges'>,
  nodes: Record<string, ChatNodeState>,
  questions: ReadonlySet<string>,
  workRunning: ReadonlySet<string>,
): Map<string, ThreadLiveState> {
  const live = new Map<string, ThreadLiveState>();
  const childrenOf = cachedBranchChildrenOf(project.edges);
  const isAlive = (id: string) => !!nodes[id] && !nodes[id].deletedAt && isVisibleConversationNode(nodes[id]);
  const now = Date.now();
  for (const tree of project.trees) {
    const root = tree.rootNodeId;
    if (tree.archivedAt || !isListedThread(tree, nodes[root])) continue;
    if (subtreeAttention(root, project.edges, isAlive, (id) => nodeAttention(id, nodes[id], null, now, questions), childrenOf) === 'waiting') {
      live.set(tree.id, 'waiting');
    } else if (subtreeOpenState(root, project.edges, isAlive,
      (id) => nodeOpenState(id, NO_PANES, null, nodes[id]?.status, workRunning.has(id)), childrenOf) === 'streaming') {
      live.set(tree.id, 'running');
    }
  }
  return live;
}

const NO_PROJECT: Pick<Project, 'trees' | 'edges'> = { trees: [], edges: [] };

/** selectLiveThreads kept current: renders only when a thread's state changes. */
export function useLiveThreads(project: Project | null): ReadonlyMap<string, ThreadLiveState> {
  const questions = useWaitingOnYouNodeIds();
  const workRunning = useRunningWorkNodeIds();
  const source = project ?? NO_PROJECT;
  const key = useStructuralSelector(useCallback(
    (nodes: Record<string, ChatNodeState>) => JSON.stringify([...selectLiveThreads(source, nodes, questions, workRunning)]),
    [source, questions, workRunning],
  ));
  return useMemo(() => new Map(JSON.parse(key) as Array<[string, ThreadLiveState]>), [key]);
}
