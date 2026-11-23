import { describe, it, expect } from 'vitest';
import { replyQuotesByMessage } from './replyQuotes';
import type { ChatMessage, PendingComment } from './chatTypes';

const msg = (id: string, role: 'user' | 'assistant', text: string, extras: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id, role, text, toolCalls: [], ...extras } as ChatMessage);

const comment = (id: string, quotedText: string, extras: Partial<PendingComment> = {}): PendingComment =>
  ({ id, quotedText, body: 'note', createdAt: 0, ...extras });

describe('replyQuotesByMessage', () => {
  it('gives a passage to the latest earlier reply that contains it, Markdown aside', () => {
    const messages = [
      msg('a1', 'assistant', 'The **brown fox** jumps.'),
      msg('a2', 'assistant', 'A [brown fox](https://x.test) again.'),
      msg('u1', 'user', 'why', { comments: [comment('c1', 'brown fox')], quotedText: 'The brown fox jumps' }),
      msg('a3', 'assistant', 'Because brown fox.'),
    ];
    const marks = replyQuotesByMessage({ messages });
    expect(marks.get('a2')).toEqual([{ key: 'u1:c1', kind: 'comment', text: 'brown fox', note: 'note', at: 0, commentId: 'c1' }]);
    expect(marks.get('a1')).toEqual([{ key: 'u1:quote', kind: 'quote', text: 'The brown fox jumps', note: 'why' }]);
    expect(marks.has('a3')).toBe(false);
  });

  it('counts the unsent comments, quote and queue', () => {
    const messages = [msg('a1', 'assistant', 'One two three four.')];
    const marks = replyQuotesByMessage({
      messages,
      pendingComments: [comment('c1', 'One')],
      composerDraft: { value: '', mentions: [], quotedText: 'two' },
      pendingQueued: [{ id: 'q1', value: '', mentions: [], attachments: [], quotedText: 'three', queuedAt: 0 }],
    });
    expect(marks.get('a1')?.map((q) => [q.key, q.pending])).toEqual([['q1:quote', true], ['draft:c1', true], ['draft:quote', true]]);
  });

  it('leaves out file comments, attached context and passages no reply has', () => {
    const messages = [
      msg('a1', 'assistant', 'Some reply text.'),
      msg('u1', 'user', 'x', {
        comments: [comment('c1', 'reply', { source: { type: 'artifact', filePath: 'a.md' } }), comment('c2', 'elsewhere')],
        quotedText: 'Some reply',
        quoteSource: { type: 'attached' },
      }),
    ];
    expect(replyQuotesByMessage({ messages }).size).toBe(0);
  });

  it('finds a passage across numbered items, whose numbers a selection never has', () => {
    const messages = [
      msg('a1', 'assistant', '1. **First** item ends.\n   - nested\n2. Second item.\n> 3) Quoted item.'),
      msg('u1', 'user', '', { comments: [comment('c1', 'item ends.\nnested\nSecond item.\nQuoted')] }),
    ];
    expect(replyQuotesByMessage({ messages }).get('a1')?.map((q) => q.key)).toEqual(['u1:c1']);
  });
});
