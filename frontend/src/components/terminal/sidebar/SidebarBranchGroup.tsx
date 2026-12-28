import React, { useCallback, useEffect, useState } from 'react';
import BranchRow from '../BranchRow';
import { useStructuralSelector } from '../../../state/chatStore';
import { useWaitingOnYouNodeIds } from '../../../state/attention/waitingNodes';
import { orderSidebarChildren, sidebarChildPreview } from '../../../state/sidebarBranches';
import { navPageEvent } from '../../../state/appEvents';
import { branchBlockGap, sidebarRowGeom, spinePadding } from '../sidebarRowStyle';
import type { ChatNodeState } from '../../../state/chatTypes';
import type { TreeNode } from '../../../state/tree';

type BranchRowProps = React.ComponentProps<typeof BranchRow>;

/** Both lists share ordering, disclosure and the way into the tree's Map. */
export function SidebarBranchGroup({
  children,
  focusedNodeId,
  onOpenTree,
  ...rowProps
}: Omit<BranchRowProps, 'node' | 'depth' | 'expanded' | 'openState'> & {
  children: readonly TreeNode[];
  focusedNodeId: string | null;
  onOpenTree: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const questions = useWaitingOnYouNodeIds();
  const { getOpenState } = rowProps;
  const selector = useCallback((nodes: Record<string, ChatNodeState>) => orderSidebarChildren(children, {
    nodes, focusedNodeId, questions, getOpenState,
  }), [children, focusedNodeId, questions, getOpenState]);
  const ordered = useStructuralSelector(selector, (a, b) => a.length === b.length && a.every((node, i) => node === b[i]));
  const visible = sidebarChildPreview(ordered, showAll);
  // ⌘K and pane focus can target any descendant, including one beyond the cap.
  useEffect(() => {
    if (!focusedNodeId || showAll) return;
    const containsFocus = (node: TreeNode): boolean => node.nodeId === focusedNodeId || node.children.some(containsFocus);
    if (ordered.slice(visible.length).some(containsFocus)) setShowAll(true);
  }, [focusedNodeId, showAll, ordered, visible.length]);
  const hidden = ordered.length - visible.length;
  const geom = sidebarRowGeom();
  return (
    <div className="sb-branch-group" style={{ marginTop: branchBlockGap(geom) }}>
      {visible.map((child) => (
        <BranchRow key={child.nodeId} {...rowProps} node={child} depth={1}
          expanded={rowProps.isExpanded(child.nodeId)} openState={getOpenState(child.nodeId)} />
      ))}
      {hidden > 0 && (
        <div className="sb-branch-more" style={{ paddingLeft: spinePadding(geom, geom.titleX + geom.branchStep) }}>
          <button type="button" aria-expanded={false} onClick={() => setShowAll(true)}>Show {hidden} more</button>
          <span aria-hidden>·</span>
          <button type="button" onClick={() => {
            onOpenTree();
            navPageEvent.dispatch({ page: 'map' });
          }}>Open in Map</button>
        </div>
      )}
    </div>
  );
}
