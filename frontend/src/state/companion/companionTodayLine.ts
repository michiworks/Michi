import { useSyncExternalStore } from 'react';
import type { CompanionItemDto } from 'michi-shared';
import type { CompanionTodayEntry } from './companionToday';
import type { ChatNodeState } from '../chatTypes';
import { waitEndedHere } from '../endedWaits';

/**
 * The line over an item opened from Today's Needs you (owner 2026-12-23, "one
 * at a time" without a page of its own): which item is on screen, and what
 * the line last let go ("Reviewed … · Undo", "Answered …"). Per window and in
 * memory only: a reload starts without a line, and nothing is written to
 * storage or sent to the backend.
 */

/** One Needs you item as the line counts it: the item, and the title its row (or its line in a group) shows. */
export interface CompanionTodayStep {
  item: CompanionItemDto;
  title: string;
}

/** The item on screen, as it was when Today's open path opened it. */
export interface CompanionTodayLineOpen {
  item: CompanionItemDto;
  /** The conversation it opened in; null for one that opens elsewhere (a link, a scheduled run, a corner card). */
  nodeId: string | null;
}

/**
 * What the line last let go. `Reviewed` is the line's own Done and can be
 * taken back; `Answered` is an approval or a question answered in the
 * conversation, which cannot.
 */
export interface CompanionTodayLineNote {
  word: 'Reviewed' | 'Answered';
  id: string;
  version?: string;
  title: string;
}

export interface CompanionTodayLineState {
  open: CompanionTodayLineOpen | null;
  note: CompanionTodayLineNote | null;
}

const NONE: CompanionTodayLineState = Object.freeze({ open: null, note: null });
let state: CompanionTodayLineState = NONE;
const listeners = new Set<() => void>();

function set(next: CompanionTodayLineState): void {
  if (next.open === state.open && next.note === state.note) return;
  state = next.open || next.note ? next : NONE;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getCompanionTodayLine(): CompanionTodayLineState {
  return state;
}

export function useCompanionTodayLine(): CompanionTodayLineState {
  return useSyncExternalStore(subscribe, getCompanionTodayLine, getCompanionTodayLine);
}

/** Today's open path opened this item (a row's click, or the line's previous and next). */
export function noteCompanionTodayItemOpened(item: CompanionItemDto, nodeId: string | null): void {
  set({ open: { item, nodeId }, note: state.note });
}

export function setCompanionTodayLineNote(note: CompanionTodayLineNote | null): void {
  set({ open: state.open, note });
}

/** The user left the item (its pane closed, another conversation opened): the line goes, with what it said. */
export function leaveCompanionTodayItem(): void {
  set(NONE);
}

/** @internal Test isolation only. */
export function resetCompanionTodayLineForTests(): void {
  state = NONE;
  listeners.clear();
}

/**
 * Needs you's items one by one, in Today's own order: its rows from the top
 * (the spilled ones after the shown ones), and a group's items as the group
 * lists them. The count is the one Today's header shows.
 */
export function companionTodaySteps(rows: readonly CompanionTodayEntry[]): CompanionTodayStep[] {
  return rows.flatMap((entry) => (entry.members
    ? entry.members.map((member) => ({ item: member.items[0], title: member.title }))
    : entry.items.map((item) => ({ item, title: entry.title }))));
}

/** Where the open item stands among the steps; null when it is not one of them. */
export function companionTodayLinePlace(steps: readonly CompanionTodayStep[], id: string | null | undefined): {
  index: number;
  count: number;
  previous: CompanionTodayStep | null;
  next: CompanionTodayStep | null;
} | null {
  const index = id ? steps.findIndex((step) => step.item.id === id) : -1;
  if (index < 0) return null;
  return { index, count: steps.length, previous: steps[index - 1] ?? null, next: steps[index + 1] ?? null };
}

/**
 * What this window saw happen to the open item's wait, when the item is a
 * conversation that waits for an approval or an answer (Today's
 * michi_waiting rows): `answered` when it was answered, `ended` when the
 * wait stopped without an answer the nodes show, null while it still waits
 * (or the item is no such row). Read from what the chat store already keeps:
 * the end of the wait (endedWaits.ts, as Today's own rows read it), a
 * question's kept answers, and for an approval that its turn still runs (a
 * turn that stopped clears the approval too). The nodes do not keep which
 * choice an approval got, so Allow and Deny read the same.
 */
export function companionTodayItemAnswer(
  item: Pick<CompanionItemDto, 'subtype' | 'facts'> | null | undefined,
  nodes: Readonly<Record<string, ChatNodeState>>,
): 'answered' | 'ended' | null {
  if (!item || !waitEndedHere(item, nodes)) return null;
  const node = nodes[item.facts.nodeId as string];
  if (item.facts.wait === 'question') return node?.pendingUserInput?.resolved && node.pendingUserInput.answers.length > 0 ? 'answered' : 'ended';
  return node?.status === 'streaming' ? 'answered' : 'ended';
}
