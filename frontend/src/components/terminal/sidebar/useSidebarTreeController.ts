import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useChatActions, useChatNodeReader, useChatNodesSnapshot, useChatPanes, useChatProjects } from '../../../state/chatStore';
import { usePrefs, type Prefs } from '../../../state/prefs';
import { isSidebarConversationNode, isSidebarListedThread } from '../../../state/conversationVisibility';
import {
  isBranchExpanded,
  isThreadExpanded,
  isWorkspaceExpanded,
  orderPinnedFirst,
  type NodePinnedAt,
} from '../../../state/sidebarSelectors';
import { branchParentOf, buildTree, findTreeIdForNode, type TreeNode } from '../../../state/tree';
import { navigateToNode } from '../../../state/navigateToNode';
import { buildTreeContextMenu } from '../../../lib/treeContextMenu';
import { prefersReducedMotion } from '../../../hooks/useReducedMotion';
import type { MenuSection } from '../../ContextMenu';
import type { ChatNodeState, Project, ProjectEdge, Tree } from '../../../state/chatTypes';
import { exportPanelEvent, revealWorkspaceEvent } from '../../../state/appEvents';
import { orderSidebarChildren, type BranchFacts } from '../../../state/sidebarBranches';
import { usePhoneDrawerClose } from './phoneDrawer';
import { afterNextPaint } from '../../../lib/afterNextPaint';

type Expanded = Prefs['sidebarExpanded'];

interface BranchMenu {
  x: number;
  y: number;
  targetId: string;
  project: Project;
}

/** Flat DFS for ⇧+click range selection (thread roots excluded), in the
 *  state/recency order of the rows. Collapsed branches are still included. */
export function flattenBranchIds(
  trees: readonly Tree[],
  edges: readonly ProjectEdge[],
  isAlive: (id: string) => boolean,
  pinnedAt: NodePinnedAt,
  facts: BranchFacts,
): string[] {
  const ids: string[] = [];
  const visit = (node: TreeNode, isRoot: boolean) => {
    if (!isRoot) ids.push(node.nodeId);
    for (const child of isRoot ? orderSidebarChildren(node.children, facts) : node.children) visit(child, false);
  };
  for (const tree of trees) {
    if (tree.archivedAt || !isAlive(tree.rootNodeId)) continue;
    visit(orderPinnedFirst(buildTree(tree.rootNodeId, edges, isAlive), pinnedAt), true);
  }
  return ids;
}

/** What a thread row knows about itself when it is clicked. */
export interface ThreadRowClick {
  hasBranches: boolean;
  expanded: boolean;
  isActive: boolean;
  /** The thread rows the view shows, in order: ⇧+click selects a range of these. */
  shownTreeIds: readonly string[];
}

/** Whether the sidebar still lists `nodeId`: it is not in Trash, and neither
 *  its thread nor its workspace is archived or deleted. */
function listedInSidebar(
  nodeId: string,
  projects: readonly Project[],
  readNode: (id: string) => ChatNodeState | undefined,
): boolean {
  const node = readNode(nodeId);
  if (!node || node.deletedAt || !isSidebarConversationNode(node)) return false;
  const project = projects.find((p) => !p.deletedAt && !p.archivedAt && p.chatIds.includes(nodeId));
  const treeId = project ? findTreeIdForNode(nodeId, project) : null;
  const tree = project?.trees.find((t) => t.id === treeId);
  return !!tree && isSidebarListedThread(tree, readNode(tree.rootNodeId));
}

/** Pin both ends of a thread/workspace switch into the explicit maps so every
 *  row keeps the expand/collapse state it showed right before the switch.
 *  Threads default to open when they are their project's active tree, so
 *  activating `nextTreeId` moves that default inside the destination project:
 *  its current active tree is pinned open and the incoming tree pinned
 *  collapsed. Workspaces default to open when active: the outgoing one is
 *  pinned open, the incoming one collapsed. Explicit entries are left alone.
 *  `nextTreeId === null` switches workspace only. */
function pinBeforeSwitch(
  cur: Expanded,
  projects: readonly Project[],
  activeProjectId: string | null,
  nextTreeId: string | null,
  nextProjectId: string | null,
): Expanded {
  let threads = cur.threads;
  const destActiveTreeId = projects.find((p) => p.id === nextProjectId)?.activeTreeId ?? null;
  if (nextTreeId && nextTreeId !== destActiveTreeId) {
    if (destActiveTreeId && threads[destActiveTreeId] === undefined) {
      threads = { ...threads, [destActiveTreeId]: true };
    }
    if (threads[nextTreeId] === undefined) threads = { ...threads, [nextTreeId]: false };
  }
  let workspaces = cur.workspaces;
  if (activeProjectId && activeProjectId !== nextProjectId && workspaces[activeProjectId] === undefined) {
    workspaces = { ...workspaces, [activeProjectId]: true };
  }
  if (nextProjectId && nextProjectId !== activeProjectId && workspaces[nextProjectId] === undefined) {
    workspaces = { ...workspaces, [nextProjectId]: false };
  }
  return threads !== cur.threads || workspaces !== cur.workspaces
    ? { ...cur, threads, workspaces }
    : cur;
}

/**
 * Tree controller shared by the sidebar's structure view (WorkspaceTree) and
 * activity view (ActivityView): expand/collapse state, thread and branch
 * navigation, thread and branch selection, revealing the focused pane, and
 * the branch context menu. The views keep only their own data derivation and
 * layout.
 *
 * `branchIdsForProject` returns a project's branch ids in the view's on-screen
 * order (see `flattenBranchIds`) for ⇧+click range selection.
 *
 * `phoneDrawer`: the view is the phone drawer's, which lists no branches
 * (ST-36, see `isThreadOpen`).
 *
 * `listsWorkspaces`: the view has a header per workspace, so it shows a
 * workspace the user jumped to from its header (see the reveal below).
 *
 * `chatViewActive`: the main column shows the conversations, so the focused
 * one has a row to bring into view (see the reveal below).
 */
export function useSidebarTreeController({
  onActivate,
  branchIdsForProject,
  phoneDrawer = false,
  listsWorkspaces = false,
  chatViewActive = true,
}: {
  onActivate?: () => void;
  branchIdsForProject: (project: Project) => string[];
  phoneDrawer?: boolean;
  listsWorkspaces?: boolean;
  chatViewActive?: boolean;
}) {
  const { projects, activeProjectId, activeProject, selection, treeSelection } = useChatProjects();
  const { focusedPane, openPanes, tabPanes, paneItems } = useChatPanes();
  const {
    selectProject,
    activateTree,
    openPane,
    openPaneInTree,
    setFocusedNodeId,
    toggleSelection,
    clearSelection,
    toggleTreeSelection,
    clearTreeSelection,
    createBlankChild,
    deleteNode,
    trimNode,
    extractNodeTree,
    archiveNode,
    createMergedChat,
    createDigest,
    archiveTree,
    pinNode,
    unpinNode,
    zoomPane,
  } = useChatActions();
  const { prefs, setPref } = usePrefs();
  const nodes = useChatNodesSnapshot();
  const sidebarExpanded = prefs.sidebarExpanded;

  // ── Expansion ──
  // One click can write sidebarExpanded more than once (a switch's snapshot,
  // then the row's own toggle). Every write goes through the latest value, so
  // the second write builds on the first instead of on this render's copy.
  const latestExpanded = useRef(sidebarExpanded);
  const renderedExpanded = useRef(sidebarExpanded);
  if (renderedExpanded.current !== sidebarExpanded) {
    renderedExpanded.current = sidebarExpanded;
    latestExpanded.current = sidebarExpanded;
  }
  const updateExpanded = useCallback(
    (update: (cur: Expanded) => Expanded) => {
      const cur = latestExpanded.current;
      const next = update(cur);
      if (next === cur) return;
      latestExpanded.current = next;
      setPref('sidebarExpanded', next);
    },
    [setPref],
  );

  // The phone drawer gives every conversation one line and lists no branches:
  // the title menu at the top of the conversation has them (ST-36). So there
  // no thread is ever open, whatever the shared preference says.
  const isThreadOpen = useCallback(
    (treeId: string, ownerActiveTreeId: string | null) =>
      !phoneDrawer && isThreadExpanded(sidebarExpanded, treeId, ownerActiveTreeId),
    [phoneDrawer, sidebarExpanded],
  );
  const isBranchOpen = useCallback(
    (nodeId: string) => isBranchExpanded(sidebarExpanded, nodeId),
    [sidebarExpanded],
  );

  const toggleThread = useCallback(
    (treeId: string) => {
      const ownerActiveTreeId =
        projects.find((p) => p.trees.some((t) => t.id === treeId))?.activeTreeId ?? null;
      updateExpanded((cur) => ({
        ...cur,
        threads: { ...cur.threads, [treeId]: !isThreadExpanded(cur, treeId, ownerActiveTreeId) },
      }));
    },
    [projects, updateExpanded],
  );

  const setThreadExpanded = useCallback(
    (treeId: string, expanded: boolean) =>
      updateExpanded((cur) => ({ ...cur, threads: { ...cur.threads, [treeId]: expanded } })),
    [updateExpanded],
  );

  const toggleBranch = useCallback(
    (nodeId: string) =>
      updateExpanded((cur) => ({
        ...cur,
        branches: { ...cur.branches, [nodeId]: !cur.branches[nodeId] },
      })),
    [updateExpanded],
  );

  /** Pin the visible expand state before a thread/workspace switch (see
   *  pinBeforeSwitch). `adjust` edits the pinned value in the same write.
   *  The phone drawer opens no thread, so it has none to pin. */
  const snapshotBeforeSwitch = useCallback(
    (nextTreeId: string | null, nextProjectId: string | null, adjust?: (next: Expanded) => Expanded) =>
      updateExpanded((cur) => {
        const next = pinBeforeSwitch(cur, projects, activeProjectId, phoneDrawer ? null : nextTreeId, nextProjectId);
        return adjust ? adjust(next) : next;
      }),
    [updateExpanded, projects, activeProjectId, phoneDrawer],
  );

  // ── Navigation ──
  const anchorRef = useRef<string | null>(null);
  const treeAnchorRef = useRef<string | null>(null);

  // A conversation chosen in the phone drawer: the drawer is hidden in this
  // frame and the conversation opens once that frame is on screen. Opening
  // it renders a whole transcript, and in the same frame the tap would show
  // nothing at all until it was done. The drawer still goes at once, with
  // no slide, and with it what lies over the page (TerminalShell).
  const closeDrawer = usePhoneDrawerClose();
  const openFromDrawer = useCallback((open: () => void) => {
    if (!phoneDrawer || !closeDrawer) { open(); return; }
    closeDrawer();
    afterNextPaint(open);
  }, [phoneDrawer, closeDrawer]);

  /** Open `nodeId` in `treeId` of `project` wherever it lives (navigateToNode).
   *  Any thread it switches to is activated, so its replies count as read: also
   *  another workspace's shown thread. The snapshot comes first, so the switch
   *  changes no row's expand state. */
  const openInTree = useCallback(
    (project: Project, treeId: string, nodeId: string) => {
      if (project.id !== activeProjectId || treeId !== project.activeTreeId) snapshotBeforeSwitch(treeId, project.id);
      navigateToNode(
        { projects, activeProjectId, selectProject, openPane, openPaneInTree, activateTree, setFocusedNodeId },
        nodeId,
        project.id,
        treeId,
      );
    },
    [projects, activeProjectId, snapshotBeforeSwitch, openPaneInTree, selectProject, activateTree, openPane, setFocusedNodeId],
  );

  /** Click on a thread row body: open + focus the tree's root, even when the
   *  thread is already active (a branch may hold the focus). */
  const openThreadRoot = useCallback(
    (tree: Pick<Tree, 'id' | 'rootNodeId'>, project: Project) => {
      if (selection.size > 0) clearSelection();
      anchorRef.current = tree.rootNodeId;
      treeAnchorRef.current = tree.id;
      openFromDrawer(() => {
        openInTree(project, tree.id, tree.rootNodeId);
        onActivate?.();
      });
    },
    [selection, clearSelection, openInTree, onActivate, openFromDrawer],
  );

  /** ⌘/Ctrl-click toggles the thread in the thread selection; ⇧-click adds
   *  the shown rows from the anchor through it. */
  const selectThread = useCallback(
    (treeId: string, shownTreeIds: readonly string[], event: React.MouseEvent) => {
      if (event.metaKey || event.ctrlKey) {
        event.preventDefault();
        toggleTreeSelection(treeId);
        treeAnchorRef.current = treeId;
        return;
      }
      if (event.shiftKey && treeAnchorRef.current) {
        event.preventDefault();
        const a = shownTreeIds.indexOf(treeAnchorRef.current);
        const b = shownTreeIds.indexOf(treeId);
        if (a === -1 || b === -1) return;
        const [lo, hi] = a < b ? [a, b] : [b, a];
        for (const id of shownTreeIds.slice(lo, hi + 1)) {
          if (!treeSelection.has(id)) toggleTreeSelection(id);
        }
        return;
      }
      if (treeSelection.size > 0) clearTreeSelection();
      treeAnchorRef.current = treeId;
    },
    [treeSelection, toggleTreeSelection, clearTreeSelection],
  );

  /** Click on a thread row. ⌘/⇧ only select (see selectThread). A plain
   *  click always opens and focuses the root, even on the active thread (a
   *  branch may hold the focus), then: a collapsed thread expands, the open
   *  active one collapses, an open inactive one stays open. The phone
   *  drawer's rows fold nothing (ST-36). The second click of a double-click
   *  opens again but doesn't fold back what the first one unfolded: the
   *  double-click zooms (zoomRow). */
  const clickThreadRow = useCallback(
    (tree: Tree, project: Project, event: React.MouseEvent | undefined, row: ThreadRowClick) => {
      if (event && (event.metaKey || event.ctrlKey || event.shiftKey)) {
        selectThread(tree.id, row.shownTreeIds, event);
        return;
      }
      openThreadRoot(tree, project);
      if (event && event.detail > 1) return;
      if (!phoneDrawer && row.hasBranches && (!row.expanded || row.isActive)) toggleThread(tree.id);
    },
    [selectThread, openThreadRoot, toggleThread, phoneDrawer],
  );

  const selectBranch = useCallback(
    (nodeId: string, event: React.MouseEvent) => {
      // ⌘/Ctrl+click — toggle this node in/out of the multi-selection.
      if (event.metaKey || event.ctrlKey) {
        event.preventDefault();
        toggleSelection(nodeId);
        anchorRef.current = nodeId;
        return;
      }
      const owningProject = projects.find((p) => !p.deletedAt && p.chatIds.includes(nodeId));
      // ⇧+click — additive range from the anchor through this node.
      if (event.shiftKey && anchorRef.current) {
        event.preventDefault();
        if (!owningProject) return;
        const ids = branchIdsForProject(owningProject);
        const a = ids.indexOf(anchorRef.current);
        const b = ids.indexOf(nodeId);
        if (a === -1 || b === -1) return;
        const [lo, hi] = a < b ? [a, b] : [b, a];
        for (const id of ids.slice(lo, hi + 1)) {
          if (!selection.has(id)) toggleSelection(id);
        }
        return;
      }
      // Plain click — replace any multi-selection, then open + focus.
      if (selection.size > 0) clearSelection();
      const owningTreeId = owningProject ? findTreeIdForNode(nodeId, owningProject) : null;
      anchorRef.current = nodeId;
      openFromDrawer(() => {
        if (owningProject && owningTreeId) {
          openInTree(owningProject, owningTreeId, nodeId);
        } else {
          openPane(nodeId);
          setFocusedNodeId(nodeId);
        }
        onActivate?.();
      });
    },
    [projects, branchIdsForProject, selection, toggleSelection, clearSelection, openInTree, openPane, setFocusedNodeId, onActivate, openFromDrawer],
  );

  /** Open (or focus) a node in the current tree. */
  const focusNode = useCallback(
    (nodeId: string) => {
      openPane(nodeId);
      setFocusedNodeId(nodeId);
      onActivate?.();
    },
    [openPane, setFocusedNodeId, onActivate],
  );

  /** Double-click on a row: the conversation its first click opened fills the
   *  pane strip, as a double-click on the pane's caption does. Nothing to zoom
   *  on a phone or in single-page mode (one conversation shows at a time), or
   *  while it is the strip's only pane. It must already be in this slot's
   *  strip, or zooming would open it in the wrong thread's slot. */
  const zoomRow = useCallback(
    (nodeId: string) => {
      if (phoneDrawer || tabPanes) return;
      const strip = openPanes.filter((id) => paneItems[id]?.kind !== 'browser');
      if (strip.length > 1 && strip.includes(nodeId)) zoomPane(nodeId);
    },
    [phoneDrawer, tabPanes, openPanes, paneItems, zoomPane],
  );

  const isBranchSelected = useCallback((nodeId: string) => selection.has(nodeId), [selection]);

  // ── Reveal the focused pane, or the workspace the user jumped to ──
  // Expand the owning workspace, thread and every ancestor branch so the row
  // becomes visible, then scroll it into view on desktop. Runs only when focusedPane
  // changes; the ref holds the latest projects so a manual collapse/expand by
  // the user isn't undone by unrelated updates (e.g. background streams).
  // The phone drawer needs the workspace alone: it lists no branches.
  //
  // ⌘K's workspace rows land on Home, which has no row to show, so the list
  // brings that workspace's header to its top instead of nudging the pane the
  // switch focused into view at the list's bottom edge. The switch focuses
  // one of the workspace's panes some commits after the jump, through no
  // pane at all, so the jump lasts until the focus has left the pane it
  // started from (`from`) and landed on a pane. Landing in the workspace is
  // the switch's own focus change; landing anywhere else is the user's.
  const revealRef = useRef({ projects, activeProject, activeProjectId, reduceMotion: prefs.reduceMotion, phoneDrawer, focusedPane, chatViewActive });
  revealRef.current = { projects, activeProject, activeProjectId, reduceMotion: prefs.reduceMotion, phoneDrawer, focusedPane, chatViewActive };
  const readNode = useChatNodeReader();
  const lastFocusedRef = useRef<string | null>(null);
  const workspaceJumpRef = useRef<{ projectId: string; from: string | null } | null>(null);
  const [workspaceJumps, setWorkspaceJumps] = useState(0);
  useEffect(() => {
    if (!listsWorkspaces) return;
    return revealWorkspaceEvent.subscribe(({ projectId }) => {
      workspaceJumpRef.current = { projectId, from: revealRef.current.focusedPane };
      setWorkspaceJumps((count) => count + 1);
    });
  }, [listsWorkspaces]);
  useEffect(() => {
    const { projects: all, activeProject: active, activeProjectId: pid, phoneDrawer: drawer, chatViewActive: chatView } = revealRef.current;
    // Wait two frames so the expansion-driven re-render commits before we
    // query the DOM — collapsed rows aren't in the document until React
    // paints with the new `sidebarExpanded`.
    const scrollAfterExpansion = (find: () => Element | null, block: ScrollLogicalPosition) => {
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          // Reduce motion (the OS setting or the app's) jumps instead of gliding.
          const smooth = !prefersReducedMotion(revealRef.current.reduceMotion);
          find()?.scrollIntoView({ block, behavior: smooth ? 'smooth' : 'auto' });
        });
      });
      return () => {
        cancelAnimationFrame(raf1);
        if (raf2) cancelAnimationFrame(raf2);
      };
    };

    const jump = workspaceJumpRef.current;
    if (jump) {
      const target = all.find((p) => p.id === jump.projectId);
      const inTarget = !!focusedPane && !!target && findTreeIdForNode(focusedPane, target) !== null;
      // Still on the pane the jump started from, or on none: the switch has not focused its pane yet.
      const switching = !focusedPane || (!inTarget && focusedPane === jump.from);
      // Once the focus has left that pane, coming back to it is somewhere the user went.
      if (!focusedPane) jump.from = null;
      if (!switching) workspaceJumpRef.current = null;
      // A pane of another workspace is where the user went since: its row, below.
      if (switching || inTarget) {
        if (focusedPane) lastFocusedRef.current = focusedPane;
        updateExpanded((cur) => (isWorkspaceExpanded(cur, jump.projectId, pid)
          ? cur
          : { ...cur, workspaces: { ...cur.workspaces, [jump.projectId]: true } }));
        // Opening the phone drawer browses the list from its own scroll position.
        if (drawer) return;
        return scrollAfterExpansion(
          () => document.querySelector(`[data-sidebar-workspace="${CSS.escape(jump.projectId)}"]`),
          'start',
        );
      }
    }

    if (!focusedPane) return;
    const previous = lastFocusedRef.current;
    lastFocusedRef.current = focusedPane;
    // The open conversation was archived or deleted and the store opened
    // another in its place. The user did not go there, so the list stays
    // where they were reading it.
    if (previous && previous !== focusedPane && !listedInSidebar(previous, all, readNode)) return;
    // Home and the other pages show no conversation, and no row reads as the
    // one on screen there. A focus that changes meanwhile, as a workspace
    // switch's does (Recent has no header to show for ⌘K's), leaves the list
    // where the user was reading it.
    if (!chatView) return;
    const candidates = active
      ? [active, ...all.filter((p) => p.id !== active.id && !p.deletedAt && !p.archivedAt)]
      : all.filter((p) => !p.deletedAt && !p.archivedAt);
    let project: Project | undefined;
    let owningTreeId: string | null = null;
    for (const p of candidates) {
      owningTreeId = findTreeIdForNode(focusedPane, p);
      if (owningTreeId) { project = p; break; }
    }
    const owningTree = project?.trees.find((t) => t.id === owningTreeId);
    if (!project || !owningTreeId || !owningTree) return;

    const parentOf = branchParentOf(project.edges);
    const treeRoots = new Set(project.trees.map((t) => t.rootNodeId));
    const ancestors: string[] = [];
    const seen = new Set<string>();
    let walker = parentOf.get(focusedPane);
    while (walker && !seen.has(walker)) {
      seen.add(walker);
      if (treeRoots.has(walker)) break;
      ancestors.push(walker);
      walker = parentOf.get(walker);
    }

    const owner = project;
    const treeId = owningTreeId;
    updateExpanded((cur) => {
      let next = cur;
      if (!isWorkspaceExpanded(cur, owner.id, pid)) {
        next = { ...next, workspaces: { ...next.workspaces, [owner.id]: true } };
      }
      if (drawer) return next;
      // The root row is visible with its thread collapsed.
      if (focusedPane !== owningTree.rootNodeId && !isThreadExpanded(next, treeId, owner.activeTreeId)) {
        next = { ...next, threads: { ...next.threads, [treeId]: true } };
      }
      const closed = ancestors.filter((a) => !next.branches[a]);
      if (closed.length > 0) {
        const branches = { ...next.branches };
        for (const a of closed) branches[a] = true;
        next = { ...next, branches };
      }
      return next;
    });

    // Opening the phone drawer browses the list from its own scroll position.
    if (drawer) return;

    return scrollAfterExpansion(
      () => document.querySelector(`[data-sidebar-row="${CSS.escape(focusedPane)}"]`),
      'nearest',
    );
  }, [focusedPane, workspaceJumps, updateExpanded, readNode]);

  // ── Branch context menu ──
  const [menu, setMenu] = useState<BranchMenu | null>(null);
  const [renamingNodeId, setRenamingNodeId] = useState<string | null>(null);

  const openBranchMenu = useCallback(
    (nodeId: string, event: React.MouseEvent) => {
      event.preventDefault();
      const project = projects.find((p) => !p.deletedAt && p.chatIds.includes(nodeId));
      if (!project) return;
      const { clientX: x, clientY: y } = event;
      // A row's ⋯ toggles; a right-click's press has already closed the menu.
      setMenu((open) => (open?.targetId === nodeId ? null : { x, y, targetId: nodeId, project }));
    },
    [projects],
  );
  const closeMenu = useCallback(() => setMenu(null), []);
  const isBranchMenuTarget = useCallback((nodeId: string) => menu?.targetId === nodeId, [menu]);
  const endRename = useCallback(() => setRenamingNodeId(null), []);

  const menuSections: MenuSection[] = menu
    ? buildTreeContextMenu({
        targetId: menu.targetId,
        project: menu.project,
        nodes,
        selection,
        digestEnabled: prefs.digestEnabled,
        actions: {
          openPane: focusNode,
          createBlankChild,
          toggleSelection,
          clearSelection,
          deleteNode,
          trimNode,
          extractNodeTree: async (id) => {
            if (await extractNodeTree(id)) onActivate?.();
          },
          archiveNode,
          createMergedChat,
          createDigest,
          openExportPanel: () =>
            exportPanelEvent.dispatch({}),
          archiveTree,
          focusOrOpen: focusNode,
          beginInlineRename: (id) => {
            setMenu(null);
            setRenamingNodeId(id);
          },
          pinNode,
          unpinNode,
        },
      })
    : [];

  return {
    // expansion
    isThreadOpen,
    isBranchOpen,
    toggleThread,
    setThreadExpanded,
    toggleBranch,
    snapshotBeforeSwitch,
    updateExpanded,
    // navigation and selection
    openThreadRoot,
    clickThreadRow,
    selectBranch,
    focusNode,
    zoomRow,
    isBranchSelected,
    // branch context menu
    menu,
    menuSections,
    openBranchMenu,
    closeMenu,
    isBranchMenuTarget,
    renamingNodeId,
    endRename,
  };
}
