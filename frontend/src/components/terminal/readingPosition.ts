/**
 * What a reader sees at the top of a transcript, or the text they selected,
 * kept so that a change of the transcript's width can put it back. The
 * transcript turns browser scroll anchoring off (overflow-anchor: none), so
 * nothing else holds the view when a branch opening beside the pane, a
 * neighbour closing or a resize rewraps the text. One commit can also lay the pane out at its old width after its
 * single-pane cap is gone (a forced layout mid-commit, such as the focused
 * Branch button unmounting), and the shorter text clamps scrollTop.
 */

/** A character of the transcript, and how far below the top edge its line starts (px). */
interface ReadingLine {
  node: Text;
  offset: number;
  top: number;
  /** Its passage, and how many characters into it: a branch marks the text it came from, which draws it in new nodes. */
  block: HTMLElement | null;
  at: number;
}

export interface ReadingPosition {
  /** The transcript's and its content column's widths when taken. */
  width: number;
  columnWidth: number;
  /** The first message drawn. */
  first: string | undefined;
  /** Read to the end. */
  atEnd: boolean;
  /** The first selected line in view, else the first line under the top fade. */
  line: ReadingLine | null;
  /** Since a widening: the start of the row `line` is in now, which is what a narrowing goes by. */
  lead: ReadingLine | null;
  /** `line` is text the reader selected. */
  selected: boolean;
  /** The innermost block at the top edge, and the message it is in. */
  block: HTMLElement | null;
  frame: HTMLElement | null;
  /** How far below the edge the block starts (px), less than 0 when it starts above it. */
  offset: number;
  /** How much of the block (0–1) is above the edge, when it starts above it. */
  share: number;
}

/** As close to the end as the transcript's follow mode counts as there. */
const END_SLACK = 24;
const BLOCK = 'p, li, pre, blockquote, h1, h2, h3, h4, h5, h6, tr, figure';

const columnWidthOf = (scroller: HTMLElement) => (scroller.firstElementChild as HTMLElement | null)?.offsetWidth ?? 0;

const firstMessageOf = (scroller: HTMLElement) => scroller.querySelector<HTMLElement>('[data-msg-id]')?.dataset.msgId;

/** A phone's open drawer makes the whole page inert: only what is off inside `frame` counts. */
function isDrawn(frame: HTMLElement, block: HTMLElement): boolean {
  const off = block.offsetHeight > 0 ? block.closest('[hidden], [inert], [data-leaving]') : block;
  return !off || !frame.contains(off);
}

/** The passages a message shows, in order: what a shut fold holds and what is leaving do not count. */
export const readingBlocks = (frame: HTMLElement) => Array.from(frame.querySelectorAll<HTMLElement>(BLOCK)).filter((block) => isDrawn(frame, block));

/** The first passage of `frame` still showing below `edge`. */
export function readingBlockAt(frame: HTMLElement, edge: number): HTMLElement | null {
  for (const block of Array.from(frame.querySelectorAll<HTMLElement>(BLOCK))) {
    if (block.getBoundingClientRect().bottom > edge && isDrawn(frame, block)) return block;
  }
  return null;
}

/** How a passage starts: enough to know it again in another element. */
export const passageStart = (block: HTMLElement) => (block.textContent ?? '').slice(0, 400).replace(/\s+/g, ' ').trim().slice(0, 120);

/**
 * The passage in the element that shows it now. A turn that ends folds its work
 * and draws its answer in new elements, with the same words. Of passages that
 * start alike it is the one as far from the end as it was: the part that was
 * taken away still holds the ones drawn with it.
 */
function drawnAgain(scroller: HTMLElement, block: HTMLElement | null, frame: HTMLElement | null): HTMLElement | null {
  if (!block || block.isConnected) return block;
  const start = passageStart(block);
  if (!start) return null;
  const alike = (root: HTMLElement) => readingBlocks(root).filter((other) => other.tagName === block.tagName && passageStart(other) === start);
  const before = alike(block.getRootNode() as HTMLElement);
  const now = alike(frame?.isConnected ? frame : scroller);
  const at = before.indexOf(block);
  return now.at(at < 0 ? -1 : Math.max(at - before.length, -now.length)) ?? null;
}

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

/** How far below the viewport's top the character's line starts, or null when it is not drawn. */
function characterTop(node: Text, offset: number): number | null {
  const start = Math.min(offset, node.length - 1);
  if (!node.isConnected || start < 0) return null;
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, start + 1);
  return range.getClientRects()[0]?.top ?? null;
}

const textsOf = (root: Node) => document.createTreeWalker(root, NodeFilter.SHOW_TEXT);

function readingLine(node: Text, offset: number, view: DOMRect): ReadingLine | null {
  const top = characterTop(node, offset);
  if (top === null || top < view.top || top >= view.bottom) return null;
  const block = node.parentElement?.closest<HTMLElement>(BLOCK) ?? null;
  let at = offset;
  if (block) {
    const texts = textsOf(block);
    for (let text = texts.nextNode() as Text | null; text && text !== node; text = texts.nextNode() as Text | null) at += text.length;
  }
  return { node, offset, top: top - view.top, block, at };
}

/** The line in the nodes that draw it now, or null when it is gone. */
function lineDrawnNow(scroller: HTMLElement, line: ReadingLine): ReadingLine | null {
  if (line.node.isConnected && line.offset < line.node.length) return line;
  const block = drawnAgain(scroller, line.block, line.block?.closest<HTMLElement>('[data-msg-id]') ?? null);
  if (!block) return null;
  const texts = textsOf(block);
  let offset = line.at;
  for (let node = texts.nextNode() as Text | null; node; node = texts.nextNode() as Text | null) {
    if (offset < node.length) return { ...line, node, offset, block };
    offset -= node.length;
  }
  return null;
}

/** The first or the last character of `range`. */
function edgeCharacter(range: Range, edge: 'start' | 'end'): { node: Text; offset: number } | null {
  const [container, at] = edge === 'start' ? [range.startContainer, range.startOffset] : [range.endContainer, range.endOffset - 1];
  if (container instanceof Text && at >= 0 && at < container.length) return { node: container, offset: at };
  const root = range.commonAncestorContainer;
  const texts = textsOf(root);
  let found: Text | null = null;
  for (let node = texts.nextNode() as Text | null; node; node = texts.nextNode() as Text | null) {
    if (!node.data.trim() || !range.intersectsNode(node) || (node === range.startContainer && range.startOffset >= node.length)
      || (node === range.endContainer && range.endOffset === 0)) continue;
    found = node;
    if (edge === 'start') break;
  }
  return found && { node: found, offset: edge === 'start' ? 0 : found.length - 1 };
}

/** The text selected in the transcript, or null. */
export function selectionIn(scroller: HTMLElement): Range | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  return scroller.contains(range.commonAncestorContainer) ? range : null;
}

/** The line to keep at a column of `columnWidth`. */
const lineAt = ({ line, lead, columnWidth: before }: ReadingPosition, columnWidth: number) => (columnWidth < before && lead) || line;

function selectedLine(scroller: HTMLElement, view: DOMRect): ReadingLine | null {
  const range = selectionIn(scroller);
  if (!range) return null;
  for (const edge of ['start', 'end'] as const) {
    const at = edgeCharacter(range, edge);
    const line = at && readingLine(at.node, at.offset, view);
    if (line) return line;
  }
  return null;
}

/** The first line a reader can make out: `fade` is how much of the top is faded over. */
function firstLine(scroller: HTMLElement, view: DOMRect, fade: number): ReadingLine | null {
  const column = scroller.firstElementChild?.getBoundingClientRect();
  if (!column || typeof document.caretRangeFromPoint !== 'function') return null;
  const edge = view.top + fade + 1;
  const caret = document.caretRangeFromPoint(column.left + 1, edge);
  let at: { node: Text; offset: number } | null = null;
  if (caret?.startContainer instanceof Text && scroller.contains(caret.startContainer)) {
    at = { node: caret.startContainer, offset: caret.startOffset };
  } else {
    // Between two passages the reader is on the next one.
    const frame = frameAt(scroller.querySelectorAll<HTMLElement>('[data-msg-id]'), edge);
    const next = frame && (readingBlockAt(frame, edge) ?? frame);
    if (next) {
      const text = document.createRange();
      text.selectNodeContents(next);
      at = edgeCharacter(text, 'start');
    }
  }
  return at && readingLine(at.node, at.offset, view);
}

/**
 * Null while the transcript is not laid out (hidden): the last position stands.
 * A line of `previous` still where it was stays the one kept: at another width
 * its row starts with other words, and going by those at every step would creep
 * up the passage as a seam is dragged.
 */
export function readReadingPosition(scroller: HTMLElement, fade = 0, previous: ReadingPosition | null = null): ReadingPosition | null {
  const width = scroller.clientWidth;
  if (width === 0) return null;
  const columnWidth = columnWidthOf(scroller);
  const atEnd = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < END_SLACK;
  const view = scroller.getBoundingClientRect();
  const selected = selectedLine(scroller, view);
  const last = previous && lineAt(previous, columnWidth);
  const before = last && lineDrawnNow(scroller, last);
  const beforeTop = before && characterTop(before.node, before.offset);
  const kept = before && beforeTop !== null && Math.abs(beforeTop - view.top - before.top) < 1 ? before : null;
  const line = selected ?? kept ?? firstLine(scroller, view, fade);
  const still = kept !== null && line === kept && previous !== null;
  const widened = still && !previous.selected && columnWidth > previous.columnWidth;
  const position = {
    width, columnWidth, first: firstMessageOf(scroller), atEnd,
    line, selected: selected !== null || (still && previous.selected),
    lead: widened ? firstLine(scroller, view, fade) : still && columnWidth === previous.columnWidth ? previous.lead : null,
    block: null, frame: null, offset: 0, share: 0,
  };
  const frame = frameAt(scroller.querySelectorAll<HTMLElement>('[data-msg-id]'), view.top);
  if (!frame) return position;
  let block = frame;
  let rect = frame.getBoundingClientRect();
  if (rect.top < view.top) {
    // A long answer across the edge: its paragraph there rewraps by itself.
    const column = (scroller.firstElementChild as HTMLElement | null)?.getBoundingClientRect();
    const hit = column ? document.elementFromPoint(column.left + column.width / 2, view.top + 1) : null;
    const under = hit && frame.contains(hit) ? hit.closest<HTMLElement>(BLOCK) : null;
    // Between two passages the reader is on the next one.
    const inner = under && frame.contains(under) ? under : readingBlockAt(frame, view.top + 1);
    if (inner) {
      block = inner;
      rect = inner.getBoundingClientRect();
    }
  }
  const offset = rect.top - view.top;
  return {
    ...position,
    block,
    frame,
    offset,
    share: offset < 0 && rect.height > 0 ? Math.min(1, -offset / rect.height) : 0,
  };
}

/** The passage was drawn again in another element since the position was taken. */
export const readingBlockRedrawn = (position: ReadingPosition | null) => !!position?.block && !position.atEnd && !position.block.isConnected;

/** Older messages were drawn above it since the position was taken. */
export const readingPagesAdded = (scroller: HTMLElement, position: ReadingPosition | null) => !!position && firstMessageOf(scroller) !== position.first;

/** The transcript or its column changed width since the position was taken. */
export function readingPositionStale(scroller: HTMLElement, position: ReadingPosition | null): boolean {
  if (!position || scroller.clientWidth === 0) return false;
  return scroller.clientWidth !== position.width || columnWidthOf(scroller) !== position.columnWidth;
}

/** How far scrollTop has to move for the reader to see what they saw when it was taken, or the end. */
export function readingPositionShift(scroller: HTMLElement, position: ReadingPosition, toEnd: boolean): number {
  if (toEnd) return scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
  const kept = readingPositionStale(scroller, position) ? lineAt(position, columnWidthOf(scroller)) : null;
  const line = kept && lineDrawnNow(scroller, kept);
  const top = line && characterTop(line.node, line.offset);
  if (line && top !== null) return top - scroller.getBoundingClientRect().top - line.top;
  const block = drawnAgain(scroller, position.block, position.frame);
  if (!block) return 0;
  const edge = scroller.getBoundingClientRect().top;
  const rect = block.getBoundingClientRect();
  // Only a new width rewraps the block; otherwise its lines are where they were in it.
  const wanted = position.share > 0 && readingPositionStale(scroller, position) ? edge - position.share * rect.height : edge + position.offset;
  return rect.top - wanted;
}
