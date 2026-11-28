/**
 * Chromium features Michi switches off, merged into `--disable-features`
 * before the app is ready (a repeated switch would replace the earlier one).
 *
 * VSync-aligned presentation (macOS): Chromium holds frames that handle
 * interaction until the next DisplayLink callback, and sometimes presents one
 * without its backdrop-filter layers, so ⌘K, menus and modals lose their glass
 * for a frame, over and over. Turning it off stopped the same single-frame
 * flashes in another Electron app (pingdotgg/t3code#25552). Chromium 146
 * (Electron 41) called it VSyncAlignedPresent; Chromium 156 (Electron 45) has
 * VSyncAlignedPresentation and VSyncAlignedPresentationForScrolling, and both
 * are listed. Chromium ignores names it doesn't know. A workaround, not a fix,
 * and the flag may go away.
 * MICHI_KEEP_VSYNC_PRESENTATION=1 keeps Chromium's default, to compare.
 *
 * Michi used to turn off DefaultANGLEMetal and SkiaGraphite under window
 * vibrancy, moving ANGLE to its OpenGL backend, because the Metal backend now
 * and then let macOS show a frame without the overlays drawn over a streaming
 * transcript. Chromium has since removed ANGLE's OpenGL backend on macOS and
 * Skia Graphite needs Metal: on Electron 45.2.3 (Chromium 156), turning off
 * SkiaGraphite or passing --use-angle=gl crashes the GPU process until
 * Chromium disables GPU acceleration, and DefaultANGLEMetal no longer exists.
 * Turning window glass off (Settings → Appearance, see windowGlass.ts) is what
 * stops those frames.
 */
export const GLASS_FLICKER_FEATURES = ['VSyncAlignedPresentation', 'VSyncAlignedPresentationForScrolling'] as const;

export function michiDisabledFeatures(
  platform: string,
  env: Record<string, string | undefined>,
): string[] {
  if (platform !== 'darwin') return [];
  if (env.MICHI_KEEP_VSYNC_PRESENTATION === '1') return [];
  return [...GLASS_FLICKER_FEATURES];
}

/** `existing` (a `--disable-features` value, possibly empty) plus `add`, without duplicates. */
export function mergeFeatureList(existing: string, add: readonly string[]): string {
  const features = existing.split(',').map((feature) => feature.trim()).filter(Boolean);
  for (const feature of add) if (!features.includes(feature)) features.push(feature);
  return features.join(',');
}
