import { useEffect, type RefObject } from 'react';

/** Keep `<meta name="theme-color">` (browser chrome, the iOS status-bar band)
 *  and the phone's root background equal to the top bar's own colour, so the
 *  band above the app and the overscroll below it read as part of it.
 *  index.html seeds the meta from the saved palette for the first frame.
 *  Re-reads after paint whenever `phone` or `deps` change (page, palette).
 *  The background goes on the elements themselves: a custom property written
 *  on <html> restyles every element in the page. */
export function useThemeColorSync(bar: RefObject<HTMLElement | null>, phone: boolean, deps: readonly unknown[]) {
  useEffect(() => {
    const el = bar.current;
    if (!el || typeof window === 'undefined' || typeof requestAnimationFrame === 'undefined') return;
    const frame = requestAnimationFrame(() => {
      const roots = [document.documentElement, document.body];
      if (!phone) for (const root of roots) root.style.removeProperty('background-color');
      const color = getComputedStyle(el).backgroundColor;
      if (!color || color === 'transparent' || color === 'rgba(0, 0, 0, 0)') return;
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
      if (phone) for (const root of roots) root.style.backgroundColor = color;
    });
    return () => cancelAnimationFrame(frame);
    // The caller lists what can change the bar's colour.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone, ...deps]);
}
