import { beforeEach, describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent, within } from '@testing-library/react';
import ChatTreeList from './ChatTreeList';
import type { ChatNodeState, Project } from '../../../state/chatTypes';
import { ThreadLinesMissing } from '../../../services/api/threadLines';

const fetchLines = vi.hoisted(() => vi.fn());
vi.mock('../../../services/api/threadLines', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../services/api/threadLines')>(),
  fetchThreadLines: fetchLines,
}));
beforeEach(() => { fetchLines.mockReset().mockResolvedValue(new Map()); });

function mkProject(): Project {
  return {
    id: 'p1',
    name: 'p1',
    chatIds: ['r', 'b1'],
    edges: [{ source: 'r', target: 'b1', kind: 'branch' }],
    createdAt: 0,
    trees: [{ id: 't1', rootNodeId: 'r', createdAt: 0, lastActiveAt: 100 }],
    activeTreeId: 't1',
    artifacts: [],
  };
}

const NODES: Record<string, ChatNodeState> = {
  r: {
    nodeId: 'r',
    projectId: 'p1',
    chatId: null,
    kind: 'chat',
    title: 'root chat',
    status: 'idle',
    messages: [],
    followUps: [],
    currentModeId: null,
  } as any,
  b1: {
    nodeId: 'b1',
    projectId: 'p1',
    chatId: null,
    kind: 'chat',
    title: 'failure modes regression',
    status: 'idle',
    messages: [],
    followUps: [],
    currentModeId: null,
  } as any,
};

describe('ChatTreeList', () => {
  it('filter hides non-matching tree and says nothing matched, with a way to clear it', () => {
    const onClearFilter = vi.fn();
    render(
      <ChatTreeList
        workspace={mkProject()}
        nodes={NODES}
        filter="zzz-no-match"
        onClearFilter={onClearFilter}
        onOpen={() => {}}
      />,
    );
    expect(screen.queryByText('root chat')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('No matches for “zzz-no-match”');
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(onClearFilter).toHaveBeenCalledOnce();
  });

  it('opens the chat from its row button', () => {
    const onOpen = vi.fn();
    render(
      <ChatTreeList
        workspace={mkProject()}
        nodes={NODES}
        filter=""
        onOpen={onOpen}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'root chat' }));
    expect(onOpen).toHaveBeenCalledWith('r');
  });

  it('menu shows Pin when tree is unpinned, Unpin when pinned', () => {
    const baseActions = {
      activateTree: vi.fn(),
      archiveTree: vi.fn(),
      unarchiveTree: vi.fn(),
      pinTree: vi.fn(),
      unpinTree: vi.fn(),
      renameTree: vi.fn(),
      deleteTree: vi.fn(),
      exportTree: vi.fn(),
    };
    const { unmount } = render(
      <ChatTreeList
        workspace={mkProject()}
        nodes={NODES}
        filter=""
        onOpen={() => {}}
        menuActions={baseActions}
      />,
    );
    let listitems = screen.getAllByRole('listitem');
    let rootItem = listitems.find((el) => el.textContent?.includes('root chat'))!;
    fireEvent.mouseEnter(rootItem);
    fireEvent.click(screen.getByLabelText(/more actions/i));
    expect(screen.queryByText('Pin')).not.toBeNull();
    expect(screen.queryByText('Unpin')).toBeNull();
    unmount();

    const pinnedProject = mkProject();
    pinnedProject.trees[0].pinnedAt = 999;
    render(
      <ChatTreeList
        workspace={pinnedProject}
        nodes={NODES}
        filter=""
        onOpen={() => {}}
        menuActions={baseActions}
      />,
    );
    listitems = screen.getAllByRole('listitem');
    rootItem = listitems.find((el) => el.textContent?.includes('root chat'))!;
    fireEvent.mouseEnter(rootItem);
    fireEvent.click(screen.getByLabelText(/more actions/i));
    expect(screen.queryByText('Unpin')).not.toBeNull();
  });

  it('shows a renamed thread by the name the user gave it, and offers no Rename it cannot carry out', () => {
    const renamed = mkProject();
    renamed.trees[0].name = 'Payment bug';
    render(
      <ChatTreeList
        workspace={renamed}
        nodes={NODES}
        filter=""
        onOpen={() => {}}
        menuActions={{
          activateTree: vi.fn(), archiveTree: vi.fn(), unarchiveTree: vi.fn(), pinTree: vi.fn(),
          unpinTree: vi.fn(), renameTree: vi.fn(), deleteTree: vi.fn(), exportTree: vi.fn(),
        }}
      />,
    );
    const rootItem = screen.getAllByRole('listitem').find((el) => el.textContent?.includes('Payment bug'))!;
    expect(rootItem.textContent).not.toContain('root chat');
    fireEvent.mouseEnter(rootItem);
    fireEvent.click(screen.getByLabelText(/more actions/i));
    expect(screen.queryByText('Pin')).not.toBeNull();
    expect(screen.queryByText(/Rename/)).toBeNull();
  });

  it('selects threads with their checkboxes in manage mode, Shift extending the range', () => {
    const project = mkProject();
    project.chatIds = ['r', 'b1', 'r2', 'r3'];
    project.trees = [
      { id: 't1', rootNodeId: 'r', createdAt: 0, lastActiveAt: 300 },
      { id: 't2', rootNodeId: 'r2', createdAt: 0, lastActiveAt: 200 },
      { id: 't3', rootNodeId: 'r3', createdAt: 0, lastActiveAt: 100 },
    ];
    const nodes = { ...NODES, r2: { ...NODES.r, nodeId: 'r2', title: 'second' }, r3: { ...NODES.r, nodeId: 'r3', title: 'third' } };
    const treeSelection = new Set<string>();
    const toggleTreeSelection = vi.fn((id: string) => { if (!treeSelection.delete(id)) treeSelection.add(id); });
    const onOpen = vi.fn();
    render(
      <ChatTreeList
        workspace={project}
        nodes={nodes}
        filter=""
        onOpen={onOpen}
        manageMode
        bulkActions={{
          treeSelection, toggleTreeSelection, clearTreeSelection: vi.fn(),
        }}
      />,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select root chat' }));
    expect([...treeSelection]).toEqual(['t1']);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select third' }), { shiftKey: true });
    expect([...treeSelection]).toEqual(['t1', 't2', 't3']);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('opens the row menu from ⋯ without a hover and without opening the thread', () => {
    const onOpen = vi.fn();
    render(
      <ChatTreeList
        workspace={mkProject()}
        nodes={NODES}
        filter=""
        onOpen={onOpen}
        menuActions={{
          activateTree: vi.fn(), archiveTree: vi.fn(), unarchiveTree: vi.fn(), pinTree: vi.fn(),
          unpinTree: vi.fn(), renameTree: vi.fn(), deleteTree: vi.fn(), exportTree: vi.fn(),
        }}
      />,
    );
    const more = screen.getByRole('button', { name: 'More actions' });
    fireEvent.click(more);
    expect(screen.queryByText('Pin')).not.toBeNull();
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(onOpen).not.toHaveBeenCalled();
  });
});

/** `count` threads, the newest first, ten minutes apart. */
function manyThreads(count: number, now = Date.now()) {
  const ids = Array.from({ length: count }, (_, i) => `n${i}`);
  const project: Project = {
    ...mkProject(), chatIds: ids, edges: [],
    trees: ids.map((id, i) => ({ id: `tree-${id}`, rootNodeId: id, createdAt: 0, lastActiveAt: now - i * 600_000 })),
  };
  return { project, nodes: Object.fromEntries(ids.map((id) => [id, { ...NODES.r, nodeId: id, title: `Thread ${id}` }])) };
}
const settle = () => act(async () => { await Promise.resolve(); });

describe('ChatTreeList now cards', () => {
  const { project, nodes } = manyThreads(6);
  const live = new Map([0, 1, 2, 3, 5].map((i) => [`tree-n${i}`, i === 1 ? 'waiting' as const : 'running' as const]));

  it('shows the four newest live threads as cards and leaves the rest in the list, marked', () => {
    const { container } = render(<ChatTreeList workspace={project} nodes={nodes} filter="" onOpen={() => {}} live={live} />);
    const cards = within(screen.getByRole('list', { name: 'Now' })).getAllByRole('listitem');
    expect(cards.map((card) => card.querySelector('button')?.textContent)).toEqual(['Thread n0', 'Thread n1', 'Thread n2', 'Thread n3']);
    expect(cards.map((card) => card.querySelector('.ws-state')?.textContent)).toEqual(['Running', 'Needs you', 'Running', 'Running']);
    const rows = [...container.querySelectorAll('.wm-row')];
    expect(rows.map((row) => row.querySelector('.wm-row__title')?.textContent)).toEqual(['Thread n4', 'Thread n5']);
    expect(rows[1].querySelector('.ws-state')?.textContent).toBe('Running');
  });

  it('has none while searching or selecting: the list has them all', () => {
    const { container, rerender } = render(<ChatTreeList workspace={project} nodes={nodes} filter="thread" onOpen={() => {}} live={live} />);
    expect(screen.queryByRole('list', { name: 'Now' })).toBeNull();
    expect(container.querySelectorAll('.wm-row')).toHaveLength(6);
    rerender(<ChatTreeList workspace={project} nodes={nodes} filter="" onOpen={() => {}} live={live} manageMode />);
    expect(screen.queryByRole('list', { name: 'Now' })).toBeNull();
    expect(container.querySelectorAll('.wm-row')).toHaveLength(6);
  });
});

describe('ChatTreeList branches', () => {
  it('open under the row from its count, and by themselves when a search hits one', () => {
    const { rerender } = render(<ChatTreeList workspace={mkProject()} nodes={NODES} filter="" onOpen={() => {}} />);
    expect(screen.queryByText('failure modes regression')).toBeNull();
    const count = screen.getByRole('button', { name: '1 branch' });
    fireEvent.click(count);
    expect(count.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('failure modes regression')).toBeTruthy();
    fireEvent.click(count);
    expect(screen.queryByText('failure modes regression')).toBeNull();
    rerender(<ChatTreeList workspace={mkProject()} nodes={NODES} filter="regress" onOpen={() => {}} />);
    expect(screen.getByText('failure modes regression')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '1 branch' }));
    expect(screen.queryByText('failure modes regression')).toBeNull();
  });
});

describe('ChatTreeList long lists', () => {
  it('renders the first hundred of 2,400 threads and a hundred more as the end comes near', () => {
    let reach: IntersectionObserverCallback = () => {};
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback) { reach = callback; }
      observe() {}
      disconnect() {}
    });
    try {
      const { project, nodes } = manyThreads(2400);
      const { container } = render(<ChatTreeList workspace={project} nodes={nodes} filter="" onOpen={() => {}} />);
      expect(container.querySelectorAll('.wm-row')).toHaveLength(100);
      act(() => reach([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
      expect(container.querySelectorAll('.wm-row')).toHaveLength(200);
    } finally { vi.unstubAllGlobals(); }
  });
});

describe('ChatTreeList lines', () => {
  it('asks for the rows shown, in batches of 25, once until a thread is active again', async () => {
    const { project, nodes } = manyThreads(150);
    fetchLines.mockImplementation(async (_id: string, ids: string[]) => new Map(ids.map((id) => [id, `line of ${id}`])));
    const { rerender } = render(<ChatTreeList workspace={project} nodes={nodes} filter="" onOpen={() => {}} />);
    await settle();
    expect(fetchLines.mock.calls.map(([id, ids]) => [id, ids.length])).toEqual([['p1', 25], ['p1', 25], ['p1', 25], ['p1', 25]]);
    expect(fetchLines.mock.calls[0][1][0]).toBe('n0');
    expect(screen.getByText('line of n0')).toBeTruthy();
    rerender(<ChatTreeList workspace={{ ...project }} nodes={nodes} filter="" onOpen={() => {}} />);
    await settle();
    expect(fetchLines).toHaveBeenCalledTimes(4);
    const bumped = { ...project, trees: project.trees.map((tree, i) => (i === 3 ? { ...tree, lastActiveAt: Date.now() + 1 } : tree)) };
    rerender(<ChatTreeList workspace={bumped} nodes={nodes} filter="" onOpen={() => {}} />);
    await settle();
    expect(fetchLines).toHaveBeenCalledTimes(5);
    expect(fetchLines.mock.calls[4][1]).toEqual(['n3']);
  });

  it('has one request out at a time, and asks next for what is on screen by then', async () => {
    const { project, nodes } = manyThreads(150);
    const answers: Array<() => void> = [];
    fetchLines.mockImplementation(() => new Promise((resolve) => { answers.push(() => resolve(new Map())); }));
    const view = (shown: Project) => <ChatTreeList workspace={shown} nodes={nodes} filter="" onOpen={() => {}} />;
    const { rerender, unmount } = render(view(project));
    await settle();
    expect(fetchLines).toHaveBeenCalledTimes(1);
    rerender(view({ ...project, trees: project.trees.slice(60) }));
    await settle();
    expect(fetchLines).toHaveBeenCalledTimes(1);
    await act(async () => { answers[0](); });
    expect(fetchLines).toHaveBeenCalledTimes(2);
    expect(fetchLines.mock.calls[1][1][0]).toBe('n60');
    unmount();
    await act(async () => { answers[1](); });
    expect(fetchLines).toHaveBeenCalledTimes(2);
  });

  it('asks a backend without lines once, and shows rows without them', async () => {
    const { project, nodes } = manyThreads(3);
    fetchLines.mockRejectedValue(new ThreadLinesMissing());
    const { container, rerender } = render(<ChatTreeList workspace={project} nodes={nodes} filter="" onOpen={() => {}} />);
    await settle();
    rerender(<ChatTreeList workspace={{ ...project, trees: project.trees.map((tree) => ({ ...tree, lastActiveAt: tree.lastActiveAt + 5 })) }} nodes={nodes} filter="" onOpen={() => {}} />);
    await settle();
    expect(fetchLines).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll('.wm-row')).toHaveLength(3);
    expect(container.querySelector('.wm-line-in')).toBeNull();
  });

  it('drops an answer that arrives after the workspace changed', async () => {
    const { project, nodes } = manyThreads(1);
    let answer: (lines: Map<string, string>) => void = () => {};
    fetchLines.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const { rerender } = render(<ChatTreeList workspace={project} nodes={nodes} filter="" onOpen={() => {}} />);
    rerender(<ChatTreeList workspace={{ ...project, id: 'p2' }} nodes={nodes} filter="" onOpen={() => {}} />);
    await act(async () => { answer(new Map([['n0', 'stale line']])); });
    expect(screen.queryByText('stale line')).toBeNull();
  });
});
