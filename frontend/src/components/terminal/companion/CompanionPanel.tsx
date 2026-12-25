import { useFadeOnShow } from '../useFadeOnShow';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, usePresence, type TargetAndTransition } from 'motion/react';
import { ChevronRightIcon, CloseIcon, MoreIcon } from '../icons';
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
  takeCompanionPanelFocus,
  useCompanionPanel,
} from '../../../state/companion/companionPanel';
import { useCompanionName } from '../../../state/companion/companionName';
import { preemptCompanionTurn } from '../../../state/companion/companionPresence';
import { companionScreenKey, useCompanionSpacesScreen } from '../../../state/companion/companionScreen';
import { ActionMenu } from '../../ui/ActionMenu';
import { ensureCompanionTurnSource } from '../../../state/companion/companionTurnSource';
import { DUR, EASE } from '../../../motion/tokens';
import { PANE_DOCK_EVENT, paneEntrance } from '../paneMotion';
import { companionWaitingItems } from '../../../state/companion/companionToday';
import { MetaChatRevealPageContext } from '../spaces/metaChat/metaChatRevealPage';
import { PAGE_HELPER_DRAFT_EVENT, type PageHelperDraftRequest } from '../../../state/pages/pageHelperDraft';
import { AssistantApiError, resetAssistant } from '../../../services/api/assistant';
import type { CompanionSnapshot } from '../../../services/api/companion';
import { AssistantHistory } from '../spaces/AssistantHistory';
import { CompanionActivity } from './CompanionActivity';
import { CompanionChatTab } from './CompanionChatTab';
import { CompanionToday } from './CompanionToday';
import { CompanionFace, type CompanionFaceState } from './CompanionGlyph';
import { openCompanionSettings, useOpenCompanionTarget } from './companionTargets';
import { useOpenCompanionItem } from './useOpenCompanionItem';
import { needYou } from '../../../lib/needYou';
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
 * Docked, the panel is a track beside the page and opens and closes as a
 * pane does (TR-20, TR-25; owner, 2026-12-08): it takes its place, and the
 * page its new width, in the opening frame (PANE_DOCK_EVENT) while what is
 * in it fades in (paneEntrance). Closing, it is out of the row in the commit
 * that closes it, and the page has the room in that frame. Reduced motion
 * keeps the fade, as for panes.
 */
/** Its frame stands at rest: a window widened as the panel rose over the page lands it at once. */
const DOCKED_AT_REST: TargetAndTransition = { y: 0, opacity: 1, transition: { duration: 0 } };

/** The topbar's room over the docked panel (Topbar), where the header's row stands. */
function findCaptionHost(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.terminal-topbar [data-companion-caption-host]');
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
    scheduleCompanionRefresh();
    openCompanionPanel({ tab: 'chat', focusComposer: true });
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

/** The face's state for a status line's tone; with no line yet it is off. */
const FACE_STATE: Record<string, CompanionFaceState> = { ok: 'idle', working: 'working', warn: 'failed', off: 'off' };

function CompanionHeader({ snapshot, tab, nodeId, compact, captionHost, onClose, onHistory, onActivity, chatRef, todayRef, moreRef }: {
  snapshot: CompanionSnapshot | null;
  tab: CompanionTab;
  nodeId: string | null;
  compact: boolean;
  /** Docked under the topbar: where the header's row stands, over the panel's column (Topbar). */
  captionHost: HTMLElement | null;
  onClose(): void;
  onHistory(): void;
  onActivity(): void;
  /** The tabs, where ⌘J and ⇧⌘J put focus. */
  chatRef: React.RefObject<HTMLButtonElement | null>;
  todayRef: React.RefObject<HTMLButtonElement | null>;
  /** The More button, where History and Activity give focus back. */
  moreRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const clock = useMinuteClock(true);
  const name = useCompanionName();
  // One status line for the panel, the Topbar and the tray (DESIGN-v2 §3.8, §5.1): "Checking in… ·
  // Stop" for a check-in, "Saying hello…" without Stop for the welcome (F4), "Taking a first look…".
  const line = snapshot ? companionStatusLine(snapshot, clock) : null;
  // The same items Today's header counts (companionToday.ts), seen or not, so the tab never says a
  // different number: what was looked at and not yet dealt with still shows from the Chat (owner 2026-12-23).
  const waiting = useMemo(() => (snapshot ? companionWaitingItems(snapshot.items, clock) : []), [snapshot, clock]);
  const needsYou = waiting.length;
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
  // Today's ⟳ already says when it last checked (CompanionRefreshButton), so there the header keeps to the state.
  const [said, checked] = line ? statusParts(line.text) : ['', null];
  const clause = tab === 'today' ? null : checked;
  // A source Michi can't check opens Today, where its health line says why and offers Try again.
  const words = line?.opensToday && tab !== 'today'
    ? (
      <button type="button" className="companion-link-btn companion-head__go" onClick={() => setCompanionPanelTab('today')}>
        {said}<ChevronRightIcon size="sm" aria-hidden="true" />
      </button>
    )
    : said;
  // Watching as usual shows no words (UX-ST-01): the face says it, and a screen reader still hears the state.
  const quiet = line && (
    <span className="sr-only"><span role="status">{said}</span>{clause && ` · ${clause}`}</span>
  );
  const status = line && (line.tone === 'ok' ? quiet : (
    <span className="companion-head__status" data-tone={line.tone} title={line.text}>
      <span role="status">{words}</span>
      {clause && ` · ${clause}`}
      {line.stoppable && (
        <>
          <span aria-hidden="true"> · </span>
          <button type="button" className="companion-link-btn" onClick={() => preemptCompanionTurn()}>Stop</button>
        </>
      )}
    </span>
  ));
  // ← and → select the other tab, Home and End the ends, and the focus goes with it (ST-20).
  const onTabKeyDown = (event: React.KeyboardEvent, from: CompanionTab) => {
    const next = tabStripKeyTarget(event, COMPANION_TABS.indexOf(from), COMPANION_TABS.length);
    if (next === null) return;
    event.preventDefault();
    setCompanionPanelTab(COMPANION_TABS[next]);
    (COMPANION_TABS[next] === 'chat' ? chatRef : todayRef).current?.focus();
  };
  // No underline: the selected tab is the text colour, a step heavier; its label keeps the heavier
  // width whichever is selected (companion.css), so nothing shifts.
  const tabButton = (id: CompanionTab, label: string, count: number, counted: string, ref: React.RefObject<HTMLButtonElement | null>) => (
    <button ref={ref} type="button" role="tab" className="companion-tab" aria-selected={tab === id} tabIndex={tab === id ? 0 : -1}
      onClick={() => setCompanionPanelTab(id)} onKeyDown={(event) => onTabKeyDown(event, id)}>
      <span className="companion-tab__label" data-label={label}>{label}</span>
      {count > 0 && <span className="companion-tab__count" aria-label={counted}>{count}</span>}
    </button>
  );
  const tabs = (
    <div className="companion-tabs" role="tablist" aria-label={`${name} views`}>
      {tabButton('chat', 'Chat', unread, `${unread} new`, chatRef)}
      {tabButton('today', 'Today', needsYou, `${needsYou} ${needYou(needsYou)}`, todayRef)}
    </div>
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
  // One row in every layout (owner 2026-12-23, mocks/michi-k #p2): the face, the name, the tabs,
  // the status's words when it has any, then ⋯ and ×. When the row is short of room the words give
  // way first, then the name; the tabs never do. A phone puts the words on a line of their own
  // under the name instead (companion.css).
  // A phone keeps its words for what asks for something or says Michi is off (owner 2026-12-09): a
  // check-in's Stop, Auth expired, a source it can't check, Off. While it only works, the face's
  // eyes say so and a screen reader hears the state.
  const notable = !!line && (!!line.stoppable || line.tone === 'warn' || line.tone === 'off');
  const row = (
    <div className="companion-head__row">
      <CompanionFace state={FACE_STATE[line?.tone ?? 'off']} />
      <span className="companion-head__name" title={name}>{name}</span>
      {tabs}
      {compact && !notable ? quiet : status}
      <span className="companion-head__actions">{actions}</span>
    </div>
  );
  // Docked, the row takes the topbar's room over the panel, so the panel starts at its body. It is
  // still the panel's: focus and the pointer in it count as in the panel (data-companion-caption).
  if (captionHost && !compact) return createPortal(<header className="companion-head companion-caption" data-companion-caption="">{row}</header>, captionHost);
  return <header className="companion-head" data-compact={compact ? '' : undefined}>{row}</header>;
}

function CompanionPanel({ narrow, page, covered, settled }: {
  narrow: boolean;
  page?: PageId;
  covered: boolean;
  /** Open since the window loaded: it shows in place, without rising or fading in. */
  settled: boolean;
}) {
  // Over the page, leaving it is a ghost: inert, hidden from assistive technology and out of Back.
  const [present, safeToRemove] = usePresence();
  // Docked, it has no exit: closed, it renders nothing, so it is out of the row in that commit.
  const gone = !present && !narrow;
  const removeRef = useRef(safeToRemove);
  useLayoutEffect(() => { removeRef.current = safeToRemove; });
  const { snapshot, stale, arrivals } = useCompanion();
  const noteFade = useFadeOnShow(stale && !!snapshot);
  const assistant = useCompanionAssistant();
  const panel = useCompanionPanel();
  const name = useCompanionName();
  const rootRef = useRef<HTMLElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const chatRef = useRef<HTMLButtonElement>(null);
  const todayRef = useRef<HTMLButtonElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  // Found as it mounts, so the caption is in the topbar in its first frame.
  // The shell's topbar stays mounted, and its host with it.
  const [captionHost] = useState(findCaptionHost);
  const [width, setWidth] = useState(readWidth);
  // Over the page, the motion exit says when the panel has gone; a docked one has gone already.
  // After the commit, once what it held has left AnimatePresence's count of what is still leaving.
  useEffect(() => { if (!present) removeRef.current?.(); }, [present]);
  // Docked, what is in it fades in as it opens, as a new pane's content does. Its frame and its
  // header in the topbar are there whole in the first frame.
  const fades = useRef(!settled && !narrow);
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!fades.current || !surface || typeof surface.animate !== 'function') return undefined;
    const { frames, duration, easing } = paneEntrance();
    const fade = surface.animate(frames, { duration, easing });
    return () => fade.cancel();
  }, [gone]);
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
    // The topbar's icons stand left of the panel's column (Topbar), which is the header's alone.
    const sync = () => {
      topbar.style.setProperty('--companion-dock-width', `${root.getBoundingClientRect().width}px`);
    };
    sync();
    // The pane strips take their new widths in this commit, not a frame later.
    window.dispatchEvent(new Event(PANE_DOCK_EVENT));
    const observer = new ResizeObserver(sync);
    observer.observe(root);
    return () => {
      observer.disconnect();
      topbar.style.removeProperty('--companion-dock-width');
      // Closed, it is already out of the row: the strips take its room in the same commit.
      window.dispatchEvent(new Event(PANE_DOCK_EVENT));
    };
  }, [narrow, gone]);

  // ⌘J and ⇧⌘J land in the panel on its tab, not in the composer (§1.2, owner 2026-12-20), once per chord:
  // the panel opened again with the Michi button leaves focus where it is.
  useEffect(() => {
    if (takeCompanionPanelFocus(panel.panelFocusSeq)) (panel.tab === 'today' ? todayRef : chatRef).current?.focus({ preventScroll: true });
  }, [panel.panelFocusSeq, panel.tab]);

  // A row's click and the line over an open item (CompanionTodayLine) open an item the same way.
  const onOpenItem = useOpenCompanionItem(narrow);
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

  if (gone) return null;
  return (
    <motion.aside
      ref={rootRef}
      className={narrow ? 'companion-panel' : 'companion-panel ui-raised-grounds'}
      aria-label={name}
      data-companion-panel=""
      data-assistant-panel=""
      data-layout={narrow ? 'overlay' : 'docked'}
      initial={settled || !narrow ? false : PANEL_FROM}
      animate={narrow ? PANEL_IN : DOCKED_AT_REST}
      exit={narrow ? PANEL_OUT : undefined}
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
        <CompanionHeader snapshot={snapshot} tab={panel.tab} nodeId={nodeId} compact={narrow}
          captionHost={narrow ? null : captionHost} onClose={closeCompanionPanel}
          onHistory={openHistory} onActivity={openActivity} chatRef={chatRef} todayRef={todayRef} moreRef={moreRef} />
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
        {stale && snapshot && <p data-fade-in={noteFade} className="companion-stale" role="status">Can’t reach {name} right now — this is what it last showed.</p>}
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
  // backend answers, as restored content does. Any open after a close rises in over the page, or fades in docked.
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

  // Chat on screen or back in focus: the backend notes the view ("Since you left", unread).
  const available = availability === 'available' && !!snapshot;
  useEffect(() => {
    if (!shown || !available || panel.tab !== 'chat') return undefined;
    noteCompanionViewed();
    const onFocus = () => noteCompanionViewed();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [shown, available, panel.tab]);

  return (
    <AnimatePresence initial={false}>
      {shown && <CompanionPanel key="companion" narrow={narrow} page={page} covered={covered} settled={openAtLoad.current} />}
    </AnimatePresence>
  );
}
