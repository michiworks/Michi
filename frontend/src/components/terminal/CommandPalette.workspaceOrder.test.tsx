/** ⌘K's Workspaces group lists them most recently used first, as Home's chip does (UX-IA-06). */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CommandPalette from './CommandPalette';

const store = vi.hoisted(() => {
  const ws = (id: string, name: string, createdAt: number, lastActiveAt?: number) => ({
    id, name, edges: [], createdAt, activeTreeId: lastActiveAt ? `t-${id}` : null,
    chatIds: lastActiveAt ? [`n-${id}`] : [],
    trees: lastActiveAt ? [{ id: `t-${id}`, rootNodeId: `n-${id}`, name: '', createdAt, lastActiveAt }] : [],
  });
  const active = ws('ws-here', 'Here ws', 1, 1000);
  const projects = [active, ws('ws-old', 'Old ws', 50), ws('ws-mid', 'Mid ws', 2, 300), ws('ws-new', 'New ws', 3, 900)];
  const nodes: Record<string, unknown> = Object.fromEntries(projects.flatMap((p) => p.chatIds.map((id) => [id, { nodeId: id, title: `${p.name} thread` }])));
  return { ws, active, projects, nodes };
});

vi.mock('../../state/chatStore', () => ({
  useChatStore: () => ({
    activeProject: store.active,
    projects: store.projects,
    selection: new Set<string>(),
    clearSelection: vi.fn(), openPane: vi.fn(), openPaneInTree: vi.fn(),
    createMergedChat: vi.fn(), createThread: vi.fn(), activateTree: vi.fn(), archiveTree: vi.fn(),
    unarchiveTree: vi.fn(), selectProject: vi.fn(), setFocusedNodeId: vi.fn(),
  }),
  useChatNodesSnapshot: () => store.nodes,
  selectAllChats: () => [],
}));
// The two sets a conversation row's state reads, as the sidebar's rows do: none here.
vi.mock('../../state/runningWork', () => ({ useRunningWorkNodeIds: () => new Set<string>() }));
vi.mock('../../state/attention/waitingNodes', () => ({ useWaitingOnYouNodeIds: () => new Set<string>() }));
vi.mock('../../state/prefs', () => ({
  usePrefsContext: () => null, usePrefs: () => ({ prefs: { bypassPermissions: false }, setPref: vi.fn() }) }));
vi.mock('../../state/navigateToNode', () => ({ navigateToNode: vi.fn() }));
vi.mock('../../state/useNodeSearch', () => ({ useNodeSearch: () => ({ nodes: [], totalNodes: 0, status: 'ready' }) }));

beforeEach(() => {
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
});

describe('CommandPalette — workspace order', () => {
  it('lists the other workspaces most recently used first, not in the order they were made', () => {
    render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={vi.fn()} />);
    fireEvent.change(screen.getByPlaceholderText('Find or do anything'), { target: { value: 'ws' } });
    const rows = [...screen.getByRole('list', { name: 'Workspaces' }).querySelectorAll('.ui-menu-item')].map((row) => row.textContent ?? '');
    expect(rows.map((text) => text.match(/^(\w+) ws/)?.[1])).toEqual(['New', 'Mid', 'Old']);
  });

  it('lists five at most, the one named exactly as typed first', () => {
    const added = [store.ws('ws-lab', 'Lab', 1), ...Array.from({ length: 6 }, (_, i) => store.ws(`ws-lab-${i}`, `Lab ${i}`, 100 + i))];
    store.projects.push(...added);
    try {
      render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={vi.fn()} />);
      fireEvent.change(screen.getByPlaceholderText('Find or do anything'), { target: { value: 'lab' } });
      const rows = [...screen.getByRole('list', { name: 'Workspaces' }).querySelectorAll<HTMLElement>('.ui-menu-item')];
      expect(rows).toHaveLength(5);
      expect(rows[0].querySelector('.michi-menu-label')?.textContent).toBe('Lab');
      expect(rows[0].dataset.active).toBe('true');
    } finally {
      store.projects.splice(-added.length);
    }
  });
});
