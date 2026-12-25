import { dayAt, dayIndex, localDayIndex, type MichiDbRow } from 'michi-shared';
import { cellOf, rowsInOrder, type DbGroup } from './dbModel';
import type { PlanPlace } from './dbOps';
import { spanOf, type Span } from './views/TimelineView';

// Where a plan puts each row. Pure; PlanView only draws it.

/** A plan this long or shorter draws every day between its first and its last. */
export const PLAN_MAX_DAYS = 60;

const at = (day: string) => dayIndex(day)!;

/**
 * The days a plan draws: all from the first to the last, empty ones too. Past
 * PLAN_MAX_DAYS, only days a row starts on, so one row that runs for years
 * does not draw them all. With nothing dated, today.
 */
export function planDays(spans: readonly Span[], now: number): string[] {
  if (!spans.length) return [dayAt(localDayIndex(now))];
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of spans) {
    lo = Math.min(lo, at(s.start));
    hi = Math.max(hi, at(s.end));
  }
  if (hi - lo < PLAN_MAX_DAYS) return Array.from({ length: hi - lo + 1 }, (_, i) => dayAt(lo + i));
  return [...new Set(spans.map((s) => s.start))].sort();
}

/** A row on one of its days; `later`: not its first. */
export interface PlanEntry { row: MichiDbRow; later: boolean }

export interface PlanLayout {
  days: string[];
  /** The times of day, in the select's own order; key null is Any time. */
  times: Array<Pick<DbGroup, 'key' | 'label'>>;
  /** By day, then by time of day, in the view's order. */
  cells: PlanEntry[][][];
  undated: MichiDbRow[];
}

export function planLayout(groups: readonly DbGroup[], dateId: string, now: number): PlanLayout {
  const placed = groups.map((g) => g.rows.flatMap((row) => {
    const span = spanOf(cellOf(row, dateId));
    return span ? [{ row, span }] : [];
  }));
  // Any time is there only for a row that needs it, or when the plan has no times of day.
  const shown = groups.flatMap((g, i) => (g.key !== null || placed[i].length > 0 || groups.length === 1 ? [i] : []));
  const times = shown.length ? shown.map((i) => ({ key: groups[i].key, label: groups[i].label })) : [{ key: null, label: '' }];
  const days = planDays(placed.flatMap((list) => list.map((p) => p.span)), now);
  const index = new Map(days.map((day, i) => [day, i] as const));
  const cells: PlanEntry[][][] = days.map(() => times.map(() => []));
  shown.forEach((g, t) => {
    for (const { row, span } of placed[g]) {
      // A row's first day is always drawn.
      for (let d = index.get(span.start)!; d < days.length && days[d] <= span.end; d += 1) cells[d][t].push({ row, later: days[d] !== span.start });
    }
  });
  return { days, times, cells, undated: rowsInOrder(groups).filter((row) => !spanOf(cellOf(row, dateId))) };
}

/** How many of the plan's days to draw first: whole days, until they hold `limit` cards. */
export function planDaysWithin(cells: PlanLayout['cells'], limit: number): number {
  let cards = 0;
  for (let d = 0; d < cells.length; d += 1) {
    if (cards >= limit) return d;
    for (const cell of cells[d]) cards += cell.length;
  }
  return cells.length;
}

/**
 * The cell an arrow key carries a card to: ↑/↓ a day, ←/→ a time of day. From
 * No date, below the days, ↑ goes to the last day. Null at an edge.
 */
export function planStep(days: readonly string[], times: ReadonlyArray<string | null>, from: PlanPlace, key: string): (PlanPlace & { day: string }) | null {
  const t = Math.max(0, times.indexOf(from.time));
  const d = from.day === null ? days.length : days.indexOf(from.day);
  if (d < 0) return null;
  if (from.day === null && key !== 'ArrowUp') return null;
  const day = days[d + (key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0)];
  const to = t + (key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0);
  return day === undefined || to < 0 || to >= times.length ? null : { day, time: times[to] };
}
