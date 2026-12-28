import { act, render } from '@testing-library/react';
import { MotionGlobalConfig, animate, motion } from 'motion/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PREFS_KEY } from '../state/prefs';
import { StandaloneMotionRoot } from './MotionRoot';
import { stillAnimationOptions, stillWebAnimations } from './reducedMotion';
import { DUR } from './tokens';

const FADE = { duration: DUR.enter, ease: 'linear' } as const;

function Fade({ shown }: { shown: boolean }) {
  return <motion.div data-testid="fade" initial={false} animate={{ opacity: shown ? 1 : 0 }} transition={FADE} />;
}

const frames = (count: number) => act(async () => {
  for (let i = 0; i < count; i += 1) await new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()); });
});

function osReducedMotion(reduce: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduce && query === '(prefers-reduced-motion: reduce)',
    media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
  }));
}

describe('reduced motion in motion', () => {
  // setupTests skips every animation; these tests need motion to run them unless Michi says otherwise.
  beforeEach(() => { MotionGlobalConfig.skipAnimations = false; });
  afterEach(() => {
    MotionGlobalConfig.skipAnimations = true;
    localStorage.clear();
    delete document.documentElement.dataset.reduceMotion;
    vi.unstubAllGlobals();
  });

  it('fades over its own time with motion on', async () => {
    const view = render(<StandaloneMotionRoot><Fade shown /></StandaloneMotionRoot>);
    view.rerender(<StandaloneMotionRoot><Fade shown={false} /></StandaloneMotionRoot>);
    await frames(2);
    expect(Number(view.getByTestId('fade').style.opacity)).toBeGreaterThan(0);
    expect(MotionGlobalConfig.skipAnimations).toBe(false);
  });

  it.each([
    ['Settings › Reduce motion', () => localStorage.setItem(PREFS_KEY, JSON.stringify({ reduceMotion: true }))],
    ['the OS setting', () => osReducedMotion(true)],
  ])('puts an opacity change down at once under %s: no fade', async (_trigger, reduce) => {
    reduce();
    const view = render(<StandaloneMotionRoot><Fade shown /></StandaloneMotionRoot>);
    view.rerender(<StandaloneMotionRoot><Fade shown={false} /></StandaloneMotionRoot>);
    await frames(2);
    expect(view.getByTestId('fade').style.opacity).toBe('0');
    // animate() calls made outside React's tree skip too.
    expect(MotionGlobalConfig.skipAnimations).toBe(true);
    const box = document.createElement('div');
    box.style.opacity = '1';
    animate(box, { opacity: 0 }, FADE);
    await frames(2);
    expect(box.style.opacity).toBe('0');
    view.unmount();
    expect(MotionGlobalConfig.skipAnimations).toBe(false);
  });
});

describe('reduced motion in element.animate', () => {
  afterEach(() => {
    delete document.documentElement.dataset.reduceMotion;
    delete (Element.prototype as { animate?: unknown }).animate;
  });

  it('takes the time out of an animation and keeps the rest', () => {
    expect(stillAnimationOptions({ duration: 280, delay: 40, easing: 'ease', fill: 'forwards', iterations: Infinity }))
      .toEqual({ duration: 0, delay: 0, endDelay: 0, easing: 'ease', fill: 'forwards', iterations: 1 });
    expect(stillAnimationOptions(360)).toEqual({ duration: 0, delay: 0, endDelay: 0, iterations: 1 });
    expect(stillAnimationOptions()).toEqual({ duration: 0, delay: 0, endDelay: 0, iterations: 1 });
  });

  it('runs every scripted animation in 0ms while reduced motion is on, and as asked while it is off', () => {
    const native = vi.fn();
    Element.prototype.animate = native as unknown as Element['animate'];
    // jsdom has no element.animate, so MotionRoot's own call installed nothing yet.
    stillWebAnimations();
    stillWebAnimations();
    const el = document.createElement('div');
    const fade = [{ opacity: 0 }, { opacity: 1 }];

    el.animate(fade, { duration: 150, easing: 'ease' });
    expect(native).toHaveBeenLastCalledWith(fade, { duration: 150, easing: 'ease' });

    document.documentElement.dataset.reduceMotion = 'on';
    el.animate(fade, { duration: 150, delay: 30, easing: 'ease', fill: 'forwards' });
    expect(native).toHaveBeenLastCalledWith(fade, { duration: 0, delay: 0, endDelay: 0, easing: 'ease', fill: 'forwards', iterations: 1 });
    el.animate(fade, 360);
    expect(native).toHaveBeenLastCalledWith(fade, { duration: 0, delay: 0, endDelay: 0, iterations: 1 });
    // A scroll-driven animation follows the scroll, not the clock.
    const scroll = { timeline: {} as AnimationTimeline, fill: 'both' as const };
    el.animate(fade, scroll);
    expect(native).toHaveBeenLastCalledWith(fade, scroll);
    expect(native).toHaveBeenCalledTimes(4);
  });
});
