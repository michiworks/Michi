import { SkeletonList } from '../ui/Loading';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, type MotionValue } from 'motion/react';
import { SidebarContentPrefsProvider, usePrefs } from '../../state/prefs';
import { DUR, EASE, TRANSITION } from '../../motion/tokens';
import { PROFILE_PAGE_ENABLED } from '../../state/featureFlags';
import { Row } from './primitives';
import WorkspaceTree from './WorkspaceTree';
import ActivityView from './ActivityView';
import TreeSelectionBar from './TreeSelectionBar';
import ResizeHandle from '../ResizeHandle';
import { useOverlayFocus } from '../ui/useOverlayFocus';
import { sidebarRowGeom, rowPadding, spinePadding, WORKSPACE_ICON_SIZE, WORKSPACE_ICON_GAP, type RowGeom } from './sidebarRowStyle';
import './sidebar.css';
import { UserIcon } from './icons';
import {
  SidebarConnectionChip,
  SidebarViewPanel,
  SidebarViewTabs,
  useSidebarViewTabsId,
} from './sidebar/SidebarChrome';
import { SidebarTitleTip } from './sidebar/SidebarTitleTip';
import type { PageId } from '../../state/commands';
import { AREA_RAIL_WIDTH } from './rail/AreaRail';
import { PhoneDrawerCloseContext } from './sidebar/phoneDrawer';

// Rail + sidebar must cover the Topbar Zone 1 button cluster so drag-resizing
// can't push the left chrome narrower than its header icons (Topbar.tsx
// zone1WidthFor: 250px for its five buttons). 280px held the old six-button
// cluster.
const MIN_SIDEBAR_WIDTH = 280 - AREA_RAIL_WIDTH;
const MAX_SIDEBAR_WIDTH = 400;
const DEFAULT_SIDEBAR_WIDTH = 252;
const OVERLAY_WIDTH = 'min(85vw, 340px)';

/** The Topbar's Zone 1 width: the area rail plus the sidebar. */
function setRootSidebarWidth(sidebarWidth: number) {
  document.documentElement.style.setProperty('--term-sidebar-width', `${sidebarWidth + AREA_RAIL_WIDTH}px`);
}

/** OVERLAY_WIDTH in px, for a drag that starts before the drawer is on screen. */
export function narrowOverlayWidth(): number {
  return Math.min(window.innerWidth * 0.85, 340);
}

/**
 * A swipe moving the phone drawer: while `active`, the drawer and its scrim
 * sit where these values put them (the finger), not where their own
 * animation would. The values drive both at all times.
 */
interface NarrowOverlayDrag {
  x: MotionValue<number | string>;
  scrim: MotionValue<number>;
  active: boolean;
}

/** Fallback settle if the width transitionend never fires (reduced motion,
 *  an interrupted transition, or a browser that skips the event). The
 *  authoritative clock is the transition itself (`--t-enter`, 180ms). */
const SIDEBAR_SETTLE_FALLBACK_MS = 260;
/** The phone drawer slides back out a little faster than it came in; the scrim
 *  clears just before the panel is gone. */
const OVERLAY_PANEL_EXIT = TRANSITION.collapse;
const OVERLAY_SCRIM_EXIT = { duration: DUR.scrimExit, ease: EASE.out };
/** A choice inside the drawer hides it at once (choseInDrawerRef). */
const OVERLAY_GONE = { duration: 0 };
/** Parks a closed drawer if its slide never reports its end. */
const OVERLAY_PARK_FALLBACK_MS = 400;

/** Sidebar row density → the `--sb-*` CSS vars consumed by WorkspaceRow /
 *  ThreadRow / BranchRow / merge rows / BottomNav. `compact` reproduces the
 *  historical hardcoded values, so those live on as the var fallbacks too.
 *  `convPy`: the desktop's conversation rows (a thread, Recent's Scheduled
 *  job; conversationRowBlock) where they differ from `rowPy`: that much above
 *  the line, 1px more below it, no margin between rows. Comfortable (owner
 *  2026-12-23): 6 + 21px line (14px at line-height 1.5) + 7 = 34px top to top,
 *  where `rowPy` gives 7 + 21 + 8 + 1px margin = 37. The area sidebars' rows
 *  and the phone drawer keep `rowPy`. */
const SIDEBAR_DENSITY: Record<
  'compact' | 'comfortable' | 'airy',
  { fs: string; rowPy: number; wsGap: number; tsFs: string; navPy: number; convPy?: number }
> = {
  compact: { fs: 'var(--fs-xl)', rowPy: 4, wsGap: 6, tsFs: 'var(--fs-sm)', navPy: 6 },
  comfortable: { fs: 'var(--fs-xl)', rowPy: 7, wsGap: 10, tsFs: 'var(--fs-sm)', navPy: 7, convPy: 6 },
  airy: { fs: 'var(--fs-xl)', rowPy: 8, wsGap: 14, tsFs: 'var(--fs-md)', navPy: 8 },
};

export default function TerminalSidebar({
  activePage,
  workspaceReady = true,
  onNav,
  onOpenPalette,
  onNewThread,
  areaContent,
  narrowMode = false,
  narrowOverlayOpen = false,
  onCloseOverlay,
  overlayHeader,
  overlayDrag,
  onOverlayChoice,
  onOverlaySettled,
  onOverlayLeave,
}: {
  activePage: PageId;
  workspaceReady?: boolean;
  onNav: (p: PageId) => void;
  /** The narrow drawer's Search button (⌘K), placed beside the view tabs. Wide windows keep it in the Topbar. */
  onOpenPalette?: () => void;
  onNewThread?: () => void;
  /** Sidebar body for the Spaces, Scheduled and Settings areas; the conversation tree when omitted. */
  areaContent?: React.ReactNode;
  narrowMode?: boolean;
  narrowOverlayOpen?: boolean;
  onCloseOverlay?: () => void;
  /** First row of the narrow overlay; narrow windows have no area rail. */
  overlayHeader?: React.ReactNode;
  overlayDrag?: NarrowOverlayDrag;
  /** A click or Enter/Space inside the phone drawer: what it opens is a root (TerminalShell). */
  onOverlayChoice?: () => void;
  /** The phone drawer finished sliding in (true) or out (false), or was hidden at once (false). */
  onOverlaySettled?: (open: boolean) => void;
  /** A choice in the phone drawer opens its target only after closing it: close the drawer and what lies over the page. */
  onOverlayLeave?: () => void;
}) {
  const { prefs, setPref } = usePrefs();
  const asideRef = useRef<HTMLElement>(null);
  const [isResizing, setIsResizing] = useState(false);
  // The shell passes fresh handlers on every render; the rows hold stable ones
  // so the memoised contents below are not rebuilt by a render that changed nothing.
  const openPaletteRef = useRef(onOpenPalette);
  openPaletteRef.current = onOpenPalette;
  const closeOverlayRef = useRef(onCloseOverlay);
  closeOverlayRef.current = onCloseOverlay;
  const hasPalette = !!onOpenPalette;
  // Only the drawer shows this Search, and it closes itself first. Its New
  // thread does too. The desktop's + stands in the same row whenever the list
  // is drawn; collapsed, the sidebar hides it (sidebar.css) and the top bar
  // shows its own (newThreadInViewTabs). Collapsing does not rebuild contents.
  const openPalette = useCallback(() => { closeOverlayRef.current?.(); openPaletteRef.current?.(); }, []);
  const startThread = useCallback(() => { closeOverlayRef.current?.(); onNewThread?.(); }, [onNewThread]);
  const overlayLeaveRef = useRef(onOverlayLeave);
  overlayLeaveRef.current = onOverlayLeave;
  const closeOverlayForChoice = useCallback(() => { (overlayLeaveRef.current ?? closeOverlayRef.current)?.(); }, []);
  const contents = useMemo(
    () => <>
      {areaContent ?? (
        <SidebarContents
          activePage={activePage}
          workspaceReady={workspaceReady}
          onNav={onNav}
          phoneDrawer={narrowMode}
          onOpenPalette={narrowMode && hasPalette ? openPalette : undefined}
          onNewThread={narrowMode ? (hasPalette && onNewThread ? startThread : undefined) : onNewThread}
        />
      )}
      <SidebarConnectionChip />
    </>,
    [areaContent, activePage, workspaceReady, onNav, narrowMode, hasPalette, openPalette, onNewThread, startThread],
  );

  // A drag keeps its width here and saves it to prefs once, on release: a pref
  // write re-renders every prefs consumer (the chat store, every sidebar row),
  // which is far too much work for every frame of a drag.
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const dragWidthRef = useRef<number | null>(null);
  // Clamp persisted width to current MIN so legacy narrower values auto-correct.
  const effectiveWidth = dragWidth ?? Math.max(prefs.terminalSidebarWidth, MIN_SIDEBAR_WIDTH);
  useEffect(() => {
    // During a drag the width goes to the Topbar's spacer alone (onResize): a
    // custom property set on the root restyles the whole document.
    if (dragWidth != null) return;
    // The Topbar's Zone 1 spans the area rail and the sidebar.
    setRootSidebarWidth(effectiveWidth);
    // Persist the correction so we don't recompute every render.
    if (prefs.terminalSidebarWidth < MIN_SIDEBAR_WIDTH) {
      setPref('terminalSidebarWidth', MIN_SIDEBAR_WIDTH);
    }
  }, [dragWidth, effectiveWidth, prefs.terminalSidebarWidth, setPref]);

  // Broadcast the width animation window so panes can pause ResizeObserver
  // reflows. The width transition itself is the clock; a fallback timer only
  // covers a skipped transitionend. Skip the very first render so mount does
  // not look like a toggle.
  const firstRunRef = useRef(true);
  useEffect(() => {
    if (firstRunRef.current) { firstRunRef.current = false; return; }
    if (narrowMode) return; // the overlay slides over the panes; they don't reflow
    const el = asideRef.current;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      window.dispatchEvent(
        new CustomEvent('michi:sidebar-animating', { detail: { animating: false } }),
      );
    };
    window.dispatchEvent(
      new CustomEvent('michi:sidebar-animating', { detail: { animating: true } }),
    );
    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.target === el && event.propertyName === 'width') finish();
    };
    el?.addEventListener('transitionend', onTransitionEnd);
    const fallback = window.setTimeout(finish, SIDEBAR_SETTLE_FALLBACK_MS);
    return () => {
      el?.removeEventListener('transitionend', onTransitionEnd);
      window.clearTimeout(fallback);
    };
  }, [prefs.sidebarCollapsed, narrowMode]);

  // A destination chosen inside the phone drawer (a thread, a page, an area)
  // closes it at once: what it opens takes the screen, and a drawer sliding
  // out over it would leave a second copy of the list for the length of the
  // slide. Dismissing it (scrim, Esc, swipe, the ≡ button) slides it out.
  // The shell closes the drawer within the choosing click or key, so a mark
  // that lasts until the next task covers exactly that close.
  const choseInDrawerRef = useRef(false);
  const onOverlayChoiceRef = useRef(onOverlayChoice);
  onOverlayChoiceRef.current = onOverlayChoice;
  const noteChoice = useCallback(() => {
    choseInDrawerRef.current = true;
    onOverlayChoiceRef.current?.();
    window.setTimeout(() => { choseInDrawerRef.current = false; }, 0);
  }, []);
  const noteKeyChoice = useCallback((event: React.KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') noteChoice();
  }, [noteChoice]);

  // In narrow mode the sidebar is an overlay drawer, or nothing at all while it
  // is closed: no sliver, no hit target. The Topbar's ≡ button drives
  // narrowOverlayOpen; closing slides the drawer out (NarrowSidebarOverlay).
  const overlayMode = narrowMode;
  // Wide mode + collapsed: keep mounted at width 0 so the open/close transition
  // can actually play. Suppress border + interactivity while collapsed so it
  // behaves like the previous unmounted state visually.
  const collapsed = !narrowMode && prefs.sidebarCollapsed;

  // The phone drawer mounts on its first open and then stays: opening it
  // again slides in the list that is already laid out, instead of building
  // the whole tree (and restyling it) in the frame the slide starts.
  const [overlayKept, setOverlayKept] = useState(false);
  if (overlayMode && narrowOverlayOpen && !overlayKept) setOverlayKept(true);
  if (!overlayMode && overlayKept) setOverlayKept(false);

  const d = SIDEBAR_DENSITY[prefs.sidebarDensity];
  const geom = sidebarRowGeom();
  const densityVars = {
    '--sb-fs': d.fs,
    '--sb-row-py': `${d.rowPy}px`,
    ...(!narrowMode && d.convPy !== undefined
      ? { '--sb-conv-py': `${d.convPy}px`, '--sb-conv-pb': `${d.convPy + 1}px`, '--sb-conv-my': '0px' }
      : {}),
    '--sb-ws-gap': `${d.wsGap}px`,
    '--sb-ts-fs': d.tsFs,
    '--sb-nav-py': `${d.navPy}px`,
    // Area sidebars use the same text/icon columns and density as Chat.
    '--sb-icon-size': `${WORKSPACE_ICON_SIZE}px`,
    '--sb-icon-gap': `${WORKSPACE_ICON_GAP}px`,
    // From the list's inset to the spine: a row whose box bleeds (rail.css
    // .area-side__row) adds --sb-bleed-left, so its content stays on the spine.
    '--sb-area-left': geom.isCard ? spinePadding(geom, geom.titleX) : `calc(6px + var(--sb-inset))`,
    '--sb-area-right': geom.isCard ? rowPadding(geom).paddingRight : `calc(10px + var(--sb-inset))`,
    '--sb-row-pb': geom.isCard ? 'calc(var(--sb-row-py) + 1px)' : 'var(--sb-row-py)',
    '--sb-indent-step': `${geom.indentStep}px`,
    '--sb-workspace-weight': 600,
    '--sb-nav-left': geom.isCard ? spinePadding(geom, geom.titleX) : 'calc(12px + var(--sb-inset))',
    '--sb-nav-right': geom.isCard ? rowPadding(geom).paddingRight : 'calc(12px + var(--sb-inset))',
    '--sb-nav-gap': geom.isCard ? '9px' : '11px',
    '--sb-nav-weight': 400,
    '--sb-section-padding': geom.isCard
      ? `0 ${spinePadding(geom, geom.rightGap)} 5px ${spinePadding(geom, geom.titleX)}`
      : 'var(--sb-row-py, 5px) 10px var(--sb-row-py, 4px) 6px',
    '--sb-section-top': geom.isCard ? '18px' : '8px',
    // Where a section label's text starts and ends, measured from the
    // sidebar's own edges: the sidebar's first row and view tabs sit outside
    // the list's inset container and line up on these.
    '--sb-spine-left': geom.isCard ? `${geom.titleX}px` : 'calc(6px + var(--sb-inset))',
    '--sb-spine-right': geom.isCard ? `${geom.rightGap}px` : 'calc(10px + var(--sb-inset))',
    // Horizontal gutter between sidebar content and its edges. Applied as
    // padding on the scrollable tree + bottom nav (below), so it stacks on
    // top of each row's own left/right padding. 0 = flush (original look).
    // Comes from `geom` so the card modes can pin their own value.
    '--sb-inset': `${geom.inset}px`,
    // How far each row's box is pulled back OUT past that gutter, left and
    // right. `classic` cancels it entirely (full-bleed, so its left accent bar
    // hugs the true edge); the phone drawer keeps rows inside the gutter; the
    // desktop's rows reach 6px out on the left (sidebarRowStyle). index.css's
    // `.terminal-sidebar .t-row-hover` negative margins read these, NOT
    // --sb-inset — that's what makes one rule serve every look.
    '--sb-bleed-left': `${geom.bleedLeft}px`,
    '--sb-bleed-right': `${geom.bleedRight}px`,
    '--sb-radius': geom.radius > 0 ? 'var(--ui-radius)' : '0px',
  } as React.CSSProperties;

  const asideStyle: React.CSSProperties = {
    ...densityVars,
    // A phone drawer is a share of the screen, not the desktop column width.
    width: overlayMode ? OVERLAY_WIDTH : (collapsed ? 0 : effectiveWidth),
    flexShrink: 0,
    background: 'var(--term-sidebar-body-bg, var(--term-sidebar-bg, var(--term-surface)))',
    border: 'var(--term-sidebar-outline, none)',
    borderRight: overlayMode
      ? '1px solid var(--term-line)'
      : 'var(--term-sidebar-edge, 1px solid color-mix(in srgb, var(--term-line) 50%, transparent))',
    borderRadius: 'var(--term-sidebar-radius, 0px)',
    display: 'flex',
    flexDirection: 'column',
    fontFamily: 'var(--ui-font)',
    color: 'var(--term-fg)',
    position: overlayMode ? 'absolute' : 'relative',
    left: overlayMode ? 0 : undefined,
    top: overlayMode ? 0 : undefined,
    bottom: overlayMode ? 0 : undefined,
    // z-index 1 in non-overlay mode lifts the sidebar (and its right-edge
    // box-shadow) above sibling pane content, which otherwise paints its
    // own surface bg over the 8px shadow extension and hides the glow.
    zIndex: overlayMode ? 'var(--z-sidebar-overlay)' : 'var(--z-raised)',
    boxShadow: overlayMode
      ? '4px 0 24px rgba(0,0,0,0.18)'
      : 'var(--term-sidebar-shadow, 2px 0 6px rgba(0,0,0,0.025))',
    // Clip the box-shadow's upward feather (top: 0) so it doesn't bleed
    // into the Topbar Zone 1 spacer above and create a visible horizontal
    // joint. Right/bottom are extended past the element so the right glow
    // and bottom feather still render. Overlay mode keeps its own halo.
    clipPath: overlayMode ? undefined : 'inset(0 -8px -8px 0)',
    height: '100%',
    userSelect: 'none',
    WebkitUserSelect: 'none',
    overflow: 'hidden',
    // The overlay's slide is NarrowSidebarOverlay's (motion), not a CSS one.
    transition: overlayMode || isResizing
      ? 'none'
      : collapsed
        ? 'width var(--t-enter) cubic-bezier(.4,0,1,1)'
        : 'width var(--t-enter) cubic-bezier(0,0,.2,1)',
  };
  const body = (
    <div
      className="terminal-sidebar-content"
      aria-hidden={collapsed || undefined}
      inert={collapsed}
      style={{
        // Only the shell changes width during a toggle; rows never squeeze.
        width: overlayMode ? '100%' : effectiveWidth,
        flex: '1 0 0',
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      {overlayMode && overlayHeader}
      <SidebarContentPrefsProvider>{contents}</SidebarContentPrefsProvider>
      <SidebarTitleTip sidebarRef={asideRef} />
    </div>
  );

  if (overlayMode) {
    if (!overlayKept) return null;
    return (
      <PhoneDrawerCloseContext.Provider value={closeOverlayForChoice}>
        <NarrowSidebarOverlay
          open={narrowOverlayOpen}
          // Closed by a choice inside it: gone at once, with no exit (see choseInDrawerRef).
          gone={!narrowOverlayOpen && choseInDrawerRef.current}
          asideRef={asideRef}
          rowStyle={geom.style}
          style={asideStyle}
          handlers={{ onClickCapture: noteChoice, onKeyDownCapture: noteKeyChoice }}
          onClose={onCloseOverlay}
          onSettled={onOverlaySettled}
          drag={overlayDrag}
        >
          {body}
        </NarrowSidebarOverlay>
      </PhoneDrawerCloseContext.Provider>
    );
  }

  return (
    <aside
      ref={asideRef}
      className="terminal-sidebar"
      data-row-style={geom.style}
      data-collapsed={collapsed || undefined}
      style={asideStyle}
    >
      {body}
      {!collapsed && (
        <ResizeHandle
          paneRef={asideRef}
          label="Resize sidebar"
          min={MIN_SIDEBAR_WIDTH}
          max={() => MAX_SIDEBAR_WIDTH}
          onResize={(w) => {
            const next = Math.min(MAX_SIDEBAR_WIDTH, w);
            dragWidthRef.current = next;
            setDragWidth(next);
            window.dispatchEvent(
              new CustomEvent('michi:sidebar-resizing', {
                detail: { resizing: true, width: next + AREA_RAIL_WIDTH },
              }),
            );
          }}
          onReset={() => setPref('terminalSidebarWidth', DEFAULT_SIDEBAR_WIDTH)}
          onResizeStart={() => {
            setIsResizing(true);
            window.dispatchEvent(
              new CustomEvent('michi:sidebar-resizing', { detail: { resizing: true } }),
            );
          }}
          onResizeEnd={() => {
            // Same batch as clearing dragWidth, so the width never flashes back.
            // The root value is set first: the Topbar drops its own copy below.
            const final = dragWidthRef.current;
            if (final != null) {
              setRootSidebarWidth(final);
              setPref('terminalSidebarWidth', final);
            }
            dragWidthRef.current = null;
            setDragWidth(null);
            setIsResizing(false);
            window.dispatchEvent(
              new CustomEvent('michi:sidebar-resizing', { detail: { resizing: false } }),
            );
          }}
        />
      )}
    </aside>
  );
}

/** What a drag from `target` scrolls in the drawer: the nearest element that scrolls and has more than it shows. */
function drawerScroller(target: EventTarget | null, drawer: HTMLElement): HTMLElement | null {
  for (let el = target instanceof Element ? target : null; el && drawer.contains(el); el = el.parentElement) {
    if (!(el instanceof HTMLElement)) continue;
    const style = getComputedStyle(el);
    if ((/auto|scroll/.test(style.overflowY) && el.scrollHeight > el.clientHeight)
      || (/auto|scroll/.test(style.overflowX) && el.scrollWidth > el.clientWidth)) return el;
  }
  return null;
}

/** A touch on selected text, or on a rename field with a selection, is dragging the selection's handles. */
function adjustsSelection(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && selection.containsNode(target, true)) return true;
  return (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)
    && document.activeElement === target
    && (target.selectionStart ?? 0) < (target.selectionEnd ?? 0);
}

/**
 * The phone drawer and its scrim. Opening slides the panel in from the left
 * edge; a dismissal slides it back out while the scrim clears (a destination
 * chosen inside it hides it at once, TerminalSidebar). A drawer on its
 * way out is no longer a layer: it drops `data-escape-layer` (Esc routing,
 * escapeLayers.ts), leaves the accessibility tree, takes no taps, and
 * its scrim no longer closes anything. Reopening mid-exit turns it around.
 * Once out it is parked, not unmounted: `content-visibility: hidden` stops
 * rendering it and keeps its contents out of focus, find and hit testing,
 * and keeps their style and layout for the next open. Nothing on the way in
 * or out restyles its whole subtree (no inert or pointer-events on it):
 * those would cost a style pass over every row in the frame a slide starts.
 * It is modal (the shell makes the page inert): open, it holds the focus and
 * Tab; a dismissal gives the focus back to where it was, the ≡ that opened
 * it. A choice that opens another surface (Settings, a dialog) leaves the
 * focus there, so only focus left on the drawer or on <body> comes back.
 */
function NarrowSidebarOverlay({
  open,
  gone,
  asideRef,
  rowStyle,
  style,
  handlers,
  onClose,
  onSettled,
  drag,
  children,
}: {
  open: boolean;
  /** Closed by a choice inside it: hidden in this frame, with no slide. */
  gone: boolean;
  asideRef: React.RefObject<HTMLElement | null>;
  rowStyle: string;
  style: React.CSSProperties;
  handlers: Pick<React.HTMLAttributes<HTMLElement>, 'onClickCapture' | 'onKeyDownCapture'>;
  onClose?: () => void;
  onSettled?: (open: boolean) => void;
  drag?: NarrowOverlayDrag;
  children: React.ReactNode;
}) {
  const present = open;
  const dragging = !!drag?.active;
  // A drag moves the panel and the scrim through their motion values, and the
  // animate targets hold what they were before it. A target dropped from
  // animate slides back to `initial` (motion's removed-key fallback) on the
  // last slide's transition, pulling the drawer off the finger for as long.
  // Mounted by a drag (the first open an edge swipe), it rests closed.
  const [rest, setRest] = useState(() => ({ open: open && !dragging, gone }));
  if (!dragging && (rest.open !== open || rest.gone !== gone)) setRest({ open, gone });
  useOverlayFocus({ open: present, panelRef: asideRef, initialFocus: 'panel' });
  // Settled: in (open) or out and parked. Reported once per state; a slide
  // that never reports its end (a drag that left it in place, an interrupted
  // animation) settles on the fallback.
  const [parked, setParked] = useState(!open);
  if (open && parked) setParked(false);
  const hidden = !open && (parked || gone);
  const openRef = useRef(open);
  openRef.current = open;
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  const reportedRef = useRef<boolean | null>(null);
  const settle = useCallback(() => {
    const now = openRef.current;
    if (!now) setParked(true);
    if (reportedRef.current === now) return;
    reportedRef.current = now;
    onSettledRef.current?.(now);
  }, []);
  useEffect(() => {
    if (dragging) return undefined;
    const fallback = window.setTimeout(settle, OVERLAY_PARK_FALLBACK_MS);
    return () => window.clearTimeout(fallback);
  }, [open, dragging, settle]);
  // A drawer on its way out takes no taps (it is not inert: see above).
  const onClickCapture = useCallback((event: React.MouseEvent<HTMLElement>) => {
    if (!openRef.current) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    handlers.onClickCapture?.(event);
  }, [handlers]);
  // A drag in the drawer layer scrolls only a drawer list with more than it
  // shows. One anywhere else (the scrim, the area tabs, the bottom rows, a
  // list too short to scroll) is cancelled, so nothing behind it moves; iOS
  // would otherwise scroll what is under the drawer. React Aria's
  // usePreventScroll uses the same rule. Native and non-passive: React's
  // touch listeners are passive and cannot cancel a scroll. The shell's
  // swipe-to-close listens on window and still sees every move.
  const scrimRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const scrim = scrimRef.current;
    const aside = asideRef.current;
    if (!scrim || !aside) return;
    let scroller: HTMLElement | null = null;
    let keepMove = false;
    const onStart = (event: TouchEvent) => {
      scroller = drawerScroller(event.target, aside);
      keepMove = adjustsSelection(event.target);
    };
    const onMove = (event: TouchEvent) => {
      if (keepMove || event.touches.length > 1 || !event.cancelable) return; // pinch zoom stays
      // overscroll-behavior does not hold a list that does not overflow
      // (https://bugs.webkit.org/show_bug.cgi?id=243452), so check again here.
      if (!scroller || (scroller.scrollHeight <= scroller.clientHeight && scroller.scrollWidth <= scroller.clientWidth)) {
        event.preventDefault();
      }
    };
    const options = { passive: false } as const;
    for (const layer of [scrim, aside]) {
      layer.addEventListener('touchstart', onStart, options);
      layer.addEventListener('touchmove', onMove, options);
    }
    return () => {
      for (const layer of [scrim, aside]) {
        layer.removeEventListener('touchstart', onStart);
        layer.removeEventListener('touchmove', onMove);
      }
    };
  }, [asideRef]);
  return (
    <>
      <motion.div
        ref={scrimRef}
        // Without its default the press keeps the focus the close hands back.
        onMouseDown={present ? (event) => { event.preventDefault(); onClose?.(); } : undefined}
        initial={{ opacity: 0 }}
        animate={rest.open
          ? { opacity: 1, transition: TRANSITION.enter }
          : { opacity: 0, transition: rest.gone ? OVERLAY_GONE : OVERLAY_SCRIM_EXIT }}
        style={{
          position: 'absolute',
          inset: 0,
          background: 'var(--scrim-drawer)',
          zIndex: 'var(--z-sidebar-scrim)',
          pointerEvents: present ? undefined : 'none',
          visibility: hidden ? 'hidden' : undefined,
          opacity: drag?.scrim,
        }}
      />
      <motion.aside
        ref={asideRef}
        className="terminal-sidebar"
        data-row-style={rowStyle}
        // The narrow overlay closes on any Esc: a layer under the ⌘J panel
        // ("shell"), which its Esc yields to when the page has focus.
        data-escape-layer={present ? 'shell' : undefined}
        data-parked={hidden || undefined}
        aria-hidden={present ? undefined : true}
        tabIndex={-1}
        initial={{ x: '-100%' }}
        animate={rest.open
          ? { x: 0, transition: TRANSITION.enter }
          : { x: '-100%', transition: rest.gone ? OVERLAY_GONE : OVERLAY_PANEL_EXIT }}
        onAnimationComplete={settle}
        style={{
          ...style,
          // Parked: its contents are not rendered, and the box itself paints
          // nothing. Its width is a share of the screen, so it can end on half
          // a pixel (331.5px at 390 wide); the box then reaches the screen's
          // first column, where its border, fill and shadow drew a line.
          // Opacity is not inherited, so this restyles no row (see above).
          contentVisibility: hidden ? 'hidden' : undefined,
          opacity: hidden ? 0 : undefined,
          x: drag?.x,
        }}
        {...handlers}
        onClickCapture={onClickCapture}
      >
        {children}
      </motion.aside>
    </>
  );
}

function SidebarContents({ activePage, workspaceReady, onNav, phoneDrawer, onOpenPalette, onNewThread }: {
  activePage: PageId;
  workspaceReady: boolean;
  onNav: (p: PageId) => void;
  phoneDrawer: boolean;
  onOpenPalette?: () => void;
  onNewThread?: () => void;
}) {
  const { prefs } = usePrefs();
  const geom = sidebarRowGeom();
  const tabsId = useSidebarViewTabsId();
  const onActivate = React.useCallback(() => onNav('dashboard'), [onNav]);
  const onOpenWorkspaces = React.useCallback(() => onNav('workspaces'), [onNav]);
  return <>
    {(workspaceReady || onOpenPalette) && (
      <SidebarViewTabs id={tabsId} onOpenPalette={onOpenPalette} onNewThread={onNewThread} workspaceReady={workspaceReady} phoneDrawer={phoneDrawer} />
    )}
    {!workspaceReady ? (
      <SkeletonList className="sidebar-loading" variant="side" slowAfterMs={false} label="Loading workspaces…" />
    ) : <>
    {/* A workspace's page has the bar for the same selection; a phone's drawer covers that page. */}
    {(phoneDrawer || activePage !== 'workspace-manage') && <TreeSelectionBar />}
    <SidebarViewPanel tabsId={tabsId}>
      {prefs.sidebarView === 'activity' ? (
        <ActivityView onActivate={onActivate} chatViewActive={activePage === 'dashboard'} phoneDrawer={phoneDrawer} />
      ) : (
        <WorkspaceTree
          onActivate={onActivate}
          chatViewActive={activePage === 'dashboard'}
          onOpenWorkspaces={onOpenWorkspaces}
          workspacesPageOpen={activePage === 'workspaces'}
          phoneDrawer={phoneDrawer}
        />
      )}
    </SidebarViewPanel>
    </>}
    <BottomNav activePage={activePage} onNav={onNav} geom={geom} />
  </>;
}

interface BottomNavItemProps {
  activePage: PageId;
  onNav: (p: PageId) => void;
  geom: RowGeom;
  /** Page this row navigates to. Omit for action rows (drawers) that use onClick. */
  id?: PageId;
  glyph: React.ReactNode;
  label: string;
  kbd?: string;
  badge?: number;
  /** `pill` is the filled count chip; `count` / `accent` are bare mono numbers (Michi totals). */
  badgeVariant?: 'pill' | 'count' | 'accent';
  /** Overrides page-nav; used by drawer toggles (e.g. Artifacts). */
  onClick?: () => void;
}

/** One BottomNav row. Module-scoped so rows keep their identity across re-renders. */
function BottomNavItem({
  activePage,
  onNav,
  geom,
  id,
  glyph,
  label,
  kbd,
  badge,
  badgeVariant = 'pill',
  onClick,
}: BottomNavItemProps) {
  const active = id !== undefined && activePage === id;
  const go = () => (onClick ? onClick() : id !== undefined && onNav(id));
  return (
    // A button to the keyboard and screen readers (Tab, Enter, Space), with the row's look.
    <Row
      role="button"
      tabIndex={0}
      aria-current={active ? 'page' : undefined}
      className="t-row-focus"
      onClick={go}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        go();
      }}
      active={active}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: geom.isCard ? 9 : 11,
        // Classic: text/icons indent by --sb-inset while the row box stays
        // full-bleed (its negative margin cancels the container padding), so
        // the active background reads as a full-width highlight. See index.css.
        // Card modes: geometry comes from rowGeom so the glyph lands on the
        // same icon column the thread rows use.
        padding: geom.isCard
          ? `var(--sb-nav-py, 6px) ${rowPadding(geom).paddingRight} var(--sb-nav-py, 6px) ${rowPadding(geom).paddingLeft}`
          : 'var(--sb-nav-py, 6px) calc(12px + var(--sb-inset, 0px))',
        color: active ? 'var(--term-fg)' : 'var(--term-mid)',
        background: active ? 'var(--term-alt)' : 'transparent',
        fontSize: geom.isCard ? 'var(--sb-fs, var(--fs-xl))' : 14,
        fontWeight: 400,
        fontFamily: 'var(--ui-font)',
      }}
    >
      <span
        style={{
          width: 16,
          height: 16,
          color: active ? 'var(--term-accent)' : 'var(--term-muted)',
          position: 'relative',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        {glyph}
      </span>
      <span style={{ flex: 1 }}>{label}</span>
      {badge !== undefined && badge > 0 && badgeVariant !== 'pill' && (
        <span
          data-badge={badgeVariant}
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: 'var(--fs-sm)',
            fontVariantNumeric: 'tabular-nums',
            color: badgeVariant === 'accent' ? 'var(--term-accent)' : 'var(--term-muted)',
          }}
        >
          {badge}
        </span>
      )}
      {badge !== undefined && badge > 0 && badgeVariant === 'pill' && (
        <span
          style={{
            fontFamily: 'var(--ui-font)',
            fontSize: 'var(--fs-sm)',
            color: 'var(--term-surface)',
            background: 'var(--term-muted)',
            padding: '0 5px',
            minWidth: 16,
            textAlign: 'center',
            fontWeight: 700,
          }}
        >
          {badge}
        </span>
      )}
      {kbd && (
        <span
          style={{
            fontFamily: 'var(--ui-font)',
            fontSize: 'var(--fs-sm)',
            color: 'var(--term-muted)',
          }}
        >
          {kbd}
        </span>
      )}
    </Row>
  );
}

function BottomNav({
  activePage,
  onNav,
  geom,
}: {
  activePage: PageId;
  onNav: (p: PageId) => void;
  geom: RowGeom;
}) {
  // Home is the logo, ⌘0 and New chat; Workspaces is ⌘O and ⌘K (and, in the
  // phone drawer, By workspace's "All N ›"). What is left here are the optional pages.
  const nav = { activePage, onNav, geom };
  if (!PROFILE_PAGE_ENABLED) return null;

  return (
    // The phone drawer draws a hairline over it and fades the list into it (sidebar.css).
    <div
      className="sidebar-bottom-nav"
      style={{
        padding: '6px var(--sb-inset, 0px)',
        flexShrink: 0,
      }}
    >
      <BottomNavItem {...nav} id="profile" glyph={<UserIcon />} label="Profile" />
    </div>
  );
}
