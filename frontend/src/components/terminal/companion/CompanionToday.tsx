import { CardStrip } from './CompanionChatTab';
import { rememberChoiceUndo } from '../../../state/companion/companionChoiceUndo';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { isOpenCompanionItem, type CompanionCheckinChangeDto, type CompanionConfigurableSource, type CompanionItemDto } from 'michi-shared';
import { Button } from '../../ui/controls';
import { MichiSectionLabel } from '../content/MichiSectionLabel';
import { ArchiveIcon, ChatIcon, ChevronRightIcon, CollapseAllIcon, DigestIcon, EditIcon, ExpandAllIcon, FolderIcon, PullRequestIcon, WarningIcon, type IconComponent } from '../icons';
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
import { companionAgo, companionClock } from '../../../state/companion/companionView';
import {
  companionTodayHeadline,
  companionTodayView,
  type CompanionTodayEntry,
  type CompanionTodayFold,
  type CompanionTodayHealth,
  type CompanionTodayView,
} from '../../../state/companion/companionToday';
import { CompanionItemLine, CompanionItemRow, companionLinesMix } from './CompanionItemRow';
import { CompanionWorkProvider, type CompanionWorkActions } from './CompanionItemWork';
import { useOptionalChatProjects, useOptionalStructuralSelector } from '../../../state/chatStore';
import type { ChatNodeState } from '../../../state/chatTypes';
import { waitEndedHere } from '../../../state/endedWaits';
import { isSystemWorkspace } from '../../../state/assistant/systemWorkspace';
import { backendConnectionIdForWorkspace } from '../../../config/backendConnections';
import { isLocalConnectionId } from '../../../config/backendIdentity';
import { CompanionReminders } from './CompanionReminders';
import { CompanionVisibleText } from './CompanionVisibleText';

/** How long the item a notice brought into view stays highlighted; then it fades (companion.css). */
const COMPANION_FOCUS_HIGHLIGHT_MS = 2_000;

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
      const answer = await actOnCompanionItem(change.targetId, { action: 'restore' });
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
          onClick={() => { setBusy(true); void actOnCompanionItem(change.targetId, { action: 'feedback', feedback: 'down', reason: 'should_have_told_me' })
            .then(() => toast('Feedback recorded'), () => toast.error('Couldn’t record feedback')).finally(() => setBusy(false)); }}>Should have told me</button>}
      </span>
    </div>
  );
}

/**
 * Michi cannot see, or cannot think: one line per cause, above everything
 * else, each with the one thing that helps from here (Check again after
 * refreshing credentials, a retry for the source that failed, Settings for the model that
 * refuses to run). Without these lines the rows below look like a judgement
 * Michi made, when nothing of the sort happened.
 */
function HealthLine({ line, onOpenSettings }: { line: CompanionTodayHealth; onOpenSettings(): void }) {
  const [busy, setBusy] = useState(false);
  const check = async (sources?: readonly CompanionConfigurableSource[]) => {
    setBusy(true);
    try {
      await checkCompanionNow(sources);
      toast('Checking now');
    } catch (error) {
      toast.error(error instanceof CompanionApiError && error.code === 'not_owner'
        ? 'Another Michi window is doing the checking'
        : `Couldn’t check now: ${error instanceof Error ? error.message : 'unknown error'}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="companion-health__line">
      <WarningIcon aria-hidden="true" />
      <span>{line.text}</span>
      {line.remedy.kind === 'check'
        ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void check(line.remedy.kind === 'check' ? line.remedy.sources : undefined); }}>{line.remedy.label}</Button>
        : <Button size="sm" onClick={onOpenSettings}>{line.remedy.label}</Button>}
    </div>
  );
}

/**
 * A fold: one row of its card saying what is inside, under it what it is
 * about, and how many on the right; its rows open under it in one frame
 * (TR-18).
 */
function Fold({ id, summary, sub, meta, count, icon: Icon, open, onToggle, className, children }: {
  id: string;
  summary: string;
  sub?: string;
  meta?: string;
  count?: number;
  icon?: IconComponent;
  open: boolean;
  onToggle(key: string): void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`companion-fold${className ? ` ${className}` : ''}`}>
      <button type="button" className="companion-fold__summary" aria-expanded={open} onClick={() => onToggle(id)}>
        {Icon && <span className="companion-fold__icon" aria-hidden="true"><Icon /></span>}
        <span className="companion-fold__words">
          <span className="companion-fold__label">{summary}</span>
          {sub && <span className="companion-fold__sub">{sub}</span>}
        </span>
        {meta && <span className="companion-fold__meta">{meta}</span>}
        {count !== undefined && <span className="companion-fold__count">{count}</span>}
        <ChevronRightIcon size="sm" className="companion-fold__chev" />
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

const NONE_ENDED = '';

/**
 * The snapshot's items without the conversations' waits this window saw
 * answered since: their rows leave in the frame the permission slot and the
 * Needs you notice let them go (UX-AT-07), not a snapshot later.
 */
function useItemsStillWaiting(items: readonly CompanionItemDto[]): readonly CompanionItemDto[] {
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
  const items = useItemsStillWaiting(snapshot.items);
  const view = useMemo(
    () => companionTodayView({ items, groups: snapshot.groups, settings: snapshot.settings, activity: snapshot.activity }, clock),
    [items, snapshot.groups, snapshot.settings, snapshot.activity, clock],
  );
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
  const newKey = newIds.join('\n');
  useEffect(() => {
    if (!newKey || !document.hasFocus()) return;
    markCompanionItemsSeen(newKey.split('\n'));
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
  // The highlighted row is on screen now: scroll to it, then let the highlight fade.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!highlight) return undefined;
    // Matched by dataset, not by a selector: an item's id is not a CSS identifier.
    const rows = Array.from(rootRef.current?.querySelectorAll<HTMLElement>('[data-item-ids]') ?? []);
    const row = rows.find((element) => element.dataset.itemId === highlight.id)
      ?? rows.find((element) => element.dataset.itemIds?.split(' ').includes(highlight.id));
    row?.scrollIntoView?.({ block: 'center' });
    const timer = setTimeout(() => setHighlight((current) => (current === highlight ? null : current)), COMPANION_FOCUS_HIGHLIGHT_MS);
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
  // Lines from more than one source carry their icons (companionLinesMix).
  const lines = (entries: readonly CompanionTodayEntry[]) => {
    const withIcon = companionLinesMix(entries);
    return entries.map((entry) => (
      <CompanionItemLine key={entry.key} entry={entry} clock={clock} open={open} onToggle={toggle} onOpen={onOpenItem} onAsk={onAsk}
        focused={entry.items.some((item) => item.id === highlight?.id)} restored={restored} withIcon={withIcon} />
    ));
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
  const proposals = snapshot.cards.filter((card) => card.kind === 'group.add' && card.status === 'pending' && card.expiresAt > clock);
  const foldOf = (fold: CompanionTodayFold) => (
    <Fold key={fold.key} id={fold.key} summary={fold.summary} meta={fold.group ? undefined : fold.meta} count={fold.count}
      icon={fold.group ? FolderIcon : FOLD_ICON[fold.key]} open={open.has(fold.key)} onToggle={toggle}>
      {lines(fold.entries)}
      {fold.group && <div className="companion-card__actions">
        <Button size="sm" variant="ghost" disabled={busyGroup === fold.key} onClick={() => { void disband(fold.key, false); }}>Disband group</Button>
        <Button size="sm" variant="ghost" disabled={busyGroup === fold.key} onClick={() => { void disband(fold.key, true); }}>Stop grouping by {fold.group.basis}</Button>
      </div>}
    </Fold>
  );

  return (
    <CompanionWorkProvider value={work}>
    <div ref={rootRef} className="companion-today term-scrollbar" role="tabpanel" aria-label="Today">
      {view.health.length > 0 && (
        <div className="companion-health" aria-label={`What ${name} can’t do`}>
          {view.health.map((health) => <HealthLine key={health.key} line={health} onOpenSettings={onOpenSettings} />)}
        </div>
      )}
      <div className="companion-today__top">
        <h3 className="companion-today__head">
          {view.waiting.count > 0
            ? <><span className="companion-today__count">{view.waiting.count}</span> waiting on you</>
            : companionTodayHeadline(0)}
        </h3>
        {foldable.length > 0 && (
          <button type="button" className="t-text-btn companion-fold-all" onClick={() => setOpen(allOpen ? new Set() : new Set(foldable))}>
            {allOpen ? <CollapseAllIcon size="sm" /> : <ExpandAllIcon size="sm" />}
            {allOpen ? 'Collapse all' : 'Expand all'}
          </button>
        )}
      </div>
      {view.waiting.rows.length > 0 && (
        <section className="companion-section companion-group" aria-label="Needs you">
          {view.waiting.rows.map(row)}
          {view.waiting.spill.length > 0 && (
            <Fold id={SPILL} className="companion-fold--spill" open={open.has(SPILL)} onToggle={toggle}
              summary={`${view.waiting.spillCount} more need you`}
              meta={view.waiting.spill.length === 1 ? '1 row' : `${view.waiting.spill.length} rows`}>
              {view.waiting.spill.map(row)}
            </Fold>
          )}
        </section>
      )}
      {(view.mine.folds.length > 0 || proposals.length > 0) && (
        <section className="companion-section" aria-label="On your plate">
          <div className="companion-section__head">
            <MichiSectionLabel label="On your plate" count={view.mine.count} />
          </div>
          {proposals.length > 0 && <CardStrip cards={proposals} snapshot={snapshot} />}
          {view.mine.folds.length > 0 && <div className="companion-group">{view.mine.folds.map(foldOf)}</div>}
        </section>
      )}
      {(view.aside.entries.length > 0 || movedOff.length > 0) && (
        <section className="companion-section companion-group" aria-label="Everything else">
          {view.aside.entries.length > 0 && (
            <Fold id={ASIDE} icon={DigestIcon} count={view.aside.count} open={open.has(ASIDE)} onToggle={toggle}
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
      <ActivityLine snapshot={snapshot} lastLookAt={view.lastLookAt} clock={clock} onOpenSettings={onOpenSettings} />
    </div>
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

function ActivityLine({ snapshot, lastLookAt, clock, onOpenSettings }: {
  snapshot: CompanionSnapshot;
  /** When a check-in last really looked; the rows are only as fresh as the collectors and this. */
  lastLookAt: number | null;
  clock: number;
  onOpenSettings(): void;
}) {
  const name = useCompanionName();
  const [checking, setChecking] = useState(false);
  const { status } = snapshot;
  const check = async () => {
    setChecking(true);
    try {
      await checkCompanionNow();
      toast('Checking now');
    } catch (error) {
      toast.error(error instanceof CompanionApiError && error.code === 'not_owner'
        ? 'Another Michi window is doing the checking'
        : `Couldn’t check now: ${error instanceof Error ? error.message : 'unknown error'}`);
    } finally {
      setChecking(false);
    }
  };
  return (
    <div className="companion-activity" aria-label="Activity">
      <span>
        {status.lastCheckAt === null ? 'Not checked yet' : `Last check ${companionAgo(status.lastCheckAt, clock)}`}
        {lastLookAt !== null && ` · ${name} looked at ${companionClock(lastLookAt)}`}
      </span>
      <button type="button" className="companion-link-btn" disabled={checking} onClick={() => { void check(); }}>Check now</button>
      <button type="button" className="companion-link-btn" onClick={onOpenSettings}>Activity & settings</button>
    </div>
  );
}
