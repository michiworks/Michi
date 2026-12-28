import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRightIcon, CloseIcon, SearchIcon } from '../icons';
import type { PageId } from '../../../state/commands';
import type { ChatNodeState } from '../../../state/chatTypes';
import { useChatProjects, useStructuralSelector } from '../../../state/chatStore';
import { isArchiveGroupId } from '../../../state/trashActions';
import { isVisibleConversationNode } from '../../../state/conversationVisibility';
import { systemWorkspaceIds } from '../../../state/assistant/systemWorkspace';
import { useMetaAgentSettingsAlert } from '../../../state/metaAgent/useMetaAgentOverview';
import { useBackendConnections } from '../../../state/useBackendConnections';
import { useAuthSession } from '../../../services/auth';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../../config/backendConnections';
import { useCompanionName } from '../../../state/companion/companionName';
import { useWorkflowsSettingsShown } from '../../../state/workflowScriptsAvailability';
import { getElectron } from '../../../lib/electronBridge';
import { AppearancePane } from '../pages/settings/AppearancePane';
import {
  SETTINGS_REPEAT_WINDOW_MS, SETTINGS_TOC_WIDTH, SettingsAsideContext, SettingsBackContext, SettingsHeaderActionContext, SettingsLayoutContext, SettingsOpenContext,
  SettingsPageLabelContext, SettingsPageTitleContext, SettingsTargetContext, useSettingsAsideRoom, type SettingsHeaderAction,
} from '../pages/settings/settingsPhone';
import { SettingsToc } from './SettingsToc';
import { DUR } from '../../../motion/tokens';
import { Button } from '../../ui/controls';
import { PhoneSettingsMenu } from './PhoneSettingsMenu';
import { SETTINGS_GROUPS, SETTINGS_PAGES, isSettingsPage, settingsGroupTitle, settingsPageLabel, shownSettingsPages, type SettingsPage } from './settingsPages';
import { subscribeSettingsRequests, takeSettingsReveal } from './settingsRequests';
import { searchSettings, type SettingsSearchResult } from './settingsSearch';
import { isImeComposing } from '../../../lib/ime';
import { deferredComponent } from '../../deferredComponent';
import { SettingsEmpty, SettingsSkeleton } from '../pages/settings/SettingsStatus';
import { HistoryCount } from '../pages/settings/HistoryCount';
import { usePageTrash } from '../pages/settings/HistoryList';
import { useMemoryLearningStopped } from '../pages/settings/useMemoryLearningRead';
import { frameDeadline } from '../../../lib/frameDeadline';
import '../pages/Settings.css';
import './rail.css';

function LoadingSettings() {
  const [slow, setSlow] = useState(false);
  useEffect(() => { const timer = window.setTimeout(() => setSlow(true), 9000); return () => window.clearTimeout(timer); }, []);
  if (!slow) return <SettingsSkeleton />;
  return <div className="settings-section__status" role="status">Settings is taking longer to load. <button type="button" className="t-text-btn" onClick={() => window.location.reload()}>Reload window</button></div>;
}

// Keep the Settings shell and local appearance controls ready. Other pages
// load in the background (prefetchSettings) and, once loaded, open at once:
// React.lazy would show its fallback for 300 ms on each page's first visit
// even with the code already loaded.
const loading = <LoadingSettings />;
const GeneralTopicPage = deferredComponent(() => import('./GeneralTopicPage'), loading);
const ModelPane = deferredComponent(async () => ({ default: (await import('../pages/settings/ModelPane')).ModelPane }), loading);
const BackupPane = deferredComponent(async () => ({ default: (await import('../pages/settings/BackupPane')).BackupPane }), loading);
const MemoryPane = deferredComponent(async () => ({ default: (await import('../pages/settings/MemoryPane')).MemoryPane }), loading);
const TrashPane = deferredComponent(async () => ({ default: (await import('../pages/settings/TrashPane')).TrashPane }), loading);
const ArchivedPane = deferredComponent(async () => ({ default: (await import('../pages/settings/ArchivedPane')).ArchivedPane }), loading);
const SkillsPane = deferredComponent(async () => ({ default: (await import('../pages/settings/SkillsPane')).SkillsPane }), loading);
const CompanionSettings = deferredComponent(() => import('../companion/CompanionSettings'), loading);
const DelegationPane = deferredComponent(async () => ({ default: (await import('../pages/settings/DelegationPane')).DelegationPane }), loading);
const WorkflowsPane = deferredComponent(async () => ({ default: (await import('../pages/settings/WorkflowsPane')).WorkflowsPane }), loading);

/** One import per idle period. A cold Settings visit shares the pending import. */
export function prefetchSettings(): () => void {
  const loads = [GeneralTopicPage, ModelPane, BackupPane, MemoryPane, TrashPane, ArchivedPane, SkillsPane, CompanionSettings, DelegationPane, WorkflowsPane].map((pane) => pane.preload);
  let cancel = () => {};
  let stopped = false;
  const schedule = () => {
    if (stopped || !loads.length) return;
    if (document.hidden) {
      const resume = () => { if (!document.hidden) { cancel(); schedule(); } };
      document.addEventListener('visibilitychange', resume);
      cancel = () => document.removeEventListener('visibilitychange', resume);
      return;
    }
    const load = loads.shift()!;
    const run = () => { if (!stopped) void load().catch(() => {}).then(schedule); };
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(run);
      cancel = () => window.cancelIdleCallback(id);
    } else {
      const id = window.setTimeout(run, 250);
      cancel = () => window.clearTimeout(id);
    }
  };
  schedule();
  return () => { stopped = true; cancel(); };
}


/** How long a picked search result stays marked: the settings-search-hit
 *  highlight in Settings.css runs this long, so the two must match. */
const SEARCH_HIT_MS = (DUR.slow * 2 + DUR.enter) * 1000;

function SectionContent({ children }: { children: React.ReactNode }) {
  return <React.Suspense fallback={<LoadingSettings />}>{children}</React.Suspense>;
}

function countGroups(nodes: Record<string, ChatNodeState>, belongs: (node: ChatNodeState) => boolean): number {
  const groups = new Set<string>();
  for (const node of Object.values(nodes)) {
    if (node.deletionGroupId && belongs(node)) groups.add(`${node.projectId}:${node.deletionGroupId}`);
  }
  return groups.size;
}

/**
 * What Trash and Archived list: deleted thread groups plus deleted
 * workspaces, and archived threads plus archived nodes. The assistant's
 * system workspace keeps its history out of both.
 */
function useHistoryCounts() {
  const { projects } = useChatProjects();
  const hidden = useMemo(() => systemWorkspaceIds(projects), [projects]);
  const shown = useMemo(() => projects.filter((project) => !hidden.has(project.id)), [projects, hidden]);
  const liveProjectIds = useMemo(() => new Set(shown.filter((project) => !project.deletedAt).map((project) => project.id)), [shown]);
  const deletedProjects = shown.length - liveProjectIds.size;
  const trashGroups = useStructuralSelector(useCallback((nodes: Record<string, ChatNodeState>) => countGroups(nodes, (node) =>
    liveProjectIds.has(node.projectId) && !isArchiveGroupId(node.deletionGroupId) && isVisibleConversationNode(node)), [liveProjectIds]));
  const archived = useStructuralSelector(useCallback((nodes: Record<string, ChatNodeState>) => countGroups(nodes, (node) =>
    liveProjectIds.has(node.projectId) && isArchiveGroupId(node.deletionGroupId))
    + shown.reduce((sum, project) => sum + (project.deletedAt ? 0 : project.trees.filter((tree) => tree.archivedAt && nodes[tree.rootNodeId] && !nodes[tree.rootNodeId].deletedAt).length), 0),
  [liveProjectIds, shown]));
  const pages = usePageTrash(shown);
  const pageCount = shown.reduce((sum, project) => sum + (project.deletedAt ? 0 : pages.pageTrash.get(project.id)?.length ?? 0), 0);
  return { trash: trashGroups + deletedProjects + pageCount, archived, pages };
}

/** The element of a page that shows a setting, found by the name a search result carries. */
const SETTING_NAMES = '.settings-row__label, .settings-section__title, .settings-backup__title, .settings-shortcut-row__label';
const SETTING_BLOCKS = '.settings-row, .settings-shortcut-row, .settings-section, .settings-backup';
function findSetting(root: HTMLElement, label: string): HTMLElement | null {
  const name = Array.from(root.querySelectorAll<HTMLElement>(SETTING_NAMES)).find((element) => element.textContent?.trim() === label);
  return name ? name.closest<HTMLElement>(SETTING_BLOCKS) ?? name : null;
}

export type SettingsLevel = 'menu' | 'section';

/** The desktop window's navigation: search, then every page in its group. */
function WindowNav({ page, pages, name, query, onQuery, onOpen, onSubmit, history, metaAgentAlert, memoryStopped, searchRef }: {
  page: SettingsPage;
  pages: readonly SettingsPage[];
  /** The agent's name: Settings › <name>'s label. */
  name: string;
  query: string;
  onQuery: (query: string) => void;
  onOpen: (page: SettingsPage) => void;
  onSubmit: () => void;
  history: { trash: number; archived: number };
  /** Pages upkeep needs attention: Settings › <name> shows the red dot. */
  metaAgentAlert: boolean;
  /** Learning from conversations stopped: Memory shows the waiting-colour dot. */
  memoryStopped: boolean;
  searchRef: React.RefObject<HTMLInputElement | null>;
}) {
  const signedIn = !!useAuthSession()?.user;
  const machineIssue = useBackendConnections().some((connection) => connection.id !== LOCAL_BACKEND_CONNECTION_ID && connection.tunnelStatus === 'error');
  const baseId = useId();
  const alert: Partial<Record<SettingsPage, { says: string; tone?: 'waiting' }>> = {
    ...(metaAgentAlert ? { companion: { says: 'needs attention' } } : {}),
    ...(memoryStopped ? { memory: { says: 'learning stopped', tone: 'waiting' } } : {}),
    ...(machineIssue ? { machines: { says: 'connection issue' } } : {}),
  };
  return (
    <nav className="settings-window__nav term-scrollbar" aria-label="Settings sections">
      <div className="settings-window__search">
        <SearchIcon aria-hidden="true" />
        <input ref={searchRef} type="search" aria-label="Search settings" placeholder="Search settings" autoFocus
          value={query} onChange={(event) => onQuery(event.target.value)}
          onKeyDown={(event) => {
            if (isImeComposing(event)) return;
            // Escape clears a query first; with none, it reaches the window and closes it.
            if (event.key === 'Escape' && query) { event.preventDefault(); event.stopPropagation(); onQuery(''); }
            if (event.key === 'Enter' && query) { event.preventDefault(); onSubmit(); }
          }} />
        {query && <button type="button" className="settings-window__clear" aria-label="Clear search" onClick={() => { onQuery(''); searchRef.current?.focus(); }}>
          <CloseIcon aria-hidden="true" />
        </button>}
      </div>
      {SETTINGS_GROUPS.map((group, index) => {
        const headingId = `${baseId}-${index}`;
        return <div key={group.title} className="settings-window__group" role="group" aria-labelledby={headingId}>
          <h2 id={headingId} className="settings-window__heading">{group.title}</h2>
          {group.pages.map((item) => {
            if (!pages.includes(item) || (item === 'account' && !signedIn)) return null;
            const Icon = SETTINGS_PAGES[item].icon;
            const label = settingsPageLabel(item, name);
            const status = alert[item];
            const count = item === 'trash' || item === 'archived' ? history[item] : 0;
            const countId = `${headingId}-${item}`;
            return <button key={item} type="button" className="settings-window__item"
              aria-current={item === page && !query ? 'page' : undefined}
              aria-label={status ? `${label}, ${status.says}` : undefined}
              aria-describedby={count ? countId : undefined}
              onClick={() => onOpen(item)}>
              <Icon aria-hidden="true" /><span>{label}</span>
              {count > 0 && <em id={countId} aria-label={String(count)} aria-hidden="true"><HistoryCount value={count} transferredFrom={history.archived} /></em>}
              {status && <i className="settings-window__alert" data-tone={status.tone} aria-hidden="true" />}
            </button>;
          })}
        </div>;
      })}
    </nav>
  );
}

/** Matching settings, each with where it is; picking one opens its page there. */
function SearchResults({ query, results, onPick, onClear }: { query: string; results: SettingsSearchResult[]; onClear: () => void; onPick: (result: SettingsSearchResult) => void }) {
  return (
    <section className="terminal-settings-content settings-window__results term-scrollbar" aria-label="Search results">
      {results.length === 0 ? <SettingsEmpty size="card" icon={<SearchIcon aria-hidden="true" />}>
        <p role="status">No settings match “{query.trim()}”.</p><Button onClick={onClear}>Clear search</Button>
      </SettingsEmpty> : <p className="settings-window__count" role="status">{results.length} {results.length === 1 ? 'setting matches' : 'settings match'} “{query.trim()}”</p>}
      {results.length > 0 && <ul className="settings-window__hits">
        {results.map((result) => <li key={`${result.page}:${result.group ?? ''}:${result.label}`}>
          <button type="button" className="settings-window__hit" onClick={() => onPick(result)}>
            <span className="settings-window__path">{result.path}</span>
            <span className="settings-window__name">{result.label}</span>
            {result.description && <span className="settings-window__desc">{result.description}</span>}
            <ChevronRightIcon className="settings-window__chevron" aria-hidden="true" />
          </button>
        </li>)}
      </ul>}
    </section>
  );
}

/**
 * Settings pages, one topic each (settingsPages.ts), in two layouts.
 *
 * On a phone (`stacked`, a drawer that fills the screen) Settings shows one
 * level at a time, like a phone's own settings: a grouped list
 * (PhoneSettingsMenu), then the chosen page alone. The host owns the level
 * (`view`) so its header Back can return from a page to the list.
 *
 * On a desktop the host shows Settings as a window: search and the grouped
 * pages on the left, the page on the right. A search replaces the page with
 * matching settings; picking one opens its page and points at the setting.
 *
 * The host owns the page, so Settings reopens where it was left and a request
 * (Pages upkeep's alert) can open a page directly. A request that names a
 * setting (settingsRequests.ts) points at it once its page shows.
 */
export default function SettingsMain({ page: requestedPage, onPageChange, workspaceReady = true, onNav, view: hostView, onViewChange, stacked = false, backRef, onHeaderAction, onClose }: {
  page: SettingsPage;
  onPageChange: (page: SettingsPage) => void;
  onClose?: () => void;
  workspaceReady?: boolean;
  onNav: (page: PageId) => void;
  view?: SettingsLevel;
  onViewChange?: (view: SettingsLevel) => void;
  stacked?: boolean;
  /**
   * Closes a level the page has open inside it (an item opened from Trash),
   * for the host's header Back on a phone; null when there is none.
   */
  backRef?: React.MutableRefObject<(() => void) | null>;
  /** On a phone: the page's primary action, for the host's header (null when it has none). */
  onHeaderAction?: (action: SettingsHeaderAction | null) => void;
}) {
  const page = isSettingsPage(requestedPage) ? requestedPage : 'runtime';
  const { activeProject, agentStatus } = useChatProjects();
  const customAgents = agentStatus?.customAgentsEnabled === true;
  const scriptWorkflows = useWorkflowsSettingsShown();
  const history = useHistoryCounts();
  const metaAgentAlert = useMetaAgentSettingsAlert();
  const memoryStopped = useMemoryLearningStopped();
  const name = useCompanionName();
  const label = settingsPageLabel(page, name);
  const contentId = useId();
  const [ownView, setOwnView] = useState<SettingsLevel>('menu');
  const view = hostView ?? ownView;
  const lastClick = useRef({ target: null as Element | null, at: -Infinity });
  const captureClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = (event.target as Element).closest('button, label, input, select');
    const rapid = target === lastClick.current.target && event.timeStamp - lastClick.current.at < SETTINGS_REPEAT_WINDOW_MS;
    event.currentTarget.toggleAttribute('data-instant-input', event.detail === 0 || rapid);
    lastClick.current = { target, at: event.timeStamp };
  };
  const captureKey = (event: React.KeyboardEvent<HTMLDivElement>) => event.currentTarget.setAttribute('data-instant-input', '');
  const tappedPage = useRef<SettingsPage | null>(null);
  const [query, setQuery] = useState('');
  // The setting a search result points at; a new pick remounts its page.
  const [target, setTarget] = useState<{ label: string; seq: number } | null>(null);
  // The window shows a page's primary action beside its title; a phone's host puts it in its header.
  const [headerAction, setHeaderAction] = useState<SettingsHeaderAction | null>(null);
  // A level open inside the page that shows its own title (useSettingsPageTitle).
  const [titled, setTitled] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLElement>(null);
  // The panel beside the window that "On this page" and the Appearance preview render into.
  const [aside, setAside] = useState<HTMLDivElement | null>(null);
  const tocRoom = useSettingsAsideRoom(SETTINGS_TOC_WIDTH);
  // Switching level in a stacked drawer hides what has focus (the picked row,
  // or the page the header Back left), so focus follows: to the page's
  // heading, or back to the row of the page just left.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const setRowRef = useCallback((id: string, button: HTMLButtonElement | null) => {
    if (button) rowRefs.current.set(id, button); else rowRefs.current.delete(id);
  }, []);
  const previousView = useRef(view);
  useEffect(() => {
    const previous = previousView.current;
    previousView.current = view;
    if (view === 'menu' || page !== tappedPage.current) tappedPage.current = null;
    if (!stacked || previous === view) return;
    if (view === 'section') headingRef.current?.focus({ preventScroll: true });
    else rowRefs.current.get(page)?.focus({ preventScroll: true });
  }, [view, stacked, page]);

  const openPage = (next: SettingsPage, reveal?: string, tapped = false) => {
    tappedPage.current = tapped ? next : null;
    setOwnView('section');
    onViewChange?.('section');
    onPageChange(next);
    setQuery('');
    setTarget(reveal ? (current) => ({ label: reveal, seq: (current?.seq ?? 0) + 1 }) : null);
  };

  // A request from elsewhere that names a setting points at it once its page shows here.
  useEffect(() => {
    const take = () => {
      const reveal = takeSettingsReveal(page);
      if (reveal) setTarget((current) => ({ label: reveal, seq: (current?.seq ?? 0) + 1 }));
    };
    take();
    return subscribeSettingsRequests(take);
  }, [page]);

  const electron = getElectron();
  const windowPages = useMemo(() => shownSettingsPages({ app: !!electron, customAgents, scriptWorkflows }), [electron, customAgents, scriptWorkflows]);
  const results = useMemo(() => stacked ? [] : searchSettings(query, windowPages, settingsGroupTitle,
    { name, vibrancy: !!electron?.hasVibrancy, runtime: agentStatus?.runtime }),
  [query, stacked, windowPages, name, electron, agentStatus?.runtime]);
  const pick = (result: SettingsSearchResult) => {
    openPage(result.page, result.label);
    requestAnimationFrame(() => headingRef.current?.focus({ preventScroll: true }));
  };

  // A picked search result scrolls its setting into view and marks it briefly.
  useEffect(() => {
    if (!target) return;
    const inTime = frameDeadline(1500);
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reveal = () => {
      const root = contentRef.current;
      const setting = root && findSetting(root, target.label);
      if (setting) {
        setting.scrollIntoView?.({ block: 'center' });
        setting.setAttribute('data-search-hit', '');
        timer = setTimeout(() => setting.removeAttribute('data-search-hit'), SEARCH_HIT_MS);
        return;
      }
      // Pages load lazily; stop looking after a second and a half.
      if (inTime()) frame = requestAnimationFrame(reveal);
    };
    frame = requestAnimationFrame(reveal);
    return () => { cancelAnimationFrame(frame); if (timer) clearTimeout(timer); };
  }, [target]);

  // ⌘F / Ctrl+F searches Settings while the window is open, not the page behind it.
  useEffect(() => {
    if (stacked) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.closest('[data-dictation-recording]')) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f') return;
      event.preventDefault();
      event.stopPropagation();
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [stacked]);

  const registerBack = useCallback((close: (() => void) | null) => { if (backRef) backRef.current = close; }, [backRef]);

  const waiting = <SettingsSkeleton />;
  const heading = <h1 ref={headingRef} tabIndex={-1} className="terminal-settings-heading">{label}</h1>;
  let body: React.ReactNode;
  switch (page) {
    case 'runtime':
      body = workspaceReady ? <ModelPane activeProjectId={activeProject?.id ?? null} /> : waiting;
      break;
    case 'appearance':
      body = <AppearancePane />;
      break;
    case 'backup':
      body = workspaceReady ? <BackupPane /> : waiting;
      break;
    case 'memory':
      body = workspaceReady ? <MemoryPane onNav={onNav} /> : waiting;
      break;
    case 'trash':
      body = <TrashPane onNav={onNav} pages={history.pages} />;
      break;
    case 'archived':
      body = <ArchivedPane onNav={onNav} />;
      break;
    case 'skills':
      body = <SkillsPane />;
      break;
    case 'companion':
      body = <CompanionSettings />;
      break;
    case 'delegation':
      body = <DelegationPane />;
      break;
    case 'workflows':
      body = <WorkflowsPane workspaceId={activeProject?.id ?? null} onNav={onNav} />;
      break;
    default:
      body = <GeneralTopicPage page={page} workspaceReady={workspaceReady} onNav={onNav} />;
  }
  const closeButton = !stacked && onClose && <button type="button" className="ui-overlay-close settings-window__close" aria-label="Close" onClick={onClose}><CloseIcon aria-hidden="true" /></button>;
  const action = stacked ? null : headerAction;
  const content = (
    <section id={contentId} ref={contentRef} className="terminal-settings-content term-scrollbar" aria-label={label}
      key={`${page}:${target?.seq ?? 0}`} data-entrance={stacked && view === 'section' && tappedPage.current === page && !target || undefined}>
      {/* The heading keeps its place as an action comes and goes, so focus on it stays. */}
      {!titled && <div className="settings-titlebar" data-action={action || closeButton ? '' : undefined}>{heading}
        {action && <Button onClick={action.onClick}>{action.icon && <action.icon aria-hidden="true" />}{action.label}</Button>}
        {closeButton}
      </div>}
      <SettingsTargetContext.Provider value={target?.label ?? null}>
        <SettingsOpenContext.Provider value={openPage}>
          <SettingsBackContext.Provider value={registerBack}>
            <SettingsHeaderActionContext.Provider value={stacked ? onHeaderAction ?? null : setHeaderAction}>
              <SettingsPageTitleContext.Provider value={setTitled}>
                <SettingsPageLabelContext.Provider value={titled ? null : label}>
                  <SectionContent>{body}</SectionContent>
                </SettingsPageLabelContext.Provider>
              </SettingsPageTitleContext.Provider>
            </SettingsHeaderActionContext.Provider>
          </SettingsBackContext.Provider>
        </SettingsOpenContext.Provider>
      </SettingsTargetContext.Provider>
    </section>
  );

  if (stacked) return (
    <SettingsLayoutContext.Provider value="phone">
      <div className="terminal-settings terminal-settings--drawer" onClickCapture={captureClick} onKeyDownCapture={captureKey} data-page={page} data-cards="" data-stacked="" data-view={view}>
        <div className="terminal-settings-layout">
          <aside className="terminal-settings-sidebar term-scrollbar">
            <PhoneSettingsMenu name={name} onOpen={(next, tapped) => openPage(next, undefined, tapped)} metaAgentAlert={metaAgentAlert} memoryStopped={memoryStopped} rowRef={setRowRef}
              history={workspaceReady ? history : { trash: 0, archived: 0 }} />
          </aside>
          {content}
        </div>
      </div>
    </SettingsLayoutContext.Provider>
  );
  const searching = query.trim() !== '';
  return (
    <SettingsLayoutContext.Provider value="window">
      <SettingsAsideContext.Provider value={aside}>
        <div className="terminal-settings terminal-settings--window" onClickCapture={captureClick} onKeyDownCapture={captureKey} data-page={page} data-cards="">
          {(searching || titled) && closeButton}
          <WindowNav page={page} pages={windowPages} name={name} query={query} onQuery={setQuery} onOpen={(next) => openPage(next)}
            onSubmit={() => { if (results[0]) pick(results[0]); }}
            history={workspaceReady ? history : { trash: 0, archived: 0 }} metaAgentAlert={metaAgentAlert} memoryStopped={memoryStopped} searchRef={searchRef} />
          {searching ? <SearchResults onClear={() => { setQuery(''); searchRef.current?.focus(); }} query={query} results={results} onPick={pick} /> : content}
        </div>
        {/* Beside the window, outside its edge; drawn only while something is in it. Inside the
            dialog, so it shares the window's focus, Escape and motion, and a click on it is not one on the scrim. */}
        <div ref={setAside} className="settings-window__aside term-scrollbar" />
        {/* Keep the directory mounted when the scrolling column changes. */}
        {!searching && !titled && aside && tocRoom
          && createPortal(<SettingsToc pageKey={`${page}:${target?.seq ?? 0}`} contentRef={contentRef} />, aside)}
      </SettingsAsideContext.Provider>
    </SettingsLayoutContext.Provider>
  );
}
