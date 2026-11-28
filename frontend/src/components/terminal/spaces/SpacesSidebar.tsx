import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { ChevronRightIcon, DocIcon, EyeOffIcon, HomeIcon, KanbanIcon, PlusIcon, SlidersIcon, TableIcon } from '../icons';
import type { FirstRunProgressDto, PageSummaryDto, SpaceSummaryDto, WorkspaceHomeSummaryDto } from 'michi-shared';
import type { Project } from '../../../state/chatTypes';
import { useChatProjects } from '../../../state/chatStore';
import { usePrefs } from '../../../state/prefs';
import { backendConnectionIdForWorkspace, LOCAL_BACKEND_CONNECTION_ID } from '../../../config/backendConnections';
import { useSpaces } from '../../../state/pages/useSpaces';
import { useSpaceTree } from '../../../state/pages/useSpaceTree';
import { subscribePageChanges } from '../../../state/pages/pageEvents';
import { listWorkspaceDatabases, type PageDatabaseSummary } from '../../../services/api/pages';
import { setWorkspaceHomeHidden } from '../../../services/api/spacesHome';
import { useSpacesHomeWorkspaces } from '../../../state/pages/useSpacesHome';
import { sortLiveProjects } from '../../../state/sidebarSelectors';
import type { SpacesHomeTarget } from '../../../state/shellArea';
import { firstRunActive, refreshSpacesFirstRun, useSpacesFirstRun } from '../../../state/metaAgent/spacesFirstRun';
import { clearHeldWorkspaceHome } from '../../../state/pages/workspaceHomeNav';
import { useOfflineConnections } from '../../../state/metaAgent/remoteSpaces';
import { useBackendConnections } from '../../../state/useBackendConnections';
import { remoteMachineName, WorkspaceLocation } from '../../WorkspaceLocation';
import { useCompanionName } from '../../../state/companion/companionName';
import type { OpenNativePageRoute } from './SpacesPage';
import { WorkspaceFirstRunBadge } from './home/MetaAgentSidebarStatus';
import ContextMenu, { MenuPresence, menuOpenKey } from '../../ContextMenu';
import { RowKebab } from '../primitives';
import { Button } from '../../ui/controls';
import '../rail/rail.css';
import './spacesSidebar.css';
import { pageIsWithin, usePageActions } from './usePageActions';
import { SidebarScroller } from '../SidebarScroller';
import { SkeletonList } from '../../ui/Loading';

export type SpacesSidebarCurrent = SpacesHomeTarget | ({ kind: 'page' } & OpenNativePageRoute);
type WorkspaceTarget = { workspaceId: string; backendConnectionId: string };
type Tone = 'calm' | 'pending';

const EXPANDED_KEY = 'michi.spaces-sidebar.expanded';

function readExpanded(): Set<string> {
  try {
    const raw = localStorage.getItem(EXPANDED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []);
  } catch { return new Set(); }
}

function useExpandedWorkspaces(): [ReadonlySet<string>, (key: string) => void] {
  const [expanded, setExpanded] = useState<Set<string>>(readExpanded);
  const toggle = useCallback((key: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key); else next.add(key);
      try { localStorage.setItem(EXPANDED_KEY, JSON.stringify([...next])); } catch { /* optional UI memory */ }
      return next;
    });
  }, []);
  return [expanded, toggle];
}

/**
 * Pages navigation. The agent is not a row here any more: it is the one
 * panel of every area, opened with ⌘J or the Topbar button, and its History
 * is in that panel's menu (DESIGN-v2 §1.4).
 */
export function SpacesSidebar({ current, onOpenHome, onOpenWorkspace, onOpenPage, onOpenAllTasks, onNewSpace, onOpenSettings, settingsOpen }: {
  current: SpacesSidebarCurrent;
  /** Reminder counts are temporarily hidden in Pages navigation. */
  waitingCount?: number;
  onOpenHome: () => void;
  onOpenWorkspace: (target: WorkspaceTarget) => void;
  onOpenPage: (route: OpenNativePageRoute) => void;
  /** Opens All tasks; without it there is no All tasks row. */
  onOpenAllTasks?: () => void;
  onNewSpace: () => void;
  onOpenSettings?: () => void;
  settingsOpen?: boolean;
}) {
  const { projects } = useChatProjects();
  const { prefs } = usePrefs();
  const name = useCompanionName();
  const [expanded, toggle] = useExpandedWorkspaces();
  const workspaces = useMemo(
    () => sortLiveProjects(projects.filter((project) => !project.system && !project.archivedAt && !project.deletedAt), prefs.workspaceOrder ?? []),
    [projects, prefs.workspaceOrder],
  );
  const groups = useMemo(() => {
    const byConnection = new Map<string, Project[]>();
    for (const workspace of workspaces) {
      const connectionId = backendConnectionIdForWorkspace(workspace.id);
      byConnection.set(connectionId, [...(byConnection.get(connectionId) ?? []), workspace]);
    }
    // This computer's workspaces first, then each remote machine's under its name.
    return [...byConnection.entries()].sort(([a], [b]) => Number(a !== LOCAL_BACKEND_CONNECTION_ID) - Number(b !== LOCAL_BACKEND_CONNECTION_ID));
  }, [workspaces]);
  // A remote connection's pages, homes and databases are read from that
  // connection; an offline one's are not shown at all.
  const offline = useOfflineConnections();
  const onlineGroups = useMemo(() => groups.filter(([connectionId]) => !offline.has(connectionId)), [groups, offline]);
  const databases = useWorkspaceDatabases(onlineGroups);
  // All tasks counts the tasks in every reachable workspace's task database.
  const taskCount = databases.items.reduce((sum, database) => sum + (database.role === 'tasks' ? database.rowCount : 0), 0);
  const allTasksCurrent = current.kind === 'all-tasks' && !settingsOpen;
  const homeCurrent = current.kind === 'home' && !settingsOpen;
  const localFirstRun = useSpacesFirstRun(LOCAL_BACKEND_CONNECTION_ID);
  const homeReading = firstRunActive(localFirstRun.data);
  const openHome = useCallback(() => { clearHeldWorkspaceHome(); onOpenHome(); }, [onOpenHome]);

  const openAllTasks = useCallback(() => { clearHeldWorkspaceHome(); onOpenAllTasks?.(); }, [onOpenAllTasks]);

  return (
    <div className="area-side spaces-side" aria-label="Pages navigation">
      <SidebarScroller className="area-side__grow">
        <div className="area-side__row is-strong is-nav" role="button" tabIndex={0} aria-current={homeCurrent ? 'page' : undefined} onClick={openHome} onKeyDown={keys(openHome)}>
          <HomeIcon aria-hidden="true" />
          <span className="area-side__label">Home</span>
          {homeReading && <span className="agent-spinner" role="img" aria-label={`${name} is reading`} />}
        </div>
        {onOpenAllTasks && (
          <div className="area-side__row is-strong is-nav" role="button" tabIndex={0} aria-current={allTasksCurrent ? 'page' : undefined} onClick={openAllTasks} onKeyDown={keys(openAllTasks)}>
            <KanbanIcon aria-hidden="true" />
            <span className="area-side__label">All tasks</span>
            {taskCount > 0 && <span className="area-side__count" aria-label={`${taskCount} tasks`}>{taskCount}</span>}
          </div>
        )}
        <div className="area-side__section">Pages
          <button type="button" className="area-side__section-btn" aria-label="New page" onClick={onNewSpace}><PlusIcon aria-hidden="true" /></button>
        </div>
        {groups.map(([connectionId, list]) => offline.has(connectionId)
          ? <OfflineConnectionWorkspaces key={connectionId} connectionId={connectionId} workspaces={list} current={current} onOpenWorkspace={onOpenWorkspace} />
          : <ConnectionWorkspaces key={connectionId} connectionId={connectionId} workspaces={list} current={current} expanded={expanded}
            onToggle={toggle} onOpenWorkspace={onOpenWorkspace} onOpenPage={onOpenPage} />)}
        {groups.length === 0 && <div className="area-side__note">No pages yet.</div>}
        <div className="area-side__section">Databases</div>
        <DatabaseRows databases={databases} />
      </SidebarScroller>
      <div className="area-side__foot spaces-side__footer">
        <button type="button" className="area-side__row is-strong is-nav" aria-label="Pages settings" aria-current={settingsOpen ? 'page' : undefined} onClick={onOpenSettings}>
          <SlidersIcon aria-hidden="true" /><span className="area-side__label">Pages settings</span>
        </button>
      </div>
    </div>
  );
}

function keys(action: () => void) {
  return (event: React.KeyboardEvent) => {
    if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault();
    action();
  };
}

function ConnectionWorkspaces({ connectionId, workspaces, current, expanded, onToggle, onOpenWorkspace, onOpenPage }: {
  connectionId: string;
  workspaces: Project[];
  current: SpacesSidebarCurrent;
  expanded: ReadonlySet<string>;
  onToggle: (key: string) => void;
  onOpenWorkspace: (target: WorkspaceTarget) => void;
  onOpenPage: (route: OpenNativePageRoute) => void;
}) {
  const { spaces, status: spacesStatus, refresh: refreshSpaces } = useSpaces(connectionId);
  const firstRun = useSpacesFirstRun(connectionId);
  const workspaceHomes = useSpacesHomeWorkspaces(connectionId);
  const homes = useMemo(() => {
    const result = new Map<string, WorkspaceHomeSummaryDto>((workspaceHomes.data ?? firstRun.data?.workspaces ?? []).map((home) => [home.workspaceId, home]));
    // A first read can finish between the ordinary summary polls. Its newer
    // result exposes the new content immediately without erasing cached homes.
    for (const home of firstRun.data?.workspaces ?? []) {
      const current = result.get(home.workspaceId);
      if (!current || (home.firstRun?.updatedAt ?? 0) > (current.firstRun?.updatedAt ?? 0)) result.set(home.workspaceId, home);
    }
    return result;
  }, [workspaceHomes.data, firstRun.data]);
  const [showHidden, setShowHidden] = useState(false);
  const setHidden = useCallback((workspaceId: string, hidden: boolean) => {
    void setWorkspaceHomeHidden(workspaceId, hidden, connectionId)
      .then(() => { workspaceHomes.refresh(); return refreshSpacesFirstRun(connectionId); }, () => {});
  }, [connectionId, workspaceHomes.refresh]);
  const row = (workspace: Project, hidden: boolean) => {
    const own = (spaces ?? []).filter((space) => space.workspaceId === workspace.id);
    const key = `${connectionId}:${workspace.id}`;
    const home = homes.get(workspace.id);
    const run = home?.firstRun ?? null;
    const written = !run || run.state === 'done';
    const tone: Tone = written ? 'calm' : 'pending';
    return (
      <WorkspaceRow key={key} workspace={workspace} connectionId={connectionId} spaces={own} tone={tone} open={expanded.has(key)} run={run}
        proposals={home?.pendingProposals ?? 0}
        hidden={hidden} current={current} onToggle={() => onToggle(key)} onOpenWorkspace={onOpenWorkspace} onOpenPage={onOpenPage}
        onSetHidden={(next) => setHidden(workspace.id, next)} />
    );
  };
  const available = workspaces.filter((workspace) => {
    const home = homes.get(workspace.id);
    // Explicitly created pages remain reachable even before their home is written.
    return (home?.hasContent ?? !!home?.homePageId) || (spaces ?? []).some((space) => space.workspaceId === workspace.id);
  });
  const shown = available.filter((workspace) => (homes.get(workspace.id)?.hiddenAt ?? null) === null);
  const hidden = available.filter((workspace) => (homes.get(workspace.id)?.hiddenAt ?? null) !== null);
  const toggleHidden = () => setShowHidden((value) => !value);
  // The list is known once both its reads have answered: until then nothing listed is loading, not empty.
  const homesRead = workspaceHomes.data !== null || firstRun.data !== null;
  const status = spaces !== null && homesRead ? 'ready' : spacesStatus === 'error' || workspaceHomes.status === 'error' ? 'error' : 'loading';
  const retry = () => { refreshSpaces(); workspaceHomes.refresh(); };
  return <>
    <MachineHeading connectionId={connectionId} />
    {shown.map((workspace) => row(workspace, false))}
    {available.length === 0 && (status === 'ready'
      ? <div className="area-side__note">No pages yet.</div>
      : status === 'loading'
        ? <SkeletonList variant="side" label="Loading pages…" onRetry={retry} />
        : <div className="area-side__note" role="alert">Couldn’t read the pages. <Button variant="ghost" size="sm" onClick={retry}>Retry</Button></div>)}
    {hidden.length > 0 && <>
      <div className="area-side__row spaces-side__hidden" role="button" tabIndex={0} aria-expanded={showHidden} onClick={toggleHidden} onKeyDown={keys(toggleHidden)}>
        <EyeOffIcon aria-hidden="true" />
        <span className="area-side__label">Hidden from Pages</span>
        <span className="area-side__count" aria-label={`${hidden.length} hidden`}>{hidden.length}</span>
      </div>
      {showHidden && hidden.map((workspace) => row(workspace, true))}
    </>}
  </>;
}

/** A remote machine's name over its workspaces; nothing for this computer's. */
function MachineHeading({ connectionId, offline = false }: { connectionId: string; offline?: boolean }) {
  if (connectionId === LOCAL_BACKEND_CONNECTION_ID) return null;
  return (
    <div className="spaces-side__machine" data-offline={offline || undefined}>
      <WorkspaceLocation connectionId={connectionId} />
      {offline && <span className="spaces-side__offline">Offline</span>}
    </div>
  );
}

/**
 * An offline machine's workspaces: listed dimmed, each still opening its
 * home (which says the machine is offline), with none of the pages, counts
 * or first-run state last read from it. Nothing is read while it is offline.
 */
function OfflineConnectionWorkspaces({ connectionId, workspaces, current, onOpenWorkspace }: {
  connectionId: string;
  workspaces: Project[];
  current: SpacesSidebarCurrent;
  onOpenWorkspace: (target: WorkspaceTarget) => void;
}) {
  return <>
    <MachineHeading connectionId={connectionId} offline />
    {workspaces.map((workspace) => {
      const isCurrent = current.kind === 'workspace' && current.workspaceId === workspace.id && current.backendConnectionId === connectionId;
      return (
        <div key={`${connectionId}:${workspace.id}`} className="area-side__row is-strong is-split" aria-current={isCurrent ? 'page' : undefined}
          data-workspace={workspace.id} data-offline="">
          <span className="area-side__twist" aria-hidden="true" />
          <button type="button" className="area-side__main" onClick={() => onOpenWorkspace({ workspaceId: workspace.id, backendConnectionId: connectionId })}>
            <span className="area-side__dot" aria-hidden="true" />
            <span className="area-side__label">{workspace.name}</span>
          </button>
        </div>
      );
    })}
  </>;
}

/** Suggestions waiting for review on a page (Q20: the page itself and this count are where they show). */
function ProposalCount({ count }: { count: number }) {
  if (count <= 0) return null;
  return <span className="area-side__count" aria-label={`${count} ${count === 1 ? 'suggestion' : 'suggestions'} to review`}>{count}</span>;
}

function WorkspaceRow({ workspace, connectionId, spaces, tone, open, run, proposals, hidden, current, onToggle, onOpenWorkspace, onOpenPage, onSetHidden }: {
  workspace: Project;
  connectionId: string;
  spaces: SpaceSummaryDto[];
  tone: Tone;
  open: boolean;
  /** The workspace home's first read, while the Meta agent writes it. */
  run: FirstRunProgressDto | null;
  /** Suggestions waiting for review on the workspace home. */
  proposals: number;
  /** Hidden from Spaces: listed only under the hidden row, with a way to show it again. */
  hidden: boolean;
  current: SpacesSidebarCurrent;
  onToggle: () => void;
  onOpenWorkspace: (target: WorkspaceTarget) => void;
  onOpenPage: (route: OpenNativePageRoute) => void;
  onSetHidden: (hidden: boolean) => void;
}) {
  const isCurrent = current.kind === 'workspace' && current.workspaceId === workspace.id && current.backendConnectionId === connectionId;
  const hasChildren = spaces.length > 0;
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  // The default home is never deleted: hiding it is the only way to take a workspace out of Spaces.
  const sections = [{ items: [hidden
    ? { id: 'show', label: 'Show in Pages', run: () => onSetHidden(false) }
    : { id: 'hide', label: 'Hide from Pages', run: () => onSetHidden(true) }] }];
  return <>
    <div className="area-side__row is-strong is-split t-row-hover" aria-current={isCurrent ? 'page' : undefined} data-workspace={workspace.id} data-first-run={run?.state}
      data-hidden={hidden || undefined} data-menu-open={menu ? '' : undefined} data-context-target=""
      onContextMenu={(event) => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY }); }}>
      {hasChildren
        ? <button type="button" className="area-side__twist" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${workspace.name}`} onClick={onToggle}><ChevronRightIcon size="sm" aria-hidden="true" /></button>
        : <span className="area-side__twist" aria-hidden="true" />}
      <button type="button" className="area-side__main" onClick={() => onOpenWorkspace({ workspaceId: workspace.id, backendConnectionId: connectionId })}>
        <span className="area-side__dot" data-tone={tone} aria-hidden="true" />
        <span className="area-side__label">{workspace.name}</span>
        <WorkspaceFirstRunBadge run={run} />
      </button>
      <ProposalCount count={proposals} />
      <RowKebab open={!!menu} onOpen={point => setMenu(open => open ? null : point)} ariaLabel={`Actions for ${workspace.name}`} />
    </div>
    <MenuPresence>{menu && <ContextMenu key={menuOpenKey(menu)} x={menu.x} y={menu.y} sections={sections} onClose={() => setMenu(null)} />}</MenuPresence>
    {open && hasChildren && <WorkspacePages workspaceId={workspace.id} connectionId={connectionId} spaces={spaces} current={current} onOpenPage={onOpenPage} onOpenWorkspace={onOpenWorkspace} />}
  </>;
}

function WorkspacePages({ workspaceId, connectionId, spaces, current, onOpenPage, onOpenWorkspace }: {
  workspaceId: string;
  connectionId: string;
  spaces: SpaceSummaryDto[];
  current: SpacesSidebarCurrent;
  onOpenPage: (route: OpenNativePageRoute) => void;
  onOpenWorkspace: (target: WorkspaceTarget) => void;
}) {
  const { pages, status } = useSpaceTree({ backendConnectionId: connectionId, workspaceId });
  const [menu, setMenu] = useState<{ page: PageSummaryDto; x: number; y: number } | null>(null);
  const readOnly = status !== 'ready';
  const actions = usePageActions({
    identity: { workspaceId, backendConnectionId: connectionId }, pages: pages ?? [], readOnly,
    onOpen: pageId => onOpenPage({ pageId, workspaceId, backendConnectionId: connectionId }),
    onChanged: () => {}, // notifyPageChanged refreshes the sidebar's tree and Space summaries.
    onTrashed: target => {
      if (current.kind === 'page' && current.workspaceId === workspaceId && current.backendConnectionId === connectionId
        && pageIsWithin(pages ?? [], current.pageId, target.id)) onOpenWorkspace({ workspaceId, backendConnectionId: connectionId });
    },
  });
  const children = useMemo(() => {
    const map = new Map<string, PageSummaryDto[]>();
    for (const page of pages ?? []) {
      if (!page.parentId) continue;
      map.set(page.parentId, [...(map.get(page.parentId) ?? []), page]);
    }
    for (const list of map.values()) list.sort((a, b) => a.position - b.position || a.title.localeCompare(b.title));
    return map;
  }, [pages]);
  const roots = [...spaces].sort((a, b) => a.position - b.position || a.title.localeCompare(b.title));
  const row = (page: PageSummaryDto, depth: number, seen: ReadonlySet<string>): React.ReactNode => {
    const isCurrent = current.kind === 'page' && current.pageId === page.id && current.backendConnectionId === connectionId;
    const open = () => onOpenPage({ pageId: page.id, workspaceId, backendConnectionId: connectionId });
    const nextSeen = new Set(seen).add(page.id);
    return (
      <React.Fragment key={page.id}>
        <div className="area-side__row is-page is-split t-row-hover" style={{ '--page-depth': depth } as React.CSSProperties}
          data-page-id={page.id} data-menu-open={menu?.page.id === page.id ? '' : undefined} data-context-target=""
          aria-current={isCurrent ? 'page' : undefined}
          onContextMenu={event => { event.preventDefault(); setMenu({ page, x: event.clientX, y: event.clientY }); }}>
          <button type="button" className="area-side__main" aria-current={isCurrent ? 'page' : undefined} onClick={open}>
            <DocIcon aria-hidden="true" />
            <span className="area-side__label">{page.title || 'Untitled page'}</span>
          </button>
          <ProposalCount count={page.pendingProposals} />
          <RowKebab open={menu?.page.id === page.id} onOpen={point => setMenu(open => open?.page.id === page.id ? null : { page, ...point })} ariaLabel={`Actions for ${page.title || 'Untitled page'}`} />
        </div>
        {(children.get(page.id) ?? []).filter((child) => !seen.has(child.id)).map((child) => row(child, depth + 1, nextSeen))}
      </React.Fragment>
    );
  };
  return <>
    {roots.map((space) => row(space, 0, new Set()))}
    <AnimatePresence>{menu && <ContextMenu key={menuOpenKey(menu)} x={menu.x} y={menu.y} onClose={() => setMenu(null)} sections={[
      { items: [
        { id: 'child', label: 'Add a page inside', disabled: readOnly, run: () => actions.createChild(menu.page.id) },
        { id: 'rename', label: 'Rename', disabled: readOnly, run: () => actions.rename(menu.page) },
        ...(menu.page.parentId ? [{ id: 'move', label: 'Move…', disabled: readOnly, run: () => actions.move(menu.page) }] : []),
      ] },
      { items: [{ id: 'trash', label: menu.page.parentId ? 'Move to trash' : 'Move page to trash', danger: true, disabled: readOnly, run: () => actions.trash(menu.page) }] },
    ]} />}</AnimatePresence>
    {actions.dialog}
  </>;
}

/** A database and the connection it was read from. */
type ListedDatabase = PageDatabaseSummary & { backendConnectionId: string };

interface WorkspaceDatabases {
  /** Loading until the first read answers; error when no workspace's databases could be read. */
  status: 'loading' | 'ready' | 'error';
  items: ListedDatabase[];
  retry: () => void;
}

/** The databases of the workspaces listed, read again when a page changes: the Databases list and All tasks' count. */
function useWorkspaceDatabases(groups: ReadonlyArray<readonly [string, Project[]]>): WorkspaceDatabases {
  const [databases, setDatabases] = useState<Pick<WorkspaceDatabases, 'status' | 'items'>>({ status: 'loading', items: [] });
  const [version, setVersion] = useState(0);
  const retry = useCallback(() => setVersion((value) => value + 1), []);
  const signature = groups.map(([connectionId, list]) => `${connectionId}:${list.map((item) => item.id).join(',')}`).join('|');
  useEffect(() => {
    const unsubscribe = groups.map(([backendConnectionId]) => subscribePageChanges({ backendConnectionId }, () => setVersion((value) => value + 1)));
    return () => { for (const stop of unsubscribe) stop(); };
    // groups is re-derived each render; its content is captured by signature.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
  useEffect(() => {
    const controller = new AbortController();
    const requests = groups.flatMap(([backendConnectionId, list]) => list.map((workspace) =>
      listWorkspaceDatabases(workspace.id, { backendConnectionId, workspaceId: workspace.id, signal: controller.signal })
        .then((items) => items.map((database): ListedDatabase => ({ ...database, backendConnectionId })))));
    void Promise.allSettled(requests).then((results) => {
      if (controller.signal.aborted) return;
      const failedAll = results.length > 0 && results.every((result) => result.status === 'rejected');
      // A read that fails keeps what an earlier one listed.
      setDatabases((current) => failedAll
        ? (current.status === 'ready' ? current : { status: 'error', items: [] })
        : { status: 'ready', items: results.flatMap((result) => result.status === 'fulfilled' ? result.value : []) });
    });
    return () => controller.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, version]);
  return { ...databases, retry };
}

function DatabaseRows({ databases }: { databases: WorkspaceDatabases }) {
  const connections = useBackendConnections();
  // A workspace's task database is not listed: All tasks stands for them.
  const shown = databases.items.filter((database) => database.role !== 'tasks');
  if (shown.length === 0) {
    if (databases.status === 'loading') return <SkeletonList variant="side" rows={2} label="Loading databases…" onRetry={databases.retry} />;
    if (databases.status === 'error') return <div className="area-side__note" role="alert">Couldn’t read the databases. <Button variant="ghost" size="sm" onClick={databases.retry}>Retry</Button></div>;
    return <div className="area-side__note">No databases yet.</div>;
  }
  return <>{[...shown].sort((a, b) => a.title.localeCompare(b.title)).map((database) => {
    const machine = remoteMachineName(database.backendConnectionId, connections);
    return (
      <div key={`${database.backendConnectionId}:${database.workspaceId}:${database.id}`} className="area-side__row is-strong" aria-disabled="true">
        <TableIcon aria-hidden="true" />
        <span className="area-side__label">{database.title || 'Untitled database'}</span>
        {machine && <span className="area-side__sub spaces-side__db-machine">{machine}</span>}
        <span className="area-side__count">{database.rowCount}</span>
      </div>
    );
  })}</>;
}
