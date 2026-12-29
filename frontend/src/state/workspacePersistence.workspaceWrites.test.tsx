/**
 * What a window writes of workspaces and trees: patches of what it changed
 * and creates of what it made, to a backend that takes them
 * (shared/src/workspaceWrites.ts), and whole rows to one that does not.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRef, useState } from 'react';
import type { TREE_PATCH_FIELDS, WORKSPACE_PATCH_FIELDS, WORKSPACE_SETTINGS_PATCH_FIELDS } from 'michi-shared';
import type { ChatNodeState, Project, Tree } from './chatTypes';
import type { WorkspaceCommand } from '../services/api';
import type { BackendConnectionSummary } from '../config/backendConnections';
import { WorkspaceCommandsError, type WorkspaceCommandsAnswer } from '../services/api/persistence';

const apiMocks = vi.hoisted(() => ({
  applyWorkspaceCommands: vi.fn(),
  fetchPersistenceCapabilities: vi.fn(),
  fetchAllWorkspacesMeta: vi.fn(),
  listBackendConnections: vi.fn(),
}));

vi.mock('../services/api', () => ({
  ...apiMocks,
  fetchTreeMessageSnapshot: vi.fn(async () => ({ messages: [] })),
  fetchTreeMessagePage: vi.fn(async () => ({ messages: [] })),
}));

import { backendEntityId } from '../config/backendIdentity';
import { markBackendConnectionReady } from '../config/backendConnectionState';
import { LEGACY_STATE_KEY, useWorkspacePersistence } from './workspacePersistence';
import { serializeEdgeRow, serializeNodeRow, serializeTreeRow, serializeWorkspaceRow } from './workspacePersistenceRows';
import { reconcileWorkspaceStructure } from './structureMerge';
import { WORKSPACE_STRUCTURE_READ_EVENT, type WorkspaceStructureReadRequest } from './workspaceSyncNotices';

const OLD = {
  protocolVersion: 2, authoritativeTurnPersistence: true, durableNodePrerequisite: true,
  explicitCommands: true, backgroundWorkspaceSync: false, legacySyncAccepted: false,
};
const V2 = { ...OLD, workspaceWrites: 'v2' };
const NONE: WorkspaceCommandsAnswer = { goneContextIds: [], nameTakenContextIds: [] };

const row = (id = 'ws-1', prefix = '') => ({
  workspace: {
    id, name: 'Workspace', cwd: '/work', folders: JSON.stringify([{ id: 'root', path: '/work', addedAt: 1 }]),
    created_at: 1, active_tree_id: `${prefix}t1`, settings: null, pinned_at: null, archived_at: null, deleted_at: null,
  },
  trees: [
    { id: `${prefix}t1`, root_node_id: `${prefix}n1`, name: null, created_at: 1, last_active_at: 5 },
    { id: `${prefix}t2`, root_node_id: `${prefix}n2`, name: null, created_at: 2, last_active_at: 6 },
  ],
  nodes: [
    { id: `${prefix}n1`, tree_id: `${prefix}t1`, created_at: 1 },
    { id: `${prefix}n2`, tree_id: `${prefix}t2`, created_at: 2 },
  ],
  edges: [], messages: [], contexts: [],
});

function useHarness() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [nodes, setNodes] = useState<Record<string, ChatNodeState>>({});
  const [hydrated, setHydrated] = useState(false);
  const [structureVersion, setStructureVersion] = useState(0);
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const persistence = useWorkspacePersistence({
    projects, activeProjectId, nodes, structureVersion, hydrated, nodesRef,
    setProjects, setActiveProjectId, setNodes, setHydrated, windowId: 'window-a',
    syncPausedRef: useRef(false), dirtyDraftNodeIdsRef: useRef(new Set<string>()),
  });
  const change = (id: string, update: (project: Project) => Project) => {
    setProjects((prev) => prev.map((project) => (project.id === id ? update(project) : project)));
    setStructureVersion((version) => version + 1);
  };
  return {
    persistence, projects, nodes, change,
    edit: (patch: Partial<Project>) => change('ws-1', (project) => ({ ...project, ...patch })),
    editTree: (treeId: string, patch: Partial<Tree>) => change('ws-1', (project) => ({
      ...project, trees: project.trees.map((tree) => (tree.id === treeId ? { ...tree, ...patch } : tree)),
    })),
    editNode(nodeId: string, patch: Partial<ChatNodeState>) {
      setNodes((prev) => ({ ...prev, [nodeId]: { ...prev[nodeId], ...patch } }));
      setStructureVersion((version) => version + 1);
    },
    add(project: Project, fresh: Record<string, ChatNodeState> = {}) {
      setProjects((prev) => [...prev, project]);
      setNodes((prev) => ({ ...prev, ...fresh }));
      setStructureVersion((version) => version + 1);
    },
    addThread(treeId: string, nodeId: string, extra: Partial<Tree> = {}) {
      setNodes((prev) => ({ ...prev, [nodeId]: node(nodeId) }));
      change('ws-1', (project) => ({
        ...project, chatIds: [...project.chatIds, nodeId],
        trees: [...project.trees, { id: treeId, rootNodeId: nodeId, createdAt: 3, lastActiveAt: 3, ...extra }],
      }));
    },
  };
}

const node = (nodeId: string, projectId = 'ws-1'): ChatNodeState => ({
  nodeId, projectId, kind: 'chat', chatId: null, messages: [], followUps: [], status: 'idle',
});
const settle = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const flush = () => settle(2_100);
type Call = [string, string, WorkspaceCommand[]];
const calls = () => apiMocks.applyWorkspaceCommands.mock.calls as Call[];
const sent = () => calls().flatMap(([, , commands]) => commands).map(({ type, payload }) => [type, payload]);
const lost = () => new TypeError('Failed to fetch');

let reads: WorkspaceStructureReadRequest[] = [];
const onRead = (event: Event) => { reads.push((event as CustomEvent<WorkspaceStructureReadRequest>).detail); };

async function boot(capabilities: unknown = V2) {
  apiMocks.fetchPersistenceCapabilities.mockResolvedValue(capabilities);
  const { result } = renderHook(() => useHarness());
  await settle(10);
  expect(result.current.projects.length).toBeGreaterThan(0);
  return result;
}
const project = (result: { current: ReturnType<typeof useHarness> }) => result.current.projects.find(({ id }) => id === 'ws-1')!;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  reads = [];
  window.addEventListener(WORKSPACE_STRUCTURE_READ_EVENT, onRead);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  apiMocks.applyWorkspaceCommands.mockReset().mockResolvedValue(NONE);
  apiMocks.fetchPersistenceCapabilities.mockReset();
  apiMocks.fetchAllWorkspacesMeta.mockReset().mockResolvedValue([row()]);
  apiMocks.listBackendConnections.mockReset().mockResolvedValue([]);
  Object.defineProperty(window, 'requestIdleCallback', { configurable: true, value: undefined });
});
afterEach(() => {
  window.removeEventListener(WORKSPACE_STRUCTURE_READ_EVENT, onRead);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('a backend that takes creates and patches', () => {
  const FOLDERS = [{ id: 'root', path: '/work', addedAt: 1 }, { id: 'docs', path: '/docs', addedAt: 2 }];
  const pair = (cwd: string, folders: unknown) => ({ cwd, folders: JSON.stringify(folders) });
  // Typed by the contract's lists: a field added there needs its line here.
  const WORKSPACE_EDITS: Record<Exclude<(typeof WORKSPACE_PATCH_FIELDS)[number], 'settings'> | (typeof WORKSPACE_SETTINGS_PATCH_FIELDS)[number],
    [Partial<Project>, Record<string, unknown>]> = {
      name: [{ name: 'Renamed' }, { name: 'Renamed' }],
      cwd: [{ cwd: '/new', folders: [{ id: 'new', path: '/new', addedAt: 3 }] }, pair('/new', [{ id: 'new', path: '/new', addedAt: 3 }])],
      folders: [{ folders: FOLDERS }, pair('/work', FOLDERS)],
      active_tree_id: [{ activeTreeId: 't2' }, { active_tree_id: 't2' }],
      pinned_at: [{ pinnedAt: 7 }, { pinned_at: 7 }],
      archived_at: [{ archivedAt: 8 }, { archived_at: 8 }],
      deleted_at: [{ deletedAt: 9 }, { deleted_at: 9 }],
      instructions: [{ instructions: 'Be brief' }, { settings: { instructions: 'Be brief' } }],
      aiGlobalContext: [{ aiGlobalContext: false }, { settings: { aiGlobalContext: false } }],
    };
  const TREE_EDITS: Record<(typeof TREE_PATCH_FIELDS)[number], [Partial<Tree>, Record<string, unknown>]> = {
    name: [{ name: 'Thread' }, { name: 'Thread' }],
    archived_at: [{ archivedAt: 8 }, { archived_at: 8 }],
    pinned_at: [{ pinnedAt: 7 }, { pinned_at: 7 }],
    root_node_id: [{ rootNodeId: 'n2' }, { root_node_id: 'n2' }],
  };

  it.each(Object.entries(WORKSPACE_EDITS))('sends a changed workspace %s alone, and then has nothing pending', async (_field, [patch, payload]) => {
    const result = await boot();
    act(() => result.current.edit(patch));
    await settle(10_000);
    expect(sent()).toEqual([['workspace.patch', { id: 'ws-1', ...payload }]]);
    const guards = result.current.persistence.structureGuards;
    expect((['name', 'cwd', 'folders', 'pinned_at', 'archived_at', 'deleted_at', 'instructions', 'aiGlobalContext'] as const)
      .filter((field) => guards.workspaceFieldEdited(project(result), field, Date.now()))).toEqual([]);
  });

  it.each(Object.entries(TREE_EDITS))('sends a changed tree %s alone, and then has nothing pending', async (_field, [patch, payload]) => {
    const result = await boot();
    act(() => result.current.editTree('t1', patch));
    await settle(10_000);
    expect(sent()).toEqual([['tree.patch', { id: 't1', ...payload }]]);
  });

  it('clears what is undone with null', async () => {
    const result = await boot();
    act(() => result.current.edit({ instructions: 'Be brief', aiGlobalContext: false, pinnedAt: 7 }));
    await flush();
    act(() => result.current.edit({ instructions: undefined, aiGlobalContext: undefined, pinnedAt: undefined }));
    await flush();
    expect(sent()[1]).toEqual(['workspace.patch', { id: 'ws-1', pinned_at: null, settings: { instructions: null, aiGlobalContext: null } }]);
  });

  it('puts two edits of one flush in one patch each', async () => {
    const result = await boot();
    act(() => result.current.edit({ name: 'Renamed' }));
    act(() => { result.current.edit({ pinnedAt: 7 }); result.current.editTree('t2', { pinnedAt: 3 }); });
    act(() => result.current.editTree('t2', { archivedAt: 4 }));
    await settle(6_000);
    expect(calls()).toHaveLength(1);
    expect(sent()).toEqual([
      ['workspace.patch', { id: 'ws-1', name: 'Renamed', pinned_at: 7 }],
      ['tree.patch', { id: 't2', archived_at: 4, pinned_at: 3 }],
    ]);
  });

  it('writes nothing for activity alone, whose time still orders the sidebar', async () => {
    const result = await boot();
    act(() => { result.current.editTree('t1', { lastActiveAt: 900 }); result.current.editNode('n1', { status: 'streaming' }); });
    await settle(10_000);
    expect(calls()).toEqual([]);
    expect(project(result).trees[0].lastActiveAt).toBe(900);
    // Nor does the next real edit carry it.
    act(() => result.current.editTree('t1', { pinnedAt: 7 }));
    await flush();
    expect(sent()).toEqual([['tree.patch', { id: 't1', pinned_at: 7 }]]);
  });

  it('creates a workspace made here with everything it holds', async () => {
    const result = await boot();
    act(() => result.current.add({
      id: 'ws-new', name: 'New', cwd: '/new', folders: [{ id: 'f', path: '/new', addedAt: 1 }], createdAt: 4,
      chatIds: ['m1'], edges: [], artifacts: [], activeTreeId: 'u1', pinnedAt: 5, archivedAt: 6, instructions: 'Be brief', aiGlobalContext: false,
      trees: [{ id: 'u1', rootNodeId: 'm1', name: 'Thread', createdAt: 4, lastActiveAt: 44, pinnedAt: 7, archivedAt: 8 }],
    }, { m1: node('m1', 'ws-new') }));
    await flush();
    const [workspace, tree] = sent();
    expect(workspace).toEqual(['workspace.create', {
      id: 'ws-new', name: 'New', cwd: '/new', folders: JSON.stringify([{ id: 'f', path: '/new', addedAt: 1 }]), active_tree_id: 'u1',
      created_at: 4, updated_at: expect.any(Number), pinned_at: 5, archived_at: 6, deleted_at: null,
      settings: JSON.stringify({ aiGlobalContext: false, instructions: 'Be brief' }),
    }]);
    expect(tree).toEqual(['tree.create', {
      id: 'u1', workspace_id: 'ws-new', root_node_id: 'm1', name: 'Thread', created_at: 4, last_active_at: 44, pinned_at: 7, archived_at: 8,
    }]);
    // Written, it is the backend's row like any other.
    apiMocks.applyWorkspaceCommands.mockClear();
    act(() => result.current.change('ws-new', (made) => ({ ...made, name: 'Renamed' })));
    await flush();
    expect(sent()).toEqual([['workspace.patch', { id: 'ws-new', name: 'Renamed' }]]);
  });

  it('creates what a localStorage copy restored: the backend never confirmed it', async () => {
    apiMocks.fetchAllWorkspacesMeta.mockResolvedValue([]);
    localStorage.setItem(LEGACY_STATE_KEY, JSON.stringify({
      version: 1, activeProjectId: 'ws-1', nodes: { n1: node('n1') },
      projects: [{ id: 'ws-1', name: 'Kept', chatIds: ['n1'], edges: [], createdAt: 1, activeTreeId: 't1', artifacts: [], pinnedAt: 5,
        trees: [{ id: 't1', rootNodeId: 'n1', createdAt: 1, lastActiveAt: 1 }] }],
    }));
    const result = await boot();
    act(() => result.current.edit({ name: 'Renamed' }));
    await flush();
    expect(sent()).toEqual([['workspace.create', expect.objectContaining({ id: 'ws-1', name: 'Renamed', pinned_at: 5, active_tree_id: 't1' })]]);
  });

  it('creates a tree again after its delete was saved', async () => {
    const result = await boot();
    const before = project(result);
    act(() => result.current.edit({ trees: before.trees.slice(0, 1) }));
    await flush();
    act(() => result.current.edit({ trees: before.trees }));
    await flush();
    expect(sent().map(([type]) => type)).toEqual(['tree.delete', 'tree.create']);
  });

  it('splits a batch refused as too large, and each patch still goes once', async () => {
    const result = await boot();
    apiMocks.applyWorkspaceCommands.mockImplementation(async (_id: string, _operationId: string, commands: WorkspaceCommand[]) => {
      if (commands.length > 8) throw new WorkspaceCommandsError('too many', 400, 'too_many_commands', { maxCommands: 8 });
      return NONE;
    });
    act(() => {
      result.current.edit({ name: 'Renamed' });
      for (let i = 0; i < 6; i += 1) result.current.addThread(`x${i}`, `m${i}`);
    });
    await settle(10_000);
    const [refused, ...landed] = calls().map(([, , commands]) => commands);
    expect(refused.length).toBeGreaterThan(8);
    expect(landed.flat()).toEqual(refused);
    expect(landed[0][0]).toEqual({ type: 'workspace.patch', payload: { id: 'ws-1', name: 'Renamed' } });
  });

  it('sends the same patches in an unload beacon', async () => {
    const result = await boot();
    const sendBeacon = vi.fn<(url: string | URL, data?: BodyInit | null) => boolean>(() => true);
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: sendBeacon });
    act(() => { result.current.edit({ activeTreeId: 't2' }); result.current.editTree('t1', { lastActiveAt: 900 }); });
    const parts: BlobPart[] = [];
    vi.stubGlobal('Blob', class extends Blob {
      constructor(blobParts?: BlobPart[], options?: BlobPropertyBag) { super(blobParts, options); parts.push(...(blobParts ?? [])); }
    });
    try { act(() => { window.dispatchEvent(new Event('beforeunload')); }); } finally { vi.unstubAllGlobals(); }
    expect(JSON.parse(String(parts[0])).commands).toEqual([{ type: 'workspace.patch', payload: { id: 'ws-1', active_tree_id: 't2' } }]);
  });
});

describe('a batch that got no answer', () => {
  it('sends the undo of a pin that may have been saved', async () => {
    const result = await boot();
    apiMocks.applyWorkspaceCommands.mockRejectedValueOnce(lost());
    act(() => { result.current.edit({ pinnedAt: 7 }); result.current.editTree('t1', { pinnedAt: 7 }); });
    await flush();
    act(() => { result.current.edit({ pinnedAt: undefined }); result.current.editTree('t1', { pinnedAt: undefined }); });
    // A re-read meanwhile does not take the undo for an untouched value.
    expect(result.current.persistence.structureGuards.workspaceFieldEdited(project(result), 'pinned_at', Date.now())).toBe(true);
    await settle(10_000);
    expect(calls()).toHaveLength(2);
    expect(calls()[1][2]).toEqual([
      { type: 'workspace.patch', payload: { id: 'ws-1', pinned_at: null } },
      { type: 'tree.patch', payload: { id: 't1', pinned_at: null } },
    ]);
    expect(calls()[1][1]).not.toBe(calls()[0][1]);
    expect(result.current.persistence.structureGuards.workspaceFieldEdited(project(result), 'pinned_at', Date.now())).toBe(false);
  });

  it.each([['new', V2], ['old', OLD]])('does so for a thread too, on a %s backend', async (_kind, capabilities) => {
    const result = await boot(capabilities);
    apiMocks.applyWorkspaceCommands.mockRejectedValueOnce(lost());
    act(() => result.current.editNode('n1', { pinnedAt: 7, title: 'Mine', titleNeedsPersistence: true }));
    await flush();
    act(() => result.current.editNode('n1', { pinnedAt: undefined }));
    expect(result.current.persistence.structureGuards.nodeFieldEdited(project(result), result.current.nodes, 'n1', 'pinned_at', Date.now())).toBe(true);
    await settle(10_000);
    expect(calls()).toHaveLength(2);
    expect(calls()[1][2].find(({ type }) => type === 'node.patch')?.payload).toEqual({ id: 'n1', title: 'Mine', pinned_at: null });
    expect(result.current.persistence.structureGuards.nodeFieldEdited(project(result), result.current.nodes, 'n1', 'pinned_at', Date.now())).toBe(false);
  });

  it('repeats identical commands under the same operation id, once back online', async () => {
    const result = await boot();
    apiMocks.applyWorkspaceCommands.mockRejectedValueOnce(lost()).mockRejectedValueOnce(lost());
    act(() => result.current.edit({ name: 'Offline' }));
    await settle(20_000);
    expect(calls()).toHaveLength(3);
    expect(new Set(calls().map(([, operationId]) => operationId)).size).toBe(1);
    expect(calls()[2][2]).toEqual([{ type: 'workspace.patch', payload: { id: 'ws-1', name: 'Offline' } }]);
  });

  it('keeps trusting what was confirmed when the backend refused the batch', async () => {
    const result = await boot();
    apiMocks.applyWorkspaceCommands.mockRejectedValueOnce(new WorkspaceCommandsError('conflict', 409, 'conflict'));
    act(() => result.current.edit({ pinnedAt: 7 }));
    await flush();
    act(() => result.current.edit({ pinnedAt: undefined }));
    await settle(10_000);
    expect(calls()).toHaveLength(1);
  });
});

describe('rows the backend did not write', () => {
  /** The workspace as the backend reads it back, `patch` applied. */
  const readBack = (result: { current: ReturnType<typeof useHarness> }, patch: (raw: { workspace: Record<string, unknown>; trees: Array<Record<string, unknown>> }) => void) => {
    const current = project(result);
    const raw = {
      workspace: serializeWorkspaceRow(current) as Record<string, unknown>,
      trees: current.trees.map((tree) => serializeTreeRow(current, tree) as Record<string, unknown>),
      nodes: current.chatIds.flatMap((id) => serializeNodeRow(current, result.current.nodes, id) ?? []),
      edges: current.edges.map((edge) => serializeEdgeRow(current, edge)), messages: [], contexts: [],
    };
    patch(raw);
    return reconcileWorkspaceStructure({
      currentProjects: result.current.projects, currentNodes: result.current.nodes, snapshots: [{ workspaceId: 'ws-1', raw }], connectionId: 'local',
      removals: { workspaceIds: new Set(), treeIds: new Set(), nodeIds: new Set() }, readStartedAt: Date.now(),
      guards: result.current.persistence.structureGuards,
    });
  };

  it('a tree a send created first: read again once, and what changed here since goes as a patch', async () => {
    const result = await boot();
    apiMocks.applyWorkspaceCommands.mockResolvedValueOnce({ ...NONE, existing: [{ treeId: 't3' }] });
    act(() => result.current.addThread('t3', 'n3'));
    act(() => result.current.editTree('t3', { pinnedAt: 7 }));
    await settle(20_000);
    expect(sent().filter(([type]) => String(type).startsWith('tree.'))).toEqual([
      ['tree.create', expect.objectContaining({ id: 't3', pinned_at: 7 })],
      ['tree.patch', { id: 't3', pinned_at: 7 }],
    ]);
    expect(reads).toEqual([{ connectionId: 'local', changes: [{ entity: 'workspace', op: 'updated', workspaceId: 'ws-1' }] }]);
  });

  it('that read takes the backend\'s values for the rest, not the ones sent', async () => {
    const result = await boot();
    apiMocks.applyWorkspaceCommands.mockImplementation(async (_id: string, _op: string, commands: WorkspaceCommand[]) => (
      commands.some(({ type }) => type === 'tree.create') ? { ...NONE, existing: [{ treeId: 't3' }] } : new Promise(() => {})));
    act(() => result.current.addThread('t3', 'n3'));
    act(() => result.current.editTree('t3', { pinnedAt: 7 }));
    await flush();
    const merged = readBack(result, ({ trees }) => { Object.assign(trees[2], { name: 'Theirs', pinned_at: null }); });
    expect(merged?.projects[0].trees[2]).toMatchObject({ name: 'Theirs', pinnedAt: 7 });
  });

  it('a tree or workspace deleted elsewhere: reported gone for one read, and not sent again', async () => {
    const result = await boot();
    apiMocks.applyWorkspaceCommands.mockResolvedValueOnce({ ...NONE, skipped: [{ treeId: 't1' }] });
    act(() => { result.current.editTree('t1', { pinnedAt: 7 }); result.current.editTree('t2', { pinnedAt: 7 }); });
    await settle(20_000);
    expect(calls()).toHaveLength(1);
    expect(reads).toEqual([{ connectionId: 'local', changes: [
      { entity: 'workspace', op: 'updated', workspaceId: 'ws-1' }, { entity: 'tree', op: 'deleted', workspaceId: 'ws-1', treeId: 't1' },
    ] }]);
    const edited = (index: number) => result.current.persistence.structureGuards.treeFieldEdited(project(result), project(result).trees[index], 'pinned_at', Date.now());
    expect([edited(0), edited(1)]).toEqual([true, false]);

    apiMocks.applyWorkspaceCommands.mockResolvedValueOnce({ ...NONE, skipped: [{ workspaceId: 'ws-1' }] });
    act(() => result.current.edit({ name: 'Renamed' }));
    await settle(20_000);
    expect(calls()).toHaveLength(2);
    expect(reads[1].changes.map(({ op }) => op)).toEqual(['updated', 'purged']);
  });
});

describe('an edit not saved yet against what another window changed', () => {
  it('holds the working directory with the folders, and each setting on its own', async () => {
    const result = await boot();
    act(() => result.current.edit({ folders: [...project(result).folders!, { id: 'docs', path: '/docs', addedAt: 2 }], instructions: 'Mine' }));
    const edited = (field: 'cwd' | 'folders' | 'instructions' | 'aiGlobalContext' | 'name') =>
      result.current.persistence.structureGuards.workspaceFieldEdited(project(result), field, Date.now());
    expect([edited('cwd'), edited('folders'), edited('instructions'), edited('aiGlobalContext'), edited('name')])
      .toEqual([true, true, true, false, false]);
    await flush();
    expect([edited('cwd'), edited('folders'), edited('instructions')]).toEqual([false, false, false]);
  });
});

describe('what each backend is sent', () => {
  it('an old one gets whole rows, last active time included, and so does one not known yet', async () => {
    for (const capabilities of [OLD, new Promise(() => {})]) {
      apiMocks.applyWorkspaceCommands.mockClear();
      apiMocks.fetchPersistenceCapabilities.mockReturnValue(capabilities);
      const { result, unmount } = renderHook(() => useHarness());
      await settle(10);
      act(() => { result.current.edit({ pinnedAt: 7 }); result.current.editTree('t1', { lastActiveAt: 900 }); });
      await settle(6_000);
      expect(calls()).toHaveLength(1);
      expect(sent()).toEqual([
        ['workspace.upsert', { ...serializeWorkspaceRow(project(result)), updated_at: expect.any(Number) }],
        ['tree.upsert', { id: 't1', workspace_id: 'ws-1', root_node_id: 'n1', name: null, archived_at: null, pinned_at: null, last_active_at: 900, created_at: 1 }],
      ]);
      unmount();
    }
  });

  const connection: BackendConnectionSummary = {
    id: 'remote-w', name: 'Remote', transport: 'direct', apiUrl: 'https://remote.example/api', hasToken: true, createdAt: 1, updatedAt: 1,
  };
  const remote = (id: string) => backendEntityId(connection.id, id);
  async function bootBoth(local: unknown, remoteCapabilities: unknown) {
    markBackendConnectionReady(connection.id);
    apiMocks.listBackendConnections.mockResolvedValue([connection]);
    apiMocks.fetchAllWorkspacesMeta.mockImplementation(async (id?: string) => [id === connection.id ? row('ws-r', 'r-') : row()]);
    apiMocks.fetchPersistenceCapabilities.mockImplementation(async (id?: string) => (id === connection.id ? remoteCapabilities : local));
    const { result } = renderHook(() => useHarness());
    await settle(50);
    expect(result.current.projects.map(({ id }) => id)).toEqual(['ws-1', remote('ws-r')]);
    return result;
  }

  it('goes by the connection: a new remote beside an old local one, and the reverse', async () => {
    for (const [local, other, types] of [[OLD, V2, ['workspace.upsert', 'workspace.patch']], [V2, OLD, ['workspace.patch', 'workspace.upsert']]] as const) {
      apiMocks.applyWorkspaceCommands.mockClear();
      const result = await bootBoth(local, other);
      act(() => {
        result.current.edit({ name: 'Renamed' });
        result.current.change(remote('ws-r'), (held) => ({ ...held, name: 'Renamed' }));
      });
      await flush();
      expect(calls().map(([id, , [command]]) => [id, command.type])).toEqual([['ws-1', types[0]], [remote('ws-r'), types[1]]]);
    }
  });

  it('asks again after a reconnect before it writes, never putting a whole row over what changed meanwhile', async () => {
    const result = await bootBoth(V2, V2);
    let answer!: (capabilities: unknown) => void;
    apiMocks.fetchPersistenceCapabilities.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    act(() => result.current.persistence.noteConnectionRecovered(connection.id));
    act(() => result.current.change(remote('ws-r'), (held) => ({ ...held, activeTreeId: remote('r-t2') })));
    await settle(4_000);
    expect(calls()).toEqual([]);
    await act(async () => { answer(V2); });
    await flush();
    expect(sent()).toEqual([['workspace.patch', { id: remote('ws-r'), active_tree_id: remote('r-t2') }]]);

    // An older backend answers there now.
    apiMocks.applyWorkspaceCommands.mockClear();
    apiMocks.fetchPersistenceCapabilities.mockResolvedValue(OLD);
    act(() => result.current.persistence.noteConnectionRecovered(connection.id));
    act(() => result.current.change(remote('ws-r'), (held) => ({ ...held, name: 'Renamed' })));
    await flush();
    expect(sent().map(([type]) => type)).toEqual(['workspace.upsert']);
  });
});
