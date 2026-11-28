import { CHAT_STREAM_EVENTS, type ChatStreamEvent } from 'michi-shared';
import { currentAssistantNodeId } from '../../assistant/store';
import { subscribeChatBlockSubmitted } from '../attentionSignals';
import { log } from '../logger';
import { companionEvents, type CompanionEventBus } from './delivery';
import { isItemWorkNode } from './itemWorkStore';
import { resolveMichiWaitingItem } from './sources/michi';

/** The part of chatHub this reads: its window-scoped feed, foreground turns included (chatHub.subscribeBackground). */
export interface ConversationWaitingHub {
  subscribeBackground(subscriber: {
    send(chatId: string, event: ChatStreamEvent, selfInitiated?: boolean): void;
    includeForeground?: boolean;
    close(): void;
  }): () => void;
}

export interface ConversationWaitingDeps {
  hub: ConversationWaitingHub;
  /** V, the agent's conversation (default currentAssistantNodeId). */
  conversationNodeId?: () => string | null;
  bus?: CompanionEventBus;
  /** Clears a stored Today wait only when the current conversation no longer waits. */
  resolveWaitingItem?: (nodeId: string) => boolean;
  /** A conversation Michi started for a Today item (itemWorkStore.ts): its turns move that item's row. */
  isItemWorkNode?: (nodeId: string) => boolean;
  /**
   * Another conversation may have started or stopped waiting on the user:
   * the michi source reads the waits again soon (CompanionService.pollSoon),
   * so Home and Today count it without waiting for the minute's poll.
   */
  pollWaits?: () => void;
}

function pollWaits(poll: () => void): void {
  try {
    poll();
  } catch (error) {
    log.warn('chat', 'conversation waiting poll failed', { err: error instanceof Error ? error.message : String(error) });
  }
}

/** V's turns watched at once; the oldest goes first past it (a turn whose end this never saw). */
const MAX_TURNS = 100;

/**
 * The tray's "<name> is waiting for you" (GET /companion/tray reads it from
 * chatHub): V asking for an approval or an answer, or no longer, is a
 * `companion_changed` (`conversation`), after which the tray fetches its menu
 * again. Every conversation's answered request or turn transition also
 * clears its stale Today item, without waiting for two source polls, and so
 * does a chat block's stored answer or skip: a skip starts no turn.
 * The turns of a conversation Michi started for a Today item move that
 * item's row the same way (itemWorkStore.ts reads them at snapshot time).
 * Notifying the request is the attention service's. Returns the unsubscribe.
 */
export function watchConversationWaiting(deps: ConversationWaitingDeps): () => void {
  const bus = deps.bus ?? companionEvents;
  const conversationNodeId = deps.conversationNodeId ?? currentAssistantNodeId;
  const resolveWaitingItem = deps.resolveWaitingItem ?? resolveMichiWaitingItem;
  const isItemWork = deps.isItemWorkNode ?? isItemWorkNode;
  const stopBlocks = subscribeChatBlockSubmitted(({ nodeId }) => {
    try {
      if (resolveWaitingItem(nodeId)) bus.emitChanged('items');
    } catch (error) {
      log.warn('chat', 'conversation waiting signal failed', { err: error instanceof Error ? error.message : String(error) });
    }
  });
  /** V's turns that waited on the user, by turn (or node, for frames that name none). */
  const waited = new Set<string>();
  const isV = (nodeId: string): boolean => {
    try {
      return nodeId === conversationNodeId();
    } catch {
      return false;
    }
  };
  const changed = () => bus.emitChanged('conversation');
  const stopFeed = deps.hub.subscribeBackground({
    includeForeground: true,
    send: (chatId, event) => {
      try {
        const nodeId = event.data.nodeId ?? chatId;
        const key = event.data.turnId ?? nodeId;
        switch (event.event) {
          case CHAT_STREAM_EVENTS.turnStart:
          case CHAT_STREAM_EVENTS.permissionResolved:
          case CHAT_STREAM_EVENTS.userInputResolved:
          case CHAT_STREAM_EVENTS.done:
          case CHAT_STREAM_EVENTS.error:
            if (resolveWaitingItem(nodeId)) bus.emitChanged('items');
        }
        // An item's work started, waits, was answered or ended: its row reads it again.
        switch (event.event) {
          case CHAT_STREAM_EVENTS.turnStart:
          case CHAT_STREAM_EVENTS.permissionRequest:
          case CHAT_STREAM_EVENTS.userInputRequest:
          case CHAT_STREAM_EVENTS.permissionResolved:
          case CHAT_STREAM_EVENTS.userInputResolved:
          case CHAT_STREAM_EVENTS.done:
          case CHAT_STREAM_EVENTS.error:
            if (isItemWork(nodeId)) bus.emitChanged('items');
        }
        // A request starts a wait, and a turn's end starts one (it asked, failed or was stopped) or ends one.
        switch (event.event) {
          case CHAT_STREAM_EVENTS.permissionRequest:
          case CHAT_STREAM_EVENTS.userInputRequest:
          case CHAT_STREAM_EVENTS.done:
          case CHAT_STREAM_EVENTS.error:
            if (deps.pollWaits && !isV(nodeId)) pollWaits(deps.pollWaits);
        }
        switch (event.event) {
          case CHAT_STREAM_EVENTS.permissionRequest:
          case CHAT_STREAM_EVENTS.userInputRequest:
            if (!isV(nodeId)) return;
            waited.add(key);
            if (waited.size > MAX_TURNS) waited.delete(waited.values().next().value as string);
            changed();
            return;
          case CHAT_STREAM_EVENTS.permissionResolved:
          case CHAT_STREAM_EVENTS.userInputResolved:
            if (waited.has(key)) changed();
            return;
          case CHAT_STREAM_EVENTS.done:
          case CHAT_STREAM_EVENTS.error:
            if (waited.delete(key)) changed();
            return;
          default:
            return;
        }
      } catch (error) {
        // Companion updates must never break a turn's feed.
        log.warn('chat', 'conversation waiting signal failed', { err: error instanceof Error ? error.message : String(error) });
      }
    },
    close: () => {},
  });
  return () => {
    stopBlocks();
    stopFeed();
  };
}
