/**
 * The ⌘K palette without a title bar: an empty query lists the latest
 * threads across workspaces first, then Navigate and Actions. No key hints.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CommandPalette from './CommandPalette';
import type { Command } from '../../state/commands';
import { paletteRow } from '../../test/paletteRow';

const store = vi.hoisted(() => {
  const tree = (id: string, rootNodeId: string, lastActiveAt: number, extra: Record<string, unknown> = {}) =>
    ({ id, rootNodeId, name: '', createdAt: 1, lastActiveAt, ...extra });
  const a = {
    id: 'ws-a', name: 'Tokyo trip', chatIds: ['n-a1', 'n-a2', 'n-a3', 'n-gone'], edges: [], createdAt: 1, activeTreeId: 't-a1',
    trees: [
      tree('t-a1', 'n-a1', 900),
      tree('t-a2', 'n-a2', 500, { name: 'Fireworks' }),
      tree('t-a3', 'n-a3', 990, { archivedAt: 5 }),
      tree('t-gone', 'n-gone', 995),
    ],
  };
  const b = {
    id: 'ws-b', name: 'Michi', chatIds: ['n-b1', 'n-b2', 'n-b3', 'n-b4', 'n-b5'], edges: [], createdAt: 2, activeTreeId: 't-b1',
    trees: [
      tree('t-b1', 'n-b1', 800),
      tree('t-b2', 'n-b2', 700),
      tree('t-b3', 'n-b3', 600),
      tree('t-b4', 'n-b4', 400),
      tree('t-b5', 'n-b5', 300),
    ],
  };
  const archivedWorkspace = { id: 'ws-old', name: 'Old', chatIds: ['n-o'], edges: [], createdAt: 3, activeTreeId: null, archivedAt: 9, trees: [tree('t-o', 'n-o', 999)] };
  const nodes: Record<string, unknown> = {
    'n-a1': { nodeId: 'n-a1', title: 'Search and tool calls' },
    'n-a2': { nodeId: 'n-a2', title: 'ignored: the tree is named' },
    'n-a3': { nodeId: 'n-a3', title: 'Archived thread' },
    'n-gone': { nodeId: 'n-gone', title: 'In the trash', deletedAt: 3 },
    'n-b1': { nodeId: 'n-b1', title: 'Pages visibility' },
    'n-b2': { nodeId: 'n-b2', title: 'Small talk' },
    'n-b3': { nodeId: 'n-b3', title: 'Tool tour' },
    'n-b4': { nodeId: 'n-b4', title: 'Fifth' },
    'n-b5': { nodeId: 'n-b5', title: 'Sixth' },
    'n-o': { nodeId: 'n-o', title: 'In an archived workspace' },
  };
  return {
    a, b, archivedWorkspace, nodes,
    selectProject: vi.fn(),
    activateTree: vi.fn(),
  };
});

const ranked = vi.hoisted(() => vi.fn());
vi.mock('../../state/commands', async (original) => {
  const commands = await original<typeof import('../../state/commands')>();
  return { ...commands, rankCommands: (rows: Command[], query: string) => { ranked(rows.length); return commands.rankCommands(rows, query); } };
});
vi.mock('../../state/chatStore', () => ({
  useChatStore: () => ({
    activeProject: store.a,
    projects: [store.a, store.b, store.archivedWorkspace],
    selection: new Set<string>(),
    clearSelection: vi.fn(), openPane: vi.fn(), openPaneInTree: vi.fn(), createDigest: vi.fn(),
    createMergedChat: vi.fn(), createThread: vi.fn(), activateTree: store.activateTree, archiveTree: vi.fn(),
    unarchiveTree: vi.fn(), selectProject: store.selectProject, setFocusedNodeId: vi.fn(),
  }),
  useChatNodesSnapshot: () => store.nodes,
  selectAllChats: () => [{ id: 'n-b2', title: 'Small talk', projectId: 'ws-b', projectName: 'Michi' }],
}));
// The two sets a conversation row's state reads, as the sidebar's rows do.
const rowStates = vi.hoisted(() => ({ running: new Set<string>(), waiting: new Set<string>() }));
vi.mock('../../state/runningWork', () => ({ useRunningWorkNodeIds: () => rowStates.running }));
vi.mock('../../state/attention/waitingNodes', () => ({ useWaitingOnYouNodeIds: () => rowStates.waiting }));
vi.mock('../../state/prefs', () => ({
  usePrefsContext: () => null, usePrefs: () => ({ prefs: { bypassPermissions: false }, setPref: vi.fn() }) }));
vi.mock('../../state/navigateToNode', () => ({ navigateToNode: vi.fn() }));
vi.mock('../../lib/digestPrompt', () => ({ requestDigest: vi.fn() }));
vi.mock('../../state/useNodeSearch', () => ({ useNodeSearch: () => ({ nodes: [], totalNodes: 0, status: 'ready' }) }));

beforeEach(() => {
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  store.selectProject.mockReset();
  store.activateTree.mockReset();
  rowStates.running = new Set();
  rowStates.waiting = new Set();
});

const input = () => screen.getByPlaceholderText('Find or do anything');
const groupNames = () => [...document.querySelectorAll('[data-menu="palette"] > ul')].map((ul) => ul.getAttribute('aria-label'));
const rowsOf = (group: string) => [...screen.getByRole('list', { name: group }).querySelectorAll('.ui-menu-item')];
const recentRows = () => rowsOf('Recent');
const activeRow = () => document.querySelector('[data-menu="palette"] [data-active="true"]');

describe('CommandPalette — no title bar', () => {
  it('keeps its dialog name, and closes on Esc or the scrim', () => {
    const onClose = vi.fn();
    render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeTruthy();

    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
    onClose.mockClear();
    fireEvent.mouseDown(document.querySelector('.ui-scrim')!);
    expect(onClose).toHaveBeenCalled();
  });

  it('has no key hints under the list (owner 2026-12-23): the list is the last thing in the panel', () => {
    render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={vi.fn()} />);
    expect(document.querySelector('.palette-hints, .ui-key-hints')).toBeNull();
    const dialog = screen.getByRole('dialog', { name: 'Command palette' });
    expect(dialog.lastElementChild?.querySelector('[data-menu="palette"]') ?? dialog.querySelector('[data-menu="palette"]')).not.toBeNull();
    expect(dialog.textContent).not.toMatch(/move|esc/);
  });
});

describe('CommandPalette — Recent', () => {
  it('ends a thread\'s row with its state in place of its time, as the sidebar\'s folded thread row reads it (owner 2026-12-23)', () => {
    // A branch of "Pages visibility" has a turn running; a question of "Small talk" waits on the user while its own turn runs.
    const branch = { source: 'n-b1', target: 'n-b1x', kind: 'branch' };
    (store.b.edges as unknown[]).push(branch);
    store.nodes['n-b1x'] = { nodeId: 'n-b1x', title: 'A branch', status: 'streaming' };
    store.nodes['n-b2'] = { nodeId: 'n-b2', title: 'Small talk', status: 'streaming' };
    rowStates.waiting = new Set(['n-b2']);
    try {
      render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={vi.fn()} />);
      const end = (name: string) => {
        const row = recentRows().find((r) => r.querySelector('.michi-menu-label')!.textContent === name)!;
        return [row.querySelector('.michi-menu-where')!.textContent, row.querySelector('.palette-state')!.textContent, row.querySelector('.palette-state')!.getAttribute('data-state')];
      };
      expect(end('Pages visibility')).toEqual(['Michi', 'Running', 'running']);
      // Waiting on the user comes before running.
      expect(end('Small talk')).toEqual(['Michi', 'Needs you', 'needs-you']);
      expect(end('Tool tour')[2]).toBeNull();
    } finally {
      (store.b.edges as unknown[]).length = 0;
      delete store.nodes['n-b1x'];
      store.nodes['n-b2'] = { nodeId: 'n-b2', title: 'Small talk' };
    }
  });

  it('lists the five latest threads across workspaces first, each with its workspace, then Navigate and Actions', () => {
    render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={vi.fn()} />);
    expect(groupNames()).toEqual(['Recent', 'Navigate', 'Actions']);
    // Newest first; archived threads, trashed roots and archived workspaces are left out.
    expect(recentRows().map((row) => [row.querySelector('.michi-menu-label')!.textContent, row.querySelector('.michi-menu-where')!.textContent])).toEqual([
      ['Search and tool calls', 'Tokyo trip'],
      ['Pages visibility', 'Michi'],
      ['Small talk', 'Michi'],
      ['Tool tour', 'Michi'],
      ['Fireworks', 'Tokyo trip'],
    ]);
    // Each ends with when it was last active, after its workspace.
    expect(recentRows().every((row) => row.querySelector('.palette-time') !== null && row.querySelector('.palette-state[data-state]') === null)).toBe(true);
    // The palette opens on the newest.
    expect(activeRow()).toBe(recentRows()[0]);
  });

  it('leaves out the thread on screen', () => {
    render(<CommandPalette activePage="dashboard" setPage={vi.fn()} onClose={vi.fn()} />);
    const labels = recentRows().map((row) => row.querySelector('.michi-menu-label')!.textContent);
    expect(labels).not.toContain('Search and tool calls');
    expect(labels).toEqual(['Pages visibility', 'Small talk', 'Tool tour', 'Fireworks', 'Fifth']);
  });

  it('opens a thread in another workspace as the sidebar does, on Enter', () => {
    const setPage = vi.fn();
    const onClose = vi.fn();
    render(<CommandPalette activePage="dashboard" setPage={setPage} onClose={onClose} />);
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(store.selectProject).toHaveBeenCalledWith('ws-b');
    expect(store.activateTree).toHaveBeenCalledWith('t-b1', 'ws-b');
    expect(setPage).toHaveBeenCalledWith('dashboard');
    expect(onClose).toHaveBeenCalled();
  });

  it('opens a thread in the active workspace without switching workspace, on click', () => {
    render(<CommandPalette activePage="dashboard" setPage={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText('Fireworks'));
    expect(store.selectProject).not.toHaveBeenCalled();
    expect(store.activateTree).toHaveBeenCalledWith('t-a2', 'ws-a');
  });

  it('moves through the rows in the order they show: Recent into Navigate', () => {
    render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={vi.fn()} />);
    for (let i = 0; i < 5; i += 1) fireEvent.keyDown(input(), { key: 'ArrowDown' });
    expect(activeRow()).toBe(rowsOf('Navigate')[0]);
    fireEvent.keyDown(input(), { key: 'ArrowUp' });
    expect(activeRow()).toBe(recentRows()[4]);
  });

  it('gives way to the search groups once typing starts, chats included', () => {
    render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={vi.fn()} />);
    fireEvent.change(input(), { target: { value: 'Small' } });
    expect(screen.queryByRole('list', { name: 'Recent' })).toBeNull();
    // Shaped as its Recent row was: the name, then its workspace at the row's end.
    const row = screen.getByText(paletteRow('Small talk')).closest('li')!;
    expect(row.querySelector('.michi-menu-where')?.textContent).toBe('Michi');
  });

  it('ranks as many rows for a letter in a workspace of hundreds of threads as in one of four', () => {
    const { trees } = store.a;
    const rowsRanked = (threads: typeof trees) => {
      store.a.trees = threads;
      const palette = render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={vi.fn()} />);
      fireEvent.change(input(), { target: { value: 'f' } });
      palette.unmount();
      return ranked.mock.lastCall![0] as number;
    };
    try {
      const few = rowsRanked(trees);
      expect(few).toBeGreaterThan(5);
      expect(rowsRanked([...trees, ...Array.from({ length: 300 }, (_, i) => ({ ...trees[1], id: `t-more-${i}`, lastActiveAt: 1, ...(i % 2 ? { archivedAt: 5 } : {}) }))])).toBe(few);
    } finally {
      store.a.trees = trees;
    }
  });

  it('shows a mouse that has not moved no highlight: the palette opening under it keeps the first row', () => {
    render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={vi.fn()} />);
    const rows = recentRows();
    // A pointer lying still over the list gets mouse events where it already is as the rows appear.
    fireEvent.mouseMove(rows[3], { screenX: 300, screenY: 300 });
    fireEvent.mouseMove(rows[3], { screenX: 300, screenY: 300 });
    expect(activeRow()).toBe(rows[0]);
    fireEvent.mouseMove(rows[3], { screenX: 304, screenY: 302 });
    expect(activeRow()).toBe(rows[3]);
  });
});
