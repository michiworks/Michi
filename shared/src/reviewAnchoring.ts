/**
 * Placing a stored review anchor on a file's diff, so a thread written on one revision or working tree
 * still sits on its line in another. Pure: no I/O, and the stored anchor is never rewritten; every read
 * places it again from what was stored when it was written, so it cannot drift further with each move.
 *
 * An anchor's `lineText` is the text of its lines, `startLine` to `endLine` joined with '\n'; its
 * `contextBefore` and `contextAfter` are up to three lines either side, nearest last and nearest first.
 *
 * - current: the text is still on the anchor's own lines;
 * - moved: the text is elsewhere, and one place is best by matching context lines, then by distance;
 * - changed: the text is gone, or several places tie; `line` is where the context points (the stored
 *   line when nothing matches either);
 * - missing: the file, or the anchor's side of it, is not in this diff.
 *
 * A file-level anchor (startLine 0) is current wherever its file is in the diff. An anchor whose text and
 * context were never filled in (all empty) cannot be checked: it stays on its line while that line
 * exists, and reads as changed otherwise.
 */

import type { ReviewAnchor, ReviewAnchorState, ReviewDiffLine, ReviewFileDiff } from './review';

export interface ReviewAnchorPlacement {
  state: ReviewAnchorState;
  /** The line on the anchor's side the thread belongs on now; 0 for a file-level anchor. */
  line: number;
}

/** Text by line number (1-based) on one side of a diff; undefined where the diff has no such line. */
function sideLines(lines: readonly ReviewDiffLine[], side: ReviewAnchor['side']): Array<string | undefined> {
  const out: Array<string | undefined> = [];
  for (const line of lines) {
    const number = side === 'new' ? line.n : line.o;
    if (number === undefined || line.t === (side === 'new' ? '-' : '+')) continue;
    out[number] = line.s;
  }
  return out;
}

function blockAt(text: Array<string | undefined>, start: number, length: number): string[] | null {
  const block: string[] = [];
  for (let i = 0; i < length; i += 1) {
    const value = text[start + i];
    if (value === undefined) return null;
    block.push(value);
  }
  return block;
}

function sameBlock(a: readonly string[] | null, b: readonly string[]): boolean {
  return !!a && a.length === b.length && a.every((value, index) => value === b[index]);
}

/** How many context lines agree with a block placed at `start` (contextBefore nearest last, contextAfter nearest first). */
function contextScore(text: Array<string | undefined>, start: number, length: number, anchor: ReviewAnchor): number {
  let score = 0;
  const before = anchor.contextBefore;
  for (let i = 0; i < before.length; i += 1) {
    if (text[start - before.length + i] === before[i]) score += 1;
  }
  const after = anchor.contextAfter;
  for (let i = 0; i < after.length; i += 1) {
    if (text[start + length + i] === after[i]) score += 1;
  }
  return score;
}

interface Candidate { start: number; score: number; distance: number }

/** The single best candidate by score then distance, or null on a tie. */
function best(candidates: readonly Candidate[]): Candidate | null {
  let top: Candidate | null = null;
  let tied = false;
  for (const candidate of candidates) {
    if (!top || candidate.score > top.score || (candidate.score === top.score && candidate.distance < top.distance)) {
      top = candidate;
      tied = false;
    } else if (candidate.score === top.score && candidate.distance === top.distance) {
      tied = true;
    }
  }
  return tied ? null : top;
}

/** Places `anchor` on `diff` (the anchor's file in the source being viewed; null when the source has no such file). */
export function placeReviewAnchor(anchor: ReviewAnchor, diff: ReviewFileDiff | null | undefined): ReviewAnchorPlacement {
  const stored = Math.max(0, Math.floor(anchor.startLine));
  if (!diff) return { state: 'missing', line: stored };
  const text = sideLines(diff.lines, anchor.side);
  const last = text.length - 1;
  if (stored === 0) return { state: 'current', line: 0 };
  if (last < 1) return { state: 'missing', line: stored };

  const length = Math.max(1, Math.floor(anchor.endLine) - stored + 1);
  const target = anchor.lineText.split('\n');
  const unfilled = anchor.lineText === '' && anchor.contextBefore.length === 0 && anchor.contextAfter.length === 0;
  if (unfilled) {
    return blockAt(text, stored, length) ? { state: 'current', line: stored } : { state: 'changed', line: Math.min(stored, last) };
  }
  // A block of a different height than the stored range: match the text as stored.
  const height = target.length === length ? length : target.length;
  if (sameBlock(blockAt(text, stored, height), target)) return { state: 'current', line: stored };

  const matches: Candidate[] = [];
  for (let start = 1; start + height - 1 <= last; start += 1) {
    if (sameBlock(blockAt(text, start, height), target)) {
      matches.push({ start, score: contextScore(text, start, height, anchor), distance: Math.abs(start - stored) });
    }
  }
  if (matches.length === 1) return { state: 'moved', line: matches[0].start };
  if (matches.length > 1) {
    const top = best(matches);
    // Several copies of the text and no context to tell them apart is a guess, not a move.
    if (top && top.score > 0) return { state: 'moved', line: top.start };
  }

  // The text is gone (or ambiguous): stay where the context points, if it points anywhere.
  const pointers: Candidate[] = [];
  for (let start = 1; start <= last; start += 1) {
    const score = contextScore(text, start, height, anchor);
    if (score > 0) pointers.push({ start, score, distance: Math.abs(start - stored) });
  }
  const pointed = best(pointers) ?? pointers.sort((a, b) => b.score - a.score || a.distance - b.distance)[0];
  return { state: 'changed', line: pointed ? pointed.start : Math.min(stored, last) };
}

/**
 * The anchor fields a thread stores from the file it was written on: the text of `startLine`..`endLine`
 * on `side` and up to three lines either side. Null when those lines are not in `lines`.
 */
export function anchorTextFrom(
  lines: readonly ReviewDiffLine[],
  side: ReviewAnchor['side'],
  startLine: number,
  endLine: number,
): Pick<ReviewAnchor, 'lineText' | 'contextBefore' | 'contextAfter'> | null {
  const text = sideLines(lines, side);
  const length = Math.max(1, endLine - startLine + 1);
  const block = startLine >= 1 ? blockAt(text, startLine, length) : null;
  if (!block) return null;
  const contextBefore: string[] = [];
  for (let line = startLine - 1; line >= Math.max(1, startLine - 3); line -= 1) {
    const value = text[line];
    if (value === undefined) break;
    contextBefore.unshift(value);
  }
  const contextAfter: string[] = [];
  for (let line = startLine + length; line < startLine + length + 3; line += 1) {
    const value = text[line];
    if (value === undefined) break;
    contextAfter.push(value);
  }
  return { lineText: block.join('\n'), contextBefore, contextAfter };
}
