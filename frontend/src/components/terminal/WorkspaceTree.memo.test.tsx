/**
 * WorkspaceRow is memoized: a WorkspaceTree render that changes nothing a
 * row reads (its parent re-rendering, a streamed token in between) must not
 * render the rows again, and one that changes what a row reads (a thread or
 * branch trashed or restored, a pin, the threads' order or number, a thread
 * folded, an unread reply) must render it and show the change. Rows are
 * counted through workspaceAccent, which a card-mode row calls once per
 * render and nothing else in the tree calls.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useState } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import WorkspaceTree from './WorkspaceTree';
import { ChatProvider, useChatActions, useChatStore } from '../../state/chatStore';
import { PrefsProvider } from '../../state/prefs';
import type { ChatNodeState, Project } from '../../state/chatTypes';

const rowRenders = vi.hoisted(() => new Map<string, number>());

vi.mock('./workspaceAccent', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./workspaceAccent')>();
  return {
    ...actual,
    workspaceAccent: (id: string) => {
      rowRenders.set(id, (rowRenders.get(id) ?? 0) + 1);
      return actual.workspaceAccent(id);
    },
  };
});

vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    listAgentModes: vi.fn().mockResolvedValue({ availableModes: [], defaultModeId: null }),
    fetchAllWorkspacesMeta: vi.fn().mockResolvedValue([]),
    fetchTreeMessages: vi.fn().mockResolvedValue([]),
    fetchWorkspaces: vi.fn().mockResolvedValue([]),
    fetchWorkspace: vi.fn().mockResolvedValue(null),
    warmCwd: vi.fn().mockResolvedValue(undefined),
  };
});

function chat(nodeId: string, projectId: string, title: string): ChatNodeState {
  return { nodeId, chatId: null, projectId, kind: 'chat', title, messages: [], followUps: [], status: 'idle' };
}

function seed() {
  const now = Date.now();
  const nodes: Record<string, ChatNodeState> = {
    rootA: chat('rootA', 'p1', 'Thread A'),
    childA: chat('childA', 'p1', 'Child of A'),
    childA2: chat('childA2', 'p1', 'Child A2'),
    rootA2: chat('rootA2', 'p1', 'Thread A2'),
    rootB: chat('rootB', 'p2', 'Thread B'),
  };
  const projects: Project[] = [
    {
      id: 'p1', name: 'First workspace', cwd: '~/x',
      chatIds: ['rootA', 'childA', 'childA2', 'rootA2'],
      edges: [{ source: 'rootA', target: 'childA', kind: 'branch' }, { source: 'rootA', target: 'childA2', kind: 'branch' }],
      trees: [
        { id: 'tA', rootNodeId: 'rootA', createdAt: 0, lastActiveAt: now - 100 },
        { id: 'tA2', rootNodeId: 'rootA2', createdAt: 0, lastActiveAt: now - 150 },
      ],
      activeTreeId: 'tA', createdAt: 0,
    },
    {
      id: 'p2', name: 'Second workspace', cwd: '~/y',
      chatIds: ['rootB'], edges: [],
      trees: [{ id: 'tB', rootNodeId: 'rootB', createdAt: 0, lastActiveAt: now - 200 }],
      activeTreeId: 'tB', createdAt: 0,
    },
  ];
  localStorage.setItem('michi:v1:state', JSON.stringify({ version: 2, projects, nodes, activeProjectId: 'p1' }));
  localStorage.setItem('michi:migrated', '1');
}

let dispatch: ReturnType<typeof useChatActions>['dispatch'] | null = null;
let store: ReturnType<typeof useChatStore> | null = null;
let rerenderParent: ((chatViewActive?: boolean) => void) | null = null;

/** Stands in for the Sidebar: re-renders the tree inside the providers, as the app does. */
function Parent() {
  dispatch = useChatActions().dispatch;
  store = useChatStore();
  const [state, setState] = useState({ renders: 0, chatViewActive: true });
  rerenderParent = (chatViewActive = state.chatViewActive) =>
    setState((cur) => ({ renders: cur.renders + 1, chatViewActive }));
  return <WorkspaceTree chatViewActive={state.chatViewActive} />;
}

function tree() {
  return (
    <PrefsProvider>
      <ChatProvider>
        <Parent />
      </ChatProvider>
    </PrefsProvider>
  );
}

const renders = () => ({ p1: rowRenders.get('p1') ?? 0, p2: rowRenders.get('p2') ?? 0 });

beforeEach(() => {
  localStorage.clear();
  rowRenders.clear();
  dispatch = null;
  store = null;
});

const row = (nodeId: string) => document.querySelector<HTMLElement>(`[data-sidebar-row="${nodeId}"]`);
/** `a` is drawn above `b`. */
const above = (a: string, b: string) => !!(row(a)!.compareDocumentPosition(row(b)!) & Node.DOCUMENT_POSITION_FOLLOWING);

async function settledTree() {
  seed();
  render(tree());
  await screen.findByText('Child of A');
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
}

/** Runs `change` and expects the first workspace's row to have rendered again. */
function expectRowRenders(change: () => void) {
  const before = renders().p1;
  act(change);
  expect(renders().p1).toBeGreaterThan(before);
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('WorkspaceRow memo', () => {
  it('skips the rows when the tree re-renders with nothing they read changed', async () => {
    seed();
    render(tree());
    await screen.findByText('Child of A');
    // Let hydration and the prefs load settle before counting.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    const settled = renders();
    expect(settled.p1).toBeGreaterThan(0);
    expect(settled.p2).toBeGreaterThan(0);

    // The parent re-renders the tree with the same props.
    act(() => { rerenderParent!(); });
    expect(renders()).toEqual(settled);

    // A streamed token replaces the nodes map without a structural change:
    // isNodeAlive and nodePinnedAt keep their identity.
    act(() => { dispatch!({ type: 'chunk', nodeId: 'rootA', assistantId: 'none', text: 'x' }); });
    act(() => { rerenderParent!(); });
    expect(renders()).toEqual(settled);

    // A prop the rows read still reaches them.
    act(() => { rerenderParent!(false); });
    expect(renders().p1).toBeGreaterThan(settled.p1);
    expect(renders().p2).toBeGreaterThan(settled.p2);
  });

  it('renders a row again and shows the change when trashing or restoring changes isAlive', async () => {
    await settledTree();
    expectRowRenders(() => { store!.deleteNode('childA'); });
    expect(screen.queryByText('Child of A')).toBeNull();
    expectRowRenders(() => { store!.restoreLastDeletion(); });
    expect(screen.getByText('Child of A')).toBeTruthy();

    expectRowRenders(() => { store!.deleteTree('tA2'); });
    expect(screen.queryByText('Thread A2')).toBeNull();
    expectRowRenders(() => { store!.restoreLastDeletion(); });
    expect(screen.getByText('Thread A2')).toBeTruthy();
  });

  it('renders a row again when a pin changes nodePinnedAt', async () => {
    await settledTree();
    expect(above('childA', 'childA2')).toBe(true);
    // Only the node changes: no workspace, tree or edge does.
    expectRowRenders(() => { dispatch!({ type: 'pin-node', nodeId: 'childA2', now: Date.now() }); });
    expect(above('childA2', 'childA')).toBe(true);
    expect(row('childA2')!.querySelector('[aria-label="Pinned"]')).not.toBeNull();
    expectRowRenders(() => { dispatch!({ type: 'unpin-node', nodeId: 'childA2' }); });
    expect(above('childA', 'childA2')).toBe(true);
  });

  it('renders a row again when its threads are reordered or one is added (sortedTrees)', async () => {
    await settledTree();
    expect(above('rootA', 'rootA2')).toBe(true);
    expectRowRenders(() => { store!.pinTree('tA2'); });
    expect(above('rootA2', 'rootA')).toBe(true);

    let created: string | null = null;
    expectRowRenders(() => { created = store!.createThread(); });
    expect(created).toBeTruthy();
    expect(row(created!)).not.toBeNull();
  });

  it('renders a row again when a thread is folded or unfolded (isThreadExpanded)', async () => {
    await settledTree();
    expect(row('rootA')!.getAttribute('aria-expanded')).toBe('true');
    const caret = () => row('rootA')!.querySelector<HTMLElement>('[data-card-caret]')!;
    expectRowRenders(() => { caret().click(); });
    expect(row('rootA')!.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Child of A')).toBeNull();
    expectRowRenders(() => { caret().click(); });
    expect(row('rootA')!.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Child of A')).toBeTruthy();
  });

  it('renders a row again when a reply leaves a branch unread', async () => {
    await settledTree();
    expect(row('childA')!.querySelector('[data-rail="unread"]')).toBeNull();
    expectRowRenders(() => {
      dispatch!({ type: 'user-send', nodeId: 'childA', userText: 'q', assistantId: 'childA-a1' });
      dispatch!({ type: 'done', nodeId: 'childA', assistantId: 'childA-a1', completion: { completionSeq: 1, seenCompletionSeq: 0 } });
    });
    expect(row('childA')!.querySelector('[data-rail="unread"]')).not.toBeNull();
    expectRowRenders(() => { dispatch!({ type: 'node-viewed', nodeId: 'childA', viewedAt: Date.now(), seen: true }); });
    expect(row('childA')!.querySelector('[data-rail="unread"]')).toBeNull();
  });
});
