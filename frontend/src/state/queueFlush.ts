import { expandMentions, type MentionRecord } from '../lib/mentions';
import { appendAttachmentsSentinel, type AttachmentRef } from '../lib/composerAttachments';
import { joinMessageParts, joinMessageQuotes } from '../lib/commentFormat';
import type { AnyQuoteSource } from '../lib/quoteSource';
import type { PendingComment, PendingQueuedMessage } from './chatTypes';

const SEPARATOR = '\n\n';

export interface FlushPayload {
  /** Combined literal text (chip labels intact). */
  value: string;
  /** Mention offsets recomputed for the combined string. */
  mentions: MentionRecord[];
  /** All attachments concatenated in queue order. */
  attachments: AttachmentRef[];
}

/**
 * Combine a non-empty queue into a single payload ready for sendMessage.
 * Returns null for an empty queue. Single-entry queue passes through
 * with no separator added.
 */
export function buildFlushPayload(queue: readonly PendingQueuedMessage[]): FlushPayload | null {
  if (queue.length === 0) return null;
  if (queue.length === 1) {
    const only = queue[0];
    return {
      value: only.value,
      mentions: [...only.mentions],
      attachments: [...only.attachments],
    };
  }
  let value = '';
  const mentions: MentionRecord[] = [];
  const attachments: AttachmentRef[] = [];
  queue.forEach((q, idx) => {
    if (idx > 0) value += SEPARATOR;
    const start = value.length;
    value += q.value;
    for (const m of q.mentions) {
      mentions.push({ ...m, start: m.start + start, end: m.end + start });
    }
    for (const a of q.attachments) attachments.push(a);
  });
  return { value, mentions, attachments };
}

/** A batch of the queue as the one message it goes as: sent when its turn ends, or steered into the running one. */
export interface QueuedBatchMessage {
  /** The entries' text, mentions and attachments combined. */
  payload: FlushPayload;
  /** Every entry's comment block; null when none has one. */
  commentBlock: string | null;
  /** Every queued quote, each with where it came from. */
  quotes: Array<{ text: string; source?: AnyQuoteSource }>;
  /** The entries' structured comments. */
  comments: PendingComment[];
  /** What the agent reads. */
  text: string;
  /** What the transcript shows: structured comments and a single quote are drawn from the message's metadata. */
  displayText: string;
}

export function composeQueuedBatch(queue: readonly PendingQueuedMessage[]): QueuedBatchMessage | null {
  const payload = buildFlushPayload(queue);
  if (!payload) return null;
  const blocks = (entries: readonly PendingQueuedMessage[]) =>
    entries.map((entry) => entry.commentBlock).filter((block): block is string => !!block).join(SEPARATOR) || null;
  const commentBlock = blocks(queue);
  // A comment block with no structured comments beside it is all the transcript has of them.
  const legacyComments = blocks(queue.filter((entry) => !entry.comments?.length));
  // Every queued quote goes along, each framed by where it came from.
  const quotes = queue.flatMap((entry) => (entry.quotedText?.trim()
    ? [{ text: entry.quotedText, source: entry.quoteSource }]
    : []));
  const expandedValue = expandMentions(payload.value, payload.mentions);
  return {
    payload,
    commentBlock,
    quotes,
    comments: queue.flatMap((entry) => entry.comments ?? []),
    text: appendAttachmentsSentinel(joinMessageQuotes(commentBlock, quotes, expandedValue), payload.attachments),
    // Several independently sourced quotes are kept, framed, in the body:
    // one structured source cannot label them all.
    displayText: quotes.length > 1
      ? joinMessageQuotes(legacyComments, quotes, expandedValue)
      : joinMessageParts(legacyComments, null, expandedValue),
  };
}
