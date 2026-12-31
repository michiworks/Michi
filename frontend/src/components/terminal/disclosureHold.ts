import { EASE, LINE_MOTION, cssBezier } from '../../motion/tokens';

const DISCLOSURE_RELEASE = { duration: LINE_MOTION.drawerClose * 1000, easing: cssBezier(EASE.drawer) };

/**
 * The box's content height with the hold still on: the bottom of its last
 * child in flow, from layout offsets, so the followers a drawer slides
 * (transforms) count where they will land.
 */
function naturalHeight(box: HTMLElement): number {
  const child = lastInFlow(box);
  if (!child) return 0;
  const top = child.offsetParent === box ? child.offsetTop : child.offsetTop - box.offsetTop;
  return top + child.offsetHeight + (parseFloat(getComputedStyle(child).marginBottom) || 0) + givenBackAtEnd(child) + (parseFloat(getComputedStyle(box).paddingBottom) || 0);
}

function lastInFlow(box: HTMLElement): HTMLElement | null {
  for (let child = box.lastElementChild; child; child = child.previousElementSibling) {
    if (!(child instanceof HTMLElement) || child.offsetParent === null) continue;
    const { position } = getComputedStyle(child);
    if (position !== 'absolute' && position !== 'fixed') return child;
  }
  return null;
}

/**
 * A ground that shuts with its drawer (useLineDrawer) gives the height it still
 * has back as a negative bottom margin. At the very end of `box` that margin
 * leaves through the bottoms of the plain blocks around it, whose own heights
 * do not show it.
 */
function givenBackAtEnd(box: HTMLElement): number {
  for (let around = box, el = lastInFlow(box); el; around = el, el = lastInFlow(el)) {
    const { display, paddingBottom, borderBottomWidth } = getComputedStyle(around);
    if (display !== 'block' || parseFloat(paddingBottom) || parseFloat(borderBottomWidth)) return 0;
    const margin = parseFloat(getComputedStyle(el).marginBottom) || 0;
    if (margin < 0) return margin;
  }
  return 0;
}

/** Capture the old height before the click and resolve its destination after React commits. */
export function holdForDisclosure(box: HTMLElement, unshownRoom: number, onClose: () => void): () => void {
  const held = box.offsetHeight;
  const from = { minHeight: `${held}px` };
  // Start on the same document timeline as the drawer's slide and its followers.
  const hold = box.animate([from, from], DISCLOSURE_RELEASE);
  const frame = requestAnimationFrame(() => {
    const natural = naturalHeight(box);
    const room = Math.max(0, held - natural - unshownRoom);
    if (!room) {
      hold.cancel();
      return;
    }
    // Release only the space the click removed. A body tweening its own height,
    // or a reply growing during the close, keeps contributing its live height.
    (hold.effect as KeyframeEffect).setKeyframes([
      { paddingBottom: `${room}px`, composite: 'add' },
      { paddingBottom: '0px', composite: 'add' },
    ]);
    hold.onfinish = onClose;
  });
  return () => {
    cancelAnimationFrame(frame);
    hold.onfinish = null;
    hold.cancel();
  };
}

/** Step details grow below the clicked row and keep the reader at that row. */
export function keepsDisclosureRow(element: Element) {
  return element.closest('.steps-card') !== null;
}

function neededContentHeight(scroller: HTMLElement, content: HTMLElement) {
  // scrollHeight includes a last child's collapsed margin; that margin may leave with the disclosure.
  const viewBottom = scroller.getBoundingClientRect().top + scroller.clientTop + scroller.clientHeight;
  const padding = parseFloat(getComputedStyle(scroller).paddingBottom) || 0;
  return Math.max(0, Math.ceil(viewBottom - padding - content.getBoundingClientRect().top));
}

/** Keep just enough of the content below a closing row that the browser can still represent scrollTop. */
export function keepDisclosureRoom(scroller: HTMLElement, content: HTMLElement) {
  if (scroller.scrollTop > 0) content.style.minHeight = `${neededContentHeight(scroller, content)}px`;
}

/** Give that room back as the reader scrolls up. */
export function trimDisclosureRoom(scroller: HTMLElement, content: HTMLElement) {
  const needed = scroller.scrollTop > 0 ? neededContentHeight(scroller, content) : 0;
  if (!needed) content.style.minHeight = '';
  else if (needed < parseFloat(content.style.minHeight)) content.style.minHeight = `${needed}px`;
}
