import { focusPaneComposer } from './paneFocus';
import { markPaneEntrance } from './paneMotion';
import TerminalSettingsArea, { prefetchSettings } from './rail/SettingsMain';
import { deferredComponent } from '../deferredComponent';
import { useShellNavigation, type ShellLocation } from './useShellNavigation';
import { navigateToNode } from '../../state/navigateToNode';
import { pickReopenNodeId } from '../../state/conversationVisibility';
import { useLinkOpening } from './useLinkOpening';
import { useScheduledRunOpening } from './scheduled/useScheduledRunOpening';
import React, { useEffect, useInsertionEffect, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useChatActions, useChatPanes, useChatProjects, useChatNodeReader, useStructuralSelector } from '../../state/chatStore';
import { useDeletedNodeIds } from '../../state/nodeStatusHooks';
import { useTerminalColors } from './useTerminalColors';
import { AnimatePresence, animate, useMotionValue } from 'motion/react';
import { useSwipeTrack, type SwipeTrack } from '../../hooks/useEdgeSwipe';
import { useBackSwipe, useSystemBack } from '../../hooks/useBackNavigation';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { usePhonePaneLifecycle } from '../../state/usePhonePaneLifecycle';
import { prefersReducedMotion } from '../../hooks/useReducedMotion';
import { useUndoShortcut } from '../../hooks/useUndoShortcut';
import { escLayerOpen, modalOpen, useBackLayer } from '../../lib/backStack';
import { TRANSITION } from '../../motion/tokens';
import { cancelColorFades } from '../../motion/colorFades';
import { installTouchContextMenu } from '../../lib/touchContextMenu';
import TerminalSidebar, { narrowOverlayWidth } from './Sidebar';
import TerminalTopbar from './Topbar';
import { RemoteRecoveryDrawer, RemoteRecoveryIndicator } from '../RemoteRecoveryBanner';
import { RemoteAuthenticationDialog } from '../RemoteAuthenticationDialog';
import { RemoteServiceRecoveryMonitor } from '../RemoteServiceRecoveryMonitor';
import { useRemoteAuthentication } from '../../state/remoteAuthentication';
import WarmFailedBanner from './WarmFailedBanner';
import WorkspaceSyncNotice from './WorkspaceSyncNotice';
import ShellNotices from './ShellNotices';
import TerminalDashboard from './pages/Dashboard';
import TerminalHome from './pages/Home';
import { useHomePreload } from './home/useHomePreload';
import NewWorkspaceDialog from '../NewWorkspaceDialog';
import { useDictationShortcut } from '../../hooks/useDictationShortcut';
import { usePrefs } from '../../state/prefs';
import { DrawerShell } from '../ui/DrawerShell';
import { ModalShell } from '../ui/ModalShell';
import { buildCommands, type PageId } from '../../state/commands';
import { KEYMAP_COMMANDS, useKeymap, type KeymapCommandId } from '../../state/keymap';
import { loadKeyboardLayout } from '../../lib/chord';
import { dispatchShellCommand, isShellTextField } from './shellKeymap';
import { useCommandContext } from './useCommandContext';
import { leaveOverlaysEvent, navPageEvent } from '../../state/appEvents';
import type { MapView } from './pages/mapView';
import { PROFILE_PAGE_ENABLED } from '../../state/featureFlags';
import { setManageWorkspaceId, useManageWorkspaceId } from '../../state/manageRoute';
import { isLocalProject, projectConnectionId } from '../../config/backendConnections';
import { useUnifiedPages } from '../../state/unifiedPages';
import type { ChatNodeState } from '../../state/chatTypes';
import { PaneViewStateProvider } from './PaneViewState';
import { setDashboardUncovered, setPageUncovered, setPanePresenceDashboardVisible } from '../../state/panePresenceVisibility';
import { onOpenBackgroundWork, type OpenBackgroundWorkDetail } from './backgroundWork/backgroundWorkEvents';

import { REMOTE_DIAGNOSTIC_AGENT_EVENT, type DiagnosticAgentRequest } from '../../services/remoteDiagnosticAgent';
import { escapeClosesPanelOverPage, escapeIsForPage, isInAssistantPanel } from './escapeLayers';
import { isSystemWorkspace, withoutSystemWorkspaces } from '../../state/assistant/systemWorkspace';
import { useReturnFromSystemWorkspace } from '../../state/assistant/userWorkspace';
import { CreateSpaceDialog, OPEN_NATIVE_PAGE_EVENT, type NativePageRoute, type OpenNativePageRoute } from './spaces/SpacesPage';
import { SpacesSidebar, type SpacesSidebarCurrent } from './spaces/SpacesSidebar';
import { SpaceConversationWatcher } from './spaces/conversation/SpaceConversationWatcher';
import { CloseIcon } from './icons';
import { MemoryNotifications } from './settings/memory/MemoryNotifications';
import { CompanionPanelHost } from './companion/CompanionPanel';
import { CompanionTodayLine } from './companion/CompanionTodayLine';
import { CompanionNotifications } from './companion/CompanionNotifications';
import { BrowserTabStatus } from './BrowserTabStatus';
import { openTerminal } from './openTerminal';
import { openPaneFind } from './usePaneFindCommand';
import { getElectron, replayShellChord } from '../../lib/electronBridge';
import { closeCompanionPanel, openCompanionPanel, registerCompanionOpenSource, takeCompanionReturnFocus, toggleCompanionPanel } from '../../state/companion/companionPanel';
import { companionIsOff } from '../../state/companion/companionStore';
import { AreaRail, AreaTabs, type RailBadges } from './rail/AreaRail';
import { useRailBadges } from './rail/useRailBadges';
import { ScheduledSidebar } from './rail/AreaSidebars';
import type { SettingsLevel } from './rail/SettingsMain';
import { PhoneSettingsTitle } from './rail/PhoneSettingsMenu';
import { openScheduledHome, requestScheduledJobDetail, setScheduledRoute, useScheduledCrumb, useScheduledRoute } from './scheduled/scheduledNav';
import { OPEN_SETTINGS_SECTION_EVENT } from './scheduled/metaAgent/metaAgentNav';
import { useMetaAgentOverviewSnapshot } from '../../state/metaAgent/useMetaAgentOverview';
import { SpacesMetaChat, type SpacesChatView } from './spaces/metaChat/SpacesMetaChat';
import { ALL_TASKS, SPACES_HOME, areaForPage, entryPageForArea, type ShellArea, type SpacesHomeTarget } from '../../state/shellArea';
import { settingsPageForRequest, type SettingsPage } from './rail/settingsPages';
import { SETTINGS_WINDOW_WIDTH, type SettingsHeaderAction } from './pages/settings/settingsPhone';
import { SourcePopoverHost } from './source';
import { dismissSourceBack, openExactSourcePopover, openSourcePopover, registerSourceNavigator, requestComposerFocus, type SourceOrigin, type SourcePage } from '../../state/sourceNav/sourceNav';
import { onChatDraftRequest, onMichiSendRequest } from '../../state/chatDraftRequests';
import { useSpaceTopbar } from '../../state/pages/spaceTopbar';
import { useTimeSpentTracking } from '../../state/timeSpent/useTimeSpentTracking';
import { OPEN_WORKSPACE_HOME_EVENT, isWorkspaceHomeTarget, type WorkspaceHomeTarget } from '../../state/pages/workspaceHomeNav';
import { OPEN_ALL_TASKS_EVENT } from '../../state/pages/allTasksNav';
import { LoadingNote, useElapsed } from '../ui/Loading';
import { SKELETON_STILL_LOADING_MS } from '../../state/nodeMessagesSelfHeal';
import { ErrorDetails } from '../ui/ErrorDetails';
import { Button } from '../ui/controls';
import { botRouteCanBack, botRouteCanZoom, botRouteZoomed, dispatchBotRoute, getBotRoute, useBotRoute } from '../../state/bots/botRoute';
import { useNeedsYou, useWorkOpen } from '../../state/bots/workHooks';

function readSavedSpaceRoute(): NativePageRoute {
  try {
    const value = sessionStorage.getItem('michi.native-page-route');
    if (value) {
      const parsed = JSON.parse(value) as Partial<Extract<NativePageRoute, { type: 'space' }>>;
      if (typeof parsed.pageId === 'string' && typeof parsed.workspaceId === 'string' && typeof parsed.backendConnectionId === 'string') {
        return { type: 'space', pageId: parsed.pageId, workspaceId: parsed.workspaceId, backendConnectionId: parsed.backendConnectionId };
      }
    }
  } catch { /* session storage may be unavailable */ }
  return { type: 'spaces' };
}

const TerminalSpaces = React.lazy(() => import('./spaces/SpacesPage'));
const TerminalSpaceView = React.lazy(() => import('./spaces/SpaceView'));

/** A choice in the drawer may land a moment after the drawer closed (a workspace loading). */
const ROOT_CHOICE_MS = 1500;
const TerminalMap = deferredComponent<{ onNav: (page: PageId) => void; initialView?: MapView }>(() => import('./pages/Map'), <PageLoading />);
const ArtifactsDrawer = React.lazy(() => import('./ArtifactsDrawer'));
// On a backend with unified pages, the Artifacts command opens the page picker (docs/features/unified-pages.md).
const PagePicker = React.lazy(() => import('./pageview/PagePicker'));
const BackgroundWorkDrawer = React.lazy(() => import('./backgroundWork/BackgroundWorkDrawer'));
const TerminalWorkspaces = deferredComponent<{ onNav: (page: PageId) => void }>(() => import('./pages/Workspaces'), <PageLoading />);
const TerminalWorkspaceManage = React.lazy(() => import('./pages/WorkspaceManage'));
const TerminalProfile = React.lazy(() => import('./pages/Profile'));
const TerminalScheduled = React.lazy(() => import('./pages/Scheduled'));
const CommandPalette = React.lazy(() => import('./CommandPalette'));
// Bot mode (Settings › Experimental › Bots): loaded only while that is on, after the workspace loads (below),
// so its first visit renders at once.
const BotModeContent = deferredComponent(() => import('./bots/BotModeArea'), <PageLoading />);
const BotModeSidebar = deferredComponent(async () => ({ default: (await import('./bots/BotModeArea')).BotModeSidebar }), null);
const stepBotRouteBack = () => dispatchBotRoute({ type: 'back' });

/** A route's code on its way: nothing for a fast chunk, then one line where the page will be (ST-14). */
function PageLoading() {
  return <LoadingNote label="Loading…" inset="pane" />;
}

/** After hydration: the visible thread and the boot's own reads go first (as Home's and the sidebar's read-ahead). */
const BOTS_PRELOAD_DELAY_MS = 1500;

function LazyPage({ children }: { children: React.ReactNode }) {
  return <React.Suspense fallback={<PageLoading />}>{children}</React.Suspense>;
}

export default function TerminalShell() {
  const cssVars = useTerminalColors();
  // A long press on a touch screen opens the menu a right-click would.
  useEffect(() => installTouchContextMenu(), []);
  const [spaceRoute, setSpaceRoute] = useState<NativePageRoute>(readSavedSpaceRoute);
  const [page, setPage] = useState<PageId>(() => {
    const saved = readSavedSpaceRoute();
    return saved.type === 'space' ? 'space' : 'home';
  });
  const area = areaForPage(page);
  // The view Map opens on; `key` remounts an open Map when it changes.
  const [mapStart, setMapStart] = useState<{ view: MapView; key: number }>({ view: 'graph', key: 0 });
  // Settings › Experimental › Bots. Off: the Bots area is unreachable and leaves for Conversations if open (below).
  const botModeEnabled = usePrefs().prefs.enableBotMode;
  const [spacesHome, setSpacesHome] = useState<SpacesHomeTarget>(SPACES_HOME);
  // Settings reopens on the page it was left on (rail/settingsPages.ts).
  const [settingsPage, setSettingsPage] = useState<SettingsPage>('appearance');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsPresent, setSettingsPresent] = useState(false);
  // A phone's Settings drawer shows one level at a time: the page list, then
  // one page. Opening it plainly starts on the list; a request for one page
  // opens on that page. Back to the list once the drawer is gone.
  const [settingsView, setSettingsView] = useState<SettingsLevel>('menu');
  // A level open inside a Settings page (an item opened from Trash); the
  // phone's header Back closes it before it leaves the page.
  const settingsBackRef = React.useRef<(() => void) | null>(null);
  // A page's primary action (New skill) in the phone drawer's header.
  const [settingsAction, setSettingsAction] = useState<SettingsHeaderAction | null>(null);
  useEffect(() => {
    if (!settingsOpen && !settingsPresent) setSettingsView('menu');
  }, [settingsOpen, settingsPresent]);
  const scheduledRoute = useScheduledRoute();
  const scheduledJobId = scheduledRoute.kind === 'job' ? scheduledRoute.jobId : null;
  const scheduledCrumb = useScheduledCrumb();
  const metaAgentOverview = useMetaAgentOverviewSnapshot();
  // Managed jobs redirect to Pages (Scheduled does not list upkeep, Q8); their
  // intermediate route is not a destination to revisit with Back, even if opened before data loaded.
  const isScheduledJobLive = React.useCallback((jobId: string) =>
    metaAgentOverview.kind !== 'ready' || !metaAgentOverview.overview.managedJobIds?.includes(jobId), [metaAgentOverview]);
  useEffect(() => {
    const onSection = (event: Event) => {
      const requested = settingsPageForRequest((event as CustomEvent<{ section?: unknown }>).detail?.section);
      if (requested) {
        setSettingsPage(requested);
        setSettingsView('section');
        setSettingsOpen(true);
      }
    };
    window.addEventListener(OPEN_SETTINGS_SECTION_EVENT, onSection);
    return () => window.removeEventListener(OPEN_SETTINGS_SECTION_EVENT, onSection);
  }, []);
  const [createSpaceOpen, setCreateSpaceOpen] = useState(false);
  const lastConversationPageRef = React.useRef<PageId>(page);
  useEffect(() => { if (areaForPage(page) === 'conversations') lastConversationPageRef.current = page; }, [page]);
  useEffect(() => {
    if (!botModeEnabled && page === 'bots') setPage(entryPageForArea('conversations', lastConversationPageRef.current));
  }, [botModeEnabled, page]);
  React.useLayoutEffect(() => {
    setPanePresenceDashboardVisible(page === 'dashboard');
    return () => setPanePresenceDashboardVisible(false);
  }, [page]);
  const manageWorkspaceId = useManageWorkspaceId();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [artifactsOpen, setArtifactsOpen] = useState(false);
  /** The artifact the drawer opens once it is mounted (showArtifactInDrawer). */
  const [artifactRequest, setArtifactRequest] = useState<string | null>(null);
  const clearArtifactRequest = React.useCallback(() => setArtifactRequest(null), []);
  const [artifactsPresent, setArtifactsPresent] = useState(false);
  // What the Artifacts toggle opened: the drawer, or the page picker where the
  // workspace's backend keeps Artifacts as pages. A request for one artifact
  // (showArtifactInDrawer) is the drawer's either way.
  const [artifactsSurface, setArtifactsSurface] = useState<'drawer' | 'picker'>('drawer');
  const artifactsOpenRef = React.useRef(artifactsOpen);
  artifactsOpenRef.current = artifactsOpen;
  // Background work drawer: opened only by a user click (pane-title badge,
  // in-chat subagent/workflow card) through michi:open-background-work.
  const [backgroundWork, setBackgroundWork] = useState<{ request: OpenBackgroundWorkDetail; seq: number } | null>(null);
  const [backgroundWorkOpen, setBackgroundWorkOpen] = useState(false);
  const [backgroundWorkPresent, setBackgroundWorkPresent] = useState(false);
  // A drawer closed because something opened from it (an artifact in a pane,
  // Cite, a chat from Background work) goes in one frame: panel and scrim
  // unmount with the close (TR-39). Every other close slides out. The next
  // opening clears the mark, in the same update.
  const [artifactsCut, setArtifactsCut] = useState(false);
  const [backgroundWorkCut, setBackgroundWorkCut] = useState(false);
  const closeArtifactsAtOnce = React.useCallback(() => { setArtifactsCut(true); setArtifactsOpen(false); }, []);
  const closeBackgroundWorkAtOnce = React.useCallback(() => { setBackgroundWorkCut(true); setBackgroundWorkOpen(false); }, []);
  const remoteAuthenticationOpen = !!useRemoteAuthentication();
  const [remoteRecoveryOpen, setRemoteRecoveryOpen] = useState(false);
  const [remoteRecoveryPresent, setRemoteRecoveryPresent] = useState(false);
  const [remoteRecoveryCut, setRemoteRecoveryCut] = useState(false);
  const openRemoteRecovery = React.useCallback(() => { setRemoteRecoveryCut(false); setRemoteRecoveryOpen(true); }, []);
  const closeRemoteRecovery = React.useCallback(() => setRemoteRecoveryOpen(false), []);
  // Branches/Map are thread-scoped views (and Workspaces a picker): a
  // second click on the same nav target — or a second ⌘M/⌘O — drops back to
  // the conversation. Fixed destination on purpose: "back" means "back to the
  // thread", not browser-style history.
  const handleNav = React.useCallback((p: PageId) => {
    // Old navigation events may still refer to the removed All threads page.
    if (p === 'threads') p = 'home';
    if (p === 'bots' && !botModeEnabled) return;
    // The Overview page was folded into Map › Doc; requests for it open Doc
    // (remounting an open Map so it switches view rather than toggling shut).
    if (p === 'branches') {
      setSettingsOpen(false);
      setMapStart((s) => ({ view: 'doc', key: s.key + 1 }));
      setPage('map');
      return;
    }
    if (p === 'map') setMapStart((s) => (s.view === 'graph' ? s : { view: 'graph', key: s.key + 1 }));
    if (p === 'settings') { setSettingsOpen(open => !open); return; }
    // Trash, Archived and Skills are Settings pages; requests name them as pages.
    if (p === 'trash' || p === 'archived' || p === 'skills') {
      setSettingsPage(p);
      setSettingsView('section');
      setSettingsOpen(true);
      return;
    }
    setSettingsOpen(false);
    const TOGGLE_PAGES: PageId[] = ['map', 'workspaces'];
    if (p === 'spaces') {
      const route: NativePageRoute = { type: 'spaces' };
      setSpacesHome(SPACES_HOME);
      setSpaceRoute(route);
      try { sessionStorage.setItem('michi.native-page-route', JSON.stringify(route)); } catch { /* optional session restore */ }
    }
    setPage((current) => (TOGGLE_PAGES.includes(p) && current === p ? 'dashboard' : p));
  }, [botModeEnabled]);
  const openSpaceRoute = React.useCallback((route: NativePageRoute) => {
    setSpaceRoute(route);
    setPage(route.type === 'space' ? 'space' : 'spaces');
    try { sessionStorage.setItem('michi.native-page-route', JSON.stringify(route)); } catch { /* optional session restore */ }
  }, []);
  const selectArea = React.useCallback((next: ShellArea) => {
    if (next === 'settings') { handleNav('settings'); return; }
    setSettingsOpen(false);
    if (next === 'spaces') { handleNav('spaces'); return; }
    if (next === 'bots') { handleNav('bots'); return; }
    if (next === 'scheduled') openScheduledHome();
    setPage(entryPageForArea(next, lastConversationPageRef.current));
  }, [handleNav]);
  React.useEffect(() => {
    const onOpenPage = (event: Event) => {
      const detail = (event as CustomEvent<OpenNativePageRoute>).detail;
      if (!detail || typeof detail.pageId !== 'string' || typeof detail.workspaceId !== 'string' || typeof detail.backendConnectionId !== 'string') return;
      openSpaceRoute({ type: 'space', ...detail });
    };
    window.addEventListener(OPEN_NATIVE_PAGE_EVENT, onOpenPage);
    return () => window.removeEventListener(OPEN_NATIVE_PAGE_EVENT, onOpenPage);
  }, [openSpaceRoute]);
  const openWorkspaceHome = React.useCallback((target: WorkspaceHomeTarget) => {
    setSpacesHome({ kind: 'workspace', workspaceId: target.workspaceId, backendConnectionId: target.backendConnectionId });
    setPage('spaces');
  }, []);
  React.useEffect(() => {
    const onRequest = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (!isWorkspaceHomeTarget(detail)) return;
      event.preventDefault();
      openWorkspaceHome(detail);
    };
    window.addEventListener(OPEN_WORKSPACE_HOME_EVENT, onRequest);
    return () => window.removeEventListener(OPEN_WORKSPACE_HOME_EVENT, onRequest);
  }, [openWorkspaceHome]);
  const openAllTasks = React.useCallback(() => {
    setSpacesHome(ALL_TASKS);
    setPage('spaces');
  }, []);
  React.useEffect(() => {
    window.addEventListener(OPEN_ALL_TASKS_EVENT, openAllTasks);
    return () => window.removeEventListener(OPEN_ALL_TASKS_EVENT, openAllTasks);
  }, [openAllTasks]);
  const [newWsOpen, setNewWsOpen] = useState(false);

  // No dialog the shell owns lies over the page.
  const noShellDialog = !paletteOpen && !settingsOpen && !settingsPresent && !artifactsOpen && !artifactsPresent
    && !backgroundWorkOpen && !backgroundWorkPresent && !newWsOpen && !remoteAuthenticationOpen && !remoteRecoveryOpen && !remoteRecoveryPresent;
  // The Dashboard is up and no dialog lies over it.
  const nativeSurfacesVisible = page === 'dashboard' && noShellDialog;
  useEffect(() => {
    document.documentElement.dataset.nativeSurfacesVisible = String(nativeSurfacesVisible);
    window.dispatchEvent(new CustomEvent('michi:native-surfaces-visible', { detail: { visible: nativeSurfacesVisible } }));
  }, [nativeSurfacesVisible]);
  const {
    activeProject, selection,
    treeSelection,
    projects, hydrated, hydrationError, retryHydration,
  } = useChatProjects();
  // A failed first read can be a backend still starting: say it can't be reached only once loading is slow.
  const startupSlow = useElapsed(hydrated ? null : SKELETON_STILL_LOADING_MS);
  const unifiedPages = useUnifiedPages(activeProject ? projectConnectionId(activeProject) : null);
  const unifiedPagesRef = React.useRef(unifiedPages);
  unifiedPagesRef.current = unifiedPages;
  useEffect(() => { if (hydrated) return prefetchSettings(); }, [hydrated]);
  // Home's greeting and cards are ready before its first visit (Home reads its own while open).
  useHomePreload(hydrated && page !== 'home');
  // So are the Bots area's code and its Bots, kept current from then on for the rail's count (their conversations: useSidebarPreload).
  const [botsAhead, setBotsAhead] = useState(false);
  useEffect(() => {
    if (!hydrated || !botModeEnabled) return;
    const timer = window.setTimeout(() => {
      void BotModeContent.preload();
      void BotModeSidebar.preload();
      setBotsAhead(true);
    }, BOTS_PRELOAD_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [hydrated, botModeEnabled]);
  useWorkOpen(botsAhead && botModeEnabled);
  const { openPanes, tabPanes, focusedPane, zoomedPane, paneItems } = useChatPanes();
  // A phone shows one pane at a time: nothing to zoom. It also lays the
  // <name> panel over the page (narrowMode below is the same predicate).
  const phoneLayout = usePhoneLayout();
  usePhonePaneLifecycle(phoneLayout);
  // What Pages shows, for the panel's messages from there (DESIGN-v2 §1.3) and the topbar's crumb.
  const spacesChatView = React.useMemo<SpacesChatView>(() => {
    if (page === 'space' && spaceRoute.type === 'space') {
      return { kind: 'page', backendConnectionId: spaceRoute.backendConnectionId, workspaceId: spaceRoute.workspaceId, pageId: spaceRoute.pageId };
    }
    if (spacesHome.kind === 'workspace') {
      return { kind: 'workspace', workspaceId: spacesHome.workspaceId, name: projects.find((p) => p.id === spacesHome.workspaceId)?.name ?? 'Workspace' };
    }
    return { kind: 'home' };
  }, [page, spaceRoute, spacesHome, projects]);
  // Single-page mode hides every tab but the page; cycling and reopening
  // still treat all of them as open.
  const slotPanes = tabPanes ?? openPanes;
  const chatActions = useChatActions();
  const readCommandNode = useChatNodeReader();
  const {
    createProject,
    enterChatsWorkspace,
    createThread,
    sendMessage,
    focusPane,
    zoomPane,
    closePane,
    openPane,
    openLauncherPane,
    createBlankChild,
    clearSelection,
    clearTreeSelection,
    selectAllTrees,
    openPaneInTree,
    activateTree,
    setFocusedNodeId,
    selectProject,
    revealBackendNode,
    dispatch: chatDispatch,
    openTerminalPane,
  } = chatActions;
  const location = React.useMemo<ShellLocation>(() => ({
    page, spaceRoute, spacesHome, scheduledRoute,
    chat: page === 'dashboard' && focusedPane && activeProject?.activeTreeId && activeProject.chatIds.includes(focusedPane)
      ? { nodeId: focusedPane, projectId: activeProject.id, treeId: activeProject.activeTreeId } : null,
  }), [page, spaceRoute, spacesHome, scheduledRoute, focusedPane, activeProject]);
  const restoreLocation = React.useCallback((target: ShellLocation) => {
    setSettingsOpen(false);
    setSpaceRoute(target.spaceRoute);
    setSpacesHome(target.spacesHome);
    if (target.page === 'scheduled') setScheduledRoute(target.scheduledRoute);
    setPage(target.page);
    if (target.page === 'space' || target.page === 'spaces') {
      try { sessionStorage.setItem('michi.native-page-route', JSON.stringify(target.page === 'space' ? target.spaceRoute : { type: 'spaces' })); } catch { /* optional session restore */ }
    }
  }, []);
  const deletedNodeIds = useDeletedNodeIds();
  const isChatLive = React.useCallback((entry: { nodeId: string; projectId: string }) => {
    const project = projects.find(item => item.id === entry.projectId);
    return !!project && !project.deletedAt && project.chatIds.includes(entry.nodeId) && !deletedNodeIds.has(entry.nodeId);
  }, [projects, deletedNodeIds]);
  const navigationDeps = React.useMemo(() => ({
    projects, activeProjectId: activeProject?.id ?? null, selectProject, openPane, openPaneInTree, activateTree, setFocusedNodeId,
  }), [projects, activeProject?.id, selectProject, openPane, openPaneInTree, activateTree, setFocusedNodeId]);
  const navigation = useShellNavigation({
    location, hydrated, restore: restoreLocation, isChatLive, isScheduledJobLive, deps: navigationDeps,
  });
  const { canBack: canNavBack, canForward: canNavForward, onBack: navBack, onForward: navForward } = navigation;
  // Map shows the active workspace's thread: with the
  // assistant's hidden workspace active it returns to the user's (as Home does).
  useReturnFromSystemWorkspace(page === 'map', activeProject, projects, selectProject);
  useLinkOpening();
  // Source links jump from Spaces to a conversation; the shell knows what Spaces
  // shows (for "Back to <page>") and how to return to it.
  const spaceTopbar = useSpaceTopbar();
  // Profile › time: what is in front of the user.
  const timePage = React.useMemo(() => (page === 'space' && spaceRoute.type === 'space'
    ? { backendConnectionId: spaceRoute.backendConnectionId, workspaceId: spaceRoute.workspaceId, pageId: spaceRoute.pageId, title: spaceTopbar?.title ?? '' }
    : null), [page, spaceRoute, spaceTopbar?.title]);
  useTimeSpentTracking({ hydrated, dashboardInFront: nativeSurfacesVisible, activeProject: activeProject ?? null, focusedPane, paneItems, page: timePage });
  const sourceOriginRef = React.useRef<SourceOrigin | null>(null);
  sourceOriginRef.current = page === 'space' && spaceRoute.type === 'space'
    ? { kind: 'page', backendConnectionId: spaceRoute.backendConnectionId, workspaceId: spaceRoute.workspaceId, pageId: spaceRoute.pageId, title: spaceTopbar?.title ?? 'page' }
    : page === 'spaces' && spacesHome.kind === 'workspace'
      ? { kind: 'workspace', backendConnectionId: spacesHome.backendConnectionId, workspaceId: spacesHome.workspaceId, title: projects.find((p) => p.id === spacesHome.workspaceId)?.name ?? 'Workspace' }
      : page === 'spaces' && spacesHome.kind === 'all-tasks' ? { kind: 'all-tasks', title: 'All tasks' }
      : page === 'spaces' ? { kind: 'home', title: 'Home' } : null;
  const returnToOriginRef = React.useRef<(origin: SourceOrigin) => void>(() => {});
  returnToOriginRef.current = (origin) => {
    if (origin.kind === 'page') openSpaceRoute({ type: 'space', backendConnectionId: origin.backendConnectionId, workspaceId: origin.workspaceId, pageId: origin.pageId });
    else if (origin.kind === 'workspace') { setSpacesHome({ kind: 'workspace', backendConnectionId: origin.backendConnectionId, workspaceId: origin.workspaceId }); setPage('spaces'); }
    else if (origin.kind === 'all-tasks') openAllTasks();
    else handleNav('spaces');
  };
  React.useEffect(() => registerSourceNavigator({
    currentOrigin: () => sourceOriginRef.current,
    reveal: revealBackendNode,
    returnTo: (origin) => returnToOriginRef.current(origin),
  }), [revealBackendNode]);
  React.useEffect(() => { if (area === 'spaces') dismissSourceBack(); }, [area]);
  const openSpaceSource = React.useCallback((source: { nodeId: string; turnId: string; assistantId: string }) => {
    if (spaceRoute.type !== 'space') return false;
    return openExactSourcePopover(spaceRoute, source, { page: { ...spaceRoute, title: spaceTopbar?.title ?? 'page' } });
  }, [spaceRoute, spaceTopbar?.title]);
  // In Pages a conversation link in the panel opens its source popover over
  // the page, so the user stays in Pages; elsewhere it opens the conversation
  // (DESIGN-v2 §1.4). Registered only while Pages is the area on screen.
  const spacesSourcePageRef = React.useRef<SourcePage | null>(null);
  spacesSourcePageRef.current = page === 'space' && spaceRoute.type === 'space'
    ? { backendConnectionId: spaceRoute.backendConnectionId, workspaceId: spaceRoute.workspaceId, pageId: spaceRoute.pageId, title: spaceTopbar?.title ?? 'page' }
    : null;
  React.useEffect(() => {
    if (area !== 'spaces') return undefined;
    return registerCompanionOpenSource('spaces', (target: { kind: string; id: string; messageId?: string }) => {
      if (target.kind !== 'node') return false;
      openSourcePopover({
        target: { backendConnectionId: 'local', nodeId: target.id, messageId: target.messageId ?? null },
        page: spacesSourcePageRef.current,
      });
      return true;
    });
  }, [area]);
  const [diagnosticRequest, setDiagnosticRequest] = useState<{ projectId: string; request: DiagnosticAgentRequest } | null>(null);
  const diagnosticPending = React.useRef(false);
  useEffect(() => {
    const handle = (event: Event) => {
      const request = (event as CustomEvent<DiagnosticAgentRequest>).detail;
      event.preventDefault();
      if (diagnosticPending.current) { request.reject(new Error('A diagnostic conversation is already opening.')); return; }
      diagnosticPending.current = true;
      void enterChatsWorkspace().then(projectId => setDiagnosticRequest({ projectId, request })).catch(error => {
        diagnosticPending.current = false; request.reject(error instanceof Error ? error : new Error(String(error)));
      });
    };
    window.addEventListener(REMOTE_DIAGNOSTIC_AGENT_EVENT, handle);
    return () => window.removeEventListener(REMOTE_DIAGNOSTIC_AGENT_EVENT, handle);
  }, [enterChatsWorkspace]);
  useEffect(() => {
    if (!diagnosticRequest || !diagnosticPending.current || activeProject?.id !== diagnosticRequest.projectId) return;
    diagnosticPending.current = false;
    setDiagnosticRequest(null);
    const { request } = diagnosticRequest;
    try {
      if (request.cancelled) return;
      if (!isLocalProject(activeProject)) throw new Error('Diagnostics require a local workspace.');
      const nodeId = createThread();
      if (!nodeId) throw new Error('Could not create a local diagnostic conversation.');
      sendMessage(nodeId, request.prompt, request.binding);
      setSettingsOpen(false); setNewWsOpen(false); setRemoteRecoveryOpen(false); setPage('dashboard');
      request.resolve();
    } catch (error) { request.reject(error instanceof Error ? error : new Error(String(error))); }
  }, [diagnosticRequest, activeProject, createThread, sendMessage]);
  // Settings › Delegation's "with agent": the words wait in that chat's composer, or a new one's, with Settings closed.
  useEffect(() => onChatDraftRequest(({ text, nodeId }) => {
    const target = nodeId ?? createThread();
    if (!target) return;
    // A new chat's composer holds the words as given, the space to type after included; a chat's own draft keeps what it had above them.
    chatDispatch(nodeId
      ? { type: 'append-composer-line', nodeId, text }
      : { type: 'set-composer-draft', nodeId: target, draft: { value: text, mentions: [] } });
    setSettingsOpen(false);
    setPage('dashboard');
    if (nodeId) focusPane(nodeId);
    requestComposerFocus(target);
  }), [createThread, chatDispatch, focusPane]);
  // Settings hands words to Michi's own conversation: it closes, and the Michi panel sends them.
  useEffect(() => onMichiSendRequest((text) => {
    setSettingsOpen(false);
    openCompanionPanel({ send: text });
  }), []);
  useScheduledRunOpening({ hydrated, onNav: handleNav });
  const { prefs, setPref } = usePrefs();
  useDictationShortcut(prefs.dictationShortcut);
  const drawerMotion = prefs.reduceMotion ? 'instant' as const : 'standard' as const;

  const focusedLastMessageId = useStructuralSelector(
    React.useCallback((nodesMap: Record<string, ChatNodeState>) => {
      if (!focusedPane) return undefined;
      const messages = nodesMap[focusedPane]?.messages;
      return messages?.[messages.length - 1]?.id;
    }, [focusedPane]),
  );
  const reopenCandidate = useStructuralSelector(
    React.useCallback(
      (nodesMap: Record<string, ChatNodeState>) => (activeProject ? pickReopenNodeId(activeProject.chatIds, slotPanes, nodesMap) : null),
      [activeProject, slotPanes],
    ),
  );

  // Pause all CSS animations when the tab is hidden (GPU idle).
  useEffect(() => {
    const sync = () => {
      if (document.hidden) document.documentElement.setAttribute('data-page-hidden', '');
      else document.documentElement.removeAttribute('data-page-hidden');
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      document.documentElement.removeAttribute('data-page-hidden');
    };
  }, []);

  // Mirror palette vars onto <html> so portal-rendered popups (SelectionActions
  // renders into document.body) can still resolve var(--term-*). An insertion
  // effect, with the commit that restyles the shell: written after paint, they
  // restyled every element a second time.
  useInsertionEffect(() => {
    const root = document.documentElement;
    const keys = Object.keys(cssVars);
    for (const k of keys) root.style.setProperty(k, cssVars[k]);
    return () => {
      for (const k of keys) root.style.removeProperty(k);
    };
  }, [cssVars]);
  const paintedVars = useRef(cssVars);
  useLayoutEffect(() => {
    if (paintedVars.current === cssVars) return;
    paintedVars.current = cssVars;
    cancelColorFades();
  }, [cssVars]);

  // ⌘Z undoes the user's newest action (state/undoStack.ts); a text field keeps it for its own newer typing.
  useUndoShortcut(hydrated && !settingsOpen && !remoteAuthenticationOpen && !remoteRecoveryOpen);

  const keymap = useKeymap();
  const closePalette = React.useCallback(() => setPaletteOpen(false), []);
  const commandContext = useCommandContext(page, handleNav, closePalette, { ...chatActions, activeProject, selection, focusedPane }, readCommandNode);
  useEffect(() => {
    const load = () => { void loadKeyboardLayout(); };
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, []);

  // Capture commands survive widgets that stop bubbling, including the
  // desktop bridge's replay of keys from browser panes and iframes. A layout
  // effect, as the other key listener below: once the shell is on screen, its keys work.
  React.useLayoutEffect(() => {
    const onChord = (e: KeyboardEvent) => {
      if (remoteAuthenticationOpen || remoteRecoveryOpen) return;
      dispatchShellCommand(e, keymap, document.activeElement, 'capture', {
        'nav.settings': () => { e.preventDefault(); setSettingsOpen(open => !open); },
        ...(!settingsOpen && hydrated ? {
          'palette.toggle': () => { e.preventDefault(); setPaletteOpen(open => !open); },
          'companion.ask': () => { e.preventDefault(); if (!companionIsOff()) toggleCompanionPanel('chat'); },
          'companion.today': () => { e.preventDefault(); if (!companionIsOff()) toggleCompanionPanel('today'); },
        } : {}),
      });
    };
    window.addEventListener('keydown', onChord, true);
    return () => window.removeEventListener('keydown', onChord, true);
  }, [hydrated, keymap, remoteAuthenticationOpen, remoteRecoveryOpen, settingsOpen]);
  React.useLayoutEffect(() => getElectron()?.onShellShortcut?.(replayShellChord), []);

  // ⌘T's New pane lands in the active workspace; the assistant's is hidden.
  const newPaneOpens = !!activeProject && !isSystemWorkspace(activeProject);
  React.useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (remoteAuthenticationOpen || remoteRecoveryOpen || settingsOpen) return;
      const focus = document.activeElement;
      const typing = isShellTextField(focus);
      const toggleSidebar = () => {
        if (page === 'profile') return;
        e.preventDefault();
        setPref('sidebarCollapsed', !prefs.sidebarCollapsed);
      };
      // Shell preferences are safe before hydration; workspace commands are not.
      if (!hydrated) {
        dispatchShellCommand(e, keymap, focus, 'bubble', {
          'sidebar.toggle': () => { e.preventDefault(); setPref('sidebarCollapsed', !prefs.sidebarCollapsed); },
        });
        return;
      }
      const cyclePane = (backwards: boolean) => {
        if (slotPanes.length < 2) return;
        e.preventDefault();
        const cur = focusedPane ? slotPanes.indexOf(focusedPane) : 0;
        const next = slotPanes[(cur + (backwards ? -1 : 1) + slotPanes.length) % slotPanes.length];
        focusPane(next);
        requestAnimationFrame(() => {
          focusPaneComposer(document.querySelector(`.terminal-dashboard > [data-node-id="${CSS.escape(next)}"] .terminal-pane__transcript`));
        });
      };
      const handlers: Partial<Record<KeymapCommandId, () => void>> = {
        'pane.next': () => cyclePane(false),
        'pane.previous': () => cyclePane(true),
        'artifacts.toggle': () => { e.preventDefault(); window.dispatchEvent(new CustomEvent('michi:toggle-artifacts')); },
        'pane.find': () => {
          if (!focusedPane) return;
          e.preventDefault();
          openPaneFind(focusedPane);
        },
        'pane.close': () => {
          if (isInAssistantPanel(focus)) { e.preventDefault(); closeCompanionPanel(); }
          else if (focusedPane) { e.preventDefault(); closePane(focusedPane); }
        },
        'pane.zoom': () => {
          if (page === 'bots' && !phoneLayout && !isInAssistantPanel(focus) && botRouteCanZoom(getBotRoute())) {
            e.preventDefault();
            dispatchBotRoute({ type: 'zoom', on: !botRouteZoomed(getBotRoute()) });
            return;
          }
          if (page !== 'dashboard' || phoneLayout || tabPanes || isInAssistantPanel(focus)) return;
          const strip = openPanes.filter((id) => paneItems[id]?.kind !== 'browser');
          if (zoomedPane) { e.preventDefault(); zoomPane(null); }
          else if (focusedPane && strip.length > 1 && strip.includes(focusedPane)) { e.preventDefault(); zoomPane(focusedPane); }
        },
        'nav.back': () => { e.preventDefault(); if (canNavBack) navBack(); },
        'nav.forward': () => { e.preventDefault(); if (canNavForward) navForward(); },
        'thread.new': () => { e.preventDefault(); setPage('home'); },
        'pane.new': () => {
          e.preventDefault();
          if (!newPaneOpens) { setPage('home'); return; }
          if (typing) (focus as HTMLElement).blur();
          try { openLauncherPane(); setPage('dashboard'); }
          catch (error) { toast.error(error instanceof Error ? error.message : 'Unable to open pane'); }
        },
        'branch.blank': () => {
          const assistantPane = !!focusedPane && projects.some((p) => isSystemWorkspace(p) && p.chatIds.includes(focusedPane));
          if (!focusedPane || assistantPane) return;
          e.preventDefault();
          if (typing) (focus as HTMLElement).blur();
          void createBlankChild(focusedPane, { anchorMessageId: focusedLastMessageId })
            .then(() => setPage('dashboard')).catch(() => {});
        },
        'action.terminal': () => { e.preventDefault(); openTerminal(openTerminalPane); },
        'sidebar.toggle': toggleSidebar,
        'sidebar.lens': () => {
          if (page === 'profile') return;
          e.preventDefault();
          setPref('sidebarView', prefs.sidebarView === 'activity' ? 'structure' : 'activity');
          if (prefs.sidebarCollapsed) setPref('sidebarCollapsed', false);
        },
        'nav.profile': () => { if (PROFILE_PAGE_ENABLED) { e.preventDefault(); setPage('profile'); } },
        'pane.reopen': () => {
          if (!reopenCandidate) return;
          e.preventDefault();
          navigateToNode(navigationDeps, reopenCandidate, activeProject?.id);
          setPage('dashboard');
        },
        'nav.home': () => { e.preventDefault(); setPage('home'); },
        'nav.dashboard': () => { e.preventDefault(); setPage('dashboard'); },
        'nav.map': () => { e.preventDefault(); handleNav('map'); },
        'nav.workspaces': () => { e.preventDefault(); handleNav('workspaces'); },
      };
      // Commands without a default run the palette's
      // exact row only while offered. Build these rows lazily on the key press.
      for (const command of KEYMAP_COMMANDS) {
        if (command.default !== null) continue;
        handlers[command.id] = () => {
          const row = buildCommands(commandContext(), keymap).find(row => row.id === command.id);
          if (row) { e.preventDefault(); row.run(); }
        };
      }
      if (dispatchShellCommand(e, keymap, focus, 'bubble', handlers)) return;
      if (typing) return;
      // In a narrow window (the phone layout) the <name> panel lies over the
      // page: the page's Esc closes it first. Docked beside the page it stays
      // (only an Esc inside it closes it) and the page's Esc goes on below
      // (DESIGN-v2 §1.2).
      if (phoneLayout && escapeClosesPanelOverPage(e)) {
        e.preventDefault();
        closeCompanionPanel();
        return;
      }
      // What follows (clearing the selection, leaving the page) is for an Esc
      // on the page itself: not one pressed in the panel or that another
      // layer took, nor while a menu, a dialog or another Esc layer is open,
      // whose own listener may run after this one.
      if (e.key === 'Escape' && !escapeIsForPage(e, 'all')) return;
      // Escape clears both node- and tree-level selection. They can coexist
      // (for example after selecting in Map, then entering manage mode), so
      // clear both in one pass instead of returning after the first set.
      if (e.key === 'Escape' && (selection.size > 0 || treeSelection.size > 0)) {
        e.preventDefault();
        if (selection.size > 0) clearSelection();
        if (treeSelection.size > 0) clearTreeSelection();
        return;
      }
      if (e.key === 'Escape' && page === 'bots' && !phoneLayout && botRouteZoomed(getBotRoute())) {
        e.preventDefault();
        dispatchBotRoute({ type: 'zoom', on: false });
        return;
      }
      // Escape exits the thread-scoped fullscreen Map back to the
      // conversation — same destination as the topbar's
      // ‹ back crumb. Runs after the selection branch so a first Esc on the
      // Map clears the selection and a second one leaves the page.
      if (e.key === 'Escape' && page === 'map') {
        e.preventDefault();
        setPage('dashboard');
        return;
      }
      // ⌘A selects trees; typing and undo shortcuts do not belong to the keymap.
      const meta = e.metaKey !== e.ctrlKey;
      if (meta && !e.shiftKey && (e.key === 'a' || e.key === 'A') && treeSelection.size > 0) {
        e.preventDefault();
        selectAllTrees();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hydrated, keymap, commandContext, page, openPanes, slotPanes, focusedPane, zoomedPane, zoomPane, phoneLayout, tabPanes, paneItems, focusedLastMessageId, reopenCandidate, navigationDeps, activeProject?.id, newPaneOpens, focusPane, closePane, openLauncherPane, createBlankChild, selection, clearSelection, treeSelection, clearTreeSelection, selectAllTrees, prefs.sidebarCollapsed, prefs.sidebarView, setPref, handleNav, navBack, navForward, canNavBack, canNavForward, remoteAuthenticationOpen, remoteRecoveryOpen, settingsOpen, projects, openTerminalPane]);

  useEffect(() => {
    const onEvt = () => { if (hydrated) setNewWsOpen(true); };
    window.addEventListener('michi:open-new-workspace', onEvt as EventListener);
    return () => window.removeEventListener('michi:open-new-workspace', onEvt as EventListener);
  }, [hydrated]);

  useEffect(() => {
    const onEvt = (event: CustomEvent<{ artifactId?: string } | null>) => {
      if (!hydrated) return;
      const artifactId = event.detail?.artifactId;
      setArtifactRequest(artifactId ?? null);
      setArtifactsCut(false);
      const opening = !!artifactId || !artifactsOpenRef.current;
      artifactsOpenRef.current = opening;
      if (opening) setArtifactsSurface(artifactId || !unifiedPagesRef.current ? 'drawer' : 'picker');
      setArtifactsOpen(opening);
    };
    window.addEventListener('michi:toggle-artifacts', onEvt as EventListener);
    return () => window.removeEventListener('michi:toggle-artifacts', onEvt as EventListener);
  }, [hydrated]);

  useEffect(() => onOpenBackgroundWork((request) => {
    if (!hydrated) return;
    setBackgroundWork((current) => ({ request, seq: (current?.seq ?? 0) + 1 }));
    setBackgroundWorkCut(false);
    setBackgroundWorkOpen(true);
  }), [hydrated]);
  // The drawer shows one conversation of the active workspace. Once the
  // active workspace changes or no longer owns it (moved, removed), the
  // request no longer applies: close the drawer rather than show the old
  // conversation inside another workspace.
  const backgroundWorkOwned = !!backgroundWork && !!activeProject
    && activeProject.chatIds.includes(backgroundWork.request.nodeId);
  const backgroundWorkShown = backgroundWorkOpen && backgroundWorkOwned;
  useEffect(() => {
    if (backgroundWorkOpen && !backgroundWorkOwned) setBackgroundWorkOpen(false);
  }, [backgroundWorkOpen, backgroundWorkOwned]);

  useEffect(() => navPageEvent.subscribe(({ page }) => {
    if (page === 'settings') setSettingsOpen(true);
    else handleNav(page);
  }), [handleNav]);

  useEffect(() => {
    const onOpenManage = (e: Event) => {
      const detail = (e as CustomEvent<{ projectId?: string }>).detail;
      if (!detail?.projectId) return;
      setManageWorkspaceId(detail.projectId);
      handleNav('workspace-manage');
    };
    window.addEventListener('michi:open-workspace-manage', onOpenManage as EventListener);
    return () => window.removeEventListener('michi:open-workspace-manage', onOpenManage as EventListener);
  }, [handleNav]);

  // With no workspace of their own the user starts in Chats (quick chat): a
  // workspace is made only when they ask for one, and Home's composer needs a
  // workspace to send into. Trashed workspaces still count, so a Chats in
  // Trash is not brought back. Waits for first-run setup, which only shows
  // while there are no workspaces and treats any workspace as set up.
  // The assistant's system workspace isn't one of the user's.
  const userProjectCount = React.useMemo(() => withoutSystemWorkspaces(projects).length, [projects]);
  const needsChats = hydrated && userProjectCount === 0 && prefs.onboardingCompletedAt != null;
  useEffect(() => {
    if (needsChats) void enterChatsWorkspace();
  }, [needsChats, enterChatsWorkspace]);

  const narrowMode = usePhoneLayout();
  const [narrowOverlayOpen, setNarrowOverlayOpen] = useState(false);
  // In the phone layout the Michi panel lies over the page, which then takes
  // no focus (TR-43). A close hands focus back only once the page is live
  // again, since focus() into an inert page does nothing.
  const [companionShown, setCompanionShown] = useState(false);
  const pageUnderPanel = narrowMode && companionShown;
  // Under the phone drawer, which is modal, the page takes no focus either.
  // It goes inert once the drawer has slid in and comes back once it has slid
  // out: inert (and pointer-events) restyles the whole page, which in the
  // frame a slide starts holds the slide back. Until then the scrim takes
  // every tap. A choice inside the drawer hides it at once and the page is
  // live in that same commit, so what the choice opens can take the focus.
  const [drawerCovers, setDrawerCovers] = useState(false);
  const drawerChoiceRef = React.useRef(false);
  if (drawerCovers && (!narrowMode || (!narrowOverlayOpen && drawerChoiceRef.current))) setDrawerCovers(false);
  const pageUnderDrawer = narrowMode && drawerCovers;
  // What the panes show is in front of the user (a failure there counts as seen, useFailureSeen),
  // and so is what another page shows, Bot mode's conversations among it.
  React.useLayoutEffect(() => {
    setDashboardUncovered(nativeSurfacesVisible && !pageUnderPanel && !pageUnderDrawer);
    setPageUncovered(noShellDialog && !pageUnderPanel && !pageUnderDrawer);
    return () => {
      setDashboardUncovered(false);
      setPageUncovered(false);
    };
  }, [nativeSurfacesVisible, noShellDialog, pageUnderPanel, pageUnderDrawer]);
  React.useLayoutEffect(() => {
    if (!pageUnderPanel) takeCompanionReturnFocus()?.focus({ preventScroll: true });
  }, [pageUnderPanel]);
  // The phone's page Back: what was opened from within the page since the
  // last destination picked in the drawer, which starts afresh as a tab
  // does. With nothing to go back to, a back swipe opens the drawer. A
  // destination is a root when it changed with the drawer open, or as the
  // first change after a choice in it (which closes it at once). Home is
  // always one, however it was reached (the topbar's +, a deleted thread).
  const overlayOpenRef = React.useRef(narrowOverlayOpen);
  const overlayChoiceAtRef = React.useRef(-Infinity);
  const noteOverlayChoice = React.useCallback(() => {
    overlayChoiceAtRef.current = performance.now();
    // The shell closes the drawer within the choosing click or key (Sidebar's choseInDrawerRef).
    drawerChoiceRef.current = true;
    window.setTimeout(() => { drawerChoiceRef.current = false; }, 0);
  }, []);
  const isRootNavigation = React.useCallback((to: ShellLocation) => {
    const root = to.page === 'home' || overlayOpenRef.current || performance.now() - overlayChoiceAtRef.current < ROOT_CHOICE_MS;
    overlayChoiceAtRef.current = -Infinity;
    return root;
  }, []);
  const phoneNavigation = useShellNavigation({
    location, hydrated, restore: restoreLocation, isChatLive, isScheduledJobLive, deps: navigationDeps, isRoot: isRootNavigation,
  });
  // After the history above recorded this commit's location (its effect runs first).
  React.useLayoutEffect(() => { overlayOpenRef.current = narrowOverlayOpen; }, [narrowOverlayOpen]);
  // Closing the overlay when the window grows back to wide.
  useEffect(() => {
    if (!narrowMode && narrowOverlayOpen) setNarrowOverlayOpen(false);
  }, [narrowMode, narrowOverlayOpen]);
  // Profile suppresses the app sidebar. Clear any open narrow overlay while
  // it is hidden so it cannot reappear over the destination page on exit.
  React.useLayoutEffect(() => {
    if (page === 'profile' && narrowOverlayOpen) setNarrowOverlayOpen(false);
  }, [page, narrowOverlayOpen]);
  // Esc closes the overlay too.
  useEffect(() => {
    if (!narrowOverlayOpen || remoteAuthenticationOpen || remoteRecoveryOpen || settingsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setNarrowOverlayOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [narrowOverlayOpen, remoteAuthenticationOpen, remoteRecoveryOpen, settingsOpen]);

  // Profile owns its own navigation rail, so the application sidebar stays
  // out of the layout without overwriting the user's persisted preference.
  const profileFullscreen = page === 'profile';
  // Back on a phone (lib/backStack.ts): the page steps back through
  // phoneNavigation, sliding away with the finger; the drawer closes. Open
  // layers above register their own.
  const contentColRef = React.useRef<HTMLDivElement>(null);
  // In Bot mode the page's Back first steps through the Bot route's pages (a conversation
  // back to its task, a task to the Bot's conversation, that to the list); from the list it is the
  // shell's again. One layer, so the swipe, the system Back and the topbar's button always agree.
  const botRoute = useBotRoute();
  const botPageBack = narrowMode && page === 'bots' && botRouteCanBack(botRoute) ? stepBotRouteBack : undefined;
  const phonePageBack = botPageBack ?? (phoneNavigation.canBack ? phoneNavigation.onBack : undefined);
  useBackLayer(narrowMode && !!phonePageBack, {
    level: 'page',
    back: () => phonePageBack?.(),
    swipe: { panel: () => contentColRef.current, exit: 'slide' },
  });
  // A swipe right closes nothing on the open drawer (only Back does).
  useBackLayer(narrowMode && narrowOverlayOpen, { back: () => setNarrowOverlayOpen(false), swipe: false });
  useSystemBack(narrowMode);
  // The drawer follows a swipe: right from the left edge with nothing to go
  // back to opens it, left anywhere closes it.
  const sidebarX = useMotionValue<number | string>('-100%');
  const sidebarScrim = useMotionValue(0);
  const [sidebarDragging, setSidebarDragging] = useState(false);
  const shellRef = React.useRef<HTMLDivElement>(null);
  const settleSidebar = React.useCallback((x: number, scrim: number, then: () => void) => {
    // Neither MotionConfig nor the CSS catch-all reaches animate(): under
    // reduced motion a released swipe lands at once.
    if (prefersReducedMotion()) {
      sidebarX.set(x);
      sidebarScrim.set(scrim);
      then();
      return;
    }
    const transition = { duration: TRANSITION.enter.duration, ease: TRANSITION.enter.ease };
    animate(sidebarX, x, transition);
    void animate(sidebarScrim, scrim, transition).then(then, then);
  }, [sidebarX, sidebarScrim]);
  const openSidebarTrack = React.useCallback((): SwipeTrack | null => {
    if (profileFullscreen) return null;
    const width = narrowOverlayWidth();
    sidebarX.stop();
    sidebarScrim.stop();
    setSidebarDragging(true);
    setNarrowOverlayOpen(true);
    return {
      distance: width,
      move: (travel) => {
        const shown = Math.min(travel, width);
        sidebarX.set(shown - width);
        sidebarScrim.set(shown / width);
      },
      commit: () => settleSidebar(0, 1, () => setSidebarDragging(false)),
      cancel: () => settleSidebar(-width, 0, () => { setNarrowOverlayOpen(false); setSidebarDragging(false); }),
    };
  }, [profileFullscreen, sidebarX, sidebarScrim, settleSidebar]);
  const closeSidebarTrack = React.useCallback((): SwipeTrack | null => {
    // A menu or a modal over the drawer is what a swipe would close first.
    if (escLayerOpen() || modalOpen()) return null;
    const aside = shellRef.current?.querySelector<HTMLElement>('aside.terminal-sidebar');
    const width = aside?.getBoundingClientRect().width || narrowOverlayWidth();
    sidebarX.stop();
    sidebarScrim.stop();
    setSidebarDragging(true);
    return {
      distance: width,
      move: (travel) => {
        const hidden = Math.min(travel, width);
        sidebarX.set(-hidden);
        sidebarScrim.set(1 - hidden / width);
      },
      commit: () => settleSidebar(-width, 0, () => { setNarrowOverlayOpen(false); setSidebarDragging(false); }),
      cancel: () => settleSidebar(0, 1, () => setSidebarDragging(false)),
    };
  }, [sidebarX, sidebarScrim, settleSidebar]);
  useBackSwipe(narrowMode && hydrated, openSidebarTrack);
  useSwipeTrack(narrowMode && narrowOverlayOpen, -1, 'anywhere', closeSidebarTrack);
  const sidebarDrag = React.useMemo(() => ({ x: sidebarX, scrim: sidebarScrim, active: sidebarDragging }), [sidebarX, sidebarScrim, sidebarDragging]);
  const sidebarCollapsedEffective = profileFullscreen
    || (narrowMode ? !narrowOverlayOpen : prefs.sidebarCollapsed);
  const handleToggleSidebarEffective = React.useCallback(() => {
    if (narrowMode) setNarrowOverlayOpen((v) => !v);
    else setPref('sidebarCollapsed', !prefs.sidebarCollapsed);
  }, [narrowMode, prefs.sidebarCollapsed, setPref]);
  // A destination picked in the narrow drawer (or the topbar's +) takes the
  // screen: the drawer closes, and so does the <name> panel, which lies over
  // the page there and would hide it (as a page opened from inside it does).
  const leaveForNarrowChoice = React.useCallback(() => {
    if (!narrowMode) return;
    setNarrowOverlayOpen(false);
    closeCompanionPanel();
  }, [narrowMode]);
  // A choice in Bot mode (a Bot picked in the drawer's list, a task opened from ⌘K) takes the screen too.
  const shownBotRoute = React.useRef(botRoute);
  useEffect(() => {
    if (shownBotRoute.current === botRoute) return;
    shownBotRoute.current = botRoute;
    if (page === 'bots') leaveForNarrowChoice();
  }, [botRoute, page, leaveForNarrowChoice]);
  // Auto-close overlay after navigation in narrow mode.
  const handleNavWithClose = React.useCallback((p: PageId) => {
    handleNav(p);
    leaveForNarrowChoice();
  }, [handleNav, leaveForNarrowChoice]);
  // Area sidebar rows that open something in the main column close it too.
  const closeNarrowOverlay = leaveForNarrowChoice;
  // A notification's click opens its target where these would cover it.
  useEffect(() => leaveOverlaysEvent.subscribe(() => {
    setPaletteOpen(false);
    setSettingsOpen(false);
    closeArtifactsAtOnce();
    closeBackgroundWorkAtOnce();
    setRemoteRecoveryCut(true);
    setRemoteRecoveryOpen(false);
    leaveForNarrowChoice();
  }), [closeArtifactsAtOnce, closeBackgroundWorkAtOnce, leaveForNarrowChoice]);
  const newThread = React.useCallback(() => {
    setPage('home');
    leaveForNarrowChoice();
  }, [leaveForNarrowChoice]);
  // The drawer's Search leads to a destination too.
  const openPaletteFromDrawer = React.useCallback(() => {
    if (!hydrated) return;
    if (narrowMode) closeCompanionPanel();
    setPaletteOpen(true);
  }, [hydrated, narrowMode]);
  // Home opens in the main column, so a narrow drawer would cover it
  // (e.g. a workspace row's "+"). Wide windows never hold the overlay open.
  useEffect(() => {
    const onEvt = () => {
      setPage('home');
      setNarrowOverlayOpen(false);
      if (narrowMode) closeCompanionPanel();
    };
    window.addEventListener('michi:goto-home', onEvt as EventListener);
    return () => window.removeEventListener('michi:goto-home', onEvt as EventListener);
  }, [narrowMode]);

  // Inside a Settings page, Back (the header's, Esc, the phone's) first
  // closes a level open in it, then returns to the page list.
  const settingsStepBack = settingsView === 'section'
    ? () => { if (settingsBackRef.current) settingsBackRef.current(); else setSettingsView('menu'); }
    : undefined;

  return (
    <>
    <PaneViewStateProvider items={paneItems}>
    <div
      ref={shellRef}
      className="terminal-shell"
      data-sidebar-layout={profileFullscreen ? 'hidden' : narrowMode ? 'overlay' : 'docked'}
      // An attribute, not `.terminal-shell:has(.terminal-sidebar…)`: a :has() here makes every hover restyle the window (PF-01).
      data-sidebar-collapsed={sidebarCollapsedEffective || undefined}
      style={{
        ...cssVars,
        width: '100%',
        height: '100%',
        background: 'var(--term-shell-bg, var(--term-bg))',
        color: 'var(--term-fg)',
        fontFamily: 'var(--ui-font)',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        position: 'relative',
        padding: 'var(--term-shell-padding, 0px)',
        gap: 'var(--term-shell-gap, 0px)',
        boxSizing: 'border-box',
        // Clip drawer/overlay slide-ins (a drawer panel starts at
        // translateX(100%), which would otherwise overshoot the viewport
        // right edge and flash a horizontal scrollbar on Windows where
        // scrollbars take up space). clip, unlike hidden,
        // cannot be scrolled by focus or scrollIntoView, which on a phone
        // shifted the whole shell sideways behind an overflowing topbar.
        overflow: 'clip',
      }}
    >
      <TerminalTopbar
        workspaceReady={hydrated}
        navigation={navigation}
        page={page}
        onNav={handleNav}
        sidebarCollapsed={sidebarCollapsedEffective}
        // The area rail stays in the layout whenever the sidebar is closed.
        // Narrow windows have none: their drawer carries the areas instead.
        sidebarRail={!profileFullscreen && !narrowMode && sidebarCollapsedEffective}
        onToggleSidebar={handleToggleSidebarEffective}
        phoneBack={narrowMode ? phonePageBack : undefined}
        companionDocked={!narrowMode && companionShown}
        onNewThread={newThread}
        onOpenPalette={() => { if (hydrated) setPaletteOpen(true); }}
        artifactsOpen={artifactsOpen}
        artifactsAsPages={unifiedPages}
        remoteRecoveryControl={<RemoteRecoveryIndicator onOpenDetails={openRemoteRecovery} />}
        spacesCrumb={page === 'spaces' ? (spacesHome.kind === 'all-tasks' ? 'All tasks' : spacesChatView.kind === 'workspace' ? spacesChatView.name : undefined) : undefined}
        onAreaHome={page === 'scheduled' ? openScheduledHome : undefined}
        areaCrumb={page === 'scheduled' ? scheduledCrumb ?? undefined : undefined}
      />
      <RemoteServiceRecoveryMonitor />
      <RemoteAuthenticationDialog />
      {hydrated && <WarmFailedBanner />}
      {hydrated && <WorkspaceSyncNotice />}
      {hydrated && <ShellNotices />}
      <div className="terminal-body" style={{ flex: 1, display: 'flex', minHeight: 0, gap: 'var(--term-content-gap, 0px)', position: 'relative' }}>
        {!profileFullscreen && !narrowMode && <ShellRail area={area} onSelect={selectArea} settingsOpen={settingsOpen} botMode={botModeEnabled} />}
        {!profileFullscreen && (
          <TerminalSidebar
            areaContent={area === 'spaces' ? (
              <SpacesAreaSidebar
                current={page === 'space' && spaceRoute.type === 'space' ? { kind: 'page', pageId: spaceRoute.pageId, workspaceId: spaceRoute.workspaceId, backendConnectionId: spaceRoute.backendConnectionId } : spacesHome}
                onOpenHome={() => { handleNav('spaces'); closeNarrowOverlay(); }}
                onOpenWorkspace={(target) => { openWorkspaceHome(target); closeNarrowOverlay(); }}
                onOpenPage={(target) => { openSpaceRoute({ type: 'space', ...target }); closeNarrowOverlay(); }}
                onOpenAllTasks={() => { openAllTasks(); closeNarrowOverlay(); }}
                onNewSpace={() => setCreateSpaceOpen(true)}
              />
            ) : area === 'scheduled' ? (
              <ScheduledSidebar selectedJobId={scheduledJobId} onSelectJob={requestScheduledJobDetail} onNavigate={closeNarrowOverlay} />
            ) : area === 'bots' ? (
              // The Bot list in place of the conversation lists (no Recent in Bot mode, D12); `sidebarView` is untouched.
              <React.Suspense fallback={null}><BotModeSidebar /></React.Suspense>
            ) : undefined}
            workspaceReady={hydrated}
            activePage={page}
            onNav={narrowMode ? handleNavWithClose : handleNav}
            onOpenPalette={openPaletteFromDrawer}
            onNewThread={newThread}
            narrowMode={narrowMode}
            narrowOverlayOpen={narrowOverlayOpen}
            onCloseOverlay={() => setNarrowOverlayOpen(false)}
            overlayDrag={sidebarDrag}
            onOverlayChoice={noteOverlayChoice}
            onOverlaySettled={setDrawerCovers}
            onOverlayLeave={leaveForNarrowChoice}
            overlayHeader={<ShellAreaTabs area={area} settingsOpen={settingsOpen} botMode={botModeEnabled} onSelect={(next) => {
              selectArea(next);
              // Settings opens its own drawer, and the Bots are a page of
              // their own; other areas swap this drawer's list and the page
              // under the panel, which would hide that page.
              if (next === 'settings' || next === 'bots') setNarrowOverlayOpen(false);
              if (next !== 'settings') closeCompanionPanel();
            }} />}
          />
        )}
        {/* Under the open phone drawer nothing here takes a touch. iOS picks
            the view a drag scrolls from composited layers, not the DOM, so a
            drag over the glass drawer or its scrim could scroll the transcript
            beneath; without pointer events it has no hit region to be found by. */}
        <div ref={contentColRef} className="terminal-content-col" inert={pageUnderPanel || pageUnderDrawer || undefined} style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, pointerEvents: pageUnderDrawer ? 'none' : undefined }}>
          {/* Keep the data barrier, not a root-level rendering barrier. */}
          {!hydrated ? (
            <div style={{ flex: 1, display: 'grid', placeItems: 'center', padding: 24 }}>
              {hydrationError && startupSlow ? (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, maxWidth: '100%', minWidth: 0 }}>
                  <span role="alert" style={{ color: 'var(--term-danger-text)', fontSize: 'var(--fs-3xl)', fontWeight: 600 }}>Can’t reach Michi</span>
                  <Button onClick={retryHydration}>Retry</Button>
                  <ErrorDetails text={hydrationError} />
                </div>
              ) : <LoadingNote label="Loading workspaces…" onRetry={retryHydration} />}
            </div>
          ) : <>
          <CompanionTodayLine narrow={narrowMode} />
          {page === 'home' && <TerminalHome onSubmitted={(nodeId) => { if (nodeId) markPaneEntrance(nodeId); setPage('dashboard'); }} />}
          {/* Pages has no window of its own: this tells the panel what Pages shows. */}
          <SpacesMetaChat active={area === 'spaces'} view={spacesChatView}>
            {area === 'spaces' && <>
              {page === 'spaces' && <LazyPage><TerminalSpaces target={spacesHome} onOpenPage={(target) => openSpaceRoute({ type: 'space', ...target })} /></LazyPage>}
              {page === 'space' && spaceRoute.type === 'space' && <LazyPage><TerminalSpaceView route={spaceRoute} onBack={() => handleNav('spaces')} onOpenPage={(target) => openSpaceRoute({ type: 'space', ...target })} onOpenSource={openSpaceSource} /></LazyPage>}
            </>}
          </SpacesMetaChat>
          {page === 'dashboard' && <TerminalDashboard />}
          {page === 'map' && <LazyPage><TerminalMap key={mapStart.key} initialView={mapStart.view} onNav={handleNav} /></LazyPage>}
          {page === 'workspaces' && <LazyPage><TerminalWorkspaces onNav={handleNav} /></LazyPage>}
          {page === 'workspace-manage' && (
            <LazyPage>
              <TerminalWorkspaceManage workspaceId={manageWorkspaceId} onNav={handleNav} />
            </LazyPage>
          )}
          {page === 'scheduled' && <LazyPage><TerminalScheduled onNav={handleNav} /></LazyPage>}
          {page === 'bots' && botModeEnabled && <LazyPage><BotModeContent /></LazyPage>}
          {page === 'profile' && PROFILE_PAGE_ENABLED && <LazyPage><TerminalProfile onNav={handleNav} /></LazyPage>}
          </>}
        </div>
        {/* Shell-level and docked right of every page (over the page in a narrow window). */}
        {hydrated && <CompanionPanelHost narrow={narrowMode} page={page} covered={narrowMode && narrowOverlayOpen} onShownChange={setCompanionShown} />}
      </div>
      {hydrated && paletteOpen && (
        <React.Suspense fallback={null}>
          <CommandPalette
            onClose={() => setPaletteOpen(false)}
            setPage={handleNav}
            activePage={page}
          />
        </React.Suspense>
      )}
      <AnimatePresence>
        {hydrated && createSpaceOpen && (
          <CreateSpaceDialog
            key="create-space"
            activeWorkspaceId={activeProject?.id}
            onClose={() => setCreateSpaceOpen(false)}
            onCreated={(target) => { setCreateSpaceOpen(false); openSpaceRoute({ type: 'space', ...target }); }}
          />
        )}
      </AnimatePresence>
      {hydrated && <NewWorkspaceDialog
        open={newWsOpen}
        onClose={() => setNewWsOpen(false)}
        onCreate={(name, cwd, folders, backendConnectionId) => {
          void createProject(name, cwd, folders, backendConnectionId);
          setNewWsOpen(false);
          setPage('home');
        }}
      />}
      {/* A phone's Settings fills the screen; Back (and Esc) first returns from a
          page to the list. A wider window shows Settings as a window over the app. */}
      {narrowMode ? (
        <DrawerShell open={settingsOpen} title={<PhoneSettingsTitle page={settingsView === 'section' ? settingsPage : null} />} aria-label="Settings" width={720} motion={drawerMotion} onPresenceChange={setSettingsPresent}
          onClose={settingsStepBack ?? (() => setSettingsOpen(false))}
          onBack={settingsStepBack}
          closeControl="back"
          headerActions={settingsView === 'section' ? <>
            {settingsAction && <button type="button" className="settings-header-action" onClick={settingsAction.onClick}>{settingsAction.label}</button>}
            <button type="button" className="ui-overlay-close" aria-label="Close" onClick={() => setSettingsOpen(false)}><CloseIcon aria-hidden="true" /></button>
          </> : undefined}>
          <TerminalSettingsArea page={settingsPage} onPageChange={setSettingsPage} view={settingsView} onViewChange={setSettingsView} stacked workspaceReady={hydrated} onNav={handleNav} backRef={settingsBackRef}
            onHeaderAction={setSettingsAction} />
        </DrawerShell>
      ) : (
        <ModalShell open={settingsOpen} onClose={() => setSettingsOpen(false)} aria-label="Settings" width={SETTINGS_WINDOW_WIDTH} maxHeight="calc(100vh - 48px)" layer="window">
          <TerminalSettingsArea onClose={() => setSettingsOpen(false)} page={settingsPage} onPageChange={setSettingsPage} onViewChange={setSettingsView} workspaceReady={hydrated} onNav={handleNav} />
        </ModalShell>
      )}
      <RemoteRecoveryDrawer open={remoteRecoveryOpen} onClose={closeRemoteRecovery} motion={remoteRecoveryCut ? 'instant' : drawerMotion} onPresenceChange={setRemoteRecoveryPresent} />
      {hydrated && ((artifactsOpen && artifactsSurface === 'drawer') || artifactsPresent) && (
        <React.Suspense fallback={null}>
          <ArtifactsDrawer key={activeProject?.id ?? 'none'} open={artifactsOpen && artifactsSurface === 'drawer'} motion={artifactsCut ? 'instant' : drawerMotion} onPresenceChange={setArtifactsPresent}
            onClose={() => { setArtifactsOpen(false); }} closeAtOnce={closeArtifactsAtOnce}
            openArtifactId={artifactRequest} onOpenArtifactHandled={clearArtifactRequest} />
        </React.Suspense>
      )}
      {hydrated && artifactsOpen && artifactsSurface === 'picker' && (
        <React.Suspense fallback={null}>
          <PagePicker key={activeProject?.id ?? 'none'} onClose={() => { setArtifactsOpen(false); }} closeAtOnce={closeArtifactsAtOnce}
            onBrowsePages={() => { closeArtifactsAtOnce(); handleNav('spaces'); }} />
        </React.Suspense>
      )}
      {hydrated && <SourcePopoverHost />}
      {hydrated && <SpaceConversationWatcher />}
      {hydrated && <MemoryNotifications noticeReady={prefs.onboardingCompletedAt != null && userProjectCount > 0} />}
      {hydrated && <CompanionNotifications noticeReady={prefs.onboardingCompletedAt != null} />}
      {hydrated && <BrowserTabStatus tokens={cssVars} />}
      {hydrated && backgroundWork && (backgroundWorkShown || backgroundWorkPresent) && (
        <React.Suspense fallback={null}>
          <BackgroundWorkDrawer
            key={activeProject?.id ?? 'none'}
            open={backgroundWorkShown}
            motion={backgroundWorkCut ? 'instant' : drawerMotion}
            onPresenceChange={setBackgroundWorkPresent}
            onClose={() => { setBackgroundWorkOpen(false); }}
            closeAtOnce={closeBackgroundWorkAtOnce}
            request={backgroundWork.request}
            requestSeq={backgroundWork.seq}
          />
        </React.Suspense>
      )}
    </div>
    </PaneViewStateProvider>
    </>
  );
}

function useShellBadges(botMode: boolean): RailBadges {
  const badges = useRailBadges();
  const waiting = useNeedsYou().length;
  return { ...badges, botsWaiting: botMode ? waiting : 0 };
}

/** The area rail and its native workspace badges. */
function ShellRail({ area, onSelect, settingsOpen, botMode }: { area: ShellArea; onSelect: (area: ShellArea) => void; settingsOpen: boolean; botMode: boolean }) {
  const badges = useShellBadges(botMode);
  return <AreaRail area={area} onSelect={onSelect} badges={badges} settingsOpen={settingsOpen} botMode={botMode} />;
}

/** The areas as the phone drawer's first row, with the same badges. */
function ShellAreaTabs({ area, onSelect, settingsOpen, botMode }: { area: ShellArea; onSelect: (area: ShellArea) => void; settingsOpen: boolean; botMode: boolean }) {
  const badges = useShellBadges(botMode);
  return <AreaTabs area={area} onSelect={onSelect} badges={badges} settingsOpen={settingsOpen} botMode={botMode} />;
}

function SpacesAreaSidebar(props: React.ComponentProps<typeof SpacesSidebar> & { current: SpacesSidebarCurrent }) {
  return <SpacesSidebar {...props} />;
}
