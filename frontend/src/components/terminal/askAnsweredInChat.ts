import type { ChatNodeState } from '../../state/chatTypes';

/** Questions this window skipped because the user wrote in the chat instead, by node and request. */
const answeredHere = new Set<string>();

/** Notes that a message the user just sent answers this question (TPane, before it skips the question). */
export function markAskAnsweredInChat(nodeId: string, requestId: number): void {
  answeredHere.add(`${nodeId}:${requestId}`);
}

/**
 * Whether a question left without an answer was answered in the chat: the
 * user wrote something instead (owner, 2026-11-24, Q02), as a reply answers a
 * show_blocks card. This window knows it from the send; after a reload it
 * reads the transcript: a message after the question, one queued behind it,
 * or one steered into its turn (a steered message sits before its reply).
 */
export function askAnsweredInChat(node: ChatNodeState | undefined, requestId: number): boolean {
  if (!node) return false;
  if (answeredHere.has(`${node.nodeId}:${requestId}`)) return true;
  const { messages } = node;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.role !== 'assistant' || !message.blocks?.some((block) => block.kind === 'user-input' && block.requestId === requestId)) continue;
    for (let j = i + 1; j < messages.length; j += 1) if (messages[j].role === 'user') return true;
    if (i > 0 && messages[i - 1].role === 'user' && messages[i - 1].steered) return true;
    return i === lastAssistantIndex(messages) && (node.pendingQueued?.length ?? 0) > 0;
  }
  return false;
}

function lastAssistantIndex(messages: ChatNodeState['messages']): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i].role === 'assistant') return i;
  return -1;
}
