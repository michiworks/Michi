/**
 * What the dialogs that find something share with the command palette: how a
 * list under an input follows the keys and the pointer, and how matched words
 * are marked. Their look is Menu.css's `palette` rules: `.palette-prompt`,
 * `.palette-input`, and rows in `.michi-menu-scope[data-menu='palette']`.
 * Each dialog keeps its own rows, search and keys.
 */
import React, { useCallback, useEffect, useRef } from 'react';

type Range = readonly [number, number];

/** `text` with the ranges marked; overlapping ranges make one mark. */
export function Marked({ text, ranges }: { text: string; ranges: readonly Range[] }) {
  if (ranges.length === 0) return <>{text}</>;
  const marked = new Array<boolean>(text.length).fill(false);
  for (const [start, end] of ranges) marked.fill(true, start, end);
  const parts: React.ReactNode[] = [];
  for (let i = 0; i < text.length;) {
    let end = i;
    while (end < text.length && marked[end] === marked[i]) end++;
    parts.push(marked[i] ? <mark key={i} className="palette-match">{text.slice(i, end)}</mark> : text.slice(i, end));
    i = end;
  }
  return <>{parts}</>;
}

/** Where `query` first stands in `text`, for a list that finds a row by the words as typed, wherever they are. */
export function foundRange(text: string, query: string): Range[] {
  const lower = text.toLowerCase();
  // Lowercasing changes a few letters' length (İ): mark nothing then.
  const at = query && lower.length === text.length ? lower.indexOf(query.toLowerCase()) : -1;
  return at < 0 ? [] : [[at, at + query.length]];
}

/**
 * The scrolling list under the input. `active` is the highlighted row, `count`
 * how many rows there are, and `view` changes with anything else that changes
 * the list's height.
 */
export function usePaletteList({ active, count, view, onActive }: {
  active: number;
  count: number;
  view: string;
  onActive: (index: number) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  // The highlight follows a pointer that moves. One lying still also gets
  // mouse events, at the place it already was, when rows appear or scroll
  // under it: the dialog opening, or ↑/↓ bringing a row into view. Those
  // must not take the highlight (Enter would run whatever row sat there).
  const pointerAt = useRef<{ x: number; y: number } | null>(null);
  const pointerSetActive = useCallback((i: number, e: React.MouseEvent) => {
    const was = pointerAt.current;
    pointerAt.current = { x: e.screenX, y: e.screenY };
    if (!was || (was.x === e.screenX && was.y === e.screenY)) return;
    onActive(i);
  }, [onActive]);
  // Rows cut off at the list's lower edge fade out there (Menu.css).
  const syncClipped = useCallback(() => {
    const list = listRef.current;
    if (list) list.toggleAttribute('data-clipped', list.scrollHeight - list.clientHeight - list.scrollTop > 1);
  }, []);
  useEffect(() => {
    syncClipped();
    window.addEventListener('resize', syncClipped);
    return () => window.removeEventListener('resize', syncClipped);
  }, [syncClipped, count, view]);
  // The highlighted row stays in view as the highlight moves, and as rows
  // arrive around it (async results). Only that MenuItem carries data-active.
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [active, count]);
  return { listRef, pointerSetActive, syncClipped };
}
