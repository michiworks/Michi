type ScrollTimelineConstructor = new (options: {
  source: HTMLElement;
  axis: 'x';
}) => AnimationTimeline;

/**
 * The top bar's caption strips: the titles (`data-pane-captions`) and the
 * fills beneath them (`data-pane-caption-fills`), which move as one.
 */
const PANE_CAPTION_STRIPS = '[data-pane-captions], [data-pane-caption-fills]';

export function paneCaptionStrips(shell: ParentNode | null | undefined): HTMLElement[] {
  return shell ? Array.from(shell.querySelectorAll<HTMLElement>(PANE_CAPTION_STRIPS)) : [];
}

/** The pane a caption cell belongs to, title or fill. */
export function captionCellPane(cell: Element): string | undefined {
  const { paneCaptionId, paneCaptionFill } = (cell as HTMLElement).dataset;
  return paneCaptionId ?? paneCaptionFill;
}

/** The dashboard owns scrolling; captions are a non-scrolling projection. */
export function bindPaneCaptionScroll(strip: HTMLElement, captions: readonly HTMLElement[], moving = false) {
  const viewport = captions[0].closest<HTMLElement>('[data-pane-caption-viewport]') ?? captions[0].parentElement!;
  // motion-dom declares its own global `ScrollTimeline`; read the native one untyped.
  const Timeline = (window as unknown as { ScrollTimeline?: ScrollTimelineConstructor }).ScrollTimeline;
  let animations: Animation[] = [];
  let range = -1;

  const mirror = () => {
    for (const caption of captions) caption.style.transform = `translateX(${-strip.scrollLeft}px)`;
  };
  const updateRange = () => {
    const next = Math.max(0, strip.scrollWidth - strip.clientWidth);
    if (next === range) return;
    range = next;
    mirror();
    if (moving || !Timeline || captions.some(caption => typeof caption.animate !== 'function')) return;
    const frames = [{ transform: 'translateX(0px)' }, { transform: `translateX(${-range}px)` }];
    if (animations.length) {
      for (const animation of animations) (animation.effect as KeyframeEffect).setKeyframes(frames);
    } else {
      // A native scroll timeline follows compositor scrolling without waiting
      // for a main-thread scroll event (including trackpad momentum). Both
      // strips read the one timeline, so they never part.
      const timeline = new Timeline({ source: strip, axis: 'x' });
      animations = captions.map(caption => caption.animate(frames, { timeline, fill: 'both', easing: 'linear' }));
    }
  };
  const onScroll = () => {
    // Native timelines need no main-thread style writes while scrolling.
    if (!animations.length) mirror();
  };
  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.metaKey) return;
    const delta = event.deltaX || (event.shiftKey ? event.deltaY : 0);
    if (!delta) return;
    event.preventDefault();
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? strip.clientWidth : 1;
    strip.scrollBy({ left: delta * unit, behavior: 'instant' });
  };

  // Track animated grid widths as well as viewport resizes. Observe only the
  // pane wrappers, never transcript mutations on the streaming hot path.
  const observer = new ResizeObserver(updateRange);
  observer.observe(strip);
  for (const pane of strip.children) {
    if (pane.hasAttribute('data-node-id')) observer.observe(pane);
  }
  strip.addEventListener('scroll', onScroll, { passive: true });
  viewport.addEventListener('wheel', onWheel, { passive: false });
  updateRange();
  return () => {
    observer.disconnect();
    for (const animation of animations) animation.cancel();
    strip.removeEventListener('scroll', onScroll);
    viewport.removeEventListener('wheel', onWheel);
    for (const caption of captions) caption.style.removeProperty('transform');
  };
}
