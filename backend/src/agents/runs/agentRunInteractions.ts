import { isDelegatedSubagentRun, type AgentInteractionKind, type JsonValue } from 'michi-shared';
import type { AgentRunRepositoryPort } from './ports';
import type { RuntimePermissionDecision } from '../types';
import type { AgentRunEventBus } from './agentRunEventBus';

/** The decision an answer to a pending permission names; null for any other text. */
export function permissionAnswer(text: string): Exclude<RuntimePermissionDecision, 'ask'> | null {
  const normalized = text.trim().toLowerCase();
  if (normalized === 'allow_always') return 'allow_always';
  if (['allow', 'approve', 'allow_once', 'yes'].includes(normalized)) return 'allow_once';
  if (['deny', 'reject', 'no'].includes(normalized)) return 'deny';
  return null;
}

export function backendPermissionDenial(reason: string): JsonValue {
  return { version: 1, text: 'deny', decision: 'deny', reason, answeredBy: { kind: 'backend' } };
}

export class AgentRunInteractions {
  constructor(private readonly repository: AgentRunRepositoryPort, private readonly events: AgentRunEventBus) {}

  request(ownerUserId: string, runId: string, attemptId: string | null,
    kind: AgentInteractionKind, request: JsonValue, operationId: string, leaseToken: string | null) {
    const run = this.repository.getRun(ownerUserId, runId);
    if (!run || (kind === 'permission' && isDelegatedSubagentRun(run))) return null;
    // Older executors tagged some permission requests for review by the parent. A manual Run
    // or workflow step that needs a decision uses its ordinary user interaction.
    if (kind === 'permission' && request && typeof request === 'object' && !Array.isArray(request)) {
      const approval = request.approval;
      if (approval && typeof approval === 'object' && !Array.isArray(approval) && approval.approver === 'parent') {
        const { parentDeadline: _deadline, ...rest } = approval;
        request = { ...request, approval: { ...rest, approver: 'user' } };
      }
    }
    const event = this.repository.requestWaitingInteraction(ownerUserId, runId, attemptId, kind, request, operationId, leaseToken);
    if (!event) return null;
    this.events.publishCommitted(event);
    const payload = event.payload;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || typeof payload.interactionId !== 'string') return null;
    return this.repository.getInteraction(ownerUserId, payload.interactionId);
  }

  resolve(ownerUserId: string, runId: string, interactionId: string, attemptId: string, leaseToken: string,
    response: JsonValue, operationId: string) {
    const result = this.repository.resolveWaitingInteraction(ownerUserId, runId, interactionId, attemptId,
      leaseToken, response, operationId);
    if (!result) return null;
    this.events.publishCommitted(result.event);
    return result.interaction;
  }
}
