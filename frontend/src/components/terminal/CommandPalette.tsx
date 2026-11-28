import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useChatStore, useChatNodesSnapshot, selectAllChats } from '../../state/chatStore';
import { selectionActionState } from '../../lib/treeContextMenu';
import { isVisibleConversationNode } from '../../state/conversationVisibility';
import { threadDisplayTitle } from '../../state/displayTitle';
import { buildCommands, commandScore, matchRanges, rankCommands, selectRecentThreads, startNewCompanionConversation, Command, CommandGroup, PageId, type CompanionCommands, type MatchRange } from '../../state/commands';
import { addToHomeDraft } from '../../state/homeDraft';
import { workspacesByRecentUse } from '../../state/home/homeWorkspaceOrder';
import { useNodeSearch } from '../../state/useNodeSearch';
import { type NodeGroupedResult, type NodeGroupedSnippet } from '../../services/api';
import { relativeTime } from '../../lib/relativeTime';
import { requestDigest } from '../../lib/digestPrompt';
import { usePrefs } from '../../state/prefs';
import { ModalShell } from '../ui/ModalShell';
import { MenuItem } from '../ui/Popover';
import { kbd } from '../../lib/platform';
import { TreePrefetchContext, TREE_PREFETCH_INTENT_MS } from '../../state/treePrefetch';
import { CommandIconGlyph } from './commandIcons';
import { RetryIcon } from './icons';
import { isSystemWorkspace, systemWorkspaceIds, withoutSystemWorkspaces } from '../../state/assistant/systemWorkspace';
import { adoptCompanionSnapshot, useCompanion, useCompanionAssistant } from '../../state/companion/companionStore';
import { openCompanionPanel } from '../../state/companion/companionPanel';
import { useCompanionName } from '../../state/companion/companionName';
import { CompanionApiError, checkCompanionNow, patchCompanionSettings } from '../../services/api/companion';
import { OPEN_SETTINGS_SECTION_EVENT } from './scheduled/metaAgent/metaAgentNav';
import { toast } from 'sonner';
import { requestAllTasks } from '../../state/pages/allTasksNav';
import { useBackendConnections } from '../../state/useBackendConnections';
import { backendConnectionIdForWorkspace } from '../../config/backendConnections';
import { workspaceRemoteNote } from '../WorkspaceLocation';
import { exportPanelEvent } from '../../state/appEvents';
import { setTemporaryChatDraft } from '../../state/temporaryChatDraft';
import { isImeComposing } from '../../lib/ime';

/** A match is words on the accent: the accent button's fill and ink (TK-04), which read with any picked accent. */
const MATCH_INK = { background: 'var(--term-accent-btn-bg)', color: 'var(--term-accent-btn-fg)' } as const;

function renderSnippetWithMark(text: string, range: [number, number]) {
  const [s, e] = range;
  return (
    <>
      {text.slice(0, s)}
      <mark style={{ ...MATCH_INK, padding: '0 2px' }}>
        {text.slice(s, e)}
      </mark>
      {text.slice(e)}
    </>
  );
}

/** `text` with the ranges marked; overlapping ranges make one mark. */
function Marked({ text, ranges }: { text: string; ranges: MatchRange[] }) {
  if (ranges.length === 0) return <>{text}</>;
  const marked = new Array<boolean>(text.length).fill(false);
  for (const [start, end] of ranges) marked.fill(true, start, end);
  const parts: React.ReactNode[] = [];
  for (let i = 0; i < text.length;) {
    let end = i;
    while (end < text.length && marked[end] === marked[i]) end++;
    parts.push(marked[i] ? <mark key={i} className="palette-match">{text.slice(i, end)}</mark> : text.slice(i, end));
    i = end;
  }
  return <>{parts}</>;
}

function PaletteSearchGlyph() {
  return (
    <span
      aria-hidden
      style={{
        fontFamily: 'var(--font-mono)',
        fontSize: 'var(--fs-lg)',
        color: 'var(--term-accent)',
        flexShrink: 0,
      }}
    >
      ›_
    </span>
  );
}

const PROMPT_ROW: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  padding: '10px 14px',
  borderBottom: '1px solid var(--term-line)',
  background: 'transparent',
  flexShrink: 0,
};

const PROMPT_INPUT: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  border: 'none',
  outline: 'none',
  background: 'transparent',
  fontFamily: 'var(--ui-font)',
  fontSize: 'var(--fs-xl)',
  color: 'var(--term-fg)',
  padding: 0,
};

// The palette has no title bar: its keys sit in a hint row under the list.
const HINT_ROW: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 16,
  padding: '8px 14px',
  borderTop: '1px solid var(--term-line)',
  flexShrink: 0,
  color: 'var(--term-muted)',
  fontFamily: 'var(--ui-font)',
  fontSize: 'var(--fs-sm)',
};

const HINT_KEY: React.CSSProperties = {
  display: 'inline-block',
  minWidth: 16,
  marginRight: 5,
  padding: '0 4px',
  border: '1px solid var(--term-line)',
  borderRadius: 'var(--ui-radius-sm)',
  fontFamily: 'var(--font-mono)',
  fontSize: 'var(--fs-xs)',
  lineHeight: '16px',
  textAlign: 'center',
  color: 'var(--term-mid)',
};

const PALETTE_HINTS: Array<[keys: string[], label: string]> = [
  [['↑', '↓'], 'move'],
  [['↵'], 'open'],
  [['esc'], 'close'],
];

// The palette's sections, in the order they show: render, highlight, ↑/↓,
// ⌘1–9 and Enter all follow it. An empty query shows Recent, Navigate and
// Actions; typing shows the rest and hides Recent. Words that match nothing
// get the last section alone.
const SECTIONS: ReadonlyArray<readonly [CommandGroup, string]> = [
  ['recent', 'Recent'],
  ['nav', 'Navigate'],
  ['action', 'Actions'],
  ['workspace', 'Workspaces'],
  ['chat', 'Chats'],
  ['fallback', 'Use it anyway'],
];

// At most this many characters stand before a snippet's first match, so the
// match shows on the line instead of past its ellipsis.
const SNIPPET_LEAD = 28;

/** A backend snippet as one line to read: markdown's marks and table rules
 *  dropped, and the words before the first match cut short. */
function snippetLine(html: string): string {
  const line = html
    .replace(/\*\*|__|`/g, '')
    .replace(/(?:\|\s*:?-{3,}:?\s*)+\|?/g, ' ')
    .replace(/\s*(?:\|\s*)+/g, ' · ')
    .replace(/(^|\s)(?:#{1,6}|[-*])\s+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  const first = line.indexOf('<mark>');
  if (first <= SNIPPET_LEAD) return line;
  // A cut inside a word moves on to the word's end.
  let start = first - SNIPPET_LEAD;
  const space = line.indexOf(' ', start);
  if (space >= 0 && space < first && space - start <= 12) start = space + 1;
  return `…${line.slice(start)}`;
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

/** A row of the message results: a result itself, or one of its snippets. */
type MessageRow = { result: NodeGroupedResult; snippet?: NodeGroupedSnippet };

export function openWorkspaceFromPalette(
  projectId: string,
  actions: {
    selectProject: (projectId: string) => void;
    setPage: (page: PageId) => void;
    onClose: () => void;
  },
) {
  actions.selectProject(projectId);
  actions.setPage('home');
  actions.onClose();
}

const OPENING_ROWS = new Set(['companion.ask']);

export default function CommandPalette({
  onClose,
  setPage,
  activePage,
}: {
  onClose: () => void;
  setPage: (p: PageId) => void;
  activePage: PageId;
}) {
  const {
    activeProject,
    projects,
    selection,
    clearSelection,
    openPane,
    createDigest,
    createMergedChat,
    createThread,
    activateTree,
    archiveTree,
    unarchiveTree,
    selectProject,
    revealNode,
    setSearchHighlightTerm,
  } = useChatStore();
  const nodesSnapshot = useChatNodesSnapshot();
  const digestEnabled = usePrefs().prefs.digestEnabled === true;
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
  const nodeResults = useMemo(
    () => nodeSearch.nodes.filter((r) => !hiddenWorkspaceIds.has(r.workspaceId) && isVisibleConversationNode(nodesSnapshot[r.nodeId])),
    [nodeSearch.nodes, hiddenWorkspaceIds, nodesSnapshot],
  );

  // ↑/↓ reach every match: a result's own row opens its node, and each of
  // its snippets is a row of its own that opens that message.
  const { messageRows, resultRowStart } = useMemo(() => {
    const rows: MessageRow[] = [];
    const starts: number[] = [];
    for (const result of nodeResults) {
      starts.push(rows.length);
      rows.push({ result });
      for (const snippet of result.snippets) rows.push({ result, snippet });
    }
    return { messageRows: rows, resultRowStart: starts };
  }, [nodeResults]);

  /** Navigate to a node-grouped search result: its node, or one message in it. */
  const navigateToNodeResult = useCallback((r: NodeGroupedResult, messageId?: string) => {
    if (query.trim()) setSearchHighlightTerm({ term: query.trim(), nodeId: r.nodeId });
    revealNode(r.nodeId, { workspaceId: r.workspaceId, messageId });
    onClose();
  }, [revealNode, onClose, query, setSearchHighlightTerm]);

  const allChats = useMemo(() => selectAllChats({ projects: userProjects, nodes: nodesSnapshot }), [userProjects, nodesSnapshot]);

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
  // The agent's rows (DESIGN-v2 §1.2). Chat needs only the conversation, not
  // the Companion's state: a backend without an assistant has none. Check-ins
  // act on that state, so they show once it has loaded.
  const name = useCompanionName();
  const snapshotLoaded = companionState.availability === 'available' && !!companionState.snapshot;
  const companionPaused = companionState.snapshot?.settings.paused ?? false;
  const conversationNodeId = assistant.info?.nodeId ?? companionState.snapshot?.conversation?.nodeId;
  const companion = useMemo<CompanionCommands | undefined>(() => (assistant.status === 'unsupported' ? undefined : {
    name,
    ask: () => { onClose(); openCompanionPanel({ tab: 'chat', focusComposer: true }); },
    today: () => { onClose(); openCompanionPanel({ tab: 'today' }); },
    newConversation: () => {
      onClose();
      startNewCompanionConversation(conversationNodeId).catch((error: unknown) => {
        toast.error(`Couldn’t start a new conversation: ${error instanceof Error ? error.message : 'unknown error'}`);
      });
    },
    settings: () => {
      onClose();
      window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_SECTION_EVENT, { detail: { section: 'companion' } }));
    },
    ...(snapshotLoaded ? { checkIns: {
      checkNow: () => {
        onClose();
        checkCompanionNow().then(() => { toast(`${name}: checking now`); }, (error: unknown) => {
          toast.error(error instanceof CompanionApiError && error.code === 'not_owner'
            ? 'Another Michi window is doing the checking'
            : `Couldn’t check now: ${error instanceof Error ? error.message : 'unknown error'}`);
        });
      },
      paused: companionPaused,
      togglePause: () => {
        onClose();
        patchCompanionSettings({ paused: !companionPaused }).then((snapshot) => {
          adoptCompanionSnapshot(snapshot);
          toast(snapshot.settings.paused ? `${name} is off` : `${name} is on`);
        }, (error: unknown) => { toast.error(`Couldn’t turn ${name} ${companionPaused ? 'on' : 'off'}: ${error instanceof Error ? error.message : 'unknown error'}`); });
      },
    } } : {}),
  }), [assistant.status, snapshotLoaded, companionPaused, conversationNodeId, name, onClose]);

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
  const liveTrees = useMemo(
    () => (threadProject?.trees ?? []).filter((t) => !t.archivedAt).map((t) => ({ id: t.id, name: threadDisplayTitle(t, nodesSnapshot[t.rootNodeId], 'Untitled') })),
    [threadProject, nodesSnapshot],
  );
  const archivedTrees = useMemo(
    () => (threadProject?.trees ?? []).filter((t) => !!t.archivedAt).map((t) => ({ id: t.id, name: threadDisplayTitle(t, nodesSnapshot[t.rootNodeId], 'Untitled') })),
    [threadProject, nodesSnapshot],
  );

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

  const cmds = useMemo<Command[]>(
    () =>
      buildCommands({
        activePage,
        selection,
        allChats,
        switchProject: selectProject,
        workspaces,
        switchWorkspace,
        hasActiveProject: !!activeProject,
        setPage: (p) => { setPage(p); onClose(); },
        canMergeSelection: !!activeProject && selectionActionState({ ids: Array.from(selection), project: activeProject, nodes: nodesSnapshot }).canWeave,
        fanoutFromSelection: () => {
          if (selection.size < 2) return;
          void createMergedChat(Array.from(selection)).then((nodeId) => {
            openPane(nodeId);
            clearSelection();
            setPage('dashboard');
            onClose();
          }).catch(() => {});
        },
        digestFromSelection: () => {
          if (!activeProject) return;
          const ids = Array.from(selection);
          requestDigest(activeProject.id, ids);
          onClose();
        },
        digestEnabled,
        exportSelection: () => {
          exportPanelEvent.dispatch({});
          onClose();
        },
        clearSelection: () => { clearSelection(); onClose(); },
        openChat: (id) => {
          revealNode(id);
          onClose();
        },
        createThread: () => { setPage('home'); onClose(); },
        createTemporaryChat: () => { setTemporaryChatDraft(true); setPage('home'); onClose(); },
        recentThreads,
        openThread,
        activateTree: (treeId) => { activateTree(treeId); onClose(); },
        archiveTree: (treeId) => { archiveTree(treeId); onClose(); },
        unarchiveTree: (treeId) => { unarchiveTree(treeId); onClose(); },
        activeTreeId: threadProject?.activeTreeId ?? null,
        liveTrees,
        archivedTrees,
        openAllTasks: () => { requestAllTasks(); onClose(); },
        companion,
      }),
    [activePage, selection, nodesSnapshot, allChats, revealNode, selectProject, activeProject, threadProject?.activeTreeId, setPage, onClose, clearSelection, createDigest, digestEnabled, openPane, createMergedChat, createThread, recentThreads, openThread, activateTree, archiveTree, unarchiveTree, liveTrees, archivedTrees, workspaces, switchWorkspace, companion],
  );
  // In the order the rows show, section by section: the highlight, ↑/↓, the
  // ⌘1–9 numbers and Enter all index this list.
  const matched = useMemo(() => {
    const q = query.trim();
    // Best first, so each section below lists its rows best first.
    const base = q ? rankCommands(cmds, query) : cmds;
    const shown = base.filter((c) => {
      // Suppress "Switch to thread ▸ …" rows — they overlap visually with chat rows
      // whose titles match the tree name. Tree navigation already lives in the sidebar.
      if (c.id.startsWith('thread.switch.')) return false;
      // The empty view is Recent, then Navigate and Actions. Workspace jumps
      // and chats are search-only: typing surfaces them (filtered by the
      // query) and the Chats rows then cover what Recent listed.
      if (!q && (c.group === 'workspace' || c.group === 'chat')) return false;
      if (q && c.group === 'recent') return false;
      return true;
    });
    return SECTIONS.flatMap(([group]) => shown.filter((c) => c.group === group));
  }, [cmds, query]);
  const showRecents = !query.trim();
  // Messages are searched once typing pauses; until they answer, nothing is known not to match.
  const searching = debouncedQuery !== query || nodeSearch.status === 'loading';
  const nothingFound = !showRecents && matched.length === 0 && nodeResults.length === 0 && !searching;
  // A failed message search is not "no matches": it says so where the
  // messages would be, with a Retry row after every other row.
  const searchFailed = !showRecents && !searching && nodeSearch.status === 'error';
  // Words that found nothing can still start something: a thread, or a
  // question to the agent, with the words left in the composer to review.
  const hasActiveProject = !!activeProject;
  const fallbackRows = useMemo<Command[]>(() => {
    const words = query.trim();
    if (!nothingFound || !words) return [];
    return [
      ...(hasActiveProject ? [{
        id: 'fallback.thread', group: 'fallback', icon: 'plus', label: `New thread: “${words}”`,
        run: () => { addToHomeDraft(words); setPage('home'); },
      } satisfies Command] : []),
      ...(companion ? [{
        id: 'fallback.ask', group: 'fallback', icon: 'chat', label: `Ask ${companion.name}: “${words}”`,
        run: () => openCompanionPanel({ tab: 'chat', draft: words, focusComposer: true }),
      } satisfies Command] : []),
    ];
  }, [nothingFound, query, hasActiveProject, companion, setPage]);
  const visible = fallbackRows.length > 0 ? fallbackRows : matched;

  const totalRows = visible.length + (showRecents ? 0 : messageRows.length);
  const prefetchTree = React.useContext(TreePrefetchContext);
  const activeCommand = visible[active];
  const prefetchNodeId = activeCommand
    ? activeCommand.prefetchNodeId ?? (activeCommand.group === 'chat' ? activeCommand.id.slice('chat.'.length) : undefined)
    : !showRecents && active >= visible.length ? messageRows[active - visible.length]?.result.nodeId : undefined;
  useEffect(() => {
    if (!prefetchNodeId) return;
    const timer = setTimeout(() => prefetchTree(prefetchNodeId), TREE_PREFETCH_INTENT_MS);
    return () => clearTimeout(timer);
  }, [prefetchNodeId, prefetchTree]);

  // Reset the active highlight whenever the query changes, onto the best
  // match, so the user can type a filter term and immediately press Enter to
  // run it. Each section lists its rows best first, so the best is one of the
  // sections' first rows. A workspace wins a tie, so Enter switches
  // workspaces without extra arrow-key navigation.
  // Keyed on the index, not on `visible`: a reply streaming in any pane gives
  // `visible` a new identity many times a second, and resetting on each one
  // put the highlight (and the list's scroll) back on the first row.
  const bestIdx = useMemo(() => {
    if (showRecents) return -1;
    let best = 0;
    let bestScore = -1;
    visible.forEach((c, i) => {
      if (i > 0 && visible[i - 1].group === c.group) return;
      const score = commandScore(c, query) ?? -1;
      if (score > bestScore || (score === bestScore && c.group === 'workspace')) {
        best = i;
        bestScore = score;
      }
    });
    return best;
  }, [showRecents, visible, query]);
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
  const rowCount = totalRows + (searchFailed ? 1 : 0);
  useEffect(() => {
    if (active >= rowCount) setActive(0);
  }, [rowCount, active]);

  const listRef = useRef<HTMLDivElement>(null);
  // The highlight follows a pointer that moves. One lying still also gets
  // mouse events, at the place it already was, when rows appear or scroll
  // under it: the palette opening, or ↑/↓ bringing a row into view. Those
  // must not take the highlight (Enter would run whatever row sat there).
  const pointerAt = useRef<{ x: number; y: number } | null>(null);
  const pointerSetActive = useCallback((i: number, e: React.MouseEvent) => {
    const was = pointerAt.current;
    pointerAt.current = { x: e.screenX, y: e.screenY };
    if (!was || (was.x === e.screenX && was.y === e.screenY)) return;
    setActive(i);
  }, []);
  // Rows cut off at the list's lower edge fade out there (Menu.css).
  const syncClipped = useCallback(() => {
    const list = listRef.current;
    if (list) list.toggleAttribute('data-clipped', list.scrollHeight - list.clientHeight - list.scrollTop > 1);
  }, []);
  useEffect(() => {
    syncClipped();
    window.addEventListener('resize', syncClipped);
    return () => window.removeEventListener('resize', syncClipped);
  }, [syncClipped, totalRows, query]);
  // Only the highlighted MenuItem carries data-active.
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    el?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  // Stabilize scroll when async search results arrive (totalRows changes)
  // without the active index itself changing. Without this, the DOM reflows
  // when the MESSAGES section appears and the previously-visible active row
  // may scroll out of view.
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    el?.scrollIntoView({ block: 'nearest' });
  }, [totalRows]);

  const runRowAtIndex = useCallback(
    (idx: number) => {
      if (idx < 0 || idx >= totalRows) return;
      if (idx < visible.length) {
        const c = visible[idx];
        if (c) {
          c.run();
          onClose();
        }
        return;
      }
      const row = messageRows[idx - visible.length];
      if (row) navigateToNodeResult(row.result, row.snippet?.messageId);
    },
    [visible, messageRows, totalRows, onClose, navigateToNodeResult],
  );

  const runActiveRow = useCallback(() => {
    if (active === retryRow) retrySearch();
    else runRowAtIndex(active);
  }, [runRowAtIndex, active, retryRow, retrySearch]);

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

  return (
    // No title bar or close button: Esc and a click on the scrim close it.
    // The name stays for assistive tech (and the E2E specs that find it).
    <ModalShell
      open
      onClose={onClose}
      aria-label="Command palette"
      width={620}
      anchor="top"
      motion="enter"
    >
        <div style={PROMPT_ROW}>
          <PaletteSearchGlyph />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKey}
            placeholder="Search chats, commands, messages…"
            style={PROMPT_INPUT}
          />
        </div>

        {/* Rows are the shared menu rows (MenuItem + .michi-menu-scope), so the
            palette's list reads exactly like the right-click / dropdown menus. */}
        <div
          ref={listRef}
          style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}
          className="hide-sb michi-menu-scope"
          data-menu="palette"
          onScroll={syncClipped}
        >
          {matched.length === 0 && nodeResults.length === 0 && !searchFailed && (
            <div className="palette-empty" role="status">
              {showRecents ? 'No commands available'
                : searching ? 'Searching…' : `No matches for “${query.trim()}”`}
            </div>
          )}
          {SECTIONS.map(([g, label]) => {
            const rows = visible.filter((c) => c.group === g);
            if (rows.length === 0) return null;
            return (
              <ul key={g} className="michi-menu-list" aria-label={label}>
                <li aria-hidden="true" className="michi-menu-section">{label}</li>
                {rows.map((c) => {
                  const idx = visible.indexOf(c);
                  const quickKey = !showRecents && idx < 9 ? kbd('mod', String(idx + 1)) : null;
                  const keys = quickKey ?? c.keys;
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
                      <span className="michi-menu-glyph" aria-hidden="true"><CommandIconGlyph name={c.icon} /></span>
                      <span className="michi-menu-label">
                        <Marked text={c.label} ranges={hits} />
                        {c.meta ? <span className="michi-menu-caption michi-menu-sublabel">{c.meta}</span> : null}
                      </span>
                      {where ? <span className="michi-menu-caption michi-menu-where">{where}</span> : null}
                      {keys ? <span className="michi-menu-keys">{keys}</span> : null}
                    </MenuItem>
                  );
                })}
              </ul>
            );
          })}
          {/* One group per conversation, newest first: a row shaped like a
              Chats row (its name, then where it lives and when), and under
              it the messages that matched, indented to its name. */}
          {!showRecents && nodeResults.length > 0 && (
            <ul className="michi-menu-list" aria-label="Messages">
              <li aria-hidden="true" className="michi-menu-section">
                Messages · {nodeResults.length} chat{nodeResults.length !== 1 ? 's' : ''}
              </li>
              {nodeResults.map((nr, ni) => {
                const rowIdx = visible.length + resultRowStart[ni];
                const overflow = nr.totalMatches - nr.snippets.length;
                const crumbs = nr.breadcrumb.length > 0 ? nr.breadcrumb : [nr.nodeTitle ?? 'Untitled'];
                const title = crumbs[crumbs.length - 1];
                const hits = matchRanges(title, query);
                return (
                  <React.Fragment key={nr.nodeId}>
                    <MenuItem
                      className="palette-result"
                      active={rowIdx === active}
                      onMouseMove={(e) => pointerSetActive(rowIdx, e)}
                      onClick={() => navigateToNodeResult(nr)}
                    >
                      <span className="michi-menu-glyph" aria-hidden="true"><CommandIconGlyph name="chat" /></span>
                      <span className="michi-menu-label">
                        {crumbs.slice(0, -1).map((seg, si) => (
                          <span key={si} className="palette-crumb">{seg} / </span>
                        ))}
                        <Marked text={title} ranges={hits} />
                      </span>
                      <span className="michi-menu-caption michi-menu-where">{nr.workspaceName}</span>
                      <span className="michi-menu-keys palette-time">{relativeTime(nr.lastMessageAt)}</span>
                    </MenuItem>
                    {nr.snippets.map((s, si) => {
                      const snippetIdx = rowIdx + 1 + si;
                      return (
                        <MenuItem
                          key={si}
                          className="palette-snippet"
                          active={snippetIdx === active}
                          onMouseMove={(e) => pointerSetActive(snippetIdx, e)}
                          onClick={() => navigateToNodeResult(nr, s.messageId)}
                        >
                          <span className="michi-menu-label">{renderHtmlSnippet(snippetLine(s.snippet))}</span>
                        </MenuItem>
                      );
                    })}
                    {overflow > 0 && (
                      <li className="palette-more">+{overflow} more match{overflow !== 1 ? 'es' : ''}</li>
                    )}
                  </React.Fragment>
                );
              })}
            </ul>
          )}
          {searchFailed && <>
            <div className="palette-empty" role="alert">Couldn’t search messages</div>
            <ul className="michi-menu-list" aria-label="Messages">
              <MenuItem active={retryRow === active} onMouseMove={(e) => pointerSetActive(retryRow, e)} onClick={retrySearch}>
                <span className="michi-menu-glyph" aria-hidden="true"><RetryIcon size="md" /></span>
                <span className="michi-menu-label">Retry</span>
              </MenuItem>
            </ul>
          </>}
        </div>
        <div className="palette-hints" style={HINT_ROW}>
          {PALETTE_HINTS.map(([keys, label]) => (
            <span key={label}>
              {keys.map((k) => <kbd key={k} style={HINT_KEY}>{k}</kbd>)}
              {label}
            </span>
          ))}
        </div>
    </ModalShell>
  );
}
