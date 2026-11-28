/** What a Today item says about when it last changed: a new version, or its resolution. */
export interface HomeGreetingItem { changedAt: number; resolvedAt: number | null }

/** "Good morning" until noon, "Good afternoon" until six, "Good evening" after and before five. */
export function timeOfDayGreeting(now: number): string {
  const hour = new Date(now).getHours();
  if (hour >= 5 && hour < 12) return 'Good morning';
  if (hour >= 12 && hour < 18) return 'Good afternoon';
  return 'Good evening';
}

/**
 * Home's greeting: the line Michi wrote last, while it is on and what the
 * line described still stands — no Today item has changed or been resolved
 * since — else the time of day (owner, 2026-11-24, Q08: the greeting follows
 * the current state, not a fixed window).
 */
export function homeGreetingText(now: number, headline: { text: string; at: number } | null, items: readonly HomeGreetingItem[] = []): string {
  const text = headline?.text.trim();
  if (headline && text && !items.some((item) => item.changedAt > headline.at || (item.resolvedAt ?? 0) > headline.at)) return text;
  return timeOfDayGreeting(now);
}
