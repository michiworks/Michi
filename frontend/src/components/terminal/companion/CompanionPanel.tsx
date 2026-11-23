import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { AnimatePresence, motion, usePresence, type TargetAndTransition } from 'motion/react';
import { CloseIcon, MoreIcon } from '../icons';
import { toast } from 'sonner';
import { companionStatusLine, type CompanionItemDto, type CompanionTab } from 'michi-shared';
import { escapeTakenBefore } from '../../composerEscape';
import { isImeComposing } from '../../../lib/ime';
import { MENU_LAYER_SELECTOR } from '../escapeLayers';
import { useBackLayer } from '../../../lib/backStack';
import { useMinuteClock } from '../content/home/useMinuteClock';
import { useStructuralSelector } from '../../../state/chatStore';
import { RESIZE_CLICK_SLOP_PX, RESIZE_KEY_STEP, clickedEdgeWidth, useResizeEdgeClicks } from '../../ResizeHandle';
import { tabStripKeyTarget } from '../tabKeys';
import type { ChatNodeState } from '../../../state/chatTypes';
import type { PageId } from '../../../state/commands';
import {
  adoptCompanionAssistant,
  loadCompanion,
  loadCompanionAssistant,
  markCompanionItemsSeen,
  noteCompanionViewed,
  scheduleCompanionRefresh,
  setCompanionPanelVisible,
  companionIsOff,
  useCompanion,
  useCompanionAssistant,
} from '../../../state/companion/companionStore';
import {
  closeCompanionPanel,
  getCompanionPanelState,
  noteCompanionScreen,
  openCompanionPanel,
  setCompanionHistoryOpen,
  setCompanionPanelTab,
  setCompanionTarget,
  useCompanionPanel,
} from '../../../state/companion/companionPanel';
import { useCompanionName } from '../../../state/companion/companionName';
import { preemptCompanionTurn } from '../../../state/companion/companionPresence';
import { companionScreenKey, useCompanionSpacesScreen } from '../../../state/companion/companionScreen';
import { ActionMenu } from '../../ui/ActionMenu';
import { ensureCompanionTurnSource } from '../../../state/companion/companionTurnSource';
import { DUR, EASE } from '../../../motion/tokens';
import { prefersReducedMotion, useReducedMotion } from '../../../hooks/useReducedMotion';
import { PANE_DOCK_RELEASE_EVENT, paneEntrance, PANE_EASE, PANE_ENTER_MS, PANE_EXIT_MS, SINGLE_PANE_EXIT } from '../paneMotion';
import { companionWaitingItems } from '../../../state/companion/companionToday';
import { MetaChatRevealPageContext } from '../spaces/metaChat/metaChatRevealPage';
import { PAGE_HELPER_DRAFT_EVENT, type PageHelperDraftRequest } from '../../../state/pages/pageHelperDraft';
import { AssistantApiError, MICHI_ASSISTANT_RESET_EVENT, resetAssistant, type AssistantInfo } from '../../../services/api/assistant';
import type { CompanionSnapshot } from '../../../services/api/companion';
import { AssistantHistory } from '../spaces/AssistantHistory';
import { CompanionActivity } from './CompanionActivity';
import { CompanionChatTab } from './CompanionChatTab';
import { CompanionToday } from './CompanionToday';
import { openCompanionSettings, useOpenCompanionTarget } from './companionTargets';
import './companion.css';

// What each message to V carries is read when the user sends it, panel shown or not (F1a-review #1).
ensureCompanionTurnSource();

/** The header's tabs, in order. */
const COMPANION_TABS: readonly CompanionTab[] = ['chat', 'today'];

export const COMPANION_PANEL_WIDTH_KEY = 'michi:companion:panel-width';
/** How long the first open waits for the backend before the panel shows. */
const FIRST_PROBE_GRACE_MS = 250;
const DEFAULT_WIDTH = 420;
const MIN_WIDTH = 360;
const MAX_WIDTH = 720;

/**
 * Over the page in a narrow window, the owner's ⌘J motion: the panel rises
 * 28px into place over 300ms while it fades in over 180ms, and sinks 14px as
 * it fades out over 160ms on an accelerating curve. Reduced motion keeps the
 * fades (MotionConfig).
 */
const RISE_MS = 300;
const RISE_PX = 28;
const SINK_PX = 14;
const SINK_EASE: [number, number, number, number] = [0.4, 0, 1, 1];
const PANEL_FROM: TargetAndTransition = { y: RISE_PX, opacity: 0 };
const PANEL_IN: TargetAndTransition = {
  y: 0,
  opacity: 1,
  transition: { y: { duration: RISE_MS / 1000, ease: EASE.out }, opacity: { duration: DUR.enter, ease: 'linear' } },
};
const PANEL_OUT: TargetAndTransition = { y: SINK_PX, opacity: 0, transition: { duration: DUR.collapse, ease: SINK_EASE } };

/**
 * Docked, the panel is a track beside the page and moves as a pane does
 * (TR-20, TR-25): it takes its place, and the page its new width, in the
 * opening frame while what is in it rises (paneEntrance). It leaves as the
 * pane it stands for would: beside one page as a pane closing down to one
 * (fadePanel), beside two or more panes as the last of them (coverPanel).
 * Either way it first comes out of the row where it is, so what lies behind
 * it as it goes is the page column, as behind a closing pane, never the
 * shell (with Window glass, the see-through window). Under reduced motion
 * nothing moves, as for panes.
 */
const DOCKED_IN: TargetAndTransition = { y: 0, opacity: 1, transition: { duration: PANE_ENTER_MS / 1000, ease: EASE.drawer } };
const DOCKED_GONE: TargetAndTransition = { opacity: 0, transition: { duration: 0 } };

/** The Dashboard's panes on screen, a zoom's hidden ones left out. */
const SHOWN_PANES = '.terminal-dashboard > [data-node-id]:not([aria-hidden])';

/** How a leaving panel goes: motion's exit or none at all, covered by the panes, or faded. */
type Leave = 'motion' | 'cover' | 'fade';

/** Two or more panes beside it: the panel closes as the last pane among several does, without fading. */
function besidePanes(): boolean {
  return document.querySelectorAll(SHOWN_PANES).length >= 2;
}

/**
 * Out of the row where it stands, at its exact box, so the page column runs
 * on under it at once while neither its ResizeObserver nor anything else sees
 * a change. Returns what puts it back.
 */
function pinInPlace(panel: HTMLElement): () => void {
  const box = panel.getBoundingClientRect();
  const holder = panel.offsetParent ?? document.body;
  const origin = holder.getBoundingClientRect();
  Object.assign(panel.style, {
    position: 'absolute', left: `${box.left - origin.left - holder.clientLeft}px`, top: `${box.top - origin.top - holder.clientTop}px`,
    width: `${box.width}px`, height: `${box.height}px`, maxWidth: 'none', zIndex: '2',
  });
  return () => {
    for (const property of ['position', 'left', 'top', 'width', 'height', 'max-width', 'z-index']) panel.style.removeProperty(property);
  };
}

/**
 * The room goes back to the pane strips, the page's and the top bar's: they
 * measure it at once and move their panes into it as for a pane close
 * (PANE_DOCK_RELEASE_EVENT, usePaneLayout). Returns what takes it back.
 */
function releaseRoom(panel: HTMLElement, width: number): () => void {
  const topbar = panel.closest('.terminal-shell')?.querySelector<HTMLElement>('.terminal-topbar');
  topbar?.style.removeProperty('--companion-dock-width');
  window.dispatchEvent(new Event(PANE_DOCK_RELEASE_EVENT));
  return () => topbar?.style.setProperty('--companion-dock-width', `${width}px`);
}

/**
 * The last pane among several (TR-20): the strips take its room at once and
 * move into it over PANE_EXIT_MS, while the panel stays opaque and gives up
 * the part the last pane has grown over, as a closing pane does under its
 * neighbour. Returns what puts it back in the row.
 */
function coverPanel(panel: HTMLElement, onGone: () => void): () => void {
  const box = panel.getBoundingClientRect();
  const unpin = pinInPlace(panel);
  const takeBack = releaseRoom(panel, box.width);
  let cover: Animation | null = null;
  let undone = false;
  let gone = false;
  const finish = () => { gone = true; onGone(); };
  // After the commit the strips' panes stand where they end, under the transform that starts them from where they were.
  queueMicrotask(() => {
    if (undone) return;
    if (typeof panel.animate !== 'function') { finish(); return; }
    const last = [...document.querySelectorAll<HTMLElement>(SHOWN_PANES)].at(-1);
    const transform = last ? getComputedStyle(last).transform : 'none';
    const shift = transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m41;
    const right = last ? last.getBoundingClientRect().right - shift : box.right;
    const covered = Math.min(box.width, Math.max(0, right - box.left));
    // From -1px, so the hairline it shares with the page stays until the pane reaches it.
    cover = panel.animate([{ clipPath: 'inset(0px 0px 0px -1px)' }, { clipPath: `inset(0px ${box.width - covered}px 0px ${covered}px)` }],
      { duration: PANE_EXIT_MS, easing: PANE_EASE, fill: 'forwards' });
    cover.onfinish = finish;
  });
  return () => {
    undone = true;
    cover?.cancel();
    // Gone, it unmounts as it is; brought back first (⌘J), it returns to the row.
    if (gone) return;
    unpin();
    takeBack();
  };
}

/**
 * What the page column holds keeps its width while the panel fades over the
 * room, so nothing reflows until the room is given back. Returns the release.
 */
function holdPage(column: HTMLElement): () => void {
  const held = [...column.children].filter((child): child is HTMLElement => child instanceof HTMLElement)
    .map((child) => ({ child, width: child.getBoundingClientRect().width, style: [child.style.width, child.style.boxSizing] as const }));
  for (const { child, width } of held) Object.assign(child.style, { width: `${width}px`, boxSizing: 'border-box' });
  return () => { for (const { child, style: [width, boxSizing] } of held) Object.assign(child.style, { width, boxSizing }); };
}

/** The page widening after a docked close away from Dashboard; a panel that opens meanwhile stops it. */
let pageReveal: Animation[] = [];

function stopPageReveal(): void {
  for (const animation of pageReveal) animation.cancel();
  pageReveal = [];
}

/**
 * A pane closing down to one (SINGLE_PANE_EXIT): over the page column that
 * already runs on under it, the panel fades; in the frame it has gone the
 * page takes the room, with no pause between. On Dashboard its pane and
 * caption expand as the pane a close leaves does (usePaneLayout); any other
 * page shows its new part from left to right with clip-path, so nothing
 * reflows per frame. Returns what brings it back from its current opacity,
 * when ⌘J catches it fading.
 */
function fadePanel(panel: HTMLElement, onGone: () => void): () => void {
  const width = panel.getBoundingClientRect().width;
  const column = panel.closest('.terminal-shell')?.querySelector<HTMLElement>('.terminal-content-col') ?? null;
  const unhold = column ? holdPage(column) : () => undefined;
  const unpin = pinInPlace(panel);
  let gone = false;
  const giveRoom = () => {
    gone = true;
    const before = column ? [...column.children].map((child) => [child, child.getBoundingClientRect().width] as const) : [];
    unhold();
    // Synchronously, so the strips start moving in this frame.
    flushSync(() => { releaseRoom(panel, width); });
    stopPageReveal();
    if (!column?.querySelector('.terminal-dashboard')) {
      pageReveal = before.flatMap(([child, was]) => {
        const gained = child.getBoundingClientRect().width - was;
        return gained > 0.5 && child instanceof HTMLElement && typeof child.animate === 'function'
          ? [child.animate([{ clipPath: `inset(0px ${gained}px 0px 0px)` }, { clipPath: 'inset(0px)' }],
            { duration: SINGLE_PANE_EXIT.exitLayout, easing: PANE_EASE })]
          : [];
      });
    }
    onGone();
  };
  if (typeof panel.animate !== 'function') {
    // Out of the commit, where flushSync cannot flush.
    let undone = false;
    queueMicrotask(() => { if (!undone) giveRoom(); });
    return () => {
      undone = true;
      if (gone) return;
      unhold();
      unpin();
    };
  }
  const fade = panel.animate([{ opacity: 1 }, { opacity: 0 }], { duration: SINGLE_PANE_EXIT.exit, easing: PANE_EASE, fill: 'forwards' });
  fade.onfinish = giveRoom;
  return () => {
    if (gone) return;
    const opacity = getComputedStyle(panel).opacity;
    fade.cancel();
    unhold();
    unpin();
    panel.animate([{ opacity }, { opacity: 1 }], { duration: PANE_ENTER_MS, easing: PANE_EASE });
  };
}

const clampWidth = (width: number) => Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width)));

function readWidth(): number {
  try {
    const saved = Number(window.localStorage.getItem(COMPANION_PANEL_WIDTH_KEY));
    return Number.isFinite(saved) && saved > 0 ? clampWidth(saved) : DEFAULT_WIDTH;
  } catch {
    return DEFAULT_WIDTH;
  }
}

function writeWidth(width: number): void {
  try { window.localStorage.setItem(COMPANION_PANEL_WIDTH_KEY, String(width)); } catch { /* the width resets next time */ }
}

function clearWidth(): void {
  try { window.localStorage.removeItem(COMPANION_PANEL_WIDTH_KEY); } catch { /* nothing saved to clear */ }
}

/**
 * New conversation (DESIGN-v2 §1.4: the assistant's reset, the one V): the
 * old conversation goes to History. A 409 says another window already moved
 * on; the panel then shows the one that is current.
 */
async function startNewConversation(nodeId: string): Promise<void> {
  try {
    const next = await resetAssistant(nodeId);
    adoptCompanionAssistant(next);
    setCompanionTarget(null);
    window.dispatchEvent(new CustomEvent<AssistantInfo>(MICHI_ASSISTANT_RESET_EVENT, { detail: next }));
    scheduleCompanionRefresh();
    openCompanionPanel({ tab: 'chat' });
  } catch (cause) {
    if (cause instanceof AssistantApiError && cause.current) adoptCompanionAssistant(cause.current);
    else toast.error(cause instanceof Error ? cause.message : 'Could not start a new conversation');
  }
}

/** A status line's state words, and the clause after " · " that only the Watching line has. */
function statusParts(text: string): [string, string | null] {
  const at = text.indexOf(' · ');
  return at < 0 ? [text, null] : [text.slice(0, at), text.slice(at + ' · '.length)];
}

function CompanionHeader({ snapshot, tab, nodeId, compact, onClose, onHistory, onActivity, todayRef, moreRef }: {
  snapshot: CompanionSnapshot | null;
  tab: CompanionTab;
  nodeId: string | null;
  compact: boolean;
  onClose(): void;
  onHistory(): void;
  onActivity(): void;
  todayRef: React.RefObject<HTMLButtonElement | null>;
  /** The More button, where History and Activity give focus back. */
  moreRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const clock = useMinuteClock(true);
  const name = useCompanionName();
  // One status line for the panel, the Topbar and the tray (DESIGN-v2 §3.8, §5.1): "Checking in… ·
  // Stop" for a check-in, "Saying hello…" without Stop for the welcome (F4), "Taking a first look…".
  const line = snapshot ? companionStatusLine(snapshot, clock) : null;
  // The same items Today's header counts (companionToday.ts), so the pill and the tab never say a different number.
  const waiting = useMemo(() => (snapshot ? companionWaitingItems(snapshot.items, clock) : []), [snapshot, clock]);
  const needsYou = waiting.filter((item) => item.status === 'new').length;
  const unread = snapshot?.counts.unreadMessages ?? 0;
  const answering = useStructuralSelector(useCallback(
    (nodes: Record<string, ChatNodeState>) => !!nodeId && nodes[nodeId]?.status === 'streaming', [nodeId]));
  // The header's menu (ActionMenu: focus moves into it, Esc and a choice give it back to ⋯). Each
  // opening has its own key, so one reopened while the last fades out mounts afresh (TR-13).
  const openings = useRef(0);
  const [menuKey, setMenuKey] = useState<number | null>(null);
  const closeMenu = useCallback(() => setMenuKey(null), []);
  // New conversation runs once its menu has closed, so the header holds its busy state.
  const [starting, setStarting] = useState(false);
  const newConversation = async () => {
    if (!nodeId || starting) return;
    setStarting(true);
    try { await startNewConversation(nodeId); } finally { setStarting(false); }
  };
  // Only the state words are live: "checked 2m ago", which the minute clock rewrites, and Stop sit
  // beside them, so a screen reader hears a state once rather than every minute.
  const [said, clause] = line ? statusParts(line.text) : ['', null];
  const status = line && (
    <span className="companion-head__status" data-tone={line.tone} title={line.text}>
      <span role="status">{said}</span>
      {clause && ` · ${clause}`}
      {line.stoppable && (
        <>
          <span aria-hidden="true"> · </span>
          <button type="button" className="companion-link-btn" onClick={() => preemptCompanionTurn()}>Stop</button>
        </>
      )}
    </span>
  );
  // ← and → select the other tab, Home and End the ends, and the focus goes with it (ST-20).
  const chatRef = useRef<HTMLButtonElement>(null);
  const onTabKeyDown = (event: React.KeyboardEvent, from: CompanionTab) => {
    const next = tabStripKeyTarget(event, COMPANION_TABS.indexOf(from), COMPANION_TABS.length);
    if (next === null) return;
    event.preventDefault();
    setCompanionPanelTab(COMPANION_TABS[next]);
    (COMPANION_TABS[next] === 'chat' ? chatRef : todayRef).current?.focus();
  };
  const tabs = (
    <div className="companion-tabs" role="tablist" aria-label={`${name} views`}>
      <button ref={chatRef} type="button" role="tab" className="t-underline-tab companion-tab" aria-selected={tab === 'chat'} tabIndex={tab === 'chat' ? 0 : -1}
        onClick={() => setCompanionPanelTab('chat')} onKeyDown={(event) => onTabKeyDown(event, 'chat')}>
        Chat{unread > 0 && <span className="companion-tab__count" aria-label={`${unread} new`}>{unread}</span>}
      </button>
      <button ref={todayRef} type="button" role="tab" className="t-underline-tab companion-tab" aria-selected={tab === 'today'} tabIndex={tab === 'today' ? 0 : -1}
        onClick={() => setCompanionPanelTab('today')} onKeyDown={(event) => onTabKeyDown(event, 'today')}>
        Today{needsYou > 0 && <span className="companion-tab__count" aria-label={`${needsYou} need you`}>{needsYou}</span>}
      </button>
    </div>
  );
  // Beside the tabs rather than a row of its own above the Chat, which a phone has no height for.
  const needsPill = tab === 'chat' && waiting.length > 0 && (
    <button type="button" className="companion-needs-pill" onClick={() => setCompanionPanelTab('today')}>
      Needs you ({waiting.length})
    </button>
  );
  const actions = (
    <>
      <button ref={moreRef} type="button" className={`t-icon-btn t-rest-ink${menuKey !== null ? ' is-on' : ''}`} aria-label={`${name} menu`} aria-haspopup="menu" aria-expanded={menuKey !== null}
        aria-busy={starting || undefined} title="More" onClick={() => setMenuKey(menuKey === null ? ++openings.current : null)}>
        <MoreIcon />
      </button>
      <AnimatePresence>
        {menuKey !== null && moreRef.current && (
          <ActionMenu key={menuKey} anchor={moreRef.current} label="More" onClose={closeMenu} items={[
            { id: 'new', label: 'New conversation', disabled: !nodeId || answering || starting, onSelect: () => { void newConversation(); } },
            { id: 'history', label: 'History…', disabled: !nodeId, onSelect: onHistory },
            { id: 'activity', label: 'Activity…', onSelect: onActivity },
            { id: 'settings', label: 'Settings', onSelect: openCompanionSettings },
          ]} />
        )}
      </AnimatePresence>
      <button type="button" className="t-icon-btn t-rest-ink" aria-label={`Close ${name}`} title="Close" onClick={onClose}><CloseIcon size="sm" /></button>
    </>
  );
  if (compact) {
    // A phone: one row, the name then the tabs. The dot keeps the status's tone; its words show,
    // in the place of Needs you, only when they ask for something: a check-in's Stop or Auth
    // expired. A source that failed its last check (Watching, degraded) only turns the dot red.
    const notable = !!line && (!!line.stoppable || (line.tone === 'warn' && snapshot?.status.auth.valid === false));
    return (
      <header className="companion-head" data-compact="">
        <div className="companion-head__top">
          <span className="companion-avatar" data-tone={line?.tone ?? 'off'} aria-hidden="true" />
          <span className="companion-head__name" title={name}>{name}</span>
          {tabs}
          {notable ? status : needsPill}
          {line && !notable && <span className="sr-only"><span role="status">{said}</span>{clause && ` · ${clause}`}</span>}
          {actions}
        </div>
      </header>
    );
  }
  return (
    <header className="companion-head">
      <div className="companion-head__top">
        <span className="companion-avatar" data-tone={line?.tone ?? 'off'} aria-hidden="true" />
        <span className="companion-head__name" title={name}>{name}</span>
        {status}
        {actions}
      </div>
      <div className="companion-head__bar">
        {tabs}
        {needsPill}
      </div>
    </header>
  );
}

function CompanionPanel({ narrow, page, covered, settled }: {
  narrow: boolean;
  page?: PageId;
  covered: boolean;
  /** Open since the window loaded: it shows in place, without rising. */
  settled: boolean;
}) {
  // Leaving it is a ghost: inert, hidden from assistive technology and out of Back.
  const [present, safeToRemove] = usePresence();
  const reduced = useReducedMotion();
  // How it leaves, decided as it starts to (Leave).
  const [leaving, setLeaving] = useState<{ present: boolean; leave: Leave }>({ present, leave: 'motion' });
  if (leaving.present !== present) {
    setLeaving({
      present,
      leave: present || narrow || reduced ? 'motion' : page === 'dashboard' && besidePanes() ? 'cover' : 'fade',
    });
  }
  const leave = present ? 'motion' : leaving.leave;
  const removeRef = useRef(safeToRemove);
  useLayoutEffect(() => { removeRef.current = safeToRemove; });
  const { snapshot, stale, arrivals } = useCompanion();
  const assistant = useCompanionAssistant();
  const panel = useCompanionPanel();
  const name = useCompanionName();
  const rootRef = useRef<HTMLElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const todayRef = useRef<HTMLButtonElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const [width, setWidth] = useState(readWidth);
  // Docked it opens and closes as a pane (DOCKED_IN): what is in it rises as it opens, and the
  // room it leaves is measured as it starts to fade, for the page to widen into once it has gone.
  const rises = useRef(!settled && !narrow);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (present) return undefined;
    // Otherwise the motion exit (or none) says when it has gone.
    if (leave === 'motion' || !root) { removeRef.current?.(); return undefined; }
    const gone = () => removeRef.current?.();
    return leave === 'cover' ? coverPanel(root, gone) : fadePanel(root, gone);
  }, [present, leave]);
  useLayoutEffect(() => {
    stopPageReveal();
    const surface = surfaceRef.current;
    const { frames, duration } = paneEntrance();
    const rise = rises.current && surface && typeof surface.animate === 'function' && !prefersReducedMotion()
      ? surface.animate(frames, { duration, easing: PANE_EASE })
      : null;
    return () => { rise?.cancel(); };
  }, []);
  // History is panel state, so Settings can open it (openCompanionPanel({ history: true })).
  const historyOpen = panel.historyOpen;
  const setHistoryOpen = setCompanionHistoryOpen;
  // Activity (Q31): what check-ins did, with Undo all, and the conversations the agent follows.
  const [activityOpen, setActivityOpen] = useState(false);
  // Chosen from the menu, History or Activity takes focus on its ×; closing the one that holds
  // focus gives it back to More (ST-10). One shows at a time, so they share the refs.
  const blockRef = useRef<HTMLDivElement>(null);
  const blockCloseRef = useRef<HTMLButtonElement>(null);
  const focusBlockClose = useRef(false);
  useEffect(() => {
    if (!focusBlockClose.current) return;
    focusBlockClose.current = false;
    blockCloseRef.current?.focus({ preventScroll: true });
  }, [historyOpen, activityOpen]);
  const openHistory = () => { focusBlockClose.current = true; setActivityOpen(false); setHistoryOpen(true); };
  const openActivity = () => { focusBlockClose.current = true; setHistoryOpen(false); setActivityOpen(true); };
  const leaveBlock = () => { if (blockRef.current?.contains(document.activeElement)) moreRef.current?.focus({ preventScroll: true }); };
  const closeHistory = () => { leaveBlock(); setHistoryOpen(false); };
  const closeActivity = () => { leaveBlock(); setActivityOpen(false); };
  const openTarget = useOpenCompanionTarget();
  const nodeId = assistant.info?.nodeId ?? null;
  // Over the page in a narrow window the panel is a layer: Back closes it, as Esc does
  // (History or Activity first, when one is open).
  useBackLayer(narrow && present, { back: () => (historyOpen ? closeHistory() : activityOpen ? closeActivity() : closeCompanionPanel()) });
  // Docked, the panel narrows the pane strip below the topbar, so the topbar's pane captions
  // leave its width too (BrowserDock's way: on the topbar, the one element that reads it).
  useLayoutEffect(() => {
    const root = rootRef.current;
    const topbar = root?.closest('.terminal-shell')?.querySelector<HTMLElement>('.terminal-topbar');
    if (narrow || !root || !topbar) return undefined;
    const sync = () => topbar.style.setProperty('--companion-dock-width', `${root.getBoundingClientRect().width}px`);
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(root);
    return () => {
      observer.disconnect();
      topbar.style.removeProperty('--companion-dock-width');
    };
  }, [narrow]);

  // ⇧⌘J lands in the panel on Today, so a second ⇧⌘J closes it (§1.2).
  useEffect(() => {
    if (panel.panelFocusSeq > 0 && panel.tab === 'today') todayRef.current?.focus({ preventScroll: true });
  }, [panel.panelFocusSeq, panel.tab]);

  const onOpenItem = useCallback((item: CompanionItemDto) => {
    if (item.status === 'new') markCompanionItemsSeen([item.id]);
    if (!item.target) return;
    const target = item.target;
    // Over the page in a narrow window an item closes the panel, a link here and a
    // conversation as it opens (revealNode); Settings opens above it and a tab in it.
    if (narrow && target.kind === 'url') closeCompanionPanel();
    // What Michi found for it opens beside it (owner, 2026-11-23, Q6): its conversation first, in its
    // workspace, then the item's own page, which opens in that workspace's browser pane.
    const work = item.work;
    if (!narrow && work && work.state !== 'running' && target.kind !== 'companion' && target.kind !== 'settings') {
      void (async () => {
        await openTarget({ kind: 'node', workspaceId: work.workspaceId, nodeId: work.nodeId });
        await nextFrames(2);
        await openTarget(target);
      })();
      return;
    }
    void openTarget(target);
  }, [narrow, openTarget]);
  // The conversation Michi started for an item (Today's work line, its menu's See, a start's toast).
  const onOpenWork = useCallback((item: CompanionItemDto) => {
    if (!item.work) return;
    if (narrow) closeCompanionPanel();
    void openTarget({ kind: 'node', workspaceId: item.work.workspaceId, nodeId: item.work.nodeId });
  }, [narrow, openTarget]);
  // Today's Ask attaches the item itself (DESIGN-v2 §1.2): its title is collector material, never typed into the draft.
  const onAsk = useCallback((item: CompanionItemDto) => openCompanionPanel({
    attachments: [{ kind: 'companion_item', id: item.id, title: item.title }],
    draft: item.triage?.ask || 'Tell me more about this.',
  }), []);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== 'Escape' || isImeComposing(event)) return;
    // The composer says when it kept an Escape (its own popup, a composition).
    if (escapeTakenBefore(event.nativeEvent)) return;
    // A menu, list or modal over the panel (a row's menu, the panel's own menu) owns Esc.
    if (document.querySelector(MENU_LAYER_SELECTOR) || rootRef.current?.querySelector('[data-escape-layer]')) return;
    event.preventDefault();
    event.stopPropagation();
    closeCompanionPanel();
  };

  // A double-click on the edge goes back to the default width.
  const resetWidth = () => {
    setWidth(DEFAULT_WIDTH);
    clearWidth();
  };
  // A click switches between the narrowest and widest widths, the edge's way in without a drag.
  const edgeClicks = useResizeEdgeClicks(() => {
    const next = clickedEdgeWidth(width, MIN_WIDTH, MAX_WIDTH);
    setWidth(next);
    writeWidth(next);
  }, resetWidth);
  // A drag writes the width onto the panel once per frame, so the shell, its header and the
  // Chat do not re-render per pointer move (TR-21); the width is kept and saved on release.
  const startResize = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    edgeClicks.onPointerDown();
    const handle = event.currentTarget;
    const startX = event.clientX;
    const startWidth = width;
    let latest = startWidth;
    let dragging = false;
    let frame = 0;
    const apply = () => { rootRef.current?.style.setProperty('--companion-panel-width', `${latest}px`); };
    const move = (next: PointerEvent) => {
      if (!dragging) {
        // A press that stays put is a click, not a drag.
        if (Math.abs(next.clientX - startX) < RESIZE_CLICK_SLOP_PX) return;
        dragging = true;
        edgeClicks.markDragged();
        handle.setAttribute('data-dragging', '');
      }
      latest = clampWidth(startWidth + (startX - next.clientX));
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; apply(); });
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (!dragging) return;
      cancelAnimationFrame(frame);
      apply();
      handle.removeAttribute('data-dragging');
      setWidth(latest);
      writeWidth(latest);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };
  const resizeByKey = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const step = event.key === 'ArrowLeft' ? RESIZE_KEY_STEP : event.key === 'ArrowRight' ? -RESIZE_KEY_STEP : 0;
    if (!step) return;
    event.preventDefault();
    const next = clampWidth(width + step);
    setWidth(next);
    writeWidth(next);
  };
  let body: React.ReactNode;
  if (panel.tab === 'chat') {
    body = <CompanionChatTab snapshot={snapshot} page={page} />;
  } else if (!snapshot) {
    // Today needs the Companion snapshot; the Chat does not (§1.3).
    body = <p className="companion-status-msg" role="status">Today isn’t available right now.</p>;
  } else {
    body = <CompanionToday snapshot={snapshot} arrivals={arrivals} onOpenItem={onOpenItem} onOpenWork={onOpenWork} onAsk={onAsk} onOpenSettings={openCompanionSettings} />;
  }

  return (
    <motion.aside
      ref={rootRef}
      className="companion-panel"
      aria-label={name}
      data-companion-panel=""
      data-assistant-panel=""
      data-layout={narrow ? 'overlay' : 'docked'}
      initial={settled || !narrow ? false : PANEL_FROM}
      animate={narrow ? PANEL_IN : DOCKED_IN}
      exit={narrow ? PANEL_OUT : reduced ? DOCKED_GONE : undefined}
      inert={!present}
      aria-hidden={present ? undefined : true}
      // Under the open phone drawer nothing here takes a touch, as on the page beside it (TerminalShell's content column).
      style={narrow ? (covered ? { pointerEvents: 'none' } : undefined) : { '--companion-panel-width': `${width}px` } as React.CSSProperties}
      onKeyDown={onKeyDown}
    >
      {!narrow && (
        <button type="button" className="companion-panel__resize" aria-label={`Resize the ${name} panel`}
          title="Drag or click to resize · Double-click to reset" onPointerDown={startResize} onKeyDown={resizeByKey}
          onClick={edgeClicks.onClick} onDoubleClick={edgeClicks.onDoubleClick} />
      )}
      <div ref={surfaceRef} className="companion-panel__surface">
        <CompanionHeader snapshot={snapshot} tab={panel.tab} nodeId={nodeId} compact={narrow} onClose={closeCompanionPanel}
          onHistory={openHistory} onActivity={openActivity} todayRef={todayRef} moreRef={moreRef} />
        {historyOpen && (
          <div ref={blockRef} className="companion-history" data-escape-layer="" role="dialog" aria-label="History"
            onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeHistory(); } }}>
            <div className="companion-history__head">
              <span>History</span>
              <button ref={blockCloseRef} type="button" className="t-icon-btn t-rest-ink" aria-label="Close history" onClick={closeHistory}><CloseIcon size="sm" /></button>
            </div>
            <AssistantHistory visible onOpenAssistant={() => { closeHistory(); setCompanionPanelTab('chat'); }} />
          </div>
        )}
        {activityOpen && !historyOpen && (
          <div ref={blockRef} className="companion-history" data-escape-layer="" role="dialog" aria-label="Activity"
            onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeActivity(); } }}>
            <div className="companion-history__head">
              <span>Activity</span>
              <button ref={blockCloseRef} type="button" className="t-icon-btn t-rest-ink" aria-label="Close activity" onClick={closeActivity}><CloseIcon size="sm" /></button>
            </div>
            <CompanionActivity snapshot={snapshot} name={name} />
          </div>
        )}
        {stale && snapshot && <p className="companion-stale" role="status">Can’t reach {name} right now — this is what it last showed.</p>}
        {/* Over the page in a narrow window, a page something in the panel opens (View, a page link) closes it (F1a-review #6). */}
        <MetaChatRevealPageContext.Provider value={narrow ? closeCompanionPanel : null}>
          <div className="companion-body">{body}</div>
        </MetaChatRevealPageContext.Provider>
      </div>
    </motion.aside>
  );
}

/**
 * A page helper's draft (a database's or component's Ask, PagePane's Ask) in
 * any area opens the panel with it, the block as its target (§1.2, §1.3).
 */
function usePageHelperDrafts(): void {
  useEffect(() => {
    const onDraft = (event: Event) => {
      const request = (event as CustomEvent<PageHelperDraftRequest>).detail;
      if (!request) return;
      openCompanionPanel({
        draft: request.text,
        target: {
          pageId: request.pageId,
          workspaceId: request.workspaceId,
          backendConnectionId: request.backendConnectionId,
          ...(request.blockContext ? { blockId: request.blockContext.blockId, title: request.blockContext.title, content: request.blockContext.content } : {}),
        },
      });
    };
    window.addEventListener(PAGE_HELPER_DRAFT_EVENT, onDraft);
    return () => window.removeEventListener(PAGE_HELPER_DRAFT_EVENT, onDraft);
  }, []);
}

/** After `count` frames: what a reveal set in motion (the workspace it switched to) has rendered. */
function nextFrames(count: number): Promise<void> {
  return new Promise((resolve) => {
    const step = (left: number) => (left <= 0 ? resolve() : requestAnimationFrame(() => step(left - 1)));
    step(count);
  });
}

/**
 * The one panel (DESIGN-v2 §1.1): shell-level, docked right of the page in
 * every area (a narrow window shows it over the page), non-modal, two tabs
 * (Chat | Today). Renders nothing while closed, and never when this backend
 * has no assistant. `page` (the shell's page) lets the Chat follow the screen
 * ("On screen: …"); without it the panel names the focused pane, if any.
 */
export function CompanionPanelHost({ narrow, page, covered = false, onShownChange }: {
  narrow: boolean;
  page?: PageId;
  covered?: boolean;
  /** Whether the panel is on screen, which `panel.open` is not during the first probe's grace. */
  onShownChange?: (shown: boolean) => void;
}) {
  const companion = useCompanion();
  const { availability, snapshot } = companion;
  // Off (Q29), the panel opens only from Pages' Ask and the links into its conversation (its button,
  // ⌘J and notices open nothing). Turning Michi off closes an open panel; one opened while off stays.
  const off = companionIsOff(companion);
  const onOff: 'unknown' | 'on' | 'off' = !snapshot || availability !== 'available' ? 'unknown' : off ? 'off' : 'on';
  const previousOnOff = useRef(onOff);
  const assistant = useCompanionAssistant();
  const panel = useCompanionPanel();
  // Until the backend first answers, the panel waits a moment before it shows: one without an
  // assistant answers 404 well within it, so the panel never flashes there (the ⌘J card's rule).
  const probing = panel.open && !assistant.info && (assistant.status === 'idle' || assistant.status === 'loading');
  const [probeShown, setProbeShown] = useState(false);
  useEffect(() => {
    if (!probing) { setProbeShown(false); return undefined; }
    const timer = window.setTimeout(() => setProbeShown(true), FIRST_PROBE_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, [probing]);
  const shown = panel.open && assistant.status !== 'unsupported' && (!probing || probeShown);
  // Before paint, so the page under the phone panel is inert in the frame it shows.
  useLayoutEffect(() => {
    if (!shown) return undefined;
    onShownChange?.(true);
    return () => onShownChange?.(false);
  }, [shown, onShownChange]);
  // Open when the window loaded (the open state outlives a reload): the panel shows settled once the
  // backend answers, as restored content does. Any open after a close rises in.
  const openAtLoad = useRef(panel.open);
  useEffect(() => { if (!panel.open) openAtLoad.current = false; }, [panel.open]);
  useEffect(() => {
    const turnedOff = previousOnOff.current === 'on' && onOff === 'off';
    previousOnOff.current = onOff;
    if (turnedOff && getCompanionPanelState().open) closeCompanionPanel();
  }, [onOff]);
  usePageHelperDrafts();

  // A block target is about the screen it was set on: another area or Pages view lets it go (F1a-review #9).
  const spaces = useCompanionSpacesScreen();
  const screenKey = companionScreenKey(page, spaces);
  useEffect(() => { noteCompanionScreen(screenKey); }, [screenKey]);

  useEffect(() => {
    if (panel.open) void loadCompanionAssistant();
  }, [panel.open]);

  useEffect(() => {
    if (shown) void loadCompanion();
  }, [shown]);

  useEffect(() => {
    setCompanionPanelVisible(shown && availability !== 'unavailable');
    return () => setCompanionPanelVisible(false);
  }, [shown, availability]);

  // On screen or back in focus: the backend notes the view ("Since you left", unread).
  const available = availability === 'available' && !!snapshot;
  useEffect(() => {
    if (!shown || !available) return undefined;
    noteCompanionViewed();
    const onFocus = () => noteCompanionViewed();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [shown, available]);

  return (
    <AnimatePresence initial={false}>
      {shown && <CompanionPanel key="companion" narrow={narrow} page={page} covered={covered} settled={openAtLoad.current} />}
    </AnimatePresence>
  );
}
