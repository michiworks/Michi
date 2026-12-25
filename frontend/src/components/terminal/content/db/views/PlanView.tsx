import React, { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  DndContext, DragOverlay, KeyboardSensor, PointerSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors,
  type Active, type Announcements, type CollisionDetection, type DragEndEvent, type KeyboardCoordinateGetter, type Over,
} from '@dnd-kit/core';
import { useReducedMotionConfig } from 'motion/react';
import { dayIndex, localDayIndex, type DatabaseRowStatus, type MichiDatabase, type MichiDbColumn, type MichiDbRow } from 'michi-shared';
import { CjkWrap } from '../../../../ui/CjkWrap';
import { PlusIcon } from '../../../icons';
import { formatDay, formatMichiClock, MONTHS } from '../../michiFormat';
import { threadItemProps, type ThreadItemHandlers } from '../../threads/threadItem';
import { applyView, cellEditable, cellOf, dateColumn, isDateValue, isThreadsDb, rowsInOrder, shownColumns, startValues, timeOf, titleColumn, type CellValue } from '../dbModel';
import { groupName, viewName } from '../dbLabels';
import { addRowOp, boardKeyValue, planMoveOps, type PlanPlace } from '../dbOps';
import { planDaysWithin, planLayout, planStep } from '../planModel';
import { CARRIED_KEYS, DROP, eachRowOnce, KEYBOARD_CODES, NewCardField, POINTER } from './BoardView';
import { WEEKDAYS } from './CalendarView';
import { RowFacts, rowTitle, useReportDrawn } from './RowBits';
import type { DbViewProps } from './viewTypes';

/** Cards drawn before "N more days". */
const PLAN_PAGE = 300;

const INSTRUCTIONS = {
  draggable: 'Press Space to pick up this card, ↑ and ↓ to move it to another day, ← and → to another time of day, Space again to drop it, and Esc to cancel. Press Enter to open it.',
};

type CardPlace = PlanPlace & { row: string };
type CellPlace = PlanPlace & { day: string };
const cellId = (place: PlanPlace) => `plan:${place.day}\n${place.time ?? '\u0000'}`;
const cardOf = (active: Active) => active.data.current as CardPlace;
const cellOver = (over: Over | null) => over?.data.current as CellPlace | undefined;
const samePlace = (a: PlanPlace, b: PlanPlace) => a.day === b.day && a.time === b.time;

// 1970-01-01, day 0, was a Thursday.
const weekday = (day: string) => WEEKDAYS[(((dayIndex(day)! + 3) % 7) + 7) % 7];
const dayName = (day: string) => `${weekday(day)}, ${formatDay(day)}`;

/** The cell under the pointer; for the keyboard, the one the card was put on. Off the plan, none. */
const collide: CollisionDetection = (args) => {
  if (args.pointerCoordinates) return pointerWithin(args);
  const { left, top } = args.collisionRect;
  return pointerWithin({ ...args, pointerCoordinates: { x: left + 1, y: top + 1 } });
};

/** The clock time a date cell carries, which its day's heading does not say. */
function clockOf(value: CellValue): string | null {
  const start = isDateValue(value) ? value.start : typeof value === 'string' ? value : null;
  return start === null || dayIndex(start) !== null || Number.isNaN(timeOf(start)) ? null : formatMichiClock(timeOf(start)).slice(-5);
}

/**
 * The plan: a row per day, a column per time of day (the grouping select's
 * options in their order, then Any time), and in each cell what is on then.
 * A row that ends on a later day is on each day between. Dragging a card
 * (pointer or keyboard) sets its day and its time of day together. Where
 * there is no room for the columns, each day lists its times.
 */
export function PlanView({ db, view, config, groups, groupColumn: by, edit, handlers, threadOf, now, notice, onDrawn }: DbViewProps) {
  const date = dateColumn(db, config);
  const [limit, setLimit] = useState(PLAN_PAGE);
  // Cards put down are drawn where they went at once, each until its own edit settles.
  const [landed, setLanded] = useState<ReadonlyMap<string, MichiDbRow['values']>>(() => new Map());
  const drawnGroups = useMemo(() => {
    if (!landed.size) return groups;
    const rows = rowsInOrder(groups).map((row) => (landed.has(row.id) ? { ...row, values: { ...row.values, ...landed.get(row.id) } } : row));
    const keys = new Set(groups.map((g) => g.key));
    return applyView({ id: db.id, kind: db.kind, columns: db.columns, rows }, { filters: [], match: 'all', sorts: config.sorts, group: config.group })
      .filter((g) => g.rows.length > 0 || keys.has(g.key));
  }, [groups, landed, db.id, db.kind, db.columns, config.sorts, config.group]);
  const layout = useMemo(() => (date ? planLayout(drawnGroups, date.id, now) : null), [drawnGroups, date, now]);
  const shown = useMemo(() => (layout ? planDaysWithin(layout.cells, limit) : 0), [layout, limit]);
  const undated = useMemo(() => layout?.undated.slice(0, limit) ?? [], [layout, limit]);
  const lists = useMemo(() => (layout ? [...layout.cells.slice(0, shown).flat().map((cell) => cell.map((e) => e.row)), undated] : []), [layout, shown, undated]);
  useReportDrawn(onDrawn, lists);

  const title = titleColumn(db);
  const facts = useMemo(
    () => (isThreadsDb(db) ? [] : shownColumns(db, config, 'plan').filter((c) => c.id !== title?.id && c.id !== by?.id && c.id !== date?.id)),
    [db, config, title, by, date],
  );
  const once = useMemo(() => eachRowOnce(drawnGroups), [drawnGroups]);
  const reduced = useReducedMotionConfig() === true;
  const [carried, setCarried] = useState<MichiDbRow | null>(null);

  // A card moved by keyboard, or just added, is drawn anew in its cell; focus follows unless it has gone elsewhere.
  const rootRef = useRef<HTMLDivElement>(null);
  const refocus = useRef<CardPlace | null>(null);
  useLayoutEffect(() => {
    const want = refocus.current;
    if (!want) return;
    const el = [...(rootRef.current?.querySelectorAll<HTMLElement>('.michi-db-plan__card') ?? [])]
      .find((card) => card.dataset.threadId === want.row && card.dataset.day === (want.day ?? '') && card.dataset.time === (want.time ?? ''));
    if (!el) return;
    refocus.current = null;
    const active = document.activeElement;
    if (!active || active === document.body || rootRef.current?.contains(active)) el.focus();
  }, [layout]);

  const steps = useRef<{ days: string[]; times: Array<string | null> }>({ days: [], times: [] });
  steps.current = { days: layout?.days.slice(0, shown) ?? [], times: layout?.times.map((t) => t.key) ?? [] };
  const keyboard = useMemo(() => {
    const coordinateGetter: KeyboardCoordinateGetter = (event, { context }) => {
      if (!event.code.startsWith('Arrow')) return undefined;
      event.preventDefault();
      const from = cellOver(context.over) ?? (context.active ? cardOf(context.active) : null);
      const to = from && planStep(steps.current.days, steps.current.times, from, event.code);
      const rect = to && context.droppableRects.get(cellId(to));
      return rect ? { x: rect.left, y: rect.top } : undefined;
    };
    return { coordinateGetter, keyboardCodes: KEYBOARD_CODES };
  }, []);
  const sensors = useSensors(useSensor(PointerSensor, POINTER), useSensor(KeyboardSensor, keyboard));

  const timeName = useCallback((key: string | null, label: string) => (key === null ? 'Any time' : groupName(db, by, key, label)), [db, by]);
  const placeName = useCallback((place: CellPlace) => {
    const time = layout?.times.find((t) => t.key === place.time);
    return time ? `${dayName(place.day)}, ${timeName(time.key, time.label)}` : dayName(place.day);
  }, [layout, timeName]);
  const check = useCallback((card: CardPlace, to: CellPlace) => {
    const row = db.rows.find((r) => r.id === card.row);
    return row && date ? planMoveOps(db, date, by, row, card, to) : null;
  }, [db, date, by]);

  const accessibility = useMemo(() => {
    const name = (active: Active) => {
      const row = db.rows.find((r) => r.id === cardOf(active).row);
      return row ? rowTitle(db, row) : 'this card';
    };
    const refusal = (active: Active, to: CellPlace) => {
      const c = check(cardOf(active), to);
      return c && !c.ok ? c.reason : null;
    };
    const announcements: Announcements = {
      onDragStart: ({ active }) => `Picked up “${name(active)}”`,
      onDragOver: ({ active, over }) => {
        const to = cellOver(over);
        const no = to && refusal(active, to);
        return !to ? 'It can’t go here' : no ? `It can’t go on ${placeName(to)}: ${no}` : `Over ${placeName(to)}`;
      },
      onDragEnd: ({ active, over }) => {
        const to = cellOver(over);
        const no = to && refusal(active, to);
        return !to ? 'Put back where it was' : no ? `Not put on ${placeName(to)}: ${no}` : `Put on ${placeName(to)}`;
      },
      onDragCancel: () => 'Not moved. Put back where it was',
    };
    return { announcements, screenReaderInstructions: INSTRUCTIONS };
  }, [db, check, placeName]);

  if (!date || !layout) return <p className="michi-db-empty">Add a date column to see a plan</p>;

  const drop = ({ active, over, activatorEvent }: DragEndEvent) => {
    setCarried(null);
    const to = cellOver(over);
    const from = cardOf(active);
    if (!to || samePlace(from, to)) return;
    const moved = check(from, to);
    if (!moved) return;
    if (!moved.ok) {
      notice(moved.reason);
      return;
    }
    const op = moved.ops[0];
    if (op?.op !== 'row.update' || !op.values) return;
    const values = op.values;
    const byKeyboard = activatorEvent instanceof KeyboardEvent;
    if (byKeyboard) refocus.current = { row: from.row, day: to.day, time: to.time };
    setLanded((all) => new Map(all).set(from.row, values));
    const settle = (ok: boolean) => {
      if (!ok && byKeyboard) refocus.current = from;
      setLanded((all) => {
        if (all.get(from.row) !== values) return all;
        const rest = new Map(all);
        rest.delete(from.row);
        return rest;
      });
    };
    void edit(moved.ops, `Moved to ${placeName(to)}`, { undo: true }).then(settle, () => settle(false));
  };

  const movable = cellEditable(date) || (!!by && cellEditable(by));
  const addable = !!title && !isThreadsDb(db) && !db.merged && title.id !== date.id && title.id !== by?.id
    && cellEditable(date) && (!by || cellEditable(by));
  const add = (place: CellPlace, text: string, focus: boolean) => {
    if (!title) return;
    const values: Record<string, CellValue> = { ...startValues(db, config), [date.id]: { start: place.day }, [title.id]: text };
    if (by && place.time === null) delete values[by.id];
    else if (by) values[by.id] = boardKeyValue(by, place.time);
    const { id, op } = addRowOp(values);
    if (focus) refocus.current = { ...place, row: id };
    void edit([op], 'Added a row');
  };

  const today = localDayIndex(now);
  const thisYear = new Date(now).getFullYear();
  const card = (row: MichiDbRow, place: PlanPlace, later = false) => (
    <PlanCard
      key={row.id}
      id={once && !later ? `card:${row.id}` : `card:${row.id}\n${cellId(place)}`}
      db={db}
      row={row}
      place={place}
      later={later}
      clock={later ? null : clockOf(cellOf(row, date.id))}
      facts={later ? [] : facts}
      thread={threadOf(row.id)}
      now={now}
      handlers={handlers}
      movable={movable}
    />
  );
  const rest = layout.days.length - shown;
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collide}
      accessibility={accessibility}
      onDragStart={({ active }) => {
        refocus.current = null;
        setCarried(db.rows.find((r) => r.id === cardOf(active).row) ?? null);
      }}
      onDragEnd={drop}
      onDragCancel={() => setCarried(null)}
    >
      <div ref={rootRef} className="michi-db-plan">
        <div className="michi-db-plan__grid" role="table" aria-label={viewName(db, view)} style={{ '--times': layout.times.length } as CSSProperties}>
          <div className="michi-db-plan__head" role="row">
            <span role="columnheader"><span className="michi-threads__sr">Day</span></span>
            {layout.times.map((t) => <span key={t.key ?? '\u0000'} className="michi-db-plan__time" role="columnheader">{timeName(t.key, t.label)}</span>)}
          </div>
          {layout.days.slice(0, shown).map((day, d) => {
            const [year, month] = day.split('-');
            // The month is said once, where it starts.
            const said = d > 0 && layout.days[d - 1].startsWith(`${year}-${month}`);
            return (
              <div key={day} className="michi-db-plan__row" role="row">
                <span className="michi-db-plan__day" role="rowheader" aria-current={dayIndex(day) === today ? 'date' : undefined}>
                  <span>{weekday(day)} {Number(day.slice(8))}</span>
                  {!said && <span className="michi-db-plan__month">{MONTHS[Number(month) - 1]}{Number(year) === thisYear ? '' : ` ${year}`}</span>}
                </span>
                {layout.times.map((t, i) => {
                  const place = { day, time: t.key };
                  const cell = layout.cells[d][i];
                  return (
                    <PlanCell
                      key={t.key ?? '\u0000'}
                      place={place}
                      name={placeName(place)}
                      time={timeName(t.key, t.label)}
                      refuses={check}
                      onAdd={addable && !cell.length ? (text, focus) => add(place, text, focus) : undefined}
                    >
                      {cell.map((e) => card(e.row, place, e.later))}
                    </PlanCell>
                  );
                })}
              </div>
            );
          })}
        </div>
        {rest > 0 && <button type="button" className="michi-board__more" onClick={() => setLimit((n) => n + PLAN_PAGE)}>{rest} more {rest === 1 ? 'day' : 'days'}</button>}
        {undated.length > 0 && (
          <section className="michi-db-plan__undated" aria-label="No date">
            <h3 className="michi-db-plan__time">No date</h3>
            <div>{undated.map((row) => card(row, { day: null, time: drawnGroups.find((g) => g.rows.includes(row))?.key ?? null }))}</div>
            {layout.undated.length > undated.length && <button type="button" className="michi-board__more" onClick={() => setLimit((n) => n + PLAN_PAGE)}>{layout.undated.length - undated.length} more</button>}
          </section>
        )}
      </div>
      <DragOverlay dropAnimation={reduced ? null : DROP}>
        {carried && <div className="michi-db-plan__card michi-db-ghost" aria-hidden="true"><span className="michi-db-plan__title"><CjkWrap text={rowTitle(db, carried)} /></span></div>}
      </DragOverlay>
    </DndContext>
  );
}

/** One time of one day: a drop target; empty, it takes a new row. */
function PlanCell({ place, name, time, refuses, onAdd, children }: {
  place: CellPlace;
  name: string;
  time: string;
  refuses: (card: CardPlace, to: CellPlace) => { ok: boolean } | null;
  onAdd?: (text: string, focus: boolean) => void;
  children: React.ReactNode;
}) {
  const { setNodeRef, isOver, active } = useDroppable({ id: cellId(place), data: place });
  const [adding, setAdding] = useState(false);
  const addRef = useRef<HTMLButtonElement>(null);
  const over = isOver && !!active && !samePlace(cardOf(active), place);
  const refused = over && refuses(cardOf(active), place)?.ok === false;
  return (
    <div
      ref={setNodeRef}
      className="michi-db-plan__cell"
      role="cell"
      aria-label={name}
      data-empty={onAdd && !adding ? 'true' : undefined}
      data-over={over && !refused ? 'true' : undefined}
      data-refused={refused ? 'true' : undefined}
    >
      <span className="michi-db-plan__time michi-db-plan__time--in" aria-hidden="true">{time}</span>
      {children}
      {onAdd && (adding ? (
        <NewCardField
          label={`New on ${name}`}
          onDone={(text, focus) => {
            setAdding(false);
            if (text) onAdd(text, focus);
            else if (focus) requestAnimationFrame(() => addRef.current?.focus());
          }}
        />
      ) : (
        <button ref={addRef} type="button" className="michi-db-plan__add" aria-label={`New on ${name}`} onClick={() => setAdding(true)}>
          <PlusIcon aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}

/** A row on one of its days. The card is what the keyboard picks up, as on a board. */
function PlanCard({ id, db, row, place, later, clock, facts, thread, now, handlers, movable }: {
  id: string;
  db: MichiDatabase;
  row: MichiDbRow;
  place: PlanPlace;
  later: boolean;
  clock: string | null;
  facts: MichiDbColumn[];
  thread?: DatabaseRowStatus;
  now: number;
  handlers: ThreadItemHandlers;
  movable: boolean;
}) {
  const { setNodeRef, setActivatorNodeRef, listeners, attributes, isDragging } = useDraggable({
    id,
    data: { ...place, row: row.id } satisfies CardPlace,
    disabled: !movable,
    attributes: { roleDescription: 'draggable card' },
  });
  // Named as what picks the card up, so Space on a link inside stays the link's.
  const ref = useCallback((el: HTMLElement | null) => { setNodeRef(el); setActivatorNodeRef(el); }, [setNodeRef, setActivatorNodeRef]);
  const item = threadItemProps(row.id, handlers, 'button');
  const titleId = useId();
  return (
    <div
      ref={ref}
      className="michi-db-plan__card michi-item"
      data-day={place.day ?? ''}
      data-time={place.time ?? ''}
      data-later={later ? 'true' : undefined}
      data-movable={movable ? 'true' : undefined}
      data-dragging={isDragging ? 'true' : undefined}
      {...item}
      aria-labelledby={titleId}
      aria-roledescription={movable ? attributes['aria-roledescription'] : undefined}
      aria-describedby={movable ? attributes['aria-describedby'] : undefined}
      {...(movable && listeners ? listeners : {})}
      onKeyDownCapture={(event) => { if (isDragging && CARRIED_KEYS.has(event.key)) event.preventDefault(); }}
      onKeyDown={(event) => {
        // Space picks a card that moves up; while carried the keys are the drag's.
        if (movable) listeners?.onKeyDown?.(event);
        if (isDragging || (movable && event.key === ' ')) return;
        item.onKeyDown(event);
      }}
    >
      <span id={titleId} className="michi-db-plan__title">
        <CjkWrap text={rowTitle(db, row)} />
        {later && <span className="michi-threads__sr">, continued</span>}
      </span>
      {(clock || facts.length > 0) && (
        <span className="michi-db-plan__facts">
          {clock && <span className="michi-db-facts michi-db-mono">{clock}</span>}
          <RowFacts db={db} row={row} columns={facts} thread={thread} now={now} />
        </span>
      )}
    </div>
  );
}
