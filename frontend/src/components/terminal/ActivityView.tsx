import { useSidebarRowMotion } from './sidebar/sidebarRowMotion';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, type Transition } from 'motion/react';
import { useChatPanes, useChatProjects, useChatActions, useChatNodesSnapshot, useStructuralSnapshot } from '../../state/chatStore';
import { useResortMotion } from '../../motion/resort';
import type { Project, Tree, ProjectEdge, ChatNodeState } from '../../state/chatTypes';
import { buildTree, findTreeIdForNode } from '../../state/tree';
import { cachedBranchChildrenOf } from '../../state/branchChildrenCache';
import ThreadRow from './ThreadRow';
import { SidebarBranchGroup } from './sidebar/SidebarBranchGroup';
import ContextMenu, { menuOpenKey } from '../ContextMenu';
import { sidebarRowGeom, spinePadding } from './sidebarRowStyle';
import { flattenBranchIds, useSidebarTreeController, type ThreadRowClick } from './sidebar/useSidebarTreeController';
import {
  nodeOpenState,
  subtreeOpenState,
  orderPinnedFirst,
  showsFocusedBranch,
  treeHasUnreadAmong,
  type NodePinnedAt,
  type OpenState,
} from '../../state/sidebarSelectors';
import { useProjectNodeStatuses, useUnreadCandidates } from '../../state/nodeStatusHooks';
import { useRunningWorkNodeIds } from '../../state/runningWork';
import { useWaitingOnYouNodeIds } from '../../state/attention/waitingNodes';
import {
  ACTIVITY_PAGE_SIZE,
  ACTIVITY_PREVIEW_LIMIT,
  SCHEDULED_PAGE_SIZE,
  SCHEDULED_PREVIEW_LIMIT,
  capRows,
  limitShowing,
  truncateActivityBuckets,
} from './activityTruncation';
import { withoutSystemWorkspaces } from '../../state/assistant/systemWorkspace';
import { moveTargetsFor, type MoveTargetWorkspace } from '../../state/moveTargets';
import { isSidebarConversationNode, isSidebarListedThread } from '../../state/conversationVisibility';
import { jobRowJob, newestJobRuns, recentKindOf } from '../../state/conversationOrigin';
import { remoteConnectionIdsOf } from '../../config/backendConnections';
import { useScheduledJobsSnapshot } from './scheduled/useScheduledJobs';
import {
  ScheduledJobRow,
  ScheduledJobsFeed,
  ScheduledSectionHeader,
  useScheduledHeaderSignals,
  useScheduledRowsExempt,
  type ScheduledJobEntry,
} from './ActivityScheduledSection';
import { SidebarScroller } from './SidebarScroller';

// ── Time bucket helpers ────────────────────────────────────────────────────

type TimeBucket = 'unread' | 'now' | 'today' | 'yesterday' | 'earlier';

function getTimeBucket(lastActiveAt: number, isRunning: boolean, isUnread: boolean): TimeBucket {
  if (isRunning) return 'now';
  if (isUnread) return 'unread';
  const now = Date.now();
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  if (lastActiveAt >= today.getTime()) return 'today';
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (lastActiveAt >= yesterday.getTime()) return 'yesterday';
  return 'earlier';
}

// Finished but unseen work sits above what is still running; everything the
// user has read follows by recency.
const BUCKET_ORDER: TimeBucket[] = ['unread', 'now', 'today', 'yesterday', 'earlier'];
/** The list top to bottom: the Scheduled section sits after Unread, before Now and Today. */
const LIST_ORDER: ReadonlyArray<TimeBucket | 'scheduled'> = ['unread', 'scheduled', 'now', 'today', 'yesterday', 'earlier'];
const BUCKET_LABELS: Record<TimeBucket, string> = {
  unread: 'Unread',
  now: 'Now',
  today: 'Today',
  yesterday: 'Yesterday',
  earlier: 'Earlier',
};
// Unread trees wait on the user to read them, running trees (a turn streams,
// or a workflow it launched still runs) on the agent; neither counts toward
// the preview cap or is ever hidden behind "Show more".
const CAP_EXEMPT_BUCKETS: ReadonlySet<TimeBucket> = new Set<TimeBucket>(['unread', 'now']);

// ── Data derivation ────────────────────────────────────────────────────────

interface ActivityTree {
  tree: Tree;
  project: Project;
  isRunning: boolean;
  bucket: TimeBucket;
}

const NO_RUNNING_WORK: ReadonlySet<string> = new Set();
/** The list's preview cap for the life of the page; see visibleLimit below. */
let rememberedVisibleLimit = ACTIVITY_PREVIEW_LIMIT;

/**
 * A node of the tree streams a turn, or runs work its turn left running
 * (`workRunning`: nodes with an open workflow run or a running background
 * subagent). A turn whose visible answer is complete runs until its `done`:
 * the node reads idle meanwhile, but the completion that makes it unread
 * lands only with `done`, so leaving Now earlier would drop the thread to
 * the read buckets before Unread takes it.
 */
function hasRunningNode(
  tree: Tree,
  childrenOf: ReadonlyMap<string, readonly string[]>,
  nodes: Record<string, ChatNodeState>,
  workRunning: ReadonlySet<string>,
): boolean {
  const stack = [tree.rootNodeId];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const n = nodes[id];
    if (n?.status === 'streaming') return true;
    if (n && !n.deletedAt && (workRunning.has(id) || n.backgroundTurnAssistantId !== undefined)) return true;
    for (const child of childrenOf.get(id) ?? []) stack.push(child);
  }
  return false;
}

/** A job's newest run, for the Scheduled section (its job's name and state come from the job lists). */
export interface ActivityJobRun {
  /** The job's renderer id (originJobKey). */
  jobId: string;
  tree: Tree;
  project: Project;
  /** The person claimed the run: the time buckets list it too. */
  claimed: boolean;
}

export interface ActivityData {
  /** The time buckets' threads: the person's own (recentKindOf 'yours'), in list order. */
  trees: ActivityTree[];
  /** The Scheduled section: each job's newest run, the most recently active first. */
  jobs: ActivityJobRun[];
}

/**
 * Recent's lists (conversationOrigin.ts): the person's threads, claimed ones
 * included, in time buckets; each scheduled job's newest run, claimed or not,
 * for the Scheduled section; Michi's own unclaimed work in neither.
 */
export function deriveActivityData(
  projects: readonly Project[],
  nodes: Record<string, ChatNodeState>,
  workRunning: ReadonlySet<string> = NO_RUNNING_WORK,
  focusedNodeId: string | null = null,
  /** The opened unread thread ChatProvider keeps in place while it is read. */
  heldUnreadTreeId: string | null = null,
  /** The node status index's unread candidates: a thread reaching none of them is read without a walk (null: walk each). */
  unreadCandidates: ReadonlySet<string> | null = null,
): ActivityData {
  const items: ActivityTree[] = [];
  for (const project of projects) {
    if (project.deletedAt || project.archivedAt) continue;
    const childrenOf = cachedBranchChildrenOf(project.edges);
    for (const tree of project.trees) {
      if (!isSidebarListedThread(tree, nodes[tree.rootNodeId]) || recentKindOf(nodes[tree.rootNodeId]) !== 'yours') continue;
      const running = hasRunningNode(tree, childrenOf, nodes, workRunning);
      const held = tree.id === heldUnreadTreeId;
      const unread = !running && (held || treeHasUnreadAmong(tree, project.edges, nodes, focusedNodeId, unreadCandidates, childrenOf));
      const bucket = getTimeBucket(tree.lastActiveAt, running, unread);
      items.push({ tree, project, isRunning: running, bucket });
    }
  }
  items.sort((a, b) => {
    const ai = BUCKET_ORDER.indexOf(a.bucket);
    const bi = BUCKET_ORDER.indexOf(b.bucket);
    if (ai !== bi) return ai - bi;
    return b.tree.lastActiveAt - a.tree.lastActiveAt;
  });
  const jobs = [...newestJobRuns(projects, nodes).values()]
    .sort((a, b) => b.tree.lastActiveAt - a.tree.lastActiveAt || (a.jobId < b.jobId ? -1 : a.jobId > b.jobId ? 1 : 0))
    .map((run): ActivityJobRun => ({ ...run, claimed: recentKindOf(nodes[run.tree.rootNodeId]) === 'yours' }));
  return { trees: items, jobs };
}

// ── Component ──────────────────────────────────────────────────────────────

export default function ActivityView({
  onActivate,
  chatViewActive = true,
  phoneDrawer = false,
}: {
  onActivate?: () => void;
  /** False on Home and other pages: no row reads as the one on screen. */
  chatViewActive?: boolean;
  /** The list is the phone drawer's, which lists no branches (ST-36). */
  phoneDrawer?: boolean;
}) {
  const { projects: allProjects, activeProjectId, focusedNodeId, heldUnreadTreeId } = useChatProjects();
  // The assistant's system workspace has no place in the activity list.
  const projects = useMemo(() => withoutSystemWorkspaces(allProjects), [allProjects]);
  const { openPanes, focusedPane } = useChatPanes();
  const {
    archiveTree,
    unarchiveTree,
    pinTree,
    unpinTree,
    renameTree,
    deleteTree,
    moveTreeToWorkspace,
    renameNode,
  } = useChatActions();
  const nodes = useChatNodesSnapshot();
  // deriveActivityData reads structural fields only (status, deletion,
  // visibility, completion facts, backgroundTurnAssistantId, projectId), so a
  // render re-derives the list only after a structural change, not because
  // streamed tokens replaced the nodes map.
  const structuralNodes = useStructuralSnapshot(nodes);
  // Every closure here reads the maps through a ref, as WorkspaceTree's do:
  // one that captured a map would keep it and the messages then loaded.
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const structuralNodesRef = useRef(structuralNodes);
  structuralNodesRef.current = structuralNodes;
  // Conversations whose workflow or background agents still run after their turn ended.
  const workRunning = useRunningWorkNodeIds();
  const questions = useWaitingOnYouNodeIds();
  const geom = sidebarRowGeom();

  // Threads that can reach no unread candidate skip their unread walk.
  const unreadCandidates = useUnreadCandidates();
  const activityData = useMemo(
    () => deriveActivityData(projects, structuralNodesRef.current, workRunning, focusedNodeId, heldUnreadTreeId, unreadCandidates?.candidates ?? null),
    // structuralNodes, here and below: listed for what its ref reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projects, structuralNodes, workRunning, focusedNodeId, heldUnreadTreeId, unreadCandidates],
  );
  const activityItems = activityData.trees;
  const jobRuns = activityData.jobs;

  // ── Scheduled: one row per job that shows its runs here ──
  // The job lists are read (and polled) only while a job has a run listed.
  const jobMachines = useMemo(() => remoteConnectionIdsOf(jobRuns.map((run) => run.project)), [jobRuns]);
  const { machines } = useScheduledJobsSnapshot();
  const jobEntries = useMemo(() => jobRuns.flatMap((run): ScheduledJobEntry[] => {
    const job = jobRowJob(run.jobId, machines);
    return job.kind === 'none' ? [] : [{ ...run, job }];
  }), [jobRuns, machines]);
  // Folded on every mount; only the header's own click or key opens it.
  const [scheduledOpen, setScheduledOpen] = useState(false);
  // Its job rows open at SCHEDULED_PREVIEW_LIMIT, with "Show N more" for the
  // rest; each open or fold starts over, as a workspace's threads do.
  const [scheduledLimit, setScheduledLimit] = useState(SCHEDULED_PREVIEW_LIMIT);
  const toggleScheduled = useCallback(() => {
    setScheduledOpen((open) => !open);
    setScheduledLimit(SCHEDULED_PREVIEW_LIMIT);
  }, []);

  const bucketGroups = useMemo(() => {
    const groups = new Map<TimeBucket, ActivityTree[]>();
    for (const item of activityItems) {
      const arr = groups.get(item.bucket) ?? [];
      arr.push(item);
      groups.set(item.bucket, arr);
    }
    return groups;
  }, [activityItems]);

  // Preview cap, grown by scrolling to the end. It outlives the list like its
  // scroll offset does (SidebarScroller's scrollKey): reopening the drawer at a
  // thread past the default cap needs that thread rendered.
  const [visibleLimit, setVisibleLimit] = useState(() => rememberedVisibleLimit);
  useEffect(() => { rememberedVisibleLimit = visibleLimit; }, [visibleLimit]);
  // A conversation opened from elsewhere must be rendered before the reveal
  // scroll. Its extra history lasts only while focused; scrolling alone grows
  // the remembered preview, so visiting an old chat cannot leave thousands of rows mounted.
  const focusedLimit = useMemo(() => {
    const projectId = focusedPane ? structuralNodesRef.current[focusedPane]?.projectId : undefined;
    const project = projectId ? projects.find((p) => p.id === projectId) : undefined;
    const treeId = focusedPane && project ? findTreeIdForNode(focusedPane, project) : null;
    return treeId
      ? limitShowing(bucketGroups, BUCKET_ORDER, CAP_EXEMPT_BUCKETS, (item) => item.tree.id === treeId)
      : 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedPane, structuralNodes, projects, bucketGroups]);
  const renderedLimit = Math.max(visibleLimit, focusedLimit);
  const { visible: visibleBuckets, hidden: hiddenCount } = useMemo(
    () => truncateActivityBuckets(bucketGroups, BUCKET_ORDER, renderedLimit, CAP_EXEMPT_BUCKETS),
    [bucketGroups, renderedLimit],
  );
  // ⇧+click range selection walks the thread rows on screen, across workspaces.
  const shownTreeIds = useMemo(
    () => BUCKET_ORDER.flatMap((bucket) => visibleBuckets.get(bucket) ?? []).map((item) => item.tree.id),
    [visibleBuckets],
  );


  // Rows for what the Conversations sidebar lists (WorkspaceTree's isNodeAlive).
  const isAlive = useCallback(
    (id: string) => {
      const node = nodesRef.current[id];
      return !node?.deletedAt && isSidebarConversationNode(node);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nodes],
  );
  const nodePinnedAt = useCallback<NodePinnedAt>(
    (id) => nodesRef.current[id]?.pinnedAt,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nodes],
  );

  // ⇧+click range selection walks a project's branches in the order this
  // list shows its threads.
  const branchIdsForProject = useCallback(
    (project: Project) =>
      flattenBranchIds(
        activityItems.filter((item) => item.project.id === project.id).map((item) => item.tree),
        project.edges,
        isAlive,
        nodePinnedAt,
        {
          nodes: nodesRef.current, focusedNodeId, questions,
          getOpenState: (id) => nodesRef.current[id]?.status === 'streaming' || workRunning.has(id) ? 'streaming' : 'none',
        },
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activityItems, isAlive, nodePinnedAt, nodes, focusedNodeId, questions, workRunning],
  );
  const {
    isThreadOpen,
    isBranchOpen,
    toggleThread,
    toggleBranch,
    openThreadRoot,
    clickThreadRow,
    selectBranch,
    zoomRow,
    isBranchSelected,
    menu,
    menuSections,
    openBranchMenu,
    closeMenu,
    isBranchMenuTarget,
    renamingNodeId,
    endRename,
  } = useSidebarTreeController({ onActivate, branchIdsForProject, phoneDrawer, chatViewActive });

  // ── Node status for open-state bars ──
  const allChatIds = useMemo(
    () => projects.flatMap((p) => p.chatIds),
    [projects],
  );
  const nodeStatuses = useProjectNodeStatuses(allChatIds);

  const getNodeOpenState = useCallback(
    (id: string): OpenState =>
      nodeOpenState(id, openPanes, focusedPane, nodeStatuses[id] ?? 'idle', workRunning.has(id)),
    [openPanes, focusedPane, nodeStatuses, workRunning],
  );

  const getSubtreeOpenState = useCallback(
    (rootId: string, edges: readonly ProjectEdge[]): OpenState =>
      subtreeOpenState(rootId, edges, isAlive, getNodeOpenState, cachedBranchChildrenOf(edges)),
    [isAlive, getNodeOpenState],
  );

  // ── Other live workspaces for the "Move to workspace" menu ──
  const moveTargetsOf = useCallback((projectId: string) => moveTargetsFor(projects, projectId), [projects]);

  const scheduledSignals = useScheduledHeaderSignals(jobEntries, scheduledOpen, focusedNodeId, getSubtreeOpenState);
  const scheduledExempt = useScheduledRowsExempt(jobEntries, scheduledOpen, focusedNodeId, getSubtreeOpenState);
  const isActiveJob = useCallback(
    (entry: ScheduledJobEntry) => chatViewActive && entry.project.id === activeProjectId && entry.tree.id === entry.project.activeTreeId,
    [chatViewActive, activeProjectId],
  );
  const { shown: shownJobs, hidden: hiddenJobs } = useMemo(
    () => (scheduledOpen
      ? capRows(jobEntries, scheduledLimit, (entry) => scheduledExempt.has(entry.jobId), isActiveJob)
      : { shown: [], hidden: 0 }),
    [scheduledOpen, jobEntries, scheduledLimit, scheduledExempt, isActiveJob],
  );

  // The visible order, the only thing whose change lets rows glide: streaming
  // chunks re-render this list every frame without re-sorting it, and motion
  // measures rows only when their layoutDependency changes.
  const visibleOrder = useMemo(
    () => LIST_ORDER.map((part) => part === 'scheduled'
      ? `scheduled:${jobEntries.length === 0 ? '' : scheduledOpen ? `${shownJobs.map((entry) => entry.jobId).join(',')}+${hiddenJobs}` : 'folded'}`
      : `${part}:${(visibleBuckets.get(part) ?? []).map((item) => item.tree.id).join(',')}`).join('|'),
    [visibleBuckets, jobEntries, scheduledOpen, shownJobs, hiddenJobs],
  );
  // When the list re-sorts (a thread starts or stops streaming, or a send moves
  // it to the top), rows and bucket labels glide to their new places; under
  // the pointer they land at once (motion/resort.ts).
  const rowMotion = useSidebarRowMotion();
  const { dependency: resortDependency, transition: resortTransition, listProps: resortListProps } = useResortMotion(visibleOrder, rowMotion.relocating());

  const scheduledParts = (): React.ReactElement[] => {
    if (jobEntries.length === 0) return [];
    return [
      <motion.div
        key="scheduled:header"
        layout="position"
        layoutDependency={resortDependency}
        transition={resortTransition}
        style={{ marginTop: geom.isCard ? 13 : 8 }}
      >
        <ScheduledSectionHeader open={scheduledOpen} onToggle={toggleScheduled} geom={geom} signals={scheduledSignals} />
      </motion.div>,
      // Packed, one row against the next, as a workspace's threads are in By workspace.
      ...shownJobs.map((entry) => {
        const isActive = isActiveJob(entry);
        return (
          <motion.div
            key={`job:${entry.jobId}`}
            layout="position"
            layoutDependency={resortDependency}
            transition={resortTransition}
          >
            <ScheduledJobRow
              entry={entry}
              geom={geom}
              focusedNodeId={focusedNodeId}
              // A claimed run's own row in the time buckets is the one marked.
              isActive={isActive && !entry.claimed}
              openState={getSubtreeOpenState(entry.tree.rootNodeId, entry.project.edges)}
              onOpen={() => openThreadRoot(entry.tree, entry.project)}
              onZoom={() => zoomRow(entry.tree.rootNodeId)}
            />
          </motion.div>
        );
      }),
      ...(hiddenJobs === 0 ? [] : [
        <motion.div
          key="scheduled:more"
          layout="position"
          layoutDependency={resortDependency}
          transition={resortTransition}
        >
          <button
            type="button"
            className="sb-flush show-more-toggle"
            data-scheduled-more=""
            aria-expanded={scheduledLimit > SCHEDULED_PREVIEW_LIMIT}
            onClick={() => setScheduledLimit((limit) => limit + SCHEDULED_PAGE_SIZE)}
            // On the spine the job rows' clocks and the thread titles share.
            style={{
              padding: geom.isCard
                ? `0 ${spinePadding(geom, geom.rightGap)} 0 ${spinePadding(geom, geom.titleX)}`
                : '0 8px 0 25px',
            }}
          >
            {/* The number the click brings in, not the number still hidden. */}
            Show {Math.min(SCHEDULED_PAGE_SIZE, hiddenJobs)} more
          </button>
        </motion.div>,
      ]),
    ];
  };

  return (
    <SidebarScroller
      scrollKey={phoneDrawer ? 'phone-activity' : 'activity'}
      restoreScroll={!phoneDrawer || (chatViewActive && openPanes.length > 0)}
      className="activity-view"
      style={{
        paddingLeft: 'var(--sb-inset, 0px)',
        paddingRight: 'var(--sb-inset, 0px)',
        fontSize: 'var(--sb-fs, var(--fs-xl))',
      }}
      {...resortListProps}
    >
      {jobRuns.length > 0 && <ScheduledJobsFeed remoteConnectionIds={jobMachines} />}
      {/* One flat list, labels and rows as siblings, so a row that changes
          bucket moves instead of remounting under another section; the
          Scheduled header and its job rows are siblings in it too. */}
      {LIST_ORDER.flatMap((bucket) => {
        if (bucket === 'scheduled') return scheduledParts();
        const items = visibleBuckets.get(bucket);
        if (!items || items.length === 0) return [];
        return [
          <motion.div
            key={`bucket:${bucket}`}
            className="activity-time-label"
            layout="position"
            layoutDependency={resortDependency}
            transition={resortTransition}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              // Sentence case in every mode, like the By project section labels.
              fontSize: geom.isCard ? 'var(--sb-ts-fs, var(--fs-md))' : 'var(--fs-sm)',
              fontWeight: 400,
              color: 'var(--term-muted)',
              // Card modes drop the label onto the same text spine as the
              // thread titles below it, at one shared size.
              padding: geom.isCard
                ? `0 ${spinePadding(geom, geom.rightGap)} 6px ${spinePadding(geom, geom.titleX)}`
                : 'var(--sb-row-py, 5px) 10px var(--sb-row-py, 4px) 6px',
              marginTop: geom.isCard ? 17 : 8,
            }}
          >
            {BUCKET_LABELS[bucket]}
          </motion.div>,
          ...items.map((item) => (
            <ActivityTreeEntry
              key={`tree:${item.tree.id}`}
              resortDependency={resortDependency}
              resortTransition={resortTransition}
              item={item}
              isAlive={isAlive}
              nodePinnedAt={nodePinnedAt}
              isThreadExpandedFn={isThreadOpen}
              isBranchExpanded={isBranchOpen}
              isBranchSelected={isBranchSelected}
              isBranchMenuTarget={isBranchMenuTarget}
              toggleThread={toggleThread}
              toggleBranch={toggleBranch}
              getNodeOpenState={getNodeOpenState}
              getSubtreeOpenState={getSubtreeOpenState}
              onActivateTree={openThreadRoot}
              onClickThread={clickThreadRow}
              shownTreeIds={shownTreeIds}
              onSelectBranch={selectBranch}
              onZoom={zoomRow}
              onBranchContextMenu={openBranchMenu}
              moveTargets={moveTargetsOf(item.project.id)}
              activeProjectId={chatViewActive ? activeProjectId : null}
              focusedNodeId={chatViewActive ? focusedNodeId : null}
              archiveTree={archiveTree}
              unarchiveTree={unarchiveTree}
              pinTree={pinTree}
              unpinTree={unpinTree}
              renameTree={renameTree}
              deleteTree={deleteTree}
              moveTreeToWorkspace={moveTreeToWorkspace}
              renamingNodeId={renamingNodeId}
              onRenameNode={renameNode}
              onRenameEnd={endRename}
              phoneDrawer={phoneDrawer}
            />
          )),
        ];
      })}
      {hiddenCount > 0 && (
        <ActivityLoadMoreSentinel onLoadMore={() => setVisibleLimit((v) => v + ACTIVITY_PAGE_SIZE)} />
      )}
      {activityItems.length === 0 && jobEntries.length === 0 && (
        <div
          style={{
            padding: '40px 16px',
            textAlign: 'center',
            color: 'var(--term-muted)',
            fontSize: 'var(--fs-md)',
          }}
        >
          No activity yet
        </div>
      )}
      <AnimatePresence>
        {menu && (
          <ContextMenu
            key={menuOpenKey(menu)}
            x={menu.x}
            y={menu.y}
            sections={menuSections}
            onClose={closeMenu}
          />
        )}
      </AnimatePresence>
    </SidebarScroller>
  );
}

// ── Infinite-scroll sentinel ───────────────────────────────────────────────

/** Invisible element that triggers `onLoadMore` when it enters the viewport. */
function ActivityLoadMoreSentinel({ onLoadMore }: { onLoadMore: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const onLoadMoreRef = useRef(onLoadMore);
  onLoadMoreRef.current = onLoadMore;

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) onLoadMoreRef.current();
      },
      { rootMargin: '200px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return <div ref={ref} aria-hidden style={{ height: 1 }} />;
}

// ── Per-tree entry: ThreadRow + workspace label + BranchRow children ────────

function ActivityTreeEntry({
  resortDependency,
  resortTransition,
  item,
  isAlive,
  nodePinnedAt,
  isThreadExpandedFn,
  isBranchExpanded,
  isBranchSelected,
  isBranchMenuTarget,
  toggleThread,
  toggleBranch,
  getNodeOpenState,
  getSubtreeOpenState,
  onActivateTree,
  onClickThread,
  shownTreeIds,
  onSelectBranch,
  onZoom,
  onBranchContextMenu,
  moveTargets,
  activeProjectId,
  focusedNodeId,
  archiveTree,
  unarchiveTree,
  pinTree,
  unpinTree,
  renameTree,
  deleteTree,
  moveTreeToWorkspace,
  renamingNodeId,
  onRenameNode,
  onRenameEnd,
  phoneDrawer,
}: {
  /** The list's re-sort motion (motion/resort.ts RESORT_MOVE): rows glide only when this changes. */
  resortDependency: string;
  resortTransition: Transition;
  item: ActivityTree;
  isAlive: (id: string) => boolean;
  nodePinnedAt: NodePinnedAt;
  isThreadExpandedFn: (treeId: string, ownerActiveTreeId: string | null) => boolean;
  isBranchExpanded: (nodeId: string) => boolean;
  isBranchSelected: (nodeId: string) => boolean;
  isBranchMenuTarget: (nodeId: string) => boolean;
  toggleThread: (treeId: string) => void;
  toggleBranch: (nodeId: string) => void;
  getNodeOpenState: (id: string) => OpenState;
  getSubtreeOpenState: (rootId: string, edges: readonly ProjectEdge[]) => OpenState;
  onActivateTree: (tree: Tree, project: Project) => void;
  onClickThread: (tree: Tree, project: Project, event: React.MouseEvent | undefined, row: ThreadRowClick) => void;
  shownTreeIds: readonly string[];
  onSelectBranch: (nodeId: string, event: React.MouseEvent) => void;
  /** Double-click on a thread or branch row: it fills the pane strip. */
  onZoom: (nodeId: string) => void;
  onBranchContextMenu: (nodeId: string, event: React.MouseEvent) => void;
  moveTargets: readonly MoveTargetWorkspace[];
  activeProjectId: string | null;
  focusedNodeId: string | null;
  archiveTree: (treeId: string) => void;
  unarchiveTree: (treeId: string) => void;
  pinTree: (treeId: string) => void;
  unpinTree: (treeId: string) => void;
  renameTree: (treeId: string, name: string, projectId?: string) => void;
  deleteTree: (treeId: string) => void;
  moveTreeToWorkspace: (treeId: string, targetProjectId: string) => void;
  renamingNodeId: string | null;
  onRenameNode: (nodeId: string, title: string) => void;
  onRenameEnd: () => void;
  /** In the phone drawer, which lists no branches (ST-36). */
  phoneDrawer: boolean;
}) {
  const geom = sidebarRowGeom();
  const { tree, project } = item;
  const rawRoot = buildTree(tree.rootNodeId, project.edges, isAlive, cachedBranchChildrenOf(project.edges));
  const root = orderPinnedFirst(rawRoot, nodePinnedAt);
  const hasBranches = root.children.length > 0;
  const isActive = tree.id === project.activeTreeId && project.id === activeProjectId;
  // In Activity view, threads default to expanded to show their branches
  const threadOpen = isThreadExpandedFn(tree.id, project.activeTreeId);
  const marked = isActive && !(threadOpen && showsFocusedBranch(root, focusedNodeId, isBranchExpanded));
  const threadOpenState = getSubtreeOpenState(tree.rootNodeId, project.edges);

  return (
    <motion.div
      layout="position"
      layoutDependency={resortDependency}
      transition={resortTransition}
      style={{ marginTop: 'var(--sb-ws-gap, 6px)' }}
    >
      <ThreadRow
        tree={tree}
        projectId={project.id}
        isActive={marked}
        hasBranches={hasBranches}
        expanded={threadOpen}
        openState={threadOpenState}
        onActivate={(e?: React.MouseEvent) =>
          onClickThread(tree, project, e, { hasBranches, expanded: threadOpen, isActive, shownTreeIds })}
        onToggleExpand={phoneDrawer ? undefined : () => toggleThread(tree.id)}
        onZoom={() => onZoom(tree.rootNodeId)}
        actions={{
          activateTree: (treeId) => {
            const t = project.trees.find((tt) => tt.id === treeId);
            if (t) onActivateTree(t, project);
          },
          archiveTree,
          unarchiveTree,
          pinTree,
          unpinTree,
          renameTree: (treeId, name) => renameTree(treeId, name, project.id),
          deleteTree,
          moveTreeToWorkspace: (treeId, targetProjectId) => {
            void moveTreeToWorkspace(treeId, targetProjectId);
          },
        }}
        moveTargets={moveTargets}
        subtitle={project.name}
      />
      {/* Workspace name. Card modes render it INSIDE the row (see ThreadRow's
          `subtitle`) so the focus fill covers both lines; classic keeps it as a
          sibling below. */}
      {!geom.subtitleInRow && (
      <div
        style={{
          fontSize: 'var(--fs-sm)',
          color: 'var(--term-muted)',
          fontFamily: 'var(--ui-font)',
          // Indent to align with the thread title text:
          // ThreadRow: borderLeft(2) + paddingLeft(8+inset) + chevron(12) + gap(5) = 27+inset
          // We match that alignment for the workspace subtitle
          padding: '0 calc(10px + var(--sb-inset, 0px)) 0 calc(27px + var(--sb-inset, 0px))',
          marginTop: -1,
          marginBottom: threadOpen && hasBranches ? 2 : 0,
          overflow: 'hidden',
          whiteSpace: 'nowrap',
          maskImage: 'linear-gradient(to right, black calc(100% - 14px), transparent)',
          WebkitMaskImage: 'linear-gradient(to right, black calc(100% - 14px), transparent)',
        }}
      >
        {project.name}
      </div>
      )}
      {/* Branches — same as Structure view */}
      {threadOpen && hasBranches && (
            <SidebarBranchGroup
              children={root.children}
              focusedNodeId={focusedNodeId}
              onOpenTree={() => onActivateTree(tree, project)}
              isFocused={(id) => id === focusedNodeId}
              isSelected={isBranchSelected}
              isExpanded={isBranchExpanded}
              isMenuTarget={isBranchMenuTarget}
              onToggle={toggleBranch}
              onSelect={onSelectBranch}
              onZoom={onZoom}
              onContextMenu={onBranchContextMenu}
              getOpenState={getNodeOpenState}
              renamingNodeId={renamingNodeId}
              onRenameNode={onRenameNode}
              onRenameEnd={onRenameEnd}
            />
      )}
    </motion.div>
  );
}
