import React from 'react';
import type { ChatNodeState, Project } from '../../../state/chatTypes';
import {
  deriveArchivedTreeRows, deriveTreeRows, groupTreeRows, threadBucket, type ThreadBucket, type ThreadGroup, type TreeRow,
} from './derive';
import ContextMenu, { MenuPresence, menuOpenKey } from '../../ContextMenu';
import { buildThreadRowContextMenu } from '../../../lib/threadRowContextMenu';
import { formatMichiAge } from '../content/michiFormat';
import { BranchIcon, MoreIcon } from '../icons';
import { LiveState } from '../pages/LiveState';
import { DisclosureChevron, timeDisclosureTurn } from '../primitives';
import { LoadMoreSentinel } from './LoadMoreSentinel';
import ManageListEmpty from './ManageListEmpty';
import { NowCard } from './NowCards';
import type { ThreadLiveState } from './useLiveThreads';
import { createThreadLineStore, useThreadLines, type LineTarget, type ThreadLineStore } from './useThreadLines';
import './manage.css';

export interface ChatTreeListMenuActions {
  activateTree: (id: string) => void;
  archiveTree: (id: string) => void;
  unarchiveTree: (id: string) => void;
  pinTree?: (id: string) => void;
  unpinTree?: (id: string) => void;
  renameTree: (id: string, name: string) => void;
  deleteTree: (id: string) => void;
  exportTree: (id: string) => void;
}

export interface BulkActions {
  treeSelection: ReadonlySet<string>;
  toggleTreeSelection: (treeId: string) => void;
  clearTreeSelection: () => void;
}

interface Props {
  workspace: Project;
  nodes: Record<string, ChatNodeState>;
  filter: string;
  onClearFilter?: () => void;
  onOpen: (nodeId: string) => void;
  menuActions?: ChatTreeListMenuActions;
  bulkActions?: BulkActions;
  manageMode?: boolean;
  /** The threads that run or wait for the user now, by tree id (useLiveThreads). */
  live?: ReadonlyMap<string, ThreadLiveState>;
  /** The page's, so its lines outlast a change of tab; the list's own without one. */
  lineStore?: ThreadLineStore;
}

/** The rows a long list starts with, and how many each step adds. */
export const ROW_STEP = 100;
/** The threads shown as cards; further live ones stay in the list, marked. */
const MAX_NOW = 4;
const NO_LIVE: ReadonlyMap<string, ThreadLiveState> = new Map();
const NO_TARGETS: LineTarget[] = [];

export default function ChatTreeList({
  workspace,
  nodes,
  filter,
  onClearFilter,
  onOpen,
  menuActions,
  bulkActions,
  manageMode = false,
  live = NO_LIVE,
  lineStore,
}: Props) {
  const norm = filter.trim().toLowerCase();
  const groups = React.useMemo(() => groupTreeRows(deriveTreeRows(workspace, nodes, filter)), [workspace, nodes, filter]);
  const archivedGroups = React.useMemo(() => groupTreeRows(deriveArchivedTreeRows(workspace, nodes, filter)), [workspace, nodes, filter]);

  const now = React.useMemo(() => (norm || manageMode || live.size === 0 ? [] : groups
    .filter((group) => live.has(group.treeId))
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
    .slice(0, MAX_NOW)), [groups, live, norm, manageMode]);
  const listed = React.useMemo(() => {
    if (now.length === 0) return groups;
    const shown = new Set(now.map((group) => group.treeId));
    return groups.filter((group) => !shown.has(group.treeId));
  }, [groups, now]);

  // A search starts from its first rows again.
  const listKey = `${workspace.id}:${norm}`;
  const [limits, setLimits] = React.useState({ key: listKey, live: ROW_STEP, archived: ROW_STEP });
  const limit = limits.key === listKey ? limits : { key: listKey, live: ROW_STEP, archived: ROW_STEP };
  const more = (lane: 'live' | 'archived') => setLimits({ ...limit, [lane]: limit[lane] + ROW_STEP });

  const [archivedOpen, setArchivedOpen] = React.useState(false);
  const archivedListId = React.useId();
  const rows = React.useMemo(() => listed.slice(0, limit.live), [listed, limit.live]);
  const archivedRows = React.useMemo(() => (archivedOpen ? archivedGroups.slice(0, limit.archived) : []), [archivedOpen, archivedGroups, limit.archived]);

  // Selecting shows no lines, so it asks for none.
  const targets = React.useMemo(() => (manageMode ? NO_TARGETS
    : [...now, ...rows, ...archivedRows].map((group) => ({ nodeId: group.nodeId, activeAt: group.lastActiveAt }))),
  [manageMode, now, rows, archivedRows]);
  const ownLines = React.useMemo(() => createThreadLineStore(workspace.id), [workspace.id]);
  const lines = useThreadLines(lineStore ?? ownLines, targets, norm !== '');

  // Branch rows open from a row's count. A search that hits a branch opens
  // that thread's by itself; what is opened or closed there stays with that search.
  const [toggled, setToggled] = React.useState<ReadonlyMap<string, boolean>>(() => new Map());
  const branchKey = (treeId: string) => (norm ? `${norm}\n${treeId}` : treeId);
  const branchesOpen = (group: ThreadGroup) => group.branches.length > 0 && (toggled.get(branchKey(group.treeId))
    ?? (norm !== '' && group.branches.some((branch) => (branch.node.title ?? '').toLowerCase().includes(norm))));

  const [menu, setMenu] = React.useState<{ x: number; y: number; treeId: string } | null>(null);
  const menuTree = menu ? workspace.trees.find((tree) => tree.id === menu.treeId) : undefined;

  const lastClicked = React.useRef<string | null>(null);
  const check = (treeId: string, range: boolean) => {
    if (!bulkActions) return;
    const order = [...listed, ...(archivedOpen ? archivedGroups : [])].map((group) => group.treeId);
    const from = range && lastClicked.current ? order.indexOf(lastClicked.current) : -1;
    const to = order.indexOf(treeId);
    if (from >= 0 && to >= 0) {
      for (const id of order.slice(Math.min(from, to), Math.max(from, to) + 1)) {
        if (!bulkActions.treeSelection.has(id)) bulkActions.toggleTreeSelection(id);
      }
    } else bulkActions.toggleTreeSelection(treeId);
    lastClicked.current = treeId;
  };

  // The rows are memoised: they get one set of handlers for life, which reads this render's.
  const handlers: RowHandlers = {
    open: onOpen,
    menu: (treeId, x, y) => setMenu({ treeId, x, y }),
    check,
    toggleBranches: (group) => {
      const next = !branchesOpen(group);
      setToggled((prev) => new Map(prev).set(branchKey(group.treeId), next));
    },
  };
  const latest = React.useRef(handlers);
  latest.current = handlers;
  const stable = React.useMemo<RowHandlers>(() => ({
    open: (nodeId) => latest.current.open(nodeId),
    menu: (treeId, x, y) => latest.current.menu(treeId, x, y),
    check: (treeId, range) => latest.current.check(treeId, range),
    toggleBranches: (group) => latest.current.toggleBranches(group),
  }), []);

  if (groups.length === 0 && archivedGroups.length === 0) {
    return <ManageListEmpty query={filter.trim()} empty="No threads yet" onClearFilter={onClearFilter} />;
  }

  const renderRow = (group: ThreadGroup, archived = false) => (
    <ThreadItem
      key={group.treeId}
      group={group}
      line={manageMode ? '' : lines.get(group.nodeId)}
      state={archived ? undefined : live.get(group.treeId)}
      archived={archived}
      selecting={manageMode}
      checked={manageMode && !!bulkActions?.treeSelection.has(group.treeId)}
      menuEnabled={!!menuActions && !manageMode}
      menuOpen={menu?.treeId === group.treeId}
      branchesOpen={!manageMode && branchesOpen(group)}
      handlers={stable}
    />
  );
  const sections: Array<{ bucket: ThreadBucket; rows: ThreadGroup[] }> = [];
  for (const group of rows) {
    const bucket = threadBucket(group);
    const last = sections[sections.length - 1];
    if (last?.bucket === bucket) last.rows.push(group);
    else sections.push({ bucket, rows: [group] });
  }

  return (
    <div className="wm-threads" data-selecting={manageMode || undefined}>
      {now.length > 0 && (
        <ul className="wm-now" aria-label="Now">
          {now.map((group) => (
            <NowCard
              key={group.treeId}
              group={group}
              edges={workspace.edges}
              state={live.get(group.treeId)!}
              line={lines.get(group.nodeId)}
              menuOpen={menu?.treeId === group.treeId}
              onOpen={() => onOpen(group.nodeId)}
              onMenu={menuActions && ((x, y) => setMenu({ treeId: group.treeId, x, y }))}
            />
          ))}
        </ul>
      )}
      {sections.map(({ bucket, rows: bucketRows }) => (
        <section key={bucket} aria-label={bucket}>
          <h2 className="t-small-heading wm-heading">{bucket}</h2>
          <ul className="wm-rows">{bucketRows.map((group) => renderRow(group))}</ul>
        </section>
      ))}
      {rows.length < listed.length && <LoadMoreSentinel key={`${listKey}:${rows.length}`} onLoadMore={() => more('live')} />}

      {archivedGroups.length > 0 && (
        <div className="wm-archived">
          <button
            type="button"
            className="ws-archived-toggle"
            aria-expanded={archivedOpen}
            aria-controls={archivedListId}
            onClick={(event) => { timeDisclosureTurn(event); setArchivedOpen((open) => !open); }}
          >
            Archived {archivedGroups.length.toLocaleString('en-US')}
            <DisclosureChevron open={archivedOpen} />
          </button>
          {archivedOpen && (
            <ul id={archivedListId} className="wm-rows" aria-label="Archived">{archivedRows.map((group) => renderRow(group, true))}</ul>
          )}
          {archivedOpen && archivedRows.length < archivedGroups.length
            && <LoadMoreSentinel key={`${listKey}:${archivedRows.length}`} onLoadMore={() => more('archived')} />}
        </div>
      )}

      <MenuPresence>
        {menu && menuTree && menuActions && (
          <ContextMenu
            key={menuOpenKey(menu)}
            x={menu.x}
            y={menu.y}
            sections={buildThreadRowContextMenu({
              treeId: menuTree.id,
              tree: menuTree,
              treeSelection: bulkActions?.treeSelection,
              clearTreeSelection: bulkActions?.clearTreeSelection,
              actions: menuActions,
            })}
            onClose={() => setMenu(null)}
          />
        )}
      </MenuPresence>
    </div>
  );
}

interface RowHandlers {
  open: (nodeId: string) => void;
  menu: (treeId: string, x: number, y: number) => void;
  /** `range` extends the selection from the last box checked (Shift). */
  check: (treeId: string, range: boolean) => void;
  toggleBranches: (group: ThreadGroup) => void;
}

const ThreadItem = React.memo(function ThreadItem({
  group, line, state, archived, selecting, checked, menuEnabled, menuOpen, branchesOpen, handlers,
}: {
  group: ThreadGroup;
  /** '' once the thread is known to have none; undefined while that is not known. */
  line: string | undefined;
  state: ThreadLiveState | undefined;
  archived: boolean;
  selecting: boolean;
  checked: boolean;
  menuEnabled: boolean;
  menuOpen: boolean;
  branchesOpen: boolean;
  handlers: RowHandlers;
}) {
  const branchListId = React.useId();
  const branchCount = group.branches.length;
  return (
    <li>
      <div
        className="wm-row t-reveal-host"
        data-archived={archived || undefined}
        data-checked={checked || undefined}
        data-one-line={line === '' || undefined}
        data-context-target={menuEnabled ? '' : undefined}
        onContextMenu={(event) => {
          if (!menuEnabled) return;
          event.preventDefault();
          handlers.menu(group.treeId, event.clientX, event.clientY);
        }}
      >
        {selecting ? (
          <label className="wm-row__open wm-row__pick">
            <input
              type="checkbox"
              className="ui-checkbox"
              aria-label={`Select ${group.title}`}
              checked={checked}
              // A checkbox's change comes from its click, which carries Shift.
              onChange={(event) => handlers.check(group.treeId, (event.nativeEvent as MouseEvent).shiftKey)}
            />
            <span className="wm-row__title">{group.title}</span>
          </label>
        ) : (
          <button type="button" className="wm-row__open wm-row__title" title={group.title} onClick={() => handlers.open(group.nodeId)}>
            {group.title}
          </button>
        )}
        <span className="wm-row__line">{line && <span className="wm-line-in">{line}</span>}</span>
        {state && <LiveState tone={state} dotOnly />}
        {!selecting && branchCount > 0 && (
          <button
            type="button"
            className="t-text-btn wm-row__branches"
            aria-label={`${branchCount} ${branchCount === 1 ? 'branch' : 'branches'}`}
            aria-expanded={branchesOpen}
            aria-controls={branchListId}
            onClick={() => handlers.toggleBranches(group)}
          >
            <BranchIcon size="sm" aria-hidden="true" />
            {branchCount}
          </button>
        )}
        <span className="wm-row__end">
          <span className="wm-row__age">{group.lastActiveAt ? formatMichiAge(group.lastActiveAt) : ''}</span>
          {menuEnabled && (
            <button
              type="button"
              className="t-icon-btn t-reveal wm-row__more"
              aria-label="More actions"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                handlers.menu(group.treeId, box.right, box.bottom);
              }}
            >
              <MoreIcon aria-hidden="true" />
            </button>
          )}
        </span>
      </div>
      {branchesOpen && (
        <ul id={branchListId} className="wm-rows wm-rows--branches">
          {group.branches.map((branch) => <BranchItem key={branch.nodeId} branch={branch} onOpen={handlers.open} />)}
          {group.deeper > 0 && <li className="wm-row wm-row--note">… +{group.deeper} deeper</li>}
        </ul>
      )}
    </li>
  );
});

function BranchItem({ branch, onOpen }: { branch: Extract<TreeRow, { kind: 'branch' }>; onOpen: (nodeId: string) => void }) {
  const { node } = branch;
  const title = node.title || 'Untitled';
  const at = node.messages.reduce((max, message) => Math.max(max, message.createdAt ?? 0), node.releasedLastMessageAt ?? 0);
  return (
    <li className="wm-row" data-one-line="">
      <button type="button" className="wm-row__open wm-row__title" title={title} onClick={() => onOpen(node.nodeId)}>{title}</button>
      <span className="wm-row__line" />
      <span className="wm-row__end"><span className="wm-row__age">{at > 0 ? formatMichiAge(at) : ''}</span></span>
    </li>
  );
}
