import type React from 'react';

/**
 * How many columns a card's tiles (a form's fields, a poll's options, its
 * buttons, a form's answers) take when `fit` fit across the card: all of
 * them, or one fewer (never under two) where the last row would hold a
 * single item. Four fields where three fit go 2 × 2, not 3 + 1; five where
 * four fit go 3 + 2.
 */
export function tileColumns(items: number, fit: number): number {
  return items > fit && items % fit === 1 && fit - 1 >= 2 ? fit - 1 : fit;
}

/**
 * The column counts `.t-cb-tiles` (ChatBlocksView.css) reads where three and
 * where four fit. The count comes from here and the width from the card's
 * container query, so nothing measures layout.
 */
export function tileStyle(items: number): React.CSSProperties {
  return { '--cb-at3': String(tileColumns(items, 3)), '--cb-at4': String(tileColumns(items, 4)) } as React.CSSProperties;
}
