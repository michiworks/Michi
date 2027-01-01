import { frameDeadline } from '../../lib/frameDeadline';
import { cssBezier, DUR, EASE } from '../../motion/tokens';

/** What a file's view is made of: its lines as source; as Markdown its blocks, and the items and rows of its lists and tables. */
const PARTS = ['.file-line', '> :not(ul, ol, table, :has(table))', '> :is(ul, ol) > li', '> :is(table, :has(table)) tr']
  .map((part) => (part.startsWith('>') ? `.file-markdown > .prose ${part}` : part)).join();
/** The blocks around a part take their real height only once they are near the view (content-visibility), so it is put in place again for this long. */
const HOLD_MS = 130;
/** What a new version changed stays tinted this long before it fades. */
const TINT_HOLD_MS = 2000;

const partsOf = (scroller: HTMLElement) => Array.from(scroller.querySelectorAll<HTMLElement>(PARTS));

/** The first part that is not wholly above `edge`. They come in order, so few of them are measured. */
function firstBelow(parts: readonly HTMLElement[], edge: number): number {
  let low = 0;
  let high = parts.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (parts[middle].getBoundingClientRect().bottom <= edge) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The part at the top of the view, and how far under the view's top edge it starts. */
export interface ReadingPart { index: number; offset: number }

export function readingPart(scroller: HTMLElement): ReadingPart | undefined {
  const parts = partsOf(scroller);
  if (parts.length === 0) return undefined;
  const edge = scroller.getBoundingClientRect().top;
  const index = firstBelow(parts, edge);
  return { index, offset: parts[index].getBoundingClientRect().top - edge };
}

/** Scrolls until `part` starts `offset` under the view's top edge, and keeps it there while the blocks around it settle. */
function holdPart(scroller: HTMLElement, part: HTMLElement, offset: () => number): () => void {
  let frame = 0;
  const inTime = frameDeadline(HOLD_MS);
  const put = () => {
    const away = part.getBoundingClientRect().top - scroller.getBoundingClientRect().top - offset();
    if (Math.abs(away) >= 1) scroller.scrollTop += away;
    if (inTime()) frame = requestAnimationFrame(put);
  };
  put();
  return () => cancelAnimationFrame(frame);
}

/** Back to the part that was being read, in the same version of the file. */
export function returnToPart(scroller: HTMLElement, reading: ReadingPart): () => void {
  const part = partsOf(scroller)[reading.index];
  return part ? holdPart(scroller, part, () => reading.offset) : () => {};
}

/** Puts a source line in the middle of the view. */
export function centreLine(scroller: HTMLElement, line: number): (() => void) | null {
  const part = scroller.querySelector<HTMLElement>(`.file-line[data-line="${line}"]`);
  return part && holdPart(scroller, part, () => Math.max(0, (scroller.clientHeight - part.getBoundingClientRect().height) / 2));
}

/** How many parts two versions share at their start and, past those, at their end. */
export function sharedEnds(before: readonly string[], after: readonly string[]): { prefix: number; suffix: number } {
  const most = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < most && before[prefix] === after[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < most - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix += 1;
  return { prefix, suffix };
}

const textsOf = (parts: readonly HTMLElement[]) => parts.map((part) => part.textContent ?? '');

/** The parts in view, from the top. */
function inView(scroller: HTMLElement, parts: readonly HTMLElement[]): ReadingPart[] {
  const view = scroller.getBoundingClientRect();
  const seen: ReadingPart[] = [];
  if (parts.length === 0) return seen;
  for (let index = firstBelow(parts, view.top); index < parts.length; index++) {
    const { top } = parts[index].getBoundingClientRect();
    if (top >= view.bottom) break;
    seen.push({ index, offset: top - view.top });
  }
  return seen;
}

/** How many parts on each side of two alike ones are compared to tell which of several is the same one. */
const NEIGHBOURS = 8;

/** Where a part of the old version is in the new one, or -1: with the most of its neighbours around it, then the nearest. */
function findAgain(before: readonly string[], after: readonly string[], index: number, { prefix, suffix }: { prefix: number; suffix: number }): number {
  if (index < prefix) return index;
  if (before.length - index <= suffix) return after.length - (before.length - index);
  let best = -1;
  let bestScore = 0;
  for (let at = prefix; at < after.length - suffix; at++) {
    if (after[at] !== before[index]) continue;
    let score = 1;
    for (const step of [-1, 1]) {
      for (let away = step; Math.abs(away) <= NEIGHBOURS && after[at + away] !== undefined && after[at + away] === before[index + away]; away += step) score += 1;
    }
    if (score > bestScore || (score === bestScore && Math.abs(at - index) < Math.abs(best - index))) { best = at; bestScore = score; }
  }
  return best;
}

/** What is on screen before a new version replaces it. */
export interface FileBefore { texts: string[]; seen: ReadingPart[]; atTop: boolean }

export function readBefore(scroller: HTMLElement): FileBefore {
  const parts = partsOf(scroller);
  return { texts: textsOf(parts), seen: inView(scroller, parts), atTop: scroller.scrollTop === 0 };
}

/**
 * A new version is on screen: what was being read stays where it was, and what
 * changed in view is tinted for a moment. Returns what stops the first.
 */
export function settleNewVersion(scroller: HTMLElement, before: FileBefore): () => void {
  const parts = partsOf(scroller);
  const texts = textsOf(parts);
  if (parts.length === 0 || before.texts.length === 0) return () => {};
  const ends = sharedEnds(before.texts, texts);
  let stop = () => {};
  // The first part in view that the new version still has; a blank one says nothing of where it is.
  for (const { index, offset } of before.atTop ? [] : before.seen) {
    const now = before.texts[index].trim() ? findAgain(before.texts, texts, index, ends) : -1;
    if (now < 0) continue;
    stop = holdPart(scroller, parts[now], () => offset);
    break;
  }
  const old = new Set(before.texts.slice(ends.prefix, before.texts.length - ends.suffix));
  for (const { index } of inView(scroller, parts)) {
    if (index >= ends.prefix && index < texts.length - ends.suffix && texts[index].trim() && !old.has(texts[index])) tint(parts[index]);
  }
  return stop;
}

function tint(part: HTMLElement): void {
  part.animate?.([{ backgroundColor: 'color-mix(in srgb, var(--term-digest) 22%, transparent)', offset: 0 }],
    { duration: DUR.slow * 1000, delay: TINT_HOLD_MS, fill: 'backwards', easing: cssBezier(EASE.out) });
}
