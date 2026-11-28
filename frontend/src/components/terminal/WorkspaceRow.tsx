import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTreePrefetchIntent } from '../../state/treePrefetch';
import { Row } from './primitives';
import { usePrefs } from '../../state/prefs';
import WorkspaceIcon, { modeForPalette } from './WorkspaceIcon';
import { workspaceAccent } from './workspaceAccent';
import ThreadRow, { CARD_FILL, PinMark } from './ThreadRow';
import { rowGeom, spinePadding, branchBlockGap, WORKSPACE_ICON_GAP, WORKSPACE_ICON_SIZE, type RowGeom } from './sidebarRowStyle';
import { ChevronRightIcon, FolderIcon, FolderOpenIcon, MoreIcon, PlusIcon } from './icons';
import BranchRow from './BranchRow';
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
import { useProjectNodeStatuses, useUnreadSelector } from '../../state/nodeStatusHooks';
import {
  nodeOpenState,
  subtreeOpenState,
  workspaceAttention,
  workspaceHasUnreadAmong,
  treeHasUnreadAmong,
  orderPinnedFirst,
  flattenBranches,
  type NodePinnedAt,
  type OpenState,
  type RowAttention,
} from '../../state/sidebarSelectors';
import { useRunningWorkNodeIds } from '../../state/runningWork';
import { useWaitingOnYouNodeIds } from '../../state/attention/waitingNodes';
import { getKnownBackendConnections } from '../../config/backendConnections';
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
  /** `expanded` is bundled into the same prefs write as the project switch
   *  to avoid stale-closure races between snapshotBeforeSwitch (which pins
   *  the outgoing/incoming visual state) and a follow-up toggle. */
  selectProject: (projectId: string, expanded?: boolean) => void;
  /** Toggle expand/collapse in one click regardless of active state. */
  toggleWorkspaceExpand: (projectId: string) => void;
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
  /** The row is in the phone drawer: a thread's branches are drawn at one level (ST-36). */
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
  const geom = rowGeom(prefs.sidebarRowStyle);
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
  // The active tree must stay visible even when its recency rank falls past
  // the visible limit (opening a historical thread via search/palette does NOT
  // bump lastActiveAt) — append it below the visible slice so the sidebar
  // can reveal & scroll to it.
  const visibleUnpinned = unpinnedTrees.slice(0, threadVisibleLimit);
  const activeBeyondCap =
    activeTreeId !== null
    && !pinnedTrees.some((t) => t.id === activeTreeId)
    && !visibleUnpinned.some((t) => t.id === activeTreeId)
      ? unpinnedTrees.find((t) => t.id === activeTreeId)
      : undefined;
  const displayedLiveTrees = forceExpand
    ? filteredLiveTrees
    : (() => {
        const sliced = [...pinnedTrees, ...visibleUnpinned];
        if (activeBeyondCap && !sliced.some((t) => t.id === activeBeyondCap.id)) {
          sliced.push(activeBeyondCap);
        }
        return sliced;
      })();
  const shownTreeIds = displayedLiveTrees.map((t) => t.id);

  // Conversations whose workflow or background agents still run after their turn ended.
  const workRunning = useRunningWorkNodeIds();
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
  const questions = useWaitingOnYouNodeIds();
  const wsAttentionSelector = useCallback(
    (nodes: Record<string, ChatNodeState>): RowAttention =>
      workspaceExpanded || forceExpand ? 'none' : workspaceAttention(project, nodes, focusedNodeId, Date.now(), branchChildrenOf, questions),
    [workspaceExpanded, forceExpand, project, focusedNodeId, branchChildrenOf, questions],
  );
  const wsAttention = useStructuralSelector(wsAttentionSelector);

  return (
    <div
      data-testid={`workspace-row-${project.id}`}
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
      <Row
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
        aria-label={attentionLabel([project.name], wsAttention)}
        aria-expanded={workspaceExpanded || forceExpand}
        active={false}
        onClick={() => {
          if (renaming) return;
          actions.toggleWorkspaceExpand(project.id);
        }}
        onKeyDown={(e) => {
          if (renaming) return;
          rowKeyDown(e, {
            activate: () => actions.toggleWorkspaceExpand(project.id),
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
          // Card modes: the gap is the one rowGeom's workspaceIconSlot is built
          // from, so the name and the threads indented under it cannot drift.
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
          // changes. A folder glyph in front of the name marks it as a
          // container, and its threads step in to sit under the name.
          ...(geom.workspaceAsHeader
            ? {
                // Vertical padding is SYMMETRIC so the name and the folder glyph
                // share one centre line. marginTop keeps 17px of air above the
                // name; the 3px below binds the header to the threads it heads.
                // A folded workspace under a folded one takes 2px instead.
                padding: `3px ${spinePadding(geom, geom.rightGap)} 3px ${spinePadding(geom, geom.titleX)}`,
                marginTop: 'var(--sb-ws-head-gap, 14px)',
                ['--ws-head-right' as string]: spinePadding(geom, geom.rightGap),
                // Same size as the thread titles it heads — at 11.5px it read as
                // a different tier of thing entirely. The folder glyph and the
                // indent of its threads are what set it apart from a thread, so
                // the weight stays medium instead of shouting in bold.
                fontSize: 'var(--sb-fs, var(--fs-xl))',
                fontWeight: 500,
                color: 'var(--term-fg)',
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
        {/* Card modes: a folder glyph in front of the name — closed when the
            workspace is collapsed, open when its threads are showing. Neutral
            ink rather than a per-workspace hue; the active workspace's glyph is
            the darker one. */}
        {geom.workspaceAsHeader && (
          <span
            aria-hidden
            data-testid="workspace-folder-icon"
            data-open={workspaceExpanded || forceExpand ? 'true' : 'false'}
            style={{
              width: WORKSPACE_ICON_SIZE,
              height: WORKSPACE_ICON_SIZE,
              display: 'inline-flex',
              flexShrink: 0,
              color: false ? 'var(--term-accent)' : project.id === activeProjectId ? 'var(--term-fg)' : 'var(--term-mid)',
            }}
          >
            {workspaceExpanded || forceExpand
              ? <FolderOpenIcon size={WORKSPACE_ICON_SIZE} />
              : <FolderIcon size={WORKSPACE_ICON_SIZE} />}
          </span>
        )}
        {!geom.workspaceAsHeader && (
          <WorkspaceIcon
            project={project}
            mode={modeForPalette(prefs.terminalPalette)}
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
              fontWeight: 600,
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
                  // Card modes inherit the header's size and medium weight.
                  // Unread no longer bumps the weight; the unread dot carries it.
                  fontSize: geom.workspaceAsHeader ? 'inherit' : 'var(--sb-fs, var(--fs-xl))',
                  // The workspace of the open Michi project page reads as the open page (600).
                  fontWeight: false ? 600 : geom.workspaceAsHeader ? 500 : 450,
                  color: geom.workspaceAsHeader ? 'inherit' : 'var(--term-fg)',
                  fontFamily: 'var(--ui-font)',
                  overflow: 'hidden',
                  whiteSpace: 'nowrap',
                  textOverflow: 'ellipsis',
                }}
              >
                {project.name}
              </span>
              {!geom.workspaceAsHeader && <UnreadDot mark={wsUnreadMark} inline />}
              {project.backendConnectionId && (
                <span
                  title={`Remote backend: ${getKnownBackendConnections().find((connection) => connection.id === project.backendConnectionId)?.name ?? project.backendConnectionId}`}
                  style={{
                    fontSize: 'var(--fs-2xs)',
                    color: 'var(--term-accent-text)',
                    fontFamily: 'var(--ui-font)',
                    flexShrink: 0,
                    padding: '0 4px',
                    border: '1px solid color-mix(in srgb, var(--term-accent) 45%, var(--term-line))',
                    lineHeight: '13px',
                    letterSpacing: 'var(--ls-wide)',
                  }}
                >
                  REMOTE
                </span>
              )}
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
                    lineHeight: '14px',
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
                  ...(menu ? { opacity: 1, pointerEvents: 'auto' as const } : {}),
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
                <MoreIcon size="lg" />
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
        <div style={{ marginTop: 4, marginBottom: 4 }}>
          {filteredLiveTrees.length === 0 && (
            <div
              className="ws-no-threads"
              style={{
                fontSize: 'var(--fs-md)',
                color: 'var(--term-muted)',
                padding: geom.isCard
                  ? `4px ${spinePadding(geom, geom.titleX)} 4px ${spinePadding(geom, geom.titleX + geom.workspaceIconSlot)}`
                  : '4px 8px',
              }}
            >
              — no threads —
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
              geom,
              shownTreeIds,
              phoneDrawer,
            }),
          )}
          {!forceExpand && unpinnedTrees.length > threadVisibleLimit && (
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
                  ? `0 ${spinePadding(geom, geom.rightGap)} 0 ${spinePadding(geom, geom.titleX + geom.workspaceIconSlot)}`
                  : '0 8px 0 25px',
              }}
            >
              {/* The number the click brings in, not the number still hidden. */}
              Show {Math.min(THREAD_PAGE_SIZE, unpinnedTrees.length - threadVisibleLimit)} more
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
  geom: RowGeom;
  shownTreeIds: readonly string[];
  phoneDrawer: boolean;
}) {
  const {
    geom,
    shownTreeIds,
    phoneDrawer,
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
  const root = phoneDrawer
    ? flattenBranches(rawRoot, edges, nodePinnedAt)
    : nodePinnedAt ? orderPinnedFirst(rawRoot, nodePinnedAt) : rawRoot;
  const hasBranches = root.children.length > 0;
  // The phone drawer marks one row: the current branch while it shows, else its thread (ST-36).
  const marked = isActive && !(phoneDrawer && threadOpen && root.children.some((child) => child.nodeId === focusedNodeId));
  const threadOpenStateValue = getSubtreeOpenState(tree.rootNodeId);
  return (
    <React.Fragment key={tree.id}>
      <ThreadRow
        tree={tree}
        projectId={project.id}
        isActive={marked}
        hasBranches={hasBranches}
        expanded={threadOpen}
        openState={threadOpenStateValue}
        onActivate={(e?: React.MouseEvent) =>
          actions.clickThreadRow(tree, project, e, { hasBranches, expanded: threadOpen, isActive, shownTreeIds })}
        onToggleExpand={() => actions.toggleThread(tree.id)}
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
        indent={geom.workspaceIconSlot}
      />
      {threadOpen && hasBranches && (
        <div style={{ marginTop: branchBlockGap(geom) }}>
          {root.children.map((child) => (
            <BranchRow
              key={child.nodeId}
              node={child}
              depth={1}
              baseIndent={geom.workspaceIconSlot}
              expanded={isBranchExpanded(child.nodeId)}
              isFocused={(id) => id === focusedNodeId}
              isSelected={isBranchSelected}
              isExpanded={isBranchExpanded}
              isMenuTarget={isBranchMenuTarget}
              onToggle={actions.toggleBranch}
              onSelect={actions.selectBranch}
              onZoom={actions.zoomRow}
              onContextMenu={actions.branchContextMenu}
              openState={getNodeOpenState(child.nodeId)}
              getOpenState={getNodeOpenState}
              renamingNodeId={renamingNodeId}
              onRenameNode={onRenameNode}
              onRenameEnd={onRenameEnd}
            />
          ))}
        </div>
      )}
    </React.Fragment>
  );
}
