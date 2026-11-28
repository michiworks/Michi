import { render, screen, fireEvent } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import TreeSelectionBar from './TreeSelectionBar';

// Mock the chatStore module so we can control hook return values.
vi.mock('../../state/chatStore', () => ({
  useChatStore: vi.fn(),
  useChatNodesSnapshot: vi.fn(),
  useChatProjects: vi.fn(),
  useChatActions: vi.fn(),
  useStructuralSelector: vi.fn(),
}));

import * as chatStoreModule from '../../state/chatStore';

function makeStore(overrides: Record<string, unknown> = {}) {
  return {
    treeSelection: new Set<string>(),
    clearTreeSelection: vi.fn(),
    selectAllTrees: vi.fn(),
    bulkArchiveTrees: vi.fn(),
    bulkDeleteTrees: vi.fn(),
    createMergedChat: vi.fn(),
    activeProject: {
      id: 'proj-1',
      name: 'Test',
      chatIds: ['n-1', 'n-2'],
      edges: [],
      createdAt: 0,
      trees: [
        { id: 't-1', rootNodeId: 'n-1', name: 'Thread 1', lastActiveAt: 0 },
        { id: 't-2', rootNodeId: 'n-2', name: 'Thread 2', lastActiveAt: 0 },
      ],
      activeTreeId: 't-1',
      artifacts: [],
    },
    ...overrides,
  };
}

function makeNodes(overrides: Record<string, unknown> = {}) {
  return {
    'n-1': { status: 'idle', messages: [], projectId: 'proj-1' },
    'n-2': { status: 'idle', messages: [], projectId: 'proj-1' },
    ...overrides,
  };
}

function mockHooks(store: ReturnType<typeof makeStore>, nodes = makeNodes()) {
  vi.mocked(chatStoreModule.useChatStore).mockReturnValue(store as never);
  vi.mocked(chatStoreModule.useChatNodesSnapshot).mockReturnValue(nodes as never);
  vi.mocked(chatStoreModule.useChatProjects).mockReturnValue({
    treeSelection: store.treeSelection,
    activeProject: store.activeProject,
  } as never);
  vi.mocked(chatStoreModule.useChatActions).mockReturnValue({
    clearTreeSelection: store.clearTreeSelection,
    selectAllTrees: store.selectAllTrees,
    bulkArchiveTrees: store.bulkArchiveTrees,
    bulkDeleteTrees: store.bulkDeleteTrees,
    createMergedChat: store.createMergedChat,
  } as never);
  vi.mocked(chatStoreModule.useStructuralSelector).mockImplementation(
    ((selector: (nodesMap: Record<string, unknown>) => unknown) => selector(nodes)) as never,
  );
}

describe('TreeSelectionBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Suppress window.confirm calls in jsdom
    vi.spyOn(window, 'confirm').mockReturnValue(true);
  });

  // Merge takes chats of one thread (owner, 2026-11-24); threads are never one.
  it('offers no Merge for a selection of threads', () => {
    const createMergedChat = vi.fn();
    mockHooks(makeStore({ treeSelection: new Set(['t-1', 't-2']), createMergedChat }));
    render(<TreeSelectionBar />);
    expect(screen.getByRole('toolbar', { name: '2 selected' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /merge/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Archive' })).toBeTruthy();
  });

  it('fits on one line: the count, then All, Archive, Delete and the clear ×', () => {
    mockHooks(makeStore({ treeSelection: new Set(['t-1', 't-2']) }));
    render(<TreeSelectionBar />);
    const bar = screen.getByRole('toolbar', { name: '2 selected' });
    expect(bar.className).toBe('tree-selection-bar');
    expect([...bar.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent))
      .toEqual(['Select all', 'Archive', 'Delete', 'Clear selection']);
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('selects every thread with All, which rests disabled once all are selected, and × clears', () => {
    const store = makeStore({ treeSelection: new Set(['t-1']) });
    mockHooks(store);
    const { rerender } = render(<TreeSelectionBar />);
    const all = screen.getByRole('button', { name: 'Select all' }) as HTMLButtonElement;
    expect(all.disabled).toBe(false);
    fireEvent.click(all);
    expect(store.selectAllTrees).toHaveBeenCalledOnce();

    mockHooks({ ...store, treeSelection: new Set(['t-1', 't-2']) });
    rerender(<TreeSelectionBar />);
    expect((screen.getByRole('button', { name: 'Select all' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(store.clearTreeSelection).toHaveBeenCalledOnce();
  });

});
