import { FreshSidebarRow } from './sidebar/sidebarRowMotion';
import { LabelSwap } from './agentBlockMotion';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useChatActions, useChatProjects, useStructuralSelector } from '../../state/chatStore';
import { usePrefs } from '../../state/prefs';
import { Row, RowKebab } from './primitives';
import ContextMenu, { MenuPresence, menuOpenKey } from '../ContextMenu';
import MoveThreadDialog from '../MoveThreadDialog';
import { buildThreadRowContextMenu } from '../../lib/threadRowContextMenu';
import type { ChatNodeState, ProjectEdge, Tree } from '../../state/chatTypes';
import type { MoveTargetWorkspace } from '../../state/moveTargets';
import type { OpenState } from '../../state/sidebarSelectors';
import { treeHasUnread, isNodeUnread, nodeAttention, subtreeAttention, type RowAttention } from '../../state/sidebarSelectors';
import { useWaitingOnYouNodeIds } from '../../state/attention/waitingNodes';
import { byWaitStart, pendingWaitsOf } from '../../state/askUserSelectors';
import { cachedBranchChildrenOf } from '../../state/branchChildrenCache';
import { descendants } from '../../state/tree';
import { isSidebarConversationNode } from '../../state/conversationVisibility';
import { latestTreeTurn } from '../../state/treeOverview';
import { interruptionCauseOfKind } from '../../state/turnInterruption';
import { RemoteWorkspaceMark, useWorkspaceRemoteLabel } from '../WorkspaceLocation';
import { sidebarRowGeom, rowPadding, caretKebabClearance, conversationRowBlock, CARD_FILL, CARD_FILL_SELECT, type RowGeom } from './sidebarRowStyle';
import { UnreadDot, UNREAD_TITLE_WEIGHT, type UnreadMark } from './UnreadDot';
import { SidebarOpenRail } from './RailAfterglow';
import { RowAttentionChip, attentionLabel } from './RowAttentionChip';
import { permissionTool, waitLine } from './permissionCopy';
import { useNewPanePulse } from './useNewPanePulse';
import { useTreePrefetchIntent } from '../../state/treePrefetch';
import { exportPanelEvent } from '../../state/appEvents';
import { InlineRenameInput } from '../ui/InlineRenameInput';
import { formatMichiAge } from './content/michiFormat';
import { PROVISIONAL_LABEL_STYLE, rowLabel } from './sidebar/rowLabel';
import { rowKeyDown } from './sidebar/rowKeyboard';
import { isRowBodyDoubleClick } from './sidebar/rowDoubleClick';
import { TemporaryChatGlyph } from './TemporaryChat';
import { CheckIcon, StarIcon } from './icons';
import type { InnerBranchState } from '../../state/sidebarBranches';

const EMPTY_EDGES: readonly ProjectEdge[] = [];

// Card-mode row fills live with the row geometry (sidebarRowStyle); re-exported for the rows that take them from here.
export { CARD_FILL, CARD_FILL_SELECT } from './sidebarRowStyle';

/** Small star glyph marking a pinned row. Shared by ThreadRow (tree pin),
 *  BranchRow (node pin) and WorkspaceRow so every level reads identically.
 *  It follows the text: at the title line's end, before the state word, and
 *  like that word it `yields` where the hover ⋯ lands (sidebar.css). Never in
 *  front of the text: rows start on the one spine and have no gutter, so its
 *  15px would push a pinned thread's title past its own branches' indent, and
 *  a pinned thread read as a level deeper. */
export function PinMark({ yields = false }: { yields?: boolean }) {
  return (
    <StarIcon
      aria-label="Pinned"
      size={9}
      fill="currentColor"
      className="sb-pin"
      data-yields={yields || undefined}
      style={{
        color: 'var(--term-select)',
        flexShrink: 0,
      }}
    />
  );
}

/** Equality for a row's structural selector, whose result is a flat object of primitives. */
export function sameRowFields<T extends object>(a: T, b: T): boolean {
  return (Object.keys(a) as Array<keyof T>).every((key) => Object.is(a[key], b[key]));
}

interface Actions {
  activateTree: (treeId: string) => void;
  archiveTree: (treeId: string) => void;
  unarchiveTree: (treeId: string) => void;
  pinTree: (treeId: string) => void;
  unpinTree: (treeId: string) => void;
  renameTree: (treeId: string, name: string) => void;
  deleteTree: (treeId: string) => void;
  /** Optional — wire only when there are other live workspaces to move to. */
  moveTreeToWorkspace?: (treeId: string, targetProjectId: string) => void;
}

interface Props {
  tree: Tree;
  projectId: string;
  isActive: boolean;
  hasBranches: boolean;
  /** Whether the thread's branches are currently shown. */
  expanded: boolean;
  /** Click on the row body — activates the thread (does not toggle).
   *  Receives the click event so the parent can inspect modifiers. */
  onActivate: (e?: React.MouseEvent) => void;
  /** Click on the chevron — toggles expand (does not activate). Without it
   *  the row folds nothing and has no chevron: the phone drawer lists no
   *  branches (ST-36), and a row there still sums up what its own hold. */
  onToggleExpand?: () => void;
  /** Double-click on the row body: its root fills the pane strip (zoomRow). */
  onZoom?: () => void;
  actions: Actions;
  /** Subtree open-state. The bar is painted only when the row is collapsed. */
  openState?: OpenState;
  /** Other live workspaces this thread can be moved to. When empty/omitted,
   *  the "Move to workspace" section is hidden in the context menu. */
  moveTargets?: readonly MoveTargetWorkspace[];
  /** Workspace name shown as a second line INSIDE the row, card modes only.
   *  Recent passes it (its threads span workspaces); By workspace omits it
   *  because the workspace group header already says it. */
  subtitle?: string;
}

export default function ThreadRow({
  tree,
  projectId,
  isActive,
  hasBranches,
  expanded,
  onActivate,
  onToggleExpand,
  onZoom,
  actions,
  openState = 'none',
  moveTargets,
  subtitle,
}: Props) {
  const { treeSelection, focusedNodeId, projects } = useChatProjects();
  const { clearTreeSelection } = useChatActions();
  const { prefs } = usePrefs();
  const selected = treeSelection.has(tree.id);
  const prefetchIntent = useTreePrefetchIntent(tree.rootNodeId);
  const project = projects.find((p) => p.id === projectId);
  // Only Recent passes a subtitle: By workspace already names it in the group header.
  const workspaceName = subtitle ? project?.name ?? subtitle : undefined;
  const remoteLabel = useWorkspaceRemoteLabel(project?.backendConnectionId);
  const projectEdges = project?.edges ?? EMPTY_EDGES;
  // Shared by every row of the workspace (one table per edges array).
  const branchChildrenOf = cachedBranchChildrenOf(projectEdges);
  const rootNodeId = tree.rootNodeId;
  const unreadSelector = useCallback(
    (nodes: Parameters<typeof treeHasUnread>[2]) =>
      treeHasUnread({ rootNodeId }, projectEdges, nodes, focusedNodeId, branchChildrenOf),
    [rootNodeId, projectEdges, focusedNodeId, branchChildrenOf],
  );
  const treeUnread = useStructuralSelector(unreadSelector);
  // What this thread needs from the user (R2): its root's own state while it is
  // expanded (each branch then speaks for itself), the strongest in its subtree
  // while it is collapsed — the rule its unread dot follows.
  const questions = useWaitingOnYouNodeIds();
  const attentionSelector = useCallback(
    (nodes: Record<string, ChatNodeState>): RowAttention => {
      const now = Date.now();
      const perNode = (id: string) => nodeAttention(id, nodes[id], focusedNodeId, now, questions);
      const attention = expanded
        ? perNode(rootNodeId)
        : subtreeAttention(
            rootNodeId,
            projectEdges,
            (id) => !nodes[id]?.deletedAt && isSidebarConversationNode(nodes[id]),
            perNode,
            branchChildrenOf,
          );
      if (attention === 'waiting' || attention === 'paused') return attention;
      const last = expanded ? nodes[rootNodeId] : latestTreeTurn(rootNodeId, branchChildrenOf, nodes);
      // Reading a failure does not turn it into a successful result. A newer
      // successful turn does, even when an older sibling remains in error.
      return last && !last.deletedAt && isSidebarConversationNode(last)
        && last.status === 'error' && !last.errorPlan && !interruptionCauseOfKind(last.errorKind)
        ? 'failed' : 'none';
    },
    [rootNodeId, projectEdges, focusedNodeId, branchChildrenOf, expanded, questions],
  );
  const attention = useStructuralSelector(attentionSelector);
  const treeName = tree.name;
  // The row has a caret, which opens and closes its branches.
  const folds = hasBranches && !!onToggleExpand;
  // What the row shows of its root, as primitives: a streamed chunk replaces
  // the node but leaves these fields and the structure version alone, so it
  // re-renders no row.
  const rootSelector = useCallback((nodes: Record<string, ChatNodeState>) => {
    const root = nodes[rootNodeId];
    // With no title yet, an excerpt of the first message, styled as provisional.
    // It never fills the root's title, so the main response can still provide
    // the first durable title while the user sees a useful sidebar label.
    const { text, provisional } = rowLabel(treeName, root);
    return {
      label: text,
      provisional,
      durable: !!(treeName?.trim() || root?.title?.trim()),
      // The root itself vs. something in its tree: the root gets the solid dot and
      // a brighter title; a collapsed thread hiding an unread branch gets the ring.
      ownUnread: !!root && isSidebarConversationNode(root) && isNodeUnread(root, focusedNodeId),
      temporary: root?.temporary === true,
      branchCount: hasBranches && !expanded
        ? descendants(rootNodeId, projectEdges, (id) => !nodes[id]?.deletedAt && isSidebarConversationNode(nodes[id])).size
        : 0,
    };
  }, [rootNodeId, treeName, focusedNodeId, hasBranches, expanded, projectEdges]);
  const { label, provisional, durable, ownUnread, temporary, branchCount } = useStructuralSelector(rootSelector, sameRowFields);
  const unreadMark: UnreadMark = ownUnread
    ? 'self'
    : treeUnread && hasBranches && !expanded ? 'within' : 'none';
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [moveOpen, setMoveOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const renameRef = useRef<HTMLInputElement>(null);
  const geom = sidebarRowGeom();
  // The current or menu-open row keeps its ⋯ showing; its right padding keeps
  // the title, workspace line and state chip from running under it. (A caret,
  // when there is one, already keeps that room.)
  const paddingClearsKebab = geom.isCard && (isActive || !!menu) && !folds;
  // A card with a workspace line says its state there, after the name; a
  // one-line row says it after its title.
  const twoLine = geom.isCard && geom.subtitleInRow && !!workspaceName;
  // What it waits for, in the wait's own words (owner 2026-12-23): the longest
  // wait among the conversations `attention` speaks for. Empty for a wait whose
  // words this window does not hold (useWaitingOnYouNodeIds), which stays "Needs you".
  const asking = twoLine && attention === 'waiting';
  const asksSelector = useCallback((nodes: Record<string, ChatNodeState>): string => {
    if (!asking) return '';
    const below = expanded ? [] : descendants(rootNodeId, projectEdges, (id) => !nodes[id]?.deletedAt && isSidebarConversationNode(nodes[id]));
    const wait = [rootNodeId, ...below].flatMap((id) => pendingWaitsOf(id, nodes[id])).sort(byWaitStart)[0];
    return wait ? waitLine(wait, permissionTool(nodes[wait.nodeId]?.messages ?? [], wait.toolCallId)) : '';
  }, [asking, expanded, rootNodeId, projectEdges]);
  const asks = useStructuralSelector(asksSelector);
  const newPanePulse = useNewPanePulse(tree.rootNodeId);
  // Same rule in every mode: the rail is a SUMMARY for a collapsed subtree, so
  // it's suppressed once the row is expanded and each branch speaks for itself.
  const showIdleMark = !expanded && openState === 'idle';

  useEffect(() => {
    if (!renaming) return;
    renameRef.current?.focus();
    renameRef.current?.select();
  }, [renaming]);

  const beginRename = () => setRenaming(true);

  const exportTree = () =>
    exportPanelEvent.dispatch({ projectId, treeId: tree.id });

  const sections = menu
    ? buildThreadRowContextMenu({
        treeId: tree.id,
        tree,
        moveTargets,
        treeSelection,
        clearTreeSelection,
        actions: {
          activateTree: actions.activateTree,
          archiveTree: actions.archiveTree,
          unarchiveTree: actions.unarchiveTree,
          pinTree: actions.pinTree,
          unpinTree: actions.unpinTree,
          renameTree: actions.renameTree,
          deleteTree: actions.deleteTree,
          exportTree,
          beginInlineRename: beginRename,
          moveToWorkspace: actions.moveTreeToWorkspace
            ? (targetProjectId: string) =>
                actions.moveTreeToWorkspace!(tree.id, targetProjectId)
            : undefined,
          openMoveDialog: actions.moveTreeToWorkspace
            ? () => setMoveOpen(true)
            : undefined,
        },
      })
    : [];

  return (
    <>
      <FreshSidebarRow id={tree.id} createdAt={tree.createdAt}>
      <Row
        data-relocation-row={tree.id}
        {...prefetchIntent}
        data-sidebar-row={tree.rootNodeId}
        data-context-target=""
        // A button to the keyboard: Tab reaches it, Enter/Space opens it (sidebar/rowKeyboard).
        role="button"
        tabIndex={0}
        className="t-row-focus"
        // Its title (and workspace), not the ⋯ inside it.
        aria-label={attentionLabel([label, workspaceName, workspaceName ? remoteLabel ?? undefined : undefined, temporary && 'temporary chat', branchCount > 0 && `${branchCount} ${branchCount === 1 ? 'branch' : 'branches'}`], attention, asks)}
        aria-current={isActive ? 'true' : undefined}
        aria-expanded={folds ? expanded : undefined}
        active={isActive || selected}
        onClick={(e) => {
          if (renaming) return;
          onActivate(e);
        }}
        onDoubleClick={(e) => {
          if (!renaming && isRowBodyDoubleClick(e)) onZoom?.();
        }}
        onKeyDown={(e) => {
          if (renaming) return;
          rowKeyDown(e, {
            activate: () => onActivate(),
            expanded: folds ? expanded : undefined,
            toggle: folds ? onToggleExpand : undefined,
            openMenu: (anchor) => setMenu(anchor),
          });
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        style={{
          // Flex in both modes. Card modes put the two text lines in a column
          // child and hang the caret off the Row itself, so the caret (and the
          // absolutely-positioned kebab) centre across BOTH lines instead of
          // riding the first one.
          display: 'flex',
          alignItems: 'center',
          gap: 5,
          // Classic: horizontal padding folds in --sb-inset so the label indents
          // from the sidebar edge while the row box stays full-bleed (its negative
          // margin cancels the tree container's inset padding) — keeping the
          // borderLeft selection indicator and the streaming bar flush to the
          // true edge. Card modes take their padding from rowGeom instead, which
          // resolves the title onto a fixed absolute spine.
          ...(geom.isCard
            ? {
                ...conversationRowBlock(),
                paddingLeft: rowPadding(geom).paddingLeft,
                paddingRight: paddingClearsKebab
                  ? `calc(${rowPadding(geom).paddingRight} + ${caretKebabClearance(geom)}px)`
                  : rowPadding(geom).paddingRight,
              }
            : {
                padding: 'var(--sb-row-py, 4px) calc(10px + var(--sb-inset, 0px)) var(--sb-row-py, 4px) calc(8px + var(--sb-inset, 0px))',
              }),
          // Card modes keep the fill PARTIALLY TRANSPARENT. A solid --term-alt
          // punches an opaque hole through the sidebar's glass / vibrancy
          // material, so the selected row stops frosting and reads as a pasted-on
          // block. color-mix against `transparent` keeps the blur underneath.
          background: selected
            ? (geom.isCard ? CARD_FILL_SELECT : 'var(--term-accent-f)')
            : (isActive || menu)
              ? (geom.isCard ? CARD_FILL : 'var(--term-alt)')
              : 'transparent',
          // Card modes carry selection with the fill alone — no edge bar.
          ...(geom.isCard
            ? {}
            : {
                borderLeft: selected
                  ? '2px solid var(--term-accent)'
                  : isActive ? '2px solid var(--term-accent)'
                  : '2px solid transparent',
              }),
          // The fill marks the current row. Only unread titles change emphasis.
          color: ownUnread ? 'var(--term-fg)' : 'var(--term-mid)',
          fontWeight: unreadMark !== 'none' ? UNREAD_TITLE_WEIGHT : 400,
          fontSize: 'var(--sb-fs, var(--fs-xl))',
          fontFamily: 'var(--ui-font)',
          position: 'relative',
        }}
      >
        {/* Text column (card modes) / transparent passthrough (classic). */}
        <div style={geom.isCard ? { flex: 1, minWidth: 0 } : { display: 'contents' }}>
        <div
          style={
            geom.isCard
              ? { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, position: 'relative' }
              : { display: 'contents' }
          }
        >
        {/* Card modes: unread is the rail's (SidebarOpenRail). Classic: the line
            is display:contents, so the dot anchors to the Row and lands in its
            left padding, before the chevron. */}
        {!geom.isCard && <UnreadDot mark={unreadMark} left="calc(1px + var(--sb-inset, 0px))" />}
        {geom.chevronLeading && (
          <Chevron
            expanded={expanded}
            visible={folds}
            onClick={(e) => {
              e.stopPropagation();
              if (folds) onToggleExpand();
            }}
          />
        )}
        {renaming ? (
          <InlineRenameInput
            ref={renameRef}
            aria-label="Thread name"
            value={label}
            onCommit={(name) => actions.renameTree(tree.id, name)}
            onEnd={() => setRenaming(false)}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: 'var(--fs-xl)',
              // Matches the row title so entering rename doesn't change weight.
              fontWeight: 400,
              color: 'var(--term-fg)',
              fontFamily: 'var(--ui-font)',
              background: 'var(--term-surface)',
              // Mounted only while it holds focus: the accent border is its focus cue.
              border: '1px solid var(--term-accent)',
              outline: 'none',
              padding: '1px 4px',
            }}
          />
        ) : (<>
          {temporary && <TemporaryChatGlyph />}
          <span
            className="sb-row-title"
            data-kebab-cleared={paddingClearsKebab || folds || undefined}
            data-provisional={provisional || undefined}
            style={{
              flex: 1,
              // Card modes only — see BranchRow. Classic keeps its original box.
              ...(geom.isCard ? { minWidth: 0 } : {}),
              overflow: 'hidden',
              whiteSpace: 'nowrap',
              ...(provisional ? PROVISIONAL_LABEL_STYLE : {}),
              maskImage: `linear-gradient(to right, black calc(100% - ${geom.isCard ? 28 : 14}px), transparent)`,
              WebkitMaskImage: `linear-gradient(to right, black calc(100% - ${geom.isCard ? 28 : 14}px), transparent)`,
            }}
          >
            <LabelSwap k={durable ? 'durable' : 'provisional'} layerStyle={provisional ? PROVISIONAL_LABEL_STYLE : undefined}>{label}</LabelSwap>
          </span>
        </>)}
        {/* The star: at the title line's end, before the state word, giving way to the hover ⋯ as that word does. */}
        {geom.isCard && !!tree.pinnedAt && <PinMark yields={!folds && !paddingClearsKebab} />}
        {!twoLine && (
          <RowAttentionChip attention={attention} yields={!(geom.isCard && folds) && !paddingClearsKebab} />
        )}
        {!geom.isCard && !!tree.pinnedAt && <PinMark />}
        {prefs.showSidebarTimestamps && (
          <span style={{ color: 'var(--term-muted)', fontSize: 'var(--sb-ts-fs, var(--fs-sm))', marginRight: 2 }}>
            {formatMichiAge(tree.lastActiveAt)}
          </span>
        )}
        {selected && (
          <CheckIcon size="sm" style={{ color: 'var(--term-accent)', flexShrink: 0 }} />
        )}
        </div>
        {twoLine && (
          <div
            data-row-workspace=""
            data-asks={asks ? '' : undefined}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              marginTop: 2,
              // A state at the line's end keeps clear of the hover ⋯; the name
              // shrinks first. The current row's padding, or a caret, already does.
              ...(!folds && !paddingClearsKebab
                ? { marginRight: caretKebabClearance(geom) }
                : {}),
              fontSize: 'var(--sb-ts-fs, var(--fs-md))',
              color: 'var(--term-muted)',
              overflow: 'hidden',
              whiteSpace: 'nowrap',
            }}
          >
            <span
              className="sb-workspace-name"
            >
              {workspaceName}
            </span>
            {remoteLabel && <RemoteWorkspaceMark label={remoteLabel} />}
            {/* No summary after the name (owner 2026-12-21): only what needs the user. */}
            {attention !== 'none'
              && <RowAttentionChip attention={attention} sep label={attention === 'failed' ? 'Turn failed' : asks || undefined} />}
          </div>
        )}
        </div>
        {/* Card modes keep the expand affordance at the row end.

            It sits OUTSIDE the text column — a sibling of it under the Row's
            `align-items: center` — so on a two-line card it centres across both
            lines, matching the absolutely-positioned kebab. Inside the first
            line it was centred on that line alone and read as misaligned.

            The right margin clears the kebab — see caretKebabClearance, which
            derives it per mode from that mode's own right padding. */}
        {geom.isCard && folds && (
          <CardCaret expanded={expanded} geom={geom} onToggle={onToggleExpand} rowPy={conversationRowBlock().paddingTop} />
        )}
        <RowKebab
          open={!!menu}
          onOpen={(p) => setMenu((open) => (open ? null : { x: p.x, y: p.y }))}
          ariaLabel={`Actions for ${label}`}
        />
        <SidebarOpenRail
          state={openState === 'streaming' || showIdleMark ? openState : 'none'}
          isCard={geom.isCard}
          pulseOnce={newPanePulse}
          unread={geom.isCard ? unreadMark : 'none'}
          waiting={attention === 'waiting'}
        />
      </Row>
      </FreshSidebarRow>
      <MenuPresence>
        {menu && (
          <ContextMenu
            key={menuOpenKey(menu)}
            x={menu.x}
            y={menu.y}
            sections={sections}
            onClose={() => setMenu(null)}
          />
        )}
      </MenuPresence>
      <MoveThreadDialog
        open={moveOpen}
        threadLabel={label}
        targets={moveTargets ?? []}
        onClose={() => setMoveOpen(false)}
        onPick={(targetProjectId) => {
          actions.moveTreeToWorkspace?.(tree.id, targetProjectId);
        }}
      />
    </>
  );
}

/**
 * A card-mode row's expand caret, in thread and branch rows: its own column at
 * the row end, `--sb-caret-w` square (24px with a mouse, 40px on touch,
 * sidebar.css), so a hit on it only folds the card and the title ends before
 * it (ST-21). A hit anywhere else on the row opens it. A finger on it presses
 * the column alone (sidebar.css), never the row or its long press.
 */
export function CardCaret({ expanded, geom, onToggle, innerState = 'none', rowPy = 'var(--sb-row-py, 4px)' }: {
  expanded: boolean; geom: RowGeom; onToggle: () => void; innerState?: InnerBranchState;
  /** The row's top padding, which the caret's column reaches into (a thread row's is conversationRowBlock's). */
  rowPy?: string;
}) {
  return (
    <span
      aria-hidden
      data-card-caret=""
      data-own-press=""
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      style={{
        flexShrink: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 'var(--sb-caret-w, 24px)',
        height: 'var(--sb-caret-w, 24px)',
        // Into the row's vertical padding, so the column leaves the row's height alone.
        marginBlock: `calc(-1 * ${rowPy})`,
        // Keeps clear of the hover-revealed ⋯ — see caretKebabClearance. Without
        // hover there is no ⋯ to clear (sidebar.css).
        marginRight: `var(--sb-caret-mr, ${caretKebabClearance(geom)}px)`,
        fontSize: 'var(--fs-xs)',
        color: 'var(--term-muted)',
        cursor: 'pointer',
      }}
    >
      {!expanded && innerState !== 'none' && (
        <span className="sb-inner-state" data-inner-state={innerState} />
      )}
      {/* Expanded turns the same › a quarter turn, as the classic leading
          Chevron does, rather than drawing ⌄, whose glyph sits below the
          line's centre and so below the ⋯. Only the glyph turns: the column
          keeps its box. */}
      <span
        style={{
          display: 'inline-block',
          transform: expanded ? 'rotate(90deg)' : undefined,
          transition: 'transform var(--t-soft) var(--t-ease, ease-out)',
        }}
      >
        ›
      </span>
    </span>
  );
}

/** Single-style chevron used across sidebar tree rows. Always gray, rotates
 *  90° when expanded. `visible=false` keeps the box but hides the glyph so
 *  rows align. */
export function Chevron({
  expanded,
  visible,
  onClick,
}: {
  expanded: boolean;
  visible: boolean;
  onClick?: (e: React.MouseEvent) => void;
}) {
  return (
    <span
      // A 24px hit area round a glyph shown (sidebar.css).
      className={visible ? 't-caret-hit' : undefined}
      onClick={onClick}
      style={{
        width: 12,
        flexShrink: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontFamily: 'var(--ui-font)',
        fontSize: 'var(--fs-sm)',
        color: visible ? 'var(--term-muted)' : 'transparent',
        // Without a handler it takes its row's or its button's cursor.
        cursor: visible && onClick ? 'pointer' : undefined,
        userSelect: 'none',
        transform: expanded ? 'rotate(90deg)' : 'rotate(0deg)',
        transformOrigin: 'center',
        transition: 'transform var(--t-soft) var(--t-ease, ease-out)',
      }}
    >
      ›
    </span>
  );
}
