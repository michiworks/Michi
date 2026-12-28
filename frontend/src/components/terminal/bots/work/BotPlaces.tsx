import React from 'react';
import { AnimatePresence } from 'motion/react';
import type { BotProfile, BotScope } from 'michi-shared';
import { usePhoneLayout } from '../../../../hooks/usePhoneLayout';
import { isImeComposing } from '../../../../lib/ime';
import { BottomSheet } from '../../../ui/BottomSheet';
import { foundRange, Marked, usePaletteList } from '../../../ui/paletteList';
import { MenuItem } from '../../../ui/Popover';
import { DbPopover } from '../../content/db/DbPopover';
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, FolderIcon, FoldersIcon, SearchIcon } from '../../icons';
import { BotFace } from './BotFace';
import { botsAt, botsOnlyAt, EVERY_PROJECT, foldersOf, isPicked, placeName, samePlace, togglePlace, type BotPlace } from './botScope';

/** Projects with a chip of their own: the most recently used. */
const QUICK = 4;

interface BotPlacesProps {
  labelledBy: string;
  /** Most recently used first; the order it opened with stays. */
  places: readonly BotPlace[];
  /** The other Bots. */
  bots: readonly BotProfile[];
  scope: readonly BotScope[];
  onChange: (scope: BotScope[]) => void;
}

/**
 * Where a Bot works: a chip for every project, for the projects used last and
 * for what is picked beside them; the rest, and folders, in a searchable list
 * that stays open while several are picked.
 */
export function BotPlaces({ labelledBy, places: latest, bots, scope, onChange }: BotPlacesProps) {
  const phone = usePhoneLayout();
  const places = useHeldOrder(latest);
  const row = React.useRef<HTMLDivElement>(null);
  const more = React.useRef<HTMLButtonElement>(null);
  const [listed, setListed] = React.useState(false);

  const quick = places.slice(0, QUICK).map(({ id }): BotScope => ({ workspaceId: id }));
  const beside = scope.filter((item) => item.workspaceId !== null && !quick.some((place) => samePlace(place, item)));
  const chips = [EVERY_PROJECT, ...quick, ...beside];
  const hidden = places.filter(({ id }) => !chips.some((item) => item.workspaceId === id && !item.path)).length;
  const hasMore = places.length > QUICK || places.some((place) => foldersOf(place, scope).length > 0);

  const toggle = (place: BotScope) => {
    // Every project goes by picking another place, not by being pressed again.
    if (place.workspaceId === null && isPicked(scope, place)) return;
    onChange(togglePlace(scope, place));
  };
  const close = () => setListed(false);
  const list = <PlaceList places={places} bots={bots} scope={scope} onToggle={toggle} />;

  return (
    <div ref={row} role="group" aria-labelledby={labelledBy} className="bot-places__row">
      {chips.map((place) => (
        <button key={`${place.workspaceId}/${place.path ?? ''}`} type="button" className="bot-place" aria-pressed={isPicked(scope, place)}
          onClick={() => {
            toggle(place);
            // This chip goes with its pick, and would take the focus along.
            if (beside.includes(place)) more.current?.focus();
          }}>
          {place.workspaceId === null ? <FoldersIcon /> : <FolderIcon />}
          <span className="bot-place__name">{placeName(place, places)}</span>
        </button>
      ))}
      {hasMore && (
        <button ref={more} type="button" className="bot-place" aria-haspopup="dialog" aria-expanded={listed} onClick={() => setListed((open) => !open)}>
          <span className="bot-place__name">{hidden > 0 ? `${hidden} more` : 'More'}</span>
          <ChevronDownIcon />
        </button>
      )}
      {phone ? <BottomSheet open={listed} onClose={close} aria-label="Projects"><div className="michi-menu-scope bot-places__sheet">{list}</div></BottomSheet> : (
        <AnimatePresence>
          {/* Hung from the row: the button moves along as chips are added before it. */}
          {listed && row.current && <DbPopover anchor={row.current} label="Projects" width={288} className="bot-places__menu"
            onClose={(reason) => { close(); if (reason === 'escape') more.current?.focus(); }}>{list}</DbPopover>}
        </AnimatePresence>
      )}
    </div>
  );
}

/** The places in the order they were first seen here: one used meanwhile does not move under the pointer. */
function useHeldOrder(places: readonly BotPlace[]): BotPlace[] {
  const [order, setOrder] = React.useState<readonly string[]>([]);
  const fresh = places.filter(({ id }) => !order.includes(id));
  if (fresh.length > 0) setOrder([...order, ...fresh.map(({ id }) => id)]);
  return [...order.flatMap((id) => places.find((place) => place.id === id) ?? []), ...fresh];
}

interface PlaceRow {
  place: BotScope;
  label: string;
  there: readonly BotProfile[];
  /** A folder under its project. */
  inside?: boolean;
  /** The project whose folders this row opens. */
  opens?: string;
}

function PlaceList({ places, bots, scope, onToggle }: Pick<BotPlacesProps, 'places' | 'bots' | 'scope'> & { onToggle: (place: BotScope) => void }) {
  const id = React.useId();
  const phone = usePhoneLayout();
  const [search, setSearch] = React.useState('');
  const [active, setActive] = React.useState(-1);
  /** Projects whose folders show; one with a picked folder starts open. */
  const [open, setOpen] = React.useState<readonly string[]>(() => scope.flatMap((item) => (item.workspaceId && item.path ? [item.workspaceId] : [])));

  const query = search.trim().toLowerCase();
  const rows: PlaceRow[] = query ? [] : [{ place: EVERY_PROJECT, label: placeName(EVERY_PROJECT, places), there: botsAt(bots, EVERY_PROJECT) }];
  for (const project of places) {
    const folders = foldersOf(project, scope);
    const unfolded = query !== '' || open.includes(project.id);
    if (project.name.toLowerCase().includes(query)) {
      rows.push({ place: { workspaceId: project.id }, label: project.name, there: botsOnlyAt(bots, project.id, unfolded ? folders : []), ...(!query && folders.length > 0 && { opens: project.id }) });
    }
    if (!unfolded) continue;
    for (const path of folders) {
      const place = { workspaceId: project.id, path };
      if (path.toLowerCase().includes(query)) rows.push({ place, label: query ? placeName(place, places) : path, there: botsAt(bots, place), inside: !query });
    }
  }
  const { listRef, pointerSetActive } = usePaletteList({ active, count: rows.length, view: query, onActive: setActive });
  const type = (text: string) => { setSearch(text); setActive(text.trim() ? 0 : -1); };
  const fold = (projectId: string) => setOpen((was) => (was.includes(projectId) ? was.filter((item) => item !== projectId) : [...was, projectId]));

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (isImeComposing(event)) return;
    const row = rows[active];
    if (event.key === 'ArrowDown') setActive(Math.min(rows.length - 1, active + 1));
    else if (event.key === 'ArrowUp') setActive(Math.max(0, active - 1));
    else if (event.key === 'Enter') {
      if (row) onToggle(row.place);
      if (row && query) type('');
    } else if (row?.opens && !search && (event.key === 'ArrowRight' ? !open.includes(row.opens) : event.key === 'ArrowLeft' && open.includes(row.opens))) fold(row.opens);
    else return;
    event.preventDefault();
  };

  return <>
    <div className="michi-menu-search bot-places__search">
      <SearchIcon />
      <input data-autofocus="" value={search} placeholder="Search projects" aria-label="Search projects" autoComplete="off" spellCheck={false}
        role="combobox" aria-expanded aria-controls={`${id}-list`} aria-activedescendant={rows[active] ? `${id}-${active}` : undefined}
        onChange={(event) => type(event.target.value)} onKeyDown={onKeyDown} />
    </div>
    <div ref={listRef} className="bot-places__list"><ul id={`${id}-list`} role="listbox" aria-label="Projects" aria-multiselectable className="michi-menu-list">
      {rows.map(({ place, label, there, inside, opens }, i) => {
        const picked = isPicked(scope, place);
        return (
          <React.Fragment key={`${place.workspaceId}/${place.path ?? ''}`}>
            <MenuItem id={`${id}-${i}`} role="option" aria-selected={picked} active={!phone && i === active} className={inside ? 'bot-places__folder' : undefined}
              onMouseDown={(event) => event.preventDefault()} onMouseMove={(event) => pointerSetActive(i, event)} onClick={() => onToggle(place)}>
              {!inside && (place.workspaceId === null ? <FoldersIcon /> : <FolderIcon />)}
              <span className="bot-place__name"><Marked text={label} ranges={foundRange(label, query)} /></span>
              {opens && (
                <button type="button" tabIndex={-1} className="bot-places__fold" aria-label={`Folders in ${label}`} aria-expanded={open.includes(opens)}
                  onClick={(event) => { event.stopPropagation(); fold(opens); }}><ChevronRightIcon /></button>
              )}
              <span className="bot-places__end">
                {there.map((bot) => <BotFace key={bot.id} seed={bot.seed} hue={bot.hue} builtin={bot.builtin} size={18} />)}
                {there.length > 0 && <span className="sr-only">, with {there.map((bot) => bot.name).join(', ')}</span>}
                <span className="bot-places__check">{picked && <CheckIcon />}</span>
              </span>
            </MenuItem>
            {place.workspaceId === null && <li role="presentation" className="michi-menu-divider" />}
          </React.Fragment>
        );
      })}
      {rows.length === 0 && <li role="presentation" className="palette-empty">No projects</li>}
    </ul></div>
  </>;
}
