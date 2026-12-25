import type { ChatNodeState } from './chatTypes';
import { isSidebarConversationNode } from './conversationVisibility';

type VisibleNode = NonNullable<Parameters<typeof isSidebarConversationNode>[0]> & Pick<ChatNodeState, 'deletedAt'>;

function* visibleTreeNodes<T extends VisibleNode>(
  rootNodeId: string,
  childrenOf: ReadonlyMap<string, readonly string[]>,
  nodes: Readonly<Record<string, T | undefined>>,
): Generator<T> {
  const seen = new Set<string>();
  const stack = [rootNodeId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = nodes[id];
    if (!node || node.deletedAt) continue;
    // A Bot's conversation stays out, as everywhere the sidebar lists (owner 2026-12-18).
    if (isSidebarConversationNode(node)) yield node;
    for (const child of childrenOf.get(id) ?? []) stack.push(child);
  }
}

/** The latest turn, including failed turns (which need not have an overview). */
export function latestTreeTurn(
  rootNodeId: string,
  childrenOf: ReadonlyMap<string, readonly string[]>,
  nodes: Readonly<Record<string, ChatNodeState | undefined>>,
): ChatNodeState | undefined {
  let latest: ChatNodeState | undefined;
  let latestAt = -1;
  for (const node of visibleTreeNodes(rootNodeId, childrenOf, nodes)) {
    const at = Math.max(node.lastAssistantAt ?? 0, node.errorCompletedAt ?? 0, node.messages.at(-1)?.createdAt ?? 0);
    if (at > latestAt) {
      latest = node;
      latestAt = at;
    }
  }
  return latest;
}
