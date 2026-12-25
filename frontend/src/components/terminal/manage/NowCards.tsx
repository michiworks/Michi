import React from 'react';
import { byWaitStart, pendingWaitsOf } from '../../../state/askUserSelectors';
import { useOptionalStructuralSelector } from '../../../state/chatStore';
import type { ChatNodeState, Project } from '../../../state/chatTypes';
import { isVisibleConversationNode } from '../../../state/conversationVisibility';
import { descendants } from '../../../state/tree';
import { formatMichiAge } from '../content/michiFormat';
import { MoreIcon } from '../icons';
import { LiveState } from '../pages/LiveState';
import { permissionTool, waitLine } from '../permissionCopy';
import type { ThreadGroup } from './derive';
import type { ThreadLiveState } from './useLiveThreads';
import './manage.css';

/** What a waiting thread waits for, in the wait's own words, as its sidebar row says it (ThreadRow). */
function useWaitWords(rootNodeId: string, edges: Project['edges'], waiting: boolean): string {
  return useOptionalStructuralSelector(React.useCallback((nodes: Record<string, ChatNodeState>) => {
    if (!waiting) return '';
    const below = descendants(rootNodeId, edges, (id) => !nodes[id]?.deletedAt && isVisibleConversationNode(nodes[id]));
    const wait = [rootNodeId, ...below].flatMap((id) => pendingWaitsOf(id, nodes[id])).sort(byWaitStart)[0];
    return wait ? waitLine(wait, permissionTool(nodes[wait.nodeId]?.messages ?? [], wait.toolCallId)) : '';
  }, [rootNodeId, edges, waiting]));
}

/** A thread that runs or waits for the user right now. */
export function NowCard({ group, edges, state, line, menuOpen, onOpen, onMenu }: {
  group: ThreadGroup;
  edges: Project['edges'];
  state: ThreadLiveState;
  line: string | undefined;
  menuOpen: boolean;
  onOpen: () => void;
  onMenu?: (x: number, y: number) => void;
}) {
  const words = useWaitWords(group.nodeId, edges, state === 'waiting');
  const second = words || line;
  return (
    <li
      className="wm-now__card t-reveal-host"
      data-testid={`now-card-${group.treeId}`}
      data-context-target=""
      onContextMenu={(event) => { if (onMenu) { event.preventDefault(); onMenu(event.clientX, event.clientY); } }}
    >
      <div className="wm-now__top">
        <LiveState tone={state} />
        <span className="wm-row__end">
          <span className="wm-row__age">{formatMichiAge(group.lastActiveAt)}</span>
          {onMenu && (
            <button
              type="button"
              className="t-icon-btn t-reveal wm-row__more"
              aria-label="More actions"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                onMenu(box.right, box.bottom);
              }}
            >
              <MoreIcon aria-hidden="true" />
            </button>
          )}
        </span>
      </div>
      <button type="button" className="wm-row__open wm-now__title" title={group.title} onClick={onOpen}>{group.title}</button>
      {/* Its line's place is kept, so a line that arrives moves nothing. */}
      <div className="wm-now__line">{second && <span className="wm-line-in">{second}</span>}</div>
    </li>
  );
}
