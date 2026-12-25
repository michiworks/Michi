import React, { useRef, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import type { MichiDatabase, MichiDbColumn, MichiDbFilter, MichiDbFilterOp, MichiDbView } from 'michi-shared';
import { CheckIcon, CloseIcon, PlusIcon } from '../../icons';
import { HoverTip } from '../../../ui/Popover';
import { isImeComposing } from '../../../../lib/ime';
import { OptionPill } from './CellView';
import { columnIcon } from './ColumnMenu';
import { DbMenuItem, DbPopover, type DbAnchor } from './DbPopover';
import { isActiveFilter, NO_VALUE_OPS, OPS_FOR, parseNumberText, type CellValue } from './dbModel';
import { columnName, filterChipText, filterPillText, OP_LABEL } from './dbLabels';
import { viewSave } from './dbOps';
import type { DbEdit } from './views/viewTypes';

export interface FilterRules {
  rules: MichiDbFilter[];
  /** The rule whose editor is open. */
  open: number | null;
  /** Opens a rule's editor, or closes it: a rule left without a value goes back to what is saved, a new one goes. */
  show: (at: number | null) => void;
  add: (column: MichiDbColumn) => void;
  set: (at: number, rule: MichiDbFilter, close?: boolean) => void;
  remove: (at: number) => void;
  clear: () => void;
  match: (match: 'all' | 'any') => void;
}

/**
 * A view's conditions as its filter row edits them. The view is saved once a
 * condition means something: one still waiting for its value is this row's
 * only. What is saved shows at once and is put back if Michi refuses it; a
 * change made elsewhere (an Undo, another window) starts the row over.
 */
export function useFilterRules(db: MichiDatabase, view: MichiDbView, edit: DbEdit): FilterRules {
  const { config } = view;
  const complete = (rule: MichiDbFilter | undefined) => !!rule && isActiveFilter(db.columns, rule);
  const saved = config.filters;
  const savedKey = JSON.stringify(saved);
  const [state, setState] = useState({ view: view.id, saved, rules: saved, open: null as number | null });
  let now = state;
  if (state.view !== view.id || JSON.stringify(state.saved) !== savedKey) {
    const at = state.view === view.id ? state.open : null;
    // A new one still being filled in stays, after what is saved now.
    const pending = at !== null && at >= state.saved.length && !complete(state.rules[at]) ? state.rules[at] : null;
    const rules = pending ? [...saved, pending] : saved;
    now = { view: view.id, saved, rules, open: pending ? saved.length : at !== null && at < saved.length ? at : null };
    setState(now);
  }
  const { rules, open } = now;
  const draw = (next: MichiDbFilter[], nextOpen: number | null) => setState({ view: view.id, saved, rules: next, open: nextOpen });

  /** The rules without one that was left unfinished. */
  const settled = () => rules.flatMap((rule, i) => (i !== open || complete(rule) ? [rule] : saved[i] ? [saved[i]] : []));
  const put = (next: MichiDbFilter[], nextOpen: number | null, label: string, match = config.match) => {
    draw(next, nextOpen);
    if (JSON.stringify(next) === savedKey && match === config.match) return;
    void edit([viewSave(view, { ...config, filters: next, match })], label).then((taken) => {
      if (!taken) setState((s) => (s.rules === next ? { ...s, rules: s.saved, open: null } : s));
    });
  };

  return {
    rules,
    open,
    show: (at) => draw(settled(), at),
    add: (column) => {
      const rule: MichiDbFilter = { column: column.id, op: OPS_FOR[column.type][0] };
      const base = settled();
      const next = [...base, rule];
      if (complete(rule)) put(next, base.length, 'Added a filter');
      else draw(next, base.length);
    },
    set: (at, rule, close) => {
      const next = rules.map((x, i) => (i === at ? rule : x));
      if (complete(rule)) put(next, close ? null : at, 'Changed the filters');
      else draw(close ? settled() : next, close ? null : at);
    },
    remove: (at) => put(settled().filter((_, i) => i !== at), null, 'Removed a filter'),
    clear: () => put([], null, 'Cleared the filters'),
    match: (match) => put(settled(), null, 'Changed the filters', match),
  };
}

/** The columns to filter by, under the toolbar's Filter or the row's own. */
export function FilterColumnMenu({ db, anchor, align, onPick, onClose }: { db: MichiDatabase; anchor: DbAnchor; align?: 'start' | 'end'; onPick: (column: MichiDbColumn) => void; onClose: () => void }) {
  return (
    <DbPopover anchor={anchor} align={align} label="Filter by" role="menu" width={220} onClose={onClose}>
      {db.columns.map((c) => {
        const Icon = columnIcon(c);
        return <DbMenuItem key={c.id} icon={<Icon />} label={columnName(db, c)} onSelect={() => { onClose(); onPick(c); }} />;
      })}
    </DbPopover>
  );
}

/** The view's conditions, each edited or removed where it stands. The word between them says whether a row meets all or any. */
export function FilterRow({ db, view, filters }: { db: MichiDatabase; view: MichiDbView; filters: FilterRules }) {
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const { rules, open } = filters;
  const shown = rules.flatMap((rule, at) => {
    const column = db.columns.find((c) => c.id === rule.column);
    return column && (at === open || isActiveFilter(db.columns, rule)) ? [{ rule, at, column }] : [];
  });
  if (!shown.length) return null;
  const all = view.config.match === 'all';
  return (
    <div className="michi-db-filters" role="group" aria-label="Filters">
      {shown.map(({ rule, at, column }, i) => (
        <React.Fragment key={at}>
          {i > 0 && (
            <HoverTip label={all ? 'Match any' : 'Match all'}>
              <button type="button" className="michi-db-filters__btn" aria-label={all ? 'And: match any instead' : 'Or: match all instead'} onClick={() => filters.match(all ? 'any' : 'all')}>
                {all ? 'and' : 'or'}
              </button>
            </HoverTip>
          )}
          <FilterPill
            db={db}
            column={column}
            rule={rule}
            open={at === open}
            onOpen={() => filters.show(at)}
            onClose={() => filters.show(null)}
            onChange={(next, close) => filters.set(at, next, close)}
            onRemove={() => {
              addButton.current?.focus({ preventScroll: true });
              filters.remove(at);
            }}
          />
        </React.Fragment>
      ))}
      <button
        ref={addButton}
        type="button"
        className="michi-db-filters__btn"
        aria-label="Add filter"
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        onClick={(event) => { const el = event.currentTarget; setMenu((anchor) => (anchor ? null : el)); }}
      >
        <PlusIcon aria-hidden="true" />
        Filter
      </button>
      {shown.length > 1 && <button type="button" className="michi-db-filters__btn" onClick={filters.clear}>Clear</button>}
      <AnimatePresence>{menu && <FilterColumnMenu key="add-filter" db={db} anchor={menu} onPick={filters.add} onClose={() => setMenu(null)} />}</AnimatePresence>
    </div>
  );
}

type Done = (reason: 'enter' | 'escape' | 'outside') => void;

function FilterPill({ db, column, rule, open, onOpen, onClose, onChange, onRemove }: {
  db: MichiDatabase;
  column: MichiDbColumn;
  rule: MichiDbFilter;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onChange: (rule: MichiDbFilter, close?: boolean) => void;
  onRemove: () => void;
}) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const done = useRef<Done | null>(null);
  const Icon = columnIcon(column);
  return (
    <span className="michi-db-filter" data-open={open ? 'true' : undefined}>
      <button ref={setAnchor} type="button" className="michi-db-filter__edit" aria-haspopup="dialog" aria-expanded={open} onClick={() => (open ? done.current?.('outside') : onOpen())}>
        <Icon aria-hidden="true" />
        <span className="michi-db-filter__text"><b>{columnName(db, column)}</b>{filterPillText(db, column, rule)}</span>
      </button>
      <button type="button" className="michi-db-filter__x" aria-label={`Remove filter ${filterChipText(db, db.columns, rule)}`} onClick={onRemove}>
        <CloseIcon size="sm" aria-hidden="true" />
      </button>
      <AnimatePresence>{open && anchor && (
        <FilterEditor key="editor" db={db} column={column} rule={rule} anchor={anchor} done={done} onChange={onChange} onRemove={onRemove} onClose={onClose} />
      )}</AnimatePresence>
    </span>
  );
}

const isNumber = (c: MichiDbColumn) => c.type === 'number' || c.type === 'progress';
const picksOption = (c: MichiDbColumn) => c.type === 'select' || c.type === 'multi' || (c.type === 'app' && !!c.options?.length);

/** A rule's value as its field starts. */
function startText(c: MichiDbColumn, value: CellValue | undefined): string {
  if (typeof value === 'number') return String(c.type === 'progress' ? Math.round(value * 100) : value);
  return typeof value === 'string' ? (c.type === 'date' ? value.slice(0, 10) : value) : '';
}

/**
 * One condition: how it compares, then its value. An option is a click, and
 * typed text is taken on Enter or a press elsewhere; Esc keeps what was there.
 */
function FilterEditor({ db, column: c, rule, anchor, done, onChange, onRemove, onClose }: {
  db: MichiDatabase;
  column: MichiDbColumn;
  rule: MichiDbFilter;
  anchor: HTMLElement;
  /** Closes the editor as a press elsewhere does, for the pill's own click. */
  done: React.MutableRefObject<Done | null>;
  onChange: (rule: MichiDbFilter, close?: boolean) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const [start] = useState(() => startText(c, rule.value));
  const [text, setText] = useState(start);
  const [bad, setBad] = useState(false);
  const name = columnName(db, c);
  const typed = !NO_VALUE_OPS.has(rule.op) && !picksOption(c) && c.type !== 'date';
  const picked = Array.isArray(rule.value) ? rule.value[0] : rule.value;
  const pickedAt = Math.max(0, (c.options ?? []).findIndex((o) => o.value === picked));
  const withValue = (op: MichiDbFilterOp, value: CellValue | undefined): MichiDbFilter =>
    (NO_VALUE_OPS.has(op) || value === undefined || value === null ? { column: c.id, op } : { column: c.id, op, value });
  /** What is typed, as a value; null when it is not the number the column takes. */
  const readText = (): { value: CellValue | undefined } | null => {
    if (!text.trim()) return { value: undefined };
    if (!isNumber(c)) return { value: text };
    const number = parseNumberText(text, c.type === 'progress');
    return number.ok ? { value: number.value ?? undefined } : null;
  };
  const finish: Done = (reason) => {
    if (!typed || reason === 'escape' || text === start) {
      onClose();
      return;
    }
    const read = readText();
    if (!read && reason === 'enter') setBad(true);
    else if (!read) onClose();
    else if (read.value === undefined) onRemove();
    else onChange(withValue(rule.op, read.value), true);
  };
  done.current = finish;

  return (
    <DbPopover anchor={anchor} label={`${name} filter`} width={240} onClose={finish}>
      <div className="michi-db-panel">
        <div className="michi-db-panel__head">
          <span className="michi-db-panel__cap">{name}</span>
          <select
            className="ui-select michi-db-select"
            aria-label="Condition"
            value={rule.op}
            onChange={(event) => {
              const op = event.currentTarget.value as MichiDbFilterOp;
              onChange(withValue(op, typed ? readText()?.value ?? rule.value : rule.value));
            }}
          >
            {OPS_FOR[c.type].map((op) => <option key={op} value={op}>{OP_LABEL[op]}</option>)}
          </select>
        </div>
        {!NO_VALUE_OPS.has(rule.op) && picksOption(c) && (
          <div className="michi-db-picker__list" role="listbox" aria-label={name}>
            {(c.options ?? []).map((o, i) => {
              const on = o.value === picked;
              return (
                <button
                  key={o.value}
                  type="button"
                  role="option"
                  aria-selected={on}
                  className="michi-db-picker__option"
                  data-autofocus={i === pickedAt ? '' : undefined}
                  onClick={() => onChange(withValue(rule.op, o.value), true)}
                >
                  <OptionPill db={db} column={c} value={o.value} />
                  {on && <CheckIcon aria-hidden="true" />}
                </button>
              );
            })}
            {!c.options?.length && <span className="michi-db-picker__empty">No options yet</span>}
          </div>
        )}
        {!NO_VALUE_OPS.has(rule.op) && c.type === 'date' && (
          <input
            data-autofocus
            type="date"
            className="michi-db-input"
            aria-label="Value"
            value={startText(c, rule.value)}
            onChange={(event) => onChange(withValue(rule.op, event.currentTarget.value || undefined))}
          />
        )}
        {typed && (
          <span className="michi-db-filter__field">
            <input
              data-autofocus
              className="michi-db-input"
              aria-label="Value"
              aria-invalid={bad || undefined}
              placeholder={c.type === 'progress' ? '%' : 'Value'}
              value={text}
              onChange={(event) => { setText(event.currentTarget.value); setBad(false); }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || isImeComposing(event)) return;
                event.preventDefault();
                finish('enter');
              }}
            />
            {bad && <span className="michi-db-editor__error" role="alert">{c.type === 'progress' ? 'Type a percent, like 40' : 'Type a number'}</span>}
          </span>
        )}
      </div>
    </DbPopover>
  );
}
