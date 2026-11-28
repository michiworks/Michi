import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, renderHook } from '@testing-library/react';
import type { RunSummaryV1 } from 'michi-shared';
import { SseHttpError } from '../services/api/sseParser';
import type { RunsFeedHandlers } from '../services/api/runs';
import {
  RunsDomainProvider,
  runsDomainReducer,
  runTree,
  useOptionalRunsDomain,
  useRun,
  useRunChildren,
  useRunIndex,
  useRunTree,
  type RunsDomainApi,
  type RunsDomainState,
} from './runsDomain';

function summary(id: string, patch: Partial<RunSummaryV1> = {}): RunSummaryV1 {
  const parentRunId = patch.parentRunId ?? null;
  return {
    version: 1, id, workspaceId: 'ws', executor: 'headless', skin: 'task', parentRunId, rootRunId: parentRunId ? 'root' : id, nodeId: null,
    caller: { nodeId: 'n1', turnId: null, messageId: null, toolCallId: null }, title: id, runtime: 'codex',
    status: 'running', waitingReason: null, activeAttemptId: null, revision: 1, latestEventSeq: -1,
    createdAt: 1, startedAt: 1, updatedAt: 1, endedAt: null, ...patch,
  };
}

const scope = { backendConnectionId: 'local', workspaceId: 'ws' };
const EMPTY: RunsDomainState = { workspaces: {} };
const key = JSON.stringify(['local', 'ws']);

describe('runsDomainReducer', () => {
  const tree = [
    summary('root', { executor: 'script', skin: 'compare', createdAt: 1 }),
    summary('b2', { parentRunId: 'root', executor: 'thread', createdAt: 3, caller: { nodeId: 'n2', turnId: null, messageId: null, toolCallId: null } }),
    summary('b1', { parentRunId: 'root', executor: 'thread', createdAt: 2 }),
  ];

  it('indexes a snapshot by id, parent, root and calling chat, oldest first; a new snapshot replaces the set', () => {
    const state = runsDomainReducer(EMPTY, { type: 'snapshot', ...scope, runs: tree });
    const index = state.workspaces[key];
    expect(Object.keys(index.byId).sort()).toEqual(['b1', 'b2', 'root']);
    expect(index.byParent).toEqual({ root: ['b1', 'b2'] });
    expect(index.byRoot).toEqual({ root: ['root', 'b1', 'b2'] });
    expect(index.byCallerNode).toEqual({ n1: ['root', 'b1'], n2: ['b2'] });
    const replaced = runsDomainReducer(state, { type: 'snapshot', ...scope, runs: [summary('other')] });
    expect(Object.keys(replaced.workspaces[key].byId)).toEqual(['other']);
    expect(replaced.workspaces[key].byParent).toEqual({});
  });

  it('takes a summary only when newer: by revision, then updatedAt, or under another executor', () => {
    let state = runsDomainReducer(EMPTY, { type: 'snapshot', ...scope, runs: [summary('a', { revision: 3, updatedAt: 10 })] });
    const apply = (run: RunSummaryV1) => { state = runsDomainReducer(state, { type: 'summary', ...scope, run }); return state.workspaces[key].byId.a; };
    const before = state;
    expect(apply(summary('a', { revision: 2, updatedAt: 99, status: 'failed', endedAt: 99 })).status).toBe('running');
    expect(apply(summary('a', { revision: 3, updatedAt: 10, status: 'waiting' })).status).toBe('running');
    // Nothing newer: the state is the same object.
    expect(state).toBe(before);
    expect(apply(summary('a', { revision: 3, updatedAt: 11, status: 'waiting' })).status).toBe('waiting');
    expect(apply(summary('a', { revision: 4, updatedAt: 5, status: 'completed', endedAt: 5 })).status).toBe('completed');
    // A driver taking the Run over starts its revisions again.
    expect(apply(summary('a', { revision: 1, updatedAt: 6, executor: 'script', skin: 'compare' })).executor).toBe('script');
  });

  it('applies lineage and count changes at the same revision and keeps duplicate frames stable', () => {
    const run = summary('child', { childCounts: { total: 1, active: 1 } });
    const initial = runsDomainReducer(EMPTY, { type: 'snapshot', ...scope, runs: [run] });
    const moved = { ...run, parentRunId: 'parent', rootRunId: 'root', childCounts: { total: 1, active: 0 } };
    const next = runsDomainReducer(initial, { type: 'summary', ...scope, run: moved });
    expect(next.workspaces[key].byParent.parent).toEqual(['child']);
    expect(next.workspaces[key].byId.child.childCounts).toEqual({ total: 1, active: 0 });
    expect(runsDomainReducer(next, { type: 'summary', ...scope, run: structuredClone(moved) })).toBe(next);
  });

  it('moves a Run between lists when its links change, leaves untouched lists as they were, and drops removals', () => {
    let state = runsDomainReducer(EMPTY, { type: 'snapshot', ...scope, runs: tree });
    const lists = state.workspaces[key];
    state = runsDomainReducer(state, { type: 'summary', ...scope, run: summary('b1', { parentRunId: 'root', executor: 'thread', createdAt: 2, revision: 2, status: 'idle' }) });
    // A state change alone keeps every index list.
    expect(state.workspaces[key].byParent).toBe(lists.byParent);
    expect(state.workspaces[key].byRoot).toBe(lists.byRoot);
    state = runsDomainReducer(state, { type: 'summary', ...scope, run: summary('agent', { parentRunId: 'b1', createdAt: 4 }) });
    expect(state.workspaces[key].byParent).toEqual({ root: ['b1', 'b2'], b1: ['agent'] });
    expect(state.workspaces[key].byParent.root).toBe(lists.byParent.root);
    state = runsDomainReducer(state, { type: 'removed', ...scope, id: 'agent' });
    expect(state.workspaces[key].byParent).toEqual({ root: ['b1', 'b2'] });
    expect(state.workspaces[key].byRoot.root).toEqual(['root', 'b1', 'b2']);
    expect(runsDomainReducer(state, { type: 'removed', ...scope, id: 'unknown' })).toBe(state);
    expect(runsDomainReducer(state, { type: 'clear', ...scope }).workspaces).toEqual({});
  });

  it('walks a tree each Run before its children, and starts a branch whose parent it lacks at the top', () => {
    const state = runsDomainReducer(EMPTY, { type: 'snapshot', ...scope, runs: [
      ...tree,
      summary('agent', { parentRunId: 'b1', createdAt: 4 }),
      // Its parent is not among the 50 the snapshot sent.
      summary('orphan', { parentRunId: 'gone', rootRunId: 'root', createdAt: 5 }),
    ] });
    expect(runTree(state.workspaces[key], 'root').map(({ run, depth }) => [run.id, depth])).toEqual([
      ['root', 0], ['b1', 1], ['agent', 2], ['b2', 1], ['orphan', 0],
    ]);
  });
});

function fakeApi() {
  const feeds: Array<{ workspaceId: string; handlers: RunsFeedHandlers; stop: ReturnType<typeof vi.fn> }> = [];
  const api: RunsDomainApi = {
    subscribe: vi.fn((workspaceId: string, handlers: RunsFeedHandlers) => {
      const stop = vi.fn();
      feeds.push({ workspaceId, handlers, stop });
      return stop;
    }),
  };
  return { api, feeds, last: () => feeds[feeds.length - 1] };
}

function wrapper(api: RunsDomainApi) {
  return ({ children }: { children: React.ReactNode }) => <RunsDomainProvider api={api}>{children}</RunsDomainProvider>;
}

describe('RunsDomainProvider', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('shares one feed per workspace between its subscribers and stops it with the last release', () => {
    const { api, feeds } = fakeApi();
    const { result } = renderHook(() => useOptionalRunsDomain()!, { wrapper: wrapper(api) });
    const first = result.current.subscribeWorkspace('ws');
    const second = result.current.subscribeWorkspace('ws');
    const other = result.current.subscribeWorkspace('ws-2');
    expect(feeds.map((feed) => feed.workspaceId)).toEqual(['ws', 'ws-2']);
    first();
    first();
    expect(feeds[0].stop).not.toHaveBeenCalled();
    second();
    expect(feeds[0].stop).toHaveBeenCalledTimes(1);
    other();
    expect(feeds[1].stop).toHaveBeenCalledTimes(1);
  });

  it('reconnects with backoff; the new snapshot replaces the Runs, and an ended attempt or another workspace writes nothing', async () => {
    vi.useFakeTimers();
    const { api, feeds } = fakeApi();
    const { result } = renderHook(() => ({ domain: useOptionalRunsDomain()!, index: useRunIndex('ws') }), { wrapper: wrapper(api) });
    act(() => { result.current.domain.subscribeWorkspace('ws'); });
    const first = feeds[0].handlers;
    act(() => {
      first.onOpen?.();
      first.onSnapshot([summary('a'), summary('elsewhere', { workspaceId: 'ws-2' })]);
      first.onSummary(summary('foreign', { workspaceId: 'ws-2' }));
    });
    expect(Object.keys(result.current.index!.byId)).toEqual(['a']);
    act(() => { first.onDisconnect?.(new Error('socket closed')); });
    // Kept while it reconnects.
    expect(Object.keys(result.current.index!.byId)).toEqual(['a']);
    expect(feeds).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_300); });
    expect(feeds).toHaveLength(2);
    act(() => {
      first.onSummary(summary('late'));
      feeds[1].handlers.onSnapshot([summary('b')]);
    });
    expect(Object.keys(result.current.index!.byId)).toEqual(['b']);
    // The second failure waits about twice as long.
    act(() => { feeds[1].handlers.onDisconnect?.(new SseHttpError(502)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_300); });
    expect(feeds).toHaveLength(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_300); });
    expect(feeds).toHaveLength(3);
  });

  it('retries a workspace the backend does not know yet, but stops on an older backend and shows no Runs', async () => {
    vi.useFakeTimers();
    const { api, feeds } = fakeApi();
    const { result } = renderHook(() => ({ domain: useOptionalRunsDomain()!, index: useRunIndex('ws') }), { wrapper: wrapper(api) });
    act(() => { result.current.domain.subscribeWorkspace('ws'); });
    act(() => { feeds[0].handlers.onDisconnect?.(new SseHttpError(404, 'subscribeRuns failed', 'not_found')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_300); });
    expect(feeds).toHaveLength(2);
    act(() => {
      feeds[1].handlers.onSnapshot([summary('a')]);
      feeds[1].handlers.onDisconnect?.(new SseHttpError(404));
    });
    expect(result.current.index).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(feeds).toHaveLength(2);
  });
});

describe('Run selectors', () => {
  function setup() {
    const { api, feeds } = fakeApi();
    let release: (() => void) | undefined;
    function Subscribe() {
      const domain = useOptionalRunsDomain();
      React.useEffect(() => { release = domain?.subscribeWorkspace('ws'); return release; }, [domain]);
      return null;
    }
    const Wrapper = wrapper(api);
    const providers = ({ children }: { children: React.ReactNode }) => <Wrapper><Subscribe />{children}</Wrapper>;
    return { feeds, providers, send: (apply: (handlers: RunsFeedHandlers) => void) => act(() => apply(feeds[0].handlers)) };
  }

  it('keep their values while what they select is unchanged, and render once per change', () => {
    const { providers, send } = setup();
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return { run: useRun('b1'), children: useRunChildren('root', 'ws'), tree: useRunTree('root'), missing: useRunChildren('nope') };
    }, { wrapper: providers });
    expect(result.current.children).toEqual([]);
    expect(result.current.tree).toEqual([]);
    send((feed) => feed.onSnapshot([
      summary('root', { executor: 'script', skin: 'compare' }),
      summary('b1', { parentRunId: 'root', executor: 'thread', createdAt: 2 }),
      summary('lone'),
    ]));
    const { run, children, tree, missing } = result.current;
    expect(run?.id).toBe('b1');
    expect(children.map((child) => child.id)).toEqual(['b1']);
    expect(tree.map((entry) => [entry.run.id, entry.depth])).toEqual([['root', 0], ['b1', 1]]);

    // Another tree's Run changes: nothing here does.
    const before = renders;
    send((feed) => feed.onSummary(summary('lone', { revision: 2, status: 'waiting' })));
    expect(result.current.run).toBe(run);
    expect(result.current.children).toBe(children);
    expect(result.current.tree).toBe(tree);
    expect(result.current.missing).toBe(missing);
    expect(renders).toBe(before);

    // The child changes: its selectors move, once.
    send((feed) => feed.onSummary(summary('b1', { parentRunId: 'root', executor: 'thread', createdAt: 2, revision: 2, status: 'idle' })));
    expect(renders).toBe(before + 1);
    expect(result.current.run?.status).toBe('idle');
    expect(result.current.children).not.toBe(children);
    expect(result.current.tree[1].run.status).toBe('idle');
  });

  it('read nothing outside the provider', () => {
    const { result } = renderHook(() => [useRun('a'), useRunChildren('a'), useRunTree('a'), useRunIndex('ws')]);
    expect(result.current).toEqual([undefined, [], [], null]);
  });

  it('stay quiet in a component tree that renders them (no effect loop)', () => {
    const { providers, send } = setup();
    function Tree() {
      const entries = useRunTree('root');
      const [seen, setSeen] = React.useState(0);
      React.useEffect(() => { setSeen((count) => count + 1); }, [entries]);
      return <span data-testid="seen">{seen}:{entries.length}</span>;
    }
    const view = render(<Tree />, { wrapper: providers });
    send((feed) => feed.onSnapshot([summary('root'), summary('c', { parentRunId: 'root', createdAt: 2 })]));
    send((feed) => feed.onSummary(summary('other')));
    expect(view.getByTestId('seen').textContent).toBe('2:2');
  });
});
