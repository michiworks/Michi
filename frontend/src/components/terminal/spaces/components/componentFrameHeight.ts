import { PAGE_COMPONENT_LIMITS } from 'michi-shared';

/** The height a component frame starts at, which its loading block holds so the frame lands without a jump. */
export function componentFrameHeight({ initialHeight, minHeight = PAGE_COMPONENT_LIMITS.heightMin, maxHeight = PAGE_COMPONENT_LIMITS.heightMax }: {
  initialHeight?: number;
  minHeight?: number;
  maxHeight?: number;
}): number {
  return Math.max(minHeight, Math.min(maxHeight, initialHeight ?? minHeight));
}
