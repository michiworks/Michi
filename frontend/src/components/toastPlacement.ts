import { prefersReducedMotion } from '../hooks/useReducedMotion';
import { keyboardSlideOffset } from '../motion/keyboardSlide';

/**
 * Phones show toasts at the bottom, where the thumb reaches Undo (owner,
 * 2026-11-23). A docked Composer lives there too, and a toast must never
 * cover what the user types in, so a toast stands above the highest
 * on-screen region marked `data-notice-avoid` that reaches the lower part
 * of the window. Panes behind the shown one are inert and do not count.
 */
const DOCKED_FROM = 0.6;

/** How much of the window's bottom a phone toast leaves clear, in CSS px: 0 when no docked Composer is on screen. */
export function phoneToastClearance(root: ParentNode = document, viewportHeight = window.innerHeight): number {
  let top = viewportHeight;
  for (const region of root.querySelectorAll<HTMLElement>('[data-notice-avoid]')) {
    if (region.closest('[inert]')) continue;
    const box = region.getBoundingClientRect();
    // Where a Composer riding the keyboard comes to rest.
    const slide = keyboardSlideOffset(region);
    if (box.height === 0 || box.top - slide >= viewportHeight || box.bottom - slide < viewportHeight * DOCKED_FROM) continue;
    top = Math.min(top, box.top - slide);
  }
  return Math.max(0, Math.round(viewportHeight - top));
}

/** Observe avoid regions only while a phone toast is visible. Typing updates its bottom in one step. */
export function followPhoneToast(host: HTMLElement) {
  let clearance = 0;
  let slide: Animation | undefined;
  const place = (timing?: KeyframeAnimationOptions) => {
    const next = phoneToastClearance();
    if (next === clearance) return;
    const stack = timing && !prefersReducedMotion() ? host.querySelector('[data-sonner-toaster]') : null;
    const oldTop = stack?.getBoundingClientRect().top;
    slide?.cancel();
    host.style.setProperty('--app-toast-clear', `${next}px`);
    if (stack && oldTop !== undefined) {
      const dy = oldTop - stack.getBoundingClientRect().top;
      slide = stack.animate?.([{ translate: `0 ${dy}px` }, { translate: '0 0' }], timing);
    }
    clearance = next;
  };
  const resize = () => place();
  const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize);
  const observed = new Set<Element>();
  const bind = () => {
    const regions = new Set(document.querySelectorAll('[data-notice-avoid]'));
    for (const el of observed) if (!regions.has(el)) { sizes?.unobserve(el); observed.delete(el); }
    for (const el of regions) if (!observed.has(el)) { sizes?.observe(el); observed.add(el); }
    place();
  };
  const regions = new MutationObserver(records => {
    if (records.some(record => record.type === 'attributes' || [...record.addedNodes, ...record.removedNodes].some(
      node => node instanceof Element && (node.matches('[data-notice-avoid]') || node.querySelector('[data-notice-avoid]'))))) bind();
  });
  const morph = (event: Event) => {
    if (event.target instanceof Element && observed.has(event.target) && !event.target.closest('[inert]')) {
      place((event as CustomEvent<KeyframeAnimationOptions>).detail);
    }
  };
  let showing = false;
  const sync = () => {
    const visible = !!host.querySelector('[data-sonner-toast]');
    if (visible === showing) return;
    showing = visible;
    if (visible) {
      regions.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['inert'] });
      bind();
    } else {
      regions.disconnect(); sizes?.disconnect(); observed.clear(); slide?.cancel();
    }
  };
  const toasts = new MutationObserver(sync);
  toasts.observe(host, { childList: true, subtree: true });
  document.addEventListener('michi:composer-morph', morph);
  const windowResize = () => { if (showing) place(); };
  window.addEventListener('resize', windowResize);
  sync();
  return () => {
    toasts.disconnect(); regions.disconnect(); sizes?.disconnect(); slide?.cancel();
    document.removeEventListener('michi:composer-morph', morph);
    window.removeEventListener('resize', windowResize);
    host.style.removeProperty('--app-toast-clear');
  };
}
