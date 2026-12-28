import type { WorkflowRunDtoV1 } from 'michi-shared';
import type { ChatNodeState } from './chatTypes';

/**
 * What needs the person among a conversation's background work, one rule for
 * every place that says it: the Background work drawer's first section, its
 * order, and the "needs you" count of the pane and top-bar badges (which
 * counts approvals and questions only).
 */

/** Why an item needs the person, the most pressing first. */
export type NeedsYouReason = 'asks' | 'failed' | 'changes';

export interface NeedsYouFacts {
  /** It waits for the person's approval or answer. */
  asks?: boolean;
  failed?: boolean;
  /** It ended with changes nobody has applied or discarded. */
  changes?: boolean;
  /** Those changes wait whatever the conversation does since (a workflow's own). */
  changesStand?: boolean;
  endedAt?: number;
  /** When the person last had it open in this window (openedWork). */
  openedAt?: number;
}

/** The conversation that started it: whether a turn runs in it, and when its last one began and ended. */
export interface ConversationTurn {
  running: boolean;
  startedAt?: number;
  endedAt?: number;
}

/**
 * Asking always counts. A failure, and changes left over, count only while
 * nobody is on them: no turn of the conversation that started the item runs,
 * or began or ended after it did (an agent that fails inside a turn answers
 * to that turn), and the person has not opened it since.
 */
export function needsYou(item: NeedsYouFacts, turn: ConversationTurn): NeedsYouReason | null {
  if (item.asks) return 'asks';
  const { endedAt, openedAt } = item;
  const attended = turn.running
    || (endedAt !== undefined && Math.max(turn.startedAt ?? 0, turn.endedAt ?? 0) > endedAt)
    || (openedAt !== undefined && (endedAt === undefined || openedAt >= endedAt));
  if (item.failed && !attended) return 'failed';
  if (item.changes && (item.changesStand || !attended)) return 'changes';
  return null;
}

/** The conversation's turn as the rule reads it: its last message's time, and its last completion's. */
export function conversationTurn(node: Pick<ChatNodeState, 'status' | 'messages' | 'lastCompletedAt'> & Partial<Pick<ChatNodeState, 'backgroundTurnAssistantId'>>): ConversationTurn {
  return {
    running: node.status === 'streaming' || !!node.backgroundTurnAssistantId,
    startedAt: node.messages.findLast((message) => message.createdAt !== undefined)?.createdAt,
    endedAt: node.lastCompletedAt,
  };
}

/** A workflow or multi-model run waits for the person: an approval, a step's question, or a branch that asks. */
export function workflowAsksYou(run: Pick<WorkflowRunDtoV1, 'approvals' | 'nodes' | 'multiModel' | 'status'>): boolean {
  if ((run.approvals?.length ?? 0) > 0) return true;
  if (run.status !== 'running' && run.status !== 'paused') return false;
  return run.nodes.some((node) => node.needsInput && (node.status === 'running' || node.status === 'paused'))
   || !!run.multiModel?.threads.some((thread) => !thread.removed && thread.steps.some((step) => step.status === 'waiting'));
}

/**
 * When the person last had each item open in the drawer, by the item's key.
 * Kept for the window, not the drawer: it unmounts each time it closes.
 */
const opened = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;

export const openedWork = {
  at: (key: string): number | undefined => opened.get(key),
  mark(key: string, at = Date.now()): void {
    opened.set(key, at);
    version += 1;
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  version: () => version,
  /** @testonly */
  resetForTest(): void { opened.clear(); version += 1; },
};
