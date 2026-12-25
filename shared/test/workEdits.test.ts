import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editPlace, withEditVersion } from '../src/workEdits';

const edit = (over: Partial<Parameters<typeof editPlace>[1]> = {}) => ({ before: '¥50', versions: ['¥80', '¥60'], picked: 0, lead: 'A day: ', trail: ' each', ...over });

test('the only such words are the place, whatever became of what stood beside them', () => {
  assert.deepEqual(editPlace('Budget ¥80!', edit()), { start: 7, end: 10 });
});

test('among the same words, the one it was changed beside is meant', () => {
  const text = 'A night: ¥80 all. A day: ¥80 each';
  assert.equal(withEditVersion(text, edit(), 1), 'A night: ¥80 all. A day: ¥60 each');
  assert.equal(withEditVersion(text, edit(), -1), 'A night: ¥80 all. A day: ¥50 each');
});

test('words that nothing tells apart are not touched', () => {
  assert.equal(withEditVersion('¥80 ¥80', edit({ lead: 'x', trail: 'y' }), 1), null);
});

test('words changed since are not touched', () => {
  assert.equal(withEditVersion('A day: ¥95 each', edit(), 1), null);
});

test('a place its Bot emptied is found by what stood on both sides', () => {
  const gone = edit({ versions: [''], picked: 0 });
  assert.equal(withEditVersion('A day:  each', gone, -1), 'A day: ¥50 each');
  assert.equal(withEditVersion('A week: each', gone, -1), null);
  assert.equal(withEditVersion('', edit({ versions: [''], lead: '', trail: '' }), -1), null);
});

test('a version it does not have is refused', () => {
  assert.equal(withEditVersion('A day: ¥80 each', edit(), 2), null);
});
