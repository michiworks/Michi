import { animate } from 'motion/react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { KEYBOARD_MOVE } from '../motion/tokens';
import { KEYBOARD_UP_PX, keepSameFit, keyboardFitOf, keyboardHeightOf, liftEdgeOf, onVisibleAreaChange, type KeyboardFit } from './useKeyboardInset';
import { prefersReducedMotion } from './useReducedMotion';

const HEIGHT_KEY = 'michi:keyboardHeight';
/** A hardware keyboard can focus the field without opening an on-screen keyboard. */
const EXPECT_MS = 1200;

export function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

function rememberedHeight(): number {
  try {
    const saved = JSON.parse(localStorage.getItem(HEIGHT_KEY) ?? 'null') as { width?: number; height?: number } | null;
    if (saved?.width === window.innerWidth && typeof saved.height === 'number'
      && Number.isFinite(saved.height) && saved.height >= KEYBOARD_UP_PX) return saved.height;
  } catch {
    // Storage can be unavailable; use the first-open estimate.
  }
  return Math.round(window.screen.height * 0.42);
}

/** The lift a tap predicts, before the viewport reports the keyboard. */
interface Prediction {
  /** The visual viewport as the keyboard should leave it. */
  viewport: VisualViewport;
  /** Its height at the tap. */
  before: number;
  fit: KeyboardFit | null;
}

/** The page itself when it has scrolled, which an app shell's never should. A pinch-zoomed page is the user's to pan. */
function strayedPage(viewport: VisualViewport): Element | null {
  const page = document.scrollingElement;
  return page && page.scrollTop !== 0 && Math.abs(viewport.scale - 1) <= 0.01 ? page : null;
}

/**
 * The lift that puts an in-flow `surface` (absolute in its pane, or sticky in
 * its page) on the keyboard: the same fit as sheets and other keyboard
 * surfaces, measured from the box the surface is laid out in (liftEdgeOf). A
 * phone composer whose focus avoids iOS's pan needs to start rising before
 * Safari reports the viewport change, so its tap can predict the last keyboard
 * height. Transcript clearance follows the returned fit through onKeyboardLift.
 *
 * WebKit can still scroll the page to the caret before the lift lands, and
 * leaves it there with the top bar off screen. While `active` the page goes
 * back to its top: the lifted surface is already in view.
 */
export function useKeyboardLift(active: boolean, surface: RefObject<HTMLElement | null>): { keyboard: KeyboardFit | null; liftForKeyboard: () => void } {
  const [measured, setMeasured] = useState<KeyboardFit | null>(null);
  const [expected, setExpected] = useState<Prediction | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) {
      setMeasured(null);
      return;
    }
    const measure = () => {
      const edge = liftEdgeOf(surface.current);
      setMeasured((previous) => keepSameFit(previous, keyboardFitOf(viewport, edge)));
      setExpected((previous) => {
        // A host that resizes the page for its keyboard has made the room itself: nothing is left to predict.
        if (!previous || viewport.height <= previous.before - KEYBOARD_UP_PX) return null;
        const fit = keepSameFit(previous.fit, keyboardFitOf(previous.viewport, edge));
        return fit === previous.fit ? previous : { ...previous, fit };
      });
    };
    let frame = 0;
    // One write per scroll event, and the lift is measured after it, so the
    // surface never moves for a scroll that is being undone. If WebKit keeps
    // the scroll, no event follows and the lift fits the page where it is.
    const follow = () => {
      if (frame) return;
      if (!strayedPage(viewport)) {
        measure();
        return;
      }
      frame = requestAnimationFrame(() => {
        frame = 0;
        const page = strayedPage(viewport);
        if (page) page.scrollTop = 0;
        measure();
      });
    };
    follow();
    const stop = onVisibleAreaChange(viewport, follow);
    return () => {
      stop();
      cancelAnimationFrame(frame);
    };
  }, [active, surface]);
  useEffect(() => {
    if (!active || measured) {
      clearTimeout(timer.current);
      setExpected(null);
    }
    const viewport = window.visualViewport;
    if (!active || !measured || !viewport || !isIOS() || Math.abs(viewport.scale - 1) > 0.01) return;
    const height = keyboardHeightOf(viewport);
    if (height < KEYBOARD_UP_PX) return;
    try {
      localStorage.setItem(HEIGHT_KEY, JSON.stringify({ width: window.innerWidth, height }));
    } catch {
      // The next tap can still use the first-open estimate.
    }
  }, [active, measured]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const liftForKeyboard = useCallback(() => {
    const viewport = window.visualViewport;
    if (!isIOS() || !viewport || Math.abs(viewport.scale - 1) > 0.01) return;
    // The same geometry before the first actual viewport report.
    const predicted = {
      height: window.innerHeight - rememberedHeight(),
      offsetTop: viewport.offsetTop,
      scale: 1,
    } as VisualViewport;
    setExpected({ viewport: predicted, before: viewport.height, fit: keyboardFitOf(predicted, liftEdgeOf(surface.current)) });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setExpected(null), EXPECT_MS);
  }, [surface]);

  const target = active ? measured ?? expected?.fit : null;
  const bottom = target?.bottom ?? 0;
  const maxHeight = target?.maxHeight ?? 0;
  const [keyboard, setKeyboard] = useState<KeyboardFit | null>(null);
  const current = useRef(0);
  useLayoutEffect(() => {
    const write = (px: number) => {
      current.current = px;
      setKeyboard(px > 0 ? { bottom: px, maxHeight } : null);
    };
    if (current.current === bottom || !isIOS() || prefersReducedMotion()) {
      write(bottom);
      return;
    }
    const motion = animate(current.current, bottom, {
      duration: KEYBOARD_MOVE.duration,
      ease: KEYBOARD_MOVE.ease,
      onUpdate: write,
    });
    return () => motion.stop();
  }, [bottom, maxHeight]);
  return { keyboard, liftForKeyboard };
}
