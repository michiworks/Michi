import React from 'react';
import { AnimatePresence } from 'motion/react';
import { plural } from 'michi-shared';
import { useResortMotion } from '../../../motion/resort';
import { useChatStore, useChatNodesSnapshot } from '../../../state/chatStore';
import { useStreamingNodeIds } from '../../../state/nodeActivity';
import { setManageWorkspaceId } from '../../../state/manageRoute';
import ContextMenu, { MenuPresence, menuOpenKey, type MenuSection } from '../../ContextMenu';
import {
  buildWorkspaceRowContextMenu, threadsToTrash, type WorkspaceRowActionId, type WorkspaceRowActions,
} from '../../../lib/workspaceRowContextMenu';
import type { PageId } from '../../../state/commands';
import type { ChatNodeState, Project } from '../../../state/chatTypes';
import { getElectron } from '../../../lib/electronBridge';
import { ChevronDownIcon, PlusIcon } from '../icons';
import { ActionMenu } from '../../ui/ActionMenu';
import { Button } from '../../ui/controls';
import { DisclosureChevron, timeDisclosureTurn } from '../primitives';
import { useBackendConnections } from '../../../state/useBackendConnections';
import { isSystemWorkspace } from '../../../state/assistant/systemWorkspace';
import { isSidebarConversationNode, isSidebarListedThread } from '../../../state/conversationVisibility';
import { threadDisplayTitle } from '../../../state/displayTitle';
import { threadTitle } from '../../../state/spaceConversations/liveStatus';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import {
  EmptyState,
  formatRelative,
  matchesWorkspaceQuery,
  matchingNodes,
  type NodeMeta,
  type ThreadPreview,
  type WorkspaceCardData,
} from './workspaceList';
import { PHONE_HEAD_PX, useNoticeCornerBelow } from '../noticeCorner';
import { InlineSearch } from './InlineSearch';
import { WorkspaceListRow } from './WorkspaceListRow';
import { useWorkspaceLive, workspaceRowState } from './workspaceLive';
import { useChangeWorkspaceFolder } from './useChangeWorkspaceFolder';
import { PhoneLiveFilter, PhoneTrashLink, useWorkspaceSheet, type LiveFilter } from './WorkspacesPhone';
import './Workspaces.css';

/** When the newest message this window has read of the node was written; 0 for none. */
function lastMessageAt(node: ChatNodeState): number {
  return (node.messages || []).reduce((at, message) => Math.max(at, message.createdAt ?? 0), node.releasedLastMessageAt ?? 0);
}

export function buildCard(p: Project, snapshot: Record<string, ChatNodeState>, streamingIds: ReadonlySet<string>, activeProjectId: string | null): WorkspaceCardData {
  // Page helpers and Meta agent maintenance runs are not the user's conversations; a Bot's are counted in Bot mode.
  const liveIds = p.chatIds.filter((id) => !snapshot[id]?.deletedAt && isSidebarConversationNode(snapshot[id]));
  const liveCount = liveIds.length;
  const streaming = liveIds.filter((id) => streamingIds.has(id)).length;
  const digests = liveIds.filter((id) => snapshot[id]?.kind === 'digest').length;

  const liveTrees = p.trees.filter((t) => isSidebarListedThread(t, snapshot[t.rootNodeId]));
  const sortedTrees = [...liveTrees].sort((a, b) => (b.lastActiveAt || 0) - (a.lastActiveAt || 0));
  const threads: ThreadPreview[] = sortedTrees.slice(0, 3).map((t) => {
    const root = snapshot[t.rootNodeId];
    const title = threadDisplayTitle(t, root, '(untitled)');
    let branches = 0;
    for (const id of liveIds) {
      const n = snapshot[id];
      if (!n) continue;
      if (n.parentNodeId && treeContains(snapshot, t.rootNodeId, id)) branches++;
    }
    return {
      title,
      age: formatRelative(t.lastActiveAt || t.createdAt),
      branches: Math.max(0, branches - 1),
      activeAt: t.lastActiveAt || t.createdAt,
    };
  });

  const branchesTotal = Math.max(0, liveCount - liveTrees.length);
  // "Last conversation time": the most recent message timestamp across this
  // workspace. Falls back to tree.lastActiveAt, then to project.createdAt for
  // legacy workspaces with no messages persisted.
  let lastMsgTs = 0;
  let latestNodeId: string | undefined;
  for (const id of liveIds) {
    const n = snapshot[id];
    if (!n) continue;
    const at = lastMessageAt(n);
    if (at > lastMsgTs) {
      lastMsgTs = at;
      latestNodeId = id;
    }
  }
  const lastTreeTs = sortedTrees[0]?.lastActiveAt || 0;
  const lastTs = lastMsgTs || lastTreeTs || p.createdAt;
  // Only the newest conversation's error describes the workspace now; an older
  // failure the user has since moved on from does not.
  const latest = latestNodeId ? snapshot[latestNodeId] : undefined;
  const failed = latest?.status === 'error'
    ? { title: threadTitle(latest), outcomeUnknown: latest.errorKind === 'turn_outcome_unknown' }
    : null;

  const nodes: NodeMeta[] = [];
  for (const id of liveIds) {
    const n = snapshot[id];
    if (!n) continue;
    const title =
      (n.title && n.title.trim())
      || ((n.messages?.[0]?.text || '').slice(0, 80).trim());
    if (!title) continue;
    nodes.push({
      title,
      lastActiveAt: lastMessageAt(n),
      kind: n.kind === 'digest' ? 'digest' : 'chat',
    });
  }

  return {
    id: p.id,
    name: p.name,
    cwd: p.cwd,
    backendConnectionId: p.backendConnectionId,
    active: p.id === activeProjectId,
    pinnedAt: p.pinnedAt ?? null,
    liveCount,
    branches: branchesTotal,
    threadCount: liveTrees.length,
    streaming,
    digests,
    lastTs,
    failed,
    threads,
    nodes,
  };
}

function treeContains(snapshot: Record<string, ChatNodeState>, rootId: string, nodeId: string): boolean {
  let cur: string | undefined = nodeId;
  let guard = 0;
  while (cur && guard++ < 256) {
    if (cur === rootId) return true;
    const n: ChatNodeState | undefined = snapshot[cur];
    if (!n || n.deletedAt) return false;
    cur = n.parentNodeId;
  }
  return false;
}

type SortKey = 'last' | 'name';
const SORT_LABEL: Record<SortKey, string> = { last: 'Last used', name: 'Name' };

/** Pinned first, the newest pin on top as in the sidebar; then by last use or by name. */
function compareCards(sort: SortKey, a: WorkspaceCardData, b: WorkspaceCardData): number {
  if (a.pinnedAt !== null || b.pinnedAt !== null) return (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0);
  return (sort === 'name' && a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })) || b.lastTs - a.lastTs;
}

/** An archived workspace is not opened (Settings › Connections doesn't offer it
 *  either) or pinned; it can be renamed, unarchived or deleted. */
const ARCHIVED_HIDES: ReadonlySet<string> = new Set<WorkspaceRowActionId>(['manage', 'folder', 'pin', 'unpin']);

interface RowMenu { id: string; row: HTMLElement; x: number; y: number; trigger?: HTMLElement }

export default function TerminalWorkspaces({ onNav }: { onNav: (p: PageId) => void }) {
  const {
    projects,
    activeProjectId,
    deleteProject,
    renameProject,
    setProjectCwd,
    archiveProject,
    unarchiveProject,
    pinProject,
    unpinProject,
  } = useChatStore();
  const nodesSnapshot = useChatNodesSnapshot();
  const streamingIds = useStreamingNodeIds();
  const connections = useBackendConnections();
  const phone = usePhoneLayout();
  useNoticeCornerBelow(phone ? PHONE_HEAD_PX : 0);
  const liveOf = useWorkspaceLive();
  const changeFolder = useChangeWorkspaceFolder(projects, setProjectCwd);
  const [menu, setMenu] = React.useState<RowMenu | null>(null);
  const [sortMenu, setSortMenu] = React.useState<HTMLButtonElement | null>(null);
  const [renamingId, setRenamingId] = React.useState<string | null>(null);
  const [sort, setSort] = React.useState<SortKey>('last');
  const [query, setQuery] = React.useState('');
  const [liveFilter, setFilter] = React.useState<LiveFilter | null>(null);
  const [showArchived, setShowArchived] = React.useState(false);
  const archivedListId = React.useId();
  const trimmed = query.trim();
  // Only the phone has the filter's buttons, so only there does it apply.
  const filter = phone ? liveFilter : null;

  const allCards = React.useMemo(() => projects
    .filter((p) => !p.deletedAt && !p.archivedAt && !isSystemWorkspace(p))
    .map((p) => buildCard(p, nodesSnapshot, streamingIds, activeProjectId)),
  [projects, nodesSnapshot, streamingIds, activeProjectId]);
  const archivedCards = React.useMemo(() => projects
    .filter((p) => !p.deletedAt && !!p.archivedAt && !isSystemWorkspace(p))
    .map((p) => buildCard(p, nodesSnapshot, streamingIds, activeProjectId))
    .sort((a, b) => b.lastTs - a.lastTs),
  [projects, nodesSnapshot, streamingIds, activeProjectId]);
  const everyCard = React.useMemo(() => [...allCards, ...archivedCards], [allCards, archivedCards]);
  const matching = React.useMemo(() => allCards
    .filter((card) => matchesWorkspaceQuery(card, trimmed, connections))
    .sort((a, b) => compareCards(sort, a, b)),
  [allCards, trimmed, sort, connections]);
  const archived = React.useMemo(
    () => archivedCards.filter((card) => matchesWorkspaceQuery(card, trimmed, connections)),
    [archivedCards, trimmed, connections],
  );
  const stateOf = (card: WorkspaceCardData) => workspaceRowState(card, liveOf(card.id));
  const cards = filter ? matching.filter((card) => stateOf(card) === filter) : matching;

  // A thread's send or reply moves its workspace up (its card's lastTs
  // changes): rows glide to their new places, and land at once under the
  // pointer. A sort, search or filter the user changed re-renders in one
  // frame (TR-28): the order from that change is frozen for its render.
  const userOrder = `${sort}:${filter}:${query}`;
  const lastUserOrder = React.useRef(userOrder);
  const userChanged = lastUserOrder.current !== userOrder;
  React.useEffect(() => { lastUserOrder.current = userOrder; });
  const resort = useResortMotion(cards.map((card) => card.id).join(','), userChanged);

  const openNew = () => window.dispatchEvent(new CustomEvent('michi:open-new-workspace'));
  const openManage = (id: string) => {
    setManageWorkspaceId(id);
    onNav('workspace-manage');
  };

  const phoneSheet = useWorkspaceSheet({ cards: everyCard, projects, onRename: renameProject, onDelete: deleteProject });
  const rowActions: WorkspaceRowActions = {
    archiveProject,
    unarchiveProject,
    pinProject,
    unpinProject,
    deleteProject,
    openManageWorkspace: openManage,
    // Linking a folder needs the desktop app's folder picker: a phone does not offer it without one.
    changeFolder: !phone || getElectron() ? (id) => { void changeFolder(id); } : undefined,
    beginInlineRename: phone ? phoneSheet.openRename : setRenamingId,
    requestDelete: phone ? phoneSheet.openDelete : undefined,
  };
  const menuProject = menu ? projects.find((project) => project.id === menu.id && !project.deletedAt) : undefined;
  // The workspace went away underneath the menu (deleted elsewhere).
  React.useEffect(() => {
    if (menu && !menuProject) setMenu(null);
  }, [menu, menuProject]);

  const renderRow = (card: WorkspaceCardData, isArchived = false) => (
    <WorkspaceListRow
      key={card.id}
      card={card}
      state={stateOf(card)}
      query={trimmed}
      connections={connections}
      phone={phone}
      archived={isArchived}
      menuOpen={menu?.id === card.id}
      renaming={renamingId === card.id}
      onOpen={() => openManage(card.id)}
      onMenu={(row, point, trigger) => setMenu((open) => (
        trigger && open?.trigger === trigger ? null : { id: card.id, row, trigger, ...point }
      ))}
      onRename={(name) => renameProject(card.id, name)}
      onRenameEnd={() => setRenamingId(null)}
      resort={isArchived ? undefined : resort}
    />
  );

  const counts = { running: 0, waiting: 0 };
  if (phone) {
    for (const card of allCards) {
      const state = stateOf(card);
      if (state === 'running' || state === 'waiting') counts[state] += 1;
    }
  }
  const matchedThreads = phone && trimmed ? cards.reduce((sum, card) => sum + matchingNodes(card.nodes, trimmed).length, 0) : 0;
  const emptyText = filter === 'waiting'
    ? 'Nothing needs you right now.'
    : filter === 'running' ? 'Nothing is running right now.' : `No workspaces match “${trimmed}”.`;

  return (
    <div className="ws-list ws-surface term-scrollbar">
      <div className="ws-list__column">
        <header className="ws-list__head">
          <h1 className="ws-list__title">Workspaces</h1>
          {allCards.length > 0 && (
            <>
              <InlineSearch label="Search workspaces" inputLabel="Filter workspaces" value={query} onChange={setQuery} />
              <Button className="ws-fill-btn" onClick={openNew} aria-label="New workspace">
                {phone ? <><PlusIcon aria-hidden="true" />New</> : 'New workspace'}
              </Button>
            </>
          )}
        </header>

        {phone && <PhoneLiveFilter counts={counts} filter={filter} onFilter={setFilter} />}

        {allCards.length === 0 ? <EmptyState onNew={openNew} /> : (
          <>
            <div className="ws-list__bar">
              {phone && trimmed && cards.length > 0 && (
                <span className="ws-list__note" role="status">
                  {plural(cards.length, 'workspace')}
                  {matchedThreads > 0 && ` · ${plural(matchedThreads, 'matching thread')}`}
                </span>
              )}
              <button
                type="button"
                className="t-text-btn ws-list__sort"
                aria-label={`Sort by: ${SORT_LABEL[sort]}`}
                aria-haspopup="menu"
                aria-expanded={!!sortMenu}
                onClick={(event) => { const button = event.currentTarget; setSortMenu((open) => (open ? null : button)); }}
              >
                {SORT_LABEL[sort]}
                <ChevronDownIcon size="sm" aria-hidden="true" />
              </button>
            </div>
            {cards.length > 0
              ? <ul className="ws-list__rows" aria-label="Workspaces" {...resort.listProps}>{cards.map((card) => renderRow(card))}</ul>
              : <p className="ws-list__none">{emptyText}</p>}
          </>
        )}

        {archived.length > 0 && (
          <div className="ws-list__archived">
            <button
              type="button"
              className="ws-archived-toggle"
              aria-expanded={showArchived}
              aria-controls={archivedListId}
              onClick={(event) => { timeDisclosureTurn(event); setShowArchived((open) => !open); }}
            >
              Archived {archived.length}
              <DisclosureChevron open={showArchived} />
            </button>
            {showArchived && (
              <ul id={archivedListId} className="ws-list__rows" aria-label="Archived workspaces">
                {archived.map((card) => renderRow(card, true))}
              </ul>
            )}
          </div>
        )}
        {phone && <PhoneTrashLink onOpen={() => onNav('trash')} />}
      </div>

      <AnimatePresence>
        {sortMenu && (
          <ActionMenu
            anchor={sortMenu}
            label="Sort by"
            width={160}
            onClose={() => setSortMenu(null)}
            items={(['last', 'name'] as const).map((key) => ({
              id: key, label: SORT_LABEL[key], checked: sort === key, onSelect: () => setSort(key),
            }))}
          />
        )}
      </AnimatePresence>
      <MenuPresence>{menu && menuProject && (
        <ContextMenu
          key={menuOpenKey(menu)}
          x={menu.x}
          y={menu.y}
          anchor={menu.row}
          trigger={menu.trigger}
          onClose={() => setMenu(null)}
          sections={buildWorkspaceRowContextMenu({
            project: menuProject,
            threadCount: threadsToTrash(menuProject, nodesSnapshot),
            actions: rowActions,
          })
            .map((section): MenuSection => ({
              ...section,
              items: section.items.filter((item) => !menuProject.archivedAt || !ARCHIVED_HIDES.has(item.id)),
            }))
            .filter((section) => section.items.length > 0)}
        />
      )}</MenuPresence>
      {phone && phoneSheet.sheet}
    </div>
  );
}
