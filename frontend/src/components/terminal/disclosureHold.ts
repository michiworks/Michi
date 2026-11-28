/**
 * A disclosure that closes near the end of the transcript shortens it, and the
 * browser lowers scrollTop to the new end: everything above, the clicked
 * toggle too, drops under the pointer. Disclosures scroll nothing when they
 * close (docs/design/motion.md TR-18, TR-19), so a click on one holds the
 * content column at its height. The hold keeps only what keeps the view where
 * it is: none of it after a close away from the end, and less as the reader
 * scrolls back up or content grows back into it.
 */

/** How long after a disclosure click the hold re-measures every frame: an opening or closing animates its height for `DUR.expand` (260 ms). */
export const DISCLOSURE_HOLD_SETTLE_MS = 600;

export function holdColumn(column: HTMLElement): void {
  column.style.minHeight = `${column.offsetHeight}px`;
}

/**
 * Shrinks the hold to the column height that keeps scrollTop reachable, or
 * drops it. Returns true when measuring without the hold had moved scrollTop
 * and it was put back, so the caller can mark that scroll as its own.
 */
export function relaxColumnHold(scroller: HTMLElement, column: HTMLElement): boolean {
  if (!column.style.minHeight) return false;
  const top = scroller.scrollTop;
  const needed = top + scroller.clientHeight - (scroller.scrollHeight - column.offsetHeight);
  column.style.minHeight = '';
  if (column.offsetHeight + 0.5 < needed) column.style.minHeight = `${needed}px`;
  if (scroller.scrollTop === top) return false;
  scroller.scrollTop = top;
  return true;
}
