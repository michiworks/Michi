import { createHash } from 'node:crypto';
import type { ParentInvocationAnchorV1 } from 'michi-shared';
import type { AgentRunToolSessionBinding } from 'michi-runtime/internal/contract/tools';
import { LOCAL_AGENT_OWNER_ID } from '../services/agentOwner';
import { hostOwner } from './ownerMapping';

export type AgentRunCaller =
  | {
      kind: 'conversation';
      ownerUserId: string;
      workspaceId: string;
      parentNodeId: string;
      runtimeSessionId?: string | null;
    }
  | {
      kind: 'agent_run';
      ownerUserId: string;
      workspaceId: string;
      parentRunId: string;
      parentAttemptId: string;
    };

/**
 * Who a runtime session's Agent tools act for: the Run Attempt its owner
 * stands for, or its conversation (the bound node, else the owner's). Null
 * without a Workspace. Throws, like hostOwner, for a headless owner that
 * names no Run.
 */
export function agentRunToolsBindingFor(binding: AgentRunToolSessionBinding): AgentRunCaller | null {
  if (!binding.workspaceId) return null;
  const ownerUserId = binding.ownerUserId ?? LOCAL_AGENT_OWNER_ID;
  const owner = hostOwner(binding.owner);
  if (owner.kind === 'agent_run') {
    return {
      kind: 'agent_run',
      ownerUserId,
      workspaceId: binding.workspaceId,
      parentRunId: owner.runId,
      parentAttemptId: owner.attemptId,
    };
  }
  return {
    kind: 'conversation',
    ownerUserId,
    workspaceId: binding.workspaceId,
    parentNodeId: binding.nodeId ?? owner.nodeId,
    runtimeSessionId: binding.sessionId,
  };
}

export interface ActiveTurnAnchor {
  turnId: string;
  messageId: string;
  toolCallId: string | null;
}

/** T16 binds this port to ChatHub/ChatManager. T13 deliberately keeps the
 * runtime-session-to-durable-message lookup outside the generic tool bridge. */
export interface ActiveTurnResolver {
  resolve(input: {
    ownerUserId: string;
    workspaceId: string;
    parentNodeId: string;
    runtimeSessionId: string | null;
    runtimeToolCallId: string | null;
  }): Promise<ActiveTurnAnchor | null> | ActiveTurnAnchor | null;
}

/** Runtimes without a tool-call id can retry using the same durable anchor and normalized payload. */
export function agentToolOperationId(anchor: ParentInvocationAnchorV1, seed: unknown): string {
  const digest = createHash('sha256').update(JSON.stringify({
    anchor,
    parentAttemptId: anchor.parentAttemptId,
    seed,
  })).digest('hex').slice(0, 32);
  return `agent-tool-${digest}`;
}
