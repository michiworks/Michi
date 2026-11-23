import type { ChatMessage, ChatNodeState, PendingComment } from './chatTypes';
import { visibleMessageText } from './assistantBlocks';

/** A passage of a reply that the user commented on or quoted. */
export interface ReplyQuote {
  /** Names the passage among the message's marks, and its row (data-reply-key). */
  key: string;
  kind: 'comment' | 'quote';
  text: string;
  /** What the user wrote: the comment's note, or the message that quoted it. */
  note?: string;
  /** When it was written; absent when unknown. */
  at?: number;
  /** Still in the composer or the queue. */
  pending?: boolean;
  /** In the composer, so it can still be changed (ReplyQuoteEditContext). */
  draft?: boolean;
  /** The comment's id, for a comment. */
  commentId?: string;
}

/** The composer's comments and quote, among the sources of row keys. */
export const DRAFT_SOURCE = 'draft';

/** Key of a comment's or a quote's row: its message (or DRAFT_SOURCE), then the comment id or `quote`. */
export function replyQuoteKey(source: string, item: string): string {
  return `${source}:${item}`;
}

const NONE: ReadonlyMap<string, readonly ReplyQuote[]> = new Map();

/**
 * Letters and digits only, link targets dropped: a selection carries no
 * Markdown, so this is how a passage is looked for in a reply's source. The
 * mark itself is placed on the rendered text (rehypeQuoteMarks).
 */
function words(text: string): string {
  return text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * An ordered list's numbers: the list draws them, so a selection across two
 * items never has them, while their digits would survive words().
 */
const ORDERED_LIST_MARKER = /^[ \t]*(?:>[ \t]*)*\d{1,9}[.)](?=[ \t]|$)/gm;

const replyWords = new WeakMap<ChatMessage, string>();

function wordsOf(m: ChatMessage): string {
  let known = replyWords.get(m);
  if (known === undefined) {
    known = words(visibleMessageText(m).replace(ORDERED_LIST_MARKER, ''));
    replyWords.set(m, known);
  }
  return known;
}

/**
 * Which reply each comment and quote came from, by message id. Neither keeps
 * the id of the message it was selected in, so a passage goes to the latest
 * reply before it that contains it. Sent messages count, and so do the
 * comments, the quote and the queued messages still waiting to be sent.
 * Quotes of a file or of attached context are not from a reply.
 */
export function replyQuotesByMessage(
  node: Pick<ChatNodeState, 'messages' | 'pendingComments' | 'composerDraft' | 'pendingQueued'>,
): ReadonlyMap<string, readonly ReplyQuote[]> {
  const { messages } = node;
  let out: Map<string, ReplyQuote[]> | null = null;
  const place = (before: number, quote: ReplyQuote) => {
    const want = words(quote.text);
    if (!want) return;
    for (let i = before - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role !== 'assistant' || !wordsOf(m).includes(want)) continue;
      out ??= new Map();
      const list = out.get(m.id) ?? [];
      list.push(quote);
      out.set(m.id, list);
      return;
    }
  };
  const placeAll = (
    before: number,
    id: string,
    item: {
      comments?: readonly PendingComment[];
      quotedText?: string;
      quoteSource?: unknown;
      /** The message's own words, for a quote's card. */
      text?: string;
      at?: number;
      pending?: boolean;
    },
  ) => {
    const { pending } = item;
    const draft = id === DRAFT_SOURCE || undefined;
    for (const c of item.comments ?? []) {
      if (c.source) continue;
      place(before, { key: replyQuoteKey(id, c.id), kind: 'comment', text: c.quotedText, note: c.body.trim() || undefined, at: c.createdAt, pending, draft, commentId: c.id });
    }
    if (item.quotedText && !item.quoteSource) {
      place(before, { key: replyQuoteKey(id, 'quote'), kind: 'quote', text: item.quotedText, note: item.text?.trim() || undefined, at: item.at, pending, draft });
    }
  };
  messages.forEach((m, i) => {
    if (m.role !== 'user') return;
    placeAll(i, m.id, { comments: m.comments, quotedText: m.quotedText, quoteSource: m.quoteSource, text: m.text, at: m.createdAt });
  });
  for (const q of node.pendingQueued ?? []) {
    placeAll(messages.length, q.id, { comments: q.comments, quotedText: q.quotedText, quoteSource: q.quoteSource, text: q.value, pending: true });
  }
  // The draft's own text changes with every keystroke: its quote's card goes without it.
  const draft = node.composerDraft;
  placeAll(messages.length, DRAFT_SOURCE, {
    comments: node.pendingComments,
    quotedText: draft?.quotedText,
    quoteSource: draft?.quoteSource,
    pending: true,
  });
  return out ?? NONE;
}

export function replyQuotesEqual(a: readonly ReplyQuote[] | undefined, b: readonly ReplyQuote[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((q, i) => {
    const r = b[i];
    return q.key === r.key && q.kind === r.kind && q.text === r.text && q.note === r.note && q.at === r.at
      && q.pending === r.pending && q.draft === r.draft;
  });
}
