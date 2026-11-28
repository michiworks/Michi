/**
 * A Review pane bound to a chat sits right after it in its slot. The pane's id
 * names the chat, so every write to the pane lists can keep the pair together
 * from the ids alone, in the same updater, even before the Review's item is
 * registered.
 */
const BOUND_REVIEW_PREFIX = 'pane:review:chat:';

/** The one Review pane a chat can have. */
export function boundReviewPaneId(chatNodeId: string): string {
  return `${BOUND_REVIEW_PREFIX}${encodeURIComponent(chatNodeId)}`;
}

/** The chat a bound Review pane belongs to, or null for any other pane. */
export function boundChatOfPane(paneId: string): string | null {
  if (!paneId.startsWith(BOUND_REVIEW_PREFIX)) return null;
  try {
    return decodeURIComponent(paneId.slice(BOUND_REVIEW_PREFIX.length)) || null;
  } catch {
    return null;
  }
}

/**
 * Each bound Review right after its chat; one whose chat is not in the list
 * closes with it. Returns `panes` itself when nothing moves, so untouched slots
 * keep their array.
 */
export function arrangeBoundPanes(panes: string[]): string[] {
  if (!panes.some((id) => boundChatOfPane(id) !== null)) return panes;
  const open = new Set(panes);
  const next: string[] = [];
  for (const id of panes) {
    if (boundChatOfPane(id) !== null) continue;
    next.push(id);
    const review = boundReviewPaneId(id);
    if (open.has(review)) next.push(review);
  }
  return next.length === panes.length && next.every((id, i) => id === panes[i]) ? panes : next;
}

/** arrangeBoundPanes over every slot; the same map when no slot changed. */
export function arrangeBoundPaneMap(map: Record<string, string[]>): Record<string, string[]> {
  let next: Record<string, string[]> | null = null;
  for (const [key, panes] of Object.entries(map)) {
    if (!Array.isArray(panes)) continue;
    const arranged = arrangeBoundPanes(panes);
    if (arranged === panes) continue;
    next ??= { ...map };
    next[key] = arranged;
  }
  return next ?? map;
}

/**
 * Move `fromId` to `toId`'s place, the chat and its Review as one: dragging the
 * Review moves its chat, a drop on either half of a pair lands before the pair
 * when moving left and after it when moving right.
 */
export function reorderBoundPanes(panes: string[], fromId: string, toId: string): string[] {
  const from = boundChatOfPane(fromId) ?? fromId;
  const fromIdx = panes.indexOf(from);
  let target = toId;
  const toChat = boundChatOfPane(toId);
  if (toChat === from) return panes;
  const toIdx = panes.indexOf(toId);
  if (fromIdx === -1 || toIdx === -1 || from === toId) return panes;
  if (toChat !== null) {
    if (fromIdx > toIdx) target = toChat;
  } else if (fromIdx < toIdx && panes.includes(boundReviewPaneId(toId))) {
    target = boundReviewPaneId(toId);
  }
  const next = panes.slice();
  next.splice(fromIdx, 1);
  const insertAt = next.indexOf(target);
  if (insertAt === -1) return panes;
  next.splice(insertAt + (fromIdx < panes.indexOf(target) ? 1 : 0), 0, from);
  return arrangeBoundPanes(next);
}
