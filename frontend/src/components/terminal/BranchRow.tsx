import { GrowIn } from './sidebar/sidebarRowMotion';
import { LabelSwap } from './agentBlockMotion';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { agentRunOfChat } from 'michi-shared';
import { motion, useReducedMotionConfig } from 'motion/react';
import { DUR } from '../../motion/tokens';
import { isFresh } from '../../motion/useFresh';
import { useChatProjects, useStructuralSelector } from '../../state/chatStore';
import type { ChatNodeState, ProjectEdge } from '../../state/chatTypes';
import { usePrefs } from '../../state/prefs';
import { Row, RowKebab } from './primitives';
import { CardCaret, Chevron, CARD_FILL, CARD_FILL_SELECT, PinMark, sameRowFields } from './ThreadRow';
import { sidebarRowGeom, rowPadding, caretKebabClearance } from './sidebarRowStyle';
import type { TreeNode } from '../../state/tree';
import { isNodeUnread, nodeAttention, type OpenState, type RowAttention } from '../../state/sidebarSelectors';
import { useWaitingOnYouNodeIds } from '../../state/attention/waitingNodes';
import { BRANCH_TITLE_CHARS } from '../../state/branchAnchors';
import { UnreadDot, UNREAD_TITLE_WEIGHT, type UnreadMark } from './UnreadDot';
import { SidebarOpenRail } from './RailAfterglow';
import { RowAttentionChip, attentionLabel } from './RowAttentionChip';
import { relativeTime } from '../../lib/relativeTime';
import { useNewPanePulse } from './useNewPanePulse';
import { useTreePrefetchIntent } from '../../state/treePrefetch';
import { AgentFace } from './backgroundWork/WorkFace';
import { InlineRenameInput } from '../ui/InlineRenameInput';
import { isBranchEdge } from '../../state/tree';
import { PROVISIONAL_LABEL_STYLE, rowLabel } from './sidebar/rowLabel';
import { rowKeyDown } from './sidebar/rowKeyboard';
import { isRowBodyDoubleClick } from './sidebar/rowDoubleClick';
import { CheckIcon } from './icons';
import { innerBranchState } from '../../state/sidebarBranches';

const BRANCH_WASH_DWELL = 0.08;

interface Props {
  /** This branch node and its descendants. */
  node: TreeNode;
  /** 1 = direct child of a thread. 2/3+ for deeper levels. */
  depth: number;
  /** Whether this branch is currently expanded in the UI. */
  expanded: boolean;
  /** Per-node lookup: is this node the focused/open node in the dashboard? */
  isFocused: (nodeId: string) => boolean;
  /** Per-node lookup: is this node in the current multi-selection? */
  isSelected: (nodeId: string) => boolean;
  /** Resolves whether a deeper branch is expanded (called per child). */
  isExpanded: (nodeId: string) => boolean;
  /** Per-node lookup: is this node the current target of the open context
   *  menu? Used to pin the hover kebab visible while the parent-rendered
   *  menu is showing, since branch menu state lives upstream. */
  isMenuTarget?: (nodeId: string) => boolean;
  /** Click on chevron — toggles `expanded`. No-op when leaf. */
  onToggle: (nodeId: string) => void;
  /** Click on row body — `event` lets the handler branch on ⌘ / ⇧ modifiers. */
  onSelect: (nodeId: string, event: React.MouseEvent) => void;
  /** Double-click on row body: the branch fills the pane strip (zoomRow). */
  onZoom?: (nodeId: string) => void;
  /** Right-click — open context menu at cursor. */
  onContextMenu: (nodeId: string, event: React.MouseEvent) => void;
  /** The current row's openState, already resolved by the caller. */
  openState: OpenState;
  /** Resolves openState for any descendant (called per child during recursion). */
  getOpenState: (nodeId: string) => OpenState;
  /** The nodeId currently in inline-rename mode (or null). */
  renamingNodeId?: string | null;
  /** Commit a node rename. */
  onRenameNode?: (nodeId: string, title: string) => void;
  /** Clear the renaming state. */
  onRenameEnd?: () => void;
}

/**
 * When each branch target was made, built once per edges array (a new array
 * whenever an edge is added), so a mounting row looks itself up instead of
 * scanning every edge. Freshness is judged at lookup time, never cached.
 */
const branchBirths = new WeakMap<readonly ProjectEdge[], Map<string, number>>();

function branchBornAt(edges: readonly ProjectEdge[] | undefined, nodeId: string): number | undefined {
  if (!edges) return undefined;
  let births = branchBirths.get(edges);
  if (!births) {
    births = new Map();
    for (const edge of edges) {
      if (!isBranchEdge(edge) || edge.createdAt === undefined) continue;
      births.set(edge.target, Math.max(births.get(edge.target) ?? 0, edge.createdAt));
    }
    branchBirths.set(edges, births);
  }
  return births.get(nodeId);
}

export default function BranchRow({
  node,
  depth,
  expanded,
  isFocused,
  isSelected,
  isExpanded,
  isMenuTarget,
  onToggle,
  onSelect,
  onZoom,
  onContextMenu,
  openState,
  getOpenState,
  renamingNodeId,
  onRenameNode,
  onRenameEnd,
}: Props) {
  const prefetchIntent = useTreePrefetchIntent(node.nodeId);
  const { prefs } = usePrefs();
  const newPanePulse = useNewPanePulse(node.nodeId);
  const hasChildren = node.children.length > 0;
  const focused = isFocused(node.nodeId);
  const selected = isSelected(node.nodeId);
  const menuOpen = !!isMenuTarget?.(node.nodeId);
  const { focusedNodeId, projects } = useChatProjects();
  const nodeId = node.nodeId;
  // What the row shows of its node, as primitives: a streamed chunk replaces
  // the node but leaves these fields and the structure version alone, so it
  // re-renders no row.
  const fieldsSelector = useCallback((nodes: Record<string, ChatNodeState>) => {
    const n = nodes[nodeId];
    // With no title yet, an excerpt of the first message, styled as provisional,
    // cut at a branch row's 40 characters.
    const { text, provisional } = rowLabel(undefined, n, BRANCH_TITLE_CHARS);
    return {
      title: text,
      provisional,
      durable: !!(n?.title?.trim()),
      unread: !!n && isNodeUnread(n, focusedNodeId),
      pinnedAt: n?.pinnedAt,
      agentRun: agentRunOfChat(n?.originJobId),
      updatedAt: n?.lastAssistantAt ?? n?.messages[n.messages.length - 1]?.createdAt ?? n?.releasedLastMessageAt ?? 0,
    };
  }, [nodeId, focusedNodeId]);
  const { title, provisional, durable, unread, pinnedAt, agentRun, updatedAt: nodeUpdatedAt } = useStructuralSelector(fieldsSelector, sameRowFields);
  const unreadMark: UnreadMark = unread ? 'self' : 'none';
  // The rail and words describe this branch; hidden work uses the caret dot.
  const questions = useWaitingOnYouNodeIds();
  const attentionSelector = useCallback((nodes: Record<string, ChatNodeState>): RowAttention =>
    nodeAttention(nodeId, nodes[nodeId], focusedNodeId, Date.now(), questions),
  [nodeId, focusedNodeId, questions]);
  const attention = useStructuralSelector(attentionSelector);
  const innerStateSelector = useCallback((nodes: Record<string, ChatNodeState>) =>
    expanded ? 'none' : innerBranchState(node.children, { nodes, focusedNodeId, questions, getOpenState }),
  [expanded, node.children, focusedNodeId, questions, getOpenState]);
  const innerState = useStructuralSelector(innerStateSelector);
  // Decided once, on mount: a row a branch, fan-out or spawn just added grows
  // in under its parent. Hydrated rows, and rows shown by expanding a thread
  // (100+ times a day), render settled. Looked up in every workspace, so a
  // node whose state has not loaded yet still finds its edge.
  const [entrance] = useState(() => {
    const fresh = projects?.some((project) => isFresh(branchBornAt(project.edges, node.nodeId)));
    return fresh ? { rail: openState !== 'none' } : null;
  });
  const reduced = useReducedMotionConfig();
  const [washed, setWashed] = useState(!!reduced);
  const geom = sidebarRowGeom();
  const cardPaddingLeft = rowPadding(geom, depth * geom.branchStep).paddingLeft;
  // The current or menu-open row keeps its ⋯ showing, so its right padding
  // keeps the title and state chip from running under it. (A caret, when there
  // is one, already keeps that room.)
  const paddingClearsKebab = geom.isCard && (focused || menuOpen) && !hasChildren;

  const renaming = renamingNodeId === node.nodeId;
  const renameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!renaming) return;
    // Small delay so the input is mounted before focus
    requestAnimationFrame(() => {
      renameRef.current?.focus();
      renameRef.current?.select();
    });
  }, [renaming]);

  const openMenuAt = (clientX: number, clientY: number) => {
    // Reuse the upstream branch context menu handler. It only reads
    // clientX/Y + preventDefault, so a synthetic event-like is enough.
    onContextMenu(
      node.nodeId,
      { preventDefault: () => {}, clientX, clientY } as unknown as React.MouseEvent,
    );
  };

  // A click, or Enter/Space on the focused row (whose key event carries the
  // same modifier flags the selection reads).
  const activate = (e: React.MouseEvent | React.KeyboardEvent) => {
    // Capture focus state BEFORE selecting so the toggle decision
    // reflects the highlight state at click time, not after.
    const wasFocused = focused;
    onSelect(node.nodeId, e as React.MouseEvent);
    // ⌘/⇧+click are pure selection ops — don't toggle the branch open.
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    if (!hasChildren) return;
    // A double-click's second click: keep what the first one unfolded (the double-click zooms).
    if (e.detail > 1) return;
    // Unified expand rule (see WorkspaceRow):
    //   collapsed → expand; expanded + already highlighted → collapse;
    //   expanded + not highlighted → keep open (just highlight).
    if (!expanded) {
      onToggle(node.nodeId);
    } else if (wasFocused) {
      onToggle(node.nodeId);
    }
  };

  return (
    <>
      <GrowIn active={!!entrance}>
      <Row
        {...prefetchIntent}
        data-context-target=""
        data-sidebar-row={node.nodeId}
        // A button to the keyboard: Tab reaches it, Enter/Space opens it (sidebar/rowKeyboard).
        role="button"
        tabIndex={0}
        className="t-row-focus sb-branch-row"
        // Its title, not the ⋯ inside it.
        aria-label={attentionLabel([title, !expanded && innerState !== 'none' && `contains ${innerState} branches`], attention)}
        aria-current={focused ? 'true' : undefined}
        aria-expanded={hasChildren ? expanded : undefined}
        active={focused || selected}
        onClick={(e) => {
          if (renaming) return;
          activate(e);
        }}
        onDoubleClick={(e) => {
          if (!renaming && isRowBodyDoubleClick(e)) onZoom?.(node.nodeId);
        }}
        onKeyDown={(e) => {
          if (renaming) return;
          rowKeyDown(e, {
            activate: () => activate(e),
            expanded: hasChildren ? expanded : undefined,
            toggle: hasChildren ? () => onToggle(node.nodeId) : undefined,
            openMenu: (anchor) => openMenuAt(anchor.x, anchor.y),
          });
        }}
        onContextMenu={(e) => onContextMenu(node.nodeId, e)}
        style={{
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          paddingTop: 2,
          // Classic: +--sb-inset on both sides indents the text while the
          // full-bleed row box (negative margin cancels the container inset)
          // keeps the borderLeft indicator + streaming bar flush to the sidebar
          // edge. See index.css.
          //
          // Card modes reuse rowPadding with a per-depth indent, which means the
          // row BOX is identical to a thread row's — only the text steps in. A
          // selected branch therefore fills the full row width instead of
          // showing an inset notch.
          paddingRight: geom.isCard
            ? paddingClearsKebab
              ? `calc(${rowPadding(geom).paddingRight} + ${caretKebabClearance(geom)}px)`
              : rowPadding(geom).paddingRight
            : 'calc(10px + var(--sb-inset, 0px))',
          paddingBottom: 2,
          paddingLeft: geom.isCard
            ? cardPaddingLeft
            : `calc(${8 + depth * 10}px + var(--sb-inset, 0px))`,
          // Translucent in card modes so a selected branch keeps the sidebar's
          // glass — see CARD_FILL in ThreadRow.
          background: selected
            ? (geom.isCard ? CARD_FILL_SELECT : 'var(--term-accent-f)')
            : (focused || menuOpen)
              ? (geom.isCard ? CARD_FILL : 'var(--term-alt)')
              : undefined,
          ...(geom.isCard
            ? { borderRadius: 'var(--sb-radius, 0px)' }
            : {
                borderLeft: selected
                  ? '2px solid var(--term-accent)'
                  : focused ? '2px solid var(--term-accent)'
                  : '2px solid transparent',
              }),
          // Match ThreadRow: focus changes the fill, unread changes the title.
          color: unread ? 'var(--term-fg)' : 'var(--term-mid)',
          fontWeight: unreadMark !== 'none' ? UNREAD_TITLE_WEIGHT : 400,
          fontSize: 'var(--sb-fs, var(--fs-xl))',
          fontFamily: 'var(--ui-font)',
        }}
      >
        {entrance && !reduced && !washed && (
          // The new row's accent wash: 14% over whatever fill the row has, fading out.
          <motion.span
            aria-hidden
            initial={{ opacity: 1 }}
            animate={{ opacity: 0 }}
            transition={{ duration: DUR.slow, delay: BRANCH_WASH_DWELL, ease: 'easeOut' }}
            onAnimationComplete={() => setWashed(true)}
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: 'inherit',
              background: 'color-mix(in srgb, var(--term-accent) 14%, transparent)',
              pointerEvents: 'none',
            }}
          />
        )}
        {geom.chevronLeading && (
          <Chevron
            expanded={expanded}
            visible={hasChildren}
            onClick={(e) => {
              if (!hasChildren) return;
              e.stopPropagation();
              onToggle(node.nodeId);
            }}
          />
        )}
        {/* Classic: the dot in the gutter before the chevron. In card modes the
            rail says unread. */}
        {!geom.isCard && <UnreadDot mark={unreadMark} left={`calc(${1 + depth * 10}px + var(--sb-inset, 0px))`} />}
        {agentRun && <AgentFace seed={agentRun} size={18} />}
        {renaming ? (
          <InlineRenameInput
            ref={renameRef}
            value={title}
            onCommit={(name) => onRenameNode?.(node.nodeId, name)}
            onEnd={() => onRenameEnd?.()}
            style={{
              flex: 1,
              minWidth: 0,
              padding: '1px 4px',
              fontSize: 'var(--fs-xl)',
              fontFamily: 'var(--ui-font)',
              // Matches the row title so entering rename doesn't change weight.
              fontWeight: 400,
              background: 'var(--term-surface)',
              border: '1px solid var(--term-accent)',
              borderRadius: 'var(--ui-radius-sm)',
              color: 'var(--term-fg)',
              outline: 'none',
            }}
          />
        ) : (
          <span
            className="sb-row-title"
            data-kebab-cleared={paddingClearsKebab || hasChildren || undefined}
            style={{
              flex: 1,
              // Card modes only: lets the title shrink past its content so the
              // trailing marks/caret can't push the row wider. Classic is left
              // exactly as it was.
              ...(geom.isCard ? { minWidth: 0 } : {}),
              overflow: 'hidden',
              whiteSpace: 'nowrap',
              ...(provisional ? PROVISIONAL_LABEL_STYLE : {}),
              maskImage: `linear-gradient(to right, black calc(100% - ${geom.isCard ? 26 : 14}px), transparent)`,
              WebkitMaskImage: `linear-gradient(to right, black calc(100% - ${geom.isCard ? 26 : 14}px), transparent)`,
            }}
            data-provisional={provisional || undefined}
          >
            <LabelSwap k={durable ? 'durable' : 'provisional'} layerStyle={provisional ? PROVISIONAL_LABEL_STYLE : undefined}>{title}</LabelSwap>
          </span>
        )}
        {/* The star follows the title, as a thread row's does (PinMark). */}
        {geom.isCard && !!pinnedAt && <PinMark yields={!hasChildren && !paddingClearsKebab} />}
        <RowAttentionChip attention={attention} yields={!(geom.isCard && hasChildren) && !paddingClearsKebab} />
        {/* After the title, so it can't push the title off its indent; see PinMark. */}
        {!geom.isCard && !!pinnedAt && <PinMark />}
        {geom.isCard && hasChildren && (
          <CardCaret expanded={expanded} geom={geom} onToggle={() => onToggle(node.nodeId)} innerState={innerState} />
        )}
        {prefs.showSidebarTimestamps && nodeUpdatedAt > 0 && (
          <span style={{ color: 'var(--term-muted)', fontSize: 'var(--sb-ts-fs, var(--fs-sm))', flexShrink: 0 }}>
            {relativeTime(nodeUpdatedAt)}
          </span>
        )}
        {selected && (
          <CheckIcon size="sm" style={{ color: 'var(--term-accent)', flexShrink: 0 }} />
        )}
        <RowKebab
          open={menuOpen}
          onOpen={(p) => openMenuAt(p.x, p.y)}
          ariaLabel={`Actions for ${title}`}
        />
        {/* A new row's rail draws down from the top once it has room to. */}
        <SidebarOpenRail
          state={openState}
          isCard={geom.isCard}
          pulseOnce={newPanePulse}
          drawIn={!!entrance?.rail && !washed}
          unread={geom.isCard ? unreadMark : 'none'}
          waiting={attention === 'waiting'}
        />
      </Row>
      </GrowIn>
      {hasChildren && expanded &&
        node.children.map((child) => (
          <BranchRow
            key={child.nodeId}
            node={child}
            depth={depth + 1}
            expanded={isExpanded(child.nodeId)}
            isFocused={isFocused}
            isSelected={isSelected}
            isExpanded={isExpanded}
            isMenuTarget={isMenuTarget}
            onToggle={onToggle}
            onSelect={onSelect}
            onZoom={onZoom}
            onContextMenu={onContextMenu}
            openState={getOpenState(child.nodeId)}
            getOpenState={getOpenState}
            renamingNodeId={renamingNodeId}
            onRenameNode={onRenameNode}
            onRenameEnd={onRenameEnd}
          />
        ))}
    </>
  );
}
