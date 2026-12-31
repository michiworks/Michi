import { createContext, type RefObject } from 'react';
import type { ReadingPosition } from './readingPosition';

/** Where the reader of a pane is. One object for the pane's life, so reading it renders nothing. */
export interface PaneReading {
  /** The folds they opened, and as `shut …` those they shut that open by themselves, saved with their place (PaneScrollEntry). */
  openFolds: Set<string>;
  position: RefObject<ReadingPosition | null>;
}

export const PaneReadingContext = createContext<PaneReading | null>(null);
