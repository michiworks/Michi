import React, { createContext, useContext } from 'react';
import { createPortal } from 'react-dom';
import type { WorkRef } from './workKeys';

/** One level of the drawer: an item, or a workflow's step that is not a Run of its own. */
export type InsideEntry =
  /** `step`: the workflow's step it is, which can be run again from inside it. */
  | { at: 'item'; ref: WorkRef; step?: { runKey: string; stepId: string } }
  | { at: 'step'; nodeId: string; runKey: string; stepId: string };

export interface InsideValue {
  /** Where the header holds the level's own actions. */
  slot: HTMLElement | null;
  /** Goes one level in; `from` names the level left, for its way back. */
  enter: (entry: InsideEntry, from: string) => void;
  /** Closes the drawer in one frame (TR-39): it is modal, so a chat an item opens stays hidden behind it otherwise. */
  close: () => void;
  /** A menu of the item's opened or closed: Escape is the menu's while one is open. */
  onMenuOpenChange: (open: boolean) => void;
}

export const InsideContext = createContext<InsideValue>({ slot: null, enter: () => {}, close: () => {}, onMenuOpenChange: () => {} });

export function useInside(): InsideValue {
  return useContext(InsideContext);
}

/** The level's actions, in the drawer's header. */
export function HeaderActions({ children }: { children: React.ReactNode }) {
  const { slot } = useInside();
  return slot ? createPortal(children, slot) : null;
}
