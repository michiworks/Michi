/** One slice of a settings summary's bar: its name in the legend and how many it holds. */
export interface SummaryPart {
  key: string;
  label: string;
  count: number;
  /** What the legend writes in place of the number ("…" while a source still lists, "—" when it can't). */
  countText?: string;
}

/** The largest parts, largest first (ties by name), and how many the rest hold together. */
export function largestParts(parts: readonly SummaryPart[], max: number): { parts: SummaryPart[]; other: number } {
  const sorted = parts.filter((part) => part.count > 0).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  return { parts: sorted.slice(0, max), other: sorted.slice(max).reduce((sum, part) => sum + part.count, 0) };
}

/** How much of the text colour slice `index` of `total` takes, in percent: evenly down from 92, never under 22. */
export function partInk(index: number, total: number): number {
  return Math.round(92 - index * Math.min(16, 70 / Math.max(1, total - 1)));
}
