import { describe, expect, it } from 'vitest';
import type { MichiDbCellValue, MichiDbRow } from 'michi-shared';
import type { DbGroup } from './dbModel';
import { PLAN_MAX_DAYS, planDays, planDaysWithin, planLayout, planStep } from './planModel';

const NOW = new Date(2026, 5, 1, 9).getTime();
const row = (id: string, day?: MichiDbCellValue): MichiDbRow => ({ id, values: day === undefined ? {} : { day }, position: 0, updatedAt: 1 });
const group = (key: string | null, ...rows: MichiDbRow[]): DbGroup => ({ key, label: key ?? '', rows, count: rows.length, sums: {} });
/** Each day that holds something, as `day: time=row,row…`; a later day's row carries `+`. */
const drawn = (groups: DbGroup[]) => {
  const { days, times, cells } = planLayout(groups, 'day', NOW);
  return cells.flatMap((byTime, d) => byTime.flatMap((cell, t) => (cell.length ? [`${days[d]} ${times[t].key}: ${cell.map((e) => e.row.id + (e.later ? '+' : '')).join(',')}`] : [])));
};

describe('the days of a plan', () => {
  it('runs from the first to the last, across a month, with the empty ones between', () => {
    expect(planDays([{ start: '2026-07-01', end: '2026-07-01' }, { start: '2026-06-28', end: '2026-06-28' }], NOW))
      .toEqual(['2026-06-28', '2026-06-29', '2026-06-30', '2026-07-01']);
  });

  it('draws every day of sixty, and past that only days something starts', () => {
    const sixty = planDays([{ start: '2026-01-01', end: '2026-01-01' }, { start: '2026-03-01', end: '2026-03-01' }], NOW);
    expect(sixty).toHaveLength(PLAN_MAX_DAYS);
    expect(planDays([{ start: '2026-03-02', end: '2026-03-02' }, { start: '2026-01-01', end: '2026-01-01' }], NOW)).toEqual(['2026-01-01', '2026-03-02']);
    // A row that runs for years does not draw them all.
    expect(planDays([{ start: '2026-01-01', end: '2046-01-01' }, { start: '2026-02-01', end: '2026-02-01' }], NOW)).toEqual(['2026-01-01', '2026-02-01']);
  });

  it('starts at today while nothing has a date', () => {
    expect(planLayout([group('am'), group('pm')], 'day', NOW)).toMatchObject({ days: ['2026-06-01'], cells: [[[], []]] });
  });
});

describe('where a plan puts rows', () => {
  it('keeps the times in the select’s order and the rows in the view’s', () => {
    const groups = [group('pm', row('c', '2026-06-02')), group('am', row('b', '2026-06-02'), row('a', '2026-06-02'))];
    expect(planLayout(groups, 'day', NOW).times.map((t) => t.key)).toEqual(['pm', 'am']);
    expect(drawn(groups)).toEqual(['2026-06-02 pm: c', '2026-06-02 am: b,a']);
  });

  it('puts a row that ends later on each of its days, past sixty days too', () => {
    const cabin = row('cabin', { start: '2026-06-02', end: '2026-06-04' });
    expect(drawn([group('pm', cabin)])).toEqual(['2026-06-02 pm: cabin', '2026-06-03 pm: cabin+', '2026-06-04 pm: cabin+']);
    expect(drawn([group('pm', cabin, row('x', '2026-06-03'), row('y', '2026-12-01'))]))
      .toEqual(['2026-06-02 pm: cabin', '2026-06-03 pm: cabin+,x', '2026-12-01 pm: y']);
  });

  it('has Any time last, and only for a row with a date and no time of day', () => {
    const keys = (none: MichiDbRow) => planLayout([group('am', row('a', '2026-06-02')), group(null, none)], 'day', NOW).times.map((t) => t.key);
    expect(keys(row('b', '2026-06-02'))).toEqual(['am', null]);
    expect(keys(row('b'))).toEqual(['am']);
    // No select at all: one column.
    expect(planLayout([group(null, row('b'))], 'day', NOW).times).toHaveLength(1);
  });

  it('lists rows with no date, or none it can read, apart', () => {
    expect(planLayout([group('am', row('a'), row('b', '2026-06-02')), group(null, row('c', 'soon'))], 'day', NOW).undated.map((r) => r.id)).toEqual(['a', 'c']);
  });

  it('pages by whole days', () => {
    const { cells } = planLayout([group('am', row('a', '2026-06-01'), row('b', '2026-06-01'), row('c', '2026-06-03'))], 'day', NOW);
    expect(planDaysWithin(cells, 1)).toBe(1);
    expect(planDaysWithin(cells, 3)).toBe(3);
  });
});

describe('carrying a card with the arrows', () => {
  const step = (day: string | null, time: string | null, key: string) => planStep(['d1', 'd2'], ['am', 'pm', null], { day, time }, key);
  it('goes a day up or down, a time of day left or right, and stops at the edges', () => {
    expect(step('d1', 'am', 'ArrowDown')).toEqual({ day: 'd2', time: 'am' });
    expect(step('d2', 'am', 'ArrowUp')).toEqual({ day: 'd1', time: 'am' });
    expect(step('d1', 'pm', 'ArrowRight')).toEqual({ day: 'd1', time: null });
    expect(step('d1', null, 'ArrowLeft')).toEqual({ day: 'd1', time: 'pm' });
    expect([step('d1', 'am', 'ArrowUp'), step('d2', 'am', 'ArrowDown'), step('d1', 'am', 'ArrowLeft'), step('d1', null, 'ArrowRight')]).toEqual([null, null, null, null]);
  });
  it('goes up from No date to the last day, at the row’s own time of day', () => {
    expect(step(null, 'pm', 'ArrowUp')).toEqual({ day: 'd2', time: 'pm' });
    expect(step(null, 'pm', 'ArrowRight')).toBeNull();
  });
});
