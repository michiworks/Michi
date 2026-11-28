import { useSyncExternalStore } from 'react';
import { boundChatOfPane, boundReviewPaneId } from '../../../state/boundReviewPanes';

/** Below this strip width a chat and its Review cannot sit side by side at a readable width each. */
export const REVIEW_PAIR_MIN_WIDTH = 720;

const NO_SHEETS: ReadonlySet<string> = new Set();

/**
 * The bound Reviews that cover their chat's slot instead of taking a track:
 * all of them while the strip is too narrow for a pair, none before it has a
 * measured width.
 */
export function reviewSheetIds(panes: readonly string[], stripWidth: number): ReadonlySet<string> {
  if (stripWidth <= 0 || stripWidth >= REVIEW_PAIR_MIN_WIDTH) return NO_SHEETS;
  const sheets = panes.filter((id) => {
    const chat = boundChatOfPane(id);
    return chat !== null && panes.includes(chat);
  });
  return sheets.length ? new Set(sheets) : NO_SHEETS;
}

/**
 * A chat under its Review's sheet lays out at the default width: a width saved
 * for the pair (⤢ narrows the chat) is not the slot's. Both strips apply it.
 */
export function withoutCoveredWidths<T extends number | undefined>(
  widths: readonly T[],
  ids: readonly string[],
  sheets: ReadonlySet<string>,
): readonly (T | undefined)[] {
  if (!sheets.size) return widths;
  return widths.map((width, i) => (sheets.has(boundReviewPaneId(ids[i])) ? undefined : width));
}

/**
 * The dashboard strip decides which Reviews are sheets; the top bar's caption
 * strip, which lays its tracks out from the same pane list, reads the same set
 * so both strips leave the sheets out.
 */
let current: ReadonlySet<string> = NO_SHEETS;
const listeners = new Set<() => void>();

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

export function setReviewSheetIds(next: ReadonlySet<string>): void {
  if (next === current || sameSet(next, current)) return;
  current = next.size ? next : NO_SHEETS;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const read = () => current;

export function useReviewSheetIds(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, read, read);
}
