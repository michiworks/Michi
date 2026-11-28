import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diffTextToReviewFileDiff, parseUnifiedDiff } from '../src/diff/parseUnifiedDiff';

/** Each field `expected` names, as vitest's toMatchObject checks a flat object. */
const assertMatches = (actual: object, expected: Record<string, unknown>) =>
  assert.deepEqual(Object.fromEntries(Object.keys(expected).map((key) => [key, (actual as Record<string, unknown>)[key]])), expected);

const TWO_HUNKS = [
  'diff --git a/src/clock.ts b/src/clock.ts',
  'index 1a2b3c4..5d6e7f8 100644',
  '--- a/src/clock.ts',
  '+++ b/src/clock.ts',
  '@@ -3,4 +3,3 @@ export function toMinutes(time: string) {',
  '   const [h, m] = time.split(":");',
  '-  return h * 60 + m;',
  '--- not a header',
  '+  return Number(h) * 60 + Number(m);',
  '   }',
  '@@ -40,2 +40,3 @@ export function fromMinutes(n: number) {',
  '   const h = Math.floor(n / 60);',
  '+  const m = n % 60;',
  '   return h;',
  '',
].join('\n');

describe('parseUnifiedDiff', () => {
  it('numbers each side across hunks and keeps git’s section headings', () => {
    const [{ file, diff }] = parseUnifiedDiff(TWO_HUNKS);
    assertMatches(file, { path: 'src/clock.ts', status: 'M', additions: 2, deletions: 2, oldBlobId: '1a2b3c4', newBlobId: '5d6e7f8' });
    assert.equal(file.oldPath, undefined);
    assert.deepEqual(diff.lines, [
      { t: ' ', o: 3, n: 3, s: '  const [h, m] = time.split(":");' },
      { t: '-', o: 4, s: '  return h * 60 + m;' },
      // Inside a hunk, a line that looks like a header is a deleted line.
      { t: '-', o: 5, s: '-- not a header' },
      { t: '+', n: 4, s: '  return Number(h) * 60 + Number(m);' },
      { t: ' ', o: 6, n: 5, s: '  }' },
      { t: ' ', o: 40, n: 40, s: '  const h = Math.floor(n / 60);' },
      { t: '+', n: 41, s: '  const m = n % 60;' },
      { t: ' ', o: 41, n: 42, s: '  return h;' },
    ]);
    assert.deepEqual(diff.headings, [
      { at: 0, text: 'export function toMinutes(time: string) {' },
      { at: 5, text: 'export function fromMinutes(n: number) {' },
    ]);
    assert.equal(diff.fullContext, false);
    assert.equal(diff.truncated, undefined);
  });

  it('reads a new file as whole, and a deleted one by its old path', () => {
    const added = diffTextToReviewFileDiff('--- /dev/null\n+++ b/migrate-callers.js\n@@ -0,0 +1,2 @@\n+line 1\n+line 2');
    assert.deepEqual(added, { path: 'migrate-callers.js', fullContext: true, lines: [{ t: '+', n: 1, s: 'line 1' }, { t: '+', n: 2, s: 'line 2' }] });
    const [deleted] = parseUnifiedDiff('diff --git a/old.txt b/old.txt\ndeleted file mode 100644\n--- a/old.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n');
    assertMatches(deleted.file, { path: 'old.txt', status: 'D', deletions: 1 });
    assert.deepEqual(deleted.diff.lines, [{ t: '-', o: 1, s: 'gone' }]);
  });

  it('reports renames, binaries and files with no hunks', () => {
    const files = parseUnifiedDiff([
      'diff --git a/a b.txt b/c d.txt',
      'similarity index 92%',
      'rename from a b.txt',
      'rename to c d.txt',
      'diff --git a/logo.png b/logo.png',
      'index 0000000..1111111 100644',
      'Binary files a/logo.png and b/logo.png differ',
    ].join('\n'));
    assert.deepEqual(files.map((f) => f.file), [
      { path: 'c d.txt', oldPath: 'a b.txt', status: 'R', similarity: 92, additions: 0, deletions: 0 },
      { path: 'logo.png', status: 'M', binary: true, oldBlobId: '0000000', newBlobId: '1111111', additions: 0, deletions: 0 },
    ]);
    assert.deepEqual(files[1].diff.lines, []);
  });

  it('takes -U<large> output as whole when asked, and guesses from the trailing context otherwise', () => {
    const text = '@@ -1,5 +1,5 @@\n a\n-b\n+B\n c\n d\n e\n';
    assert.equal(diffTextToReviewFileDiff(text).fullContext, false);
    assert.equal(diffTextToReviewFileDiff(text, { fullContext: true }).fullContext, true);
    // Fewer than three lines after the change: git reached the end of the file.
    assert.equal(diffTextToReviewFileDiff('@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n').fullContext, true);
  });

  it('skips the no-newline marker and marks a text cut off inside a hunk', () => {
    const marker = diffTextToReviewFileDiff('@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+a\n');
    assert.deepEqual(marker.lines, [{ t: '-', o: 1, s: 'a' }, { t: '+', n: 1, s: 'a' }]);
    const cut = diffTextToReviewFileDiff('--- a/x\n+++ b/x\n@@ -1,4 +1,4 @@\n a\n-b\n+B');
    assert.equal(cut.truncated, true);
    assert.equal((cut.lines).length, 3);
  });

  it('numbers changed lines that came with no hunk header from the top', () => {
    assert.deepEqual(diffTextToReviewFileDiff('diff --git a/x b/x\n+added line\n-removed line').lines, [
      { t: '+', n: 1, s: 'added line' },
      { t: '-', o: 1, s: 'removed line' },
    ]);
  });

  it('splits several files, with or without diff --git lines', () => {
    const plain = parseUnifiedDiff('--- a/one\n+++ b/one\n@@ -1 +1 @@\n-1\n+one\n--- a/two\n+++ b/two\n@@ -1 +1 @@\n-2\n+two\n');
    assert.deepEqual(plain.map((f) => f.file.path), ['one', 'two']);
    assert.deepEqual(plain[1].diff.lines, [{ t: '-', o: 1, s: '2' }, { t: '+', n: 1, s: 'two' }]);
    assert.deepEqual(diffTextToReviewFileDiff(''), { path: '', lines: [], fullContext: false });
  });
});
