/**
 * How a read shows diffs to the model, and how quoted code is matched back to
 * them. The model sees every line with its side and number; unchanged
 * stretches far from a change fold to one line, and a read stops adding files
 * past its budget, so what it was not shown is listed as not checked.
 */

import { createHash } from 'node:crypto';
import type { ReviewDiffLine, ReviewFileDiff } from 'michi-shared';
import { inertText } from 'michi-shared';

/** All the diff text one call shows the model. */
export const DIFF_BUDGET_CHARS = 120_000;
/** Unchanged lines kept on each side of a change. */
const CONTEXT_LINES = 12;
const MAX_LINE_CHARS = 400;

/** Whitespace-insensitive text of a line, as quotes are compared. */
export function normalizeCode(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** The number a line has on `side`, when it is on that side. */
export function lineOn(line: ReviewDiffLine, side: 'old' | 'new'): number | undefined {
  if (side === 'new') return line.t === '-' ? undefined : line.n;
  return line.t === '+' ? undefined : line.o;
}

function lineLabel(line: ReviewDiffLine): string {
  if (line.t === '-') return `o${line.o ?? '?'}`;
  if (line.t === '+') return `n${line.n ?? '?'}`;
  return `n${line.n ?? '?'}`;
}

/** Indexes of the lines worth showing: changes and CONTEXT_LINES either side; the rest fold. */
function shownIndexes(lines: readonly ReviewDiffLine[]): boolean[] {
  const shown = lines.map(() => false);
  lines.forEach((line, index) => {
    if (line.t === ' ') return;
    for (let at = Math.max(0, index - CONTEXT_LINES); at <= Math.min(lines.length - 1, index + CONTEXT_LINES); at++) shown[at] = true;
  });
  return shown;
}

/** One file as the model reads it: `n12 + text` per line, `… 30 unchanged lines` for a fold. */
export function renderFileDiff(diff: ReviewFileDiff): string {
  const shown = shownIndexes(diff.lines);
  const out: string[] = [];
  let folded = 0;
  diff.lines.forEach((line, index) => {
    if (!shown[index]) { folded++; return; }
    if (folded) { out.push(`… ${folded} unchanged lines`); folded = 0; }
    const text = line.s.length > MAX_LINE_CHARS ? `${line.s.slice(0, MAX_LINE_CHARS)}…` : line.s;
    out.push(`${lineLabel(line).padEnd(6)} ${line.t} ${text}`);
  });
  if (folded) out.push(`… ${folded} unchanged lines`);
  if (diff.truncated) out.push('… (the rest of this file was not loaded)');
  return out.join('\n');
}

/** The diffs that fit the budget, rendered, and the paths left out. */
export function renderDiffs(diffs: readonly ReviewFileDiff[], budget = DIFF_BUDGET_CHARS): { shown: { path: string; text: string }[]; omitted: string[] } {
  const shown: { path: string; text: string }[] = [];
  const omitted: string[] = [];
  let used = 0;
  for (const diff of diffs) {
    const text = renderFileDiff(diff);
    if (used + text.length > budget) { omitted.push(diff.path); continue; }
    used += text.length;
    shown.push({ path: diff.path, text });
  }
  return { shown, omitted };
}

/** Lines of a quote worth matching: non-empty, normalized, the diff markers a model may copy dropped. */
export function quoteLines(quote: string): string[] {
  return quote.split('\n')
    .map((line) => normalizeCode(line.replace(/^\s*[on]\d+\s+[+\- ]\s/, '').replace(/^[+-](?=\s)/, '')))
    .filter((line) => line.replace(/\s/g, '').length >= 3);
}

/** Whether a quoted line is this diff line: the same text, or (for a long enough quote) part of it. */
export function quoteMatches(quoted: string, line: string): boolean {
  const text = normalizeCode(line);
  if (text === quoted) return true;
  const inert = normalizeCode(inertText(line));
  if (inert === quoted) return true;
  return quoted.length >= 8 && (text.includes(quoted) || inert.includes(quoted));
}

/** Indexes, in the diff, of the visible lines on `side` a quote's first line matches; exact matches first. */
export function findQuote(diff: ReviewFileDiff, side: 'old' | 'new', quote: string): number[] {
  const [first, ...rest] = quoteLines(quote);
  if (!first) return [];
  const candidates: { index: number; exact: boolean }[] = [];
  diff.lines.forEach((line, index) => {
    if (lineOn(line, side) === undefined || !quoteMatches(first, line.s)) return;
    // The quote's other lines must follow within a few lines on the same side.
    const after = diff.lines.slice(index + 1, index + 1 + rest.length * 3 + 3).filter((l) => lineOn(l, side) !== undefined);
    if (!rest.every((wanted) => after.some((l) => quoteMatches(wanted, l.s)))) return;
    candidates.push({ index, exact: normalizeCode(line.s) === first });
  });
  return [...candidates.filter((c) => c.exact), ...candidates.filter((c) => !c.exact)].map((c) => c.index);
}

/** Whether a quote names code anywhere in these diffs (either side). */
export function quoteInDiffs(diffs: readonly ReviewFileDiff[], quote: string, path?: string): boolean {
  return diffs.some((diff) => (!path || diff.path === path)
    && (findQuote(diff, 'new', quote).length > 0 || findQuote(diff, 'old', quote).length > 0));
}

/** A short stable hash of the diffs read. */
export function hashDiffs(diffs: readonly ReviewFileDiff[]): string {
  const hash = createHash('sha256');
  for (const diff of diffs) {
    hash.update(diff.path).update('\0');
    for (const line of diff.lines) hash.update(`${line.t}${line.o ?? ''}:${line.n ?? ''}:${line.s}\n`);
  }
  return hash.digest('hex').slice(0, 16);
}
