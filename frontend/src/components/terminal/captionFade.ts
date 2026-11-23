import { useLayoutEffect, type RefObject } from 'react';

/**
 * Caption cells run on beneath the top bar's right cluster, and their titles
 * must not show through its icons. The cell's own colour has to stay: it sinks
 * with pane focus, which cell lies there changes with scroll, and in the
 * docked layout it is see-through, so no painted cover can match it.
 *
 * So a caption is two cells in two strips that move together (Topbar.tsx):
 * its fill (background, focus recede, rule) and, over it, its title. The
 * titles' strip lies in a layer that does not scroll, and that layer carries
 * a CSS mask: opaque up to CAPTION_FADE before the cluster, clear from the
 * cluster's left edge on. The fills are not masked, so beneath the icons each
 * cell keeps its colour, and the mask stays put while the titles scroll
 * beneath it on the compositor.
 *
 * Nothing here filters, or reads the page behind it. On macOS Chromium draws
 * a window as separate CoreAnimation layers only while nothing on it has a
 * backdrop-filter or a reference (SVG `url()`) filter; one such element puts
 * the whole window into a single surface, and under window glass that surface
 * flickered while a pane streamed and painted late while scrolling. Until
 * 2026-11-17 the cluster had a backdrop filter, then the strip an SVG filter;
 * a mask keeps the layers. docs/validation/2026-11-18-caption-title-layer.md
 */
export const CAPTION_FADE = 16;

/**
 * Where the titles' fade begins, in px from the left edge of the titles'
 * layer, for a cluster whose left edge is at `clusterLeft`; null when the
 * cluster lies beyond the layer (a docked panel) and nothing needs fading.
 */
export function captionFadeStart(layer: { left: number; width: number }, clusterLeft: number): number | null {
  if (clusterLeft >= layer.left + layer.width) return null;
  return Math.max(0, Math.round(clusterLeft - CAPTION_FADE - layer.left));
}

/**
 * Places the mask of the titles' layer (`[data-caption-titles]`, index.css)
 * where the right cluster begins, in the layer's own coordinates. Measured
 * when the layer, the cluster or the top bar resizes; scrolling moves none of
 * them. The cluster is pinned to the top bar's right edge, so it moves with
 * the bar's width (the window's) or its own. The layer's left edge moves with
 * the sidebar, which changes the layer's width too; a dock that changed by
 * the same amount in the same frame would hide that, and nothing does so
 * today. The two properties it writes are registered as not inherited, so the
 * titles inside are not restyled.
 */
export function useCaptionFade(layerRef: RefObject<HTMLElement | null>, enabled: boolean): void {
  useLayoutEffect(() => {
    const layer = layerRef.current;
    const bar = layer?.closest<HTMLElement>('.terminal-topbar');
    const cluster = bar?.querySelector<HTMLElement>('.terminal-topbar-right');
    if (!enabled || !layer || !bar || !cluster) return undefined;
    const clear = () => {
      layer.removeAttribute('data-caption-fade');
      layer.style.removeProperty('--caption-fade-start');
      layer.style.removeProperty('--caption-fade-end');
    };
    let placed: number | null | undefined;
    const place = () => {
      const start = captionFadeStart(layer.getBoundingClientRect(), cluster.getBoundingClientRect().left);
      if (start === placed) return;
      placed = start;
      if (start === null) {
        clear();
        return;
      }
      layer.style.setProperty('--caption-fade-start', `${start}px`);
      layer.style.setProperty('--caption-fade-end', `${start + CAPTION_FADE}px`);
      layer.setAttribute('data-caption-fade', '');
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(layer);
    observer.observe(cluster);
    observer.observe(bar);
    return () => {
      observer.disconnect();
      clear();
    };
  }, [layerRef, enabled]);
}
