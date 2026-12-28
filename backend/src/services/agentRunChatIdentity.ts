import { agentRunOfChat } from 'michi-shared';

/** Backend-owned identity for the one chat turn that observes an Agent Run. */
export const AGENT_RUN_CHAT_PREFIX = 'agent-run-chat:';
export const agentRunChatTurnId = (nodeId: string): string => `${AGENT_RUN_CHAT_PREFIX}${nodeId}`;
export const isAgentRunChatTurn = (turnId: string): boolean => turnId.startsWith(AGENT_RUN_CHAT_PREFIX);
export const isAgentRunChatNode = (node: { origin_job_id?: string | null } | null | undefined): boolean =>
  agentRunOfChat(node?.origin_job_id) !== undefined;
export const AGENT_RUN_CHAT_RESTARTED = 'This Run view closed when Michi restarted. Check Background work for the Run’s current status.';
