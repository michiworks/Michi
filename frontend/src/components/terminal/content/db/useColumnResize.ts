import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { MichiDbColumn } from 'michi-shared';
import { columnWidthOp } from './dbOps';
import { ADD_COLUMN_WIDTH, clampColumnWidth, layoutWidth, type TableLayout } from './tableLayout';
import type { DbEdit } from './views/viewTypes';

/** Steps this close together (arrow keys) are saved as one edit. */
export const RESIZE_SAVE_MS = 400;

/** What the table is drawn from: a `<col data-column>` per column, then the last one. */
export const colWidth = (layout: TableLayout, id: string): number | undefined => (layout.fill === id ? undefined : layout.widths.get(id));
export const lastColWidth = (layout: TableLayout): number | undefined => (layout.fill === null ? undefined : ADD_COLUMN_WIDTH);
export const tableMinWidth = (layout: TableLayout): string => `calc(${layoutWidth(layout)}px + var(--db-check))`;

const px = (width: number | undefined) => (width === undefined ? '' : `${width}px`);

function paint(table: HTMLTableElement, layout: TableLayout): void {
  for (const col of table.querySelectorAll<HTMLElement>('col[data-column]')) col.style.width = px(colWidth(layout, col.dataset.column!));
  const last = table.querySelector<HTMLElement>('col[data-last]');
  if (last) last.style.width = px(lastColWidth(layout));
  table.style.minWidth = tableMinWidth(layout);
}

/**
 * Column widths while an edge moves: written straight to the table, so no row
 * renders again, and saved once the edge rests. A column that was taking the
 * spare room keeps the width it had when it, or one after it, is sized:
 * otherwise the edge would slide away from the pointer.
 */
export function useColumnResize(tableRef: React.RefObject<HTMLTableElement | null>, columns: readonly MichiDbColumn[], layout: TableLayout, edit: DbEdit) {
  const live = useRef<{ layout: TableLayout; touched: Set<string> } | null>(null);
  const timer = useRef<number | null>(null);
  const latest = useRef({ columns, layout, edit });
  latest.current = { columns, layout, edit };

  const save = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    const moved = live.current;
    if (!moved) return;
    const now = latest.current;
    const ops = now.columns.flatMap((c) => {
      const width = moved.touched.has(c.id) ? moved.layout.widths.get(c.id) : undefined;
      return width === undefined || width === c.width ? [] : [columnWidthOp(c.id, width)];
    });
    const settle = () => {
      if (live.current !== moved) return;
      live.current = null;
      if (tableRef.current) paint(tableRef.current, latest.current.layout);
    };
    if (ops.length) void now.edit(ops, 'Resized a column').then(settle);
    else settle();
  }, [tableRef]);
  // Leaving within the pause keeps what was dragged.
  useEffect(() => () => { if (timer.current !== null) save(); }, [save]);

  return useMemo(() => ({
    start(id: string) {
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
      const from = live.current ?? { layout: latest.current.layout, touched: new Set<string>() };
      const { fill } = from.layout;
      const at = (column: string) => latest.current.columns.findIndex((c) => c.id === column);
      const widths = new Map(from.layout.widths);
      const touched = new Set(from.touched).add(id);
      const keep = fill !== null && at(fill) <= at(id);
      if (keep) {
        const head = Array.from(tableRef.current?.querySelectorAll<HTMLElement>('th[data-column]') ?? []).find((el) => el.dataset.column === fill);
        if (head) widths.set(fill, clampColumnWidth(head.getBoundingClientRect().width));
        touched.add(fill);
      }
      live.current = { layout: { widths, fill: keep ? null : fill }, touched };
    },
    move(id: string, width: number) {
      if (!live.current || !tableRef.current) return;
      const { layout: at, touched } = live.current;
      live.current = { layout: { ...at, widths: new Map(at.widths).set(id, clampColumnWidth(width)) }, touched };
      paint(tableRef.current, live.current.layout);
    },
    end() {
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(save, RESIZE_SAVE_MS);
    },
  }), [save, tableRef]);
}
