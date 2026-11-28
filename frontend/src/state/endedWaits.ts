import type { CompanionItemDto } from 'michi-shared';
import { heldByWaitQueue, type PendingWait } from './askUserSelectors';
import type { ChatNodeState } from './chatTypes';

/**
 * When this window saw a conversation's question or tool approval stop
 * waiting (answered here, elsewhere, or the turn ended). Today's row for it
 * comes from the backend's snapshot a round trip later; with this, Today lets
 * it go in the same frame as the permission slot and the Needs you notice.
 *
 * The chat store notes every dispatch (noteEndedWaits) before it bumps the
 * structural version, so a structural selector that reads it sees the end in
 * the commit that clears the wait. In memory only: a reload starts afresh,
 * and the snapshot it loads no longer has the row.
 */
const endedAt = new Map<string, number>();

/** A dispatch took `nodeId` from `before` to `after`. */
export function noteEndedWaits(nodeId: string, before: ChatNodeState | undefined, after: ChatNodeState | undefined, now = Date.now()): void {
  if (before === after) return;
  for (const kind of ['question', 'approval'] as const) {
    if (heldByWaitQueue(before, kind) && !heldByWaitQueue(after, kind)) endedAt.set(`${kind}:${nodeId}`, now);
  }
}

const WAIT_KIND: Readonly<Record<string, PendingWait['kind']>> = { question: 'question', approval: 'approval' };

/**
 * A conversation's waiting row whose wait this window saw end since it
 * began, and which no new wait of the same kind replaced.
 */
export function waitEndedHere(item: Pick<CompanionItemDto, 'subtype' | 'facts'>, nodes: Readonly<Record<string, ChatNodeState>>): boolean {
  if (item.subtype !== 'michi_waiting') return false;
  const kind = typeof item.facts.wait === 'string' ? WAIT_KIND[item.facts.wait] : undefined;
  const nodeId = item.facts.nodeId;
  const since = item.facts.waitingSince;
  if (!kind || typeof nodeId !== 'string' || typeof since !== 'number') return false;
  const ended = endedAt.get(`${kind}:${nodeId}`);
  return ended !== undefined && ended >= since && !heldByWaitQueue(nodes[nodeId], kind);
}

/** @internal Test isolation only. */
export function resetEndedWaitsForTest(): void {
  endedAt.clear();
}
