/**
 * Where a changed place of a made page's file is now (docs/features/bots.md,
 * "Comments on what it made"). The backend swaps a version into the file and a
 * window previews one with the same search, so what is previewed is what is
 * written.
 */
import type { WorkEdit } from './botWork';

type Place = Pick<WorkEdit, 'before' | 'versions' | 'picked' | 'lead' | 'trail'>;

/** The words of one version; -1 is how it was before. */
export const editVersion = (edit: Place, version: number): string | undefined => (version === -1 ? edit.before : edit.versions[version]);

function every(text: string, words: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + 1)) found.push(at);
  return found;
}

/** How many characters next to it are still the ones it was changed beside. */
function beside(text: string, start: number, end: number, { lead, trail }: Place): number {
  let before = 0;
  while (before < lead.length && text[start - 1 - before] === lead[lead.length - 1 - before]) before++;
  let after = 0;
  while (after < trail.length && text[end + after] === trail[after]) after++;
  return before + after;
}

/**
 * The picked version in `text`; null when the words there are others now, or
 * when they stand in several places and nothing tells which one is meant.
 */
export function editPlace(text: string, edit: Place): { start: number; end: number } | null {
  const words = editVersion(edit, edit.picked);
  if (words === undefined) return null;
  if (!words) {
    // Nothing is there now: only what stood on both sides says where.
    const sides = edit.lead + edit.trail, at = sides ? every(text, sides) : [];
    return at.length === 1 ? { start: at[0]! + edit.lead.length, end: at[0]! + edit.lead.length } : null;
  }
  const at = every(text, words);
  if (at.length === 0) return null;
  const ranked = at.map((start) => ({ start, near: beside(text, start, start + words.length, edit) })).sort((a, b) => b.near - a.near);
  if (ranked.length > 1 && ranked[0]!.near === ranked[1]!.near) return null;
  return { start: ranked[0]!.start, end: ranked[0]!.start + words.length };
}

/** `text` with another version in that place; null as for editPlace, or when there is no such version. */
export function withEditVersion(text: string, edit: Place, version: number): string | null {
  const words = editVersion(edit, version);
  const place = words === undefined ? null : editPlace(text, edit);
  return place ? text.slice(0, place.start) + words + text.slice(place.end) : null;
}
