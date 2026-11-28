/**
 * One file's diff as the review contract's rows, whichever way it arrived: git's unified diff for local
 * sources, and the whole file as additions for an untracked file. A diff past the caps keeps its first
 * rows and says it was cut.
 */

import type { ReviewDiffLine, ReviewFileDiff } from 'michi-shared';

/** Rows kept per file; a longer diff is cut here and marked truncated. */
export const REVIEW_MAX_DIFF_LINES = 20_000;
/** Characters of file text kept per file. */
export const REVIEW_MAX_DIFF_CHARS = 2 * 1024 * 1024;
/** Context asked of git so one hunk covers the whole file. */
export const FULL_CONTEXT = 999_999;

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

interface Budget { lines: number; chars: number }

function take(budget: Budget, text: string): boolean {
  if (budget.lines >= REVIEW_MAX_DIFF_LINES || budget.chars + text.length > REVIEW_MAX_DIFF_CHARS) return false;
  budget.lines += 1;
  budget.chars += text.length;
  return true;
}

/**
 * git's unified diff of one file → rows. `fullContext` holds when the diff is a single hunk from line 1
 * on both sides (what -U<large> gives for any file shorter than the context asked for) and nothing was cut.
 */
export function parseUnifiedDiff(path: string, diff: string, outputCapped = false): ReviewFileDiff {
  const lines: ReviewDiffLine[] = [];
  const budget: Budget = { lines: 0, chars: 0 };
  let hunks = 0;
  let startsAtTop = true;
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  let truncated = outputCapped;
  const text = diff.endsWith('\n') ? diff.slice(0, -1) : diff;
  for (const raw of text === '' ? [] : text.split('\n')) {
    const header = HUNK.exec(raw);
    if (header) {
      hunks += 1;
      oldLine = Number(header[1]);
      newLine = Number(header[3]);
      // An empty side starts at 0 (`-0,0`), which is still the top of the file.
      if (oldLine > 1 || newLine > 1) startsAtTop = false;
      if (oldLine === 0) oldLine = 1;
      if (newLine === 0) newLine = 1;
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    const marker = raw[0];
    if (marker === '\\') continue;
    if (marker !== ' ' && marker !== '+' && marker !== '-') {
      // The next file's header (a pathspec matched two) or git's trailing noise ends the hunk.
      inHunk = false;
      continue;
    }
    const s = raw.slice(1);
    if (!take(budget, s)) {
      truncated = true;
      break;
    }
    if (marker === ' ') lines.push({ t: ' ', o: oldLine++, n: newLine++, s });
    else if (marker === '-') lines.push({ t: '-', o: oldLine++, s });
    else lines.push({ t: '+', n: newLine++, s });
  }
  const fullContext = !truncated && hunks <= 1 && startsAtTop;
  return { path, lines, fullContext, ...(truncated ? { truncated: true } : {}) };
}

/** A new file's text → all additions. `capped` says the text read was already cut short. */
export function addedFileDiff(path: string, content: string, capped = false): ReviewFileDiff {
  const lines: ReviewDiffLine[] = [];
  const budget: Budget = { lines: 0, chars: 0 };
  let truncated = capped;
  const body = content.endsWith('\n') ? content.slice(0, -1) : content;
  if (body !== '' || content !== '') {
    let n = 1;
    for (const line of body.split('\n')) {
      if (!take(budget, line)) {
        truncated = true;
        break;
      }
      lines.push({ t: '+', n: n++, s: line });
    }
  }
  return { path, lines, fullContext: !truncated, ...(truncated ? { truncated: true } : {}) };
}

/** A file whose text did not change (a pure rename, a mode change) → all context, same numbers both sides. */
export function unchangedFileDiff(path: string, content: string, capped = false): ReviewFileDiff {
  const added = addedFileDiff(path, content, capped);
  return { ...added, lines: added.lines.map((line): ReviewDiffLine => ({ t: ' ', o: line.n, n: line.n, s: line.s })) };
}

/** Lines added and removed in a unified diff: the rows of its hunks, never its file headers. */
export function countUnifiedDiff(diff: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  let inHunk = false;
  for (const line of diff.split('\n')) {
    if (HUNK.test(line)) inHunk = true;
    else if (!inHunk) continue;
    else if (line.startsWith('+')) additions += 1;
    else if (line.startsWith('-')) deletions += 1;
    else if (line !== '' && !line.startsWith(' ') && !line.startsWith('\\')) inHunk = false;
  }
  return { additions, deletions };
}
