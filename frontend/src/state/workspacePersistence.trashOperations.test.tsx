/**
 * A trim, a deletion and a restore reach the backend as that operation and as
 * nothing else (shared/src/trashPlan.ts), or as the rows they change where the
 * backend cannot take them.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRef, useState } from 'react';
import type { ChatNodeState, Project } from './chatTypes';
import type { WorkspaceCommand } from '../services/api';
import type { WorkspaceCommandsAnswer } from '../services/api/persistence';

const apiMocks = vi.hoisted(() => ({
  applyWorkspaceCommands: vi.fn(),
  fetchPersistenceCapabilities: vi.fn(),
  fetchAllWorkspacesMeta: vi.fn(),
}));

vi.mock('../services/api', () => ({
  ...apiMocks,
  listBackendConnections: vi.fn(async () => []),
  fetchTreeMessageSnapshot: vi.fn(async () => ({ messages: [] })),
  fetchTreeMessagePage: vi.fn(async () => ({ messages: [] })),
  emptyWorkspaceTrash: vi.fn(),
  purgeWorkspaceNodes: vi.fn(),
}));

import { useTrashActions } from './trashActions';
import { useWorkspacePersistence } from './workspacePersistence';
import { WORKSPACE_STRUCTURE_READ_EVENT, type WorkspaceStructureReadRequest } from './workspaceSyncNotices';

const V2 = {
  protocolVersion: 2, authoritativeTurnPersistence: true, durableNodePrerequisite: true,
  explicitCommands: true, backgroundWorkspaceSync: false, legacySyncAccepted: false, workspaceWrites: 'v2',
};
const TAKES = { ...V2, trashOperations: 'v1' };
const NONE: WorkspaceCommandsAnswer = { goneContextIds: [], nameTakenContextIds: [] };

/** t1: root → a → (b, c); t2: other. */
const row = () => ({
  workspace: { id: 'ws-1', name: 'W', cwd: '/w', folders: null, created_at: 1, active_tree_id: 't1', settings: null },
  trees: [
    { id: 't1', root_node_id: 'root', name: null, created_at: 1, last_active_at: 5 },
    { id: 't2', root_node_id: 'other', name: null, created_at: 2, last_active_at: 6 },
  ],
  nodes: [['root', 't1', null], ['a', 't1', 'root'], ['b', 't1', 'a'], ['c', 't1', 'a'], ['other', 't2', null]]
    .map(([id, tree_id, parent_node_id], index) => ({ id, tree_id, parent_node_id, created_at: index + 1 })),
  edges: [['root', 'a'], ['a', 'b'], ['a', 'c']]
    .map(([source, target]) => ({ id: `branch-${source}-${target}`, source_node_id: source, target_node_id: target, kind: 'branch' })),
  messages: [], contexts: [],
});

function useHarness() {
  const [projects, setProjectsState] = useState<Project[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [nodes, setNodes] = useState<Record<string, ChatNodeState>>({});
  const [hydrated, setHydrated] = useState(false);
  const [structureVersion, setStructureVersion] = useState(0);
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const projectsRef = useRef(projects);
  const [setProjects] = useState(() => (update: React.SetStateAction<Project[]>) => {
    projectsRef.current = typeof update === 'function' ? update(projectsRef.current) : update;
    setProjectsState(projectsRef.current);
  });
  const persistence = useWorkspacePersistence({
    projects, activeProjectId, nodes, structureVersion, hydrated, nodesRef,
    setProjects, setActiveProjectId, setNodes, setHydrated, windowId: 'window-a',
    syncPausedRef: useRef(false), dirtyDraftNodeIdsRef: useRef(new Set<string>()),
  });
  const trash = useTrashActions({
    projectsRef, nodesRef, cancelFns: useRef({}), setProjects, setNodes,
    setOpenPanes: () => {}, setFocusedPane: () => {}, setFocusedNodeId: () => {}, setSelection: () => {},
    recordTrashOperation: persistence.recordTrashOperation,
    activeTreeRootNodeId: (project) => project?.trees.find((tree) => tree.id === project.activeTreeId)?.rootNodeId ?? null,
    bumpStructureVersion: () => setStructureVersion((version) => version + 1),
  });
  return {
    persistence, trash, projects, nodes,
    editNode(nodeId: string, patch: Partial<ChatNodeState>) {
      nodesRef.current = { ...nodesRef.current, [nodeId]: { ...nodesRef.current[nodeId], ...patch } };
      setNodes(nodesRef.current);
      setStructureVersion((version) => version + 1);
    },
    addChild(nodeId: string, parentNodeId: string) {
      nodesRef.current = { ...nodesRef.current, [nodeId]: {
        nodeId, projectId: 'ws-1', kind: 'chat', chatId: null, messages: [], followUps: [], status: 'idle', parentNodeId,
      } };
      setNodes(nodesRef.current);
      setProjects((prev) => prev.map((project) => ({
        ...project, chatIds: [...project.chatIds, nodeId], edges: [...project.edges, { source: parentNodeId, target: nodeId, kind: 'branch' as const }],
      })));
      setStructureVersion((version) => version + 1);
    },
  };
}
type Harness = { current: ReturnType<typeof useHarness> };

const settle = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const flush = () => settle(2_100);
const batches = () => (apiMocks.applyWorkspaceCommands.mock.calls as [string, string, WorkspaceCommand[]][]).map(([, , commands]) => commands);
const sent = () => batches().flat().map(({ type, payload }) => [type, payload]);
const lost = () => new TypeError('Failed to fetch');

let reads: WorkspaceStructureReadRequest[] = [];
const onRead = (event: Event) => { reads.push((event as CustomEvent<WorkspaceStructureReadRequest>).detail); };

async function boot(capabilities: unknown = TAKES): Promise<Harness> {
  apiMocks.fetchPersistenceCapabilities.mockResolvedValue(capabilities);
  const { result } = renderHook(() => useHarness());
  await settle(10);
  expect(result.current.projects).toHaveLength(1);
  return result;
}
const run = <T,>(result: Harness, action: (trash: Harness['current']['trash']) => T): T => {
  let answer!: T;
  act(() => { answer = action(result.current.trash); });
  return answer;
};
/** parent, and the deletion group when deleted, of every node. */
const shape = (result: Harness) => Object.fromEntries(Object.values(result.current.nodes)
  .map((node) => [node.nodeId, [node.parentNodeId ?? null, node.deletionGroupId ?? null]]));
const pending = (result: Harness, readStartedAt = Date.now() + 1) =>
  result.current.persistence.structureGuards.trashOperationsSince('ws-1', readStartedAt);

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  reads = [];
  window.addEventListener(WORKSPACE_STRUCTURE_READ_EVENT, onRead);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  apiMocks.applyWorkspaceCommands.mockReset().mockResolvedValue(NONE);
  apiMocks.fetchPersistenceCapabilities.mockReset();
  apiMocks.fetchAllWorkspacesMeta.mockReset().mockResolvedValue([row()]);
  Object.defineProperty(window, 'requestIdleCallback', { configurable: true, value: undefined });
});
afterEach(() => {
  window.removeEventListener(WORKSPACE_STRUCTURE_READ_EVENT, onRead);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('a backend that takes the operations', () => {
  it.each([
    ['trims a child', 'node.trim', 'a', (trash: Harness['current']['trash']) => trash.trimNode('a')],
    ['trims a root', 'node.trim', 'root', (trash: Harness['current']['trash']) => trash.trimNode('root')],
    ['trims the last of a thread', 'node.trim', 'other', (trash: Harness['current']['trash']) => trash.trimNode('other')],
    ['archives', 'node.trim', 'a', (trash: Harness['current']['trash']) => trash.archiveNode('a')],
    ['deletes a branch', 'node.trash', 'a', (trash: Harness['current']['trash']) => trash.deleteNode('a')],
  ] as const)('%s with that operation alone, and brings it back with one', async (_name, type, id, action) => {
    const result = await boot();
    const before = shape(result);
    const threads = result.current.projects[0].trees.map((tree) => [tree.id, tree.rootNodeId]);
    const at = Date.now();
    const group = run(result, action)!;
    expect(shape(result)).not.toEqual(before);
    await settle(10_000);
    expect(sent()).toEqual([[type, { id, group_id: group, at }]]);
    apiMocks.applyWorkspaceCommands.mockClear();

    const back = Date.now();
    expect(run(result, (trash) => trash.restoreDeletion(group))).toBe(id);
    await settle(10_000);
    expect(sent()).toEqual([['trash.restore', { id: group, at: back }]]);
    expect(shape(result)).toEqual(before);
    expect(result.current.projects[0].trees.map((tree) => [tree.id, tree.rootNodeId])).toEqual(threads);
  });

  it('moves a trimmed chat between Archived and Trash with one', async () => {
    const result = await boot();
    const group = run(result, (trash) => trash.archiveNode('a'))!;
    await flush();
    const at = Date.now();
    const moved = run(result, (trash) => trash.moveDeletionGroupLane(group, 'trash'))!;
    expect(run(result, (trash) => trash.moveDeletionGroupLane(moved, 'trash'))).toBeNull();
    await settle(10_000);
    expect(sent().slice(1)).toEqual([['trash.relabel', { id: group, group_id: moved, at }]]);
  });

  it('sends several of one flush in the order they were made', async () => {
    const result = await boot();
    act(() => {
      const group = result.current.trash.trimNode('a')!;
      result.current.trash.restoreDeletion(group);
      result.current.trash.deleteNode('b');
      result.current.trash.trimNode('root');
    });
    await settle(10_000);
    expect(batches()).toHaveLength(1);
    expect(sent().map(([type, payload]) => [type, (payload as { id: string }).id.split('-')[0]]))
      .toEqual([['node.trim', 'a'], ['trash.restore', 'trim'], ['node.trash', 'b'], ['node.trim', 'root']]);
  });

  it('still saves what else changed on those chats, after the operation', async () => {
    const result = await boot();
    act(() => { result.current.editNode('b', { pinnedAt: 7 }); result.current.trash.trimNode('a'); });
    act(() => result.current.editNode('c', { pinnedAt: 8 }));
    await settle(10_000);
    // node.upsert only makes a missing row (backend domainCommands).
    expect(sent().filter(([type]) => type !== 'node.upsert')).toEqual([
      ['node.trim', expect.objectContaining({ id: 'a' })],
      ['node.patch', { id: 'b', pinned_at: 7 }],
      ['node.patch', { id: 'c', pinned_at: 8 }],
    ]);
  });

  it('repeats one that got no answer, and applies it to a re-read until then', async () => {
    const result = await boot();
    apiMocks.applyWorkspaceCommands.mockRejectedValueOnce(lost()).mockRejectedValueOnce(lost());
    run(result, (trash) => trash.trimNode('a'));
    expect(pending(result)).toHaveLength(1);
    await flush();
    expect(pending(result)).toHaveLength(1);
    await settle(20_000);
    expect(batches()).toHaveLength(3);
    expect(new Set(batches().map((batch) => JSON.stringify(batch))).size).toBe(1);
    expect(pending(result)).toEqual([]);
  });

  it('reads the workspace again once done, and applies it to a read begun before that', async () => {
    const result = await boot();
    const before = Date.now();
    run(result, (trash) => trash.trimNode('a'));
    await flush();
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({ connectionId: 'local', changes: expect.arrayContaining([{ entity: 'workspace', op: 'updated', workspaceId: 'ws-1' }]) });
    expect(pending(result, before)).toHaveLength(1);
    expect(pending(result)).toEqual([]);
  });

  it('reads it again when the backend refuses one, and does not send it twice', async () => {
    const result = await boot();
    apiMocks.applyWorkspaceCommands.mockResolvedValue({ ...NONE, refusedOperations: [{ type: 'node.trim', id: 'a', reason: 'node_missing' }] });
    run(result, (trash) => trash.trimNode('a'));
    await settle(20_000);
    expect(batches()).toHaveLength(1);
    expect(reads).toHaveLength(1);
  });

  it('sends the first one after a reconnect as an operation too', async () => {
    const result = await boot();
    act(() => result.current.persistence.noteConnectionRecovered('local'));
    await settle(10);
    run(result, (trash) => trash.trimNode('a'));
    await flush();
    expect(sent().map(([type]) => type)).toEqual(['node.trim']);
  });

  it('writes the rows when a chat in it was made here and is not saved yet', async () => {
    const result = await boot();
    act(() => { result.current.addChild('fresh', 'a'); });
    run(result, (trash) => trash.trimNode('a'));
    await settle(10_000);
    const types = sent().map(([type]) => type);
    expect(types).not.toContain('node.trim');
    expect(sent()).toContainEqual(['node.patch', expect.objectContaining({ id: 'a', deletion_group_id: expect.stringMatching(/^trim-/) })]);
    // Saved, it is no reason any more.
    apiMocks.applyWorkspaceCommands.mockClear();
    run(result, (trash) => trash.trimNode('root'));
    await flush();
    expect(sent().map(([type]) => type)).toEqual(['node.trim']);
  });
});

it('sends an older backend the rows, as before', async () => {
  const result = await boot(V2);
  const group = run(result, (trash) => trash.trimNode('root'))!;
  await settle(10_000);
  const types = sent().map(([type]) => type);
  expect(types.filter((type) => /^(node\.tr|trash\.)/.test(String(type)))).toEqual([]);
  expect(sent()).toEqual(expect.arrayContaining([
    ['tree.patch', { id: 't1', root_node_id: 'a' }],
    ['node.patch', expect.objectContaining({ id: 'root', deletion_group_id: group })],
    ['node.patch', expect.objectContaining({ id: 'a', parent_node_id: null })],
  ]));
  expect(pending(result, 0)).toEqual([]);
});
