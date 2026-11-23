import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatAction, ChatNodeState, Project, Tree } from './chatTypes';

const api = vi.hoisted(() => ({ fetchTreeMessageSnapshot: vi.fn(), fetchTreeMessagePage: vi.fn() }));
vi.mock('../services/api', () => api);

import { TREE_PRELOAD_PAGE, TreeMessageRequests } from './treeMessageRequests';
import { SIDEBAR_PRELOAD_LIMIT, SIDEBAR_PRELOAD_START_MS, sidebarPreloadTargets, useSidebarPreload } from './useSidebarPreload';

const prefs = { sidebarExpanded: { workspaces: {}, threads: {}, branches: {} }, workspaceOrder: [], sidebarThreadLimit: 5 };

function tree(id: string, lastActiveAt: number, extra: Partial<Tree> = {}): Tree {
  return { id, rootNodeId: `n-${id}`, createdAt: 1, lastActiveAt, ...extra };
}
function project(id: string, trees: Tree[], activeTreeId: string, extra: Partial<Project> = {}): Project {
  return { id, name: id, chatIds: trees.map((t) => t.rootNodeId), edges: [], artifacts: [], createdAt: 1, trees, activeTreeId, ...extra };
}
function placeholders(projects: Project[]): Record<string, ChatNodeState> {
  return Object.fromEntries(projects.flatMap((p) => p.trees.map((t) => [t.rootNodeId, {
    nodeId: t.rootNodeId, projectId: p.id, kind: 'chat', chatId: null, messages: [], messagesLoaded: false,
    messageCount: 1, followUps: [], status: 'idle',
  } as ChatNodeState])));
}
const row = (nodeId: string) => ({ id: `m-${nodeId}`, node_id: nodeId, role: 'user', content: 'Newest', seq: 9, created_at: 1 });
const deferred = () => {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

describe('sidebarPreloadTargets', () => {
  it('orders the active rows, Home recents, open rows, then closed workspaces\' threads, skipping loaded ones', () => {
    const a = project('a', [tree('a0', 10), tree('a1', 9), tree('a2', 8), tree('a3', 7, { archivedAt: 5 })], 'a0');
    const b = project('b', [tree('b0', 50), tree('b1', 40)], 'b1');
    const c = project('c', [tree('c0', 3), tree('c1', 2)], 'c0');
    const d = project('d', [tree('d0', 1), tree('d1', 0)], 'd1');
    const nodes = placeholders([a, b, c, d]);
    nodes['n-a2'] = { ...nodes['n-a2']!, messagesLoaded: true };
    const expanded = { ...prefs, sidebarExpanded: { ...prefs.sidebarExpanded, workspaces: { c: true } } };
    expect(sidebarPreloadTargets([a, b, c, d], nodes, expanded, 'a', 1_000).map((t) => t.treeId))
      // a0 is on screen, a2 is loaded, a3 archived; b0 and b1 are Home's recents
      // (with a0); c is open; d is closed, so what a click on it opens.
      .toEqual(['a1', 'b0', 'b1', 'c0', 'c1', 'd1']);
  });

  it('leaves out workspaces folded into Earlier until that group is open, but not Home\'s recents', () => {
    const month = 31 * 24 * 60 * 60 * 1000;
    const a = project('a', [tree('a0', month + 10), tree('a1', month + 9)], 'a0');
    const old = project('old', [tree('o0', 5), tree('o1', 4), tree('o2', 3), tree('o3', 2)], 'o0');
    const nodes = placeholders([a, old]);
    const open = { ...prefs, sidebarExpanded: { ...prefs.sidebarExpanded, workspaces: { old: true } } };
    const now = 2 * month;
    // o0 is one of Home's three recents; the folded workspace's other rows are not.
    expect(sidebarPreloadTargets([a, old], nodes, open, 'a', now).map((t) => t.treeId)).toEqual(['a1', 'o0']);
    const earlierOpen = { ...open, sidebarExpanded: { ...open.sidebarExpanded, groups: { earlier: true } } };
    expect(sidebarPreloadTargets([a, old], nodes, earlierOpen, 'a', now).map((t) => t.treeId)).toEqual(['a1', 'o0', 'o1', 'o2', 'o3']);
  });

  it('stops at the limit and at the row limit', () => {
    const trees = Array.from({ length: 30 }, (_, i) => tree(`t${i}`, 100 - i));
    const many = project('m', trees, 't0');
    const ids = sidebarPreloadTargets([many], placeholders([many]), { ...prefs, sidebarThreadLimit: 3 }, 'm').map((t) => t.treeId);
    expect(ids).toEqual(['t1', 't2']);
    const wide = sidebarPreloadTargets([many], placeholders([many]), { ...prefs, sidebarThreadLimit: 50 }, 'm');
    expect(wide).toHaveLength(SIDEBAR_PRELOAD_LIMIT);
  });
});

describe('useSidebarPreload', () => {
  let requests: TreeMessageRequests;
  beforeEach(() => {
    vi.useFakeTimers();
    api.fetchTreeMessageSnapshot.mockReset();
    api.fetchTreeMessagePage.mockReset();
    requests = new TreeMessageRequests({ phoneLayout: () => false });
  });
  afterEach(() => { requests.clear(); vi.useRealTimers(); });

  function mount(projects: Project[], activeProjectId: string, noteRemotePage = vi.fn()) {
    const nodesRef = { current: placeholders(projects) };
    const dispatch = vi.fn((action: ChatAction) => {
      if (action.type !== 'messages-loaded') return;
      for (const id of action.nodeIds) {
        nodesRef.current[id] = { ...nodesRef.current[id]!, messages: action.messagesByNode[id] ?? [], messagesLoaded: true };
      }
    });
    const hook = renderHook((props: { projects: Project[]; activeProjectId: string }) => useSidebarPreload({
      hydrated: true, ...props, prefs, nodesRef, dispatch, requests, noteRemotePage,
    }), { initialProps: { projects, activeProjectId } });
    return { ...hook, nodesRef, dispatch, noteRemotePage };
  }

  it('reads first pages one at a time after the workspace settles and installs them', async () => {
    const reads = [deferred(), deferred()];
    api.fetchTreeMessagePage.mockReturnValueOnce(reads[0]!.promise).mockReturnValueOnce(reads[1]!.promise);
    const ws = project('a', [tree('a0', 10), tree('a1', 9), tree('a2', 8)], 'a0');
    const { nodesRef, dispatch } = mount([ws], 'a');

    await act(async () => { await vi.advanceTimersByTimeAsync(SIDEBAR_PRELOAD_START_MS - 1); });
    expect(api.fetchTreeMessagePage).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(api.fetchTreeMessagePage).toHaveBeenCalledExactlyOnceWith('a', 'a1', undefined, expect.any(AbortSignal), TREE_PRELOAD_PAGE);

    await act(async () => { reads[0]!.resolve({ messages: [row('n-a1')] }); await vi.advanceTimersByTimeAsync(1000); });
    expect(nodesRef.current['n-a1']).toMatchObject({ messagesLoaded: true, messages: [{ id: 'm-n-a1' }] });
    expect(api.fetchTreeMessagePage).toHaveBeenCalledTimes(2);
    expect(api.fetchTreeMessagePage).toHaveBeenLastCalledWith('a', 'a2', undefined, expect.any(AbortSignal), TREE_PRELOAD_PAGE);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('leaves a read a click joined to the thread\'s own loader', async () => {
    const read = deferred();
    api.fetchTreeMessagePage.mockReturnValueOnce(read.promise).mockReturnValue(new Promise(() => {}));
    const ws = project('a', [tree('a0', 10), tree('a1', 9)], 'a0');
    const { nodesRef, dispatch } = mount([ws], 'a');
    await act(async () => { await vi.advanceTimersByTimeAsync(SIDEBAR_PRELOAD_START_MS + 1000); });
    expect(requests.acquire(ws, 'a1', nodesRef.current, new AbortController().signal)).not.toBeNull();
    await act(async () => { read.resolve({ messages: [row('n-a1')] }); await vi.advanceTimersByTimeAsync(0); });
    expect(dispatch).not.toHaveBeenCalled();
    expect(api.fetchTreeMessagePage).toHaveBeenCalledTimes(1);
  });

  it('hands a remote thread\'s page to the snapshot cache only once it is opened', async () => {
    const page = { messages: [row('n-a1')] };
    api.fetchTreeMessagePage.mockResolvedValue(page);
    const ws = project('a', [tree('a0', 10), tree('a1', 9)], 'a0', { backendConnectionId: 'remote-x' });
    const { rerender, noteRemotePage, nodesRef } = mount([ws], 'a');
    await act(async () => { await vi.advanceTimersByTimeAsync(SIDEBAR_PRELOAD_START_MS + 3000); });
    expect(nodesRef.current['n-a1']?.messagesLoaded).toBe(true);
    expect(noteRemotePage).not.toHaveBeenCalled();
    const opened = { ...ws, activeTreeId: 'a1' };
    rerender({ projects: [opened], activeProjectId: 'a' });
    expect(noteRemotePage).toHaveBeenCalledExactlyOnceWith(opened, 'a1', page);
  });

  it('gives up on a thread after a few failed reads', async () => {
    api.fetchTreeMessagePage.mockRejectedValue(new Error('down'));
    const ws = project('a', [tree('a0', 10), tree('a1', 9)], 'a0');
    mount([ws], 'a');
    await act(async () => { await vi.advanceTimersByTimeAsync(SIDEBAR_PRELOAD_START_MS + 60_000); });
    expect(api.fetchTreeMessagePage).toHaveBeenCalledTimes(3);
  });
});
