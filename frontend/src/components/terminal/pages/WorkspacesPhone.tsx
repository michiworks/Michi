import React from 'react';
import { flushSync } from 'react-dom';
import { plural } from 'michi-shared';
import {
  ArchiveIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  MoreIcon,
  PinIcon,
  PlusIcon,
  SearchIcon,
  ServerIcon,
  TrashIcon,
} from '../icons';
import type { BackendConnectionSummary } from '../../../config/backendConnections';
import type { PageId } from '../../../state/commands';
import type { ChatNodeState, Project } from '../../../state/chatTypes';
import { useNodesSelector, useStructuralSelector } from '../../../state/chatStore';
import { isVisibleConversationNode } from '../../../state/conversationVisibility';
import { useWaitingWorkflowNodeIds } from '../../../state/workflowDomain';
import { useServerQuestionNodeIds } from '../../../state/attention/serverQuestions';
import { useAgentRunParentNodeIds } from '../../../state/agentRunParents';
import { useRunningWorkNodeIds } from '../../../state/runningWork';
import { nodeAwaiting, nodeWaitingFor, progressStatusLine, threadTitle } from '../../../state/spaceConversations/liveStatus';
import {
  buildWorkspaceRowContextMenu,
  type WorkspaceRowActionId,
  type WorkspaceRowActions,
} from '../../../lib/workspaceRowContextMenu';
import ContextMenu, { MenuPresence, menuOpenKey, type MenuSection } from '../../ContextMenu';
import { remoteMachineName } from '../../WorkspaceLocation';
import { BottomSheet } from '../../ui/BottomSheet';
import { Button } from '../../ui/controls';
import { Dot } from '../primitives';
import { initialOf, workspaceAccent } from '../workspaceAccent';
import { isImeComposing } from '../../../lib/ime';
import {
  EmptyState,
  formatRelative,
  Highlight,
  matchesWorkspaceQuery,
  matchingNodes,
  pathForQuery,
  type WorkspaceCardData,
} from './workspaceList';
import './WorkspacesPhone.css';

// The Workspaces page on a phone: one row per workspace that says what it is
// doing now (waiting on you, running, failed, or its latest thread). A long
// press or the row's … opens everything the desktop row menu offers beside the
// row; renaming and deleting continue in a sheet.

/** A workspace's conversations that wait on the user or run right now, by node id. */
export interface WorkspaceLive { waiting: string | null; running: string | null }

const NO_LIVE: WorkspaceLive = { waiting: null, running: null };

/** A conversation's own turn is running: a visibly finished answer whose runtime is still cleaning up is not. */
function turnRunning(node: ChatNodeState): boolean {
  return node.status === 'streaming' && !node.visibleResponseComplete;
}

function newerTurn(nodes: Record<string, ChatNodeState>, current: string | null, candidate: string): string {
  if (!current) return candidate;
  return (nodes[candidate]?.streamingStartedAt ?? 0) > (nodes[current]?.streamingStartedAt ?? 0) ? candidate : current;
}

/** Per workspace, its newest conversation waiting on the user and its newest
 *  one running, from the conversations a person sees (no page helpers or
 *  maintenance runs). `runApprovals`: conversations with a workflow run
 *  waiting on a tool approval (useWaitingWorkflowNodeIds) or an Agent Run
 *  waiting on the person, and `questions`: ones a backend holds a question
 *  open for (useServerQuestionNodeIds), such as a reply whose card waits on
 *  an answer; both wait on the user with no turn running. `background`:
 *  conversations whose work goes on after their turn ended
 *  (useRunningWorkNodeIds), which run as a turn does. */
export function selectWorkspaceLive(
  nodes: Record<string, ChatNodeState>,
  runApprovals?: ReadonlySet<string>,
  questions?: ReadonlySet<string>,
  background?: ReadonlySet<string>,
): Map<string, WorkspaceLive> {
  const live = new Map<string, WorkspaceLive>();
  for (const node of Object.values(nodes)) {
    if (node.deletedAt || !isVisibleConversationNode(node)) continue;
    const waiting = nodeAwaiting(node) !== null || !!runApprovals?.has(node.nodeId) || !!questions?.has(node.nodeId);
    const running = !waiting && (turnRunning(node) || !!background?.has(node.nodeId));
    if (!waiting && !running) continue;
    const entry = live.get(node.projectId) ?? { waiting: null, running: null };
    if (waiting) entry.waiting = newerTurn(nodes, entry.waiting, node.nodeId);
    else entry.running = newerTurn(nodes, entry.running, node.nodeId);
    live.set(node.projectId, entry);
  }
  return live;
}

function sameLive(a: Map<string, WorkspaceLive>, b: Map<string, WorkspaceLive>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [id, entry] of a) {
    const other = b.get(id);
    if (!other || other.waiting !== entry.waiting || other.running !== entry.running) return false;
  }
  return true;
}

type RowState = 'waiting' | 'running' | 'failed' | 'idle';

function rowState(card: WorkspaceCardData, live: WorkspaceLive): RowState {
  if (live.waiting) return 'waiting';
  if (live.running) return 'running';
  return card.failed ? 'failed' : 'idle';
}

// ── Rows ──────────────────────────────────────────────────────────────────

/** Its words come from structural fields (the request, the title), so a streaming reply leaves the row alone. */
function WaitingLine({ nodeId }: { nodeId: string }) {
  const questions = useServerQuestionNodeIds();
  const runAsks = useAgentRunParentNodeIds().asksYou;
  const label = useStructuralSelector(React.useCallback((nodes: Record<string, ChatNodeState>) => {
    const node = nodes[nodeId];
    if (!node) return node;
    const awaiting = nodeAwaiting(node);
    // No request of a running turn: a question the backend holds open (a reply's card) or an Agent Run's is an answer too.
    return awaiting === 'question' || (!awaiting && (questions.has(nodeId) || runAsks.has(nodeId))) ? 'Needs your answer' : 'Needs approval';
  }, [nodeId, questions, runAsks]));
  const detail = useStructuralSelector(React.useCallback((nodes: Record<string, ChatNodeState>) => {
    const node = nodes[nodeId];
    return node && (nodeWaitingFor(node) ?? threadTitle(node));
  }, [nodeId]));
  if (!label) return null;
  return (
    <>
      <i className="ws-phone__mark" data-tone="waiting" aria-hidden="true" />
      <span className="ws-phone__label" data-tone="waiting">{label}</span>
      <span className="ws-phone__sep" aria-hidden="true">·</span>
      <span className="ws-phone__detail">{detail}</span>
    </>
  );
}

/**
 * Follows the one running conversation's line through each tool call, and
 * renders only when that line or the title changes. With its turn over, its
 * subagents, workflow or Agent Runs are what runs.
 */
function RunningLine({ nodeId }: { nodeId: string }) {
  const line = useNodesSelector(React.useCallback((nodes: Record<string, ChatNodeState>) => {
    const node = nodes[nodeId];
    return node && (turnRunning(node) ? progressStatusLine(node) : 'Working in the background…');
  }, [nodeId]), Object.is);
  const title = useStructuralSelector(React.useCallback((nodes: Record<string, ChatNodeState>) => threadTitle(nodes[nodeId]), [nodeId]));
  if (line === undefined) return null;
  return (
    <>
      <Dot color="var(--term-run)" size={7} pulse />
      <span className="ws-phone__label" data-tone="running">{line}</span>
      <span className="ws-phone__sep" aria-hidden="true">·</span>
      <span className="ws-phone__detail">{title}</span>
    </>
  );
}

function StatusLine({ card, live, query, archived }: { card: WorkspaceCardData; live: WorkspaceLive; query: string; archived: boolean }) {
  const matches = React.useMemo(() => matchingNodes(card.nodes, query), [card.nodes, query]);
  // While filtering, say why the workspace matched.
  const top = matches[0];
  if (top) {
    return (
      <>
        {top.kind === 'digest' && <i className="ws-phone__mark" data-tone="digest" aria-hidden="true" />}
        <span className="ws-phone__detail"><Highlight text={top.title} q={query} /></span>
        {matches.length > 1 && <span className="ws-phone__more-count">+{matches.length - 1}</span>}
      </>
    );
  }
  const latest = card.threads[0]?.title;
  if (!archived) {
    switch (rowState(card, live)) {
      case 'waiting': return <WaitingLine nodeId={live.waiting!} />;
      case 'running': return <RunningLine nodeId={live.running!} />;
      case 'failed':
        return (
          <>
            <Dot color="var(--term-danger)" size={7} />
            <span className="ws-phone__label" data-tone="failed">
              {card.failed!.outcomeUnknown ? 'Last turn unconfirmed' : 'Last turn failed'}
            </span>
            <span className="ws-phone__sep" aria-hidden="true">·</span>
            <span className="ws-phone__detail">{card.failed!.title}</span>
          </>
        );
      default: break;
    }
  }
  return latest
    ? <span className="ws-phone__detail">{latest}</span>
    : <span className="ws-phone__detail" data-quiet="">No threads yet</span>;
}

function MetaLine({ card, query, machine }: { card: WorkspaceCardData; query: string; machine: string | null }) {
  return (
    <span className="ws-phone__meta">
      <span className="ws-phone__path">
        {card.cwd ? <Highlight text={pathForQuery(card.cwd, query)} q={query} /> : 'quick chat · no folder'}
      </span>
      <span className="ws-phone__sep" aria-hidden="true">·</span>
      <span>{plural(card.threadCount, 'thread')}</span>
      {machine && (
        <>
          <span className="ws-phone__sep" aria-hidden="true">·</span>
          <span className="ws-phone__machine">
            <ServerIcon size="sm" aria-hidden="true" />
            <Highlight text={machine} q={query} />
          </span>
        </>
      )}
    </span>
  );
}

function WorkspaceBadge({ card }: { card: WorkspaceCardData }) {
  return (
    <span className="ws-phone__badge" aria-hidden="true" style={{ background: workspaceAccent(card.id) }}>
      {initialOf(card.name)}
    </span>
  );
}

function WorkspaceRow({
  card,
  live,
  query,
  machine,
  archived = false,
  menuOpen,
  onOpen,
  onMenu,
}: {
  card: WorkspaceCardData;
  live: WorkspaceLive;
  query: string;
  machine: string | null;
  archived?: boolean;
  menuOpen: boolean;
  onOpen: (event: React.MouseEvent) => void;
  onMenu: (row: HTMLElement, point: { x: number; y: number }) => void;
}) {
  return (
    <li
      className="ws-phone__row"
      data-testid={`workspace-row-${card.id}`}
      data-current={card.active || undefined}
      data-archived={archived || undefined}
      data-context-target=""
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu(event.currentTarget, { x: event.clientX, y: event.clientY });
      }}
    >
      <button
        type="button"
        className="ws-phone__open"
        aria-current={card.active ? 'true' : undefined}
        onClick={onOpen}
      >
        <WorkspaceBadge card={card} />
        <span className="ws-phone__text">
          <span className="ws-phone__line1">
            <span className="ws-phone__name"><Highlight text={card.name} q={query} /></span>
            {card.pinnedAt !== null && <span className="ws-phone__pin" role="img" aria-label="Pinned"><PinIcon aria-hidden="true" /></span>}
            <span className="ws-phone__age">{formatRelative(card.lastTs)}</span>
          </span>
          <span className="ws-phone__line2">
            <StatusLine card={card} live={live} query={query} archived={archived} />
          </span>
          <MetaLine card={card} query={query} machine={machine} />
        </span>
      </button>
      <button
        type="button"
        className="ws-phone__more"
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const row = event.currentTarget.closest('li');
          if (row) onMenu(row, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
        }}
      >
        <MoreIcon size={20} aria-hidden="true" />
      </button>
    </li>
  );
}

// ── Menu and sheet ──

/** Renaming and deleting continue in the sheet; every other action is done in the menu. */
type SheetView = 'rename' | 'delete';

/** An archived workspace is not opened (Settings › Connections doesn't offer it
 *  either) or pinned; it can be renamed, unarchived or deleted. */
const ARCHIVED_HIDES: ReadonlySet<string> = new Set<WorkspaceRowActionId>(['manage', 'folder', 'pin', 'unpin']);

const SHEET_TITLE_ID = 'workspace-sheet-title';

function deleteExplanation(card: WorkspaceCardData): string {
  const threads = card.threadCount === 0
    ? 'It has no threads.'
    : `Its ${plural(card.threadCount, 'thread')} ${card.threadCount === 1 ? 'moves' : 'move'} to Trash with it.`;
  const files = card.cwd ? ' Files in its folder stay on disk.' : '';
  return `${threads} You can restore it from Trash.${files}`;
}

export type PhoneWorkspaceActions = Omit<WorkspaceRowActions, 'beginInlineRename' | 'requestDelete'>;

interface Props {
  /** Live workspaces, newest activity first. */
  cards: WorkspaceCardData[];
  archivedCards: WorkspaceCardData[];
  projects: Project[];
  connections: BackendConnectionSummary[];
  query: string;
  onQueryChange: (query: string) => void;
  onOpen: (projectId: string) => void;
  onNew: () => void;
  onNav: (page: PageId) => void;
  actions: PhoneWorkspaceActions;
  onRename: (projectId: string, name: string) => void;
}

export default function PhoneWorkspaces({
  cards,
  archivedCards,
  projects,
  connections,
  query,
  onQueryChange,
  onOpen,
  onNew,
  onNav,
  actions,
  onRename,
}: Props) {
  const workflowApprovals = useWaitingWorkflowNodeIds();
  const agentRunsWaiting = useAgentRunParentNodeIds().needsYou;
  const runApprovals = React.useMemo(() => {
    if (agentRunsWaiting.size === 0) return workflowApprovals;
    if (workflowApprovals.size === 0) return agentRunsWaiting;
    return new Set([...workflowApprovals, ...agentRunsWaiting]);
  }, [workflowApprovals, agentRunsWaiting]);
  const questions = useServerQuestionNodeIds();
  const background = useRunningWorkNodeIds();
  const selectLive = React.useCallback(
    (nodes: Record<string, ChatNodeState>) => selectWorkspaceLive(nodes, runApprovals, questions, background),
    [runApprovals, questions, background],
  );
  const live = useNodesSelector(selectLive, sameLive);
  const liveOf = (id: string) => live.get(id) ?? NO_LIVE;
  const [filter, setFilter] = React.useState<'running' | 'waiting' | null>(null);
  const [showArchived, setShowArchived] = React.useState(false);
  const [menu, setMenu] = React.useState<{ id: string; row: HTMLElement; x: number; y: number } | null>(null);
  const [sheet, setSheet] = React.useState<{ id: string; view: SheetView } | null>(null);
  const [draft, setDraft] = React.useState('');
  const searchRef = React.useRef<HTMLInputElement>(null);
  const renameRef = React.useRef<HTMLInputElement>(null);
  const keepRef = React.useRef<HTMLButtonElement>(null);

  const trimmed = query.trim();
  const counts = { running: 0, waiting: 0 };
  for (const card of cards) {
    const state = rowState(card, liveOf(card.id));
    if (state === 'running' || state === 'waiting') counts[state] += 1;
  }
  const visible = cards.filter((card) =>
    matchesWorkspaceQuery(card, trimmed, connections)
    && (!filter || rowState(card, liveOf(card.id)) === filter));
  const pinned = visible
    .filter((card) => card.pinnedAt !== null)
    .sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0));
  const recent = visible.filter((card) => card.pinnedAt === null);
  const archived = archivedCards.filter((card) => matchesWorkspaceQuery(card, trimmed, connections));
  const matchedThreads = trimmed
    ? visible.reduce((sum, card) => sum + matchingNodes(card.nodes, trimmed).length, 0)
    : 0;

  const sheetCard = sheet
    ? cards.find((card) => card.id === sheet.id) ?? archivedCards.find((card) => card.id === sheet.id)
    : undefined;
  const sheetProject = sheet ? projects.find((project) => project.id === sheet.id && !project.deletedAt) : undefined;
  const closeSheet = React.useCallback(() => setSheet(null), []);
  // The workspace went away underneath the sheet (deleted elsewhere).
  React.useEffect(() => {
    if (sheet && (!sheetCard || !sheetProject)) setSheet(null);
  }, [sheet, sheetCard, sheetProject]);

  const machineOf = (card: WorkspaceCardData) => remoteMachineName(card.backendConnectionId, connections);
  const openMenu = (id: string, row: HTMLElement, point: { x: number; y: number }) => setMenu({ id, row, ...point });
  const menuProject = menu ? projects.find((project) => project.id === menu.id && !project.deletedAt) : undefined;
  // The workspace went away underneath the menu (deleted elsewhere).
  React.useEffect(() => {
    if (menu && !menuProject) setMenu(null);
  }, [menu, menuProject]);

  const rowActions: WorkspaceRowActions = {
    ...actions,
    // In the same tap that chose Rename, so iOS raises the keyboard for the field.
    beginInlineRename: (id) => {
      flushSync(() => {
        setDraft(projects.find((project) => project.id === id)?.name ?? '');
        setSheet({ id, view: 'rename' });
      });
      renameRef.current?.focus();
      renameRef.current?.select();
    },
    requestDelete: (id) => {
      flushSync(() => setSheet({ id, view: 'delete' }));
      keepRef.current?.focus();
    },
  };

  const commitRename = () => {
    if (!sheetCard) return;
    const name = draft.trim();
    if (name && name !== sheetCard.name) onRename(sheetCard.id, name);
    closeSheet();
  };

  const confirmDelete = () => {
    if (!sheetCard) return;
    // Its toast, with Undo, comes from the store's undoable delete.
    actions.deleteProject(sheetCard.id);
    closeSheet();
  };

  const renderRow = (card: WorkspaceCardData, isArchived = false) => (
    <WorkspaceRow
      key={card.id}
      card={card}
      live={liveOf(card.id)}
      query={trimmed}
      machine={machineOf(card)}
      archived={isArchived}
      menuOpen={menu?.id === card.id}
      // An archived workspace opens to what can be done with it.
      onOpen={isArchived
        ? (event) => {
            const row = (event.currentTarget as HTMLElement).closest('li');
            if (row) openMenu(card.id, row, { x: event.clientX, y: event.clientY });
          }
        : () => onOpen(card.id)}
      onMenu={(row, point) => openMenu(card.id, row, point)}
    />
  );

  const emptyText = filter === 'waiting'
    ? 'Nothing needs you right now.'
    : filter === 'running'
      ? 'Nothing is running right now.'
      : `No workspaces match “${trimmed}”.`;

  return (
    <div className="ws-phone term-scrollbar">
      <header className="ws-phone__head">
        <h1 className="ws-phone__title">
          Workspaces <span className="ws-phone__count">{cards.length}</span>
        </h1>
        <Button className="ws-phone__new" onClick={onNew} aria-label="New workspace">
          <PlusIcon size="lg" aria-hidden="true" />
          New
        </Button>
      </header>

      {(counts.running > 0 || counts.waiting > 0 || filter) && (
        <div className="ws-phone__chips" role="group" aria-label="Show only">
          {(counts.running > 0 || filter === 'running') && (
            <button
              type="button"
              className="ws-phone__chip"
              data-tone="running"
              aria-pressed={filter === 'running'}
              onClick={() => setFilter((current) => (current === 'running' ? null : 'running'))}
            >
              <Dot color="var(--term-run)" size={7} pulse={counts.running > 0} />
              <b>{counts.running}</b> running
            </button>
          )}
          {(counts.waiting > 0 || filter === 'waiting') && (
            <button
              type="button"
              className="ws-phone__chip"
              data-tone="waiting"
              aria-pressed={filter === 'waiting'}
              onClick={() => setFilter((current) => (current === 'waiting' ? null : 'waiting'))}
            >
              <i className="ws-phone__mark" data-tone="waiting" aria-hidden="true" />
              <b>{counts.waiting}</b> needs you
            </button>
          )}
        </div>
      )}

      <label className="ws-phone__search">
        <SearchIcon size="lg" aria-hidden="true" />
        <input
          ref={searchRef}
          type="search"
          aria-label="Filter workspaces"
          enterKeyHint="search"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          // The results are already on screen; Search just puts the keyboard away.
          onKeyDown={(event) => { if (event.key === 'Enter' && !isImeComposing(event)) event.currentTarget.blur(); }}
          placeholder="Search workspaces, paths, threads"
        />
        {query && (
          <button type="button" aria-label="Clear" onClick={() => { onQueryChange(''); searchRef.current?.focus(); }}>
            <CloseIcon size="lg" aria-hidden="true" />
          </button>
        )}
      </label>

      {trimmed && visible.length > 0 && (
        <p className="ws-phone__note" role="status">
          {plural(visible.length, 'workspace')}
          {matchedThreads > 0 && ` · ${plural(matchedThreads, 'matching thread')}`}
        </p>
      )}

      {cards.length === 0 && archivedCards.length === 0 ? (
        <EmptyState onNew={onNew} />
      ) : (
        <>
          {pinned.length > 0 && (
            <section aria-labelledby="workspaces-pinned">
              <h2 className="ws-phone__section">
                <span id="workspaces-pinned">Pinned</span>
                <span className="ws-phone__section-count">{pinned.length}</span>
              </h2>
              <ul className="ws-phone__list">{pinned.map((card) => renderRow(card))}</ul>
            </section>
          )}
          {recent.length > 0 && (pinned.length > 0 ? (
            <section aria-labelledby="workspaces-recent">
              <h2 className="ws-phone__section">
                <span id="workspaces-recent">Recent</span>
                <span className="ws-phone__section-count">{recent.length}</span>
              </h2>
              <ul className="ws-phone__list">{recent.map((card) => renderRow(card))}</ul>
            </section>
          ) : (
            <ul className="ws-phone__list" data-flat="" aria-label="Workspaces">{recent.map((card) => renderRow(card))}</ul>
          ))}
          {visible.length === 0 && cards.length > 0 && <p className="ws-phone__empty">{emptyText}</p>}

          <nav className="ws-phone__foot" aria-label="More workspaces">
            {archivedCards.length > 0 && (
              <>
                <button
                  type="button"
                  className="ws-phone__link"
                  aria-expanded={showArchived}
                  onClick={() => setShowArchived((open) => !open)}
                >
                  <ArchiveIcon size="lg" aria-hidden="true" />
                  Archived workspaces
                  <span className="ws-phone__link-end">
                    {trimmed ? `${archived.length}/${archivedCards.length}` : archivedCards.length}
                    <ChevronDownIcon aria-hidden="true" data-open={showArchived || undefined} className="ws-phone__chevron" />
                  </span>
                </button>
                {showArchived && archived.length > 0 && (
                  <ul className="ws-phone__list" aria-label="Archived workspaces">{archived.map((card) => renderRow(card, true))}</ul>
                )}
              </>
            )}
            <button type="button" className="ws-phone__link" onClick={() => onNav('trash')}>
              <TrashIcon size="lg" aria-hidden="true" />
              Trash
              <span className="ws-phone__link-end"><ChevronRightIcon aria-hidden="true" /></span>
            </button>
          </nav>
        </>
      )}

      <MenuPresence>{menu && menuProject && (
        <ContextMenu
          key={menuOpenKey(menu)}
          x={menu.x}
          y={menu.y}
          anchor={menu.row}
          onClose={() => setMenu(null)}
          sections={buildWorkspaceRowContextMenu({ project: menuProject, actions: rowActions })
            .map((section): MenuSection => ({
              ...section,
              items: section.items.filter((item) => !menuProject.archivedAt || !ARCHIVED_HIDES.has(item.id)),
            }))
            .filter((section) => section.items.length > 0)}
        />
      )}</MenuPresence>

      <BottomSheet open={!!(sheet && sheetCard && sheetProject)} onClose={closeSheet} labelledBy={SHEET_TITLE_ID}>
        {sheet && sheetCard && sheet.view === 'rename' && (
          <form onSubmit={(event) => { event.preventDefault(); commitRename(); }}>
            <div className="ui-sheet__section">
              <h2 className="ui-sheet__title" id={SHEET_TITLE_ID}>Rename workspace</h2>
              <input
                ref={renameRef}
                className="ws-phone__field"
                aria-label="Workspace name"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                enterKeyHint="done"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
              />
              {sheetCard.cwd && (
                <p className="ws-phone__field-note">Only its name in Michi changes; the folder stays where it is.</p>
              )}
            </div>
            <div className="ui-sheet__buttons">
              <Button onClick={closeSheet}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={!draft.trim()}>Save</Button>
            </div>
          </form>
        )}
        {sheet && sheetCard && sheet.view === 'delete' && (
          <>
            <div className="ui-sheet__section">
              <span className="ws-phone__danger-icon" aria-hidden="true"><TrashIcon size={22} /></span>
              <h2 className="ui-sheet__title" id={SHEET_TITLE_ID}>Delete “{sheetCard.name}”?</h2>
              <p className="ui-sheet__body">{deleteExplanation(sheetCard)}</p>
            </div>
            <div className="ui-sheet__buttons" data-stacked="">
              <Button variant="primary" danger onClick={confirmDelete}>Delete workspace</Button>
              <Button ref={keepRef} onClick={closeSheet}>Cancel</Button>
            </div>
          </>
        )}
      </BottomSheet>
    </div>
  );
}
