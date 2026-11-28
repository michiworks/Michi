import {
  AgentRunStatus,
  AgentRunWaitingReason,
  isValidAgentRunTransition,
} from 'michi-shared';

export { isAgentRunTerminal as isTerminalRunStatus } from 'michi-shared';

export function assertAgentRunTransition(from: AgentRunStatus, to: AgentRunStatus): void {
  if (!isValidAgentRunTransition(from, to)) {
    throw new Error(`invalid Agent Run transition: ${from} -> ${to}`);
  }
}

export function assertWaitingProjection(
  status: AgentRunStatus,
  waitingReason: AgentRunWaitingReason | null,
): void {
  if ((status === AgentRunStatus.Waiting) !== (waitingReason !== null)) {
    throw new Error('waitingReason must be set exactly while a Run is waiting');
  }
}
