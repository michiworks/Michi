import type React from 'react';

/**
 * How many columns a card's tiles (a poll's options, a question's, a field's
 * options) take where `fit` fit across the card: the fewest rows, then as
 * even as they go, and never more columns than items. Six where four fit go
 * 3 × 2, not 4 + 2; four where three fit go 2 × 2; three where four fit take
 * three.
 */
export function tileColumns(items: number, fit: number): number {
  if (items <= 0) return 1;
  return Math.min(items, Math.ceil(items / Math.ceil(items / fit)));
}

/**
 * The column counts `.t-cb-tiles` (ChatBlocksView.css) reads where two,
 * three and four fit. The count comes from here and the width from the
 * card's container query, so nothing measures layout.
 */
export function tileStyle(items: number): React.CSSProperties {
  return {
    '--cb-at2': String(tileColumns(items, 2)),
    '--cb-at3': String(tileColumns(items, 3)),
    '--cb-at4': String(tileColumns(items, 4)),
  } as React.CSSProperties;
}
