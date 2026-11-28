import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ReviewDiffLine, ReviewFileDiff } from 'michi-shared';
import { buildDiffRows, enclosingScope, prepareDiffLines, splitPairs, type DiffRow } from '../src/diff/diffRows';

/** A whole 20-line file where line 10 changed. */
function wholeFile(): ReviewFileDiff {
  const lines: ReviewDiffLine[] = [];
  for (let i = 1; i <= 20; i++) {
    if (i === 10) {
      lines.push({ t: '-', o: 10, s: '  return old;' });
      lines.push({ t: '+', n: 10, s: '  return next;' });
    } else lines.push({ t: ' ', o: i, n: i, s: i === 2 ? 'export function compute(a: number) {' : `  line ${i}` });
  }
  return { path: 'src/compute.ts', lines, fullContext: true };
}

const shape = (rows: DiffRow[]) => rows.map((row) => (row.kind === 'line' ? row.index : row.kind === 'gap' ? `gap ${row.from}-${row.to} ${row.position}` : `skip ${row.index}`));

describe('buildDiffRows', () => {
  it('keeps three lines around a change and folds the rest into gaps named by their scope', () => {
    const lines = prepareDiffLines(wholeFile(), false);
    const rows = buildDiffRows(lines);
    assert.deepEqual(shape(rows), ['gap 0-6 top', 6, 7, 8, 9, 10, 11, 12, 13, 'gap 14-21 bottom']);
    const top = rows[0] as Extract<DiffRow, { kind: 'gap' }>;
    assert.equal(top.scope, 'export function compute(a: number) {');
  });

  it('opens a gap by its key, and shows a stretch of two lines instead of folding it', () => {
    const lines = prepareDiffLines(wholeFile(), false);
    const key = (buildDiffRows(lines)[0] as Extract<DiffRow, { kind: 'gap' }>).key;
    assert.deepEqual(shape(buildDiffRows(lines, { expanded: new Set([key]) })).slice(0, 7), [0, 1, 2, 3, 4, 5, 6]);
    // With eight lines of context only lines 0 and 1 are left above: too few to fold.
    assert.deepEqual(shape(buildDiffRows(lines, { context: 8 })).slice(0, 2), [0, 1]);
  });

  it('never folds a pinned line: a thread keeps it and the line either side on screen', () => {
    const lines = prepareDiffLines(wholeFile(), false);
    assert.deepEqual(shape(buildDiffRows(lines, { anchors: new Set(['n1']) })).slice(0, 4), [0, 1, 'gap 2-6 middle', 6]);
    // An old-side anchor pins as well.
    assert.deepEqual(shape(buildDiffRows(lines, { anchors: new Set(['o16']) })).slice(-4), [15, 16, 17, 'gap 18-21 bottom']);
  });

  it('marks the lines between two hunks, labelled with git’s heading', () => {
    const diff: ReviewFileDiff = {
      path: 'a.ts',
      fullContext: false,
      lines: [
        { t: ' ', o: 4, n: 4, s: 'a' }, { t: '-', o: 5, s: 'b' }, { t: '+', n: 5, s: 'B' },
        { t: ' ', o: 30, n: 30, s: 'c' }, { t: '+', n: 31, s: 'd' },
      ],
      headings: [{ at: 0, text: 'function first() {' }, { at: 3, text: 'function second() {' }],
    };
    const rows = buildDiffRows(prepareDiffLines(diff, false));
    assert.deepEqual(shape(rows), ['skip 0', 0, 1, 2, 'skip 3', 3, 4]);
    assert.deepEqual(rows.filter((row) => row.kind === 'skip').map((row) => (row as Extract<DiffRow, { kind: 'skip' }>).heading), ['function first() {', 'function second() {']);
  });
});

describe('prepareDiffLines with ignore whitespace', () => {
  it('folds -/+ pairs that differ only in whitespace into context lines, keeping both numbers', () => {
    const diff: ReviewFileDiff = {
      path: 'a.ts',
      fullContext: true,
      lines: [
        { t: '-', o: 1, s: 'if (a) {' }, { t: '-', o: 2, s: '  go();' },
        { t: '+', n: 1, s: 'if (a)  {' }, { t: '+', n: 2, s: '    go();' },
        { t: ' ', o: 3, n: 3, s: '}' },
        { t: '-', o: 4, s: 'x = 1;' }, { t: '+', n: 4, s: 'x = 2;' },
      ],
    };
    const lines = prepareDiffLines(diff, true);
    assert.deepEqual(lines.map(({ t, o, n, s, wsOnly }) => ({ t, o, n, s, wsOnly })), [
      { t: ' ', o: 1, n: 1, s: 'if (a)  {', wsOnly: true },
      { t: ' ', o: 2, n: 2, s: '    go();', wsOnly: true },
      { t: ' ', o: 3, n: 3, s: '}', wsOnly: undefined },
      { t: '-', o: 4, n: undefined, s: 'x = 1;', wsOnly: undefined },
      { t: '+', o: undefined, n: 4, s: 'x = 2;', wsOnly: undefined },
    ]);
    // Each side's text index stays the one the highlighter sees.
    assert.deepEqual(lines.map((line) => [line.oi, line.ni]), [[0, 0], [1, 1], [2, 2], [3, undefined], [undefined, 3]]);
  });

  it('leaves runs of unequal length alone', () => {
    const diff: ReviewFileDiff = { path: 'a', fullContext: true, lines: [{ t: '-', o: 1, s: 'a' }, { t: '+', n: 1, s: ' a' }, { t: '+', n: 2, s: 'b' }] };
    assert.deepEqual(prepareDiffLines(diff, true).map((line) => line.t), ['-', '+', '+']);
  });
});

describe('enclosingScope', () => {
  it('finds the nearest declaration above, skipping blanks and closing braces', () => {
    const lines: ReviewDiffLine[] = ['describe(\'clock\', () => {', '  it(\'parses\', () => {', '    x();', '  });', '', '    y();']
      .map((s, i) => ({ t: ' ', o: i + 1, n: i + 1, s }));
    assert.equal(enclosingScope(lines, 6), "it('parses', () => {");
    assert.equal(enclosingScope(lines, 1), "describe('clock', () => {");
    assert.equal(enclosingScope(lines, 0), '');
    // git's default takes any line that starts with a letter; prose takes only headings.
    const prose: ReviewDiffLine[] = [{ t: ' ', s: '## Heading' }, { t: ' ', s: 'text' }];
    assert.equal(enclosingScope(prose, 2), 'text');
    assert.equal(enclosingScope(prose, 2, { headingsOnly: true }), '## Heading');
  });
});

describe('splitPairs', () => {
  it('puts paired lines on one row and zips the lines between pairs', () => {
    const lines = prepareDiffLines({
      path: 'a',
      fullContext: true,
      lines: [
        { t: ' ', o: 1, n: 1, s: 'ctx' },
        { t: '-', o: 2, s: 'removed only' }, { t: '-', o: 3, s: 'const a = 1;' },
        { t: '+', n: 2, s: 'const a = 2;' }, { t: '+', n: 3, s: 'added only' },
      ],
    }, false);
    // Line 2 (old 3) pairs with line 3 (new 2).
    const partner = new Map([[2, 3], [3, 2]]);
    assert.deepEqual(splitPairs(lines, [0, 1, 2, 3, 4], partner), [
      { left: 0, right: 0 },
      { left: 1, right: undefined },
      { left: 2, right: 3 },
      { left: undefined, right: 4 },
    ]);
    // No pairs: in order, row by row.
    assert.deepEqual(splitPairs(lines, [1, 2, 3, 4], new Map()), [{ left: 1, right: 3 }, { left: 2, right: 4 }]);
  });
});
