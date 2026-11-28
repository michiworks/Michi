import type { ChatNodeState } from '../../state/chatTypes';
import { turnErrorAction } from '../../state/turnErrorRecovery';
import type { InterruptedTurn } from '../../services/api/interruptedTurns';

/** One reminder per backend turn. */
export function interruptedTurnKey(item: Pick<InterruptedTurn, 'backendConnectionId' | 'turnId'>): string {
  return `${item.backendConnectionId}:${item.turnId}`;
}

/**
 * Where a listed turn stands in this window's store. `ready`: the node shows
 * this turn's interruption, so Resume can carry it on. `moved-on`: it runs
 * again or failed in a newer turn. `unknown`: not loaded (yet), or loaded
 * without its receipt.
 */
export function interruptedTurnState(
  node: Pick<ChatNodeState, 'status' | 'errorKind' | 'errorTurnId'> | undefined,
  turnId: string,
): 'ready' | 'moved-on' | 'unknown' {
  if (!node) return 'unknown';
  if (node.status === 'streaming') return 'moved-on';
  if (node.status !== 'error') return 'unknown';
  if (node.errorTurnId && node.errorTurnId !== turnId) return 'moved-on';
  return turnErrorAction(node.errorKind) === 'resume-turn' ? 'ready' : 'unknown';
}
