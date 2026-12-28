import React, { useRef } from 'react';
import { AnimatePresence } from 'motion/react';
import { CloseIcon, FilterIcon, GripIcon, RowsIcon, SlidersIcon, SortIcon } from '../../icons';
import type { MichiDatabase, MichiDbColumn, MichiDbSort, MichiDbView, MichiDbViewConfig } from 'michi-shared';
import { HoverTip } from '../../../ui/Popover';
import { DbPopover, DbSwitch } from './DbPopover';
import { FilterColumnMenu } from './FilterRow';
import { boardGroupColumn, coverColumn, dateColumn, dateColumns, isActiveFilter, isThreadsDb, planTimeColumn, shownColumns, titleColumn } from './dbModel';
import { columnName, sortLabel } from './dbLabels';
import { toggleColumnOp, viewSave } from './dbOps';
import type { GroupPrefs } from './dbPrefs';
import type { DbEdit } from './views/viewTypes';

const GROUPABLE = new Set<MichiDbColumn['type']>(['select', 'multi', 'app', 'checkbox', 'date', 'number', 'progress', 'text']);

export type ToolbarPanel = 'filter' | 'sort' | 'group' | 'properties';
type Panel = ToolbarPanel;

/** Views that draw a row's columns (All threads' board, gallery and plan draw their own fixed facts). */
function drawsColumns(db: MichiDatabase, view: MichiDbView): boolean {
  if (view.type === 'table' || view.type === 'list') return true;
  return (view.type === 'board' || view.type === 'gallery' || view.type === 'plan') && !isThreadsDb(db);
}

/**
 * What the view shows, each part an icon: Filter (a column to filter by; the
 * conditions stand in the filter row), Sort, Group and Properties (which
 * columns) open a panel. Filter, Sort and Group light up while they change
 * what is shown. Changes are saved on the view at once (Michi keeps them); how
 * groups read (counts, sums, empty groups) stays on this machine.
 */
export function ViewToolbar({
  db,
  view,
  config,
  edit,
  prefs,
  onPrefs,
  count,
  onFilter,
  openPanel,
  onPanel,
}: {
  db: MichiDatabase;
  view: MichiDbView;
  config: MichiDbViewConfig;
  edit: DbEdit;
  prefs: GroupPrefs;
  onPrefs: (next: GroupPrefs) => void;
  /** How many rows the view shows; omitted where the database's title says it. */
  count?: string;
  onFilter: (column: MichiDbColumn) => void;
  openPanel: Panel | null;
  onPanel: (panel: Panel | null) => void;
}) {
  const buttons = useRef<Partial<Record<Panel, HTMLButtonElement | null>>>({});
  const save = (next: MichiDbViewConfig, label: string) => { void edit([viewSave(view, next)], label); };
  const active = view.config.filters.filter((f) => isActiveFilter(db.columns, f)).length;
  const group = config.group ? db.columns.find((c) => c.id === config.group) : undefined;
  const sorted = view.config.sorts.filter((s) => db.columns.some((c) => c.id === s.column));

  const tool = (panel: Panel, icon: React.ReactNode, on: boolean, name: string) => (
    <HoverTip label={name} disabled={openPanel === panel}>
      <button
        ref={(el) => { buttons.current[panel] = el; }}
        type="button"
        className="michi-db-icon-btn"
        data-on={on ? 'true' : undefined}
        aria-haspopup={panel === 'filter' ? 'menu' : 'dialog'}
        aria-expanded={openPanel === panel}
        aria-label={name}
        onClick={() => onPanel(openPanel === panel ? null : panel)}
      >
        {icon}
      </button>
    </HoverTip>
  );

  return (
    <div className="michi-db-toolbar" role="toolbar" aria-label="View settings">
      {count !== undefined && <span className="michi-db-count">{count}</span>}
      {tool('filter', <FilterIcon aria-hidden="true" />, active > 0, active ? `Filter, ${active} on` : 'Filter')}
      {tool('sort', <SortIcon aria-hidden="true" />, sorted.length > 0, 'Sort')}
      {/* A board is always grouped, so its Group says nothing by being lit. */}
      {view.type === 'plan' ? tool('group', <RowsIcon aria-hidden="true" />, false, 'Days and times') : tool('group', <RowsIcon aria-hidden="true" />, !!group && view.type !== 'board', group ? `Group: ${columnName(db, group)}` : 'Group')}
      {drawsColumns(db, view) && tool('properties', <SlidersIcon aria-hidden="true" />, false, 'Properties')}

      <AnimatePresence>
        {openPanel === 'properties' && buttons.current.properties && (
          <DbPopover key="properties" anchor={buttons.current.properties} label="Properties" align="end" width={260} onClose={() => onPanel(null)}>
            <PropertiesPanel db={db} view={view} edit={edit} />
          </DbPopover>
        )}
        {openPanel === 'filter' && buttons.current.filter && (
          <FilterColumnMenu key="filter" db={db} anchor={buttons.current.filter} align="end" onPick={onFilter} onClose={() => onPanel(null)} />
        )}
        {openPanel === 'sort' && buttons.current.sort && (
          <DbPopover key="sort" anchor={buttons.current.sort} label="Sort" align="end" width={320} onClose={() => onPanel(null)}>
            <SortPanel db={db} config={view.config} save={save} />
          </DbPopover>
        )}
        {openPanel === 'group' && buttons.current.group && (
          <DbPopover key="group" anchor={buttons.current.group} label={view.type === 'plan' ? 'Days and times' : 'Group'} align="end" width={260} onClose={() => onPanel(null)}>
            {view.type === 'plan' ? <PlanPanel db={db} config={view.config} save={save} prefs={prefs} onPrefs={onPrefs} /> : <GroupPanel db={db} view={view} config={config} save={save} prefs={prefs} onPrefs={onPrefs} />}
          </DbPopover>
        )}
      </AnimatePresence>
    </div>
  );
}

// ── Properties ───────────────────────────────────────────────────────

/**
 * The columns a view can draw besides its title: a gallery card shows no
 * text column (nor the cover, drawn as its picture), and a board card leaves
 * out the column its lanes are grouped by, a plan card the two that place it.
 */
function drawableColumns(db: MichiDatabase, view: MichiDbView): MichiDbColumn[] {
  const title = titleColumn(db)?.id;
  const rest = db.columns.filter((c) => c.id !== title);
  if (view.type === 'gallery') {
    const cover = coverColumn(db, view.config)?.id;
    return rest.filter((c) => c.type !== 'text' && c.id !== cover);
  }
  if (view.type === 'board') {
    const by = boardGroupColumn(db, view.config)?.id;
    return rest.filter((c) => c.id !== by);
  }
  if (view.type === 'plan') {
    const placed = [dateColumn(db, view.config)?.id, planTimeColumn(db, view.config)?.id];
    return rest.filter((c) => !placed.includes(c.id));
  }
  return rest;
}

/** Which columns this view shows; the title always does. */
function PropertiesPanel({ db, view, edit }: { db: MichiDatabase; view: MichiDbView; edit: DbEdit }) {
  const shown = new Set(shownColumns(db, view.config, view.type).map((c) => c.id));
  return (
    <div className="michi-db-panel">
      <span className="michi-db-panel__cap">Properties</span>
      {drawableColumns(db, view).map((c) => (
        <DbSwitch
          key={c.id}
          label={columnName(db, c)}
          checked={shown.has(c.id)}
          onChange={(on) => {
            const ops = toggleColumnOp(db, view, c, on);
            if (ops.length) void edit(ops, `${on ? 'Showed' : 'Hid'} ${columnName(db, c)}`);
          }}
        />
      ))}
    </div>
  );
}

// ── Sort ─────────────────────────────────────────────────────────────

function SortPanel({ db, config, save }: { db: MichiDatabase; config: MichiDbViewConfig; save: (c: MichiDbViewConfig, label: string) => void }) {
  const sorts = config.sorts;
  const put = (next: MichiDbSort[]) => save({ ...config, sorts: next }, 'Changed the sort');
  const unused = db.columns.find((c) => !sorts.some((s) => s.column === c.id));
  const dragFrom = useRef<number | null>(null);
  const move = (from: number, to: number) => {
    if (from === to) return;
    const next = sorts.slice();
    const [s] = next.splice(from, 1);
    next.splice(to, 0, s);
    put(next);
  };
  return (
    <div className="michi-db-panel">
      <span className="michi-db-panel__cap">Sort</span>
      {!sorts.length && <p className="michi-db-panel__empty">In the order rows were added</p>}
      {sorts.map((s, i) => {
        const c = db.columns.find((x) => x.id === s.column);
        return (
          <div
            key={`${s.column}\n${i}`}
            className="michi-db-rule"
            draggable
            onDragStart={() => { dragFrom.current = i; }}
            onDragOver={(event) => { if (dragFrom.current !== null) event.preventDefault(); }}
            onDrop={(event) => {
              event.preventDefault();
              const from = dragFrom.current;
              dragFrom.current = null;
              if (from !== null) move(from, i);
            }}
          >
            <span
              className="michi-db-grip"
              role="button"
              tabIndex={0}
              aria-label={`Move sort ${i + 1}`}
              onKeyDown={(event) => {
                if (event.key === 'ArrowUp' && i > 0) { event.preventDefault(); move(i, i - 1); }
                if (event.key === 'ArrowDown' && i < sorts.length - 1) { event.preventDefault(); move(i, i + 1); }
              }}
            >
              <GripIcon aria-hidden="true" />
            </span>
            <select
              className="ui-select michi-db-select michi-db-rule__grow"
              aria-label={`Sort ${i + 1} column`}
              value={s.column}
              onChange={(event) => put(sorts.map((x, j) => (j === i ? { ...x, column: event.currentTarget.value } : x)))}
            >
              {db.columns.map((x) => <option key={x.id} value={x.id}>{columnName(db, x)}</option>)}
            </select>
            {c && (
              <select
                className="ui-select michi-db-select"
                aria-label={`Sort ${i + 1} direction`}
                value={s.dir}
                onChange={(event) => put(sorts.map((x, j) => (j === i ? { ...x, dir: event.currentTarget.value === 'desc' ? 'desc' : 'asc' } : x)))}
              >
                <option value="asc">{sortLabel(db, c, 'asc')}</option>
                <option value="desc">{sortLabel(db, c, 'desc')}</option>
              </select>
            )}
            <button type="button" className="michi-db-icon-btn" aria-label={`Remove sort ${i + 1}`} onClick={() => put(sorts.filter((_, j) => j !== i))}>
              <CloseIcon aria-hidden="true" />
            </button>
          </div>
        );
      })}
      {unused && <button type="button" className="michi-db-link-btn" onClick={() => put([...sorts, { column: unused.id, dir: 'asc' }])}>+ Add sort</button>}
    </div>
  );
}

// ── Group ────────────────────────────────────────────────────────────

function GroupPanel({
  db,
  view,
  config,
  save,
  prefs,
  onPrefs,
}: {
  db: MichiDatabase;
  view: MichiDbView;
  config: MichiDbViewConfig;
  save: (c: MichiDbViewConfig, label: string) => void;
  prefs: GroupPrefs;
  onPrefs: (next: GroupPrefs) => void;
}) {
  const options = db.columns.filter((c) => GROUPABLE.has(c.type));
  const numbers = db.columns.filter((c) => c.type === 'number' || c.type === 'progress');
  // A board always splits by something; "None" only for the other views.
  const value = config.group && db.columns.some((c) => c.id === config.group) ? config.group : '';
  return (
    <div className="michi-db-panel">
      <span className="michi-db-panel__cap">Group</span>
      <select
        className="ui-select michi-db-select"
        aria-label="Group by"
        value={value}
        onChange={(event) => {
          const next = event.currentTarget.value;
          const { group: _drop, ...rest } = view.config;
          save(next ? { ...rest, group: next } : rest, 'Changed the grouping');
        }}
      >
        {view.type !== 'board' && <option value="">None</option>}
        {options.map((c) => <option key={c.id} value={c.id}>{columnName(db, c)}</option>)}
      </select>
      <DbSwitch label="Show counts" checked={prefs.showCounts} onChange={(on) => onPrefs({ ...prefs, showCounts: on })} />
      {numbers.map((c) => (
        <DbSwitch
          key={c.id}
          label={`${c.type === 'progress' ? 'Average of' : 'Sum of'} ${columnName(db, c)}`}
          checked={prefs.sums.includes(c.id)}
          onChange={(on) => onPrefs({ ...prefs, sums: on ? [...prefs.sums, c.id] : prefs.sums.filter((x) => x !== c.id) })}
        />
      ))}
      <DbSwitch label="Hide empty groups" checked={prefs.hideEmpty} onChange={(on) => onPrefs({ ...prefs, hideEmpty: on })} />
    </div>
  );
}

/** Which column is a plan's day and which its time of day; both fall back to the first that fits, as the plan does. */
function PlanPanel({ db, config, save, prefs, onPrefs }: {
  db: MichiDatabase;
  config: MichiDbViewConfig;
  save: (c: MichiDbViewConfig, label: string) => void;
  prefs: GroupPrefs;
  onPrefs: (next: GroupPrefs) => void;
}) {
  const pick = (label: string, columns: MichiDbColumn[], value: string | undefined, put: (id: string) => MichiDbViewConfig) => columns.length > 0 && (
    <>
      <span className="michi-db-panel__cap">{label}</span>
      <select className="ui-select michi-db-select" aria-label={label} value={value} onChange={(event) => save(put(event.currentTarget.value), 'Changed the plan')}>
        {columns.map((c) => <option key={c.id} value={c.id}>{columnName(db, c)}</option>)}
      </select>
    </>
  );
  return (
    <div className="michi-db-panel">
      {pick('Day', dateColumns(db), dateColumn(db, config)?.id, (date) => ({ ...config, date }))}
      {pick('Time of day', db.columns.filter((c) => c.type === 'select'), planTimeColumn(db, config)?.id, (group) => ({ ...config, group }))}
      <DbSwitch label="Hide empty times" checked={prefs.hideEmpty} onChange={(on) => onPrefs({ ...prefs, hideEmpty: on })} />
    </div>
  );
}
