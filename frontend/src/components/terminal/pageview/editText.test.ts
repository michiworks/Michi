import { describe, expect, it } from 'vitest';
import type { PageBlock, WorkEdit } from 'michi-shared';
import { describeTextAnchor, type TextAnchor } from '../../../lib/noteAnchors';
import { editedPassage, openPicks, standingEdits, withPicks, type Pick } from './editText';

const edit = (over: Partial<WorkEdit> = {}): WorkEdit => ({
  id: 'e1', taskId: 't', pageId: 'p', noteId: 'n1', anchor: null, before: 'forty', versions: ['**four**', 'a few'], picked: 0, lead: 'Pick from ', trail: ' teas.', at: 1, ...over,
});
const pin = (text: string, words: string) => describeTextAnchor(text, text.indexOf(words), text.indexOf(words) + words.length)!;
const at = (text: string, anchor: TextAnchor, edits: WorkEdit[]) => {
  const found = editedPassage(text, anchor, edits);
  return found && text.slice(found.start, found.end);
};

describe('editedPassage', () => {
  const was = 'Steep it. Pick from forty teas. Then sit.';
  const anchor = pin(was, 'forty');
  it('finds what the words are now, as rendered, though the old ones stand elsewhere', () => {
    expect(at('Steep it. Pick from four teas. Then sit. Or buy forty.', anchor, [edit()])).toBe('four');
  });
  it('takes what stands between its neighbours when the file has other words', () => {
    expect(at('Steep it. Pick from a dozen teas. Then sit.', anchor, [edit()])).toBe('a dozen');
  });
  it('finds the old words where they still are', () => {
    expect(at(was, anchor, [edit({ picked: -1 })])).toBe('forty');
  });
  it('says nothing when neither the words nor their neighbours are there', () => {
    expect(at('All of it was written again.', anchor, [edit()])).toBeNull();
  });
});

describe('picks over the file', () => {
  const file = 'Pick from **four** teas.';
  const pick: Pick = { edit: edit(), version: 1, from: file, to: 'Pick from a few teas.', saved: false };
  it('draws a pick until a read after it was saved has it, and not twice when the file has it first', () => {
    expect(withPicks(file, [pick])).toBe('Pick from a few teas.');
    expect(withPicks('Pick from a few teas.', [pick])).toBe('Pick from a few teas.');
    expect(openPicks([{ ...pick, saved: true }], file)).toHaveLength(1);
    expect(openPicks([pick], 'Pick from a few teas.')).toHaveLength(1);
    expect(openPicks([{ ...pick, saved: true }], 'Pick from a few teas.')).toHaveLength(0);
  });
});

it('drops an edit a later one at its spot wrote over, and keeps the last', () => {
  const note = { id: 'n1', rev: 1, type: 'markdown', text: 'x', anchor: { kind: 'text', exact: 'forty' } } as PageBlock;
  const over = edit({ id: 'e2', before: '**four**', versions: ['five'] });
  expect(standingEdits([edit(), over], 'Pick from five teas.', [note]).map((one) => one.id)).toEqual(['e2']);
  expect(standingEdits([over], 'Written again.', [note]).map((one) => one.id)).toEqual(['e2']);
});
