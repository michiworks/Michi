import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CommandPalette from './CommandPalette';
import { __resetHomeDraftForTests, receiveHomeDraft } from '../../state/homeDraft';
import { paletteRow } from '../../test/paletteRow';
import { resetTemporaryChatDraft, useTemporaryChatDraft } from '../../state/temporaryChatDraft';
import type { NodeGroupedResult } from '../../services/api';
import { markStructureComplete, markStructurePartial } from '../../state/structureCompleteness';

const selectProject = vi.hoisted(() => vi.fn());
const revealNode = vi.hoisted(() => vi.fn());
const extraChats = vi.hoisted(() => [] as Array<{ id: string; title: string; projectId: string; projectName: string }>);

// The nodes this window has loaded: none, unless a test says so.
const snapshot = vi.hoisted(() => ({ nodes: {} as Record<string, unknown> }));
vi.mock('../../state/chatStore', () => ({
  useChatStore: () => ({
    activeProject: {
      id: 'workspace-1',
      name: 'Workspace A',
      trees: [],
      edges: [],
      activeTreeId: null,
    },
    projects: [
      { id: 'workspace-1', name: 'Workspace A', trees: [], edges: [] },
      { id: 'workspace-2', name: 'Workspace B', trees: [], edges: [] },
    ],
    selection: new Set<string>(),
    clearSelection: vi.fn(),
    openPane: vi.fn(),
    createMergedChat: vi.fn(),
    createThread: vi.fn(),
    activateTree: vi.fn(),
    archiveTree: vi.fn(),
    unarchiveTree: vi.fn(),
    selectProject,
    revealNode,
  }),
  useChatNodesSnapshot: () => snapshot.nodes,
  selectAllChats: () => [
    ...extraChats,
    {
      id: 'chat-2',
      title: 'Pricing',
      projectId: 'workspace-2',
      projectName: 'Workspace B',
    },
  ],
}));

// The two sets a conversation row's state reads, as the sidebar's rows do.
const rowStates = vi.hoisted(() => ({ running: new Set<string>(), waiting: new Set<string>() }));
vi.mock('../../state/runningWork', () => ({ useRunningWorkNodeIds: () => rowStates.running }));
vi.mock('../../state/attention/waitingNodes', () => ({ useWaitingOnYouNodeIds: () => rowStates.waiting }));
vi.mock('../../state/prefs', () => ({
  usePrefsContext: () => null,
  usePrefs: () => ({
    prefs: { bypassPermissions: false },
    setPref: vi.fn(),
  }),
}));


const messageSearch = vi.hoisted(() => ({
  status: 'ready' as 'idle' | 'loading' | 'ready' | 'error',
  nodes: [] as NodeGroupedResult[],
  attempt: 0,
}));
vi.mock('../../state/useNodeSearch', () => ({
  useNodeSearch: (_query: string, _backends: unknown, attempt = 0) => {
    messageSearch.attempt = attempt;
    return { nodes: messageSearch.nodes, totalNodes: messageSearch.nodes.length, status: messageSearch.status };
  },
}));

beforeEach(() => {
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  selectProject.mockReset();
  revealNode.mockReset();
  extraChats.length = 0;
  messageSearch.status = 'ready';
  messageSearch.attempt = 0;
  rowStates.running = new Set();
  rowStates.waiting = new Set();
  snapshot.nodes = {};
});

describe('CommandPalette workspace routing', () => {
  it('cuts title matches to five before rendering ages', () => {
    extraChats.push(...Array.from({ length: 100 }, (_, i) => ({
      id: `plan-${i}`, title: `Quarterly plan ${i}`, projectId: 'workspace-2', projectName: 'Workspace B',
    })), { id: 'exact', title: 'Quarterly plan', projectId: 'workspace-2', projectName: 'Workspace B' });
    render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={vi.fn()} />);
    fireEvent.change(screen.getByPlaceholderText('Find or do anything'), { target: { value: 'Quarterly plan' } });
    const chats = screen.getByRole('list', { name: 'Chats' });
    expect(chats.querySelectorAll('.ui-menu-item')).toHaveLength(5);
    expect(chats.querySelector('.michi-menu-label')?.textContent).toBe('Quarterly plan');
    expect(chats.querySelectorAll('.palette-time')).toHaveLength(5);
  });

  it('keeps a specific chat result on the dashboard', () => {
    const setPage = vi.fn();
    render(<CommandPalette activePage="home" setPage={setPage} onClose={vi.fn()} />);

    fireEvent.change(screen.getByPlaceholderText('Find or do anything'), {
      target: { value: 'Pricing' },
    });
    // Its name, marked where the words sit, with its workspace at the row's end.
    const row = screen.getByText(paletteRow('Pricing')).closest('li')!;
    expect(row.querySelector('mark')?.textContent).toBe('Pricing');
    expect(row.querySelector('.michi-menu-where')?.textContent).toBe('Workspace B');
    fireEvent.click(row);

    expect(selectProject).toHaveBeenCalledWith('workspace-2');
    // revealNode opens it in its own slot and shows the Dashboard.
    expect(revealNode).toHaveBeenCalledWith('chat-2');
  });
});

describe('CommandPalette quick number shortcuts', () => {
  it('shows the row numbers only while the modifier is held, and runs a row with Cmd+1 when searching (owner 2026-12-23)', () => {
    const setPage = vi.fn();
    const onClose = vi.fn();
    render(<CommandPalette activePage="dashboard" setPage={setPage} onClose={onClose} />);

    const input = screen.getByPlaceholderText('Find or do anything');
    fireEvent.change(input, {
      target: { value: 'Workspace B' },
    });

    // At rest the first row ends with what it is; held, with its number instead.
    const first = () => document.querySelector('[data-menu="palette"] .ui-menu-item')!;
    const number = () => first().querySelector('.michi-menu-keys')?.textContent ?? null;
    expect(number()).toBeNull();
    // Workspaces lead the list (owner 2026-12-26): Workspace B, then its chat.
    expect(first().querySelector('.michi-menu-where')?.textContent).toBe('workspace');
    fireEvent.keyDown(input, { key: 'Meta', metaKey: true });
    expect(number()).toMatch(/1$/);
    expect(first().querySelector('.michi-menu-where')).toBeNull();
    fireEvent.keyUp(input, { key: 'Meta', metaKey: false });
    expect(number()).toBeNull();
    // Held when the window loses focus (⌘Tab): the keyup never comes.
    fireEvent.keyDown(input, { key: 'Control', ctrlKey: true });
    expect(number()).toMatch(/1$/);
    fireEvent.blur(window);
    expect(number()).toBeNull();

    // Press Cmd+1 (or Ctrl+1)
    fireEvent.keyDown(input, {
      key: '1',
      metaKey: true,
    });

    expect(selectProject).toHaveBeenCalledWith('workspace-2');
    expect(revealNode).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});

describe('CommandPalette message search', () => {
  it('says No matches only after the message search answered with none', async () => {
    messageSearch.status = 'loading';
    const setPage = vi.fn();
    const onClose = vi.fn();
    const palette = () => <CommandPalette activePage="dashboard" setPage={setPage} onClose={onClose} />;
    const view = render(palette());
    fireEvent.change(screen.getByPlaceholderText('Find or do anything'), { target: { value: 'zzz-unmatched' } });
    expect(screen.getByText('Searching…')).toBeTruthy();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 250)); });
    expect(screen.getByText('Searching…')).toBeTruthy();

    messageSearch.status = 'error';
    view.rerender(palette());
    expect(screen.getByText('Couldn’t search messages')).toBeTruthy();

    messageSearch.status = 'ready';
    view.rerender(palette());
    expect(screen.getByText('No matches for “zzz-unmatched”')).toBeTruthy();
  });

  it('says Searching, not No matches, while the window still loads its older threads', async () => {
    markStructurePartial('local');
    try {
      render(<CommandPalette activePage="dashboard" setPage={vi.fn()} onClose={vi.fn()} />);
      fireEvent.change(screen.getByPlaceholderText('Find or do anything'), { target: { value: 'zzz-unmatched' } });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 250)); });
      expect(screen.getByText('Searching…')).toBeTruthy();
      expect(screen.queryByText('No matches for “zzz-unmatched”')).toBeNull();
      act(() => markStructureComplete('local'));
      expect(screen.getByText('No matches for “zzz-unmatched”')).toBeTruthy();
    } finally {
      markStructureComplete('local');
    }
  });

  it('gives each conversation one row in two lines, which opens the sentence it shows (owner 2026-12-23)', () => {
    messageSearch.nodes = [{
      nodeId: 'n1', nodeTitle: 'Launch', workspaceId: 'workspace-1', workspaceName: 'Workspace A', treeId: null,
      lastMessageAt: 1, totalMatches: 12, breadcrumb: ['Plan the release', 'Notes', 'Launch'],
      snippets: [
        { messageId: 'm1', role: 'user', snippet: 'a long opening that comes before the <mark>draft</mark>' },
        { messageId: 'm2', role: 'assistant', snippet: 'The <mark>draft</mark> is ready' },
        { messageId: 'm3', role: 'assistant', snippet: 'Send the second <mark>draft</mark>' },
      ],
    }, {
      nodeId: 'n2', nodeTitle: 'Notes', workspaceId: 'workspace-1', workspaceName: 'Workspace A', treeId: null,
      lastMessageAt: 1, totalMatches: 1, breadcrumb: ['Notes'],
      snippets: [{ messageId: 'm9', role: 'user', snippet: 'one <mark>draft</mark>' }],
    }];
    // n1's turn runs and a question of it waits on the user; n2 has work still running after its turn.
    snapshot.nodes = {
      n1: { nodeId: 'n1', kind: 'chat', status: 'streaming', messages: [] },
      n2: { nodeId: 'n2', kind: 'chat', status: 'idle', messages: [] },
    };
    rowStates.waiting = new Set(['n1']);
    rowStates.running = new Set(['n2']);
    try {
      render(<CommandPalette activePage="dashboard" setPage={vi.fn()} onClose={vi.fn()} />);
      const input = screen.getByPlaceholderText('Find or do anything');
      fireEvent.change(input, { target: { value: 'draft' } });
      const messages = screen.getByRole('list', { name: 'Messages' });
      expect(messages.querySelector('.michi-menu-section')?.textContent).toBe('Messages · 2 chats');
      const [first, second] = [...messages.querySelectorAll('.ui-menu-item')];
      expect(messages.querySelectorAll('.ui-menu-item')).toHaveLength(2);
      // Where it hangs, then its name; the parents are one run of text that gives way before the name.
      expect(first.querySelector('.palette-crumb')?.textContent).toBe('Plan the release / Notes / ');
      expect(first.querySelector('.palette-hit__name')?.textContent).toBe('Launch');
      // Of the three sentences the backend sent, the one whose match stands nearest its start.
      expect(first.querySelector('.palette-hit__line')?.textContent).toBe('The draft is ready');
      expect(first.querySelector('.palette-hit__line mark')?.textContent).toBe('draft');
      // The others are counted: the total less the one shown. One match alone says nothing.
      expect(first.querySelector('.palette-more')?.textContent).toBe('+11 more');
      expect(second.querySelector('.palette-more')).toBeNull();
      expect(second.querySelector('.palette-crumb')).toBeNull();
      // Its workspace, then its state as the sidebar reads it: waiting on the user before running.
      expect(first.querySelector('.palette-hit__end')?.textContent).toBe('Workspace ANeeds you');
      expect(first.querySelector('.palette-state')?.getAttribute('data-state')).toBe('needs-you');
      expect(second.querySelector('.palette-hit__end')?.textContent).toBe('Workspace ARunning');
      const activeRow = () => document.querySelector('[data-active="true"]');
      for (let i = 0; i < 20 && activeRow() !== first; i += 1) fireEvent.keyDown(input, { key: 'ArrowDown' });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(revealNode).toHaveBeenCalledWith('n1', { workspaceId: 'workspace-1', messageId: 'm2' });
      // The next ↓ is the next conversation, not another sentence of this one.
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      expect(activeRow()).toBe(second);
    } finally {
      messageSearch.nodes = [];
    }
  });

  it('offers to start a thread with words that found nothing, and leaves them in the Home composer', async () => {
    const setPage = vi.fn();
    const onClose = vi.fn();
    const received: string[] = [];
    const stop = receiveHomeDraft((text) => received.push(text));
    try {
      render(<CommandPalette activePage="dashboard" setPage={setPage} onClose={onClose} />);
      fireEvent.change(screen.getByPlaceholderText('Find or do anything'), { target: { value: 'zzz-unmatched' } });
      // While the message search may still find something, Start is there, under the list, but it is not
      // what Enter means: it has no highlight and Enter leaves it be.
      const input = screen.getByPlaceholderText('Find or do anything');
      const waiting = screen.getByText(paletteRow('Start “zzz-unmatched”')).closest('li')!;
      expect(waiting.closest('ul')?.getAttribute('aria-label')).toBe('Start');
      expect(waiting.hasAttribute('data-active')).toBe(false);
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(received).toEqual([]);
      expect(setPage).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 250)); });
      // Nothing found: it is the first of the rows that use the words anyway, and Enter runs it.
      const start = screen.getByText(paletteRow('Start “zzz-unmatched”')).closest('li')!;
      expect(start.closest('ul')?.getAttribute('aria-label')).toBe('Use it anyway');
      expect(start.getAttribute('data-active')).toBe('true');
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(received).toEqual(['zzz-unmatched']);
      expect(setPage).toHaveBeenCalledWith('home');
      expect(onClose).toHaveBeenCalled();
    } finally {
      stop();
      __resetHomeDraftForTests();
    }
  });

  it('keeps Start as the last row of words that found something: Enter runs the best match, ↓ reaches Start', () => {
    const setPage = vi.fn();
    const onClose = vi.fn();
    const received: string[] = [];
    const stop = receiveHomeDraft((text) => received.push(text));
    try {
      render(<CommandPalette activePage="home" setPage={setPage} onClose={onClose} />);
      const input = screen.getByPlaceholderText('Find or do anything');
      // Nothing typed: no Start.
      expect(screen.queryByRole('list', { name: 'Start' })).toBeNull();
      fireEvent.change(input, { target: { value: 'Pricing' } });
      const start = screen.getByText(paletteRow('Start “Pricing”')).closest('li')!;
      // Under the list, not one of its groups, and not the highlighted row.
      expect(start.closest('[data-menu="palette"]')).toBeNull();
      expect(document.querySelector('[data-menu="palette"]')?.hasAttribute('data-start')).toBe(true);
      expect(start.hasAttribute('data-active')).toBe(false);
      for (let i = 0; i < 20 && start.getAttribute('data-active') !== 'true'; i += 1) fireEvent.keyDown(input, { key: 'ArrowDown' });
      expect(start.getAttribute('data-active')).toBe('true');
      // The last row: ↓ stays on it.
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      expect(start.getAttribute('data-active')).toBe('true');
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(received).toEqual(['Pricing']);
      expect(setPage).toHaveBeenCalledWith('home');
      expect(onClose).toHaveBeenCalled();
      expect(revealNode).not.toHaveBeenCalled();
    } finally {
      stop();
      __resetHomeDraftForTests();
    }
  });

  it('says a failed message search failed, with a Retry row that searches again', async () => {
    messageSearch.status = 'error';
    const onClose = vi.fn();
    render(<CommandPalette activePage="dashboard" setPage={vi.fn()} onClose={onClose} />);
    const input = screen.getByPlaceholderText('Find or do anything');
    fireEvent.change(input, { target: { value: 'zzz-unmatched' } });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 250)); });
    expect(screen.getByRole('alert').textContent).toBe('Couldn’t search messages');
    expect(screen.queryByText('No matches for “zzz-unmatched”')).toBeNull();
    // Last of the rows, after those that use the words anyway; ↓ reaches it.
    const retry = screen.getByText(paletteRow('Retry')).closest('li')!;
    for (let i = 0; i < 5; i++) fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(retry.getAttribute('data-active')).toBe('true');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(messageSearch.attempt).toBe(1);
    fireEvent.click(retry);
    expect(messageSearch.attempt).toBe(2);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('CommandPalette workspaces, chats and messages first (owner 2026-12-24, 2026-12-26)', () => {
  const draftHit: NodeGroupedResult = {
    nodeId: 'n1', nodeTitle: 'Launch', workspaceId: 'workspace-1', workspaceName: 'Workspace A', treeId: null,
    lastMessageAt: 1, totalMatches: 1, breadcrumb: ['Launch'],
    snippets: [{ messageId: 'm1', role: 'user', snippet: 'open the <mark>settings</mark> draft' }],
  };
  const sections = () => [...document.querySelectorAll('[data-menu="palette"] > ul')].map((list) => list.getAttribute('aria-label'));
  const activeRow = () => document.querySelector('[data-menu="palette"] [data-active="true"]');

  it('lists Chats, then Messages, above the commands, and Enter opens the chat whose name holds the words', () => {
    extraChats.push({ id: 'chat-settings', title: 'Redesign the Settings page', projectId: 'workspace-2', projectName: 'Workspace B' });
    messageSearch.nodes = [draftHit];
    try {
      render(<CommandPalette activePage="dashboard" setPage={vi.fn()} onClose={vi.fn()} />);
      const input = screen.getByPlaceholderText('Find or do anything');
      fireEvent.change(input, { target: { value: 'Setting' } });
      expect(sections().slice(0, 3)).toEqual(['Chats', 'Messages', 'Navigate']);
      expect(activeRow()?.textContent).toContain('Redesign the Settings page');
      // ↓ goes from the chat to the message, the order they show.
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      expect(activeRow()?.querySelector('.palette-hit__name')?.textContent).toBe('Launch');
      fireEvent.keyDown(input, { key: 'ArrowUp' });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(revealNode).toHaveBeenCalledWith('chat-settings');
    } finally {
      messageSearch.nodes = [];
    }
  });

  it('highlights the first message unless a command is named by the words', () => {
    messageSearch.nodes = [draftHit];
    try {
      render(<CommandPalette activePage="dashboard" setPage={vi.fn()} onClose={vi.fn()} />);
      const input = screen.getByPlaceholderText('Find or do anything');
      // "stg" finds Settings only as letters of its name, not as words in it.
      fireEvent.change(input, { target: { value: 'stg' } });
      expect(sections().slice(0, 2)).toEqual(['Messages', 'Navigate']);
      expect(activeRow()?.querySelector('.palette-hit__name')?.textContent).toBe('Launch');
      fireEvent.change(input, { target: { value: 'settings' } });
      expect(activeRow()?.querySelector('.michi-menu-label')?.textContent).toBe('Settings');
    } finally {
      messageSearch.nodes = [];
    }
  });

  it('still switches to a workspace typed by its name', () => {
    extraChats.push({ id: 'chat-b', title: 'Workspace B notes', projectId: 'workspace-2', projectName: 'Workspace B' });
    render(<CommandPalette activePage="dashboard" setPage={vi.fn()} onClose={vi.fn()} />);
    fireEvent.change(screen.getByPlaceholderText('Find or do anything'), { target: { value: 'workspace b' } });
    expect(sections().slice(0, 2)).toEqual(['Workspaces', 'Chats']);
    expect(activeRow()?.closest('ul')?.getAttribute('aria-label')).toBe('Workspaces');
  });

  it('lists Workspaces above Chats and Messages, with the highlight on the first workspace', () => {
    extraChats.push({ id: 'chat-b', title: 'Workspace B notes', projectId: 'workspace-2', projectName: 'Workspace B' });
    messageSearch.nodes = [draftHit];
    try {
      render(<CommandPalette activePage="dashboard" setPage={vi.fn()} onClose={vi.fn()} />);
      const input = screen.getByPlaceholderText('Find or do anything');
      fireEvent.change(input, { target: { value: 'worksp' } });
      expect(sections().slice(0, 3)).toEqual(['Workspaces', 'Chats', 'Messages']);
      // A chat's name holds the words too: the workspace still has the highlight (owner 2026-12-26).
      expect(activeRow()?.closest('ul')?.getAttribute('aria-label')).toBe('Workspaces');
      // ↑ and ↓ follow the order the rows show.
      const section = () => activeRow()?.closest('ul')?.getAttribute('aria-label');
      const walk = (key: string) => [0, 1, 2].map(() => { fireEvent.keyDown(input, { key }); return section(); });
      // The workspace, then two chats (the other one is in Workspace B).
      expect(walk('ArrowDown')).toEqual(['Chats', 'Chats', 'Messages']);
      expect(activeRow()?.querySelector('.palette-hit__name')?.textContent).toBe('Launch');
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(revealNode).toHaveBeenCalledWith('n1', { workspaceId: 'workspace-1', messageId: 'm1' });
    } finally {
      messageSearch.nodes = [];
    }
  });
});

describe('CommandPalette row icons (owner 2026-12-26)', () => {
  it('starts every row with one icon: Recent, commands, workspaces, chats, messages and Start', () => {
    messageSearch.nodes = [{
      nodeId: 'n1', nodeTitle: 'Launch', workspaceId: 'workspace-1', workspaceName: 'Workspace A', treeId: null,
      lastMessageAt: 1, totalMatches: 1, breadcrumb: ['Launch'], snippets: [],
    }];
    const bare = () => [...document.querySelectorAll('.ui-menu-item')]
      .filter((row) => !row.firstElementChild?.matches('.michi-menu-glyph[aria-hidden="true"]') || row.querySelectorAll('.michi-menu-glyph svg').length !== 1)
      .map((row) => row.textContent);
    try {
      render(<CommandPalette activePage="dashboard" setPage={vi.fn()} onClose={vi.fn()} />);
      expect(bare()).toEqual([]);
      fireEvent.change(screen.getByPlaceholderText('Find or do anything'), { target: { value: 'work' } });
      expect(document.querySelectorAll('.palette-hit')).toHaveLength(1);
      expect(bare()).toEqual([]);
    } finally {
      messageSearch.nodes = [];
    }
  });
});

describe('CommandPalette New temporary chat', () => {
  it('turns on Home’s temporary-chat switch and opens Home', () => {
    act(() => resetTemporaryChatDraft());
    const draft = renderHook(() => useTemporaryChatDraft());
    const setPage = vi.fn();
    const onClose = vi.fn();
    render(<CommandPalette activePage="dashboard" setPage={setPage} onClose={onClose} />);
    fireEvent.change(screen.getByPlaceholderText('Find or do anything'), { target: { value: 'temporary' } });
    fireEvent.click(screen.getByText(paletteRow('New temporary chat')));
    expect(draft.result.current).toBe(true);
    expect(setPage).toHaveBeenCalledWith('home');
    expect(onClose).toHaveBeenCalled();
    act(() => resetTemporaryChatDraft());
  });
});

describe('CommandPalette IME handling', () => {
  it.each([{ isComposing: true }, { keyCode: 229 }])('stays open on the Esc that dismisses IME candidates (%o)', (ime) => {
    const onClose = vi.fn();
    render(<CommandPalette activePage="dashboard" setPage={vi.fn()} onClose={onClose} />);
    const input = screen.getByPlaceholderText('Find or do anything');
    fireEvent.keyDown(input, { key: 'Escape', ...ime });
    fireEvent.keyDown(input, { key: 'Enter', ...ime });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});
