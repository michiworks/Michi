import { useLayoutEffect, useRef } from 'react';

/** Air between the thumb and the list's top and bottom edges. */
const TRACK_PAD = 3;
const MIN_THUMB = 24;
const SCROLLBAR_LINGER_MS = 700;

/** Last scroll offset of each keyed list, for the life of the page. */
const savedScrollTop = new Map<string, number>();

/**
 * A sidebar list with its own scroll thumb instead of the native scrollbar.
 *
 * macOS overlay scrollbars float above the content and take no room, so
 * `scrollbar-gutter` cannot keep them off the rows: while scrolling, the thumb
 * covered the running rail every row draws at its right edge (right 2–5px).
 * This thumb is a 2px strip flush with the edge, beside the rail.
 *
 * It only shows the position. The sidebar's resize handle owns the rightmost
 * 8px and sits above the list, so the thumb is not draggable, as the native
 * bar under that handle was not. The list still scrolls by wheel, touch and
 * keyboard. Each list reveals its thumb while it scrolls.
 *
 * A keyed list remembers where it was left when the drawer closed or the
 * view changed. The phone drawer can start at the top on Home and still
 * remember where the user picked a conversation for the next open.
 */
export function SidebarScroller({ className, children, scrollKey, restoreScroll = true, ...rest }: React.HTMLAttributes<HTMLDivElement> & {
  scrollKey?: string;
  restoreScroll?: boolean;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    const view = viewRef.current;
    const thumb = thumbRef.current;
    if (!frame || !view || !thumb) return;

    if (scrollKey !== undefined) {
      view.scrollTop = restoreScroll ? savedScrollTop.get(scrollKey) ?? 0 : 0;
    }

    let range = 0;
    let travel = 0;
    const place = () => {
      if (scrollKey !== undefined) savedScrollTop.set(scrollKey, view.scrollTop);
      if (range <= 0) return;
      const top = TRACK_PAD + travel * Math.min(1, Math.max(0, view.scrollTop / range));
      thumb.style.transform = `translateY(${top}px)`;
    };
    let hideTimer: number | undefined;
    const onScroll = () => {
      place();
      frame.setAttribute('data-scrolling', '');
      window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(() => frame.removeAttribute('data-scrolling'), SCROLLBAR_LINGER_MS);
    };
    const measure = () => {
      range = view.scrollHeight - view.clientHeight;
      if (range <= 1) {
        range = 0;
        frame.removeAttribute('data-overflow');
        return;
      }
      const track = view.clientHeight - TRACK_PAD * 2;
      const size = Math.max(MIN_THUMB, Math.round((track * view.clientHeight) / view.scrollHeight));
      travel = track - size;
      thumb.style.height = `${size}px`;
      frame.setAttribute('data-overflow', '');
      place();
    };

    let frameId = 0;
    const scheduleMeasure = () => {
      if (frameId) return;
      frameId = requestAnimationFrame(() => { frameId = 0; measure(); });
    };
    // The list's own box and each top-level child: a group expanding or a
    // row arriving changes scrollHeight without resizing the list itself.
    const resize = new ResizeObserver(scheduleMeasure);
    const observeAll = () => {
      resize.disconnect();
      resize.observe(view);
      for (const child of view.children) resize.observe(child);
    };
    const children = new MutationObserver(() => { observeAll(); scheduleMeasure(); });
    observeAll();
    children.observe(view, { childList: true });
    view.addEventListener('scroll', onScroll, { passive: true });
    measure();
    return () => {
      window.clearTimeout(hideTimer);
      frame.removeAttribute('data-scrolling');
      cancelAnimationFrame(frameId);
      resize.disconnect();
      children.disconnect();
      view.removeEventListener('scroll', onScroll);
    };
  }, [scrollKey, restoreScroll]);

  return (
    <div ref={frameRef} className="sb-scroller">
      <div ref={viewRef} className={['sb-scroller__view', className].filter(Boolean).join(' ')} {...rest}>
        {children}
      </div>
      <div ref={thumbRef} className="sb-scroller__thumb" aria-hidden />
    </div>
  );
}
