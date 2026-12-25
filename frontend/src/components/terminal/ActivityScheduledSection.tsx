import React, { useCallback, useMemo } from 'react';
import { useStructuralSelector } from '../../state/chatStore';
import type { ChatNodeState, Project, ProjectEdge, Tree } from '../../state/chatTypes';
import type { JobRowJob } from '../../state/conversationOrigin';
import { isSidebarConversationNode } from '../../state/conversationVisibility';
import { useUnreadSelector } from '../../state/nodeStatusHooks';
import { useWaitingOnYouNodeIds } from '../../state/attention/waitingNodes';
import { cachedBranchChildrenOf } from '../../state/branchChildrenCache';
import {
  isNodeUnread,
  maxAttention,
  nodeAttention,
  subtreeAttention,
  treeHasUnread,
  treeHasUnreadAmong,
  type OpenState,
  type RowAttention,
} from '../../state/sidebarSelectors';
import { useScheduledJobs } from './scheduled/useScheduledJobs';
import { Row } from './primitives';
import { ClockIcon } from './icons';
import { UnreadDot, UNREAD_TITLE_WEIGHT, type UnreadMark } from './UnreadDot';
import { SidebarOpenRail } from './RailAfterglow';
import { RowAttentionChip, attentionLabel } from './RowAttentionChip';
import { sameRowFields } from './ThreadRow';
import { CARD_FILL, conversationRowBlock, rowPadding, type RowGeom } from './sidebarRowStyle';
import { formatMichiAge } from './content/michiFormat';
import { rowLabel } from './sidebar/rowLabel';
import { rowKeyDown } from './sidebar/rowKeyboard';
import { isRowBodyDoubleClick } from './sidebar/rowDoubleClick';

/** One row of Recent's Scheduled section: a job, by its newest run. */
export interface ScheduledJobEntry {
  /** The job's renderer id (conversationOrigin's originJobKey). */
  jobId: string;
  tree: Tree;
  project: Project;
  /** The run is the person's too (claimedAt): the time buckets list it as well. */
  claimed: boolean;
  job: Exclude<JobRowJob, { kind: 'none' }>;
}

/** Keeps the shared job lists of these machines fresh while it is mounted (one snapshot and poll per machine). */
export function ScheduledJobsFeed({ remoteConnectionIds }: { remoteConnectionIds: readonly string[] }) {
  useScheduledJobs(remoteConnectionIds);
  return null;
}

const childrenOfTree = (entry: ScheduledJobEntry) => cachedBranchChildrenOf(entry.project.edges);
const aliveConversation = (nodes: Record<string, ChatNodeState>) => (id: string) => !nodes[id]?.deletedAt && isSidebarConversationNode(nodes[id]);

/**
 * What the folded header says, as a folded workspace row does (WorkspaceRow):
 * a job row unread (the `within` mark), a run waiting on you, else one whose
 * last turn failed, and the rail of the rows' open or running runs. Nothing
 * while open: the rows say it themselves.
 */
export function useScheduledHeaderSignals(
  entries: readonly ScheduledJobEntry[],
  open: boolean,
  focusedNodeId: string | null,
  getSubtreeOpenState: (rootId: string, edges: readonly ProjectEdge[]) => OpenState,
): { unread: UnreadMark; attention: RowAttention; openState: OpenState } {
  const unreadSelector = useCallback(
    (nodes: Record<string, ChatNodeState>, candidates: ReadonlySet<string> | null) =>
      !open && entries.some((entry) => treeHasUnreadAmong(entry.tree, entry.project.edges, nodes, focusedNodeId, candidates, childrenOfTree(entry))),
    [entries, open, focusedNodeId],
  );
  const unread = useUnreadSelector(unreadSelector);
  const questions = useWaitingOnYouNodeIds();
  const attentionSelector = useCallback(
    (nodes: Record<string, ChatNodeState>): RowAttention => {
      if (open) return 'none';
      const now = Date.now();
      const perNode = (id: string) => nodeAttention(id, nodes[id], focusedNodeId, now, questions);
      let best: RowAttention = 'none';
      for (const entry of entries) {
        best = maxAttention(best, subtreeAttention(entry.tree.rootNodeId, entry.project.edges, aliveConversation(nodes), perNode, childrenOfTree(entry)));
        if (best === 'waiting') break;
      }
      return best;
    },
    [entries, open, focusedNodeId, questions],
  );
  const attention = useStructuralSelector(attentionSelector);
  const openState = open
    ? 'none'
    : entries.reduce<OpenState>((acc, entry) => {
        if (acc === 'streaming') return acc;
        const sub = getSubtreeOpenState(entry.tree.rootNodeId, entry.project.edges);
        return sub === 'none' ? acc : sub;
      }, 'none');
  return { unread: unread ? 'within' : 'none', attention, openState };
}

const NO_JOBS: ReadonlySet<string> = new Set();
const idsOf = (entries: readonly ScheduledJobEntry[]) => entries.map((entry) => entry.jobId).join('\n');

/**
 * The open section's job rows "Show more" never hides, as Recent never caps
 * its Unread and Now buckets: a row whose run is unread, waits on you or
 * runs. Read only while the section is open; the folded header says the same
 * through useScheduledHeaderSignals.
 */
export function useScheduledRowsExempt(
  entries: readonly ScheduledJobEntry[],
  open: boolean,
  focusedNodeId: string | null,
  getSubtreeOpenState: (rootId: string, edges: readonly ProjectEdge[]) => OpenState,
): ReadonlySet<string> {
  const unreadSelector = useCallback(
    (nodes: Record<string, ChatNodeState>, candidates: ReadonlySet<string> | null) => !open ? ''
      : idsOf(entries.filter((entry) => treeHasUnreadAmong(entry.tree, entry.project.edges, nodes, focusedNodeId, candidates, childrenOfTree(entry)))),
    [entries, open, focusedNodeId],
  );
  const unread = useUnreadSelector(unreadSelector);
  const questions = useWaitingOnYouNodeIds();
  const waitingSelector = useCallback(
    (nodes: Record<string, ChatNodeState>) => {
      if (!open) return '';
      const now = Date.now();
      const perNode = (id: string) => nodeAttention(id, nodes[id], focusedNodeId, now, questions);
      return idsOf(entries.filter((entry) =>
        subtreeAttention(entry.tree.rootNodeId, entry.project.edges, aliveConversation(nodes), perNode, childrenOfTree(entry)) === 'waiting'));
    },
    [entries, open, focusedNodeId, questions],
  );
  const waiting = useStructuralSelector(waitingSelector);
  const running = !open ? '' : idsOf(entries.filter((entry) => getSubtreeOpenState(entry.tree.rootNodeId, entry.project.edges) === 'streaming'));
  return useMemo(() => {
    const ids = [unread, waiting, running].flatMap((list) => (list ? list.split('\n') : []));
    return ids.length === 0 ? NO_JOBS : new Set(ids);
  }, [unread, waiting, running]);
}

/**
 * `› Scheduled` (the desktop's reads `Scheduled ›`): the section's header, a
 * bucket label that is a button. The whole row opens and closes it (a click,
 * Enter or Space), its › turned a quarter while open, as Earlier · N does in
 * By workspace. No count.
 */
export function ScheduledSectionHeader({ open, onToggle, geom, signals }: {
  open: boolean;
  onToggle: () => void;
  geom: RowGeom;
  signals: { unread: UnreadMark; attention: RowAttention; openState: OpenState };
}) {
  return (
    <Row
      role="button"
      tabIndex={0}
      aria-expanded={open}
      aria-label={attentionLabel(['Scheduled'], signals.attention)}
      data-scheduled-header=""
      className="t-row-focus"
      onClick={onToggle}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        onToggle();
      }}
      style={{
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        // The bucket labels' size, colour and spine (ActivityView), with the
        // label's lead-in above it moved into the row so all of it is the hit area.
        fontSize: geom.isCard ? 'var(--sb-ts-fs, var(--fs-md))' : 'var(--fs-sm)',
        fontWeight: 400,
        fontFamily: 'var(--ui-font)',
        color: 'var(--term-muted)',
        userSelect: 'none',
        // A Row: its box bleeds as the thread rows' do (rowPadding).
        ...(geom.isCard
          ? { padding: `4px ${rowPadding(geom).paddingRight} 6px ${rowPadding(geom).paddingLeft}` }
          : {
              // A Row reaches the sidebar edge (index.css): its padding brings the text back to the labels'.
              padding: 'var(--sb-row-py, 5px) calc(10px + var(--sb-inset, 0px)) var(--sb-row-py, 4px) calc(4px + var(--sb-inset, 0px))',
              borderLeft: '2px solid transparent',
            }),
      }}
    >
      {/* The word starts on the spine and the › follows it. */}
      <span>Scheduled</span>
      <span aria-hidden="true" className="sidebar-earlier__chevron" data-open={open || undefined}>›</span>
      {!geom.isCard && <UnreadDot mark={signals.unread} inline />}
      <span style={{ flex: 1 }} />
      <RowAttentionChip attention={signals.attention} />
      <SidebarOpenRail
        state={signals.openState}
        isCard={geom.isCard}
        unread={geom.isCard ? signals.unread : 'none'}
        waiting={signals.attention === 'waiting'}
      />
    </Row>
  );
}

/**
 * One job of the Scheduled section: its name after a clock, the time of its
 * newest run, and that run's own unread, running and attention signals, as a
 * collapsed thread row shows its subtree's. Flush with the thread rows; no
 * workspace line. A paused job's row is dimmed. Opening it opens the run.
 */
export function ScheduledJobRow({ entry, geom, focusedNodeId, isActive, openState, onOpen, onZoom }: {
  entry: ScheduledJobEntry;
  geom: RowGeom;
  focusedNodeId: string | null;
  /** The row is the current conversation's. */
  isActive: boolean;
  openState: OpenState;
  onOpen: () => void;
  onZoom: () => void;
}) {
  const { tree, project, job, claimed } = entry;
  const rootNodeId = tree.rootNodeId;
  const edges = project.edges;
  const treeName = tree.name;
  const questions = useWaitingOnYouNodeIds();
  const selector = useCallback((nodes: Record<string, ChatNodeState>) => {
    const root = nodes[rootNodeId];
    const childrenOf = cachedBranchChildrenOf(edges);
    const now = Date.now();
    return {
      // An unknown job is named by its newest run.
      fallback: rowLabel(treeName, root).text,
      ownUnread: !!root && isSidebarConversationNode(root) && isNodeUnread(root, focusedNodeId),
      treeUnread: treeHasUnread({ rootNodeId }, edges, nodes, focusedNodeId, childrenOf),
      attention: subtreeAttention(rootNodeId, edges, aliveConversation(nodes), (id) => nodeAttention(id, nodes[id], focusedNodeId, now, questions), childrenOf),
    };
  }, [rootNodeId, edges, treeName, focusedNodeId, questions]);
  const { fallback, ownUnread, treeUnread, attention } = useStructuralSelector(selector, sameRowFields);
  const label = job.kind === 'job' ? job.name : fallback;
  const paused = job.kind === 'job' && job.paused;
  const unreadMark: UnreadMark = ownUnread ? 'self' : treeUnread ? 'within' : 'none';
  const padding = rowPadding(geom);
  const dim = paused && !isActive;
  return (
    <Row
      // The reveal scrolls to a thread's row: the run's own row when the time buckets list it too.
      data-sidebar-row={claimed ? undefined : rootNodeId}
      data-scheduled-job={entry.jobId}
      data-paused={paused || undefined}
      role="button"
      tabIndex={0}
      className="t-row-focus"
      aria-label={attentionLabel([label, paused && 'paused'], attention)}
      aria-current={isActive ? 'true' : undefined}
      active={isActive}
      onClick={() => onOpen()}
      onDoubleClick={(event) => { if (isRowBodyDoubleClick(event)) onZoom(); }}
      onKeyDown={(event) => rowKeyDown(event, { activate: onOpen })}
      style={{
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        // Classic: the clock stands where a thread row's chevron does, so the
        // names share the thread titles' edge.
        gap: geom.isCard ? 6 : 5,
        ...(geom.isCard
          ? {
              // A thread row's (ThreadRow); the margin only where sidebar.css gives one.
              ...conversationRowBlock(!claimed),
              paddingLeft: padding.paddingLeft,
              paddingRight: padding.paddingRight,
            }
          : {
              padding: 'var(--sb-row-py, 4px) calc(10px + var(--sb-inset, 0px)) var(--sb-row-py, 4px) calc(8px + var(--sb-inset, 0px))',
              borderLeft: isActive ? '2px solid var(--term-accent)' : '2px solid transparent',
            }),
        background: isActive ? (geom.isCard ? CARD_FILL : 'var(--term-alt)') : 'transparent',
        color: ownUnread ? 'var(--term-fg)' : paused ? 'var(--term-muted)' : 'var(--term-mid)',
        fontWeight: ownUnread ? UNREAD_TITLE_WEIGHT : 400,
        fontSize: 'var(--sb-fs, var(--fs-xl))',
        fontFamily: 'var(--ui-font)',
      }}
    >
      {!geom.isCard && <UnreadDot mark={unreadMark} left="calc(1px + var(--sb-inset, 0px))" />}
      <span
        aria-hidden
        style={{ width: 12, flexShrink: 0, display: 'inline-flex', justifyContent: 'center', color: 'var(--term-muted)', opacity: dim ? 0.6 : undefined }}
      >
        <ClockIcon size="sm" />
      </span>
      <span
        className="sb-row-title"
        style={{
          flex: 1,
          minWidth: 0,
          overflow: 'hidden',
          whiteSpace: 'nowrap',
          maskImage: `linear-gradient(to right, black calc(100% - ${geom.isCard ? 28 : 14}px), transparent)`,
          WebkitMaskImage: `linear-gradient(to right, black calc(100% - ${geom.isCard ? 28 : 14}px), transparent)`,
        }}
      >
        {label}
      </span>
      <RowAttentionChip attention={attention} />
      <span style={{ flexShrink: 0, color: 'var(--term-muted)', fontWeight: 400, fontSize: 'var(--sb-ts-fs, var(--fs-sm))', marginRight: 2 }}>
        {formatMichiAge(tree.lastActiveAt)}
      </span>
      <SidebarOpenRail
        state={openState}
        isCard={geom.isCard}
        unread={geom.isCard ? unreadMark : 'none'}
        waiting={attention === 'waiting'}
      />
    </Row>
  );
}
