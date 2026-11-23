import { describe, expect, it } from 'vitest';
import { buildFlushPayload, composeQueuedBatch } from './queueFlush';
import type { PendingQueuedMessage } from './chatTypes';
import type { MentionRecord } from '../lib/mentions';
import type { AttachmentRef } from '../lib/composerAttachments';

const q = (
  id: string,
  value: string,
  mentions: MentionRecord[] = [],
  attachments: AttachmentRef[] = [],
): PendingQueuedMessage => ({
  id,
  value,
  mentions,
  attachments,
  queuedAt: 0,
});

describe('buildFlushPayload', () => {
  it('returns null for an empty queue', () => {
    expect(buildFlushPayload([])).toBeNull();
  });

  it('passes a single entry through verbatim (no separator added)', () => {
    const out = buildFlushPayload([q('1', 'hello')]);
    expect(out).toEqual({ value: 'hello', mentions: [], attachments: [] });
  });

  it('joins multiple entries with \\n\\n', () => {
    const out = buildFlushPayload([q('1', 'first'), q('2', 'second'), q('3', 'third')]);
    expect(out?.value).toBe('first\n\nsecond\n\nthird');
  });

  it('shifts subsequent mention offsets by combined prefix length', () => {
    const a = q('1', 'first @one', [{ start: 6, end: 10, kind: 'context', refId: 'one', label: 'one' }]);
    const b = q('2', '@two more', [{ start: 0, end: 4, kind: 'context', refId: 'two', label: 'two' }]);
    const out = buildFlushPayload([a, b]);
    // 'first @one' is 10 chars; '\n\n' adds 2; second entry starts at offset 12.
    expect(out?.mentions).toEqual([
      { start: 6, end: 10, kind: 'context', refId: 'one', label: 'one' },
      { start: 12, end: 16, kind: 'context', refId: 'two', label: 'two' },
    ]);
  });

  it('concatenates attachments preserving order', () => {
    const a = q('1', 'a', [], [{ name: 'one.txt', absPath: '/p/one.txt' }]);
    const b = q('2', 'b', [], [{ name: 'two.txt', absPath: '/p/two.txt' }]);
    const out = buildFlushPayload([a, b]);
    expect(out?.attachments).toEqual([
      { name: 'one.txt', absPath: '/p/one.txt' },
      { name: 'two.txt', absPath: '/p/two.txt' },
    ]);
  });
});

describe('composeQueuedBatch', () => {
  const comment = { id: 'c1', quotedText: 'a passage', body: 'fix', createdAt: 1 };

  it('returns null for an empty batch', () => {
    expect(composeQueuedBatch([])).toBeNull();
  });

  it('gives one entry its comments, quote and files, and shows only its own words', () => {
    const out = composeQueuedBatch([{
      ...q('1', 'ask @Thread', [{ start: 4, end: 11, kind: 'node', refId: 'n2', label: 'Thread' }], [{ name: 'one.txt', absPath: '/p/one.txt' }]),
      quotedText: 'the quote', commentBlock: 'comment context', comments: [comment],
    }])!;
    expect(out.text.indexOf('comment context')).toBeLessThan(out.text.indexOf('the quote'));
    expect(out.text).toContain("User's reply:\nask @node:n2");
    expect(out.text).toContain('one.txt');
    // Structured comments and a single quote are drawn from the message's metadata.
    expect(out.displayText).toBe('ask @node:n2');
    expect(out.quotes).toEqual([{ text: 'the quote', source: undefined }]);
    expect(out.comments).toEqual([comment]);
    expect(out.commentBlock).toBe('comment context');
  });

  it('keeps a comment block that has no structured comments in what the transcript shows', () => {
    const out = composeQueuedBatch([{ ...q('1', 'see above'), commentBlock: 'legacy context' }])!;
    expect(out.displayText).toBe('legacy context\n\nsee above');
  });

  it('combines several entries in order, and keeps several quotes framed in what the transcript shows', () => {
    const out = composeQueuedBatch([
      { ...q('1', 'first'), quotedText: 'quote one', commentBlock: 'block one', comments: [comment] },
      { ...q('2', 'second'), quotedText: 'quote two', commentBlock: 'block two' },
      { ...q('3', 'third'), quotedText: '   ' },
    ])!;
    expect(out.payload.value).toBe('first\n\nsecond\n\nthird');
    expect(out.commentBlock).toBe('block one\n\nblock two');
    expect(out.quotes.map((quote) => quote.text)).toEqual(['quote one', 'quote two']);
    for (const part of ['block one', 'block two', 'quote one', 'quote two', 'first\n\nsecond\n\nthird']) expect(out.text).toContain(part);
    for (const part of ['block two', 'quote one', 'quote two', 'first\n\nsecond\n\nthird']) expect(out.displayText).toContain(part);
    // Its structured comments carry block one.
    expect(out.displayText).not.toContain('block one');
  });
});
