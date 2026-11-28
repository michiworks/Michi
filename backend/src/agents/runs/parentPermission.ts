import type { AgentInteractionKind, AgentRunWaitingReason } from 'michi-shared';

/** Parent-classified permissions in existing databases and workflow steps used the parent_input projection. */
export function matchesRunInteraction(waitingReason: AgentRunWaitingReason | null, kind: AgentInteractionKind): boolean {
  return waitingReason === kind || (kind === 'permission' && waitingReason === 'parent_input');
}
