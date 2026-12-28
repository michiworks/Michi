import React from 'react';
import type { ChatNodeState } from '../../../state/chatTypes';
import { useNodesSelector } from '../../../state/chatStore';
import { isSidebarConversationNode } from '../../../state/conversationVisibility';
import { useWaitingWorkflowNodeIds } from '../../../state/workflowDomain';
import { useServerQuestionNodeIds } from '../../../state/attention/serverQuestions';
import { useAgentRunParentNodeIds } from '../../../state/agentRunParents';
import { useRunningWorkNodeIds } from '../../../state/runningWork';
import { nodeAwaiting } from '../../../state/spaceConversations/liveStatus';
import type { WorkspaceCardData } from './workspaceList';

// What each workspace is doing now, for the Workspaces page's rows.

/** A workspace's conversations that wait on the user or run right now, by node id. */
export interface WorkspaceLive { waiting: string | null; running: string | null }

const NO_LIVE: WorkspaceLive = { waiting: null, running: null };

/** A conversation's own turn is running: a visibly finished answer whose runtime is still cleaning up is not. */
function turnRunning(node: ChatNodeState): boolean {
  return node.status === 'streaming' && !node.visibleResponseComplete;
}

function newerTurn(nodes: Record<string, ChatNodeState>, current: string | null, candidate: string): string {
  if (!current) return candidate;
  return (nodes[candidate]?.streamingStartedAt ?? 0) > (nodes[current]?.streamingStartedAt ?? 0) ? candidate : current;
}

/** Per workspace, its newest conversation waiting on the user and its newest
 *  one running, from the conversations a person sees here (no page helpers,
 *  maintenance runs or Bots' conversations). `runApprovals`: conversations with a workflow run
 *  waiting on a tool approval (useWaitingWorkflowNodeIds) or an Agent Run
 *  waiting on the person, and `questions`: ones a backend holds a question
 *  open for (useServerQuestionNodeIds), such as a reply whose card waits on
 *  an answer; both wait on the user with no turn running. `background`:
 *  conversations whose work goes on after their turn ended
 *  (useRunningWorkNodeIds), which run as a turn does. */
export function selectWorkspaceLive(
  nodes: Record<string, ChatNodeState>,
  runApprovals?: ReadonlySet<string>,
  questions?: ReadonlySet<string>,
  background?: ReadonlySet<string>,
): Map<string, WorkspaceLive> {
  const live = new Map<string, WorkspaceLive>();
  for (const node of Object.values(nodes)) {
    if (node.deletedAt || !isSidebarConversationNode(node)) continue;
    const waiting = nodeAwaiting(node) !== null || !!runApprovals?.has(node.nodeId) || !!questions?.has(node.nodeId);
    const running = !waiting && (turnRunning(node) || !!background?.has(node.nodeId));
    if (!waiting && !running) continue;
    const entry = live.get(node.projectId) ?? { waiting: null, running: null };
    if (waiting) entry.waiting = newerTurn(nodes, entry.waiting, node.nodeId);
    else entry.running = newerTurn(nodes, entry.running, node.nodeId);
    live.set(node.projectId, entry);
  }
  return live;
}

function sameLive(a: Map<string, WorkspaceLive>, b: Map<string, WorkspaceLive>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [id, entry] of a) {
    const other = b.get(id);
    if (!other || other.waiting !== entry.waiting || other.running !== entry.running) return false;
  }
  return true;
}

/** selectWorkspaceLive, kept current; renders only when a workspace's entry changes. */
export function useWorkspaceLive(): (workspaceId: string) => WorkspaceLive {
  const workflowApprovals = useWaitingWorkflowNodeIds();
  const agentRunsWaiting = useAgentRunParentNodeIds().needsYou;
  const runApprovals = React.useMemo(() => {
    if (agentRunsWaiting.size === 0) return workflowApprovals;
    if (workflowApprovals.size === 0) return agentRunsWaiting;
    return new Set([...workflowApprovals, ...agentRunsWaiting]);
  }, [workflowApprovals, agentRunsWaiting]);
  const questions = useServerQuestionNodeIds();
  const background = useRunningWorkNodeIds();
  const select = React.useCallback(
    (nodes: Record<string, ChatNodeState>) => selectWorkspaceLive(nodes, runApprovals, questions, background),
    [runApprovals, questions, background],
  );
  const live = useNodesSelector(select, sameLive);
  return (id) => live.get(id) ?? NO_LIVE;
}

export type WorkspaceRowState = 'waiting' | 'running' | 'failed' | 'idle';

/** What a row says: waiting on the user wins over running, and both over a last turn that failed. */
export function workspaceRowState(card: WorkspaceCardData, live: WorkspaceLive): WorkspaceRowState {
  if (live.waiting) return 'waiting';
  if (live.running) return 'running';
  return card.failed ? 'failed' : 'idle';
}
