import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindPaneCaptionScroll, captionCellPane, paneCaptionStrips } from './paneCaptionScroll';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

function setup(native = false, moving = false) {
  const strip = document.createElement('div');
  // As the top bar has them: the fills beneath, the titles in a layer of their own.
  const viewport = document.createElement('div');
  viewport.setAttribute('data-pane-caption-viewport', '');
  const fills = document.createElement('div');
  fills.setAttribute('data-pane-caption-fills', '');
  const layer = document.createElement('div');
  const captions = document.createElement('div');
  captions.setAttribute('data-pane-captions', '');
  const pane = document.createElement('div');
  pane.dataset.nodeId = 'a';
  strip.append(pane);
  layer.append(captions);
  viewport.append(fills, layer);
  document.body.append(strip, viewport);
  const width = vi.spyOn(strip, 'scrollWidth', 'get').mockReturnValue(2400);
  vi.spyOn(strip, 'clientWidth', 'get').mockReturnValue(1000);
  strip.scrollLeft = 320;
  strip.scrollBy = vi.fn();
  let resize!: ResizeObserverCallback;
  const disconnect = vi.fn();
  const observe = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { resize = callback; }
    observe = observe;
    disconnect = disconnect;
  });
  const timeline = {};
  const Timeline = vi.fn(function () { return timeline; });
  vi.stubGlobal('ScrollTimeline', native ? Timeline : undefined);
  const cancel = vi.fn();
  const setKeyframes = vi.fn();
  for (const element of [captions, fills]) {
    element.animate = vi.fn(() => ({ cancel, effect: { setKeyframes } }) as unknown as Animation);
  }
  const dispose = bindPaneCaptionScroll(strip, paneCaptionStrips(viewport), moving);
  return { strip, captions, fills, layer, viewport, width, resize: () => resize([], {} as ResizeObserver),
    disconnect, observe, Timeline, timeline, cancel, setKeyframes, dispose };
}

describe('pane caption scrolling', () => {
  it('finds both strips, and the pane of a cell in either', () => {
    const { captions, fills, viewport, dispose } = setup();
    expect(paneCaptionStrips(viewport)).toEqual([fills, captions]);
    expect(paneCaptionStrips(null)).toEqual([]);
    const title = document.createElement('div');
    title.dataset.paneCaptionId = 'a';
    const fill = document.createElement('div');
    fill.dataset.paneCaptionFill = 'b';
    expect([captionCellPane(title), captionCellPane(fill), captionCellPane(viewport)]).toEqual(['a', 'b', undefined]);
    dispose();
  });

  it('initializes restored positions and mirrors only from the dashboard', () => {
    const { strip, captions, fills, dispose } = setup();
    expect(captions.style.transform).toBe('translateX(-320px)');
    expect(fills.style.transform).toBe('translateX(-320px)');
    strip.scrollLeft = 780;
    strip.dispatchEvent(new Event('scroll'));
    expect(captions.style.transform).toBe('translateX(-780px)');
    expect(fills.style.transform).toBe('translateX(-780px)');
    expect(captions.scrollLeft).toBe(0);
    captions.dispatchEvent(new Event('scroll'));
    expect(strip.scrollLeft).toBe(780);
    dispose();
  });

  it('binds the native animation to the dashboard and updates resized ranges', () => {
    const { strip, captions, fills, Timeline, timeline, width, resize, setKeyframes, dispose, cancel } = setup(true);
    // One timeline for both strips, so the fills and the titles never part.
    expect(Timeline).toHaveBeenCalledOnce();
    expect(Timeline).toHaveBeenCalledWith({ source: strip, axis: 'x' });
    for (const element of [captions, fills]) {
      expect(element.animate).toHaveBeenCalledWith([
        { transform: 'translateX(0px)' }, { transform: 'translateX(-1400px)' },
      ], { timeline, fill: 'both', easing: 'linear' });
    }
    strip.scrollLeft = 500;
    strip.dispatchEvent(new Event('scroll'));
    expect(captions.style.transform).toBe('translateX(-320px)');
    width.mockReturnValue(2800);
    resize();
    expect(setKeyframes).toHaveBeenCalledTimes(2);
    expect(setKeyframes).toHaveBeenLastCalledWith([
      { transform: 'translateX(0px)' }, { transform: 'translateX(-1800px)' },
    ]);
    expect(captions.animate).toHaveBeenCalledTimes(1);
    expect(fills.animate).toHaveBeenCalledTimes(1);
    dispose();
    expect(cancel).toHaveBeenCalledTimes(2);
    expect([captions.style.transform, fills.style.transform]).toEqual(['', '']);
  });

  it.each([
    [{ deltaX: -75 }, -75],
    [{ deltaY: 60, shiftKey: true }, 60],
    [{ deltaX: 2, deltaMode: 1 }, 32],
    [{ deltaX: -1, deltaMode: 2 }, -1000],
  ])('routes horizontal title input to the single scroll owner: %o', (options, left) => {
    const { strip, captions, dispose } = setup();
    // Over a title, inside the titles' layer: the viewport's one listener takes it, once.
    const wheel = new WheelEvent('wheel', { ...options, cancelable: true, bubbles: true });
    captions.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(true);
    expect(strip.scrollBy).toHaveBeenCalledOnce();
    expect(strip.scrollBy).toHaveBeenCalledWith({ left, behavior: 'instant' });
    dispose();
  });

  it('does not hijack vertical scrolling or zoom gestures', () => {
    const { strip, viewport, dispose } = setup();
    for (const options of [{ deltaY: 60 }, { deltaX: 60, ctrlKey: true }, { deltaX: 60, metaKey: true }]) {
      const wheel = new WheelEvent('wheel', { ...options, cancelable: true });
      viewport.dispatchEvent(wheel);
      expect(wheel.defaultPrevented).toBe(false);
    }
    expect(strip.scrollBy).not.toHaveBeenCalled();
    dispose();
  });
});
