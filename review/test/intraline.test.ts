import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  INTRA_LINE_FILE_BUDGET_MS, INTRA_LINE_MAX_CHARS, diffWords, foldSegments, intraLineOutcome, pairChangedLines, planIntraLine,
  type Seg,
} from '../src/diff/intraline';

const changed = (text: string, segs: readonly Seg[]) => segs.filter((s) => s.changed).map((s) => text.slice(s.start, s.end));

describe('pairing removed and added lines', () => {
  it('pairs at a token Dice similarity of 0.35 and not below', () => {
    const words = (prefix: string, from: number, to: number) => Array.from({ length: to - from }, (_, i) => `${prefix}${from + i}`);
    const removed = words('t', 0, 20).join(' ');
    // 2 × 7 shared / 40 tokens = 0.35; 2 × 6 / 40 = 0.30.
    assert.deepEqual(pairChangedLines([removed], [[...words('t', 0, 7), ...words('u', 7, 20)].join(' ')]), [[0, 0]]);
    assert.deepEqual(pairChangedLines([removed], [[...words('t', 0, 6), ...words('u', 6, 20)].join(' ')]), []);
    // Lines with no word pair by their characters; two blank lines are alike.
    assert.deepEqual(pairChangedLines(['});'], ['}']), [[0, 0]]);
    assert.deepEqual(pairChangedLines([''], ['  ']), [[0, 0]]);
  });

  it('pairs by similarity in order, not by position, and leaves lines under 0.35 unpaired', () => {
    assert.deepEqual(pairChangedLines(['let unrelated = true;', 'const total = price * qty;'], ['const total = price * quantity;']), [[1, 0]]);
    assert.deepEqual(pairChangedLines(['alpha beta'], ['gamma delta']), []);
    // Two edits in order; the pairing never crosses.
    assert.equal((pairChangedLines(['one(a)', 'two(b)'], ['two(b, c)', 'one(a, c)'])).length, 1);
  });

  it('pairs a long block step by step', () => {
    const removed = Array.from({ length: 200 }, (_, i) => `value_${i} = compute(${i});`);
    const added = removed.map((line) => line.replace('compute', 'computeFast'));
    const pairs = pairChangedLines(removed, added);
    assert.equal((pairs).length, 200);
    assert.equal(pairs.every(([r, a]) => r === a), true);
  });
});

describe('word marks of a pair', () => {
  it('marks whole words between the shared prefix and suffix', () => {
    const outcome = intraLineOutcome('const timeout = 30000;', 'const timeout = 15000;');
    assert.equal(outcome.kind, 'marked');
    if (outcome.kind !== 'marked') return;
    assert.deepEqual(changed('const timeout = 30000;', outcome.old), ['30000']);
    assert.deepEqual(changed('const timeout = 15000;', outcome.new), ['15000']);
  });

  it('joins changed words across a space so an edited phrase reads as one', () => {
    const outcome = intraLineOutcome('say("hello there world")', 'say("goodbye cruel world")');
    assert.deepEqual(outcome.kind === 'marked' && changed('say("goodbye cruel world")', outcome.new), ['goodbye cruel']);
  });

  it('keeps a whole-line tint when a pair is too long, changed only whitespace, or kept too little', () => {
    assert.equal(intraLineOutcome('x'.repeat(INTRA_LINE_MAX_CHARS + 1), 'y').kind, 'too_long');
    assert.equal(intraLineOutcome('if (a)  {', '  if (a) {').kind, 'whitespace_only');
    assert.equal(intraLineOutcome('alpha beta gamma', 'one two three').kind, 'too_different');
  });

  it('keeps a whole-line tint when the word diff runs past its time', () => {
    let clock = 0;
    const slow = () => (clock += 10);
    assert.equal(intraLineOutcome('const a = foo(1);', 'const a = bar(2);', slow).kind, 'timed_out');
    assert.equal(diffWords('a b', 'a c', -1, () => 0), null);
  });

  it('diffs words with Myers', () => {
    assert.deepEqual(diffWords('a b c', 'a x c', Infinity), [{ value: 'a ' }, { value: 'b', removed: true }, { value: 'x', added: true }, { value: ' c' }]);
  });
});

describe('planIntraLine', () => {
  it('marks pairs block by block, until the file budget is spent', () => {
    const lines = [
      { t: '-' as const, s: 'foo(a)' }, { t: '+' as const, s: 'foo(a, b)' }, { t: ' ' as const, s: '' },
      { t: '-' as const, s: 'bar(a)' }, { t: '+' as const, s: 'bar(a, b)' },
    ];
    const full = planIntraLine(lines);
    assert.deepEqual([...full.marks.keys()].sort(), [0, 1, 3, 4]);
    assert.deepEqual(changed('foo(a, b)', full.marks.get(1)!), [', b']);
    // The clock reads: start, then a check before each block and each pair; the fourth read is over budget.
    let reads = 0;
    const spent = planIntraLine(lines, () => (++reads >= 4 ? INTRA_LINE_FILE_BUDGET_MS * 2 : 0));
    assert.deepEqual([...spent.marks.keys()].sort(), [0, 1]);
    assert.equal(spent.partner.has(3), false);
  });

  it('does not pair across a hunk break', () => {
    const plan = planIntraLine([{ t: '-', s: 'foo(a)' }, { t: '+', s: 'foo(a, b)', hunkStart: true }]);
    assert.equal(plan.partner.size, 0);
  });
});

describe('foldSegments', () => {
  it('folds long unchanged stretches of a long line, keeping 60 characters beside the change', () => {
    const text = `${'a'.repeat(300)}XYZ${'b'.repeat(300)}`;
    const segs = [{ start: 0, end: 300, changed: false }, { start: 300, end: 303, changed: true }, { start: 303, end: 603, changed: false }];
    assert.deepEqual(foldSegments(text, segs), [
      { kind: 'fold', start: 0, end: 240 },
      { kind: 'text', start: 240, end: 300 },
      { kind: 'chg', start: 300, end: 303 },
      { kind: 'text', start: 303, end: 363 },
      { kind: 'fold', start: 363, end: 603 },
    ]);
    assert.deepEqual(foldSegments('short', [{ start: 0, end: 5, changed: true }]), [{ kind: 'chg', start: 0, end: 5 }]);
  });
});
