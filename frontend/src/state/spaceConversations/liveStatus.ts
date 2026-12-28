import type { ChatNodeState } from '../chatTypes';

/** What kind of answer a conversation in this window waits on from you, if any. */
export function nodeAwaiting(node: Pick<ChatNodeState, 'pendingPermission' | 'pendingUserInput'>): 'approval' | 'question' | null {
  if (node.pendingPermission) return 'approval';
  return node.pendingUserInput && !node.pendingUserInput.resolved ? 'question' : null;
}

/** The conversation's name: its title (here, else as the backend read it), else its first message's first line. */
export function threadTitle(node: ChatNodeState | undefined, fallback = ''): string {
  const title = node?.title?.trim() || fallback.trim();
  if (title) return title;
  const first = node?.messages.find((message) => message.role === 'user')?.text.trim().split('\n')[0]?.trim();
  return first || 'New chat';
}
