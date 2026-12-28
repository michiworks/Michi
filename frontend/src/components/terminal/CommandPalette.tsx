import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useChatStore, useChatNodesSnapshot, selectAllChats } from '../../state/chatStore';
import { isSidebarConversationNode, isVisibleConversationNode } from '../../state/conversationVisibility';
import { buildCommands, commandScore, matchRanges, nameMatches, rankCommands, selectRecentThreads, Command, CommandGroup, PageId } from '../../state/commands';
import { addToHomeDraft } from '../../state/homeDraft';
import { workspacesByRecentUse } from '../../state/home/homeWorkspaceOrder';
import { useNodeSearch } from '../../state/useNodeSearch';
import { useStructureComplete } from '../../state/structureCompleteness';
import { type NodeGroupedResult, type NodeGroupedSnippet } from '../../services/api';
import { relativeTime } from '../../lib/relativeTime';
import { openBotConversation } from '../../state/bots/botDestination';
import { ModalShell } from '../ui/ModalShell';
import { MenuItem } from '../ui/Popover';
import { Marked, usePaletteList } from '../ui/paletteList';
import { CommandGlyph } from './commandIcons';
import { RetryIcon } from './icons';
import { kbd } from '../../lib/platform';
import { TreePrefetchContext, TREE_PREFETCH_INTENT_MS } from '../../state/treePrefetch';
import { isSystemWorkspace, systemWorkspaceIds, withoutSystemWorkspaces } from '../../state/assistant/systemWorkspace';
import { useCompanion, useCompanionAssistant } from '../../state/companion/companionStore';
import { useCompanionName } from '../../state/companion/companionName';
import { useBackendConnections } from '../../state/useBackendConnections';
import { backendConnectionIdForWorkspace, projectConnectionId, remoteConnectionIdsOf } from '../../config/backendConnections';
import { pageMatchesQuery, usePageDirectory } from '../../state/pages/pageDirectory';
import { useScheduledJobs } from './scheduled/useScheduledJobs';
import { describeSchedule } from './scheduled/scheduleModel';
import { requestScheduledJobDetail } from './scheduled/scheduledNav';
import { workspaceRemoteNote } from '../WorkspaceLocation';
import { revealWorkspaceEvent } from '../../state/appEvents';
import { isImeComposing } from '../../lib/ime';
import { searchSettings } from './rail/settingsSearch';
import { requestSettings } from './rail/settingsRequests';
import { settingsGroupTitle, shownSettingsPages } from './rail/settingsPages';
import { getElectron } from '../../lib/electronBridge';
import { useCommandContext } from './useCommandContext';
import { openCompanionPanel } from '../../state/companion/companionPanel';
import { useKeymap } from '../../state/keymap';
import { useWorkflowsSettingsShown } from '../../state/workflowScriptsAvailability';
import { findTreeIdForNode } from '../../state/tree';
import { nodeAttention, nodeOpenState, subtreeAttention, subtreeOpenState } from '../../state/sidebarSelectors';
import { useWaitingOnYouNodeIds } from '../../state/attention/waitingNodes';
import { useRunningWorkNodeIds } from '../../state/runningWork';

// The palette's sections, in the order they show: render, highlight, ↑/↓,
// ⌘1–9 and Enter all follow it. An empty query shows Recent, Navigate and
// Actions; typing shows the rest and hides Recent, with Workspaces first
// (owner 2026-12-26), then Chats and the Messages (owner 2026-12-24). Words
// that match nothing get the last section alone.
const SECTIONS: ReadonlyArray<readonly [CommandGroup, string]> = [
  ['workspace', 'Workspaces'],
  ['chat', 'Chats'],
  ['this-chat', 'This chat'],
  ['recent', 'Recent'],
  ['nav', 'Navigate'],
  ['action', 'Actions'],
  ['setting', 'Settings'],
  ['page', 'Pages'],
  ['scheduled', 'Scheduled'],
  ['fallback', 'Use it anyway'],
];

// At most this many characters stand before a snippet's first match, so the
// match shows on the line instead of past its ellipsis.
const SNIPPET_LEAD = 28;

/** A backend snippet as one line to read: markdown's marks and table rules dropped. */
function snippetText(html: string): string {
  return html
    .replace(/\*\*|__|`/g, '')
    .replace(/(?:\|\s*:?-{3,}:?\s*)+\|?/g, ' ')
    .replace(/\s*(?:\|\s*)+/g, ' · ')
    .replace(/(^|\s)(?:#{1,6}|[-*])\s+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** That line with the words before its first match cut short. */
function snippetLine(html: string): string {
  const line = snippetText(html);
  const first = line.indexOf('<mark>');
  if (first <= SNIPPET_LEAD) return line;
  // A cut inside a word moves on to the word's end.
  let start = first - SNIPPET_LEAD;
  const space = line.indexOf(' ', start);
  if (space >= 0 && space < first && space - start <= 12) start = space + 1;
  return `…${line.slice(start)}`;
}

/**
 * The one sentence a conversation's row shows (owner 2026-12-23): of the
 * snippets the backend sent, the one whose match stands nearest its start;
 * the first of equals.
 */
function leadSnippet(result: NodeGroupedResult): NodeGroupedSnippet | undefined {
  let lead: NodeGroupedSnippet | undefined;
  let leadAt = Number.POSITIVE_INFINITY;
  for (const snippet of result.snippets) {
    const at = snippetText(snippet.snippet).indexOf('<mark>');
    const rank = at < 0 ? Number.MAX_SAFE_INTEGER : at;
    if (rank < leadAt) { lead = snippet; leadAt = rank; }
  }
  return lead;
}

/** Render a snippet containing `<mark>…</mark>` tags from the backend. */
function renderHtmlSnippet(html: string): React.ReactNode {
  // Split on <mark>…</mark> tags to produce React elements.
  const parts: React.ReactNode[] = [];
  let remaining = html;
  let key = 0;
  while (remaining.length > 0) {
    const openIdx = remaining.indexOf('<mark>');
    if (openIdx === -1) {
      parts.push(remaining);
      break;
    }
    if (openIdx > 0) parts.push(remaining.slice(0, openIdx));
    const afterOpen = remaining.slice(openIdx + '<mark>'.length);
    const closeIdx = afterOpen.indexOf('</mark>');
    if (closeIdx === -1) {
      parts.push(remaining);
      break;
    }
    parts.push(
      <mark key={key++} className="palette-match">
        {afterOpen.slice(0, closeIdx)}
      </mark>
    );
    remaining = afterOpen.slice(closeIdx + '</mark>'.length);
  }
  return parts;
}

/** A row of the message results: a conversation, and the sentence of it the row shows. */
type MessageRow = { result: NodeGroupedResult; snippet?: NodeGroupedSnippet };

/** What a conversation's row says at its end in place of a time. */
type RowState = 'running' | 'needs-you' | null;

export function openWorkspaceFromPalette(
  projectId: string,
  actions: {
    selectProject: (projectId: string) => void;
    setPage: (page: PageId) => void;
    onClose: () => void;
  },
) {
  actions.selectProject(projectId);
  // Home has no row of its own in the sidebar: the list shows the workspace from its header.
  revealWorkspaceEvent.dispatch({ projectId });
  actions.setPage('home');
  actions.onClose();
}

const OPENING_ROWS = new Set(['companion.ask']);

/** Settings rows the palette lists at most; the Settings window's search lists the rest. */
const SETTING_ROWS = 5;
const CHAT_ROWS = 5;
/** Workspaces stand above the chats, so they are capped too; ⌘O lists them all. */
const WORKSPACE_ROWS = 5;
/** Pages and scheduled jobs are capped as chats are; the Pages and Scheduled areas list the rest. */
const PAGE_ROWS = 5;
const JOB_ROWS = 5;

export default function CommandPalette({
  onClose,
  setPage,
  activePage,
}: {
  onClose: () => void;
  setPage: (p: PageId) => void;
  activePage: PageId;
}) {
  const store = useChatStore();
  const { activeProject, projects, revealNode, selectProject, activateTree, agentStatus } = store;
  const nodesSnapshot = useChatNodesSnapshot();
  const getContext = useCommandContext(activePage, setPage, onClose, store, (id) => nodesSnapshot[id]);
  const context = getContext();
  const { companion } = context;
  const keymap = useKeymap();
  const botModeEnabled = context.botModeEnabled;
  // In Bot mode a Bot's conversation opens there (D13): its task or a branch in the current Bot's right
  // panel, a main chat as that Bot. From any other area, and for one Bot mode has not read, it opens the way
  // a notification or a link opens it (revealNode: the Bots area, owner 2026-12-18), with no
  // workspace switch here. Every row that opens a conversation asks here first; any other
  // conversation opens as it always has.
  const inBotMode = botModeEnabled && activePage === 'bots';
  const openInBotMode = useCallback((nodeId: string, messageId?: string): boolean => {
    if (!botModeEnabled) return false;
    if (!(inBotMode && openBotConversation(nodeId, { messageId }))) {
      if (!nodesSnapshot[nodeId]?.botId) return false;
      revealNode(nodeId, { messageId });
    }
    onClose();
    return true;
  }, [botModeEnabled, inBotMode, nodesSnapshot, revealNode, onClose]);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Debounce the query so we don't re-scan on every keystroke.
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query), 200);
    return () => clearTimeout(t);
  }, [query]);

  // The assistant's system workspace is never offered: not as a workspace,
  // a chat or a search hit. Navigation (revealNode) still resolves it.
  // The conversation's own workspace counts too: search can find its
  // messages before this window has loaded that workspace.
  const companionState = useCompanion();
  const assistant = useCompanionAssistant();
  const assistantWorkspaceId = assistant.info?.workspaceId ?? companionState.snapshot?.conversation?.workspaceId ?? null;
  const userProjects = useMemo(() => withoutSystemWorkspaces(projects), [projects]);
  const hiddenWorkspaceIds = useMemo(() => {
    const ids = systemWorkspaceIds(projects);
    return assistantWorkspaceId && !ids.has(assistantWorkspaceId) ? new Set([...ids, assistantWorkspaceId]) : ids;
  }, [projects, assistantWorkspaceId]);

  // Server-side FTS search — node-grouped, time-sorted, with breadcrumbs.
  // Each result is one unique node with up to 3 best-matching snippets.
  // Every backend whose workspaces this window shows is asked, the remote
  // ones only while connected (useNodeSearch).
  const searchBackends = useMemo(() => projects.map((p) => backendConnectionIdForWorkspace(p.id)), [projects]);
  const [searchAttempt, setSearchAttempt] = useState(0);
  const retrySearch = useCallback(() => setSearchAttempt((attempt) => attempt + 1), []);
  const nodeSearch = useNodeSearch(debouncedQuery, searchBackends, searchAttempt);
  const structureComplete = useStructureComplete();
  const nodeResults = useMemo(
    () => nodeSearch.nodes.filter((r) => !hiddenWorkspaceIds.has(r.workspaceId) && isVisibleConversationNode(nodesSnapshot[r.nodeId])),
    [nodeSearch.nodes, hiddenWorkspaceIds, nodesSnapshot],
  );

  // One row per conversation: Enter and a click open the sentence it shows.
  const messageRows = useMemo<MessageRow[]>(
    () => nodeResults.map((result) => ({ result, snippet: leadSnippet(result) })),
    [nodeResults],
  );

  /** Navigate to a node-grouped search result: its node, or one message in it. */
  const navigateToNodeResult = useCallback((r: NodeGroupedResult, messageId?: string) => {
    if (openInBotMode(r.nodeId, messageId)) return;
    revealNode(r.nodeId, { workspaceId: r.workspaceId, messageId });
    onClose();
  }, [revealNode, onClose, openInBotMode]);

  const allChats = useMemo(() => {
    const projectsById = new Map(userProjects.map(project => [project.id, project]));
    const activityByProject = new Map(userProjects.map(project => [project.id,
      new Map(project.trees.map(tree => [tree.id, tree.lastActiveAt ?? tree.createdAt])),
    ]));
    return selectAllChats({ projects: userProjects, nodes: nodesSnapshot }).map(chat => {
      const project = projectsById.get(chat.projectId);
      const treeId = project && project.trees.length > 0 ? findTreeIdForNode(chat.id, project) : null;
      const node = nodesSnapshot[chat.id];
      return { ...chat, lastActiveAt: (treeId ? activityByProject.get(chat.projectId)?.get(treeId) : undefined)
        ?? node?.lastCompletedAt ?? node?.lastAssistantAt ?? 0 };
    });
  }, [userProjects, nodesSnapshot]);

  // Live workspaces offered as direct jump targets — exclude deleted/archived
  // and the currently-active one (jumping to where you already are is a no-op).
  const connections = useBackendConnections();
  // Most recently used first, the order Home's workspace chip uses; taken once,
  // when the palette opens, so the list holds still while it is open (UX-IA-06).
  const [workspaceRank] = useState(() => new Map(workspacesByRecentUse(userProjects, nodesSnapshot, null).map((p, i) => [p.id, i])));
  const workspaces = useMemo(
    () =>
      userProjects
        .filter((p) => !p.deletedAt && !p.archivedAt && p.id !== activeProject?.id)
        .sort((a, b) => (workspaceRank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (workspaceRank.get(b.id) ?? Number.MAX_SAFE_INTEGER))
        .map((p) => ({ id: p.id, name: p.name, remoteNote: workspaceRemoteNote(p.backendConnectionId, connections) })),
    [userProjects, activeProject, connections, workspaceRank],
  );
  const name = useCompanionName();
  const switchWorkspace = useCallback(
    (projectId: string) => {
      openWorkspaceFromPalette(projectId, { selectProject, setPage, onClose });
    },
    [selectProject, setPage, onClose],
  );

  // With the assistant's hidden workspace active (its conversation opened as
  // a pane) the palette offers none of that workspace's threads: archiving
  // the assistant's thread would start a new conversation behind the panel.
  const threadProject = isSystemWorkspace(activeProject) ? null : activeProject;

  // Recent: the latest threads across the user's workspaces, less the one on
  // screen (opening it again changes nothing).
  const shownTreeId = activePage === 'dashboard' ? threadProject?.activeTreeId ?? null : null;
  const recentThreads = useMemo(
    () => selectRecentThreads(userProjects.filter((p) => !hiddenWorkspaceIds.has(p.id)), nodesSnapshot, {
      exclude: threadProject && shownTreeId ? { projectId: threadProject.id, treeId: shownTreeId } : null,
    }),
    [userProjects, hiddenWorkspaceIds, nodesSnapshot, threadProject, shownTreeId],
  );
  // As the sidebar opens a thread: its workspace first, then the thread with
  // the panes it last had.
  const activeProjectId = activeProject?.id ?? null;
  const openThread = useCallback((projectId: string, treeId: string) => {
    if (projectId !== activeProjectId) selectProject(projectId);
    activateTree(treeId, projectId);
    setPage('dashboard');
    onClose();
  }, [activeProjectId, selectProject, activateTree, setPage, onClose]);

  const cmds = useMemo<Command[]>(() => buildCommands({
    ...context, allChats, workspaces, switchWorkspace, openBotConversation: openInBotMode,
    recentThreads, openThread,
  }, keymap), [context, allChats, workspaces, switchWorkspace, openInBotMode, recentThreads, openThread, keymap]);
  // Settings by name or by the words Settings' own search knows (its index,
  // settingsSearch.ts), over the pages this window lists. Picking one opens
  // Settings there and points at the setting, as a pick in Settings does.
  const scriptWorkflows = useWorkflowsSettingsShown();
  const customAgents = agentStatus?.customAgentsEnabled === true;
  const settingRows = useMemo<Command[]>(() => {
    const words = query.trim();
    if (words.length < 2) return [];
    const letters = words.split(/\s+/).filter((word) => word.length === 1).join(' ');
    const electron = getElectron();
    // Keyboard shortcuts lists commands, and their own rows here show their keys.
    const pages = shownSettingsPages({ app: !!electron, customAgents, scriptWorkflows }).filter((page) => page !== 'shortcuts');
    return searchSettings(words, pages, settingsGroupTitle, { name, vibrancy: !!electron?.hasVibrancy, runtime: agentStatus?.runtime })
      .map((result): Command => {
        // Where it is, less the group the Settings window lists its page under; nothing when that is its name.
        const where = result.path.split(' › ').slice(1).join(' › ');
        return {
          id: `setting.${result.page}.${result.group ?? ''}.${result.label}`,
          group: 'setting',
          icon: 'settings',
          label: result.label,
          ...(where && where !== result.label ? { where } : {}),
          run: () => requestSettings(result.page, result.label),
          // Settings' search finds a word anywhere; here, as for every row, each word starts one.
          meta: [result.description, result.group, ...(result.keywords ?? [])].filter(Boolean).join(' · '),
        };
      })
      // A letter alone counts only in the name: the words a setting is found by are many.
      .filter((row) => commandScore(row, words) !== null && (!letters || commandScore({ ...row, meta: undefined, where: undefined }, letters) !== null))
      .slice(0, SETTING_ROWS)
      .map(({ meta: _words, ...row }) => row);
  }, [query, customAgents, scriptWorkflows, name, agentStatus?.runtime]);
  // Typing also finds the open workspace's pages (the page directory the page picker and @ read, matched
  // as they match: pageMatchesQuery) and scheduled jobs by name (owner 2026-12-23). Neither is read or
  // listed while the box is empty.
  const typed = query.trim().length > 0;
  const pageConnectionId = activeProject ? projectConnectionId(activeProject) : null;
  const directory = usePageDirectory({ backendConnectionId: pageConnectionId, workspaceId: activeProject?.id ?? null, enabled: typed });
  const pageRows = useMemo<Command[]>(() => {
    if (!typed || !activeProject || !pageConnectionId) return [];
    return (directory.entries ?? [])
      .filter((entry) => pageMatchesQuery(entry, query))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, PAGE_ROWS)
      .map((entry) => ({
        id: `page.${entry.id}`, group: 'page' as const, icon: 'pages' as const, label: entry.title || 'Untitled page', kind: 'Page',
        run: () => { store.openPagePane({ pageId: entry.id, workspaceId: entry.workspaceId, backendConnectionId: pageConnectionId, title: entry.title }); },
      }));
  }, [typed, query, directory.entries, activeProject, pageConnectionId, store]);
  const jobConnectionIds = useMemo(() => remoteConnectionIdsOf(projects.filter((project) => !project.deletedAt && !project.system)), [projects]);
  const { jobs } = useScheduledJobs(jobConnectionIds);
  const jobRows = useMemo<Command[]>(() => {
    if (!typed) return [];
    return jobs
      .map((job) => ({
        id: `scheduled.${job.id}`, group: 'scheduled' as const, icon: 'clock' as const, label: job.name,
        // How often it runs, as its row on the Scheduled page says it.
        kind: describeSchedule(job.schedule),
        // The job opens on the Scheduled page, as its sidebar row opens it.
        run: () => { requestScheduledJobDetail(job.id); setPage('scheduled'); },
      }))
      // By its name alone: not its workspace, prompt or steps.
      .flatMap((row) => { const score = commandScore(row, query); return score === null ? [] : [{ row, score }]; })
      .sort((a, b) => b.score - a.score)
      .slice(0, JOB_ROWS)
      .map(({ row }) => row);
  }, [typed, query, jobs, setPage]);
  // In the order the rows show, section by section: the highlight, ↑/↓, the
  // ⌘1–9 numbers and Enter all index this list.
  const matched = useMemo(() => {
    const q = query.trim();
    // Best first, so each section below lists its rows best first.
    const base = q ? rankCommands(cmds, query) : cmds;
    const shown = base.filter((c) => {
      // The empty view is Recent, then Navigate and Actions. Workspace jumps
      // and chats are search-only: typing surfaces them (filtered by the
      // query) and the Chats rows then cover what Recent listed.
      if (!q && (c.group === 'workspace' || c.group === 'chat')) return false;
      if (q && c.group === 'recent') return false;
      return true;
    });
    // Settings' search has ranked its own rows; pages and jobs come matched and capped.
    shown.push(...settingRows, ...pageRows, ...jobRows);
    return SECTIONS.flatMap(([group]) => {
      const rows = shown.filter((c) => c.group === group);
      if (group === 'chat') return rows.slice(0, CHAT_ROWS);
      if (group !== 'workspace') return rows;
      // The one named exactly as typed comes first, so the cap never drops it.
      const named = (c: Command) => c.label.toLowerCase() === q.toLowerCase();
      return [...rows.filter(named), ...rows.filter((c) => !named(c))].slice(0, WORKSPACE_ROWS);
    });
  }, [cmds, query, settingRows, pageRows, jobRows]);
  const showRecents = !query.trim();
  // Messages are searched once typing pauses; until they answer, nothing is known not to match.
  const searching = debouncedQuery !== query || nodeSearch.status === 'loading';
  // Nor while the window shows a first screen: its older threads are still loading.
  const stillLoading = searching || !structureComplete;
  const nothingFound = !showRecents && matched.length === 0 && nodeResults.length === 0 && !stillLoading;
  // A failed message search is not "no matches": it says so where the
  // messages would be, with a Retry row after every other row.
  const searchFailed = !showRecents && !searching && nodeSearch.status === 'error';
  // Words that found nothing can still start something: a thread, or a
  // question to the agent, with the words left in the composer to review.
  const hasActiveProject = !!activeProject;
  const words = query.trim();
  // The words go to Home's composer, unsent, for the user to finish and send.
  const startWith = useCallback((text: string) => { addToHomeDraft(text); setPage('home'); }, [setPage]);
  const fallbackRows = useMemo<Command[]>(() => {
    if (!nothingFound || !words) return [];
    return [
      ...(hasActiveProject ? [{
        id: 'fallback.thread', group: 'fallback', icon: 'plus', label: `Start “${words}”`,
        run: () => startWith(words),
      } satisfies Command] : []),
      ...(companion ? [{
        id: 'fallback.ask', group: 'fallback', icon: 'chat', label: `Ask ${companion.name}: “${words}”`,
        run: () => openCompanionPanel({ tab: 'chat', draft: words, focusComposer: true }),
      } satisfies Command] : []),
    ];
  }, [nothingFound, words, hasActiveProject, companion, startWith]);
  const visible = fallbackRows.length > 0 ? fallbackRows : matched;
  // Typed words can always start a thread (owner 2026-12-23): Start is the
  // list's last row, held at its foot. With nothing found it is the first of
  // the rows above instead.
  const startRow = !!words && hasActiveProject && fallbackRows.length === 0;

  // The Messages rows stand right after the Workspaces and Chats rows, which lead the list.
  const shownMessages = showRecents ? 0 : messageRows.length;
  const leadCount = visible.filter((c) => c.group === 'workspace' || c.group === 'chat').length;
  const commandRow = (i: number) => (i < leadCount ? i : i + shownMessages);
  /** The row at a list index: a command, or one of the Messages rows. */
  const rowAt = (idx: number): { command?: Command; message?: MessageRow } => {
    if (idx < leadCount) return { command: visible[idx] };
    if (idx < leadCount + shownMessages) return { message: messageRows[idx - leadCount] };
    return { command: visible[idx - shownMessages] };
  };
  const totalRows = visible.length + shownMessages;
  const prefetchTree = React.useContext(TreePrefetchContext);
  const activeRow = rowAt(active);
  const activeCommand = activeRow.command;
  const prefetchNodeId = activeCommand
    ? activeCommand.prefetchNodeId ?? (activeCommand.group === 'chat' ? activeCommand.id.slice('chat.'.length) : undefined)
    : activeRow.message?.result.nodeId;

  // A conversation's row ends in its state, from what the sidebar's rows read
  // (nodeAttention, nodeOpenState): Needs you before Running, and its time
  // for anything else. A Recent row is a thread, so it speaks for its
  // branches as a folded thread row does.
  const questions = useWaitingOnYouNodeIds();
  const workRunning = useRunningWorkNodeIds();
  const nodeState = useCallback((nodeId: string, edges?: Parameters<typeof subtreeAttention>[1]): RowState => {
    const now = Date.now();
    const attention = (id: string) => nodeAttention(id, nodesSnapshot[id], null, now, questions);
    const open = (id: string) => nodeOpenState(id, [], null, nodesSnapshot[id]?.status ?? 'idle', workRunning.has(id));
    if (!edges) return attention(nodeId) === 'waiting' ? 'needs-you' : open(nodeId) === 'streaming' ? 'running' : null;
    const alive = (id: string) => !nodesSnapshot[id]?.deletedAt && isSidebarConversationNode(nodesSnapshot[id]);
    if (subtreeAttention(nodeId, edges, alive, attention) === 'waiting') return 'needs-you';
    return subtreeOpenState(nodeId, edges, alive, open) === 'streaming' ? 'running' : null;
  }, [nodesSnapshot, questions, workRunning]);
  const recentById = useMemo(() => new Map(recentThreads.map((t) => [`recent.${t.projectId}.${t.treeId}`, t])), [recentThreads]);
  const rowState = (c: Command): RowState => {
    if (c.group === 'chat') return nodeState(c.id.slice('chat.'.length));
    const thread = c.group === 'recent' ? recentById.get(c.id) : undefined;
    return thread ? nodeState(thread.rootNodeId, projects.find((project) => project.id === thread.projectId)?.edges ?? []) : null;
  };

  // ⌘1–9 run the first nine rows. Their numbers show only while the modifier
  // is held, in place of what those rows end with (owner 2026-12-23); a row's
  // own shortcut shows at rest. Letting go, or the window losing focus, takes
  // them away.
  const [modHeld, setModHeld] = useState(false);
  useEffect(() => {
    const sync = (event: KeyboardEvent) => setModHeld(event.metaKey || event.ctrlKey);
    const release = () => setModHeld(false);
    window.addEventListener('keydown', sync, true);
    window.addEventListener('keyup', sync, true);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('keydown', sync, true);
      window.removeEventListener('keyup', sync, true);
      window.removeEventListener('blur', release);
    };
  }, []);
  useEffect(() => {
    if (!prefetchNodeId) return;
    const timer = setTimeout(() => prefetchTree(prefetchNodeId), TREE_PREFETCH_INTENT_MS);
    return () => clearTimeout(timer);
  }, [prefetchNodeId, prefetchTree]);

  // Reset the active highlight whenever the query changes, onto the best
  // match, so the user can type a filter term and immediately press Enter to
  // run it. With a workspace listed that is the first one, the list's top row
  // (owner 2026-12-26). With none, a chat whose name holds the words comes
  // first, then the first Messages row unless a command's name holds them
  // (owner 2026-12-24). Otherwise each section lists its rows best first, so
  // the best is one of the sections' first rows.
  // Keyed on the index, not on `visible`: a reply streaming in any pane gives
  // `visible` a new identity many times a second, and resetting on each one
  // put the highlight (and the list's scroll) back on the first row.
  const bestIdx = useMemo(() => {
    if (showRecents) return -1;
    if (visible[0]?.group === 'workspace') return 0;
    const chat = visible.findIndex((c) => c.group === 'chat' && nameMatches(c, query));
    if (chat !== -1) return chat;
    if (shownMessages > 0 && !visible.some((c) => c.group !== 'chat' && c.group !== 'fallback' && nameMatches(c, query))) return leadCount;
    let best = 0;
    let bestScore = -1;
    visible.forEach((c, i) => {
      if (i > 0 && visible[i - 1].group === c.group) return;
      const score = commandScore(c, query) ?? -1;
      if (score > bestScore) {
        best = i;
        bestScore = score;
      }
    });
    return commandRow(best);
    // commandRow reads leadCount and shownMessages, both listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showRecents, visible, query, leadCount, shownMessages]);
  // The empty palette opens on the newest Recent thread; with none, on Ask
  // <name>, as it did when it came first in the list. Any other row starts
  // at the top.
  const openingIdx = useMemo(
    () => (showRecents && visible[0]?.group !== 'recent' ? Math.max(0, visible.findIndex((c) => OPENING_ROWS.has(c.id))) : 0),
    [showRecents, visible],
  );
  useEffect(() => {
    setActive(bestIdx >= 0 ? bestIdx : openingIdx);
  }, [query, bestIdx, openingIdx]);

  const retryRow = searchFailed ? totalRows : -1;
  const startIdx = startRow ? totalRows + (searchFailed ? 1 : 0) : -1;
  const rowCount = totalRows + (searchFailed ? 1 : 0) + (startRow ? 1 : 0);
  // While the words are still being looked for, Start alone is not what Enter
  // means: it shows without the highlight and Enter leaves it be. A click runs it.
  const startWaits = startRow && stillLoading && totalRows === 0;
  // Read the index as it is now: in the render a query changes, the stale one
  // would undo the highlight the effect above just set.
  useEffect(() => {
    if (active >= rowCount) setActive((i) => (i >= rowCount ? 0 : i));
  }, [rowCount, active]);

  const { listRef, pointerSetActive, syncClipped } = usePaletteList({
    active, count: totalRows, view: `${startRow ? 'start' : ''}:${query}`, onActive: setActive,
  });

  const runRowAtIndex = useCallback(
    (idx: number) => {
      if (idx < 0 || idx >= totalRows) return;
      const { command, message } = rowAt(idx);
      if (command) {
        command.run();
        onClose();
      } else if (message) navigateToNodeResult(message.result, message.snippet?.messageId);
    },
    // rowAt reads visible, messageRows, leadCount and shownMessages.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visible, messageRows, leadCount, shownMessages, totalRows, onClose, navigateToNodeResult],
  );

  const runStart = useCallback(() => { startWith(words); onClose(); }, [startWith, words, onClose]);
  const runActiveRow = useCallback(() => {
    if (active === retryRow) retrySearch();
    else if (active === startIdx) { if (!startWaits) runStart(); }
    else runRowAtIndex(active);
  }, [runRowAtIndex, active, retryRow, retrySearch, startIdx, startWaits, runStart]);

  /** A row's end: its ⌘ number while the modifier is held, else what it ends with at rest. */
  const quickKey = (idx: number) => (modHeld && !showRecents && idx < 9 ? kbd('mod', String(idx + 1)) : null);
  const stateEnd = (state: RowState, at: number | undefined) => (state
    ? <span className="palette-state" data-state={state}>{state === 'running' ? 'Running' : 'Needs you'}</span>
    : at !== undefined ? <span className="palette-state palette-time">{relativeTime(at)}</span> : null);

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e)) return;
    const isModifier = e.metaKey || e.ctrlKey;
    if (!showRecents && isModifier && !e.shiftKey && !e.altKey && e.key >= '1' && e.key <= '9') {
      e.preventDefault();
      const targetIdx = parseInt(e.key, 10) - 1;
      runRowAtIndex(targetIdx);
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(rowCount - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      runActiveRow();
    }
  };

  // One row per conversation, newest first, in two lines: where it hangs
  // and its name, then one sentence that matched. The row opens that sentence.
  const messageList = !showRecents && nodeResults.length > 0 && (
    <ul className="michi-menu-list" aria-label="Messages">
      <li aria-hidden="true" className="michi-menu-section">
        Messages · {nodeResults.length} chat{nodeResults.length !== 1 ? 's' : ''}
      </li>
      {messageRows.map(({ result: nr, snippet }, ni) => {
        const rowIdx = leadCount + ni;
        const quick = quickKey(rowIdx);
        const more = nr.totalMatches - 1;
        const crumbs = nr.breadcrumb.length > 0 ? nr.breadcrumb : [nr.nodeTitle ?? 'Untitled'];
        const title = crumbs[crumbs.length - 1];
        return (
          <MenuItem
            key={nr.nodeId}
            className="palette-hit"
            active={rowIdx === active}
            onMouseMove={(e) => pointerSetActive(rowIdx, e)}
            onClick={() => navigateToNodeResult(nr, snippet?.messageId)}
          >
            <CommandGlyph name="chat" />
            {/* The parents give way before the name does (Menu.css). */}
            <span className="palette-hit__title">
              {crumbs.length > 1 ? <span className="palette-crumb">{crumbs.slice(0, -1).map((seg) => `${seg} / `).join('')}</span> : null}
              <span className="palette-hit__name"><Marked text={title} ranges={matchRanges(title, query)} /></span>
            </span>
            <span className="palette-hit__end">
              {quick ? <span className="michi-menu-keys">{quick}</span> : <>
                <span className="michi-menu-caption michi-menu-where palette-ws">{nr.workspaceName}</span>
                {stateEnd(nodeState(nr.nodeId), nr.lastMessageAt)}
              </>}
            </span>
            {snippet ? <span className="palette-hit__line">{renderHtmlSnippet(snippetLine(snippet.snippet))}</span> : null}
            {more > 0 ? <span className="palette-more">+{more} more</span> : null}
          </MenuItem>
        );
      })}
    </ul>
  );

  return (
    // No title bar or close button: Esc and a click on the scrim close it.
    // The name stays for assistive tech (and the E2E specs that find it).
    <ModalShell
      open
      onClose={onClose}
      aria-label="Command palette"
      width={720}
      maxHeight="min(78vh, 720px)"
      anchor="top"
      motion="enter"
    >
        <div className="palette-prompt">
          <input
            ref={inputRef}
            className="palette-input"
            // The placeholder goes once words are typed: the field keeps a name.
            aria-label="Search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKey}
            placeholder="Find or do anything"
          />
        </div>

        {/* Rows are the shared menu rows (MenuItem + .michi-menu-scope), each
            with its icon on the heading's edge. */}
        <div
          ref={listRef}
          style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}
          className="hide-sb michi-menu-scope"
          data-menu="palette"
          data-start={startRow || undefined}
          onScroll={syncClipped}
        >
          {matched.length === 0 && nodeResults.length === 0 && !searchFailed && (
            <div className="palette-empty" role="status">
              {showRecents ? 'No commands available'
                : stillLoading ? 'Searching…' : `No matches for “${words}”`}
            </div>
          )}
          {SECTIONS.map(([g, label]) => {
            const rows = visible.filter((c) => c.group === g);
            // The Messages rows follow the Chats rows, with or without them.
            const after = g === 'chat' ? messageList : null;
            if (rows.length === 0) return after ? <React.Fragment key={g}>{after}</React.Fragment> : null;
            return (
              <React.Fragment key={g}>
                <ul className="michi-menu-list" aria-label={label}>
                  <li aria-hidden="true" className="michi-menu-section">{label}</li>
                  {rows.map((c) => {
                    const idx = commandRow(visible.indexOf(c));
                    const quick = quickKey(idx);
                    // One shape for every row: its name, then at the row's end
                    // the workspace it lives in, or what it is.
                    const where = c.where ?? (g === 'workspace' ? 'workspace' : undefined);
                    // A fallback row quotes the words; it did not match them.
                    const hits = showRecents || g === 'fallback' ? [] : matchRanges(c.label, query, [c.meta, c.where].filter((text): text is string => !!text));
                    return (
                      <MenuItem
                        key={c.id}
                        active={idx === active}
                        onMouseMove={(e) => pointerSetActive(idx, e)}
                        onClick={() => { c.run(); onClose(); }}
                      >
                        <CommandGlyph name={c.icon} />
                        <span className="michi-menu-label">
                          <Marked text={c.label} ranges={hits} />
                          {c.meta ? <span className="michi-menu-caption michi-menu-sublabel">{c.meta}</span> : null}
                        </span>
                        {quick ? <span className="michi-menu-keys">{quick}</span> : <>
                          {where ? <span className={g === 'chat' || g === 'recent' ? 'michi-menu-caption michi-menu-where palette-ws' : 'michi-menu-caption michi-menu-where'}>{where}</span> : null}
                          {c.kind ? <span className="palette-state">{c.kind}</span> : null}
                          {g === 'chat' || g === 'recent' ? stateEnd(rowState(c), c.at) : null}
                          {c.keys ? <span className="michi-menu-keys">{c.keys}</span> : null}
                        </>}
                      </MenuItem>
                    );
                  })}
                </ul>
              {after}
              </React.Fragment>
            );
          })}
          {searchFailed && <>
            <div className="palette-empty" role="alert">Couldn’t search messages</div>
            <ul className="michi-menu-list" aria-label="Messages">
              <MenuItem active={retryRow === active} onMouseMove={(e) => pointerSetActive(retryRow, e)} onClick={retrySearch}>
                <span className="michi-menu-glyph" aria-hidden="true"><RetryIcon size="lg" /></span>
                <span className="michi-menu-label">Retry</span>
              </MenuItem>
            </ul>
          </>}
        </div>
        {/* Start stays in view under the list, whose last rows fade out above it (Menu.css). */}
        {startRow && (
          <ul className="michi-menu-list michi-menu-scope palette-start" data-menu="palette-start" aria-label="Start">
            <MenuItem active={startIdx === active && !startWaits} onMouseMove={(e) => pointerSetActive(startIdx, e)} onClick={runStart}>
              <CommandGlyph name="plus" />
              <span className="michi-menu-label">Start “{words}”</span>
            </MenuItem>
          </ul>
        )}
    </ModalShell>
  );
}
