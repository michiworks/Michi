import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_OUTLINE_WHOLE_NODES, type WorkspaceStructureChange, type WorkspaceStructureChangedEvent, type WorkspaceStructureCursor } from 'michi-shared';
import type { ChatNodeState, Project } from './chatTypes';
import type { StructureEditGuards } from './structureMerge';

const mocks = vi.hoisted(() => ({
  fetchWorkspaceStructure: vi.fn(),
  fetchAllWorkspacesMeta: vi.fn(),
  takeHydrationStructureCursor: vi.fn<(connectionId: string) => WorkspaceStructureCursor | undefined>(),
}));

vi.mock('../services/api', () => ({
  fetchWorkspaceStructure: mocks.fetchWorkspaceStructure,
  fetchAllWorkspacesMeta: mocks.fetchAllWorkspacesMeta,
  takeHydrationStructureCursor: mocks.takeHydrationStructureCursor,
}));

import { hydrateBackendWorkspaces } from './chatHydration';
import { ORIGIN_WINDOW_ID } from '../config/windowIdentity';
import { useStructureSync, type StructureSyncDeps } from './useStructureSync';
import { requestWorkspaceStructureRead } from './workspaceSyncNotices';
import { isStructureComplete, markStructurePartial, resetStructureCompletenessForTests } from './structureCompleteness';

function raw(id: string, trees: Array<[treeId: string, rootId: string]>, extra: { name?: string; treeNames?: Record<string, string> } = {}) {
  return {
    workspace: { id, name: extra.name ?? id, created_at: 1, updated_at: 1, settings: null, active_tree_id: trees[0]?.[0] ?? null, deleted_at: null, archived_at: null },
    trees: trees.map(([treeId, rootId], index) => ({
      id: treeId, workspace_id: id, root_node_id: rootId, last_active_at: 10 - index, created_at: 1, name: extra.treeNames?.[treeId] ?? null,
    })),
    nodes: trees.map(([treeId, rootId], index) => ({
      id: rootId, workspace_id: id, tree_id: treeId, kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: index + 1, message_count: 0,
    })),
    edges: [],
    messages: [],
    contexts: [],
  };
}

const quietGuards: StructureEditGuards = {
  trashOperationsSince: () => [],
  workspaceFieldEdited: () => false,
  treeFieldEdited: () => false,
  nodeFieldEdited: () => false,
  pendingDeletes: () => ({ treeIds: new Set(), edgeIds: new Set() }),
  pendingEdgeUpserts: () => new Set(),
  // Everything the harness loaded came from the backend.
  heldByBackendBefore: () => true,
};

function harness(...workspaces: ReturnType<typeof raw>[]) {
  const hydrated = hydrateBackendWorkspaces(workspaces);
  const projectsRef = { current: hydrated.projects as Project[] };
  const nodesRef = { current: hydrated.nodes as Record<string, ChatNodeState> };
  const deps: StructureSyncDeps = {
    hydrated: true,
    projectsRef,
    nodesRef,
    activeProjectIdRef: { current: hydrated.projects[0].id },
    setProjects: vi.fn((update) => {
      projectsRef.current = typeof update === 'function' ? update(projectsRef.current) : update;
    }),
    setNodes: vi.fn(),
    setActiveProjectId: vi.fn(),
    structureVersionRef: { current: 0 },
    prunePaneIds: vi.fn(),
    persistence: {
      adoptBackendStructure: vi.fn(),
      structureGuards: quietGuards,
      workspacesBusy: vi.fn(() => false),
      whenWorkspacesSettled: vi.fn(async () => {}),
    },
    debounceMs: 50,
    retryDelayMs: 1_000,
  };
  const { result, rerender } = renderHook(() => useStructureSync(deps));
  const send = (event: WorkspaceStructureChangedEvent) => act(() => result.current('local', event));
  return { deps, send, rerender };
}

const frame = (seq: number, changes: WorkspaceStructureChange[] = []): WorkspaceStructureChangedEvent => ({ epoch: 'e1', seq, changes });
const settle = (ms = 60) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('useStructureSync', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.fetchWorkspaceStructure.mockReset();
    mocks.fetchAllWorkspacesMeta.mockReset();
    mocks.takeHydrationStructureCursor.mockReset().mockReturnValue({ epoch: 'e1', seq: 5 });
  });
  afterEach(() => vi.useRealTimers());

  it('re-reads what another window changed, merges it, and leaves focus and the active tree alone', async () => {
    const { deps, send } = harness(raw('ws-1', [['t1', 'n1'], ['t2', 'n2']]));
    send(frame(5));
    await settle();
    expect(mocks.fetchWorkspaceStructure).not.toHaveBeenCalled();

    mocks.fetchWorkspaceStructure.mockResolvedValue(raw('ws-1', [['t1', 'n1'], ['t2', 'n2'], ['t3', 'n3']], { name: 'Renamed' }));
    send(frame(6, [
      { entity: 'tree', op: 'created', workspaceId: 'ws-1', treeId: 't3', originWindowId: 'another-window' },
      { entity: 'workspace', op: 'renamed', workspaceId: 'ws-1' },
    ]));
    await settle(30);
    expect(mocks.fetchWorkspaceStructure).not.toHaveBeenCalled(); // still debouncing
    await settle(30);
    expect(mocks.fetchWorkspaceStructure).toHaveBeenCalledTimes(1);
    expect(mocks.fetchWorkspaceStructure).toHaveBeenCalledWith('ws-1', undefined, []);
    const project = deps.projectsRef.current[0];
    expect(project.name).toBe('Renamed');
    expect(project.trees.map((tree) => tree.id)).toEqual(['t1', 't2', 't3']);
    expect(project.activeTreeId).toBe('t1');
    expect(deps.nodesRef.current.n3).toMatchObject({ projectId: 'ws-1' });
    expect(deps.persistence.adoptBackendStructure).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 'ws-1', chatIds: ['n3'], workspace: { name: 'Renamed' },
    }));
    expect(deps.setActiveProjectId).not.toHaveBeenCalled();
    expect(deps.prunePaneIds).not.toHaveBeenCalled();
  });

  it('names the threads a change is about, and reads whole a workspace it does not hold or one that brought another thread', async () => {
    const { deps, send } = harness(raw('ws-1', [['t1', 'n1'], ['t2', 'n2']]));
    send(frame(5));
    const whole = raw('ws-1', [['t1', 'n1'], ['t2', 'n2'], ['t3', 'n3'], ['t4', 'n4']]);
    const outline = (named: string[]) => ({
      ...whole,
      nodes: whole.nodes.filter((node) => named.includes(node.id)),
      nodeOutlines: whole.nodes.filter((node) => !named.includes(node.id)).map(({ id, tree_id, created_at }) => ({ id, tree_id, created_at })),
    });
    mocks.fetchWorkspaceStructure.mockImplementation(async (id: string, _signal: unknown, named?: string[]) =>
      id === 'ws-2' ? raw('ws-2', [['t9', 'n9']]) : named ? outline(named) : whole);
    send(frame(6, [
      { entity: 'node', op: 'created', workspaceId: 'ws-1', treeId: 't3', nodeId: 'n3' },
      { entity: 'node', op: 'created', workspaceId: 'ws-2', treeId: 't9', nodeId: 'n9' },
    ]));
    await settle();
    // n4 came without being named: nothing of the first read is applied.
    expect(mocks.fetchWorkspaceStructure.mock.calls).toEqual([
      ['ws-1', undefined, ['n3', 'n9']], ['ws-2', undefined, undefined],
      ['ws-1', undefined, undefined], ['ws-2', undefined, undefined],
    ]);
    expect(deps.setProjects).toHaveBeenCalledTimes(1);
    expect(deps.projectsRef.current.map((project) => project.chatIds)).toEqual([['n1', 'n2', 'n3', 'n4'], ['n9']]);

    mocks.fetchWorkspaceStructure.mockClear();
    send(frame(7, [
      { entity: 'node', op: 'renamed', workspaceId: 'ws-1', nodeId: 'n4' },
      { entity: 'node', op: 'purged', workspaceId: 'ws-1', nodeId: 'n3' },
    ]));
    await settle();
    expect(mocks.fetchWorkspaceStructure.mock.calls).toEqual([['ws-1', undefined, ['n4']]]);
  });

  it('reads whole when a change names more threads than an outline read takes', async () => {
    const { send } = harness(raw('ws-1', [['t1', 'n1']]));
    send(frame(5));
    mocks.fetchWorkspaceStructure.mockResolvedValue(raw('ws-1', [['t1', 'n1']]));
    send(frame(6, Array.from({ length: MAX_OUTLINE_WHOLE_NODES + 1 }, (_, index): WorkspaceStructureChange => ({
      entity: 'node', op: 'renamed', workspaceId: 'ws-1', nodeId: `n${index}`,
    }))));
    await settle();
    expect(mocks.fetchWorkspaceStructure.mock.calls).toEqual([['ws-1', undefined, undefined]]);
  });

  it('re-reads when the persistence layer asks, dropping a reported removal only where the backend lacks it', async () => {
    // t-local was made here and its write discarded; t1 is reported too but the backend has it.
    const { deps } = harness(raw('ws-1', [['t1', 'n1'], ['t-local', 'n-local']]));
    mocks.fetchWorkspaceStructure.mockResolvedValue(raw('ws-1', [['t1', 'n1']], { name: 'Backend name' }));
    act(() => requestWorkspaceStructureRead({ connectionId: 'local', changes: [
      { entity: 'workspace', op: 'renamed', workspaceId: 'ws-1' },
      { entity: 'tree', op: 'deleted', workspaceId: 'ws-1', treeId: 't-local' },
      { entity: 'tree', op: 'deleted', workspaceId: 'ws-1', treeId: 't1' },
    ] }));
    await settle();
    expect(mocks.fetchWorkspaceStructure).toHaveBeenCalledWith('ws-1', undefined, []);
    const project = deps.projectsRef.current[0];
    expect(project.name).toBe('Backend name');
    expect(project.trees.map((tree) => tree.id)).toEqual(['t1']);
    expect(deps.nodesRef.current['n-local']).toBeUndefined();
    expect(deps.nodesRef.current.n1).toBeDefined();
  });

  it('skips its own changes', async () => {
    const { send } = harness(raw('ws-1', [['t1', 'n1']]));
    send(frame(5));
    send(frame(6, [{ entity: 'workspace', op: 'renamed', workspaceId: 'ws-1', originWindowId: ORIGIN_WINDOW_ID! }]));
    await settle(200);
    expect(mocks.fetchWorkspaceStructure).not.toHaveBeenCalled();
    expect(mocks.fetchAllWorkspacesMeta).not.toHaveBeenCalled();
  });

  it('re-reads everything in one request after a gap or a load that missed frames', async () => {
    mocks.fetchAllWorkspacesMeta.mockResolvedValue([raw('ws-1', [['t1', 'n1']], { name: 'Caught up' })]);
    const { deps, send } = harness(raw('ws-1', [['t1', 'n1']]));
    send(frame(8)); // the load saw seq 5
    await settle();
    expect(mocks.fetchAllWorkspacesMeta).toHaveBeenCalledWith('local');
    expect(deps.projectsRef.current[0].name).toBe('Caught up');

    send(frame(10, [{ entity: 'workspace', op: 'renamed', workspaceId: 'ws-1' }]));
    await settle();
    expect(mocks.fetchAllWorkspacesMeta).toHaveBeenCalledTimes(2);
    expect(mocks.fetchWorkspaceStructure).not.toHaveBeenCalled();
  });

  it('changes nothing while the backend cannot answer, and retries', async () => {
    const { deps, send } = harness(raw('ws-1', [['t1', 'n1']]));
    send(frame(5));
    mocks.fetchWorkspaceStructure
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue(raw('ws-1', [['t1', 'n1']], { name: 'Later' }));
    send(frame(6, [{ entity: 'workspace', op: 'renamed', workspaceId: 'ws-1' }]));
    await settle();
    expect(mocks.fetchWorkspaceStructure).toHaveBeenCalledTimes(1);
    expect(deps.setProjects).not.toHaveBeenCalled();
    await settle(1_000);
    expect(mocks.fetchWorkspaceStructure).toHaveBeenCalledTimes(2);
    expect(deps.projectsRef.current[0].name).toBe('Later');
  });

  it('reads again when one of its own writes overlapped the read', async () => {
    const { deps, send } = harness(raw('ws-1', [['t1', 'n1']]));
    send(frame(5));
    vi.mocked(deps.persistence.workspacesBusy).mockReturnValueOnce(true);
    mocks.fetchWorkspaceStructure.mockResolvedValue(raw('ws-1', [['t1', 'n1']], { name: 'After the write' }));
    send(frame(6, [{ entity: 'workspace', op: 'renamed', workspaceId: 'ws-1' }]));
    await settle();
    expect(mocks.fetchWorkspaceStructure).toHaveBeenCalledTimes(2);
    expect(deps.persistence.whenWorkspacesSettled).toHaveBeenCalledTimes(2);
    expect(deps.projectsRef.current[0].name).toBe('After the write');
  });

  it('closes the panes of threads purged elsewhere and leaves a purged active workspace for a live one', async () => {
    const { deps, send } = harness(raw('ws-1', [['t1', 'n1'], ['t2', 'n2']]), raw('ws-2', [['t9', 'n9']]));
    send(frame(5));
    mocks.fetchWorkspaceStructure.mockResolvedValueOnce(raw('ws-1', [['t1', 'n1']]));
    send(frame(6, [
      { entity: 'node', op: 'purged', workspaceId: 'ws-1', nodeId: 'n2' },
      { entity: 'tree', op: 'deleted', workspaceId: 'ws-1', treeId: 't2' },
    ]));
    await settle();
    expect(deps.prunePaneIds).toHaveBeenCalledWith(new Set(['n2']));
    expect(deps.nodesRef.current.n2).toBeUndefined();
    expect(deps.setActiveProjectId).not.toHaveBeenCalled();

    mocks.fetchWorkspaceStructure.mockResolvedValueOnce(null);
    send(frame(7, [{ entity: 'workspace', op: 'purged', workspaceId: 'ws-1' }]));
    await settle();
    expect(deps.projectsRef.current.map((project) => project.id)).toEqual(['ws-2']);
    expect(deps.prunePaneIds).toHaveBeenLastCalledWith(new Set(['n1']));
    expect(deps.setActiveProjectId).toHaveBeenCalledWith('ws-2');
  });

  it('after a gap, removes what was purged elsewhere meanwhile and closes its panes', async () => {
    const { deps, send } = harness(raw('ws-1', [['t1', 'n1'], ['t2', 'n2']]), raw('ws-2', [['t9', 'n9']]));
    deps.activeProjectIdRef.current = 'ws-2';
    send(frame(5));
    // Missed frames 6-7: ws-2 was purged and t2 deleted while this window was away.
    mocks.fetchAllWorkspacesMeta.mockResolvedValue([raw('ws-1', [['t1', 'n1']])]);
    send(frame(8, [{ entity: 'workspace', op: 'renamed', workspaceId: 'ws-1' }]));
    await settle();
    expect(mocks.fetchAllWorkspacesMeta).toHaveBeenCalledWith('local');
    expect(deps.projectsRef.current.map((project) => project.id)).toEqual(['ws-1']);
    expect(deps.projectsRef.current[0].trees.map((tree) => tree.id)).toEqual(['t1']);
    expect(deps.prunePaneIds).toHaveBeenCalledWith(new Set(['n9', 'n2']));
    expect(deps.nodesRef.current.n2).toBeUndefined();
    // The active workspace is gone: the window moves to a live one.
    expect(deps.setActiveProjectId).toHaveBeenCalledWith('ws-1');
  });

  it('keeps what the backend never held when a full read lacks it', async () => {
    const { deps, send } = harness(raw('ws-1', [['t1', 'n1']]), raw('ws-new', [['tn', 'nn']]));
    deps.persistence.structureGuards = { ...quietGuards, heldByBackendBefore: (_entity, id) => id !== 'ws-new' && id !== 'tn' && id !== 'nn' };
    send(frame(5));
    mocks.fetchAllWorkspacesMeta.mockResolvedValue([raw('ws-1', [['t1', 'n1']], { name: 'Caught up' })]);
    send(frame(9));
    await settle();
    expect(deps.projectsRef.current.map((project) => project.id)).toEqual(['ws-1', 'ws-new']);
    expect(deps.projectsRef.current[0].name).toBe('Caught up');
    expect(deps.prunePaneIds).not.toHaveBeenCalled();
  });

  it('reads many named workspaces in one batched request, and a few one by one', async () => {
    const ids = ['ws-1', 'ws-2', 'ws-3', 'ws-4', 'ws-5', 'ws-6'];
    const { deps, send } = harness(...ids.map((id, index) => raw(id, [[`t${index}`, `n${index}`]])));
    send(frame(5));
    const renamedAll = (count: number) => ids.slice(0, count).map((workspaceId): WorkspaceStructureChange => ({
      entity: 'workspace', op: 'renamed', workspaceId,
    }));
    mocks.fetchWorkspaceStructure.mockImplementation(async (id: string) => raw(id, [[`t${ids.indexOf(id)}`, `n${ids.indexOf(id)}`]], { name: `${id} renamed` }));
    send(frame(6, renamedAll(5)));
    await settle();
    expect(mocks.fetchWorkspaceStructure).toHaveBeenCalledTimes(5);
    expect(mocks.fetchAllWorkspacesMeta).not.toHaveBeenCalled();

    mocks.fetchWorkspaceStructure.mockClear();
    // ws-6 was purged too: the batched list lacks it, and the record says so.
    mocks.fetchAllWorkspacesMeta.mockResolvedValue(ids.slice(0, 5).map((id, index) => raw(id, [[`t${index}`, `n${index}`]], { name: `${id} again` })));
    send(frame(7, [...renamedAll(5), { entity: 'workspace', op: 'purged', workspaceId: 'ws-6' }]));
    await settle();
    expect(mocks.fetchAllWorkspacesMeta).toHaveBeenCalledTimes(1);
    expect(mocks.fetchAllWorkspacesMeta).toHaveBeenCalledWith('local');
    expect(mocks.fetchWorkspaceStructure).not.toHaveBeenCalled();
    expect(deps.projectsRef.current.map((project) => project.name)).toEqual(['ws-1 again', 'ws-2 again', 'ws-3 again', 'ws-4 again', 'ws-5 again']);
    expect(deps.prunePaneIds).toHaveBeenCalledWith(new Set(['n5']));
  });

  it('ignores frames until the store has loaded', async () => {
    const { deps, send } = harness(raw('ws-1', [['t1', 'n1']]));
    deps.hydrated = false;
    send(frame(9, [{ entity: 'workspace', op: 'renamed', workspaceId: 'ws-1' }]));
    await settle(200);
    expect(mocks.fetchWorkspaceStructure).not.toHaveBeenCalled();
    expect(mocks.fetchAllWorkspacesMeta).not.toHaveBeenCalled();
  });

  describe('after a first screen', () => {
    afterEach(() => resetStructureCompletenessForTests());

    it('reads the connection whole once loaded, adding the older threads without closing a pane', async () => {
      markStructurePartial('local');
      mocks.fetchAllWorkspacesMeta.mockResolvedValue([raw('ws-1', [['t1', 'n1'], ['t-old', 'n-old']]), raw('ws-2', [['t9', 'n9']])]);
      const { deps } = harness(raw('ws-1', [['t1', 'n1']]), raw('ws-2', [['t9', 'n9']]));
      expect(isStructureComplete('local')).toBe(false);
      await settle(200);
      expect(mocks.fetchAllWorkspacesMeta).toHaveBeenCalledTimes(1);
      expect(mocks.fetchAllWorkspacesMeta).toHaveBeenCalledWith('local');
      expect(deps.projectsRef.current[0].trees.map((tree) => tree.id)).toEqual(['t1', 't-old']);
      expect(deps.nodesRef.current['n-old']).toMatchObject({ projectId: 'ws-1' });
      // Already durable: adopted, not written back.
      expect(deps.persistence.adoptBackendStructure).toHaveBeenCalledWith(expect.objectContaining({
        projectId: 'ws-1', chatIds: ['n-old'], trees: [expect.objectContaining({ isNew: true })],
      }));
      expect(deps.prunePaneIds).not.toHaveBeenCalled();
      expect(deps.projectsRef.current[0].activeTreeId).toBe('t1');
      expect(isStructureComplete('local')).toBe(true);
      // Once, not again.
      await settle(2_000);
      expect(mocks.fetchAllWorkspacesMeta).toHaveBeenCalledTimes(1);
    });

    it('keeps a write made after the first paint: an unconfirmed rename, a new thread, an overlapping write', async () => {
      markStructurePartial('local');
      const { deps } = harness(raw('ws-1', [['t1', 'n1'], ['t-new', 'n-new']], { treeNames: { t1: 'Renamed here' } }));
      deps.persistence.structureGuards = {
        ...quietGuards,
        treeFieldEdited: (_project, tree, field) => tree.id === 't1' && field === 'name',
        heldByBackendBefore: (_entity, id) => id !== 't-new' && id !== 'n-new',
      };
      // The rename was still being written when the first read ended.
      vi.mocked(deps.persistence.workspacesBusy).mockReturnValueOnce(true);
      mocks.fetchAllWorkspacesMeta.mockResolvedValue([raw('ws-1', [['t1', 'n1'], ['t-old', 'n-old']], { treeNames: { t1: 'Backend name' } })]);
      await settle(200);
      expect(mocks.fetchAllWorkspacesMeta).toHaveBeenCalledTimes(2);
      const project = deps.projectsRef.current[0];
      expect(project.trees.map((tree) => [tree.id, tree.name ?? null])).toEqual([
        ['t1', 'Renamed here'], ['t-new', null], ['t-old', null],
      ]);
      expect(deps.nodesRef.current['n-new']).toBeDefined();
      expect(isStructureComplete('local')).toBe(true);
    });

    it('retries a full read that failed, and stays partial until one succeeds', async () => {
      markStructurePartial('local');
      mocks.fetchAllWorkspacesMeta
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValue([raw('ws-1', [['t1', 'n1'], ['t-old', 'n-old']])]);
      const { deps } = harness(raw('ws-1', [['t1', 'n1']]));
      await settle(200);
      expect(mocks.fetchAllWorkspacesMeta).toHaveBeenCalledTimes(1);
      expect(deps.setProjects).not.toHaveBeenCalled();
      expect(isStructureComplete('local')).toBe(false);
      await settle(1_000);
      expect(mocks.fetchAllWorkspacesMeta).toHaveBeenCalledTimes(2);
      expect(deps.projectsRef.current[0].trees.map((tree) => tree.id)).toEqual(['t1', 't-old']);
      expect(isStructureComplete('local')).toBe(true);
    });

    it('reads nothing for a whole connection, and waits for the store to load', async () => {
      const { deps, rerender } = harness(raw('ws-1', [['t1', 'n1']]));
      await settle(200);
      expect(mocks.fetchAllWorkspacesMeta).not.toHaveBeenCalled();
      deps.hydrated = false;
      rerender();
      mocks.fetchAllWorkspacesMeta.mockResolvedValue([raw('ws-1', [['t1', 'n1'], ['t-old', 'n-old']])]);
      act(() => markStructurePartial('local'));
      await settle(200);
      expect(mocks.fetchAllWorkspacesMeta).not.toHaveBeenCalled();
      deps.hydrated = true;
      rerender();
      await settle(200);
      expect(mocks.fetchAllWorkspacesMeta).toHaveBeenCalledTimes(1);
      expect(isStructureComplete('local')).toBe(true);
    });
  });
});
