import React, { useId, useRef, useState, useSyncExternalStore } from 'react';
import { motion } from 'motion/react';
import { toast } from 'sonner';
import {
  companionIntentsFor,
  companionYourStep,
  type CompanionCheckinChangeDto,
  type CompanionFeedbackReason,
  type CompanionIntent,
  type CompanionItemAction,
  type CompanionItemDto,
  type CompanionSourceKind,
} from 'michi-shared';
import { Button } from '../../ui/controls';
import { ActionMenu, type ActionMenuEntry } from '../../ui/ActionMenu';
import { BottomSheet } from '../../ui/BottomSheet';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import ContextMenu, { MenuPresence, menuOpenKey, type MenuSection } from '../../ContextMenu';
import { useFresh } from '../../../motion/useFresh';
import { TRANSITION } from '../../../motion/tokens';
import { useRowSwipe } from '../../../hooks/useRowSwipe';
import { actOnCompanionItem } from '../../../state/companion/companionStore';
import { recordUndo } from '../../../state/undoStack';
import { useCompanionName } from '../../../state/companion/companionName';
import { companionSnoozeTimes } from '../../../state/companion/companionView';
import type { CompanionTodayEntry, CompanionTodayTag } from '../../../state/companion/companionToday';
import { initialOf, workspaceAccent } from '../workspaceAccent';
import { CompanionGlyph } from './CompanionGlyph';
import { CompanionVisibleText } from './CompanionVisibleText';
import { HoverBar, IntentComposer, IntentPopover, WorkLine, companionWorkWords, useComposerOpen, useCompanionWork, workRuns } from './CompanionItemWork';
import {
  AlarmIcon, ArrowUpRightIcon, BellOffIcon, BellRingIcon, CalendarIcon, ChatIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, HandIcon, HelpIcon,
  MailIcon, MoreIcon, PullRequestIcon, WarningIcon, WorkflowIcon,
  type IconComponent,
} from '../icons';

const SOURCE_ICON: Record<CompanionSourceKind, IconComponent> = {
  michi: ChatIcon,
  cr: PullRequestIcon,
  pipeline: WorkflowIcon,
  email: MailIcon,
  calendar: CalendarIcon,
  system: WarningIcon,
};

const SOURCE_LABEL: Record<Exclude<CompanionSourceKind, 'system'>, string> = {
  michi: 'Michi conversation',
  cr: 'Code review',
  pipeline: 'Pipeline',
  email: 'Email',
  calendar: 'Calendar',
};

/** Where an item comes from; the agent's own items carry its name (DESIGN-v2 §1.5). */
const sourceLabel = (source: CompanionSourceKind, name: string): string => (source === 'system' ? name : SOURCE_LABEL[source]);

const COMPANION_FEEDBACK_REASONS: ReadonlyArray<{ value: CompanionFeedbackReason; label: string }> = [
  { value: 'not_relevant', label: 'Not relevant' },
  { value: 'already_handled', label: 'Already handled' },
  { value: 'too_early', label: 'Too early' },
  { value: 'too_late', label: 'Too late' },
  { value: 'too_noisy', label: 'Too noisy' },
];

/** How wide the buttons a short swipe left uncovers are: Ask and Tomorrow, 72px each. */
const TRAY_WIDTH = 144;

const ENTRANCE = { opacity: 0, y: 4 } as const;
const SETTLED = { opacity: 1, y: 0 } as const;

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'unknown error';
}

/** A menu opened from the ⋯ button (anchored to it), or by a right click or long press (where it happened). */
type Menu = { kind: 'more' | 'reasons'; anchor: HTMLButtonElement | null; at?: { x: number; y: number } };

/** A menu entry, with the key that does the same on the row (shown in a right click's menu). */
type Entry = ActionMenuEntry & { keys?: string };

/** What the whole row offers the user, for one item or for several of one kind. */
interface EntryHandlers {
  busy: boolean;
  done(): Promise<unknown>;
  snoozeTomorrow(): Promise<unknown>;
  snoozeHour(): Promise<unknown>;
  mute(): Promise<unknown>;
  feedbackUp(): Promise<unknown>;
  menuItems(kind: Menu['kind'], openReasons: () => void): Entry[];
}

/** What a single item's menu offers besides its own steps: Michi's, the row's way in, and why it is here. */
interface EntryExtras {
  onAsk?: () => void;
  why?: { shown: boolean; toggle(): void };
  /** Michi's steps for this item, its ✦ first (none while its work runs). */
  intents?: readonly CompanionIntent[];
  onIntent?(intent: CompanionIntent): void;
  /** Opens the conversation its work started. */
  onSeeWork?: () => void;
  onOpen?: () => void;
}

/**
 * Snooze, Done and Don't show this again for an entry, each with its Undo
 * toast; a group takes them for every item at once ("Mark all done (3)"), so
 * the row the user reads is the row they act on. A single item's menu comes
 * in three groups (owner, 2026-11-23, Q5): what Michi can do with it, the
 * steps used every day (Open, Done, Tomorrow), and the rest, which Today's
 * own record shows nobody reaches for (an hour's snooze, Don't show this
 * again, why it is here, the thumbs).
 */
function useEntryActions(entry: CompanionTodayEntry, extra: EntryExtras): EntryHandlers {
  const name = useCompanionName();
  const [busy, setBusy] = useState(false);
  const items = entry.items;
  const many = items.length > 1;
  // What an error names is what the user reads on the row, not the item's raw title.
  const subject = many ? `${items.length} items` : `“${entry.title}”`;

  const act = async (action: CompanionItemAction, done?: { text: string; undo: boolean }) => {
    setBusy(true);
    try {
      await Promise.all(items.map((item) => actOnCompanionItem(item.id, action)));
      if (done?.undo) {
        recordUndo({ label: done.text, toast: true, undo: () => Promise.all(items.map((item) => actOnCompanionItem(item.id, { action: 'restore' }))) });
      } else if (done) toast(done.text);
    } catch (error) {
      toast.error(`Couldn’t update ${subject}: ${errorText(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const done = () => act({ action: 'dismiss' }, { text: many ? `Marked ${items.length} done` : 'Marked done', undo: true });
  const snooze = (until: number, label: string) =>
    act({ action: 'snooze', until }, { text: many ? `Snoozed ${items.length} ${label}` : `Snoozed ${label}`, undo: true });
  const snoozeTomorrow = () => snooze(companionSnoozeTimes(Date.now()).tomorrow, 'until tomorrow');
  const snoozeHour = () => snooze(companionSnoozeTimes(Date.now()).hour, 'for an hour');
  const mute = () => act({ action: 'mute' }, { text: many ? 'They won’t show again' : 'It won’t show again', undo: true });
  const feedbackUp = () => act({ action: 'feedback', feedback: items[0]?.feedback === 'up' ? null : 'up' });

  const menuItems = (kind: Menu['kind'], openReasons: () => void): Entry[] => {
    if (kind === 'reasons') {
      return COMPANION_FEEDBACK_REASONS.map((reason) => ({
        id: reason.value,
        label: reason.label,
        onSelect: () => { void act({ action: 'feedback', feedback: 'down', reason: reason.value }, { text: `Thanks — ${name} will take that into account`, undo: false }); },
      }));
    }
    const times = companionSnoozeTimes(Date.now());
    if (many) {
      return [
        { id: 'tomorrow', label: 'Snooze all until tomorrow 9:00', onSelect: () => { void snooze(times.tomorrow, 'until tomorrow'); } },
        { id: 'done', label: `Mark all done (${items.length})`, onSelect: () => { void done(); } },
        { id: 'mute', label: 'Don’t show any of these again', dividerBefore: true, onSelect: () => { void mute(); } },
      ];
    }
    const item = items[0];
    const michi: Entry[] = [
      ...(extra.intents ?? []).map((intent, index): Entry => ({
        id: `intent:${intent.id}`, label: intent.label, keys: index === 0 ? 'M' : undefined, onSelect: () => extra.onIntent?.(intent),
      })),
      ...(extra.onSeeWork ? [{ id: 'work', label: `See ${name}’s work`, onSelect: extra.onSeeWork }] : []),
      ...(extra.onAsk ? [{ id: 'ask', label: `Ask ${name}`, keys: 'A', onSelect: extra.onAsk }] : []),
    ];
    const daily: Entry[] = [
      ...(extra.onOpen ? [{ id: 'open', label: 'Open', keys: '↵', onSelect: extra.onOpen }] : []),
      { id: 'done', label: 'Done', keys: 'D', onSelect: () => { void done(); } },
      { id: 'tomorrow', label: 'Snooze until tomorrow 9:00', keys: 'T', onSelect: () => { void snooze(times.tomorrow, 'until tomorrow'); } },
    ];
    const rest: Entry[] = [
      { id: 'hour', label: 'Snooze for 1 hour', onSelect: () => { void snoozeHour(); } },
      { id: 'mute', label: 'Don’t show this again', onSelect: () => { void mute(); } },
      ...(item.triage && item.triageNotice !== 'sent' ? [{ id: 'missed', label: 'Should have told me', onSelect: () => { void act({ action: 'feedback', feedback: 'down', reason: 'should_have_told_me' }, { text: 'Feedback recorded', undo: false }); } }] : []),
      ...(extra.why ? [{ id: 'why', label: extra.why.shown ? 'Hide why' : `Why ${name} put it here`, onSelect: extra.why.toggle }] : []),
      { id: 'up', label: item.feedback === 'up' ? 'Helpful ✓' : 'Helpful', onSelect: () => { void feedbackUp(); } },
      { id: 'down', label: item.feedback === 'down' && item.feedbackReason !== 'should_have_told_me' ? 'Not helpful ✓' : 'Not helpful…',
        onSelect: () => {
          if (item.feedback === 'down' && item.feedbackReason !== 'should_have_told_me') { void act({ action: 'feedback', feedback: null }); return; }
          openReasons();
        } },
    ];
    const group = (entries: Entry[], first: boolean): Entry[] => entries.map((one, index) => (index === 0 && !first ? { ...one, dividerBefore: true } : one));
    return [...group(michi, true), ...group(daily, michi.length === 0), ...group(rest, false)];
  };

  return { busy, done, snoozeTomorrow, snoozeHour, mute, feedbackUp, menuItems };
}

/** The entries as a context menu's sections: a divider starts a new one. */
function menuSections(entries: readonly Entry[]): MenuSection[] {
  const sections: MenuSection[] = [];
  for (const entry of entries) {
    if (entry.dividerBefore || sections.length === 0) sections.push({ items: [] });
    sections[sections.length - 1].items.push({ id: entry.id, label: String(entry.label), run: entry.onSelect, disabled: entry.disabled, danger: entry.danger, keys: entry.keys });
  }
  return sections;
}

/**
 * The entry's menu, from its ⋯ (a button menu) or from a right click or a
 * long press on the row (a context menu where it happened; on a phone the
 * row lifts out with the menu beside it). Both list the same entries.
 */
function EntryMenus({ entry, handlers, menu, setMenu, host }: {
  entry: CompanionTodayEntry;
  handlers: EntryHandlers;
  menu: Menu | null;
  setMenu: React.Dispatch<React.SetStateAction<Menu | null>>;
  host: React.RefObject<HTMLElement | null>;
}) {
  if (!menu) return <MenuPresence>{null}</MenuPresence>;
  // The reason list opens where the menu was.
  const openReasons = () => { const { anchor, at } = menu; requestAnimationFrame(() => setMenu({ kind: 'reasons', anchor, at })); };
  const items = handlers.menuItems(menu.kind, openReasons);
  const close = () => setMenu((current) => (current?.kind === menu.kind ? null : current));
  const label = menu.kind === 'reasons' ? 'Why wasn’t it helpful?' : `More actions for ${entry.title}`;
  return (
    <MenuPresence>
      {menu.at
        ? <ContextMenu key={menuOpenKey(menu)} x={menu.at.x} y={menu.at.y} anchor={host.current} sections={menuSections(items)} onClose={close} />
        : menu.anchor && <ActionMenu key={menuOpenKey(menu)} anchor={menu.anchor} liftTarget={host.current} label={label} items={items} onClose={close} />}
    </MenuPresence>
  );
}

/**
 * Whether a click anywhere on the row takes its one step: only a single item
 * whose step opens it. A step that finishes something here stays on its
 * button, and a group's row opens its members, so no click clears by accident.
 */
const opensWhole = (entry: CompanionTodayEntry): boolean => entry.items.length === 1 && entry.action?.kind === 'open';

/** The initials of who it is from, each in the colour their name hashes to (decorative, like a workspace badge). */
function People({ people }: { people: readonly string[] }) {
  if (people.length === 0) return null;
  return (
    <span className="companion-people" aria-hidden="true">
      {people.slice(0, 3).map((person) => (
        <span key={person} className="companion-person" style={{ background: workspaceAccent(person) }}>{initialOf(person)}</span>
      ))}
    </span>
  );
}

function Tags({ tags }: { tags: readonly CompanionTodayTag[] | undefined }) {
  return (
    <>
      {(tags ?? []).map((tag) => (
        <span key={`${tag.tone}:${tag.text}`} className="companion-tag" data-tone={tag.tone}>
          {tag.tone === 'due' && <AlarmIcon size={11} aria-hidden="true" />}{tag.text}
        </span>
      ))}
    </>
  );
}

/** Whether Michi told the user about a mail it judged, as a mark at the end of the line. */
function NoticeMark({ item }: { item: CompanionItemDto | null }) {
  if (!item?.triage || !item.triageNotice) return null;
  const held = item.triageNotice === 'held';
  const label = held ? 'Didn’t notify you' : 'Notified';
  return (
    <span className="companion-row__notice" role="img" aria-label={label} title={label}>
      {held ? <BellOffIcon size="sm" /> : <BellRingIcon size="sm" />}
    </span>
  );
}

/**
 * The check-ins' newest standing change per item (snapshot.checkinChanges):
 * a restore says "Brought back by <name>" on that item's own row, wherever
 * it sits. One that no longer stands (the item is back for another reason,
 * W3-F3-review #1) says nothing.
 */
export type CompanionRestored = ReadonlyMap<string, Pick<CompanionCheckinChangeDto, 'action' | 'reason' | 'standing'>>;

export interface CompanionRowProps {
  onAsk?(item: CompanionItemDto): void;
  entry: CompanionTodayEntry;
  clock: number;
  /** Which groups and folds the user opened (Today owns it, so a notice can open the right one). */
  open: ReadonlySet<string>;
  onToggle(key: string): void;
  onOpen(item: CompanionItemDto): void;
  /** Just brought into view by a notice: highlighted for a moment. */
  focused?: boolean;
  restored?: CompanionRestored;
}

/** "Brought back by <name> — <reason>" under the item a check-in restored (DESIGN-v2 §2.7). */
function BroughtBack({ change, name }: { change: Pick<CompanionCheckinChangeDto, 'action' | 'reason' | 'standing'> | undefined; name: string }) {
  if (change?.action !== 'restore' || !change.standing) return null;
  return (
    <p className="companion-row__by">
      Brought back by {name}{change.reason && <> — <CompanionVisibleText text={change.reason} /></>}
    </p>
  );
}

/**
 * What a sideways swipe uncovers: Done behind a swipe right, and behind a
 * swipe left a tray that a short swipe leaves open, with the item's ✦ (Ask
 * when it has none) and Tomorrow; a long swipe left snoozes, its Tomorrow
 * growing over the tray. The tray's buttons are for the finger: the same
 * steps are in the row's sheet.
 */
function SwipeLayers({ onAsk, intent, onIntent, onTomorrow, busy }: {
  onAsk?: () => void;
  intent?: CompanionIntent;
  onIntent?(): void;
  onTomorrow(): void;
  busy: boolean;
}) {
  return (
    <>
      <span className="companion-row__reveal companion-row__reveal--done" aria-hidden="true"><CheckIcon />Done</span>
      <span className="companion-row__tray" data-swipe-tray="" aria-hidden="true">
        {intent && onIntent
          ? <button type="button" tabIndex={-1} className="companion-row__tray-ask" disabled={busy} onClick={onIntent}><CompanionGlyph />{intent.label}</button>
          : onAsk && <button type="button" tabIndex={-1} className="companion-row__tray-ask" disabled={busy} onClick={onAsk}><CompanionGlyph />Ask</button>}
        <button type="button" tabIndex={-1} className="companion-row__tray-later" disabled={busy} onClick={onTomorrow}><AlarmIcon />Tomorrow</button>
      </span>
    </>
  );
}

const HOVER_QUERY = '(hover: hover) and (pointer: fine)';
const subscribeHover = (notify: () => void) => {
  const query = window.matchMedia?.(HOVER_QUERY);
  query?.addEventListener?.('change', notify);
  return () => query?.removeEventListener?.('change', notify);
};
/** A mouse or trackpad is the pointer: rows bring up their bar on hover. */
function useFinePointer(): boolean {
  return useSyncExternalStore(subscribeHover, () => window.matchMedia?.(HOVER_QUERY)?.matches ?? false, () => false);
}

/** Leaving the row for its bar (or back) takes a moment; the bar stays that long. */
const BAR_LEAVE_MS = 90;

/**
 * A phone's sheet for one item (owner, 2026-11-23, Q2): a tap on the row
 * brings it up, its long press too. What Michi already found comes first,
 * then the three steps (Open, the item's ✦, Ask), then Done and Tomorrow,
 * and the rest folded under More. The ✦ opens its message in place.
 */
function ItemSheet({ entry, item, handlers, intents, open, onClose, onOpen, onAsk, why }: {
  entry: CompanionTodayEntry;
  item: CompanionItemDto;
  handlers: EntryHandlers;
  intents: readonly CompanionIntent[];
  open: boolean;
  onClose(): void;
  onOpen?: () => void;
  onAsk?: () => void;
  why?: string | null;
}) {
  const name = useCompanionName();
  const work = useCompanionWork();
  const titleId = useId();
  const [composing, setComposing] = useState<CompanionIntent | null>(null);
  const [more, setMore] = useState(false);
  const [reasons, setReasons] = useState(false);
  const primary = workRuns(item.work) ? null : intents[0] ?? null;
  const second = workRuns(item.work) ? null : intents[1] ?? null;
  const yours = companionYourStep(item);
  const run = (fn: () => unknown) => () => { onClose(); fn(); };
  const close = () => { setComposing(null); setMore(false); setReasons(false); onClose(); };
  return (
    <BottomSheet open={open} onClose={close} labelledBy={titleId}>
      <div className="ui-sheet__section companion-sheet__head">
        <h2 id={titleId} className="ui-sheet__title">{entry.title}</h2>
        {entry.summary && <p className="ui-sheet__body"><CompanionVisibleText text={entry.summary} /></p>}
      </div>
      {item.work && work && (
        <button type="button" className="companion-sheet__work" data-state={item.work.state} onClick={run(() => work.openWork(item))}>
          <span className="companion-sheet__work-head"><CompanionGlyph size="sm" />{name} · {item.work.label}{item.work.stale && <span className="companion-work__stale">Older</span>}</span>
          <span className="companion-sheet__work-text"><CompanionVisibleText text={companionWorkWords(item, item.work)} /></span>
        </button>
      )}
      {composing
        ? <div className="ui-sheet__section"><IntentComposer item={item} intent={composing} autoFocus={false} onDone={close} /></div>
        : (
          <div className="companion-sheet__steps">
            <button type="button" className="companion-sheet__step" disabled={!onOpen} onClick={onOpen ? run(onOpen) : undefined}>
              <ArrowUpRightIcon aria-hidden="true" />Open
            </button>
            {primary && work && <button type="button" className="companion-sheet__step" data-michi="" onClick={() => setComposing(primary)}><CompanionGlyph />{primary.label}</button>}
            {second && work && <button type="button" className="companion-sheet__step" data-michi="soft" onClick={() => setComposing(second)}><CompanionGlyph />{second.label}</button>}
            {onAsk && <button type="button" className="companion-sheet__step" data-michi="soft" onClick={run(onAsk)}><ChatIcon aria-hidden="true" />Ask…</button>}
          </div>
        )}
      {!composing && (
        <div className="ui-sheet__group">
          <button type="button" className="ui-sheet__action" disabled={handlers.busy} onClick={run(() => { void handlers.done(); })}><CheckIcon />Done</button>
          <button type="button" className="ui-sheet__action" disabled={handlers.busy} onClick={run(() => { void handlers.snoozeTomorrow(); })}><AlarmIcon />Tomorrow 9:00</button>
          <button type="button" className="ui-sheet__action" aria-expanded={more} onClick={() => setMore((shown) => !shown)}>
            <MoreIcon />More<ChevronDownIcon size="sm" className="companion-sheet__chev" aria-hidden="true" />
          </button>
          {more && (
            <>
              <button type="button" className="ui-sheet__action" onClick={run(() => { void handlers.snoozeHour(); })}><AlarmIcon />In 1 hour</button>
              <button type="button" className="ui-sheet__action" onClick={run(() => { void handlers.mute(); })}><BellOffIcon />Don’t show this again</button>
              {why && <p className="ui-sheet__body companion-sheet__why"><HelpIcon size="sm" aria-hidden="true" /> <CompanionVisibleText text={why} /></p>}
              <button type="button" className="ui-sheet__action" onClick={run(() => { void handlers.feedbackUp(); })}><CheckIcon />{item.feedback === 'up' ? 'Helpful ✓' : 'Helpful'}</button>
              <button type="button" className="ui-sheet__action" aria-expanded={reasons} onClick={() => setReasons((shown) => !shown)}><WarningIcon />Not helpful…</button>
              {reasons && handlers.menuItems('reasons', () => {}).map((reason) => (
                <button key={reason.id} type="button" className="ui-sheet__action companion-sheet__reason" onClick={run(reason.onSelect)}>{reason.label}</button>
              ))}
            </>
          )}
        </div>
      )}
      {yours && !composing && <p className="companion-sheet__yours"><HandIcon size="sm" aria-hidden="true" />{yours} stays yours</p>}
    </BottomSheet>
  );
}

/**
 * Everything a row and a line share: the click target that opens it (or,
 * for a group, its members), the menu from ⋯, a right click or a long
 * press, a reminder's Done, why Michi put it here when asked, and the
 * swipes. There are no buttons under the words (owner, 2026-11-22): the row
 * is the button. Under a mouse its bar comes up on hover, on the row's top
 * edge (Q1): the item's ✦, Done and ⋯. On a phone a tap brings up its sheet
 * (Q2). Its keys: M the ✦, D Done, T Tomorrow, A Ask, ⇧F10 the menu.
 */
function useEntryView(entry: CompanionTodayEntry, { open, onToggle, onOpen, onAsk }: Pick<CompanionRowProps, 'open' | 'onToggle' | 'onOpen' | 'onAsk'>) {
  const single = entry.items.length === 1 ? entry.items[0] : null;
  const group = (entry.members?.length ?? 0) > 1;
  const expanded = group && open.has(entry.key);
  const [whyShown, setWhyShown] = useState(false);
  const work = useCompanionWork();
  const phone = usePhoneLayout();
  const fine = useFinePointer();
  const composerOpen = useComposerOpen();
  const ask = single && onAsk ? () => onAsk(single) : undefined;
  const intents = single && work && !workRuns(single.work) ? companionIntentsFor(single) : [];
  // Its ✦ (the bar, the tray, the sheet) leaves out the step whose result is already there and current; the menu keeps it, to run again.
  const quick = single?.work?.state === 'done' && !single.work.stale ? intents.filter((intent) => intent.id !== single.work!.intent) : intents;
  // The intent whose message is open under the row, hung from the row it was opened on.
  const [composing, setComposingState] = useState<{ intent: CompanionIntent; anchor: HTMLElement } | null>(null);
  const [sheet, setSheet] = useState(false);
  const openItem = single && entry.action?.kind === 'open' ? () => onOpen((entry.action as { item: CompanionItemDto }).item) : undefined;
  const handlers = useEntryActions(entry, {
    onAsk: ask,
    why: single && entry.reason ? { shown: whyShown, toggle: () => setWhyShown((shown) => !shown) } : undefined,
    intents,
    onIntent: (intent) => (phone ? setSheet(true) : setComposing(intent)),
    onSeeWork: single?.work && work ? () => work.openWork(single) : undefined,
    onOpen: openItem,
  });
  const [menu, setMenu] = useState<Menu | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  // The bar under a mouse: up while the pointer is over the row or the bar, and while its ⋯ menu is open.
  const [hovered, setHoveredOn] = useState<HTMLElement | null>(null);
  const leaveTimer = useRef<number | undefined>(undefined);
  function setComposing(intent: CompanionIntent | null) {
    // The bar goes with the press that opened the message: its row's pointer has moved on by the time it closes.
    if (intent) setHoveredOn(null);
    setComposingState(intent && hostRef.current ? { intent, anchor: hostRef.current } : null);
  }
  const primary = quick[0];
  const startPrimary = primary ? () => (phone ? setSheet(true) : setComposing(primary)) : undefined;
  const closeTray = useRowSwipe(hostRef, !handlers.busy && single !== null, { left: () => handlers.snoozeTomorrow(), right: () => handlers.done() }, { trayLeft: TRAY_WIDTH });

  const enter = () => { window.clearTimeout(leaveTimer.current); if (hostRef.current) setHoveredOn(hostRef.current); };
  const leave = () => { window.clearTimeout(leaveTimer.current); leaveTimer.current = window.setTimeout(() => setHoveredOn(null), BAR_LEAVE_MS); };
  React.useEffect(() => () => window.clearTimeout(leaveTimer.current), []);

  // A phone's tap brings up the sheet of a single item (Q2); a group's still opens its members.
  const sheetable = phone && single !== null;
  const hit = (() => {
    if (group) {
      return (
        <button type="button" className="companion-hit" aria-expanded={expanded} aria-label={entry.title} onClick={() => onToggle(entry.key)} />
      );
    }
    if (sheetable && (openItem || intents.length > 0 || single?.work)) {
      return <button type="button" className="companion-hit" disabled={handlers.busy} aria-haspopup="dialog" aria-label={entry.title} onClick={() => setSheet(true)} />;
    }
    const { action } = entry;
    if (!opensWhole(entry) || action?.kind !== 'open') return null;
    return <button type="button" className="companion-hit" disabled={handlers.busy} aria-label={`${action.label}: ${entry.title}`} onClick={() => onOpen(action.item)} />;
  })();

  // Under keyboard focus ⋯ shows in the row (the bar is the pointer's); the keys do the rest.
  const tools = (
    <span className="companion-tools">
      <Button size="sm" variant="ghost" className="companion-tool companion-more t-reveal" disabled={handlers.busy} aria-haspopup="menu"
        aria-expanded={menu !== null && !menu.at} aria-label={`More actions for ${entry.title}`}
        onClick={(event) => { const anchor = event.currentTarget; setMenu((current) => (current && !current.at ? null : { kind: 'more', anchor })); }}>
        <MoreIcon />
      </Button>
    </span>
  );

  const finish = single && entry.action?.kind === 'done'
    ? (
      <Button size="sm" variant="ghost" className="companion-tool companion-finish" disabled={handlers.busy} aria-label={`${entry.action.label}: ${entry.title}`} title={entry.action.label}
        onClick={() => { void handlers.done(); }}>
        <CheckIcon />
      </Button>
    )
    : null;

  const onContextMenu = (event: React.MouseEvent) => {
    event.preventDefault();
    // A phone's long press is its sheet, as its tap is.
    if (sheetable) { setSheet(true); return; }
    setMenu({ kind: 'more', anchor: null, at: { x: event.clientX, y: event.clientY } });
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (!target.classList.contains('companion-hit') || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      const box = target.getBoundingClientRect();
      setMenu({ kind: 'more', anchor: null, at: { x: box.left + 48, y: box.bottom - 6 } });
      return;
    }
    if (event.shiftKey || !single) return;
    const key = event.key.toLowerCase();
    const run = key === 'm' ? startPrimary : key === 'd' ? () => { void handlers.done(); } : key === 't' ? () => { void handlers.snoozeTomorrow(); } : key === 'a' ? ask : undefined;
    if (!run || handlers.busy) return;
    event.preventDefault();
    run();
  };

  const why = single && whyShown && entry.reason ? <p className="companion-row__why"><CompanionVisibleText text={entry.reason} /></p> : null;
  const swipe = single
    ? <SwipeLayers busy={handlers.busy} onAsk={ask && (() => { closeTray(); ask(); })} intent={primary}
      onIntent={primary && (() => { closeTray(); setSheet(true); })} onTomorrow={() => { void handlers.snoozeTomorrow(); }} />
    : null;
  const menus = <EntryMenus entry={entry} handlers={handlers} menu={menu} setMenu={setMenu} host={hostRef} />;

  const barMenu = menu !== null && !menu.at && !!menu.anchor?.closest('.companion-bar');
  const [barHost, setBarHost] = useState<HTMLElement | null>(null);
  // The row the bar was last up on, kept while its menu is open after the pointer left for it.
  React.useEffect(() => { if (hovered) setBarHost(hovered); }, [hovered]);
  const barAnchor = hovered ?? (barMenu ? barHost : null);
  const bar = fine && !phone && !composerOpen && barAnchor
    ? (
      <HoverBar anchor={barAnchor} onPointerEnter={enter} onPointerLeave={leave}>
        {primary && (
          <button type="button" className="companion-bar__btn companion-bar__btn--michi" disabled={handlers.busy} onClick={() => setComposing(primary)}
            title={`${primary.label} (M)`}>
            <CompanionGlyph size="sm" />{primary.label}
          </button>
        )}
        {single && entry.action?.kind !== 'done' && (
          <button type="button" className="companion-bar__btn" disabled={handlers.busy} aria-label={`Done: ${entry.title}`} title="Done (D)"
            onClick={() => { setHoveredOn(null); void handlers.done(); }}>
            <CheckIcon size="sm" />
          </button>
        )}
        <button type="button" className="companion-bar__btn" disabled={handlers.busy} aria-haspopup="menu" aria-label={`More actions for ${entry.title}`} title="More"
          aria-expanded={menu !== null && !menu.at}
          onClick={(event) => { const anchor = event.currentTarget; setMenu((current) => (current && !current.at ? null : { kind: 'more', anchor })); }}>
          <MoreIcon size="sm" />
        </button>
      </HoverBar>
    )
    : null;
  const composer = composing && single
    ? <IntentPopover anchor={composing.anchor} item={single} intent={composing.intent} onClose={() => setComposing(null)} />
    : null;
  const itemSheet = sheetable && single
    ? <ItemSheet entry={entry} item={single} handlers={handlers} intents={quick} open={sheet} onClose={() => setSheet(false)}
      onOpen={openItem} onAsk={ask} why={entry.reason ?? null} />
    : null;
  // A finger's touch is no hover (its tap would bring the bar up under it); a mouse's or a pen's is.
  const hostEvents = { onContextMenu, onKeyDown, onPointerEnter: (event: React.PointerEvent) => { if (event.pointerType !== 'touch') enter(); },
    onPointerLeave: (event: React.PointerEvent) => { if (event.pointerType !== 'touch') leave(); } };

  return { single, group, expanded, hostRef, hit, tools, finish, why, swipe, menus, bar, composer, itemSheet, hostEvents, onContextMenu };
}

/**
 * One row of "Waiting on you": where it is from, what waits and since when,
 * who it is from and its facts as tags, its summary on one line. A click
 * anywhere opens it (a group's row opens its members in place); under a
 * pointer its bar comes up on its top edge (the item's ✦, Done, ⋯), and ⋯
 * or a right click opens its menu. The conversation Michi started for it
 * shows under its words (WorkLine). An item a check-in brought back says so
 * ("Brought back by <name> — …", DESIGN-v2 §2.7). On a phone a tap or a
 * long press brings up its sheet, a swipe right marks a single item done, a
 * short swipe left uncovers its ✦ (or Ask) and Tomorrow, and a long one
 * snoozes it until tomorrow.
 */
export function CompanionItemRow({ entry, clock, open, onToggle, onOpen, arrivedAt, showNew, focused, restored, onAsk }: CompanionRowProps & {
  /** When this window first saw the item; undefined for items it hydrated with (no entrance). */
  arrivedAt?: number;
  /** The entry was new when the user looked: keep its dot for this visit. */
  showNew?: boolean;
  onAsk(item: CompanionItemDto): void;
}) {
  const fresh = useFresh(arrivedAt);
  const name = useCompanionName();
  const view = useEntryView(entry, { open, onToggle, onOpen, onAsk });
  const head = entry.items[0];
  const Icon = head.source === 'system' && head.subtype === 'reminder_due' ? BellRingIcon : SOURCE_ICON[head.source];

  return (
    <motion.div
      className="companion-row"
      data-item-id={view.single?.id}
      data-item-ids={entry.items.map((item) => item.id).join(' ')}
      data-status={view.single?.status}
      data-focused={focused ? '' : undefined}
      data-now={entry.now ? '' : undefined}
      initial={fresh ? ENTRANCE : false}
      animate={SETTLED}
      transition={TRANSITION.enter}
    >
      <div ref={view.hostRef} className="companion-row__host" {...view.hostEvents}>
        <div className="companion-row__head t-reveal-host" data-context-target="" data-opens={view.hit ? '' : undefined}>
          <span className="companion-row__icon" data-source={head.source} title={sourceLabel(head.source, name)}>
            <Icon aria-label={sourceLabel(head.source, name)} />
          </span>
          <div className="companion-row__main">
            <div className="companion-row__line">
              {showNew && <span className="companion-row__new" aria-label="New" />}
              <span className="companion-row__title" title={entry.title}>{entry.title}</span>
            </div>
            <div className="companion-row__sub">
              <People people={entry.people ?? []} />
              <Tags tags={entry.tags} />
              {entry.summary && <span className="companion-row__summary"><CompanionVisibleText text={entry.summary} /></span>}
              <NoticeMark item={view.single} />
            </div>
            {view.single?.work && <WorkLine item={view.single} />}
            {view.why}
            {view.single && <BroughtBack change={restored?.get(view.single.id)} name={name} />}
          </div>
          <div className="companion-row__side">
            <span className="companion-row__age">{entry.meta}</span>
            {view.tools}
            {view.finish}
            {view.group && <ChevronRightIcon size="sm" className="companion-row__chev" aria-hidden="true" />}
          </div>
          {view.hit}
        </div>
        {view.swipe}
      </div>
      {view.group && view.expanded && (
        <div className="companion-members">
          {entry.members?.map((member) => (
            <CompanionItemLine key={member.key} entry={member} clock={clock} open={open} onToggle={onToggle} onOpen={onOpen} onAsk={onAsk} restored={restored} />
          ))}
        </div>
      )}
      {view.menus}
      {view.bar}
      {view.composer}
      {view.itemSheet}
    </motion.div>
  );
}

/**
 * One line of "On your plate" or "Everything else", and of a group opened
 * inside a row: who it is from, what it is, its tags and when it last moved,
 * its summary under it, and the same click, menu and swipes in less weight.
 * Folded away is not out of reach (owner, 2026-11-17).
 */
export function CompanionItemLine({ entry, clock, open, onToggle, onOpen, onAsk, focused, restored }: CompanionRowProps) {
  const name = useCompanionName();
  const view = useEntryView(entry, { open, onToggle, onOpen, onAsk });
  return (
    <div className="companion-line" data-item-id={view.single?.id}
      data-item-ids={entry.items.map((item) => item.id).join(' ')} data-focused={focused ? '' : undefined}>
      <div ref={view.hostRef} className="companion-row__host" {...view.hostEvents}>
        <div className="companion-line__head t-reveal-host" data-context-target="" data-opens={view.hit ? '' : undefined}>
          <div className="companion-row__main">
            <div className="companion-row__line">
              <People people={entry.people ?? []} />
              <span className="companion-line__title" title={entry.title}>{entry.title}</span>
              <Tags tags={entry.tags} />
            </div>
            {(entry.summary || view.single?.triageNotice) && (
              <div className="companion-row__sub companion-line__sub">
                {entry.summary && <span className="companion-row__summary"><CompanionVisibleText text={entry.summary} /></span>}
                <NoticeMark item={view.single} />
              </div>
            )}
            {view.single?.work && <WorkLine item={view.single} />}
            {view.why}
            {view.single && <BroughtBack change={restored?.get(view.single.id)} name={name} />}
          </div>
          <div className="companion-row__side">
            <span className="companion-line__meta">{entry.meta}</span>
            {view.tools}
            {view.finish}
            {view.group && <ChevronRightIcon size="sm" className="companion-row__chev" aria-hidden="true" />}
          </div>
          {view.hit}
        </div>
        {view.swipe}
      </div>
      {view.group && view.expanded && (
        <div className="companion-members">
          {entry.members?.map((member) => (
            <CompanionItemLine key={member.key} entry={member} clock={clock} open={open} onToggle={onToggle} onOpen={onOpen} onAsk={onAsk} restored={restored} />
          ))}
        </div>
      )}
      {view.menus}
      {view.bar}
      {view.composer}
      {view.itemSheet}
    </div>
  );
}
