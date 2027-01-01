const COLOR_PROPERTY = /(?:color|shadow|fill|stroke)$/;

/**
 * Ends the colour fades running now, each at its end colour. A palette change
 * is a one-frame cut (TR-38), but every element with a hover fade starts one
 * when its colour changes: hundreds at once, each sending its transition
 * events through React and restyling what is under it on every frame. Called
 * before the first frame of those fades, none of them sends an event.
 */
export function cancelColorFades(): void {
  // getAnimations() works the new styles out first, so the fades they start are in it.
  for (const animation of document.getAnimations?.() ?? []) {
    if ('transitionProperty' in animation && COLOR_PROPERTY.test(String(animation.transitionProperty))) animation.cancel();
  }
}
