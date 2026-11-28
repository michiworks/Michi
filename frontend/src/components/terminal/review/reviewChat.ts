import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';
import { isCrId } from 'michi-shared';
import { useOptionalChatActions } from '../../../state/chatStore';
import type { ChatMessage, ChatNodeState } from '../../../state/chatTypes';
import type { ReviewPaneSource } from '../../../state/paneItems';
import { deriveDiffReceipt } from '../../../lib/turnDiffReceipt';

/**
 * The chat a transcript belongs to, where it shows as a pane of the strip
 * (Dashboard). A receipt's file or a CR link in it opens that chat's bound
 * Review; outside the strip (the Companion panel) there is no chat to bind to.
 */
export const ReviewChatContext = createContext<string | null>(null);

/** Open the transcript's bound Review, or null where there is none to open. */
export function useBoundReviewOpener(): ((source: ReviewPaneSource, options?: { file?: string | null }) => boolean) | null {
  const chatNodeId = useContext(ReviewChatContext);
  const openBoundReview = useOptionalChatActions()?.openBoundReview;
  const open = useCallback(
    (source: ReviewPaneSource, options?: { file?: string | null }) => !!chatNodeId && !!openBoundReview && openBoundReview(chatNodeId, source, options) !== null,
    [chatNodeId, openBoundReview],
  );
  return chatNodeId && openBoundReview ? open : null;
}

export interface ReviewableSource {
  source: ReviewPaneSource;
  /** Known before the source loads: a turn's receipt counts its files. */
  files?: number;
}

const CR_MENTION = /\bCR-\d{1,12}\b/g;
/** Only the latest messages say what the chat is about now. */
const RECENT_MESSAGES = 12;

function messageText(message: ChatMessage): string {
  const blocks = message.blocks?.flatMap((block) => (block.kind === 'answer' ? [block.rawText] : [])) ?? [];
  return [message.text, ...blocks].join('\n');
}

/**
 * What the chat's Review toggle opens when it has no Review yet: the latest
 * finished turn that changed files, or the latest CR the conversation names.
 */
export function latestReviewableSource(node: ChatNodeState | undefined): ReviewableSource | null {
  if (!node) return null;
  const { messages } = node;
  for (let i = messages.length - 1; i >= Math.max(0, messages.length - RECENT_MESSAGES); i -= 1) {
    const message = messages[i];
    if (message.role === 'assistant' && !message.streaming) {
      const receipt = deriveDiffReceipt(message);
      if (receipt) {
        return { source: { kind: 'turn', workspaceId: node.projectId, nodeId: node.nodeId, turnId: message.id }, files: receipt.files.length };
      }
    }
    if (message.streaming) continue;
    const mentions = messageText(message).match(CR_MENTION);
    const crId = mentions?.[mentions.length - 1];
    if (crId && isCrId(crId)) return { source: { kind: 'cr', crId } };
  }
  return null;
}

/** For a structural selector: equal while the same source with the same count is reviewable. */
export function reviewableSourceSignature(node: ChatNodeState | undefined): string {
  const found = latestReviewableSource(node);
  return found ? JSON.stringify(found) : '';
}

/* ── File counts of loaded Reviews, for their chat's toggle ── */

const counts = new Map<string, number>();
const listeners = new Set<() => void>();

export function setReviewFileCount(paneId: string, files: number | null): void {
  if ((files === null && !counts.has(paneId)) || counts.get(paneId) === files) return;
  if (files === null) counts.delete(paneId);
  else counts.set(paneId, files);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useReviewFileCount(paneId: string): number | undefined {
  const read = useCallback(() => counts.get(paneId), [paneId]);
  return useSyncExternalStore(subscribe, read, read);
}
