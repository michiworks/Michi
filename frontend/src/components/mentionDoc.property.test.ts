// @vitest-environment jsdom
/**
 * mentionDoc's promise over random drafts: a draft put into the composer and
 * read back is the draft, whatever markdown it holds. The pieces are the
 * syntax the parser knows plus near misses of it, joined at random.
 */
import { describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import { composerStarterKit } from './MentionEditor';
import { docToDraft, draftToDoc, type PMNode } from './mentionDoc';
import type { MentionRecord } from '../lib/mentions';
import { seeded } from '../test/seeded';

const PIECES = [
  'a', 'b c', '中', '📝', ' ', '  ', '   ', '\t', '\n', '\n\n',
  '*', '**', '~~', '~', '_', '`', '``', '```', '````', '\n```\n', '```js\n',
  '# ', '## ', '#', '- ', '1. ', '2. ', '01. ', '10. ', '> ', '>', '[', ']',
];
const MENTION = '@michi';

interface Draft { value: string; mentions: MentionRecord[] }

function randomDraft(seed: number, pieces: readonly string[]): Draft {
  const rand = seeded(seed);
  const draft: Draft = { value: '', mentions: [] };
  for (let left = 1 + Math.floor(rand() * 14); left > 0; left -= 1) {
    const piece = pieces[Math.floor(rand() * pieces.length)];
    const start = draft.value.length;
    draft.value += piece;
    if (piece === MENTION) draft.mentions.push({ start, end: start + piece.length, kind: 'context', refId: 'n1', label: 'michi' });
  }
  return draft;
}

/** The draft as it may read back: one newline right after a last block is not written. */
function expectSame(read: Draft, draft: Draft, seed: number) {
  const dropped = draft.value.endsWith('\n') && read.value === draft.value.slice(0, -1);
  expect({ seed, ...read, value: dropped ? draft.value : read.value }).toEqual({ seed, ...draft });
}

describe('a draft reads back as it was written', () => {
  it('through the document', () => {
    for (let seed = 1; seed <= 20_000; seed += 1) {
      const draft = randomDraft(seed, [...PIECES, MENTION]);
      expectSame(docToDraft(draftToDoc(draft.value, draft.mentions)), draft, seed);
    }
  });

  it('through the editor', () => {
    const editor = new Editor({ element: document.createElement('div'), extensions: [composerStarterKit] });
    for (let seed = 1; seed <= 2_000; seed += 1) {
      const draft = randomDraft(seed, PIECES);
      editor.commands.setContent(draftToDoc(draft.value, []));
      expectSame(docToDraft(editor.getJSON() as PMNode), draft, seed);
    }
    editor.destroy();
  });
});
