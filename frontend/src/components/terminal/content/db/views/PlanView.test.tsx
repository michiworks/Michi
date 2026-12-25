import { createElement, useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DndContextProps } from '@dnd-kit/core';
import type { MichiDatabase, MichiDbColumn, MichiDbEditOp, MichiDbRow, MichiDbViewConfig } from 'michi-shared';
import { DatabaseView } from '../DatabaseView';
import { applyOpsLocally } from '../dbTestData';

// As on the board (BoardView.fold.test.tsx): jsdom lays nothing out, so a card is put down by handing the
// plan's own handlers what dnd-kit hands them.
const dnd = vi.hoisted(() => ({ props: null as DndContextProps | null }));
vi.mock('@dnd-kit/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@dnd-kit/core')>();
  return { ...actual, DndContext: (props: DndContextProps) => { dnd.props = props; return createElement(actual.DndContext, props); } };
});

const NOW = new Date(2026, 5, 1, 9).getTime();
const COLUMNS: MichiDbColumn[] = [
  { id: 'what', name: 'What', type: 'text' },
  { id: 'day', name: 'Day', type: 'date' },
  { id: 'kind', name: 'Kind', type: 'select', options: [{ value: 'boat' }] },
  { id: 'when', name: 'When', type: 'select', options: [{ value: 'am', label: 'Morning' }, { value: 'pm', label: 'Afternoon' }] },
  { id: 'cost', name: 'Cost', type: 'number' },
  { id: 'where', name: 'Where', type: 'text' },
];
const row = (id: string, values: MichiDbRow['values'], position = 0): MichiDbRow => ({ id, values, position, updatedAt: 1 });
const ROWS = [
  row('train', { what: 'Train', day: { start: '2026-06-12T08:40' }, when: 'am', kind: 'boat', cost: 90, where: 'Bergen' }, 0),
  row('cabin', { what: 'Cabin', day: { start: '2026-06-12', end: '2026-06-14' }, when: 'pm', cost: 300 }, 1),
  row('walk', { what: 'Walk' }, 2),
];

type Edit = (ops: MichiDbEditOp[], label: string, options?: { undo?: boolean }) => Promise<boolean>;
function plan({ rows = ROWS, columns = COLUMNS, config = {} }: { rows?: MichiDbRow[]; columns?: MichiDbColumn[]; config?: Partial<MichiDbViewConfig> } = {}): MichiDatabase {
  return {
    id: 'db', title: 'Norway', kind: 'user', projectId: null, columns, rows, updatedAt: 1,
    views: [{ id: 'plan', name: 'Plan', type: 'plan', position: 0, config: { filters: [], match: 'all', sorts: [], group: 'when', ...config } }],
  };
}
/** Draws the plan over a database that takes each edit once `edit` says so. */
function show(initial: MichiDatabase, edit = vi.fn<Edit>(async () => true)) {
  function Host() {
    const [db, setDb] = useState(initial);
    return (
      <DatabaseView db={db} viewId="plan" onViewChange={vi.fn()} threadOf={() => undefined} now={NOW} edit={async (ops, label, options) => {
        const ok = await edit(ops, label, options);
        if (ok) setDb((d) => applyOpsLocally(d, ops, 2));
        return ok;
      }}
      />
    );
  }
  render(<Host />);
  return edit;
}
const cell = (name: string) => screen.getByRole('cell', { name });
const cards = (el: HTMLElement) => within(el).queryAllByRole('button').filter((b) => b.dataset.threadId).map((b) => b.textContent);
const heads = () => screen.getAllByRole('columnheader').map((h) => h.textContent);

type Place = { day: string | null; time: string | null };
function putDown(id: string, from: Place, to: Place, activatorEvent: Event = new MouseEvent('pointerdown')) {
  const event = {
    active: { id: `card:${id}`, data: { current: { ...from, row: id } }, rect: { current: { initial: null, translated: null } } },
    over: { id: 'cell', data: { current: to } }, activatorEvent, collisions: null, delta: { x: 0, y: 0 },
  };
  act(() => { dnd.props!.onDragStart!(event as never); });
  act(() => { dnd.props!.onDragEnd!(event as never); });
}
const settle = () => act(async () => {});

beforeEach(() => { dnd.props = null; window.localStorage.clear(); });

describe('a plan', () => {
  it('draws a row per day and a column per time of day, with what else the view shows', () => {
    show(plan({ config: { visible: ['what', 'cost'] } }));
    expect(heads()).toEqual(['Day', 'Morning', 'Afternoon']);
    expect(screen.getAllByRole('rowheader').map((h) => h.textContent)).toEqual(['Fri 12Jun', 'Sat 13', 'Sun 14']);
    // The time its date carries, then the other columns; not the day, the time of day or a hidden column.
    expect(cards(cell('Fri, Jun 12, Morning'))).toEqual(['Train08:4090']);
    expect(cards(cell('Sat, Jun 13, Morning'))).toEqual([]);
    expect(cards(cell('Sat, Jun 13, Afternoon'))).toEqual(['Cabin, continued']);
    expect(cards(screen.getByRole('region', { name: 'No date' }))).toEqual(['Walk']);
  });

  it('takes the first select where the view names none, and keeps times nothing is on', () => {
    show(plan({ rows: [ROWS[1]], config: { group: undefined } }));
    expect(heads()).toEqual(['Day', 'boat', 'Any time']);
  });

  it('asks for a date column when there is none', () => {
    show(plan({ columns: COLUMNS.filter((c) => c.type !== 'date'), rows: [] }));
    expect(screen.getByText('Add a date column to see a plan')).toBeTruthy();
  });

  it('opens a row like the other views', () => {
    show(plan());
    fireEvent.click(within(cell('Fri, Jun 12, Morning')).getByRole('button', { name: 'Train' }));
    expect(screen.getByRole('dialog', { name: /Row/ })).toBeTruthy();
  });

  it('adds a row to an empty cell with its day and its time of day, and only to an empty one', async () => {
    const edit = show(plan());
    expect(within(cell('Fri, Jun 12, Morning')).queryByRole('button', { name: /^New/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New on Sat, Jun 13, Morning' }));
    const field = screen.getByRole('textbox', { name: 'New on Sat, Jun 13, Morning' });
    fireEvent.change(field, { target: { value: 'Hike' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(edit.mock.calls[0][0]).toEqual([{ op: 'row.add', id: expect.any(String), values: { what: 'Hike', day: { start: '2026-06-13' }, when: 'am' } }]);
    await settle();
    expect(document.activeElement).toBe(within(cell('Sat, Jun 13, Morning')).getByRole('button', { name: 'Hike' }));
  });

  it('picks its day and its time of day in the toolbar', async () => {
    const edit = show(plan());
    fireEvent.click(screen.getByRole('button', { name: 'Days and times' }));
    const time = screen.getByRole('combobox', { name: 'Time of day' }) as HTMLSelectElement;
    expect(time.value).toBe('when');
    expect([...time.options].map((o) => o.text)).toEqual(['Kind', 'When']);
    expect((screen.getByRole('combobox', { name: 'Day' }) as HTMLSelectElement).value).toBe('day');
    fireEvent.change(time, { target: { value: 'kind' } });
    expect(edit.mock.calls[0][0]).toEqual([{ op: 'view.save', view: { id: 'plan', name: 'Plan', type: 'plan', config: expect.objectContaining({ group: 'kind' }) } }]);
    await settle();
  });
});

describe('moving a card on a plan', () => {
  const morning = { day: '2026-06-12', time: 'am' };
  it('sets the day and the time of day in one edit that can be undone, and draws it there at once', async () => {
    let answer!: (ok: boolean) => void;
    const edit = show(plan(), vi.fn<Edit>(() => new Promise((resolve) => { answer = resolve; })));
    putDown('train', morning, { day: '2026-06-14', time: 'pm' });
    expect(edit).toHaveBeenCalledExactlyOnceWith(
      [{ op: 'row.update', id: 'train', values: { day: { start: '2026-06-14T08:40' }, when: 'pm' } }], 'Moved to Sun, Jun 14, Afternoon', { undo: true });
    expect(cards(cell('Sun, Jun 14, Afternoon')).some((c) => c?.startsWith('Train'))).toBe(true);
    // Refused, it is back.
    await act(async () => { answer(false); });
    expect(cards(cell('Fri, Jun 12, Morning'))[0]).toMatch(/^Train/);
  });

  it('writes nothing for a card put back, or let go off the plan', () => {
    const edit = show(plan());
    putDown('train', morning, morning);
    act(() => { dnd.props!.onDragEnd!({ active: { data: { current: { ...morning, row: 'train' } } }, over: null } as never); });
    expect(edit).not.toHaveBeenCalled();
  });

  it('gives a row with no date a day', async () => {
    const edit = show(plan());
    putDown('walk', { day: null, time: null }, { day: '2026-06-13', time: 'am' });
    expect(edit.mock.calls[0][0]).toEqual([{ op: 'row.update', id: 'walk', values: { day: { start: '2026-06-13' }, when: 'am' } }]);
    await settle();
    expect(screen.queryByRole('region', { name: 'No date' })).toBeNull();
  });

  it('keeps focus on a card moved by keyboard, there and back when it is refused', async () => {
    let answer!: (ok: boolean) => void;
    show(plan(), vi.fn<Edit>(() => new Promise((resolve) => { answer = resolve; })));
    within(cell('Fri, Jun 12, Morning')).getByRole('button', { name: 'Train' }).focus();
    putDown('train', morning, { day: '2026-06-13', time: 'am' }, new KeyboardEvent('keydown', { code: 'Space' }));
    expect(document.activeElement).toBe(within(cell('Sat, Jun 13, Morning')).getByRole('button', { name: 'Train' }));
    await act(async () => { answer(false); });
    expect(document.activeElement).toBe(within(cell('Fri, Jun 12, Morning')).getByRole('button', { name: 'Train' }));
  });

  it('says where a carried card is', () => {
    show(plan());
    const say = dnd.props!.accessibility!.announcements!;
    const active = { data: { current: { ...morning, row: 'train' } } };
    expect(say.onDragOver!({ active, over: { data: { current: { day: '2026-06-13', time: 'pm' } } } } as never)).toBe('Over Sat, Jun 13, Afternoon');
  });
});
