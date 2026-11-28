import type { ChatNodeState } from './chatTypes';

/** A running or failed node's outcome, as the interrupted-turns bar reads it. */
export type TurnOutcome = Pick<ChatNodeState, 'status' | 'errorKind' | 'errorTurnId'>;

/** The node's outcome while it runs or after it failed; null otherwise. */
export function turnOutcomeOf(node: Pick<ChatNodeState, 'status' | 'errorKind' | 'errorTurnId'>): TurnOutcome | null {
  const { status, errorKind, errorTurnId } = node;
  return status === 'streaming' || status === 'error' ? { status, errorKind, errorTurnId } : null;
}

/**
 * Every running or failed node's outcome. A change means a turn started,
 * ended or failed somewhere, so the backend's list may have changed too.
 * Reads structural fields only (status, and the error fields only an
 * `error` action, which moves the structure version, writes).
 * The reference the node status index's turn outcomes are checked against.
 */
export function selectTurnOutcomes(nodes: Record<string, ChatNodeState>): Record<string, TurnOutcome> {
  const outcomes: Record<string, TurnOutcome> = {};
  for (const id in nodes) {
    const outcome = turnOutcomeOf(nodes[id]);
    if (outcome) outcomes[id] = outcome;
  }
  return outcomes;
}

export function turnOutcomeEqual(x: TurnOutcome, y: TurnOutcome | undefined): boolean {
  return !!y && x.status === y.status && x.errorKind === y.errorKind && x.errorTurnId === y.errorTurnId;
}

export function turnOutcomesEqual(a: Record<string, TurnOutcome>, b: Record<string, TurnOutcome>): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => turnOutcomeEqual(a[key], b[key]));
}
