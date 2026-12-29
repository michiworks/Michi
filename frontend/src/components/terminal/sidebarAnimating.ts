// Shared module-level flag flipped by the Sidebar's `michi:sidebar-animating`
// event. While true, every pane skips ResizeObserver-driven reflow work so
// the sidebar's width transition stays smooth even with many tabs open.
// Each pane registers a flush callback that runs once when the flag clears.
export const sidebarAnimatingRef = { current: false };
export const animationEndCallbacks = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('michi:sidebar-animating', (e) => {
    const animating = (e as CustomEvent<{ animating: boolean }>).detail.animating;
    sidebarAnimatingRef.current = animating;
    if (!animating) {
      // Flush queued resize-driven work after the next paint so the layout has
      // settled to its final width before observers re-measure.
      requestAnimationFrame(() => {
        for (const cb of animationEndCallbacks) cb();
      });
    }
  });
}
