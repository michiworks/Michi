/**
 * Writes to the store's nodes map that bypass dispatch (hydration, installs,
 * the structure feed, trash and restore, purges, moves, extraction, digests)
 * must move the structure version whenever they change what structural
 * readers read: a node appearing or going, or a STRUCTURAL_FIELDS value.
 * useStructuralSnapshot holds its map, and useStructuralSelector its value,
 * until the version moves, so a write that skips it leaves the sidebar on the
 * old state (a direct `deletedAt` write would keep a trashed thread listed).
 * Dispatched actions are covered by chatReducers.structural.test.ts.
 *
 * Every direct write site is listed below, so a new one fails here until it
 * is driven in the session that follows. That session watches each commit of
 * the store: one that changes a structural field or the set of nodes without
 * moving the version fails the step that made it.
 */
import React, { useContext, useEffect } from 'react';
import { vi } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => {
  const workspace = (id: string, trees: Array<[treeId: string, nodeIds: string[]]>, name = id) => ({
    workspace: { id, name, created_at: 1, updated_at: 1, settings: null, active_tree_id: trees[0]?.[0] ?? null, deleted_at: null, archived_at: null },
    trees: trees.map(([treeId, [root]], index) => ({ id: treeId, workspace_id: id, root_node_id: root, last_active_at: 10 - index, created_at: 1 })),
    nodes: trees.flatMap(([treeId, nodeIds]) => nodeIds.map((nodeId, index) => ({
      id: nodeId, workspace_id: id, tree_id: treeId, parent_node_id: index === 0 ? null : nodeIds[0],
      kind: 'chat', title: nodeId, status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: index + 1, message_count: 0,
    }))),
    edges: trees.flatMap(([, [root, ...children]]) => children.map((child) => ({
      id: `branch-${root}-${child}`, workspace_id: id, source_node_id: root, target_node_id: child, kind: 'branch',
    }))),
    messages: [], contexts: [],
  });
  return {
    workspace,
    workspaces: () => [
      workspace('ws-1', [['t1', ['n1', 'n2', 'n4']], ['t2', ['n3']]]),
      workspace('ws-2', [['t9', ['n9']]]),
    ],
    subscribeBackground: vi.fn((..._args: unknown[]) => () => {}),
    fetchWorkspaceStructure: vi.fn(),
    extractNodeTree: vi.fn(async (workspaceId: string, nodeId: string, treeId: string) => ({
      tree: { id: treeId, workspace_id: workspaceId, root_node_id: nodeId, created_at: 1, last_active_at: 20 },
      nodeIds: [nodeId], messages: [],
    })),
  };
});

vi.mock('../services/api', () => ({
  __esModule: true,
  allocateNodeIdsLocal: (() => { let i = 0; return (count = 1) => Array.from({ length: count }, () => `n-test-${++i}`); })(),
  listAgentModes: () => Promise.resolve({ availableModes: [], defaultModeId: null }),
  fetchAgentStatus: () => Promise.resolve(null),
  fetchPrefs: () => Promise.resolve(null),
  savePrefs: () => Promise.resolve(),
  warmCwd: () => Promise.resolve({ ok: true }),
  subscribeChat: vi.fn(() => () => {}),
  subscribeBackground: api.subscribeBackground,
  fetchPersistenceCapabilities: () => Promise.resolve({
    protocolVersion: 2, authoritativeTurnPersistence: true, durableNodePrerequisite: true,
    explicitCommands: true, backgroundWorkspaceSync: false, legacySyncAccepted: true,
  }),
  fetchAllWorkspacesMeta: () => Promise.resolve(api.workspaces()),
  fetchTreeMessages: () => Promise.resolve([]),
  fetchTreeMessagePage: () => Promise.resolve({ messages: [] }),
  listBackendConnections: () => Promise.resolve([]),
  applyWorkspaceCommands: vi.fn(async () => {}),
  moveTreeToWorkspace: vi.fn(async () => ({ movedNodes: 1, movedEdges: 0, droppedEdges: 0 })),
  fetchWorkspaceStructure: api.fetchWorkspaceStructure,
  extractNodeTree: api.extractNodeTree,
  takeHydrationStructureCursor: () => ({ epoch: 'e1', seq: 0 }),
  deleteWorkspace: () => Promise.resolve({ ok: true }),
  cancelChat: () => Promise.resolve(),
}));

// A digest's generation never finishes here: the test only creates and deletes it.
vi.mock('../services/digestApi', () => ({ streamDigest: () => new Promise(() => {}) }));

import { ChatNodeStoreContext, ChatProvider, useChatActions, useChatStore } from './chatStore';
import type { ChatNodeState } from './chatTypes';
import { PrefsProvider } from './prefs';
import { pickStructural } from './structuralFieldsTestData';

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

type Nodes = Record<string, ChatNodeState>;

// ── Every direct write to a nodes map in src/state ──

const sources = import.meta.glob<string>(
  ['./**/*.{ts,tsx}', '!./**/*.{test,spec}.{ts,tsx}'],
  { query: '?raw', import: 'default', eager: true },
);
const WRITE = /\bnodesRef\.current\s*=(?!=)/g;

/** Per file: how many direct writes it holds, and what covers them. */
const KNOWN_WRITES: Record<string, { count: number; covered: string }> = {
  'chatStore.tsx': { count: 2, covered: 'dispatch (chatReducers.structural.test.ts) and commitBackendInstall: install' },
  'workspacePersistence.ts': { count: 1, covered: 'hydration' },
  'useStructureSync.ts': { count: 1, covered: 'structure feed' },
  'trashActions.ts': { count: 6, covered: 'trash, trim, archive, restore, lane move, purge' },
  'extractNodeTree.ts': { count: 1, covered: 'extract' },
  'projectTreeActions.ts': { count: 2, covered: 'purge workspace, move thread' },
  'digestOrchestration.ts': { count: 1, covered: 'delete digest' },
  // Their own refs of a nodes map they are handed, not the store's.
  'spaceConversations/watcher.ts': { count: 1, covered: 'not the store' },
  'personWaitingBeacon.ts': { count: 1, covered: 'not the store' },
};

describe('direct write sites', () => {
  it('are all known, so each is driven below', () => {
    const found: Record<string, number> = {};
    for (const [path, source] of Object.entries(sources)) {
      const count = source.match(WRITE)?.length ?? 0;
      if (count > 0) found[path.replace(/^\.\//, '')] = count;
    }
    expect(Object.keys(sources).length).toBeGreaterThan(50);
    const known = Object.fromEntries(Object.entries(KNOWN_WRITES).map(([file, { count }]) => [file, count]));
    // A new write: drive it in the session below (and move the structure version in it).
    expect(found).toEqual(known);
  });
});

// ── The session: each writer, watched commit by commit ──

/** What a commit changed that structural readers read: nodes that appeared or went, and STRUCTURAL_FIELDS. */
function structuralChanges(prev: Nodes, next: Nodes): string[] {
  const changes: string[] = [];
  for (const id of new Set([...Object.keys(prev), ...Object.keys(next)])) {
    if (prev[id] === next[id]) continue;
    if (!prev[id] || !next[id]) changes.push(`${id} ${prev[id] ? 'removed' : 'added'}`);
    else {
      const before = pickStructural(prev[id])!;
      const after = pickStructural(next[id])!;
      for (const field of Object.keys(before)) {
        if (JSON.stringify(before[field]) !== JSON.stringify(after[field])) changes.push(`${id}.${field}`);
      }
    }
  }
  return changes;
}

let step = 'mount';
const unversioned: string[] = [];
const control: {
  store: ReturnType<typeof useChatStore> | null;
  actions: ReturnType<typeof useChatActions> | null;
  nodes: () => Nodes;
} = { store: null, actions: null, nodes: () => ({}) };

function Watcher() {
  const nodeStore = useContext(ChatNodeStoreContext)!;
  control.store = useChatStore();
  control.actions = useChatActions();
  control.nodes = nodeStore.getNodes;
  useEffect(() => {
    let last = { nodes: nodeStore.getNodes(), version: nodeStore.getStructureVersion() };
    return nodeStore.subscribe(() => {
      const now = { nodes: nodeStore.getNodes(), version: nodeStore.getStructureVersion() };
      if (now.version === last.version) {
        const changes = structuralChanges(last.nodes, now.nodes);
        if (changes.length > 0) unversioned.push(`${step}: ${changes.join(', ')}`);
      }
      last = now;
    });
  }, [nodeStore]);
  return null;
}

/** Run one writer and expect every commit it made to move the version with its structural changes. */
async function write(name: string, run: () => unknown, changed: (nodes: Nodes) => boolean) {
  step = name;
  const before = control.nodes();
  await act(async () => {
    await run();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  // The step did write: otherwise it would prove nothing.
  expect(control.nodes(), `${name} wrote the nodes map`).not.toBe(before);
  expect(changed(control.nodes()), `${name} changed what it should`).toBe(true);
  expect(unversioned, `${name} changed structure without moving the version`).toEqual([]);
}

describe('direct writes to the nodes map', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    unversioned.length = 0;
    step = 'mount';
  });

  it('move the structure version whenever they change what structural readers read', async () => {
    step = 'hydration';
    render(<PrefsProvider><ChatProvider><Watcher /></ChatProvider></PrefsProvider>);
    await waitFor(() => expect(control.store?.projects.map((p) => p.id)).toEqual(['ws-1', 'ws-2']));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(control.nodes().n1, 'hydrated').toBeTruthy();
    expect(unversioned, 'hydration changed structure without moving the version').toEqual([]);
    const store = () => control.store!;

    await write('install', () => control.actions!.installWorkspaceSnapshot(api.workspace('ws-3', [['t30', ['n30']]])),
      (nodes) => !!nodes.n30);

    await waitFor(() => expect(api.subscribeBackground).toHaveBeenCalled());
    const feed = api.subscribeBackground.mock.calls.at(-1)![1] as { onWorkspaceStructureChanged: (event: unknown) => void };
    api.fetchWorkspaceStructure.mockResolvedValue(api.workspace('ws-1', [['t1', ['n1', 'n2', 'n4']], ['t2', ['n3']], ['t5', ['n5']]]));
    await write('structure feed', async () => {
      feed.onWorkspaceStructureChanged({ epoch: 'e1', seq: 0, changes: [] });
      feed.onWorkspaceStructureChanged({
        epoch: 'e1', seq: 1,
        changes: [{ entity: 'tree', op: 'created', workspaceId: 'ws-1', treeId: 't5', originWindowId: 'another-window' }],
      });
      await waitFor(() => expect(control.nodes().n5).toBeTruthy());
    }, (nodes) => !!nodes.n5);

    await write('trash', () => store().deleteNode('n2'), (nodes) => !!nodes.n2.deletedAt);
    await write('restore', () => store().restoreLastDeletion(), (nodes) => !nodes.n2.deletedAt);
    await write('trim', () => store().trimNode('n2'), (nodes) => !!nodes.n2.deletedAt);
    await write('restore trimmed', () => store().restoreLastDeletion(), (nodes) => !nodes.n2.deletedAt);
    await write('archive', () => store().archiveNode('n2'), (nodes) => !!nodes.n2.deletedAt);
    const archived = control.nodes().n2.deletionGroupId!;
    await write('lane move', () => store().moveDeletionGroupLane(archived, 'trash'), (nodes) => nodes.n2.deletionGroupId !== archived);
    await write('purge', () => store().purgeDeletion(control.nodes().n2.deletionGroupId!), (nodes) => !nodes.n2);

    await write('extract', () => store().extractNodeTree('n4'), (nodes) => !nodes.n4.parentNodeId);
    await write('move thread', () => store().moveTreeToWorkspace('t2', 'ws-2'), (nodes) => nodes.n3.projectId === 'ws-2');

    let digest = '';
    await write('create digest', async () => { digest = await store().createDigest('ws-1', ['n1']); }, (nodes) => !!nodes[digest]);
    await write('delete digest', () => store().deleteDigest(digest), (nodes) => !nodes[digest]);

    await write('purge workspace', () => store().purgeProject('ws-3'), (nodes) => !nodes.n30);
  });
});
