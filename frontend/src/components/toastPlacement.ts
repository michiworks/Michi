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
    if (box.height === 0 || box.top >= viewportHeight || box.bottom < viewportHeight * DOCKED_FROM) continue;
    top = Math.min(top, box.top);
  }
  return Math.max(0, Math.round(viewportHeight - top));
}
