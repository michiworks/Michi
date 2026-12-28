import { useEffect, useState } from 'react';
import { lastInputWasTouch } from '../lib/inputModality';

/** Above this height the on-screen keyboard is up. */
export const KEYBOARD_UP_PX = 120;

/**
 * The bottom of the layout viewport the user cannot see: what the visual
 * viewport leaves out. iOS 26's floating ^ ∨ ✓ bar on an iPhone is already
 * out of it, like an iPad's shortcut bar: adding the bar again left the pane
 * composer 52px above it (owner's iPhone, 2026-12-19).
 * Positional readers use it as is, zoomed or not: under a pinch zoom it puts
 * a bottom-fixed element at the visible bottom edge. It is not a keyboard
 * reading: once iOS pans the page to the field, it shrinks while the keyboard
 * stays up.
 * `edge` is where the reader's own bottom would be with no keyboard, in the
 * same client coordinates. A fixed surface's is the layout viewport's bottom;
 * one laid out in the page passes liftEdgeOf, since its box moves when WebKit
 * scrolls the page and the layout viewport does not (owner's iPhone, 2026-12-25).
 */
export function keyboardInsetOf(viewport: VisualViewport, edge = window.innerHeight): number {
  return Math.max(0, Math.round(edge - viewport.height - viewport.offsetTop));
}

/**
 * The bottom edge an in-flow surface is lifted from: its containing block's,
 * or for a sticky one the scroller it sticks in. The layout viewport's when
 * it has neither (fixed, or not laid out).
 */
export function liftEdgeOf(surface: HTMLElement | null): number {
  let box: Element | null = null;
  if (surface && getComputedStyle(surface).position === 'sticky') {
    box = surface.parentElement;
    while (box && /^(visible|clip)?$/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
  } else if (surface) {
    box = surface.offsetParent;
  }
  // The padding box: offsets are measured inside the border.
  return box ? box.getBoundingClientRect().top + box.clientTop + box.clientHeight : window.innerHeight;
}

/** Calls `update` whenever the visible area or the page under it moves. Returns the cleanup. */
export function onVisibleAreaChange(viewport: VisualViewport, update: () => void): () => void {
  viewport.addEventListener('resize', update);
  viewport.addEventListener('scroll', update);
  // The page's own scroll only: an inner scroller's does not reach the window.
  window.addEventListener('scroll', update);
  return () => {
    viewport.removeEventListener('resize', update);
    viewport.removeEventListener('scroll', update);
    window.removeEventListener('scroll', update);
  };
}

/** How tall the visible area is above the keyboard and its bar; readers that fit a surface to the visible area use it for the height. */
export function visibleHeightOf(viewport: VisualViewport): number {
  return Math.max(0, Math.round(viewport.height));
}

/**
 * How much shorter than the layout viewport an on-screen keyboard leaves the
 * visual viewport, wherever that is panned. iOS pans it to reveal the field,
 * on focus and again when typing moves the caret into view; neither lowers
 * the keyboard. Yes/no keyboard readers (onScreenKeyboardUp,
 * useKeyboardDismiss) use this and also check the scale.
 */
export function keyboardHeightOf(viewport: VisualViewport): number {
  return Math.max(0, Math.round(window.innerHeight - viewport.height));
}

/** Whether an on-screen keyboard is up now. Pinch zoom shrinks the visual viewport too; that is not a keyboard. */
export function onScreenKeyboardUp(): boolean {
  const viewport = typeof window !== 'undefined' ? window.visualViewport : null;
  return !!viewport && Math.abs(viewport.scale - 1) <= 0.01 && keyboardHeightOf(viewport) >= KEYBOARD_UP_PX;
}

/** Whether `el` takes typing, so the on-screen keyboard comes up for it. */
export function isTextEntry(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable || el instanceof HTMLTextAreaElement) return true;
  return el instanceof HTMLInputElement && !['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit'].includes(el.type);
}

/**
 * The focused field a finger's press beside it leaves focused, so the
 * on-screen keyboard up for it stays up. Focus decides, not a viewport
 * reading: the keyboard is up while a field has focus under a finger (Done
 * and useKeyboardDismiss take focus away as it goes down), and the reading
 * the model chip took instead let an iPhone's keyboard go down.
 */
export function touchTypingField(): HTMLElement | null {
  const el = typeof document !== 'undefined' ? document.activeElement : null;
  return lastInputWasTouch() && isTextEntry(el) ? el : null;
}

/**
 * How much of the layout viewport's bottom an on-screen keyboard covers, in
 * CSS px. Mobile Safari does not resize the layout viewport for the keyboard,
 * so a bottom-fixed element needs this offset to stay above it. 0 when inactive
 * or when visualViewport is unavailable. `edge`, stable across renders, is
 * for a reader laid out in the page (keyboardInsetOf).
 */
export function useKeyboardInset(active: boolean, edge?: () => number): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const viewport = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!active || !viewport) {
      setInset(0);
      return;
    }
    const measure = () => setInset(keyboardInsetOf(viewport, edge?.()));
    measure();
    return onVisibleAreaChange(viewport, measure);
  }, [active, edge]);
  return inset;
}

/** Where a bottom-fixed panel sits above the on-screen keyboard: its bottom offset and the most it may grow. */
export interface KeyboardFit { bottom: number; maxHeight: number }

/** The fit for a surface lifted from `edge`; null while nothing covers it. */
export function keyboardFitOf(viewport: VisualViewport, edge?: number): KeyboardFit | null {
  const bottom = keyboardInsetOf(viewport, edge);
  return bottom > 0 ? { bottom, maxHeight: visibleHeightOf(viewport) - 12 } : null;
}

/** `next`, or `previous` when they are the same fit, so a state update can bail out. */
export function keepSameFit(previous: KeyboardFit | null, next: KeyboardFit | null): KeyboardFit | null {
  return previous?.bottom === next?.bottom && previous?.maxHeight === next?.maxHeight ? previous : next;
}

/**
 * The part of the layout viewport the visual viewport doesn't show at the
 * bottom: the on-screen keyboard on iOS, which overlays fixed elements instead
 * of resizing the page. Null while nothing covers the bottom edge.
 */
export function useKeyboardFit(active: boolean): KeyboardFit | null {
  const [fit, setFit] = useState<KeyboardFit | null>(null);
  useEffect(() => {
    const viewport = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!active || !viewport) {
      setFit(null);
      return;
    }
    const update = () => setFit((previous) => keepSameFit(previous, keyboardFitOf(viewport)));
    update();
    return onVisibleAreaChange(viewport, update);
  }, [active]);
  return fit;
}
