import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboardLift } from './useKeyboardLift';

class FakeViewport extends EventTarget {
  height = 844;
  offsetTop = 0;
  scale = 1;
  keyboard(height: number) {
    this.height = 844 - height;
    this.dispatchEvent(new Event('resize'));
  }
}

let viewport: FakeViewport;
/** Not laid out: the lift is measured from the layout viewport's bottom. */
const NO_SURFACE = { current: null };

describe('useKeyboardLift', () => {
  beforeEach(() => {
    viewport = new FakeViewport();
    vi.stubGlobal('visualViewport', viewport);
    vi.stubGlobal('innerHeight', 844);
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone');
    document.documentElement.dataset.reduceMotion = 'on';
    localStorage.clear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete document.documentElement.dataset.reduceMotion;
  });

  it('predicts on focus, then follows the measured keyboard', () => {
    localStorage.setItem('michi:keyboardHeight', JSON.stringify({ width: window.innerWidth, height: 300 }));
    const { result, rerender } = renderHook(({ active }) => useKeyboardLift(active, NO_SURFACE), { initialProps: { active: false } });
    act(() => result.current.liftForKeyboard());
    rerender({ active: true });
    expect(result.current.keyboard?.bottom).toBe(300);
    act(() => viewport.keyboard(336));
    expect(result.current.keyboard?.bottom).toBe(336);
    expect(result.current.keyboard?.maxHeight).toBe(496);
    expect(JSON.parse(localStorage.getItem('michi:keyboardHeight')!)).toEqual({ width: window.innerWidth, height: 336 });
    act(() => vi.advanceTimersByTime(1200));
    expect(result.current.keyboard?.bottom).toBe(336);
    act(() => viewport.keyboard(0));
    expect(result.current.keyboard).toBeNull();
  });

  it('drops the predicted lift when no on-screen keyboard appears', () => {
    localStorage.setItem('michi:keyboardHeight', JSON.stringify({ width: window.innerWidth, height: 300 }));
    const { result, rerender } = renderHook(({ active }) => useKeyboardLift(active, NO_SURFACE), { initialProps: { active: false } });
    act(() => result.current.liftForKeyboard());
    rerender({ active: true });
    expect(result.current.keyboard?.bottom).toBe(300);
    act(() => vi.advanceTimersByTime(1200));
    expect(result.current.keyboard).toBeNull();
  });

  it('lowers on loss of focus even while the viewport still reports a keyboard', () => {
    const { result, rerender } = renderHook(({ active }) => useKeyboardLift(active, NO_SURFACE), { initialProps: { active: true } });
    act(() => viewport.keyboard(336));
    expect(result.current.keyboard?.bottom).toBe(336);
    rerender({ active: false });
    expect(result.current.keyboard).toBeNull();
  });

  it('lays the surface out once and slides it there', async () => {
    delete document.documentElement.dataset.reduceMotion;
    const el = document.createElement('div');
    const played: { keyframes: Keyframe[]; startTime: number | null; cancel: () => void }[] = [];
    el.animate = ((keyframes: Keyframe[]) => {
      const animation = { keyframes, startTime: null, cancel: vi.fn(), ready: Promise.resolve(), effect: { getComputedTiming: () => ({ progress: 0 }) } };
      played.push(animation);
      return animation;
    }) as unknown as typeof el.animate;
    const ref = { current: el };
    const lifts: (number | undefined)[] = [];
    const { result, rerender } = renderHook(({ active }) => {
      const lift = useKeyboardLift(active, ref);
      lifts.push(lift.keyboard?.bottom);
      return lift;
    }, { initialProps: { active: true } });
    act(() => viewport.keyboard(336));
    // The field has the caret: the slide is written to the element.
    expect(result.current.keyboard?.bottom).toBe(336);
    expect(el.style.transform).toBe('translateY(336px)');
    expect(played).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(el.style.transform).toBe('');
    rerender({ active: false });
    expect(played.map(a => a.keyframes[0].transform)).toEqual(['translateY(-336px)']);
    expect([...new Set(lifts)]).toEqual([undefined, 336]);
  });

  it('leaves non-iOS geometry immediate and does not predict a keyboard for it', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android');
    const { result } = renderHook(() => useKeyboardLift(true, NO_SURFACE));
    act(() => result.current.liftForKeyboard());
    expect(result.current.keyboard).toBeNull();
    act(() => viewport.keyboard(300));
    expect(result.current.keyboard?.bottom).toBe(300);
  });

  it('does not predict a keyboard under pinch zoom and cancels a pending timer on unmount', () => {
    localStorage.setItem('michi:keyboardHeight', JSON.stringify({ width: window.innerWidth, height: 300 }));
    const { result, unmount } = renderHook(() => useKeyboardLift(true, NO_SURFACE));
    viewport.scale = 2;
    act(() => result.current.liftForKeyboard());
    expect(result.current.keyboard).toBeNull();
    viewport.scale = 1;
    act(() => result.current.liftForKeyboard());
    expect(result.current.keyboard?.bottom).toBe(300);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  describe('for a surface laid out in a page WebKit scrolls', () => {
    let page: { scrollTop: number };
    let writes: number[];
    let paneHeight: number;
    /** A surface absolute in a pane that fills the page, so its box moves up with the page's scroll. */
    const surface = () => {
      const pane = document.createElement('div');
      Object.defineProperty(pane, 'clientHeight', { get: () => paneHeight });
      pane.getBoundingClientRect = () => new DOMRect(0, -page.scrollTop, 440, paneHeight);
      const card = document.createElement('div');
      Object.defineProperty(card, 'offsetParent', { value: pane });
      return { current: card };
    };
    /** WebKit's push: the page scrolls, then says so. `keeps` makes it ignore the way back. */
    const push = (by: number, keeps = false) => {
      let top = by;
      Object.defineProperty(page, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => { writes.push(value); if (!keeps) top = value; } });
      act(() => { window.dispatchEvent(new Event('scroll')); });
    };
    const nextFrame = () => act(() => { vi.advanceTimersByTime(20); });
    beforeEach(() => {
      paneHeight = 844;
      writes = [];
      page = document.createElement('div');
      Object.defineProperty(document, 'scrollingElement', { configurable: true, get: () => page });
    });
    afterEach(() => { delete (document as { scrollingElement?: unknown }).scrollingElement; });

    it('puts the page back once and keeps the lift', () => {
      const ref = surface();
      const lifts: (number | undefined)[] = [];
      const { result } = renderHook(() => {
        const lift = useKeyboardLift(true, ref);
        lifts.push(lift.keyboard?.bottom);
        return lift;
      });
      act(() => viewport.keyboard(336));
      expect(result.current.keyboard?.bottom).toBe(336);
      lifts.length = 0;
      push(207);
      nextFrame();
      expect(page.scrollTop).toBe(0);
      // The write's own scroll event asks for nothing more.
      act(() => { window.dispatchEvent(new Event('scroll')); });
      nextFrame();
      expect(writes).toEqual([0]);
      expect(result.current.keyboard?.bottom).toBe(336);
      // The card did not dip for the scroll being undone.
      expect(lifts.filter((lift) => lift !== 336)).toEqual([]);
    });

    it('fits the lift to the page where it is when WebKit keeps the scroll', () => {
      const ref = surface();
      const { result } = renderHook(() => useKeyboardLift(true, ref));
      act(() => viewport.keyboard(336));
      push(207, true);
      nextFrame();
      expect(result.current.keyboard?.bottom).toBe(129);
      nextFrame();
      expect(writes).toEqual([0]);
    });

    it('fits the predicted lift the same way', () => {
      localStorage.setItem('michi:keyboardHeight', JSON.stringify({ width: window.innerWidth, height: 300 }));
      const ref = surface();
      const { result } = renderHook(() => useKeyboardLift(true, ref));
      act(() => result.current.liftForKeyboard());
      expect(result.current.keyboard?.bottom).toBe(300);
      push(207, true);
      nextFrame();
      expect(result.current.keyboard?.bottom).toBe(93);
    });

    it('drops the prediction when the host resizes the page for its keyboard', () => {
      localStorage.setItem('michi:keyboardHeight', JSON.stringify({ width: window.innerWidth, height: 300 }));
      const ref = surface();
      const { result } = renderHook(() => useKeyboardLift(true, ref));
      act(() => result.current.liftForKeyboard());
      expect(result.current.keyboard?.bottom).toBe(300);
      vi.stubGlobal('innerHeight', 508);
      paneHeight = 508;
      act(() => viewport.keyboard(336));
      expect(result.current.keyboard).toBeNull();
    });

    it('leaves the page alone without focus or under a pinch zoom', () => {
      const ref = surface();
      const { rerender } = renderHook(({ active }) => useKeyboardLift(active, ref), { initialProps: { active: false } });
      push(207);
      nextFrame();
      viewport.scale = 2;
      rerender({ active: true });
      push(207);
      nextFrame();
      expect(writes).toEqual([]);
    });
  });
});
