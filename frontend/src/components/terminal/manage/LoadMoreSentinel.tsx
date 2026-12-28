import { useEffect, useRef } from 'react';

/** Asks for more rows as the end of a long list comes near the page's window (as Recent's list does). */
export function LoadMoreSentinel({ onLoadMore }: { onLoadMore: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(onLoadMore);
  latest.current = onLoadMore;
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => { if (entries.some((entry) => entry.isIntersecting)) latest.current(); },
      // Its margin grows the scroller only when that is the root.
      { root: element.closest('.wm'), rootMargin: '0px 0px 800px 0px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return <div ref={ref} aria-hidden="true" style={{ height: 1 }} />;
}
