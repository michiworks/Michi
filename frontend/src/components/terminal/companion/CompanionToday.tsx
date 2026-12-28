import { useFadeOnShow, usePreviousIds } from '../useFadeOnShow';
import { CardStrip } from './CompanionChatTab';
import { rememberChoiceUndo } from '../../../state/companion/companionChoiceUndo';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { toast } from 'sonner';
import { isOpenCompanionItem, type CompanionCheckinChangeDto, type CompanionConfigurableSource, type CompanionItemDto } from 'michi-shared';
import { Button } from '../../ui/controls';
import { MichiSectionLabel } from '../content/MichiSectionLabel';
import {
  ArchiveIcon, ChatIcon, CheckIcon, ChevronRightIcon, CollapseAllIcon, DigestIcon, EditIcon, ExpandAllIcon, FolderIcon, PullRequestIcon,
  SpinnerIcon, WarningIcon, type IconComponent,
} from '../icons';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { needYou } from '../../../lib/needYou';
import { useMinuteClock } from '../content/home/useMinuteClock';
import { CompanionApiError, checkCompanionNow, disbandCompanionGroup, type CompanionSnapshot } from '../../../services/api/companion';
import {
  actOnCompanionItem,
  companionItemShowsOnToday,
  markCompanionItemsSeen,
  scheduleCompanionRefresh,
  startCompanionItemWork,
} from '../../../state/companion/companionStore';
import { takeCompanionFocusItem, useCompanionPanel } from '../../../state/companion/companionPanel';
import { useCompanionName } from '../../../state/companion/companionName';
import { companionClock } from '../../../state/companion/companionView';
import {
  companionTodayHeadline,
  companionTodayView,
  type CompanionTodayEntry,
  type CompanionTodayFold,
  type CompanionTodayHealth,
  type CompanionTodayView,
} from '../../../state/companion/companionToday';
import { CompanionItemLine, CompanionItemRow, companionLinesMix, restoreCompanionRow } from './CompanionItemRow';
import { CompanionWorkProvider, type CompanionWorkActions } from './CompanionItemWork';
import { useOptionalChatProjects, useOptionalStructuralSelector } from '../../../state/chatStore';
import type { ChatNodeState } from '../../../state/chatTypes';
import { waitEndedHere } from '../../../state/endedWaits';
import { isSystemWorkspace } from '../../../state/assistant/systemWorkspace';
import { backendConnectionIdForWorkspace } from '../../../config/backendConnections';
import { isLocalConnectionId } from '../../../config/backendIdentity';
import { CompanionReminders } from './CompanionReminders';
import { CompanionVisibleText } from './CompanionVisibleText';
import { CheckMeta, CompanionCheckMarksProvider, CompanionCheckStrip, CompanionRefreshButton, useResolvedHold } from './CompanionCheck';
import { companionCheckMarkOf, companionCheckMarks, shownCompanionCheck, useCompanionCheck, type CompanionCheckMark } from '../../../state/companion/companionCheck';

import { REVEAL_FLASH_MS } from '../../../state/pages/revealPageTarget';

/** How long an item a check-in dismissed is listed under "Moved by <name>", with its Undo; a snooze stays listed until it ends. */
const COMPANION_MOVED_OFF_TODAY_MS = 24 * 3_600_000;

/** The keys of the folds Today opens and closes; a group's key is its entry's. */
const SPILL = 'spill';
const ASIDE = 'aside';

/**
 * What the check-ins did to Today's items (DESIGN-v2 §2.7, snapshot.checkinChanges,
 * newest first): for each item, the newest change, while it stands (the
 * backend's Undo-all check: not undone, and the item is still as the change
 * left it; W3-F3-review #1). What the user, the item's source or a later run
 * did since is theirs, not the check-in's.
 * `restored`: items on Today that a check-in brought back (their row says so).
 * `movedOff`: items a check-in took off Today, newest first, each with Undo:
 * a dismissal for COMPANION_MOVED_OFF_TODAY_MS, a snooze until it ends.
 */
function companionTodayChanges(
  changes: readonly CompanionCheckinChangeDto[] | undefined,
  items: readonly Pick<CompanionItemDto, 'id'>[],
  now: number,
): { restored: ReadonlyMap<string, CompanionCheckinChangeDto>; movedOff: CompanionCheckinChangeDto[] } {
  const onToday = new Set(items.map((item) => item.id));
  const newest = new Map<string, CompanionCheckinChangeDto>();
  for (const change of changes ?? []) {
    if (change.targetKind === 'item' && !newest.has(change.targetId)) newest.set(change.targetId, change);
  }
  const restored = new Map<string, CompanionCheckinChangeDto>();
  const movedOff: CompanionCheckinChangeDto[] = [];
  for (const change of newest.values()) {
    if (!change.standing || change.undoneAt !== null) continue;
    if (onToday.has(change.targetId)) {
      if (change.action === 'restore') restored.set(change.targetId, change);
    } else if (change.action === 'dismiss'
      ? now - change.at <= COMPANION_MOVED_OFF_TODAY_MS
      : change.action === 'snooze' && change.snoozedUntil !== null && change.snoozedUntil > now) {
      movedOff.push(change);
    }
  }
  return { restored, movedOff };
}

const MOVED_BY: Partial<Record<CompanionCheckinChangeDto['action'], string>> = { dismiss: 'Dismissed', snooze: 'Snoozed' };

/**
 * "Dismissed by <name> — <reason> · Undo": Undo puts the item back on Today
 * (its restore action). Success is said only when the answer shows on Today:
 * the backend leaves a resolved item as it is, and an off source keeps its
 * items out of sight.
 */
function MovedOffRow({ change, name, settings }: { change: CompanionCheckinChangeDto; name: string; settings: CompanionSnapshot['settings'] }) {
  const [busy, setBusy] = useState(false);
  const title = change.title ?? 'An item';
  const undo = async () => {
    setBusy(true);
    try {
      const answer = await restoreCompanionRow(change.targetId, change.version);
      if (companionItemShowsOnToday(answer, settings)) toast(`Put “${title}” back on Today`);
      else if (!isOpenCompanionItem(answer, Date.now())) toast(`“${title}” is no longer open, so it can’t go back on Today`);
      else toast(`Put “${title}” back, but its source is off in Settings, so Today doesn’t show it`);
    } catch (error) {
      toast.error(`Couldn’t put it back: ${error instanceof Error && error.message ? error.message : 'unknown error'}`);
    } finally {
      setBusy(false);
    }
  };
  // A line of the fold it sits in: what it was, what the check-in did and why on one line, then its two steps apart.
  return (
    <div className="companion-moved" data-moved-item-id={change.targetId}>
      <span className="companion-moved__title" title={title}><CompanionVisibleText text={title} /></span>
      <p className="companion-moved__by" title={change.reason ?? undefined}>
        {MOVED_BY[change.action] ?? 'Changed'} by {name}
        {change.reason && <> — <CompanionVisibleText text={change.reason} wrap /></>}
      </p>
      <span className="companion-moved__acts">
        <button type="button" className="companion-link-btn" disabled={busy} aria-label={`Undo: ${title}`}
          onClick={() => { void undo(); }}>Undo</button>
        {change.action === 'dismiss' && <button type="button" className="companion-link-btn" disabled={busy}
          onClick={() => { setBusy(true); void actOnCompanionItem(change.targetId, { action: 'feedback', feedback: 'down', reason: 'should_have_told_me', version: change.version })
            .then(() => toast('Feedback recorded'), () => toast.error('Couldn’t record feedback')).finally(() => setBusy(false)); }}>Should have told me</button>}
      </span>
    </div>
  );
}

/**
 * Michi cannot see, or cannot think: one line per cause, above everything
 * else, each with the one thing that helps from here (Check again after
 * signing in, a retry for the source that failed, Settings for the model that
 * refuses to run). Without these lines the rows below look like a judgement
 * Michi made, when nothing of the sort happened.
 */
function HealthLine({ line, onOpenSettings }: { line: CompanionTodayHealth; onOpenSettings(): void }) {
  const [busy, setBusy] = useState(false);
  const check = async (sources?: readonly CompanionConfigurableSource[]) => {
    setBusy(true);
    try {
      // The strip under Today's header shows the check from here.
      await checkCompanionNow(sources);
    } catch (error) {
      toast.error(error instanceof CompanionApiError && error.code === 'not_owner'
        ? 'Another Michi window is doing the checking'
        : `Couldn’t check now: ${error instanceof Error ? error.message : 'unknown error'}`);
    } finally {
      setBusy(false);
    }
  };
  const { remedy } = line;
  return (
    <div className="companion-health__line">
      <WarningIcon aria-hidden="true" />
      <span>{line.text}</span>
      {remedy.kind === 'check'
        ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void check(remedy.sources); }}>{remedy.label}</Button>
        : <Button size="sm" onClick={onOpenSettings}>{remedy.label}</Button>}
    </div>
  );
}

/**
 * A fold: one row of its card saying what is inside, under it what it is
 * about, and how many on the right; its rows open under it in one frame
 * (TR-18).
 */
function Fold({ id, summary, sub, meta, mark = null, count, icon: Icon, open, onToggle, className, children }: {
  id: string;
  summary: string;
  sub?: string;
  meta?: string;
  /** Where its items stand in the check shown (CompanionCheck.tsx), in the place of its meta. */
  mark?: CompanionCheckMark | null;
  count?: number;
  icon?: IconComponent;
  open: boolean;
  onToggle(key: string): void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`companion-fold${className ? ` ${className}` : ''}`} data-check={mark ?? undefined}>
      <button type="button" className="companion-fold__summary" aria-expanded={open} onClick={() => onToggle(id)}>
        {Icon && <span className="companion-fold__icon" aria-hidden="true"><Icon /></span>}
        <span className="companion-fold__words">
          <span className="companion-fold__label">{summary}</span>
          {sub && <span className="companion-fold__sub">{sub}</span>}
        </span>
        {/* An item row's tail (companion.css): the time, the slot its ⋯ takes, the ›. */}
        <span className="companion-fold__tail">
          {(meta || mark) && <CheckMeta className="companion-fold__meta" meta={meta ?? ''} mark={mark} />}
          <span className="companion-fold__slot">{count !== undefined && <span className="companion-fold__count">{count}</span>}</span>
          <ChevronRightIcon size="sm" className="companion-fold__chev" />
        </span>
      </button>
      {open && <div className="companion-fold__body">{children}</div>}
    </div>
  );
}

/** What each kind of "On your plate" looks like beside its words; a group the user made is a folder. */
const FOLD_ICON: Readonly<Record<string, IconComponent>> = {
  'mine:cr-approved': PullRequestIcon,
  'mine:cr-draft': EditIcon,
  'mine:michi-stalled': ChatIcon,
  'mine:cr-idle': PullRequestIcon,
};

/** The fold key of "Moved by <name>". */
const MOVED = 'moved';

/** What the check-ins took off Today, in a few words: the first titles, each once (the fold counts them). */
function movedSub(changes: readonly CompanionCheckinChangeDto[]): string {
  return [...new Set(changes.map((change) => (change.title ?? 'An item').replace(/^Email from /, '')))].slice(0, 2).join(', ');
}

/** Every item a row, a line or an open fold has on screen: what Today may mark seen. */
function visibleItemIds(view: CompanionTodayView, open: ReadonlySet<string>): string[] {
  const ids: string[] = [];
  const add = (entries: readonly CompanionTodayEntry[]) => { for (const entry of entries) for (const item of entry.items) ids.push(item.id); };
  add(view.waiting.rows);
  if (open.has(SPILL)) add(view.waiting.spill);
  for (const fold of view.mine.folds) if (open.has(fold.key)) add(fold.entries);
  if (open.has(ASIDE)) add(view.aside.entries);
  return ids;
}

/** Every fold and group Today has, nested groups too: what Expand all opens. */
function foldKeys(view: CompanionTodayView, moved: boolean): string[] {
  const keys: string[] = [];
  const groups = (entries: readonly CompanionTodayEntry[]) => {
    for (const entry of entries) {
      if (entry.members && entry.members.length > 1) {
        keys.push(entry.key);
        groups(entry.members);
      }
    }
  };
  groups(view.waiting.rows);
  if (view.waiting.spill.length > 0) keys.push(SPILL);
  groups(view.waiting.spill);
  for (const fold of view.mine.folds) {
    keys.push(fold.key);
    groups(fold.entries);
  }
  if (view.aside.entries.length > 0) keys.push(ASIDE);
  groups(view.aside.entries);
  if (moved) keys.push(MOVED);
  return keys;
}

/** The folds and groups that have to open for this item to be on screen. */
function foldsTo(view: CompanionTodayView, id: string): string[] {
  const holds = (entry: CompanionTodayEntry) => entry.items.some((item) => item.id === id);
  const group = (entry: CompanionTodayEntry) => (entry.members && entry.items.length > 1 ? [entry.key] : []);
  for (const entry of view.waiting.rows) if (holds(entry)) return group(entry);
  for (const entry of view.waiting.spill) if (holds(entry)) return [SPILL, ...group(entry)];
  for (const fold of view.mine.folds) for (const entry of fold.entries) if (holds(entry)) return [fold.key, ...group(entry)];
  for (const entry of view.aside.entries) if (holds(entry)) return [ASIDE, ...group(entry)];
  return [];
}

function liveRowHosts(today: HTMLElement): HTMLElement[] {
  return Array.from(today.querySelectorAll<HTMLElement>('.companion-row__host')).filter(host => !host.closest('[inert]'));
}

const NONE_ENDED = '';

/**
 * The snapshot's items without the conversations' waits this window saw
 * answered since: their rows leave in the frame the permission slot and the
 * Needs you notice let them go (UX-AT-07), not a snapshot later.
 */
export function useItemsStillWaiting(items: readonly CompanionItemDto[]): readonly CompanionItemDto[] {
  const select = React.useCallback((nodes: Record<string, ChatNodeState>) => {
    const ended = items.filter((item) => waitEndedHere(item, nodes)).map((item) => item.id);
    return ended.length > 0 ? ended.join('\n') : NONE_ENDED;
  }, [items]);
  const ended = useOptionalStructuralSelector(select);
  return useMemo(() => {
    if (ended === NONE_ENDED) return items;
    const gone = new Set(ended.split('\n'));
    return items.filter((item) => !gone.has(item.id));
  }, [items, ended]);
}

/**
 * Today: what Michi cannot do, then how many things wait on the user and the
 * rows that are those things, then their own work and the rest, folded away
 * but not out of reach. There is no brief and no "Since you left": a
 * headline written hours ago cannot stay true, while a count taken from the
 * rows always is (owner, 2026-11-17).
 *
 * The new items on screen are marked seen while the window has focus; a row
 * keeps its New dot for this visit.
 */
export function CompanionToday({ snapshot, arrivals, onOpenItem, onOpenWork, onAsk, onOpenSettings }: {
  snapshot: CompanionSnapshot;
  arrivals: Readonly<Record<string, number>>;
  onOpenItem(item: CompanionItemDto): void;
  /** Opens the conversation Michi started for the item (its work); without it Today offers no ✦. */
  onOpenWork?(item: CompanionItemDto): void;
  onAsk(item: CompanionItemDto): void;
  onOpenSettings(): void;
}) {
  const clock = useMinuteClock(true);
  const work = useWorkActions(snapshot, onOpenWork);
  const panel = useCompanionPanel();
  // The Check now running, or the one that just finished (Today's refresh): its marks, its strip, and the rows it resolved held a moment.
  const check = shownCompanionCheck(useCompanionCheck(), clock);
  const resolvedKey = check ? check.sources.flatMap((source) => source.resolved).join(' ') : '';
  const resolved = useMemo(() => (resolvedKey ? resolvedKey.split(' ') : []), [resolvedKey]);
  const items = useResolvedHold(useItemsStillWaiting(snapshot.items), resolved);
  const marks = useMemo(() => companionCheckMarks(check, items), [check, items]);
  const view = useMemo(
    () => companionTodayView({ items, groups: snapshot.groups, settings: snapshot.settings, activity: snapshot.activity }, clock),
    [items, snapshot.groups, snapshot.settings, snapshot.activity, clock],
  );
  const phone = usePhoneLayout();
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (key: string) => setOpen((current) => {
    const next = new Set(current);
    if (!next.delete(key)) next.add(key);
    return next;
  });

  const newIds = useMemo(
    () => visibleItemIds(view, open).filter((id) => snapshot.items.find((item) => item.id === id)?.status === 'new'),
    [view, open, snapshot.items],
  );
  // New when the user first had it on screen: keeps its dot after it is marked seen.
  const newAtSight = useRef(new Set<string>());
  for (const id of newIds) newAtSight.current.add(id);
  const newKey = JSON.stringify(newIds.map((id) => ({ id, version: snapshot.items.find((item) => item.id === id)!.version })));
  useEffect(() => {
    if (newKey === '[]' || !document.hasFocus()) return;
    markCompanionItemsSeen(JSON.parse(newKey));
  }, [newKey]);

  // A notice's target named an item: show it (opening the folds it sits in), bring it into view and
  // highlight it briefly. One that is no longer open leaves just Today. Each request is taken once,
  // so coming back to Today later does not jump again.
  const focusId = panel.focusItem?.id ?? null;
  const focusSeq = panel.focusItem?.seq ?? 0;
  const [highlight, setHighlight] = useState<{ id: string; seq: number } | null>(null);
  useEffect(() => {
    if (!focusId) return;
    takeCompanionFocusItem(focusSeq);
    if (!snapshot.items.some((item) => item.id === focusId)) return;
    const keys = foldsTo(view, focusId);
    if (keys.length > 0) setOpen((current) => new Set([...current, ...keys]));
    setHighlight({ id: focusId, seq: focusSeq });
    // Once per request (seq), not on every snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, focusSeq]);
  const rootRef = useRef<HTMLDivElement>(null);
  const focusedRow = useRef<{ host: HTMLElement; index: number } | null>(null);
  useLayoutEffect(() => {
    const was = focusedRow.current;
    if (!was || (was.host.isConnected && !was.host.closest('[inert]'))) return;
    focusedRow.current = null;
    const active = document.activeElement;
    if (active && active !== document.body && !was.host.contains(active)) return;
    const hosts = liveRowHosts(rootRef.current!);
    const index = was.host.isConnected
      ? hosts.filter(host => was.host.compareDocumentPosition(host) & Node.DOCUMENT_POSITION_PRECEDING).length
      : was.index;
    const neighbor = hosts[Math.min(index, hosts.length - 1)];
    const target = neighbor?.querySelector<HTMLElement>('.companion-hit:not(:disabled)')
      ?? neighbor?.querySelector<HTMLElement>('.companion-finish:not(:disabled), .companion-more:not(:disabled)')
      ?? rootRef.current!.querySelector<HTMLElement>('.companion-today__head');
    target?.focus({ preventScroll: true });
  }, [view]);
  // The highlighted row is on screen now: scroll to it, then let the highlight fade.
  useEffect(() => {
    if (!highlight) return undefined;
    // Matched by dataset, not by a selector: an item's id is not a CSS identifier.
    const rows = Array.from(rootRef.current?.querySelectorAll<HTMLElement>('[data-item-ids]') ?? []);
    const row = rows.find((element) => element.dataset.itemId === highlight.id)
      ?? rows.find((element) => element.dataset.itemIds?.split(' ').includes(highlight.id));
    // A second notice for the same visible row renews the tint along with its timer.
    if (row?.hasAttribute('data-focused')) {
      row.removeAttribute('data-focused');
      void row.offsetWidth;
      row.setAttribute('data-focused', '');
    }
    row?.scrollIntoView?.({ block: 'center' });
    const timer = setTimeout(() => setHighlight((current) => (current === highlight ? null : current)), REVEAL_FLASH_MS);
    return () => clearTimeout(timer);
  }, [highlight]);

  // What the check-ins did here (DESIGN-v2 §2.7): "by <name>" on what they brought back, and what they took off, with Undo.
  const name = useCompanionName();
  const { restored, movedOff } = useMemo(
    () => companionTodayChanges(snapshot.checkinChanges, snapshot.items, clock),
    [snapshot.checkinChanges, snapshot.items, clock],
  );
  // Open everything while anything is closed; once all is open, close it all. Nothing scrolls (MO-12).
  const foldable = useMemo(() => foldKeys(view, movedOff.length > 0), [view, movedOff.length]);
  const allOpen = foldable.length > 0 && foldable.every((key) => open.has(key));

  const row = (entry: CompanionTodayEntry) => (
    <CompanionItemRow key={entry.key} entry={entry} clock={clock} open={open} onToggle={toggle}
      arrivedAt={entry.items.length === 1 ? arrivals[entry.items[0].id] : undefined}
      showNew={entry.items.some((item) => newAtSight.current.has(item.id))}
      focused={entry.items.some((item) => item.id === highlight?.id)}
      restored={restored} onOpen={onOpenItem} onAsk={onAsk} />
  );
  // Lines from more than one source carry their icons (companionLinesMix). The rows and lines sit in an
  // AnimatePresence, settled at mount, so a row the user acted on can collapse out (CompanionItemRow).
  const lines = (entries: readonly CompanionTodayEntry[]) => {
    const withIcon = companionLinesMix(entries);
    return (
      <AnimatePresence initial={false}>
        {entries.map((entry) => (
          <CompanionItemLine key={entry.key} entry={entry} clock={clock} open={open} onToggle={toggle} onOpen={onOpenItem} onAsk={onAsk}
            focused={entry.items.some((item) => item.id === highlight?.id)} restored={restored} withIcon={withIcon} />
        ))}
      </AnimatePresence>
    );
  };
  const [busyGroup, setBusyGroup] = useState<string | null>(null);
  const disband = async (id: string, stop: boolean) => {
    setBusyGroup(id);
    try {
      const choice = await disbandCompanionGroup(id, stop);
      if (choice) rememberChoiceUndo(choice);
      scheduleCompanionRefresh();
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Couldn’t remove the group'); }
    finally { setBusyGroup(null); }
  };
  const previousCards = usePreviousIds(snapshot.cards);
  const healthFade = useFadeOnShow(view.health.length > 0);
  const proposals = snapshot.cards.filter((card) => card.kind === 'group.add' && card.status === 'pending' && card.expiresAt > clock);
  const markOf = (entries: readonly CompanionTodayEntry[]) => companionCheckMarkOf(marks, entries.flatMap((entry) => entry.items.map((item) => item.id)));
  const foldOf = (fold: CompanionTodayFold) => (
    <Fold key={fold.key} id={fold.key} summary={fold.summary} meta={fold.group ? undefined : fold.meta} mark={markOf(fold.entries)} count={fold.count}
      icon={fold.group ? FolderIcon : FOLD_ICON[fold.key]} open={open.has(fold.key)} onToggle={toggle}>
      {lines(fold.entries)}
      {fold.group && <div className="companion-card__actions">
        <Button size="sm" variant="ghost" disabled={busyGroup === fold.key} onClick={() => { void disband(fold.key, false); }}>Disband group</Button>
        <Button size="sm" variant="ghost" disabled={busyGroup === fold.key} onClick={() => { void disband(fold.key, true); }}>Stop grouping by {fold.group.basis}</Button>
      </div>}
    </Fold>
  );

  // A count in the check's summary points at its rows: the folds they sit in open, and they light up.
  const point = (ids: readonly string[]) => {
    const keys = ids.flatMap((id) => foldsTo(view, id));
    if (keys.length > 0) setOpen((current) => new Set([...current, ...keys]));
    requestAnimationFrame(() => {
      const rows = Array.from(rootRef.current?.querySelectorAll<HTMLElement>('[data-item-ids]') ?? [])
        .filter((element) => element.dataset.itemIds?.split(' ').some((id) => ids.includes(id)));
      for (const row of rows) {
        row.removeAttribute('data-focused');
        void row.offsetWidth;
        row.setAttribute('data-focused', '');
        setTimeout(() => row.removeAttribute('data-focused'), REVEAL_FLASH_MS);
      }
      rows[0]?.scrollIntoView?.({ block: 'nearest' });
    });
  };

  return (
    <CompanionWorkProvider value={work}>
    <CompanionCheckMarksProvider value={marks}>
    <div ref={rootRef} className="companion-today term-scrollbar" role="tabpanel" aria-label="Today"
      onFocus={(event) => {
        const host = event.target.closest<HTMLElement>('.companion-row__host');
        focusedRow.current = host ? { host, index: liveRowHosts(event.currentTarget).indexOf(host) } : null;
      }}
      onBlur={(event) => {
        if ((event.relatedTarget && event.relatedTarget !== document.body) || (event.target.isConnected && !event.target.closest('[inert], :disabled'))) focusedRow.current = null;
      }}>
      {view.health.length > 0 && (
        <div className="companion-health" data-fade-in={healthFade} aria-label={`What ${name} can’t do`}>
          {view.health.map((health) => <HealthLine key={health.key} line={health} onOpenSettings={onOpenSettings} />)}
        </div>
      )}
      <div className="companion-today__top">
        {/* A small heading, as the groups' are, on the desktop and the phone alike (owner 2026-12-23). */}
        <h3 className="companion-today__head t-small-heading" tabIndex={-1}
          aria-label={view.waiting.count > 0 ? `Needs you, ${view.waiting.count}` : undefined}>
          {view.waiting.count > 0
            ? <>Needs you <span className="companion-today__count">{view.waiting.count}</span></>
            : companionTodayHeadline(0)}
        </h3>
        <CompanionRefreshButton lastCheckAt={snapshot.status.lastCheckAt} running={!!check && check.finishedAt === null} clock={clock} />
        {foldable.length > 0 && (
          <button type="button" className="t-text-btn companion-fold-all" onClick={() => setOpen(allOpen ? new Set() : new Set(foldable))}>
            {allOpen ? <CollapseAllIcon size="sm" /> : <ExpandAllIcon size="sm" />}
            {allOpen ? 'Collapse all' : 'Expand all'}
          </button>
        )}
      </div>
      {check && <CompanionCheckStrip check={check} name={name} onPoint={point} />}
      <section className="companion-section companion-group" aria-label={view.waiting.rows.length ? 'Needs you' : undefined}>
        <AnimatePresence initial={false}>{view.waiting.rows.map(row)}</AnimatePresence>
        {view.waiting.spill.length > 0 && (
          <Fold id={SPILL} className="companion-fold--spill" open={open.has(SPILL)} onToggle={toggle} mark={markOf(view.waiting.spill)}
            summary={`${view.waiting.spillCount} more ${needYou(view.waiting.spillCount)}`}
            meta={view.waiting.spill.length === 1 ? '1 row' : `${view.waiting.spill.length} rows`}>
            <AnimatePresence initial={false}>{view.waiting.spill.map(row)}</AnimatePresence>
          </Fold>
        )}
      </section>
      {(view.mine.folds.length > 0 || proposals.length > 0) && (
        <section className="companion-section" aria-label="On your plate">
          <div className="companion-section__head">
            <MichiSectionLabel label="On your plate" count={view.mine.count} />
          </div>
          {proposals.length > 0 && <CardStrip previous={previousCards} cards={proposals} snapshot={snapshot} />}
          {view.mine.folds.length > 0 && <div className="companion-group">{view.mine.folds.map(foldOf)}</div>}
        </section>
      )}
      {(view.aside.entries.length > 0 || movedOff.length > 0) && (
        <section className="companion-section companion-group" aria-label="Everything else">
          {view.aside.entries.length > 0 && (
            <Fold id={ASIDE} icon={DigestIcon} count={view.aside.count} open={open.has(ASIDE)} onToggle={toggle} mark={markOf(view.aside.entries)}
              summary={view.aside.entries.some(entry => entry.items.some(item => item.triage?.choice === 'digest')) ? 'Your digest' : 'Tucked away'}>
              {lines(view.aside.entries)}
            </Fold>
          )}
          {movedOff.length > 0 && (
            <Fold id={MOVED} icon={ArchiveIcon} count={movedOff.length} open={open.has(MOVED)} onToggle={toggle}
              summary={`Moved by ${name}`} sub={movedSub(movedOff)}>
              {movedOff.map((change) => <MovedOffRow key={change.id} change={change} name={name} settings={snapshot.settings} />)}
            </Fold>
          )}
        </section>
      )}
      <CompanionReminders reminders={snapshot.reminders} items={snapshot.items} clock={clock} />
      <ActivityLine lastLookAt={view.lastLookAt} />
    </div>
    </CompanionCheckMarksProvider>
    </CompanionWorkProvider>
  );
}

/**
 * Handing items to Michi from Today (owner, 2026-11-23): the workspaces its
 * conversation may start in (the user's own, live ones on this computer's
 * backend), the one it starts in unless the user picks another (an item's
 * own conversation's workspace, else the backend's default, else the one
 * open now), the start itself and the way to its conversation.
 */
function useWorkActions(snapshot: CompanionSnapshot, onOpenWork: ((item: CompanionItemDto) => void) | undefined): CompanionWorkActions | null {
  // Outside the chat store (Today on its own, in tests) there are no workspaces to pick from: the backend's default stands.
  const chat = useOptionalChatProjects();
  const projects = chat?.projects;
  const activeProjectId = chat?.activeProjectId ?? null;
  const name = useCompanionName();
  const workspaces = useMemo(() => (projects ?? [])
    .filter((project) => !project.archivedAt && !project.deletedAt && !isSystemWorkspace(project)
      && isLocalConnectionId(backendConnectionIdForWorkspace(project.id)))
    .map((project) => ({ id: project.id, name: project.name || 'Untitled' })), [projects]);
  const fallback = snapshot.workWorkspace?.id ?? null;
  return useMemo(() => {
    if (!onOpenWork) return null;
    return {
      workspaces,
      defaultWorkspace: (item) => {
        if (item.target?.kind === 'node') return item.target.workspaceId;
        if (fallback) return fallback;
        return workspaces.some((workspace) => workspace.id === activeProjectId) ? activeProjectId : workspaces[0]?.id ?? null;
      },
      start: async (item, intent, text, workspaceId) => {
        const started = await startCompanionItemWork(item.id, { intent: intent.id, text, ...(workspaceId ? { workspaceId } : {}) });
        toast(`${name} is on it: ${intent.label}`, { action: { label: 'Open', onClick: () => onOpenWork({ ...item, work: started }) } });
      },
      openWork: (item) => onOpenWork(item),
    };
  }, [workspaces, fallback, activeProjectId, onOpenWork, name]);
}

/**
 * When Michi last looked. When the sources were last checked, and Check now,
 * are the ⟳ in Today's header (CompanionRefreshButton); Activity… and Settings
 * are in the panel's ⋯ menu.
 */
function ActivityLine({ lastLookAt }: {
  /** When a check-in last really looked; the rows are only as fresh as the collectors and this. */
  lastLookAt: number | null;
}) {
  const name = useCompanionName();
  if (lastLookAt === null) return null;
  return (
    <div className="companion-activity" aria-label="Activity">
      <span>{name} looked at {companionClock(lastLookAt)}</span>
    </div>
  );
}
