/**
 * The Bot that made the page on screen (docs/features/bots.md, E1–E6), given
 * to the viewer by whoever shows a page as a Bot's work. With one, a note is
 * said to it as soon as it is saved, and a place it changed takes its
 * versions; with none the viewer is as it always was. The viewer knows no
 * route of the Bots: it asks here.
 */
import { createContext, useContext } from 'react';
import type { WorkEdit, WorkState } from 'michi-shared';

/** Where a note stands with the Bot. sent: it has it, and no read of its tasks says more yet. reply: what it said back. */
export type NoteStanding = { state: WorkState | 'sent'; reply?: string } | { failed: string };

export interface PageBot {
  name: string;
  seed: string;
  hue: number;
  builtin: boolean;
  /** Says a note that is on the page to it; what became of that is in `standing`. */
  comment: (noteId: string) => Promise<boolean>;
  standing: ReadonlyMap<string, NoteStanding>;
  /** The places it changed, oldest first, as last read. */
  edits: readonly WorkEdit[];
  /** Puts a version in the file. Why it could not, or null. */
  pick: (editId: string, version: number) => Promise<string | null>;
}

const PageBotContext = createContext<PageBot | null>(null);
export const PageBotProvider = PageBotContext.Provider;
export const usePageBot = (): PageBot | null => useContext(PageBotContext);

/** The Bot has this note: it is not said twice, and new words in it would not reach the Bot. */
export const hasNote = (bot: PageBot | null, noteId: string): boolean => {
  const at = bot?.standing.get(noteId);
  return !!at && 'state' in at;
};
