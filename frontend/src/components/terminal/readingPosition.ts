/**
 * What a reader sees at the top of a transcript, kept so that a change of the
 * transcript's width can put it back. The transcript turns browser scroll
 * anchoring off (overflow-anchor: none), so nothing else holds the view when a
 * branch opening beside the pane, a neighbour closing or a resize rewraps the
 * text. One commit can also lay the pane out at its old width after its
 * single-pane cap is gone (a forced layout mid-commit, such as the focused
 * Branch button unmounting), and the shorter text clamps scrollTop.
 */
export interface ReadingPosition {
  /** The transcript's and its content column's widths when taken. */
  width: number;
  columnWidth: number;
  /** Read to the end: stays at the end. */
  atEnd: boolean;
  /** The innermost block at the top edge. */
  block: HTMLElement | null;
  /** How far below the edge the block starts (px), or 0 when it starts above it. */
  offset: number;
  /** How much of the block (0–1) is above the edge, when it starts above it. */
  share: number;
}

/** As close to the end as the transcript's follow mode counts as there. */
const END_SLACK = 24;
const BLOCK = 'p, li, pre, blockquote, h1, h2, h3, h4, h5, h6, tr, figure';

const columnWidthOf = (scroller: HTMLElement) => (scroller.firstElementChild as HTMLElement | null)?.offsetWidth ?? 0;

/** The first message frame still showing below `edge` (frames run top to bottom). */
function frameAt(frames: NodeListOf<HTMLElement>, edge: number): HTMLElement | null {
  let low = 0;
  let high = frames.length - 1;
  let found: HTMLElement | null = null;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (frames[mid].getBoundingClientRect().bottom > edge) {
      found = frames[mid];
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }
  return found;
}

/** Null while the transcript is not laid out (hidden): the last position stands. */
export function readReadingPosition(scroller: HTMLElement): ReadingPosition | null {
  const width = scroller.clientWidth;
  if (width === 0) return null;
  const columnWidth = columnWidthOf(scroller);
  const atEnd = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < END_SLACK;
  const position = { width, columnWidth, atEnd, block: null, offset: 0, share: 0 };
  if (atEnd) return position;
  const view = scroller.getBoundingClientRect();
  const frame = frameAt(scroller.querySelectorAll<HTMLElement>('[data-msg-id]'), view.top);
  if (!frame) return position;
  let block = frame;
  let rect = frame.getBoundingClientRect();
  if (rect.top < view.top) {
    // A long answer across the edge: its paragraph there rewraps by itself.
    const column = (scroller.firstElementChild as HTMLElement | null)?.getBoundingClientRect();
    const hit = column ? document.elementFromPoint(column.left + column.width / 2, view.top + 1) : null;
    const inner = hit && frame.contains(hit) ? hit.closest<HTMLElement>(BLOCK) : null;
    if (inner && frame.contains(inner)) {
      block = inner;
      rect = inner.getBoundingClientRect();
    }
  }
  const offset = rect.top - view.top;
  return {
    ...position,
    block,
    offset: Math.max(0, offset),
    share: offset < 0 && rect.height > 0 ? Math.min(1, -offset / rect.height) : 0,
  };
}

/** The transcript or its column changed width since the position was taken. */
export function readingPositionStale(scroller: HTMLElement, position: ReadingPosition | null): boolean {
  if (!position || scroller.clientWidth === 0) return false;
  return scroller.clientWidth !== position.width || columnWidthOf(scroller) !== position.columnWidth;
}

/** How far scrollTop has to move for the reader to see what they saw when it was taken. */
export function readingPositionShift(scroller: HTMLElement, position: ReadingPosition): number {
  if (position.atEnd) return scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
  if (!position.block?.isConnected) return 0;
  const edge = scroller.getBoundingClientRect().top;
  const rect = position.block.getBoundingClientRect();
  const wanted = position.share > 0 ? edge - position.share * rect.height : edge + position.offset;
  return rect.top - wanted;
}
