import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { anchorTextFrom, placeReviewAnchor, type ReviewAnchor, type ReviewDiffLine, type ReviewFileDiff } from '../src/index';

/** A full-context diff whose new side is `lines` (all context). */
function file(lines: string[], path = 'a.ts'): ReviewFileDiff {
  return { path, fullContext: true, lines: lines.map((s, i): ReviewDiffLine => ({ t: ' ', o: i + 1, n: i + 1, s })) };
}

function anchor(startLine: number, lineText: string, contextBefore: string[], contextAfter: string[], endLine = startLine): ReviewAnchor {
  return { path: 'a.ts', side: 'new', startLine, endLine, lineText, contextBefore, contextAfter };
}

const original = ['import x;', '', 'function f() {', '  return 1;', '}', '', 'export { f };'];
const stored = anchor(4, '  return 1;', ['import x;', '', 'function f() {'], ['}', '', 'export { f };']);

describe('placeReviewAnchor', () => {
  test('the text still on its line is current', () => {
    assert.deepEqual(placeReviewAnchor(stored, file(original)), { state: 'current', line: 4 });
  });

  test('the text one place elsewhere is moved there, and the stored anchor is untouched', () => {
    const before = structuredClone(stored);
    const shifted = ['// header', '// more', ...original];
    assert.deepEqual(placeReviewAnchor(stored, file(shifted)), { state: 'moved', line: 6 });
    assert.deepEqual(stored, before);
  });

  test('several copies: the one the context agrees with wins, then the nearer one', () => {
    const twice = ['function g() {', '  return 1;', '}', '', ...original];
    assert.deepEqual(placeReviewAnchor(stored, file(twice)), { state: 'moved', line: 8 });
    const noContext = anchor(3, 'x', ['zzz'], ['yyy']);
    assert.deepEqual(placeReviewAnchor(noContext, file(['x', 'a', 'b', 'c', 'd', 'x'])), { state: 'changed', line: 3 },
      'two copies and no context to tell them apart is not a move');
    const nearer = anchor(2, 'x', ['p'], []);
    assert.deepEqual(placeReviewAnchor(nearer, file(['p', 'q', 'x', 'p', 'x', 'r', 'r', 'r', 'r', 'r', 'p', 'x'])), { state: 'moved', line: 5 },
      'equal context, the copy nearer the stored line');
  });

  test('a tie on context and distance is changed', () => {
    assert.deepEqual(placeReviewAnchor(anchor(3, 'x', ['p'], []), file(['p', 'x', 'q', 'p', 'x'])), { state: 'moved', line: 2 },
      'equal context: distance 1 above beats distance 2 below');
    assert.equal(placeReviewAnchor(anchor(3, 'x', [], ['y']), file(['a', 'x', 'y', 'x', 'y'])).state, 'changed',
      'copies at 2 and 4, one either side of 3, with the same context');
  });

  test('the text gone keeps the place the context points to', () => {
    const edited = ['import x;', '', 'function f() {', '  return 2;', '}', '', 'export { f };'];
    assert.deepEqual(placeReviewAnchor(stored, file(edited)), { state: 'changed', line: 4 });
    const editedAndShifted = ['// a', '// b', '// c', ...edited];
    assert.deepEqual(placeReviewAnchor(stored, file(editedAndShifted)), { state: 'changed', line: 7 });
    assert.deepEqual(placeReviewAnchor(stored, file(['nothing', 'alike'])), { state: 'changed', line: 2 }, 'no context either: the stored line, clamped');
  });

  test('a multi-line anchor matches its whole block', () => {
    const block = anchor(3, 'function f() {\n  return 1;\n}', ['import x;', ''], ['', 'export { f };'], 5);
    assert.deepEqual(placeReviewAnchor(block, file(original)), { state: 'current', line: 3 });
    assert.deepEqual(placeReviewAnchor(block, file(['// new', ...original])), { state: 'moved', line: 4 });
  });

  test('no file, or no lines on the anchor side, is missing; a file-level anchor is current while the file is there', () => {
    assert.deepEqual(placeReviewAnchor(stored, null), { state: 'missing', line: 4 });
    const deleted: ReviewFileDiff = { path: 'a.ts', fullContext: true, lines: original.map((s, i) => ({ t: '-', o: i + 1, s })) };
    assert.equal(placeReviewAnchor(stored, deleted).state, 'missing');
    assert.equal(placeReviewAnchor({ ...stored, side: 'old' }, deleted).state, 'current');
    assert.deepEqual(placeReviewAnchor(anchor(0, '', [], []), deleted), { state: 'current', line: 0 });
    assert.deepEqual(placeReviewAnchor(anchor(0, '', [], []), undefined), { state: 'missing', line: 0 });
  });

  test('an anchor never filled in stays on its line while the line exists', () => {
    assert.deepEqual(placeReviewAnchor(anchor(4, '', [], []), file(original)), { state: 'current', line: 4 });
    assert.deepEqual(placeReviewAnchor(anchor(40, '', [], []), file(original)), { state: 'changed', line: 7 });
  });

  test('old-side anchors read the old side only', () => {
    const diff: ReviewFileDiff = {
      path: 'a.ts', fullContext: true, lines: [
        { t: ' ', o: 1, n: 1, s: 'a' },
        { t: '-', o: 2, s: 'gone' },
        { t: '+', n: 2, s: 'came' },
        { t: ' ', o: 3, n: 3, s: 'b' },
      ],
    };
    assert.deepEqual(placeReviewAnchor({ ...anchor(2, 'gone', ['a'], ['b']), side: 'old' }, diff), { state: 'current', line: 2 });
    assert.deepEqual(placeReviewAnchor(anchor(2, 'gone', ['a'], ['b']), diff), { state: 'changed', line: 2 });
  });
});

describe('anchorTextFrom', () => {
  test('the lines and up to three either side, without crossing the file edges', () => {
    assert.deepEqual(anchorTextFrom(file(original).lines, 'new', 4, 4), { lineText: '  return 1;', contextBefore: ['import x;', '', 'function f() {'], contextAfter: ['}', '', 'export { f };'] });
    assert.deepEqual(anchorTextFrom(file(original).lines, 'new', 1, 2), { lineText: 'import x;\n', contextBefore: [], contextAfter: ['function f() {', '  return 1;', '}'] });
    assert.equal(anchorTextFrom(file(original).lines, 'new', 9, 9), null);
    assert.equal(anchorTextFrom(file(original).lines, 'new', 0, 0), null);
  });
});
