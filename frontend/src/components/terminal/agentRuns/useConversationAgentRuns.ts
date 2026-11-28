import { useCallback, useEffect } from 'react';
import type { ChatNodeState } from '../../../state/chatTypes';
import { useOptionalAgentDomain } from '../../../state/agentDomain';
import { backendConnectionIdForWorkspace } from '../../../config/backendConnections';
import { serverEntityId } from '../../../config/backendIdentity';
import { agentRunIdentityOfSession, selectConversationAgentRuns, type ConversationAgentRun } from './agentRunSubagent';

const NONE: readonly ConversationAgentRun[] = [];

/** One feed for the selected workspace, even when a route change unmounts its Dashboard. */
export function WorkspaceAgentRunSubscription({ workspaceId }: { workspaceId: string }) {
  const subscribe = useOptionalAgentDomain()?.subscribeWorkspace;
  useEffect(() => subscribe?.(workspaceId), [subscribe, workspaceId]);
  return null;
}

/** Backfill just the Runs listed on screen when the workspace snapshot lacks their history. */
export function LoadAgentRunHistory({ sessionId }: { sessionId: string }) {
  const reconcile = useOptionalAgentDomain()?.reconcileRun;
  useEffect(() => {
    const identity = agentRunIdentityOfSession(sessionId);
    if (identity && reconcile) void reconcile(identity).catch(() => undefined);
  }, [sessionId, reconcile]);
  return null;
}

/**
 * A conversation's Agent Runs as its subagents, for the Background work
 * drawer and the top-bar button: a new function only when the Runs or their
 * events change, so selectors that take it skip stream chunks.
 */
export function useConversationAgentRunsLookup(): (node: ChatNodeState) => readonly ConversationAgentRun[] {
  const domain = useOptionalAgentDomain();
  const runs = domain?.state.runs;
  const events = domain?.state.eventsByRun;
  const interactions = domain?.state.interactionsByRun;
  return useCallback((node: ChatNodeState) => {
    if (!runs) return NONE;
    const connectionId = backendConnectionIdForWorkspace(node.projectId);
    const workspaceId = serverEntityId(node.projectId, connectionId);
    return selectConversationAgentRuns(runs, events, node.nodeId, connectionId, interactions)
      .filter(({ run: { value } }) => value.workspaceId === node.projectId || value.workspaceId === workspaceId);
  }, [runs, events, interactions]);
}
