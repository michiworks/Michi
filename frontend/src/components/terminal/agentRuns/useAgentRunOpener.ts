import { useCallback, useRef } from 'react';
import { useOptionalAgentDomain } from '../../../state/agentDomain';
import type { AgentResourceIdentity } from '../../../state/agentIdentity';
import { useOptionalChatActions } from '../../../state/chatStore';
import { openBackgroundWork } from '../backgroundWork/backgroundWorkEvents';
import { agentRunConversationId, agentRunSessionId } from './agentRunSubagent';

/**
 * Opens a Run where it shows: its conversation, with the Background work
 * drawer on it as that conversation's subagent. A Run with no conversation
 * this window has loaded opens nothing.
 */
export function useAgentRunOpener(): (identity: AgentResourceIdentity, workspaceId: string) => void {
  const chat = useOptionalChatActions();
  const runs = useOptionalAgentDomain()?.state.runs;
  const runsRef = useRef(runs);
  runsRef.current = runs;
  return useCallback((identity: AgentResourceIdentity, workspaceId: string) => {
    const nodeId = runsRef.current ? agentRunConversationId(identity, runsRef.current) : null;
    if (!nodeId || !chat) return;
    if (!chat.revealNode(nodeId, { workspaceId })) return;
    // After the reveal commits, so the drawer opens over the conversation it shows.
    setTimeout(() => openBackgroundWork({ nodeId, focus: { kind: 'subagent', sessionId: agentRunSessionId(identity) } }), 0);
  }, [chat]);
}
