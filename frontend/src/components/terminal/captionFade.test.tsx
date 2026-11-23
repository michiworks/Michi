/**
 * useCaptionFade places the mask of the top bar's titles' layer where the
 * right cluster begins: the titles fade out over CAPTION_FADE before it, and
 * nothing is masked while the cluster lies beyond the captions (a docked
 * panel). It measures the layer itself, on resize only; scrolling moves
 * neither box.
 */
import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { CAPTION_FADE, captionFadeStart, useCaptionFade } from './captionFade';

type Rect = { left: number; width: number };
const H = vi.hoisted(() => ({
  layer: { left: 300, width: 1140 } as Rect,
  cluster: { left: 1322, width: 118 } as Rect,
  resized: [] as Array<() => void>,
  observed: [] as Element[],
  stopped: 0,
}));

function Bar({ enabled }: { enabled: boolean }) {
  const layer = useRef<HTMLDivElement>(null);
  useCaptionFade(layer, enabled);
  return (
    <div className="terminal-topbar">
      <div data-pane-caption-viewport="">
        <div data-caption-titles="" ref={layer} />
      </div>
      <div className="terminal-topbar-right" />
    </div>
  );
}

function mount(enabled = true) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function measure(this: HTMLElement) {
    const { left, width } = this.hasAttribute('data-caption-titles') ? H.layer : H.cluster;
    return { left, width, height: 44, top: 0, right: left + width, bottom: 44, x: left, y: 0, toJSON: () => ({}) };
  });
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { H.resized.push(callback); }
    observe(element: Element) { H.observed.push(element); }
    disconnect() { H.stopped += 1; }
  });
  const view = render(<Bar enabled={enabled} />);
  const layer = view.container.querySelector<HTMLElement>('[data-caption-titles]')!;
  const mask = () => ({
    fading: layer.hasAttribute('data-caption-fade'),
    start: layer.style.getPropertyValue('--caption-fade-start'),
    end: layer.style.getPropertyValue('--caption-fade-end'),
  });
  const resize = () => act(() => { for (const callback of H.resized) callback(); });
  return { ...view, layer, mask, resize };
}

afterEach(() => {
  // Unmount first: the hook's own cleanup runs against this test's stubs and counts.
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  H.layer = { left: 300, width: 1140 };
  H.cluster = { left: 1322, width: 118 };
  H.resized = [];
  H.observed = [];
  H.stopped = 0;
});

describe('captionFadeStart', () => {
  it('starts the fade CAPTION_FADE before the cluster, in the layer\'s own coordinates', () => {
    expect(captionFadeStart({ left: 300, width: 1140 }, 1322)).toBe(1322 - CAPTION_FADE - 300);
    expect(captionFadeStart({ left: 300.4, width: 1140 }, 1322.2)).toBe(1006);
  });

  it('starts at the layer\'s edge when the cluster covers its start', () => {
    expect(captionFadeStart({ left: 300, width: 1140 }, 305)).toBe(0);
  });

  it('fades nothing when the cluster lies beyond the layer', () => {
    expect(captionFadeStart({ left: 300, width: 900 }, 1200)).toBeNull();
    expect(captionFadeStart({ left: 300, width: 900 }, 1322)).toBeNull();
    expect(captionFadeStart({ left: 300, width: 900 }, 1199)).toBe(1199 - CAPTION_FADE - 300);
  });
});

describe('useCaptionFade', () => {
  it('masks the titles from CAPTION_FADE before the cluster to its left edge', () => {
    const { mask } = mount();
    expect(mask()).toEqual({ fading: true, start: '1006px', end: `${1006 + CAPTION_FADE}px` });
    expect(H.observed.map(element => element.getAttribute('class') ?? element.getAttributeNames()[0]))
      .toEqual(['data-caption-titles', 'terminal-topbar-right', 'terminal-topbar']);
  });

  it('measures from the layer\'s own edge, wherever the layer starts in its viewport', () => {
    H.layer = { left: 340, width: 1100 };
    expect(mount().mask()).toEqual({ fading: true, start: '966px', end: `${966 + CAPTION_FADE}px` });
  });

  it('follows the layer and the cluster when either resizes', () => {
    const { mask, resize } = mount();
    H.cluster = { left: 1280, width: 160 };
    resize();
    expect(mask()).toEqual({ fading: true, start: '964px', end: `${964 + CAPTION_FADE}px` });
    H.layer = { left: 52, width: 1388 };
    resize();
    expect(mask()).toEqual({ fading: true, start: '1212px', end: `${1212 + CAPTION_FADE}px` });
  });

  it('lifts the mask while a docked panel puts the cluster beyond the captions, and puts it back', () => {
    const { mask, resize } = mount();
    H.layer = { left: 300, width: 700 };
    resize();
    expect(mask()).toEqual({ fading: false, start: '', end: '' });
    H.layer = { left: 300, width: 1140 };
    resize();
    expect(mask().fading).toBe(true);
  });

  it('does nothing while disabled, and clears what it placed when it stops', () => {
    expect(mount(false).mask()).toEqual({ fading: false, start: '', end: '' });
    cleanup();
    const { mask, rerender } = mount();
    expect(mask().fading).toBe(true);
    rerender(<Bar enabled={false} />);
    expect(mask()).toEqual({ fading: false, start: '', end: '' });
    expect(H.stopped).toBe(1);
  });
});
