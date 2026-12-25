import { useCallback, useEffect, useMemo, useRef, type MutableRefObject } from 'react';
import type { TreeMessagePage } from '../services/api';
import { isLocalConnectionId, projectConnectionId } from '../config/backendConnections';
import type { ChatAction, ChatNodeState, Project, Tree } from './chatTypes';
import { isListedThread, isSidebarListedThread } from './conversationVisibility';
import { EARLIER_GROUP_KEY, isEarlierWorkspace } from './earlierWorkspaces';
import type { Prefs } from './prefs';
import { whenRemoteFirstPaint } from './remoteFirstPaint';
import { isWorkspaceExpanded, sortLiveProjects, sortTrees } from './sidebarSelectors';
import { HOME_NOW_ROWS, selectHomeSinceYouLeft } from './home/homeNow';
import { installTreeMessagePage } from './treeMessageInstall';
import type { TreeMessageRequests } from './treeMessageRequests';

/** Threads read ahead per pass, at most: what the sidebar and Home can show without a scroll. */
export const SIDEBAR_PRELOAD_LIMIT = 12;
/** Bot threads read ahead per pass, at most, besides those: the Bots' main chats and their tasks' sessions. */
export const BOT_PRELOAD_LIMIT = 8;
/** After hydration: the visible thread and the boot's own reads go first. */
export const SIDEBAR_PRELOAD_START_MS = 1500;
/** A thread the pool turned away (busy) or that failed is tried this many times. */
const MAX_ATTEMPTS = 3;
const RETRY_MS = 5000;

type PreloadPrefs = Pick<Prefs, 'sidebarExpanded' | 'workspaceOrder' | 'sidebarThreadLimit'> & Partial<Pick<Prefs, 'enableBotMode'>>;

interface PreloadTarget {
  projectId: string;
  treeId: string;
}

const targetKey = (target: PreloadTarget) => `${target.projectId}::${target.treeId}`;

/**
 * The thread's root has not been read: opening it would show a skeleton. Not
 * one this window opened and let go (conversationRetention.ts): opening it
 * again reads its whole first page, where the reader left off.
 */
function waiting(tree: Tree, nodes: Readonly<Record<string, ChatNodeState | undefined>>): boolean {
  const root = nodes[tree.rootNodeId];
  return !!root && root.messagesLoaded === false && !root.historyBefore && !root.deletedAt && root.releasedLastMessageAt === undefined;
}

/**
 * The threads worth reading before they are opened, most likely first: the
 * active workspace's rows, the unread conversations Home lists ("Since you left"), the rows of the other
 * open workspaces, then what a click on a closed workspace opens (its active
 * thread). Workspaces folded into Earlier count only while that group is open
 * (a workspace kept out of it by a pane or running work is not seen here).
 * Then, with Bot mode on, the Bot threads those lists leave out, newest first:
 * each Bot's main chat (the Bot list) and its tasks' sessions (Tasks), at most
 * BOT_PRELOAD_LIMIT more. Only threads still unread into this window, never
 * the one on screen (its own read loads it), at most SIDEBAR_PRELOAD_LIMIT.
 */
export function sidebarPreloadTargets(
  projects: readonly Project[],
  nodes: Readonly<Record<string, ChatNodeState | undefined>>,
  prefs: PreloadPrefs,
  activeProjectId: string | null,
  now = Date.now(),
): PreloadTarget[] {
  const all = sortLiveProjects(projects, prefs.workspaceOrder);
  const earlierOpen = prefs.sidebarExpanded.groups?.[EARLIER_GROUP_KEY] === true;
  const earlier = { activeProjectId, now, nodes, openPaneIds: [], workRunning: new Set<string>() };
  const shown = earlierOpen ? all : all.filter((project) => !isEarlierWorkspace(project, earlier));
  const rowLimit = Math.max(0, prefs.sidebarThreadLimit ?? 5);
  const out: PreloadTarget[] = [];
  const seen = new Set<string>();
  const add = (project: Project, tree: Tree | undefined, limit = SIDEBAR_PRELOAD_LIMIT) => {
    if (!tree || out.length >= limit) return;
    if (project.id === activeProjectId && tree.id === project.activeTreeId) return;
    const target = { projectId: project.id, treeId: tree.id };
    const key = targetKey(target);
    if (seen.has(key)) return;
    seen.add(key);
    if (waiting(tree, nodes)) out.push(target);
  };
  const newestFirst = (a: { tree: Tree }, b: { tree: Tree }) =>
    (b.tree.lastActiveAt ?? b.tree.createdAt ?? 0) - (a.tree.lastActiveAt ?? a.tree.createdAt ?? 0);
  const rows = (project: Project) => sortTrees(project.trees.filter((tree) => tree.kind !== 'merge'
    && isSidebarListedThread(tree, nodes[tree.rootNodeId])), project.activeTreeId).slice(0, rowLimit);
  const open = shown.filter((project) => isWorkspaceExpanded(prefs.sidebarExpanded, project.id, activeProjectId));
  const active = open.find((project) => project.id === activeProjectId);
  if (active) for (const tree of rows(active)) add(active, tree);
  // Home lists them whatever the sidebar folds: its rows before "N more" (state/home/homeNow.ts). A running conversation is already read.
  for (const row of selectHomeSinceYouLeft(all, nodes as Record<string, ChatNodeState>, null).rows.slice(0, HOME_NOW_ROWS)) {
    const project = all.find((candidate) => candidate.id === row.projectId);
    if (project) add(project, project.trees.find((tree) => tree.id === row.treeId));
  }
  for (const project of open) if (project !== active) for (const tree of rows(project)) add(project, tree);
  for (const project of shown) {
    if (open.includes(project)) continue;
    const tree = project.trees.find((candidate) => candidate.id === project.activeTreeId);
    if (tree && isSidebarListedThread(tree, nodes[tree.rootNodeId])) add(project, tree);
  }
  if (prefs.enableBotMode) {
    const bots = all.flatMap((project) => project.trees
      .filter((tree) => tree.kind !== 'merge' && !!nodes[tree.rootNodeId]?.botId && isListedThread(tree, nodes[tree.rootNodeId]))
      .map((tree) => ({ project, tree })))
      .sort(newestFirst);
    const limit = out.length + BOT_PRELOAD_LIMIT;
    for (const { project, tree } of bots) add(project, tree, limit);
  }
  return out;
}

function saveData(): boolean {
  return typeof navigator !== 'undefined'
    && (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
}

/**
 * Read the newest few messages of each branch (TREE_PRELOAD_PAGE) of the
 * threads the sidebar, Home and Bot mode show, once the workspace is loaded, and install
 * them, so opening one shows its latest messages at once. Older history pages
 * in on scroll, as after any first page.
 *
 * - One read at a time at idle, through the provider's pool: a click on a
 *   thread whose read is on its way joins it, and hover intent keeps a slot.
 * - A remote page is not a view, so it is kept here rather than in the remote
 *   snapshot cache (which keeps the last few threads viewed for the next boot)
 *   and handed to it (`noteRemotePage`) when its thread is opened.
 * - Nothing is read with Save-Data on.
 */
export function useSidebarPreload({
  hydrated,
  projects,
  activeProjectId,
  prefs,
  nodesRef,
  dispatch,
  requests,
  noteRemotePage,
}: {
  hydrated: boolean;
  projects: Project[];
  activeProjectId: string | null;
  prefs: PreloadPrefs;
  nodesRef: MutableRefObject<Record<string, ChatNodeState>>;
  dispatch: (action: ChatAction) => void;
  requests: TreeMessageRequests;
  noteRemotePage?: (project: Project, treeId: string, page: TreeMessagePage) => void;
}): void {
  const latest = useRef({ projects, activeProjectId, noteRemotePage });
  latest.current = { projects, activeProjectId, noteRemotePage };
  const attemptsRef = useRef(new Map<string, number>());
  const remotePagesRef = useRef(new Map<string, { treeId: string; page: TreeMessagePage }>());
  const { sidebarExpanded, workspaceOrder, sidebarThreadLimit, enableBotMode } = prefs;
  // Projects change on structure and activity, not on streamed text; the
  // nodes are read as they are then (each read checks them again).
  const targets = useMemo(
    () => (hydrated ? sidebarPreloadTargets(projects, nodesRef.current, { sidebarExpanded, workspaceOrder, sidebarThreadLimit, enableBotMode }, activeProjectId) : []),
    [hydrated, projects, sidebarExpanded, workspaceOrder, sidebarThreadLimit, enableBotMode, activeProjectId, nodesRef],
  );
  const signature = targets.map(targetKey).join('\n');
  const targetsRef = useRef(targets);
  targetsRef.current = targets;

  const activeProject = activeProjectId ? projects.find((project) => project.id === activeProjectId) : undefined;
  const activeKey = activeProject?.activeTreeId ? `${activeProject.id}::${activeProject.activeTreeId}` : '';
  const flushOpened = useCallback((key: string) => {
    const kept = remotePagesRef.current.get(key);
    const project = latest.current.projects.find((candidate) => `${candidate.id}::${candidate.activeTreeId}` === key);
    if (!kept || !project || project.id !== latest.current.activeProjectId) return;
    remotePagesRef.current.delete(key);
    try { latest.current.noteRemotePage?.(project, kept.treeId, kept.page); } catch { /* the cache is best effort */ }
  }, []);
  useEffect(() => { if (activeKey) flushOpened(activeKey); }, [activeKey, flushOpened]);

  useEffect(() => {
    if (!signature || saveData()) return;
    let stopped = false;
    const timers = new Set<() => void>();
    const later = (ms: number, idle = false) => new Promise<void>((resolve) => {
      let cancel: () => void;
      const done = () => { timers.delete(cancel); resolve(); };
      if (idle && typeof window.requestIdleCallback === 'function') {
        const id = window.requestIdleCallback(done, { timeout: 2000 });
        cancel = () => { window.cancelIdleCallback(id); resolve(); };
      } else {
        const id = window.setTimeout(done, ms);
        cancel = () => { window.clearTimeout(id); resolve(); };
      }
      timers.add(cancel);
    });
    const attempts = attemptsRef.current;
    const failed = (key: string) => attempts.set(key, (attempts.get(key) ?? 0) + 1);

    (async () => {
      await later(SIDEBAR_PRELOAD_START_MS);
      for (let again = true; again && !stopped;) {
        again = false;
        for (const target of targetsRef.current) {
          const key = targetKey(target);
          if (stopped) return;
          if ((attempts.get(key) ?? 0) >= MAX_ATTEMPTS) continue;
          const connectionId = latest.current.projects.find((project) => project.id === target.projectId)?.backendConnectionId;
          await whenRemoteFirstPaint(connectionId);
          await later(250, true);
          if (stopped) return;
          const project = latest.current.projects.find((candidate) => candidate.id === target.projectId);
          const tree = project?.trees.find((candidate) => candidate.id === target.treeId);
          if (!project || !tree || !waiting(tree, nodesRef.current)) continue;
          const read = requests.preload(project, target.treeId, nodesRef.current);
          if (!read) {
            failed(key);
            again = true;
            continue;
          }
          try {
            const page = await read.promise;
            if (!isLocalConnectionId(projectConnectionId(project))) {
              const kept = remotePagesRef.current;
              kept.delete(key);
              kept.set(key, { treeId: target.treeId, page });
              for (const old of kept.keys()) {
                if (kept.size <= SIDEBAR_PRELOAD_LIMIT) break;
                kept.delete(old);
              }
              flushOpened(key);
            }
            if (stopped || read.foreground) continue;
            installTreeMessagePage({ nodesRef, dispatch }, page, [...read.nodes.keys()], read.nodes);
          } catch {
            if (stopped) return;
            failed(key);
            again = true;
          }
        }
        if (again) await later(RETRY_MS);
      }
    })();
    return () => {
      stopped = true;
      for (const cancel of [...timers]) cancel();
    };
  }, [signature, nodesRef, dispatch, requests, flushOpened]);
}
