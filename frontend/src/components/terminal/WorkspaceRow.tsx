import { FreshSidebarRow, useSidebarRowMotion } from './sidebar/sidebarRowMotion';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { motion, type Transition } from 'motion/react';
import { useResortMotion } from '../../motion/resort';
import { useTreePrefetchIntent } from '../../state/treePrefetch';
import { Row } from './primitives';
import { usePrefs } from '../../state/prefs';
import WorkspaceIcon from './WorkspaceIcon';
import { workspaceAccent } from './workspaceAccent';
import ThreadRow, { CARD_FILL, PinMark } from './ThreadRow';
import { sidebarRowGeom, rowPadding, spinePadding, WORKSPACE_ICON_GAP } from './sidebarRowStyle';
import { ChevronRightIcon, MoreIcon, PlusIcon } from './icons';
import { SidebarBranchGroup } from './sidebar/SidebarBranchGroup';
import { UnreadDot } from './UnreadDot';
import { SidebarOpenRail } from './RailAfterglow';
import { RowAttentionChip, attentionLabel } from './RowAttentionChip';
import ContextMenu, { MenuPresence, menuOpenKey } from '../ContextMenu';
import { HoverTip } from '../ui/Popover';
import { InlineRenameInput } from '../ui/InlineRenameInput';
import { buildTree } from '../../state/tree';
import { cachedBranchChildrenOf } from '../../state/branchChildrenCache';
import { buildWorkspaceRowContextMenu } from '../../lib/workspaceRowContextMenu';
import type { Project, Tree, ProjectEdge, ChatNodeState } from '../../state/chatTypes';
import { useChatPanes, useChatProjects, useStructuralSelector } from '../../state/chatStore';
import { sameIdSet, useProjectNodeStatuses, useUnreadSelector } from '../../state/nodeStatusHooks';
import { recentKindOf } from '../../state/conversationOrigin';
import { isSidebarConversationNode } from '../../state/conversationVisibility';
import { capRows } from './activityTruncation';
import {
  nodeOpenState,
  subtreeOpenState,
  workspaceAttention,
  workspaceHasUnreadAmong,
  treeHasUnreadAmong,
  orderPinnedFirst,
  showsFocusedBranch,
  nodeAttention,
  isNodeUnread,
  type NodePinnedAt,
  type OpenState,
  type RowAttention,
} from '../../state/sidebarSelectors';
import { useRunningWorkNodeIds } from '../../state/runningWork';
import { useWaitingOnYouNodeIds } from '../../state/attention/waitingNodes';
import { RemoteWorkspaceMark, useWorkspaceRemoteLabel } from '../WorkspaceLocation';
import { moveTargetsFor, type MoveTargetWorkspace } from '../../state/moveTargets';
import type { ThreadRowClick } from './sidebar/useSidebarTreeController';
import { rowKeyDown } from './sidebar/rowKeyboard';

const THREAD_PREVIEW_LIMIT_FALLBACK = 5;
const THREAD_PAGE_SIZE = 10;

interface Actions {
  toggleWorkspace: (projectId: string) => void;
  toggleThread: (treeId: string) => void;
  setThreadExpanded: (treeId: string, expanded: boolean) => void;
  toggleBranch: (nodeId: string) => void;
  activateTree: (treeId: string) => void;
  selectProject: (projectId: string) => void;
  createThread: () => void;
  archiveTree: (treeId: string) => void;
  unarchiveTree: (treeId: string) => void;
  pinTree: (treeId: string) => void;
  unpinTree: (treeId: string) => void;
  renameTree: (treeId: string, name: string) => void;
  deleteTree: (treeId: string) => void;
  moveTreeToWorkspace: (treeId: string, targetProjectId: string) => void;
  renameProject: (projectId: string, name: string) => void;
  archiveProject: (projectId: string) => void;
  unarchiveProject: (projectId: string) => void;
  deleteProject: (projectId: string) => void;
  pinProject: (projectId: string) => void;
  unpinProject: (projectId: string) => void;
  /** Plain click + modifier-aware click on a branch row. */
  selectBranch: (nodeId: string, event: React.MouseEvent) => void;
  /** Right-click on a branch row. */
  branchContextMenu: (nodeId: string, event: React.MouseEvent) => void;
  /** Double-click on a thread or branch row (useSidebarTreeController's zoomRow). */
  zoomRow: (nodeId: string) => void;
  /** Click on a thread row body (useSidebarTreeController's clickThreadRow). */
  clickThreadRow: (tree: Tree, project: Project, event: React.MouseEvent | undefined, row: ThreadRowClick) => void;
}

export interface WorkspaceRowDndProps {
  draggable: true;
  isDragSource: boolean;
  isDropTarget: boolean;
  onDragStart: (e: React.DragEvent) => void;
  onDragOver: (e: React.DragEvent) => void;
  onDragLeave: (e: React.DragEvent) => void;
  onDrop: (e: React.DragEvent) => void;
  onDragEnd: (e: React.DragEvent) => void;
}

/** What a drag does without dragging: one place up or down the row's list, where it can go. */
export interface WorkspaceRowMove {
  up?: () => void;
  down?: () => void;
}

interface Props {
  project: Project;
  workspaceExpanded: boolean;
  activeProjectId: string | null;
  /** False when the user has navigated to Map/Digest/etc. — used to surface
   *  a subtle "you're on this workspace, but not in chat" marker. */
  chatViewActive?: boolean;
  activeTreeId: string | null;
  focusedNodeId: string | null;
  isThreadExpanded: (treeId: string) => boolean;
  isBranchExpanded: (nodeId: string) => boolean;
  isBranchSelected: (nodeId: string) => boolean;
  /** Whether the given branch is currently the target of an open context
   *  menu. Used to pin the hover kebab visible since branch menu state lives
   *  upstream in WorkspaceTree. */
  isBranchMenuTarget?: (nodeId: string) => boolean;
  isNodeAlive: (nodeId: string) => boolean;
  /** Per-node `pinnedAt` lookup. Pinned branches float to the top of their
   *  sibling group (see `orderPinnedFirst`). Omit to keep raw edge order. */
  nodePinnedAt?: NodePinnedAt;
  sortedTrees: Tree[];
  edges: readonly ProjectEdge[];
  actions: Actions;
  dnd?: WorkspaceRowDndProps;
  /** Move up / Move down in the menu and ⌥↑ / ⌥↓ on the row (WCAG 2.5.7). */
  move?: WorkspaceRowMove;
  /** When true (filter mode), force-expand the workspace and show only unread threads. */
  forceExpand?: boolean;
  /** The nodeId currently in inline-rename mode (or null). */
  renamingNodeId?: string | null;
  /** Commit a node rename. */
  onRenameNode?: (nodeId: string, title: string) => void;
  /** Clear the renaming state. */
  onRenameEnd?: () => void;
  /** The row is in the phone drawer, which lists no branches (ST-36). */
  phoneDrawer?: boolean;
}

/**
 * Memoized: WorkspaceTree re-renders for reasons its rows do not read (its
 * parent, the merged section's state), often over a nodes map streamed
 * tokens replaced, and hands every row props that keep their identity until
 * something the row reads changes.
 */
export default React.memo(WorkspaceRow);

function WorkspaceRow({
  project,
  workspaceExpanded,
  activeProjectId,
  chatViewActive = true,
  activeTreeId,
  focusedNodeId,
  isThreadExpanded,
  isBranchExpanded,
  isBranchSelected,
  isBranchMenuTarget,
  isNodeAlive,
  nodePinnedAt,
  sortedTrees,
  edges,
  actions,
  dnd,
  move,
  forceExpand = false,
  renamingNodeId,
  onRenameNode,
  onRenameEnd,
  phoneDrawer = false,
}: Props) {
  const { prefs } = usePrefs();
  const prefetchIntent = useTreePrefetchIntent(project.trees.find((tree) => tree.id === project.activeTreeId)?.rootNodeId ?? null);
  const geom = sidebarRowGeom();
  const accent = workspaceAccent(project.id);
  // When chat view is hidden (Map/Digest/etc.), surface a subtle marker on the
  // active workspace row so the user knows which workspace context they're in.
  const isActiveWorkspaceAway = !chatViewActive && project.id === activeProjectId;
  // Trees whose root is soft-deleted live in Trash, not in the sidebar — they
  // come back here when restoreDeletion clears the flag.
  const threadPreviewLimit = prefs.sidebarThreadLimit ?? THREAD_PREVIEW_LIMIT_FALLBACK;
  // Memoized so the filter-mode selector below keeps its identity (and the
  // structure version's cache) across renders that change neither input.
  const liveTrees = useMemo(
    () => sortedTrees.filter((t) => isNodeAlive(t.rootNodeId)).filter((t) => !t.archivedAt),
    [sortedTrees, isNodeAlive],
  );
  const [threadVisibleLimit, setThreadVisibleLimit] = useState(threadPreviewLimit);

  // Reset visible limit when workspace is collapsed — re-opening starts fresh
  useEffect(() => {
    if (!workspaceExpanded) setThreadVisibleLimit(threadPreviewLimit);
  }, [workspaceExpanded, threadPreviewLimit]);

  const [menu, setMenu] = useState<{ x: number; y: number; trigger?: HTMLElement } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const renameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (renaming && renameRef.current) {
      renameRef.current.focus();
      renameRef.current.select();
    }
  }, [renaming]);

  const beginRename = () => setRenaming(true);

  const sections = menu
    ? buildWorkspaceRowContextMenu({
        project,
        threadCount: sortedTrees.filter((tree) => isNodeAlive(tree.rootNodeId)).length,
        actions: {
          archiveProject: actions.archiveProject,
          unarchiveProject: actions.unarchiveProject,
          pinProject: actions.pinProject,
          unpinProject: actions.unpinProject,
          deleteProject: actions.deleteProject,
          beginInlineRename: () => beginRename(),
          openManageWorkspace: (projectId) => {
            window.dispatchEvent(
              new CustomEvent('michi:open-workspace-manage', { detail: { projectId } }),
            );
          },
          moveUp: move?.up,
          moveDown: move?.down,
        },
      })
    : [];

  const { projects } = useChatProjects();
  const { openPanes, focusedPane } = useChatPanes();
  // The branch-edge adjacency table, built once per edges array and shared
  // with the thread rows and WorkspaceTree's unread filter. All per-tree
  // selectors (treeHasUnread, subtreeOpenState, buildTree) reuse it instead
  // of each rebuilding it internally.
  const branchChildrenOf = cachedBranchChildrenOf(edges);
  // An empty list hides the section entirely.
  const moveTargets = React.useMemo(() => moveTargetsFor(projects, project.id), [projects, project.id]);
  const nodeStatuses = useProjectNodeStatuses(project.chatIds);
  // Stable selectors: a new one runs again, and these walk every thread of
  // the workspace, but only while it holds an unread candidate.
  const wsUnreadSelector = useCallback(
    (nodes: Record<string, ChatNodeState>, candidates: ReadonlySet<string> | null) =>
      workspaceHasUnreadAmong(project, nodes, focusedNodeId, candidates, branchChildrenOf),
    [project, focusedNodeId, branchChildrenOf],
  );
  const wsUnread = useUnreadSelector(wsUnreadSelector);
  // A workspace is never unread itself: while collapsed over an unread thread
  // it marks it (card modes: a green rail, like its threads; Classic: a ring
  // after the name), and nothing once open (its rows show their own).
  const wsUnreadMark = wsUnread && !(workspaceExpanded || forceExpand) ? 'within' : 'none';
  // When filter mode is on, compute which trees have unread so we can show only those.
  const unreadTreeIdsSelector = useCallback(
    (nodes: Record<string, ChatNodeState>, candidates: ReadonlySet<string> | null) =>
      forceExpand
        ? new Set(liveTrees.filter((t) => treeHasUnreadAmong(t, edges, nodes, focusedNodeId, candidates, branchChildrenOf)).map((t) => t.id))
        : null,
    [forceExpand, liveTrees, edges, focusedNodeId, branchChildrenOf],
  );
  const unreadTreeIds = useUnreadSelector(
    unreadTreeIdsSelector,
    (a, b) => {
      if (a === null && b === null) return true;
      if (a === null || b === null) return false;
      if (a.size !== b.size) return false;
      for (const id of a) if (!b.has(id)) return false;
      return true;
    },
  );
  // In filter mode, show only trees with unread nodes; otherwise apply the preview limit.
  const filteredLiveTrees = forceExpand && unreadTreeIds
    ? liveTrees.filter((t) => unreadTreeIds.has(t.id))
    : liveTrees;
  // Pinned trees always visible — preview limit applies only to unpinned.
  const pinnedTrees = filteredLiveTrees.filter((t) => !!t.pinnedAt);
  const unpinnedTrees = filteredLiveTrees.filter((t) => !t.pinnedAt);
  const workRunning = useRunningWorkNodeIds();
  const questions = useWaitingOnYouNodeIds();
  // Never behind "Show more": a thread with a conversation that runs, waits on you or failed, and one you
  // started whose reply you have not read.
  const exemptSelector = useCallback((nodes: Record<string, ChatNodeState>) => {
    const exempt = new Set<string>();
    const now = Date.now();
    for (const tree of liveTrees) {
      if (tree.pinnedAt) continue;
      const yours = recentKindOf(nodes[tree.rootNodeId]) === 'yours';
      const pending = [tree.rootNodeId];
      const seen = new Set<string>();
      for (let id = pending.pop(); id; id = pending.pop()) {
        if (seen.has(id)) continue;
        seen.add(id);
        const node = nodes[id];
        if (!node || node.deletedAt || !isSidebarConversationNode(node)) continue;
        if (node.status === 'streaming' || workRunning.has(id)
          || nodeAttention(id, node, focusedNodeId, now, questions) !== 'none'
          || (yours && isNodeUnread(node, focusedNodeId))) {
          exempt.add(tree.id);
          break;
        }
        pending.push(...(branchChildrenOf.get(id) ?? []));
      }
    }
    return exempt;
  }, [liveTrees, focusedNodeId, questions, workRunning, branchChildrenOf]);
  const exemptTrees = useStructuralSelector(exemptSelector, sameIdSet);
  // The open thread stays listed wherever its recency falls: opening an old one from search doesn't bump lastActiveAt.
  const pageAt = (limit: number) =>
    capRows(unpinnedTrees, limit, (tree) => exemptTrees.has(tree.id), (tree) => tree.id === activeTreeId);
  const capped = pageAt(threadVisibleLimit);
  const displayedLiveTrees = forceExpand
    ? filteredLiveTrees
    : [...pinnedTrees, ...capped.shown];
  const shownTreeIds = displayedLiveTrees.map((t) => t.id);
  // When a send or reply bumps a thread's lastActiveAt (touch-tree), sortTrees
  // puts it first and the rows between glide to their new places; under the
  // pointer they land at once (motion/resort.ts). The order is the only thing
  // whose change lets rows glide: streaming re-renders never make motion measure.
  const rowMotion = useSidebarRowMotion();
  const previousFilter = useRef(forceExpand);
  const resort = useResortMotion(shownTreeIds.join(','), previousFilter.current !== forceExpand || rowMotion.relocating(project.id));
  React.useLayoutEffect(() => { previousFilter.current = forceExpand; }, [forceExpand]);

  // Conversations whose workflow or background agents still run after their turn ended.
  const getNodeOpenState = useCallback(
    (id: string): OpenState =>
      nodeOpenState(id, openPanes, focusedPane, nodeStatuses[id] ?? 'idle', workRunning.has(id)),
    [openPanes, focusedPane, nodeStatuses, workRunning],
  );

  const getSubtreeOpenState = useCallback(
    (rootId: string): OpenState =>
      subtreeOpenState(rootId, edges, isNodeAlive, getNodeOpenState, branchChildrenOf),
    [edges, isNodeAlive, getNodeOpenState, branchChildrenOf],
  );

  // The workspace row paints a bar when collapsed and any live descendant is open.
  // Use liveTrees (not sortedTrees) so archived threads don't trigger the bar
  // indicator when the user can't see why it's lit.
  const workspaceOpenState: OpenState = !workspaceExpanded
    ? liveTrees.reduce<OpenState>((acc, tree) => {
        if (acc === 'streaming') return acc;
        const sub = getSubtreeOpenState(tree.rootNodeId);
        if (sub === 'streaming') return 'streaming';
        if (sub === 'idle') return 'idle';
        return acc;
      }, 'none')
    : 'none';

  // Folded, the workspace says the strongest thing inside it needs (R2): a
  // thread waiting on you, else one whose last turn failed. Open, its rows say
  // it themselves.
  const wsAttentionSelector = useCallback(
    (nodes: Record<string, ChatNodeState>): RowAttention =>
      workspaceExpanded || forceExpand ? 'none' : workspaceAttention(project, nodes, focusedNodeId, Date.now(), branchChildrenOf, questions),
    [workspaceExpanded, forceExpand, project, focusedNodeId, branchChildrenOf, questions],
  );
  const wsAttention = useStructuralSelector(wsAttentionSelector);
  const remoteLabel = useWorkspaceRemoteLabel(project.backendConnectionId);

  return (
    <div
      data-testid={`workspace-row-${project.id}`}
      // The reveal of a workspace the user jumped to scrolls here (useSidebarTreeController).
      data-sidebar-workspace={project.id}
      // Two folded workspaces in a row stack as a list (sidebar.css).
      data-ws-open={workspaceExpanded || forceExpand ? 'true' : 'false'}
      draggable={dnd?.draggable ?? false}
      onDragStart={dnd?.onDragStart}
      onDragOver={dnd?.onDragOver}
      onDragLeave={dnd?.onDragLeave}
      onDrop={dnd?.onDrop}
      onDragEnd={dnd?.onDragEnd}
      style={{
        position: 'relative',
        opacity: dnd?.isDragSource ? 0.45 : 1,
        marginTop: 'var(--sb-ws-gap, 6px)',
        // Brought to the top of the list, it keeps the gap it has under a neighbour.
        scrollMarginTop: 'var(--sb-ws-gap, 6px)',
      }}
    >
      {dnd?.isDropTarget && (
        <div
          aria-hidden
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: 0,
            height: 2,
            background: 'var(--term-accent)',
            pointerEvents: 'none',
            zIndex: 1,
          }}
        />
      )}
      <FreshSidebarRow id={project.id} createdAt={project.createdAt}>
      <Row
        data-relocation-row={project.id}
        {...prefetchIntent}
        data-context-target=""
        // A button to the keyboard: Tab reaches it, Enter/Space does what a
        // click does, ←/→ fold it (sidebar/rowKeyboard).
        role="button"
        tabIndex={0}
        // ws-head: the name runs to the row's edge and ⋯ / + sit over its end (sidebar.css).
        className={geom.workspaceAsHeader ? 't-row-focus ws-head' : 't-row-focus'}
        data-menu-open={menu ? '' : undefined}
        // Its name, not the ⋯ and + buttons inside it.
        aria-label={attentionLabel([project.name, remoteLabel ?? undefined], wsAttention)}
        aria-expanded={workspaceExpanded || forceExpand}
        active={false}
        // Folds and unfolds only, active or not: the page you are on stays
        // (owner 2026-12-10). Opening one of its threads switches workspace.
        onClick={() => {
          if (renaming) return;
          actions.toggleWorkspace(project.id);
        }}
        onKeyDown={(e) => {
          if (renaming) return;
          rowKeyDown(e, {
            activate: () => actions.toggleWorkspace(project.id),
            expanded: forceExpand ? undefined : workspaceExpanded,
            toggle: () => actions.toggleWorkspace(project.id),
            openMenu: (anchor) => setMenu(anchor),
            move: (direction) => {
              const run = direction < 0 ? move?.up : move?.down;
              if (!run) return;
              const row = e.currentTarget;
              // A row moved down is taken out and put back, which drops its focus.
              flushSync(run);
              if (document.activeElement !== row) row.focus();
            },
          });
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        style={{
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          // Lead-in math (keep in sync with WorkspaceIcon folder slot = 15px):
          //   border 2 + paddingLeft 4 + folder 15 + gap 6 = 27px text offset,
          //   which exactly matches the thread row below it
          //   (border 2 + paddingLeft 8 + chevron 12 + gap 5 = 27px), so the
          //   workspace name and its threads share one left edge. The folder
          //   glyph lands at x[6,21] — centered between the sidebar edge and
          //   the text.
          gap: geom.workspaceAsHeader ? WORKSPACE_ICON_GAP : 6,
          // Classic: +--sb-inset on both sides indents the folder glyph + name;
          // the row box stays full-bleed (negative margin cancels the tree
          // container inset) so the isActiveWorkspaceAway borderLeft hugs the
          // true edge.
          //
          // Card modes turn this row into a quiet GROUP HEADER — same shape as
          // Activity's Today/Yesterday label — so a workspace no longer looks
          // like a peer of the threads beneath it. It stays a real button
          // (onClick / onContextMenu / draggable are untouched); only the paint
          // changes. It has no folder glyph: the name and its threads start on
          // the one spine, and the name is the quieter of the two, a step
          // smaller and muted (owner 2026-12-23).
          ...(geom.workspaceAsHeader
            ? {
                // marginTop keeps 17px of air above the name; the 3px below
                // binds the header to the threads it heads.
                // A folded workspace under a folded one takes 2px instead.
                // A Row: its box bleeds as the thread rows' do (rowPadding).
                padding: `3px ${rowPadding(geom).paddingRight} 3px ${rowPadding(geom).paddingLeft}`,
                marginTop: 'var(--sb-ws-head-gap, 14px)',
                ['--ws-head-right' as string]: rowPadding(geom).paddingRight,
                fontSize: 'var(--fs-lg)',
                fontWeight: 400,
                color: 'var(--term-muted)',
                // Translucent so it tints the sidebar glass instead of covering it.
                background: menu || false ? CARD_FILL : undefined,
              }
            : {
                padding: 'var(--sb-row-py, 5px) calc(10px + var(--sb-inset, 0px)) var(--sb-row-py, 4px) calc(4px + var(--sb-inset, 0px))',
                background: menu || false ? 'var(--term-alt)' : undefined,
                borderLeft: isActiveWorkspaceAway
                  ? `2px solid ${accent}`
                  : '2px solid transparent',
              }),
          fontFamily: 'var(--ui-font)',
        }}
      >
        {!geom.workspaceAsHeader && (
          <WorkspaceIcon
            project={project}
            active={project.id === activeProjectId || false}
          />
        )}
        {renaming ? (
          <InlineRenameInput
            ref={renameRef}
            aria-label="Workspace name"
            value={project.name}
            onCommit={(name) => actions.renameProject(project.id, name)}
            onEnd={() => setRenaming(false)}
            onClick={(e) => e.stopPropagation()}
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: 'var(--fs-xl)',
              // Matches the workspace name so entering rename doesn't change weight.
              fontWeight: 400,
              color: 'var(--term-fg)',
              fontFamily: 'var(--ui-font)',
              background: 'var(--term-alt)',
              // Mounted only while it holds focus: the accent border is its focus cue.
              border: '1px solid var(--term-accent)',
              outline: 'none',
              padding: '1px 4px',
            }}
          />
        ) : (
          <>
            <span
              className="ws-head__name"
              style={{
                flex: 1,
                minWidth: 0,
                display: 'flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <span
                style={{
                  // Card modes inherit the header's size and weight.
                  // Unread no longer bumps the weight; the unread dot carries it.
                  fontSize: geom.workspaceAsHeader ? 'inherit' : 'var(--sb-fs, var(--fs-xl))',
                  fontWeight: 400,
                  color: geom.workspaceAsHeader ? 'inherit' : 'var(--term-fg)',
                  fontFamily: 'var(--ui-font)',
                  overflow: 'hidden',
                  whiteSpace: 'nowrap',
                  textOverflow: 'ellipsis',
                }}
              >
                {project.name}
              </span>
              {/* Remote is a lasting fact about the workspace, so it sits next to the
                  name; the marks that come and go (unread, pin, attention) follow. */}
              {remoteLabel && <RemoteWorkspaceMark label={remoteLabel} />}
              {!geom.workspaceAsHeader && <UnreadDot mark={wsUnreadMark} inline />}
              {(project.folders?.length ?? 0) > 1 && (
                <span
                  title={`${project.folders!.length} folders`}
                  style={{
                    fontSize: 'var(--fs-xs)',
                    color: 'var(--term-muted)',
                    fontFamily: 'var(--ui-font)',
                    flexShrink: 0,
                    padding: '0 3px',
                    background: 'var(--term-alt)',
                    // Room for its 13px text.
                    lineHeight: '15px',
                  }}
                >
                  +{project.folders!.length - 1}
                </span>
              )}
              {project.pinnedAt && <PinMark />}
              <RowAttentionChip attention={wsAttention} />
              <span
                className="ws-hover-chevron"
                aria-hidden
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--term-muted)',
                  flexShrink: 0,
                  transition: 'transform var(--t-soft) ease-out',
                  transform: workspaceExpanded ? 'rotate(90deg)' : 'rotate(0deg)',
                  // Without a folder glyph the › is what says a workspace is folded: it stays while it is.
                  ...(menu || (geom.workspaceAsHeader && !(workspaceExpanded || forceExpand)) ? { opacity: 1, pointerEvents: 'auto' as const } : {}),
                }}
              >
                <ChevronRightIcon size="sm" />
              </span>
            </span>
            <span className="ws-hover-actions" style={{ display: 'inline-flex', alignItems: 'center', gap: 2, flexShrink: 0, ...(menu ? { opacity: 1, pointerEvents: 'auto' as const } : {}) }}>
              <HoverTip label="More actions">
              <button
                type="button"
                className="ws-action-btn ws-menu-btn"
                aria-label={`Actions for ${project.name}`}
                aria-haspopup="menu"
                aria-expanded={menu ? true : undefined}
                onClick={(e) => {
                  e.stopPropagation();
                  const trigger = e.currentTarget;
                  const rect = trigger.getBoundingClientRect();
                  setMenu((open) => (open?.trigger === trigger ? null : { x: rect.left, y: rect.bottom + 4, trigger }));
                }}
              >
                <MoreIcon />
              </button>
              </HoverTip>
              <HoverTip label="New thread in this workspace">
              <button
                type="button"
                className="ws-action-btn"
                aria-label="New thread in this workspace"
                onClick={(e) => {
                  e.stopPropagation();
                  actions.selectProject(project.id);
                  window.dispatchEvent(new CustomEvent('michi:goto-home'));
                }}
              >
                <PlusIcon />
              </button>
              </HoverTip>
            </span>
          </>
        )}
        <SidebarOpenRail state={workspaceOpenState} isCard={geom.isCard} unread={geom.isCard ? wsUnreadMark : 'none'} waiting={wsAttention === 'waiting'} />
      </Row>
      </FreshSidebarRow>
      <MenuPresence>
        {menu && (
          <ContextMenu
            key={menuOpenKey(menu)}
            x={menu.x}
            y={menu.y}
            trigger={menu.trigger}
            sections={sections}
            onClose={() => setMenu(null)}
          />
        )}
      </MenuPresence>

      {(workspaceExpanded || forceExpand) && (
        <div style={{ marginTop: 4, marginBottom: 4 }} {...resort.listProps}>
          {filteredLiveTrees.length === 0 && (
            <div
              className="ws-no-threads"
              style={{
                fontSize: 'var(--fs-md)',
                color: 'var(--term-muted)',
                padding: geom.isCard
                  ? `4px ${spinePadding(geom, geom.titleX)} 4px ${spinePadding(geom, geom.titleX)}`
                  : '4px 8px',
              }}
            >
              No threads
            </div>
          )}
          {displayedLiveTrees.map((tree) =>
            renderThread({
              moveTargets,
              tree,
              project,
              activeProjectId,
              activeTreeId,
              focusedNodeId,
              threadOpen: isThreadExpanded(tree.id),
              isBranchExpanded,
              isBranchSelected,
              isBranchMenuTarget,
              isNodeAlive,
              nodePinnedAt,
              edges,
              actions,
              getNodeOpenState,
              getSubtreeOpenState,
              renamingNodeId,
              onRenameNode,
              onRenameEnd,
              shownTreeIds,
              phoneDrawer,
              resortDependency: resort.dependency,
              resortTransition: resort.transition,
            }),
          )}
          {!forceExpand && capped.hidden > 0 && (
            <button
              type="button"
              className="sb-flush show-more-toggle"
              aria-expanded={threadVisibleLimit > threadPreviewLimit}
              onClick={() => setThreadVisibleLimit((v) => v + THREAD_PAGE_SIZE)}
              style={{
                // `.sb-flush` rides the container inset (no negative margin), so
                // spinePadding lands it on the same spine as the thread titles
                // it pages in.
                padding: geom.isCard
                  ? `0 ${spinePadding(geom, geom.rightGap)} 0 ${spinePadding(geom, geom.titleX)}`
                  : '0 8px 0 25px',
              }}
            >
              {/* The number the click brings in, not the number still hidden. */}
              Show {pageAt(threadVisibleLimit + THREAD_PAGE_SIZE).shown.length - capped.shown.length} more
            </button>
          )}

        </div>
      )}
    </div>
  );
}

function renderThread(args: {
  tree: Tree;
  project: Project;
  activeProjectId: string | null;
  activeTreeId: string | null;
  focusedNodeId: string | null;
  threadOpen: boolean;
  isBranchExpanded: (nodeId: string) => boolean;
  isBranchSelected: (nodeId: string) => boolean;
  isBranchMenuTarget?: (nodeId: string) => boolean;
  isNodeAlive: (nodeId: string) => boolean;
  nodePinnedAt?: NodePinnedAt;
  edges: readonly ProjectEdge[];
  actions: Actions;
  getNodeOpenState: (nodeId: string) => OpenState;
  getSubtreeOpenState: (rootId: string) => OpenState;
  moveTargets?: readonly MoveTargetWorkspace[];
  renamingNodeId?: string | null;
  onRenameNode?: (nodeId: string, title: string) => void;
  onRenameEnd?: () => void;
  shownTreeIds: readonly string[];
  phoneDrawer: boolean;
  /** The list's re-sort motion (motion/resort.ts): the row glides only when this changes. */
  resortDependency: string;
  resortTransition: Transition;
}) {
  const {
    shownTreeIds,
    phoneDrawer,
    resortDependency,
    resortTransition,
    tree,
    project,
    activeProjectId,
    activeTreeId,
    focusedNodeId,
    threadOpen,
    isBranchExpanded,
    isBranchSelected,
    isBranchMenuTarget,
    isNodeAlive,
    nodePinnedAt,
    edges,
    actions,
    getNodeOpenState,
    getSubtreeOpenState,
    moveTargets,
    renamingNodeId,
    onRenameNode,
    onRenameEnd,
  } = args;
  const isActive = tree.id === activeTreeId && project.id === activeProjectId;
  const rawRoot = buildTree(tree.rootNodeId, edges, isNodeAlive, cachedBranchChildrenOf(edges));
  const root = nodePinnedAt ? orderPinnedFirst(rawRoot, nodePinnedAt) : rawRoot;
  const hasBranches = root.children.length > 0;
  const marked = isActive && !(threadOpen && showsFocusedBranch(root, focusedNodeId, isBranchExpanded));
  const threadOpenStateValue = getSubtreeOpenState(tree.rootNodeId);
  return (
    <motion.div key={tree.id} layout="position" layoutDependency={resortDependency} transition={resortTransition}>
      <ThreadRow
        tree={tree}
        projectId={project.id}
        isActive={marked}
        hasBranches={hasBranches}
        expanded={threadOpen}
        openState={threadOpenStateValue}
        onActivate={(e?: React.MouseEvent) =>
          actions.clickThreadRow(tree, project, e, { hasBranches, expanded: threadOpen, isActive, shownTreeIds })}
        onToggleExpand={phoneDrawer ? undefined : () => actions.toggleThread(tree.id)}
        onZoom={() => actions.zoomRow(tree.rootNodeId)}
        actions={{
          activateTree: actions.activateTree,
          archiveTree: actions.archiveTree,
          unarchiveTree: actions.unarchiveTree,
          pinTree: actions.pinTree,
          unpinTree: actions.unpinTree,
          renameTree: actions.renameTree,
          deleteTree: actions.deleteTree,
          moveTreeToWorkspace: actions.moveTreeToWorkspace,
        }}
        moveTargets={moveTargets}
      />
      {threadOpen && hasBranches && (
            <SidebarBranchGroup
              children={root.children}
              focusedNodeId={focusedNodeId}
              onOpenTree={() => actions.activateTree(tree.id)}
              isFocused={(id) => id === focusedNodeId}
              isSelected={isBranchSelected}
              isExpanded={isBranchExpanded}
              isMenuTarget={isBranchMenuTarget}
              onToggle={actions.toggleBranch}
              onSelect={actions.selectBranch}
              onZoom={actions.zoomRow}
              onContextMenu={actions.branchContextMenu}
              getOpenState={getNodeOpenState}
              renamingNodeId={renamingNodeId}
              onRenameNode={onRenameNode}
              onRenameEnd={onRenameEnd}
            />
      )}
    </motion.div>
  );
}
