import React, { useRef, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import {
  CalendarIcon, CalendarRangeIcon, CodeIcon, CopyIcon, EditIcon, GanttIcon, GridIcon, KanbanIcon, ListIcon, PlusIcon, TableIcon, TrashIcon,
  type IconComponent,
} from '../../icons';
import type { MichiDatabase, MichiDbView, MichiDbViewType } from 'michi-shared';
import ContextMenu, { menuOpenKey, type MenuItem } from '../../../ContextMenu';
import { usePhoneLayout } from '../../../../hooks/usePhoneLayout';
import { HoverTip } from '../../../ui/Popover';
import { DbMenuItem, DbPopover } from './DbPopover';
import { VIEW_TYPE_LABEL, viewName } from './dbLabels';
import { addViewOp, duplicateViewOp, renameViewOp } from './dbOps';
import type { DbEdit } from './views/viewTypes';
import { isImeComposing } from '../../../../lib/ime';
import { tabStripKeyTarget } from '../../tabKeys';

export const VIEW_ICON: Record<MichiDbViewType, IconComponent> = {
  table: TableIcon,
  board: KanbanIcon,
  list: ListIcon,
  calendar: CalendarIcon,
  gallery: GridIcon,
  timeline: GanttIcon,
  plan: CalendarRangeIcon,
  custom: CodeIcon,
};

/** What `+` offers. A custom view needs widgets, which are off. */
const NEW_VIEW_TYPES: MichiDbViewType[] = ['table', 'board', 'list', 'timeline', 'calendar', 'plan', 'gallery'];

type MenuState = { kind: 'view'; view: MichiDbView; anchor: HTMLElement | { x: number; y: number } } | { kind: 'add'; anchor: HTMLElement } | null;

/**
 * The database's saved views as tabs, each with its type's icon. ←/→ move
 * between them and Home/End go to the ends; a click on the open one, or a
 * right-click on any, renames, duplicates or deletes it; `+` makes a new one
 * of the chosen type and opens it, or (where someone can build one) asks for
 * a custom view.
 */
export function ViewTabs({
  db,
  view,
  edit,
  onSelect,
  panelId,
  tabId,
  onAddCustomView,
}: {
  db: MichiDatabase;
  view: MichiDbView;
  edit: DbEdit;
  onSelect: (id: string) => void;
  panelId: string;
  tabId: (id: string) => string;
  /** Offers Custom… in the add menu: a custom view is built for the person, not picked from a type. */
  onAddCustomView?: () => void;
}) {
  const phone = usePhoneLayout();
  const [menu, setMenu] = useState<MenuState>(null);
  const [renaming, setRenaming] = useState<{ view: MichiDbView; anchor: HTMLElement } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const views = db.views;

  const add = (type: MichiDbViewType) => {
    setMenu(null);
    const { id, op } = addViewOp(db, type);
    void edit([op], `Added view ${VIEW_TYPE_LABEL[type]}`);
    onSelect(id);
  };
  const duplicate = (v: MichiDbView) => {
    setMenu(null);
    const { id, op } = duplicateViewOp(db, v);
    void edit([op], 'Duplicated the view');
    onSelect(id);
  };
  const remove = (v: MichiDbView) => {
    setMenu(null);
    const rest = views.filter((x) => x.id !== v.id);
    if (!rest.length) return;
    if (v.id === view.id) onSelect(rest[0].id);
    void edit([{ op: 'view.delete', id: v.id }], `Deleted view ${viewName(db, v)}`);
  };
  const tabOf = (v: MichiDbView) =>
    Array.from(list.current?.querySelectorAll<HTMLElement>('[data-view-id]') ?? []).find((el) => el.dataset.viewId === v.id) ?? null;

  const viewMenuOpen = (v: MichiDbView) => (menu?.kind === 'view' && menu.view.id === v.id) || renaming?.view.id === v.id;
  const press = (v: MichiDbView, tab: HTMLElement) => {
    if (v.id !== view.id) onSelect(v.id);
    else setMenu(viewMenuOpen(v) ? null : { kind: 'view', view: v, anchor: tab });
  };

  const onKey = (event: React.KeyboardEvent<HTMLElement>, current: MichiDbView) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      press(current, event.currentTarget);
      return;
    }
    const at = tabStripKeyTarget(event, views.findIndex((v) => v.id === current.id), views.length);
    if (at === null) return;
    event.preventDefault();
    const next = views[at];
    onSelect(next.id);
    tabOf(next)?.focus();
  };

  return (
    <div className="michi-db-tabs">
      <div ref={list} role="tablist" aria-label="Views" className="michi-db-tabs__list">
        {views.map((v) => {
          const active = v.id === view.id;
          // A view a newer Michi added has a type this one does not know.
          const Icon = VIEW_ICON[v.type] ?? TableIcon;
          return (
            <HoverTip key={v.id} label="View options" disabled={!active || menu !== null || renaming !== null}>
              <button
                type="button"
                id={tabId(v.id)}
                role="tab"
                data-view-id={v.id}
                aria-selected={active}
                aria-controls={panelId}
                tabIndex={active ? 0 : -1}
                className="michi-db-tab"
                data-active={active ? 'true' : undefined}
                data-context-target=""
                aria-haspopup={active ? 'menu' : undefined}
                aria-expanded={active || viewMenuOpen(v) ? viewMenuOpen(v) : undefined}
                onClick={(event) => press(v, event.currentTarget)}
                onKeyDown={(event) => onKey(event, v)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  setMenu({ kind: 'view', view: v, anchor: { x: event.clientX, y: event.clientY } });
                }}
              >
                <Icon aria-hidden="true" />
                <span>{viewName(db, v)}</span>
              </button>
            </HoverTip>
          );
        })}
      </div>
      <HoverTip label="Add view" disabled={menu !== null}>
        <button
          type="button"
          className="michi-db-icon-btn"
          aria-label="Add view"
          aria-haspopup="menu"
          aria-expanded={menu?.kind === 'add'}
          onClick={(event) => { const anchor = event.currentTarget; setMenu((open) => (open?.kind === 'add' ? null : { kind: 'add', anchor })); }}
        >
          <PlusIcon aria-hidden="true" />
        </button>
      </HoverTip>

      <AnimatePresence>{menu?.kind === 'add' && (
        <DbPopover key={menuOpenKey(menu)} anchor={menu.anchor} label="Add view" role="menu" width={180} onClose={() => setMenu(null)}>
          {NEW_VIEW_TYPES.map((t) => {
            const Icon = VIEW_ICON[t];
            return <DbMenuItem key={t} icon={<Icon />} label={VIEW_TYPE_LABEL[t]} onSelect={() => add(t)} />;
          })}
          {onAddCustomView && (
            <DbMenuItem
              icon={<CodeIcon />}
              label={`${VIEW_TYPE_LABEL.custom}…`}
              onSelect={() => { setMenu(null); onAddCustomView(); }}
            />
          )}
        </DbPopover>
      )}
      {menu?.kind === 'view' && !phone && (
        <DbPopover key={menuOpenKey(menu)} anchor={menu.anchor} label={`${viewName(db, menu.view)} view`} role="menu" width={180} onClose={() => setMenu(null)}>
          <DbMenuItem
            icon={<EditIcon />}
            label="Rename"
            onSelect={() => {
              const v = menu.view;
              setMenu(null);
              onSelect(v.id);
              const anchor = tabOf(v);
              if (anchor) setRenaming({ view: v, anchor });
            }}
          />
          <DbMenuItem icon={<CopyIcon />} label="Duplicate" onSelect={() => duplicate(menu.view)} />
          <DbMenuItem icon={<TrashIcon />} label="Delete" danger disabled={views.length < 2} onSelect={() => remove(menu.view)} />
        </DbPopover>
      )}</AnimatePresence>
      {menu?.kind === 'view' && phone && (() => {
        const v = menu.view;
        const tab = tabOf(v);
        const at = menu.anchor instanceof HTMLElement ? menu.anchor.getBoundingClientRect() : null;
        const items: MenuItem[] = [
          {
            id: 'rename',
            label: 'Rename',
            run: () => {
              setMenu(null);
              onSelect(v.id);
              if (tab) setRenaming({ view: v, anchor: tab });
            },
          },
          { id: 'duplicate', label: 'Duplicate', run: () => duplicate(v) },
          { id: 'delete', label: 'Delete', danger: true, disabled: views.length < 2, run: () => remove(v) },
        ];
        return (
          <ContextMenu
            x={at ? at.left + at.width / 2 : (menu.anchor as { x: number }).x}
            y={at ? at.top + at.height / 2 : (menu.anchor as { y: number }).y}
            anchor={tab}
            sections={[{ items }]}
            onClose={() => setMenu(null)}
          />
        );
      })()}
      <AnimatePresence>{renaming && (
        <RenameView
          key={menuOpenKey(renaming)}
          db={db}
          view={renaming.view}
          anchor={renaming.anchor}
          onDone={(name) => {
            const v = renaming.view;
            setRenaming(null);
            if (name && name !== viewName(db, v)) void edit([renameViewOp(v, name)], 'Renamed the view');
          }}
        />
      )}</AnimatePresence>
    </div>
  );
}

/** A small field under the tab: Enter or a press elsewhere saves, Esc gives up. */
function RenameView({ db, view, anchor, onDone }: { db: MichiDatabase; view: MichiDbView; anchor: HTMLElement; onDone: (name: string | null) => void }) {
  const [text, setText] = useState(viewName(db, view));
  const done = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    onDone(save ? text.trim() || null : null);
  };
  return (
    <DbPopover anchor={anchor} label="Rename view" width={220} onClose={(reason) => finish(reason === 'outside')}>
      <input
        data-autofocus
        className="michi-db-input"
        aria-label="View name"
        value={text}
        maxLength={100}
        onChange={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !isImeComposing(event)) {
            event.preventDefault();
            finish(true);
          }
        }}
      />
    </DbPopover>
  );
}
