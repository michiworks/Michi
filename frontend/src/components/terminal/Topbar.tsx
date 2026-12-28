import { agentRunOfChat, plural } from 'michi-shared';
import { LabelSwap } from './agentBlockMotion';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  activeTreeRootNodeId,
  chatLabel,
  useChatActions,
  useChatPanes,
  useChatProjects,
  useStructuralSelector,
  shallowArrayEqual,
} from '../../state/chatStore';
import { paneScopeKey } from '../../state/paneState';
import { paneTitle, paneTitlePhase } from '../../state/paneLabels';
import { useCloseOtherPanes } from '../../state/closeOtherPanes';
import { usePrefs } from '../../state/prefs';
import { IconBtn } from './primitives';
import { getElectron } from '../../lib/electronBridge';
import type { AppUpdateState } from '../../lib/electronBridge';
import SidebarToggleButton from './SidebarToggleButton';
import { AREA_RAIL_WIDTH } from './rail/AreaRail';
import PaneCaption from './PaneCaption';
import PaneLauncher from './PaneLauncher';
import PaneTabStrip from './PaneTabStrip';
import { MobilePaneSwitcher } from './MobilePaneSwitcher';
import { ResponsiveToolbar } from './ResponsiveToolbar';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { useThemeColorSync } from '../../hooks/useThemeColorSync';
import { paneRecedeOpacity } from '../../hooks/usePaneShellStyle';
import BrowserLauncher from './BrowserLauncher';
import { TOPBAR_BUTTON_W, TOPBAR_TIP_DELAY_MS, TopbarIconButton } from './TopbarIconButton';
import { confirmDialog } from '../ui/ConfirmDialog';
import { findTreeIdForNode } from '../../state/tree';
import { usePaneLayout } from './usePaneLayout';
import { usePaneDragWidth, withPaneDragWidth } from './paneDragWidth';
import { useReviewSheetIds, withoutCoveredWidths } from './review/reviewSheets';
import { ChatReviewToggle } from './review/ChatReviewToggle';

import type { PageId } from '../../state/commands';
import { useCommandKey } from '../../state/keymapDisplay';
import { pageBackground } from '../../lib/pageBackground';
import { ArtifactsIcon, ChevronLeftIcon, ChevronRightIcon, CloseIcon, PagesIcon, PlusIcon, SearchIcon } from './icons';
import { useSpaceTopbar } from '../../state/pages/spaceTopbar';
import { SpaceTopbarActions } from './spaces/SpaceTopbarActions';
import { useCurrentSpaceScope } from '../../state/spaceConversations/store';
import { Button } from '../ui/controls';
import { HoverTip } from '../ui/Popover';
import { toast } from 'sonner';
import './spaces/conversation/conversation.css';
import { usePaneWorkIndicator } from './backgroundWork/usePaneBackgroundWork';
import BackgroundWorkButton from './backgroundWork/BackgroundWorkButton';
import { WorkspaceAgentRunSubscription } from './agentRuns/useConversationAgentRuns';
import { CompanionTopbarButton } from './companion/CompanionTopbarButton';
import { CompanionGlyph } from './companion/CompanionGlyph';
import { isSystemWorkspace } from '../../state/assistant/systemWorkspace';
import { useCompanionName } from '../../state/companion/companionName';
import { useCaptionFade } from './captionFade';
import { prefersReducedMotion } from '../../hooks/useReducedMotion';
import { resetTemporaryChatDraft, setTemporaryChatDraft, useTemporaryChatDraft } from '../../state/temporaryChatDraft';
import { TemporaryChatGlyph } from './TemporaryChat';
import { areaForPage } from '../../state/shellArea';
import { newThreadInViewTabs } from './sidebar/SidebarChrome';

export const TOPBAR_HEIGHT = 44;
/** The breadcrumb's last segment, the page's or thread's own title: 14px semibold (owner 2026-12-23). */
const BREADCRUMB_TITLE_STYLE: React.CSSProperties = {
  // Phones set --topbar-title-size from the text-size preset (mobile.css).
  fontSize: 'var(--topbar-title-size, var(--fs-xl))',
  fontWeight: 600,
  color: 'var(--term-fg)',
  letterSpacing: 'var(--ls-tight)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
};
// Traffic-light cluster ends at ~x=66 (start 14 + 3×12 + 2×8 = 66). Pushing
// our icon cluster to x=96 leaves a ~30px breathing gap so the chrome (dots)
// and our chrome (sidebar/+/search) read as two distinct groups.
const TRAFFIC_LIGHT_PAD = 96;
// 26px hit targets give a comfortable click area; the cluster is vertically
// centered in the 44px topbar (y=22), which matches the traffic-light center
// (pos 16 + 6 radius). Horizontal rhythm intentionally differs from the dots.
const ZONE1_BUTTON_W = TOPBAR_BUTTON_W;
const ZONE1_BUTTON_GAP = 4;
// toggle + back + forward, then New thread + Search (a phone shows only its +).
// While the conversation list shows, New thread stands in the sidebar's view
// tabs row instead (newThreadInViewTabs), and Zone 1 counts Search alone.
const ZONE1_BASE_BUTTONS = 3;
const ZONE1_ENTRY_BUTTONS = 2;
const ZONE1_RIGHT_PAD = 8;
const BROWSER_BRAND_WIDTH = 76;
function zone1WidthFor(buttons: number, browserBrand: boolean): number {
  const cluster = buttons * ZONE1_BUTTON_W + (buttons - 1) * ZONE1_BUTTON_GAP;
  return (browserBrand ? 14 + BROWSER_BRAND_WIDTH + 4 : TRAFFIC_LIGHT_PAD) + cluster + ZONE1_RIGHT_PAD;
}
// Zone 1 hosts toggle + back + forward + new-chat + search past the
// traffic-light pad; new-chat only while the conversation list is off screen.
// When collapsed, zone-2 still starts directly after zone-1 — no extra pad.
const COLLAPSED_LEFT_PAD = 0;

export default function TerminalTopbar({
  page,
  onNav: _onNav,
  sidebarCollapsed,
  sidebarRail = false,
  onToggleSidebar,
  onNewThread,
  onOpenPalette,
  artifactsOpen = false,
  artifactsAsPages = false,
  workspaceReady = true,
  remoteRecoveryControl,
  spacesCrumb,
  areaCrumb,
  onAreaHome,
  navigation,
  phoneBack,
  companionDocked = false,
}: {
  navigation: { canBack: boolean; canForward: boolean; onBack: () => void; onForward: () => void };
  /** A phone's page Back (TerminalShell's phone history), while it has somewhere to go. */
  phoneBack?: () => void;
  /** The Michi panel is docked beside the page: the right cluster stands on its ground. */
  companionDocked?: boolean;
  page: PageId;
  onNav: (p: PageId) => void;
  sidebarCollapsed: boolean;
  /** Wide-layout collapsed state leaves only the area rail; narrow/profile do not. */
  sidebarRail?: boolean;
  onToggleSidebar: () => void;
  onNewThread?: () => void;
  onOpenPalette?: () => void;
  artifactsOpen?: boolean;
  /** The workspace's backend keeps Artifacts as pages: the button is Pages and opens the page picker (docs/features/unified-pages.md). */
  artifactsAsPages?: boolean;
  workspaceReady?: boolean;
  remoteRecoveryControl?: React.ReactNode;
  /** Optional child of Pages, such as a workspace or All tasks. */
  spacesCrumb?: string;
  /** What Settings and Scheduled show after their label: the open section or page; none on the job list. */
  areaCrumb?: string;
  /** Direct parent navigation, independent of back/forward history. */
  onAreaHome?: () => void;
}) {
  const commandKey = useCommandKey();
  const {
    activeProject,
    agentStatus,
  } = useChatProjects();
  const { openPanes: activePanes, tabPanes, pagePane, focusedPane, zoomedPane, paneItems = {} } = useChatPanes();
  const phone = usePhoneLayout();
  const paneScope = paneScopeKey(activeProject, pagePane);
  // A Review shown as a sheet over its chat has no track of its own in the strip (Dashboard), so no caption cell.
  const reviewSheets = useReviewSheetIds();
  const openPanes = useMemo(
    () => activePanes.filter(id => paneItems[id]?.kind !== 'browser' && !reviewSheets.has(id)),
    [activePanes, paneItems, reviewSheets],
  );
  const {
    focusPane,
    zoomPane,
    closePane,
    reorderPane,
  } = useChatActions();
  const { prefs } = usePrefs();

  const { closeOtherPanes, canCloseOtherPanes } = useCloseOtherPanes();

  // Per-pane data we need to render captions: title, status, kind. Uses
  // useStructuralSelector so HIGH_FREQ streaming dispatches don't re-render the topbar.
  // The assistant's hidden workspace active (a pane left from before the
  // conversation moved into the panel): the topbar names it by the agent's
  // name (never the workspace or a generated title) and drops launchers that
  // would act on that workspace.
  const inAssistant = isSystemWorkspace(activeProject);
  const assistantTitle = useCompanionName();
  const paneTitles = useStructuralSelector(
    (nodesMap) => openPanes.map((id) => paneTitle(nodesMap[id], paneItems[id], { override: inAssistant ? assistantTitle : undefined })),
    shallowArrayEqual,
  );
  const titlePhases = useStructuralSelector(
    nodes => openPanes.map(id => paneTitlePhase(nodes[id], paneItems[id], inAssistant ? assistantTitle : undefined)), shallowArrayEqual,
  );
  const paneStatuses = useStructuralSelector(
    (nodesMap) => openPanes.map((id) => {
      const node = nodesMap[id];
      if (paneItems[id]) return 'idle';
      return node?.status === 'streaming' && node.visibleResponseComplete
        ? 'idle'
        : node?.status ?? 'idle';
    }),
    shallowArrayEqual,
  );
  const paneKinds = useStructuralSelector(
    (nodesMap) => openPanes.map((id) => paneItems[id]?.kind ?? nodesMap[id]?.kind ?? 'chat'),
    shallowArrayEqual,
  );
  const paneTemporary = useStructuralSelector(
    (nodesMap) => openPanes.map((id) => !paneItems[id] && nodesMap[id]?.temporary === true),
    shallowArrayEqual,
  );
  const paneAgentRuns = useStructuralSelector(
    (nodesMap) => openPanes.map((id) => (paneItems[id] ? undefined : agentRunOfChat(nodesMap[id]?.originJobId))),
    shallowArrayEqual,
  );
  // Pane widths drive the cell grid template — keep zone-2 cells aligned with
  // the Dashboard's pane columns so caption ↔ pane is a single visual stack.
  const savedPaneWidths = useStructuralSelector(
    (nodesMap) => openPanes.map((id) => paneItems[id]?.width ?? nodesMap[id]?.paneWidth),
    shallowArrayEqual,
  );
  // While a pane edge is dragged its live width comes from the drag, not the store.
  const paneDragWidth = usePaneDragWidth();
  const paneWidths = useMemo(
    () => withPaneDragWidth(withoutCoveredWidths(savedPaneWidths, openPanes, reviewSheets), openPanes, paneDragWidth),
    [savedPaneWidths, openPanes, paneDragWidth, reviewSheets],
  );

  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updateState, setUpdateState] = useState<AppUpdateState | null>(null);

  // The Artifacts button is a plain toggle for the right-side drawer
  // (owned by TerminalShell). It reflects no open/close state of its own.

  // Dashboard drives this grid's translation. It has no independent scroll
  // position, so title gestures cannot race the pane's scroll momentum.
  const cellsStripRef = useRef<HTMLDivElement>(null);
  // Each caption's fill lies in a strip of its own beneath the titles' layer.
  const fillsStripRef = useRef<HTMLDivElement>(null);
  const titlesLayerRef = useRef<HTMLDivElement>(null);
  const dashboardChrome = !phone && workspaceReady && page === 'dashboard';
  // A zoom fills the strip with one pane, as the Dashboard lays it out
  // (usePaneLayout): the strip's panes become tabs until it ends.
  const zoomTabs = dashboardChrome && !tabPanes && !!zoomedPane && openPanes.length > 1 && openPanes.includes(zoomedPane);
  // Single-page mode and a zoom swap the caption cells for a browser-style tab bar.
  const showTabs = dashboardChrome && (!!tabPanes?.length || zoomTabs);
  const showPaneCells = dashboardChrome && openPanes.length > 0 && !tabPanes && !zoomTabs;
  const paneZoom = useMemo(
    () => (zoomTabs && zoomedPane ? { pane: zoomedPane, panes: openPanes, onExit: () => zoomPane(null) } : undefined),
    [zoomTabs, zoomedPane, openPanes, zoomPane],
  );
  const paneLayoutOptions = {
    paneIds: openPanes, customWidths: paneWidths, mode: prefs.paneWidthMode,
    defaultPaneWidth: prefs.defaultPaneWidth, enabled: showPaneCells,
  };
  const paneLayout = usePaneLayout(cellsStripRef, paneLayoutOptions);
  // The fills take the same tracks.
  usePaneLayout(fillsStripRef, paneLayoutOptions);
  // Beneath the right cluster the titles fade out; their fills stay (captionFade.ts).
  useCaptionFade(titlesLayerRef, showPaneCells);

  // Mirror Sidebar's isResizing so Zone 1's width transition can be suppressed
  // during drag-resize — otherwise the topbar lags the sidebar by 200ms.
  const [sidebarResizing, setSidebarResizing] = useState(false);
  const sidebarSpacerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onResizing = (e: Event) => {
      const { resizing, width } = (e as CustomEvent<{ resizing: boolean; width?: number }>).detail;
      setSidebarResizing(resizing);
      // A drag sets Zone 1's width on the spacer, the one element that reads
      // it, until Sidebar writes the final width to the root on release.
      const spacer = sidebarSpacerRef.current;
      if (!spacer) return;
      if (!resizing) spacer.style.removeProperty('--term-sidebar-width');
      else if (width != null) spacer.style.setProperty('--term-sidebar-width', `${width}px`);
    };
    window.addEventListener('michi:sidebar-resizing', onResizing as EventListener);
    return () => window.removeEventListener('michi:sidebar-resizing', onResizing as EventListener);
  }, []);

  const toggleArtifacts = useCallback(() => {
    window.dispatchEvent(new CustomEvent('michi:toggle-artifacts'));
  }, []);

  // Packaged Electron builds check GitHub Releases via the main-process updater.
  const electron = getElectron();
  const updateChannelEnabled =
    electron?.isPackaged === true && !!electron.onAppUpdate;

  useEffect(() => {
    if (!updateChannelEnabled) return;
    const api = getElectron();
    if (!api?.onAppUpdate) return;
    const apply = (next: AppUpdateState) => {
      setUpdateState(next);
      if (next.status === 'available' || next.status === 'downloading' || next.status === 'ready' || next.status === 'installing') {
        setUpdateAvailable(true);
      }
      setUpdating(next.status === 'downloading' || next.status === 'installing');
      if (next.status === 'error') setUpdating(false);
    };
    const unsub = api.onAppUpdate(apply);
    void api.getUpdateState?.().then(apply).catch(() => {});
    return unsub;
  }, [updateChannelEnabled]);

  const handleUpdate = async () => {
    // "Updating…" is still the trigger: a click on it must not start another update.
    if (updating) return;
    const api = getElectron();
    if (!api?.downloadUpdate || !api.installUpdate) return;
    if (updateState?.status === 'downloading' || updateState?.status === 'installing') return;
    const latest = updateState?.latestVersion;
    if (updateState?.status === 'ready') {
      if (!(await confirmDialog({
        title: 'Install update and restart?',
        message: latest
          ? `Michi ${latest} is downloaded. Install it now and restart?`
          : 'Install the downloaded update and restart Michi?',
        confirmLabel: 'Install and Restart',
        danger: false,
      }))) {
        return;
      }
      setUpdating(true);
      try {
        await api.installUpdate();
      } catch (err) {
        toast.error(`Update failed: ${err}`);
        setUpdating(false);
      }
      return;
    }
    setUpdating(true);
    try {
      const next = await api.downloadUpdate();
      setUpdateState(next);
      if (next.status === 'error') {
        toast.error(`Update failed: ${next.error ?? 'download failed'}`);
        setUpdating(false);
        return;
      }
      if (!(await confirmDialog({
        title: 'Install update and restart?',
        message: next.latestVersion
          ? `Michi ${next.latestVersion} finished downloading. Install it now and restart?`
          : 'The update finished downloading. Install it now and restart Michi?',
        confirmLabel: 'Install and Restart',
        danger: false,
      }))) {
        setUpdating(false);
        return;
      }
      await api.installUpdate();
    } catch (err) {
      toast.error(`Couldn’t update Michi: ${err instanceof Error ? err.message : 'unknown error'}`);
      setUpdating(false);
    }
  };

  // Map / Digest are thread-scoped views: the topbar labels them
  // with the active thread (not just the workspace) and offers a ‹ back crumb
  // to the conversation, so the fullscreen page can't read as global.
  const threadPage = page === 'map' || page === 'digest';
  // One Page is opened from somewhere, as Map and Digest are; the Pages area is a root, so it keeps ≡.
  const pagesPage = page === 'space';
  // A workspace's page names itself, so a phone's bar has only the arrow back to the list.
  const phoneBackAction = phone && page !== 'dashboard'
    ? threadPage ? () => _onNav('dashboard') : page === 'workspace-manage' ? () => _onNav('workspaces') : phoneBack
    : undefined;
  const replaceSidebarToggle = phoneBackAction && (threadPage || pagesPage);
  // Dashboard reuses Home once the shared presentation layer has finished
  // removing the last pane; this mirrors Dashboard's condition (no presented
  // chat pane and no browser pane).
  const dashboardShowsHome = page === 'dashboard'
    && activeProject != null
    && activeProject.activeTreeId !== null
    && openPanes.length === 0
    && !activePanes.some((id) => paneItems[id]?.kind === 'browser');
  // Home starts conversations; it shows none. The pane, browser, thread-view
  // and Artifacts controls act on the conversations on screen, so they wait
  // until one is.
  const showsHome = page === 'home' || dashboardShowsHome;
  const showWorkspaceControls = page !== 'scheduled' && page !== 'bots' && page !== 'spaces' && page !== 'space' && !showsHome;
  // Home's temporary-chat switch is for the chat Home starts next: leaving
  // Home turns it off, so a later chat is never temporary by accident.
  const temporaryChat = useTemporaryChatDraft();
  useEffect(() => { if (!showsHome) resetTemporaryChatDraft(); }, [showsHome]);
  // The pane a phone's title names.
  const phoneTitlePane = Math.max(0, openPanes.indexOf(focusedPane ?? ''));
  // In layouts that show one conversation, the button follows the pane on
  // screen, including the first pane shown before focus has been restored.
  const visibleWorkPane = phone
    ? (activePanes.includes(focusedPane ?? '') && paneItems[focusedPane ?? '']?.kind !== 'browser'
      ? focusedPane : activePanes.find((id) => paneItems[id]?.kind !== 'browser'))
    : zoomedPane ?? pagePane;
  // With one conversation on screen (a phone, Tabs, a zoomed pane) the button
  // speaks for that one only, so another pane's short commands do not make it
  // come and go. Map and Digest show none and speak for the open panes.
  const workPanes = page === 'dashboard' && visibleWorkPane && !paneItems[visibleWorkPane]
    ? [visibleWorkPane] : tabPanes ?? activePanes;
  // Michi pages are global, not thread-scoped: All threads is a bare label, a
  // workspace document gets a ‹ back crumb plus the Michi project's title
  // (MichiProjectCrumb, the only part of the topbar that follows Michi data).
  const activeTree =
    activeProject?.trees.find((t) => t.id === activeProject.activeTreeId) ?? null;
  const threadRootId = activeTreeRootNodeId(activeProject);
  const threadRootTitle = useStructuralSelector((nodesMap) => {
    if (!threadRootId) return '';
    const n = nodesMap[threadRootId];
    return n ? n.title || chatLabel(n) : '';
  });
  const hasRootTitle = useStructuralSelector(nodes => !!(threadRootId && nodes[threadRootId]?.title?.trim()));
  const threadTitle = inAssistant
    ? assistantTitle
    : activeTree
      ? activeTree.name?.trim() || threadRootTitle || 'Untitled thread'
      : activeProject?.name ?? '';
  // The phone's view menu marks unread digests in the active thread.
  const hasUnreadDigest = useStructuralSelector((nodesMap) => {
    if (!activeProject?.activeTreeId) return false;
    return activeProject.chatIds.some((id) => {
      const n = nodesMap[id];
      if (!n || n.kind !== 'digest' || n.deletedAt || !n.digest) return false;
      const belongsToActiveThread = n.digest.sources.some(
        (sourceId) => findTreeIdForNode(sourceId, activeProject) === activeProject.activeTreeId,
      );
      return belongsToActiveThread
        && n.digest.generatedAt > 0
        && n.digest.generatedAt > n.digest.viewedAt;
    });
  });

  const showWorkspaceTitle =
    page === 'workspaces' || page === 'scheduled' || page === 'bots' ||
    page === 'workspace-manage' ||
    page === 'threads' || page === 'spaces' || page === 'space' || page === 'settings' ||
    (!!activeProject && threadPage);
  // Without a docked sidebar, the topbar follows the page background. Docked
  // layouts override this fallback with the shared outer-frame material.
  // Match the surface Dashboard renders; using the raw route kept the pane
  // surface white above Home's gray canvas.
  const topbarBg = pageBackground(dashboardShowsHome ? 'home' : page);
  const barRef = useRef<HTMLDivElement>(null);
  useThemeColorSync(barRef, [topbarBg, prefs.terminalPalette, prefs.terminalAccentOverrides]);
  const pagesOverview = page === 'spaces' && !spacesCrumb;
  // A phone's bar has room for one name beside its buttons: a Pages page shows
  // its own, without "Pages › workspace ›" before it (owner 2026-12-23).
  const pageNameOnly = phone && page === 'space';
  const pageLabel =
    page === 'map' ? 'Map'
    : page === 'digest' ? 'Digest'
    : page === 'scheduled' ? 'Scheduled'
    : page === 'bots' ? 'Bots'
    : page === 'settings' ? 'Settings'
    : page === 'threads' ? 'All threads'
    : page === 'spaces' || page === 'space' ? 'Pages'
    : '';
  const showBrowserBrand = getElectron() === null;
  // Search stays in the cluster whether the sidebar is open or closed. On the
  // desktop New thread leaves it for the view tabs row while the conversation
  // list shows, and comes back when the sidebar closes, another area's sidebar
  // shows or the workspace is not ready, so exactly one + is on screen (owner
  // 2026-12-22). A phone hides Search in mobile.css; its drawer has its own
  // New thread + Search row (Sidebar).
  const sidebarArea = areaForPage(page);
  const newThreadInSidebar = newThreadInViewTabs({
    phone,
    sidebarCollapsed,
    // As TerminalShell's areaContent: only these areas replace the conversation list.
    conversationList: sidebarArea !== 'spaces' && sidebarArea !== 'scheduled' && sidebarArea !== 'bots',
    workspaceReady,
  });
  const showNewChat = !!onNewThread && !newThreadInSidebar && !(phone && (page === 'dashboard' || threadPage));
  const showSearch = !!onOpenPalette;
  const zone1Width = zone1WidthFor(
    ZONE1_BASE_BUTTONS + (phone ? 0 : ZONE1_ENTRY_BUTTONS - (newThreadInSidebar ? 1 : 0)),
    showBrowserBrand,
  );
  // Zone 1's controls start here and end ZONE1_RIGHT_PAD before its edge.
  const zone1Pad = showBrowserBrand ? 10 : TRAFFIC_LIGHT_PAD;

  // ── New-pane entrance tracking ──────────────────────────────
  // When a pane is added to activePanes but NOT focused, mark it as "new"
  // for the entrance animation. The transient set lives in state so caption
  // cells can read it; cleared on animation-end or when the pane receives
  // focus. Scope resets (workspace/tree change) clear all marks.
  const [newPaneIds, setNewPaneIds] = useState<ReadonlySet<string>>(new Set());
  const prevActivePanesRef = useRef<{ scope: string; ids: string[] }>({
    scope: '',
    ids: [],
  });
  const prevReduceMotion = useRef(prefs.reduceMotion);
  useEffect(() => {
    const scope = paneScope;
    const prev = prevActivePanesRef.current;
    prevActivePanesRef.current = { scope, ids: activePanes };
    prevReduceMotion.current = prefs.reduceMotion;

    // Scope changed — clear all marks, no entrance animation for hydration.
    if (prev.scope !== scope) {
      setNewPaneIds((s) => s.size > 0 ? new Set() : s);
      return;
    }

    // Respect reduced motion.
    if (prefersReducedMotion(prefs.reduceMotion)) return;

    // Diff: find panes that appeared and are NOT the focused pane.
    const added = activePanes.filter(
      (id) => !prev.ids.includes(id) && id !== focusedPane,
    );
    if (added.length === 0) return;

    setNewPaneIds((s) => {
      const next = new Set(s);
      for (const id of added) next.add(id);
      return next;
    });

    // Notify sidebar components so they can pulse the indicator bar.
    window.dispatchEvent(new CustomEvent('michi:new-background-panes', {
      detail: { nodeIds: added },
    }));

    // Safety timeout: clear marks after 1.2s in case animationend doesn't fire
    // (element not in viewport, etc.)
    const timer = window.setTimeout(() => {
      setNewPaneIds((s) => {
        if (added.every((id) => !s.has(id))) return s;
        const next = new Set(s);
        for (const id of added) next.delete(id);
        return next;
      });
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [activePanes, paneScope, focusedPane, prefs.reduceMotion]);

  // When a new pane gets focused, clear its "new" mark immediately.
  useEffect(() => {
    if (!focusedPane) return;
    setNewPaneIds((s) => {
      if (!s.has(focusedPane)) return s;
      const next = new Set(s);
      next.delete(focusedPane);
      return next;
    });
  }, [focusedPane]);

  const clearNewMark = useCallback((id: string) => {
    setNewPaneIds((s) => {
      if (!s.has(id)) return s;
      const next = new Set(s);
      next.delete(id);
      return next;
    });
  }, []);
  // On dashboard, zone 2 hosts per-pane caption cells aligned to Dashboard's
  // column template, from the layout hook the two share.
  const cellsTemplateColumns = paneLayout.gridTemplateColumns;
  return (
    <div
      ref={barRef}
      className="terminal-topbar"
      data-page={page}
      data-phone-back={phoneBackAction ? '' : undefined}
      data-drawer-open={phone && !sidebarCollapsed ? '' : undefined}
      style={{
        height: TOPBAR_HEIGHT,
        flexShrink: 0,
        background: `var(--term-chrome-bg, ${topbarBg})`,
        display: 'flex',
        alignItems: 'stretch',
        position: 'relative',
        WebkitAppRegion: 'drag',
      } as React.CSSProperties}
    >
      {workspaceReady && activeProject && agentStatus?.customAgentsEnabled && (
        <WorkspaceAgentRunSubscription workspaceId={activeProject.id} />
      )}
      {/* Zone 1: chrome region. The icon strip (toggle, new-chat, search) is
          always absolutely positioned over the topbar's left edge so it can
          stay visually fixed regardless of sidebar state. A separate in-flow
          spacer below it animates its width in lockstep with the sidebar — that
          way captions don't snap left when the sidebar collapses; they slide
          along with it. */}
      <div
        ref={sidebarSpacerRef}
        aria-hidden
        className="terminal-topbar-sidebar-spacer"
        style={{
          // The phone drawer overlays the shell instead of docking, so the bar
          // keeps its layout (and its title) while it is open.
          width: phone
            ? 0
            : sidebarRail
              ? AREA_RAIL_WIDTH
              : sidebarCollapsed
                ? 0
                : 'var(--term-sidebar-width, 280px)',
          flexShrink: 0,
          // Layout only: a painted edge here crosses the native traffic-light
          // cluster when this track shrinks to the 56px navigation rail.
          overflow: 'hidden',
          transition: sidebarResizing
            ? 'none'
            : sidebarCollapsed
              ? 'width var(--t-enter) cubic-bezier(.4,0,1,1)'
              : 'width var(--t-enter) cubic-bezier(0,0,.2,1)',
        }}
      />
      <div
        className="terminal-topbar-controls"
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          bottom: 0,
          zIndex: 2,
          width: zone1Width,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'flex-start',
          background: 'transparent',
          boxSizing: 'border-box',
          paddingLeft: zone1Pad,
          paddingRight: ZONE1_RIGHT_PAD,
          gap: ZONE1_BUTTON_GAP,
          minWidth: 0,
          // Pixel-snap match with traffic-light center: screenshot diff at 2x
          // DPR was 2px (icons rendered 1 logical px above the dots). A 1px
          // bottom pad pushes the centered cluster down to y=22 exactly.
          paddingTop: 1,
          // No app-region of its own: the topbar's drag reaches the traffic
          // lights and the space past Search, over the sidebar. Each control
          // opts out, as in the right cluster.
        }}
      >
        {showBrowserBrand && (
          <BrandHomeButton onClick={() => _onNav('home')} />
        )}
        {page !== 'profile' && !replaceSidebarToggle && (
          <SidebarToggleButton collapsed={sidebarCollapsed} onToggle={onToggleSidebar} filled={phone} />
        )}
        {phoneBackAction && (
          <TopbarIconButton onClick={phoneBackAction} tooltip="Back" label="Go back">
            <ChevronLeftIcon viewBox="0.5 1 14 14" />
          </TopbarIconButton>
        )}
        <TopbarIconButton
          onClick={navigation.onBack}
          disabled={!workspaceReady || !navigation.canBack}
          tooltip="Back"
          tooltipKbd={commandKey('nav.back')}
          label="Navigate back"
        >
          <ChevronLeftIcon />
        </TopbarIconButton>
        <TopbarIconButton
          onClick={navigation.onForward}
          disabled={!workspaceReady || !navigation.canForward}
          tooltip="Forward"
          tooltipKbd={commandKey('nav.forward')}
          label="Navigate forward"
        >
          <ChevronRightIcon />
        </TopbarIconButton>
        {/* After back/forward while the conversation list is off screen; the
            sidebar's view tabs row has it while the list shows. */}
        {showNewChat && (
          <TopbarIconButton onClick={onNewThread!} tooltip="New thread" tooltipKbd={commandKey('thread.new')} label="New thread" className="topbar-new-chat">
            <PlusIcon bold={phone} />
          </TopbarIconButton>
        )}
        {showSearch && (
          <TopbarIconButton onClick={onOpenPalette!} disabled={!workspaceReady} tooltip="Search" tooltipKbd={commandKey('palette.toggle')} label="Search" className="t-search-trigger">
            <SearchIcon />
          </TopbarIconButton>
        )}
      </div>

      {/* Zone 2: main surface. When collapsed, this zone owns the traffic-light
          pad plus space for the absolutely-positioned sidebar toggle button. */}
      <div
        className="terminal-topbar-main"
        data-pane-caption-viewport={showPaneCells ? '' : undefined}
        style={{
          // Every page leaves the docked Michi panel's column to its caption.
          marginRight: page === 'dashboard' ? 'calc(var(--browser-dock-width, 0px) + var(--companion-dock-width, 0px))' : 'var(--companion-dock-width, 0px)',
          flex: 1,
          // Docked layouts share one chrome surface across the entire topbar.
          // Narrow/profile layouts retain the page's own background.
          background: `var(--term-topbar-zone-bg, ${showPaneCells ? 'var(--term-bg)' : topbarBg})`,
          display: 'flex',
          alignItems: 'stretch',
          minWidth: 0,
          overflow: showPaneCells ? 'clip' : 'visible',
          paddingLeft: sidebarCollapsed ? COLLAPSED_LEFT_PAD : 0,
          transition: sidebarCollapsed
            ? 'padding-left var(--t-enter) cubic-bezier(.4,0,1,1)'
            : 'padding-left var(--t-enter) cubic-bezier(0,0,.2,1)',
        }}
      >
        {phone && workspaceReady && !showsHome && (page === 'dashboard' || threadPage) && (
          <MobilePaneSwitcher
            title={threadPage ? `${page === 'map' ? 'Map' : 'Digest'} · ${threadTitle}` : paneTitles[phoneTitlePane] || 'Michi'}
            temporary={!threadPage && paneTemporary[phoneTitlePane]}
            agentRun={threadPage ? undefined : paneAgentRuns[phoneTitlePane]}
            drawerOpen={!sidebarCollapsed} titlePaneId={openPanes[phoneTitlePane]}
            page={page} onNav={_onNav} workspaceControls={!!activeProject && !inAssistant}
            digestEnabled={prefs.digestEnabled} unreadDigest={hasUnreadDigest}
            artifactsAsPages={artifactsAsPages} toggleArtifacts={toggleArtifacts}
          />
        )}
        {showPaneCells && (() => {
          // The fills and the titles take the same tracks and move together:
          // Dashboard translates both strips with the panes' scroll.
          const stripStyle: React.CSSProperties = {
            display: 'grid',
            gridTemplateColumns: cellsTemplateColumns,
            gap: 'var(--term-dashboard-gap, 0px)',
            padding: 'var(--term-dashboard-padding, 0px)',
            minWidth: 0,
            boxSizing: 'border-box',
            // The outer viewport clips; these grids must stay non-scrollable
            // so translated captions remain visible beyond their own width.
            overflow: 'visible',
            paddingRight: paneLayout.paddingRight,
          };
          const cells = openPanes.map((id, i) => {
            const isFirst = id === activePanes.find(paneId => paneItems[paneId]?.kind !== 'browser');
            const isCellNew = newPaneIds.has(id);
            return {
              id, i, isFirst, isCellNew,
              isCellFocused: focusedPane === id,
              status: paneStatuses[i] ?? 'idle',
              onAnimationEnd: isCellNew ? () => clearNewMark(id) : undefined,
            };
          });
          return (
            // One box for both strips: the fills fill it and the titles' layer
            // takes all of it, so the two layouts measure the same width
            // whatever else comes to share the row.
            <div data-caption-cells style={{ flex: 1, display: 'flex', alignItems: 'stretch', minWidth: 0, position: 'relative' }}>
              {/* The fills paint each pane's colour over the top bar's frame,
                  with the strip's line between them (index.css), and run on
                  beneath the right cluster (owner 2026-12-21). */}
              <div
                ref={fillsStripRef}
                data-pane-caption-fills
                aria-hidden
                // Isolated: a zoom raises cells (usePaneLayout), and a raised
                // fill must stay beneath the titles' layer.
                style={{ ...stripStyle, position: 'absolute', inset: 0, pointerEvents: 'none', isolation: 'isolate' }}
              >
                {cells.map(({ id, i, isCellFocused }) => (
                  <div
                    key={id}
                    data-pane-caption-fill={id}
                    style={{
                      minWidth: 0,
                      overflow: 'hidden',
                      // Docked, the bar behind shows the frame; the fill is its pane's surface.
                      background: 'var(--term-pane-bg, var(--term-surface))',
                      // The fill's recede layer (index.css) sinks it with the
                      // pane below, by the pane's own amount.
                      ['--caption-recede' as string]: focusedPane == null || isCellFocused ? 0 : paneRecedeOpacity(prefs.focusDim),
                      ...paneLayout.paneStyles[i],
                    } as React.CSSProperties}
                  />
                ))}
              </div>
              {/* This layer does not scroll; its mask (useCaptionFade) fades
                  the titles out before the right cluster. */}
              <div
                ref={titlesLayerRef}
                data-caption-titles
                style={{ flex: 1, display: 'flex', alignItems: 'stretch', minWidth: 0, position: 'relative' }}
              >
                <div ref={cellsStripRef} data-pane-captions style={{ ...stripStyle, flex: 1, position: 'relative' }}>
                  {cells.map(({ id, i, isFirst, isCellFocused, isCellNew, status, onAnimationEnd }) => {
                    // First cell needs to clear the floating Zone 1 (traffic lights
                    // + 3 icons) when sidebar is collapsed; otherwise the title would
                    // sit under it.
                    const firstCellLeftPad = isFirst && sidebarCollapsed
                      ? zone1Width - (sidebarRail ? AREA_RAIL_WIDTH : 0)
                      : 0;
                    return (
                      <div
                        key={id}
                        data-pane-caption-id={id}
                        onClick={() => focusPane(id)}
                        onAnimationEnd={onAnimationEnd}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          overflow: 'hidden',
                          minWidth: 0,
                          // 12px baseline so the chip never hugs the cell's left
                          // edge; first cell when sidebar is collapsed adds the
                          // traffic-light + zone-1 icon clearance on top.
                          paddingLeft: firstCellLeftPad + 12,
                          // The rightmost caption ends where the right cluster's cell begins (captionFade.ts).
                          paddingRight: 'var(--caption-cluster-inset, 0px)',
                          // First cell's left pad shrinks/grows opposite the sidebar
                          // spacer (zone1Width → 0 as the spacer grows back to sidebar width).
                          // Without a matching transition, padding flips instantly
                          // while spacer eases, so the title snaps to ~12px and then
                          // slides right — visible as a flicker on toggle.
                          transition: isFirst && !sidebarResizing
                            ? sidebarCollapsed
                              ? 'padding-left var(--t-enter) cubic-bezier(.4,0,1,1)'
                              : 'padding-left var(--t-enter) cubic-bezier(0,0,.2,1)'
                            : undefined,
                          ...paneLayout.paneStyles[i],
                        }}
                      >
                        <PaneCaptionWithWork
                          workspaceId={activeProject?.id}
                          nodeId={id}
                          title={paneTitles[i] || 'thread'}
                          titlePhase={titlePhases[i]}
                          focused={isCellFocused}
                          streaming={status === 'streaming'}
                          error={status === 'error'}
                          isNew={isCellNew}
                          kind={paneKinds[i]}
                          temporary={paneTemporary[i]}
                          agentRun={paneAgentRuns[i]}
                          onFocus={focusPane}
                          onClose={closePane}
                          onCloseOthers={closeOtherPanes}
                          canCloseOthers={canCloseOtherPanes(id)}
                          onReorder={reorderPane}
                          canZoom={openPanes.length > 1}
                          onZoom={zoomPane}
                          extra={(paneKinds[i] as string) === 'chat' ? <ChatReviewToggle chatNodeId={id} /> : undefined}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          );
        })()}
        {showTabs && (
          <PaneTabStrip
            titleOverride={inAssistant ? assistantTitle : undefined}
            leftInset={sidebarCollapsed ? zone1Width - (sidebarRail ? AREA_RAIL_WIDTH : 0) : 0}
            zoom={paneZoom}
          />
        )}
        {workspaceReady && showWorkspaceTitle && !(phone && threadPage) && (
          <div
            className="terminal-topbar-breadcrumb"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              // When the sidebar is collapsed, the floating Zone 1 (traffic
              // lights / brand + toggle + new + search) is absolutely
              // positioned over zone 2's left edge. Use marginLeft (not
              // paddingLeft) so this div's box starts AFTER the Zone 1
              // cluster — otherwise its -webkit-app-region: drag covers
              // Zone 1's no-drag buttons and swallows their clicks.
              marginLeft: sidebarCollapsed
                ? zone1Width - (sidebarRail ? AREA_RAIL_WIDTH : 0)
                : 0,
              paddingLeft: page === 'spaces' && !sidebarCollapsed ? 24 : 14,
              // Extra right padding clears the absolutely-positioned right
              // cluster so the title/breadcrumb text doesn't run under icons.
              paddingRight: 160,
              minWidth: 0,
              flex: 1,
              fontFamily: 'var(--ui-font)',
              // Inherit the topbar's drag region so the empty space to the
              // right of the breadcrumb stays window-draggable. Interactive
              // children (BreadcrumbBackButton) opt out individually.
              WebkitAppRegion: 'drag',
              transition: sidebarResizing
                ? undefined
                : sidebarCollapsed
                  ? 'margin-left var(--t-enter) cubic-bezier(.4,0,1,1)'
                  : 'margin-left var(--t-enter) cubic-bezier(0,0,.2,1)',
            } as React.CSSProperties}
          >
            {threadPage && !navigation.canBack && (
              <BreadcrumbBackButton onClick={() => _onNav('dashboard')} title="Back to thread (esc)">
                ‹ back
              </BreadcrumbBackButton>
            )}
            {pagesOverview ? <span style={BREADCRUMB_TITLE_STYLE}>Pages</span> : page !== 'workspace-manage' && page !== 'workspaces' && !pageNameOnly && (
              areaCrumb && onAreaHome ? <BreadcrumbBackButton onClick={onAreaHome} title="Back to Scheduled"><span className="topbar-page-back">{pageLabel}</span></BreadcrumbBackButton> : <span className="t-small-heading topbar-page-label">
                {pageLabel}
              </span>
            )}
            {page !== 'workspace-manage' && page !== 'workspaces'
              && page !== 'threads' && page !== 'spaces' && page !== 'space'
              && page !== 'scheduled' && page !== 'bots' && page !== 'settings' && (
              <span aria-hidden="true" style={{ color: 'var(--term-faint)', fontSize: 'var(--fs-sm)' }}>›</span>
            )}
            {/* A page's name is written once (owner 2026-12-23): Workspaces and a
                workspace's page have theirs as the page's own heading. */}
            {page === 'workspace-manage' ? phone ? null : (
              <BreadcrumbBackButton onClick={() => _onNav('workspaces')}><span style={{ fontFamily: 'var(--ui-font)', fontSize: 'var(--fs-xl)' }}>Workspaces</span></BreadcrumbBackButton>
            ) : page === 'workspaces' || page === 'bots' ? null : page === 'scheduled' || page === 'settings' ? (
              areaCrumb ? <CrumbTitle title={areaCrumb} /> : null
            ) : page === 'spaces' ? (
              spacesCrumb ? <CrumbTitle title={spacesCrumb} /> : null
            ) : page === 'space' ? (
              <SpaceCrumb nameOnly={pageNameOnly} />
            ) : (
              <span title={threadTitle} style={BREADCRUMB_TITLE_STYLE}>
                <LabelSwap key={activeTree?.id} k={activeTree && !inAssistant && !activeTree.name?.trim() && !hasRootTitle ? 'provisional' : 'durable'} layerStyle={BREADCRUMB_TITLE_STYLE}>{threadTitle}</LabelSwap>
              </span>
            )}
          </div>
        )}
      </div>

      {page === 'dashboard' && <div data-browser-caption-host style={{
        position: 'absolute', right: 'var(--companion-dock-width, 0px)', top: 0, bottom: 0,
        width: 'var(--browser-dock-width, 0px)', overflow: 'hidden', boxSizing: 'border-box',
        display: 'flex', alignItems: 'stretch', background: 'var(--term-pane-bg)',
        // The dock's line from the panes, as the dock below draws it (BrowserDock); none without a dock.
        borderLeft: 'min(var(--term-dashboard-gap, 0px), var(--browser-dock-width, 0px)) solid var(--term-pane-line, transparent)',
      }} />}
      {/* Right cluster: Update banner (when available), pane launchers and
          Artifacts drawer trigger. Absolutely
          positioned so it doesn't shrink zone-2 — that would make the caption
          grid narrower than the Dashboard grid below and the captions would
          no longer line up with their panes. It stays transparent: on
          Dashboard it lies over the caption fill beneath it (the rightmost
          pane's, as the strip rests), and the rightmost caption's content
          ends before it, so it states nothing of any one pane
          (captionFade.ts); elsewhere it lies over Zone 2's topbarBg. */}
      <div
        className="terminal-topbar-right"
        style={{
          position: 'absolute',
          // Left of the docked Michi panel's column, against the rightmost pane as with the panel closed
          // (owner 2026-12-23): that column is the panel's header alone. 0 without a docked panel.
          right: 'var(--companion-dock-width, 0px)',
          top: 0,
          bottom: 0,
          zIndex: 3,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '0 14px 0 14px',
          background: 'transparent',
        } as React.CSSProperties}
      >
        {remoteRecoveryControl}
        {updateAvailable && !updateDismissed && (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2,
                WebkitAppRegion: 'no-drag',
              } as React.CSSProperties}
            >
              {/* aria-disabled, not disabled, so focus stays on it while it runs. */}
              <Button
                size="sm"
                variant="primary"
                onClick={handleUpdate}
                aria-busy={updating || undefined}
                aria-disabled={updating || undefined}
                style={updating ? { cursor: 'progress' } : undefined}
              >
                {updateState?.status === 'downloading'
                  ? (typeof updateState.percent === 'number'
                    ? `⟳ Downloading ${updateState.percent}%`
                    : '⟳ Downloading…')
                  : updateState?.status === 'installing'
                    ? '⟳ Installing…'
                    : updateState?.status === 'ready'
                      ? (updateState.latestVersion
                        ? `↑ Install ${updateState.latestVersion} & Restart`
                        : '↑ Install & Restart')
                      : updateState?.latestVersion
                        ? `↑ Update to ${updateState.latestVersion}`
                        : '↑ Update & Restart'}
              </Button>
              {!updating && (
                <IconBtn onClick={() => setUpdateDismissed(true)} aria-label="Dismiss update">
                  <CloseIcon size="sm" />
                </IconBtn>
              )}
            </span>
          )}
          {(page === 'space' || page === 'spaces') && <SpaceTopbarActions page={page} />}
          {/* Pane captions state each pane's work themselves; without them
              (a phone, tabs, Map, Digest) this button does (workPanes). */}
          {!showPaneCells && showWorkspaceControls && workspaceReady && !!activeProject && !inAssistant && (
            <BackgroundWorkButton paneIds={workPanes} paneItems={paneItems}
              focusedId={visibleWorkPane || focusedPane || activePanes[0]} workspaceId={activeProject.id} />
          )}
          {showWorkspaceControls && !(phone && (page === 'dashboard' || threadPage)) && <ResponsiveToolbar>
          {showWorkspaceControls && workspaceReady && !!activeProject && !inAssistant && (
            <>
              {!showTabs && <PaneLauncher />}
              <BrowserLauncher />
            </>
          )}
          {showWorkspaceControls && (
            <TopbarIconButton
              onClick={toggleArtifacts}
              disabled={!workspaceReady}
              expanded={artifactsOpen}
              label={artifactsAsPages ? 'Pages' : 'Artifacts'}
              tooltip={artifactsAsPages ? 'Pages' : 'Artifacts'}
            >
              {artifactsAsPages ? <PagesIcon /> : <ArtifactsIcon />}
            </TopbarIconButton>
          )}
          </ResponsiveToolbar>}
          {/* Home only: the chat it starts next is temporary (memory off), chosen before its first message. */}
          {showsHome && (
            <TopbarIconButton
              onClick={() => setTemporaryChatDraft(!temporaryChat)}
              pressed={temporaryChat}
              label="Temporary chat"
              tooltip="Temporary chat"
              className="topbar-temporary-chat"
            >
              {/* 13, not 14: Lucide's 24-unit ghost is then as tall as the bar's 16-unit glyphs. A phone draws it solid, at the bar's size. */}
              <TemporaryChatGlyph size={13} filled={phone} />
              {!phone && <span className="topbar-temporary-chat__label" aria-hidden="true">Temporary</span>}
            </TopbarIconButton>
          )}
          {/* Every area, with or without a workspace: the Companion is global. Docked, the panel's own ×
              stands where this button was, and closing brings the button, and focus, back. */}
          {!companionDocked && <CompanionTopbarButton />}
      </div>
      {/* Over the docked Michi panel's column, where its header's one row stands (CompanionPanel).
          The column includes the panel's line from the page, which runs on up here to the window's top.
          On the panel's grounds, as the panel is (index.css .ui-raised-grounds), flat: nothing without a panel,
          whose width this is. After the buttons left of it, so the keyboard reaches them in the order they are read. */}
      <div data-companion-caption-host className="ui-raised-grounds" style={{
        position: 'absolute', right: 0, top: 0, bottom: 0, zIndex: 2,
        width: 'var(--companion-dock-width, 0px)', boxSizing: 'border-box', background: 'var(--term-surface)',
        borderLeft: 'min(var(--term-dashboard-gap, 0px), var(--companion-dock-width, 0px)) solid var(--term-pane-line, transparent)',
        display: 'flex', alignItems: 'stretch',
      }} />
      {/* Since Chromium 156 (Electron 45) app-region is inherited, so every box
          under the topbar is a drag box, and Electron applies the boxes in tree
          order. With the sidebar closed Zone 2 lies under Zone 1 and comes after
          it; this last box keeps Zone 1's buttons clickable. It spans the buttons
          only, so the traffic lights and the space past them still drag the
          window. Zone 1 covers it. */}
      {!phone && <div
        aria-hidden
        data-zone1-no-drag
        style={{
          position: 'absolute',
          left: zone1Pad,
          top: 0,
          bottom: 0,
          width: zone1Width - zone1Pad - ZONE1_RIGHT_PAD,
          WebkitAppRegion: 'no-drag',
        } as React.CSSProperties}
      />}
    </div>
  );
}

function BrandHomeButton({ onClick }: { onClick: () => void }) {
  return (
    <HoverTip label="Home" delayMs={TOPBAR_TIP_DELAY_MS}>
      <button
        type="button"
        onClick={onClick}
        aria-label="Go home"
        // Its colours, hover ground and pressed step are .topbar-brand's (index.css).
        className="topbar-brand"
        style={{
          // As tall as the bar's icon buttons, so its hover ground matches theirs.
          height: TOPBAR_BUTTON_W,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          flexShrink: 0,
          // The ground reaches 6px past the mark and the name; the margin keeps
          // the mark at zone 1's start, so the name starts where it did and
          // BROWSER_BRAND_WIDTH still covers the brand.
          padding: '0 6px',
          marginLeft: -6,
          borderRadius: 'var(--ui-radius)',
          cursor: 'pointer',
          fontFamily: 'inherit',
          // No tile, smaller name (owner 2026-12-23).
          fontSize: 'var(--fs-brand)',
          fontWeight: 600,
          letterSpacing: 0,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          WebkitAppRegion: 'no-drag',
        } as React.CSSProperties}
      >
        {/* The agent's mark, bare in the text colour, in the 26px slot the tile had. */}
        <CompanionGlyph size={TOPBAR_BUTTON_W} />
        Michi
      </button>
    </HoverTip>
  );
}

/** `› <workspace> › <Space page title>` after SPACES, published by the open Space page. */
/**
 * A Pages page's crumbs after "Pages": its workspace, then its name. `nameOnly`
 * (a phone) draws the name alone, and "Pages" until the page has said its name.
 */
function SpaceCrumb({ nameOnly = false }: { nameOnly?: boolean }) {
  const space = useSpaceTopbar();
  const scope = useCurrentSpaceScope();
  if (nameOnly) {
    return space?.title
      ? <span title={space.title} style={BREADCRUMB_TITLE_STYLE}>{space.title}</span>
      : <span className="t-small-heading topbar-page-label">Pages</span>;
  }
  if (!space?.title) return null;
  return <>
    {scope?.workspaceName && <CrumbSegment title={scope.workspaceName} />}
    <CrumbTitle title={space.title} />
  </>;
}

function CrumbSeparator() {
  return <span aria-hidden="true" style={{ color: 'var(--term-faint)', fontSize: 'var(--fs-sm)' }}>›</span>;
}

/** A crumb between SPACES and the title. */
function CrumbSegment({ title }: { title: string }) {
  return (
    <>
      <CrumbSeparator />
      <span title={title} style={{ color: 'var(--term-muted)', fontSize: 'var(--fs-md)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0, flexShrink: 1 }}>{title}</span>
    </>
  );
}

function CrumbTitle({ title }: { title: string }) {
  return (
    <>
      <CrumbSeparator />
      <span title={title} style={BREADCRUMB_TITLE_STYLE}>{title}</span>
    </>
  );
}

/**
 * A pane's caption with its own running background work in its badge. Each
 * caption reads its own, so one workflow's progress re-renders one caption,
 * not the top bar.
 */
function PaneCaptionWithWork({ workspaceId, ...props }: Omit<React.ComponentProps<typeof PaneCaption>, 'backgroundWork'> & { workspaceId: string | undefined }) {
  const work = usePaneWorkIndicator(props.nodeId, workspaceId);
  return <PaneCaption {...props} backgroundWork={work} />;
}

function BreadcrumbBackButton({
  onClick,
  title,
  children,
}: {
  onClick: () => void;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className="t-text-btn"
      style={{
        fontFamily: 'var(--font-mono, var(--ui-font))',
        fontSize: 'var(--fs-md)',
        WebkitAppRegion: 'no-drag',
      } as React.CSSProperties}
    >
      {children}
    </button>
  );
}
