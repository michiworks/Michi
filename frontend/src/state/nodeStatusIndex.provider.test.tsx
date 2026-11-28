/**
 * ChatProvider end to end: the node status index behind nodeStatusHooks
 * against the whole-map scans it replaces, driven through the store's real
 * actions (hydration from the backend, dispatch, trash and restore, moves,
 * Read all, focus). A probe that reads nothing but the index hooks must hold
 * what the scans compute after every step: it re-renders only from its
 * slices' notifications, so a missed one leaves it stale. It must also stay
 * still while a reply streams.
 */
import React, { useContext } from 'react';
import { vi } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => {
  const workspace = (id: string, trees: Array<[treeId: string, nodeIds: string[]]>) => ({
    workspace: { id, name: id, created_at: 1, updated_at: 1, settings: null, active_tree_id: trees[0]?.[0] ?? null, deleted_at: null, archived_at: null },
    trees: trees.map(([treeId, [root]], index) => ({ id: treeId, workspace_id: id, root_node_id: root, last_active_at: 10 - index, created_at: 1 })),
    nodes: trees.flatMap(([treeId, nodeIds]) => nodeIds.map((nodeId, index) => ({
      id: nodeId, workspace_id: id, tree_id: treeId, parent_node_id: index === 0 ? null : nodeIds[0],
      kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: index + 1, message_count: 0,
    }))),
    edges: trees.flatMap(([, [root, ...children]]) => children.map((child) => ({
      id: `branch-${root}-${child}`, workspace_id: id, source_node_id: root, target_node_id: child, kind: 'branch',
    }))),
    messages: [], contexts: [],
  });
  return {
    workspaces: () => [
      workspace('ws-1', [['t1', ['n1', 'n2', 'n4']], ['t2', ['n3']]]),
      workspace('ws-2', [['t9', ['n9']]]),
    ],
    moveTreeToWorkspace: vi.fn(async (..._args: unknown[]) => ({ movedNodes: 1, movedEdges: 0, droppedEdges: 0 })),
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
  subscribeBackground: vi.fn(() => () => {}),
  fetchPersistenceCapabilities: () => Promise.resolve({
    protocolVersion: 2, authoritativeTurnPersistence: true, durableNodePrerequisite: true,
    explicitCommands: true, backgroundWorkspaceSync: false, legacySyncAccepted: true,
  }),
  fetchAllWorkspacesMeta: () => Promise.resolve(api.workspaces()),
  fetchTreeMessages: () => Promise.resolve([]),
  fetchTreeMessagePage: () => Promise.resolve({ messages: [] }),
  listBackendConnections: () => Promise.resolve([]),
  applyWorkspaceCommands: vi.fn(async () => {}),
  moveTreeToWorkspace: api.moveTreeToWorkspace,
  takeHydrationStructureCursor: () => ({ epoch: 'e1', seq: 0 }),
  deleteWorkspace: () => Promise.resolve({ ok: true }),
  cancelChat: () => Promise.resolve(),
}));

import { ChatNodeStoreContext, ChatProvider, useChatActions, useChatProjects, useChatStore } from './chatStore';
import type { ChatAction, ChatNodeState, Project } from './chatTypes';
import { PrefsProvider } from './prefs';
import { useStreamingNodeIds, selectStreamingNodeIds } from './nodeActivity';
import {
  useDeletedNodeIds,
  useLiveNodeIds,
  usePaneStatuses,
  usePendingWaits,
  usePendingSubagentWorkspaceIds,
  useProjectNodeStatuses,
  useTurnOutcomes,
  useUnreadCandidates,
  useUnreadSelector,
} from './nodeStatusHooks';
import { paneStatusOf, selectDeletedNodeIds, selectLiveNodeIds, selectPendingSubagentWorkspaceIds } from './nodeStatusIndex';
import { pendingWaitsEqual, selectPendingWaits } from './askUserSelectors';
import { waitEndedHere } from './endedWaits';
import { selectTurnOutcomes, turnOutcomesEqual } from './turnOutcomes';
import { countUnread, nodeStatusesEqual, selectProjectNodeStatuses, selectUnreadTotal, workspaceHasUnread, workspaceHasUnreadAmong } from './sidebarSelectors';
import { cachedBranchChildrenOf } from './branchChildrenCache';

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

type Nodes = Record<string, ChatNodeState>;
const PANE_IDS = ['n1', 'n2', 'n3', 'n4', 'n9', 'n-test-1', 'n-test-2'];

const control: {
  store: ReturnType<typeof useChatStore> | null;
  actions: ReturnType<typeof useChatActions> | null;
  nodes: () => Nodes;
} = { store: null, actions: null, nodes: () => ({}) };

function Controller() {
  control.store = useChatStore();
  control.actions = useChatActions();
  const nodeStore = useContext(ChatNodeStoreContext)!;
  control.nodes = nodeStore.getNodes;
  return null;
}

/** Reads the index hooks and nothing else: it renders only when a slice tells it to. */
const status: { renders: number; values: Record<string, unknown> } = { renders: 0, values: {} };
const StatusProbe = React.memo(function StatusProbe() {
  status.renders += 1;
  status.values = {
    streaming: useStreamingNodeIds(),
    waits: usePendingWaits(),
    outcomes: useTurnOutcomes(),
    deleted: useDeletedNodeIds(),
    candidates: useUnreadCandidates(),
    live1: useLiveNodeIds('ws-1'),
    live2: useLiveNodeIds('ws-2'),
    panes: usePaneStatuses(PANE_IDS),
    subagents: usePendingSubagentWorkspaceIds(),
  };
  return null;
});

/** The sidebar's unread and status readers, over the store's projects and focus. */
const derived: { values: { total: number; projects: Project[]; focus: string | null } | null } = { values: null };
const derivedRows = new Map<string, { unread: boolean; statuses: Record<string, string> }>();
function WorkspaceProbe({ project }: { project: Project }) {
  const { focusedNodeId } = useChatProjects();
  const statuses = useProjectNodeStatuses(project.chatIds);
  const select = React.useCallback(
    (nodes: Nodes, candidates: ReadonlySet<string> | null) => workspaceHasUnreadAmong(project, nodes, focusedNodeId, candidates, cachedBranchChildrenOf(project.edges)),
    [project, focusedNodeId],
  );
  const unread = useUnreadSelector(select);
  derivedRows.set(project.id, { unread, statuses });
  return null;
}
function UnreadProbe() {
  const { projects, focusedNodeId } = useChatProjects();
  const select = React.useCallback(
    (nodes: Nodes, candidates: ReadonlySet<string> | null) => countUnread(projects, nodes, focusedNodeId, candidates),
    [projects, focusedNodeId],
  );
  const total = useUnreadSelector(select);
  derived.values = { total, projects, focus: focusedNodeId };
  return <>{projects.map((project) => <WorkspaceProbe key={project.id} project={project} />)}</>;
}

function mount() {
  return render(
    <PrefsProvider>
      <ChatProvider>
        <Controller />
        <StatusProbe />
        <UnreadProbe />
      </ChatProvider>
    </PrefsProvider>,
  );
}

const sorted = (ids: Iterable<string>) => [...ids].sort();

function expectProbesMatchStore(where: string) {
  const nodes = control.nodes();
  const values = status.values;
  expect(sorted(values.streaming as Set<string>), `${where}: streaming`).toEqual(sorted(selectStreamingNodeIds(nodes)));
  expect(pendingWaitsEqual(values.waits as never, selectPendingWaits(nodes)), `${where}: waits`).toBe(true);
  expect(turnOutcomesEqual(values.outcomes as never, selectTurnOutcomes(nodes)), `${where}: outcomes`).toBe(true);
  expect(sorted(values.deleted as Set<string>), `${where}: deleted`).toEqual(sorted(selectDeletedNodeIds(nodes)));
  expect(sorted(values.live1 as Set<string>), `${where}: live ws-1`).toEqual(sorted(selectLiveNodeIds(nodes, 'ws-1')));
  expect(sorted(values.live2 as Set<string>), `${where}: live ws-2`).toEqual(sorted(selectLiveNodeIds(nodes, 'ws-2')));
  expect(values.panes, `${where}: panes`).toEqual(PANE_IDS.map((id) => paneStatusOf(nodes[id])));
  expect(values.subagents, `${where}: subagents`).toEqual(selectPendingSubagentWorkspaceIds(nodes));

  const { projects, focus, total } = derived.values!;
  expect(total, `${where}: unread total`).toBe(selectUnreadTotal(projects, nodes, focus));
  for (const project of projects) {
    const row = derivedRows.get(project.id)!;
    expect(row.unread, `${where}: ${project.id} unread`).toBe(workspaceHasUnread(project, nodes, focus));
    expect(nodeStatusesEqual(row.statuses as never, selectProjectNodeStatuses(project.chatIds, nodes)), `${where}: ${project.id} statuses`).toBe(true);
  }
  expect(values.candidates, `${where}: index present`).not.toBeNull();
}

async function hydrated() {
  const view = mount();
  await waitFor(() => expect(control.store?.projects.map((project) => project.id)).toEqual(['ws-1', 'ws-2']));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  return view;
}

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
/** Dispatch and let the frame pass: streamed actions (HIGH_FREQ_ACTIONS) commit once per animation frame. */
const dispatch = (action: ChatAction) => act(async () => {
  control.actions!.dispatch(action);
  await nextFrame();
});

describe('node status index in ChatProvider', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    status.renders = 0;
    derivedRows.clear();
  });

  it('matches the whole-map scans through hydration and a scripted session', async () => {
    const view = await hydrated();
    expectProbesMatchStore('hydrated');

    await dispatch({ type: 'user-send', nodeId: 'n1', userText: 'go', assistantId: 'n1-a1' });
    expectProbesMatchStore('send');
    await dispatch({ type: 'chunk', nodeId: 'n1', assistantId: 'n1-a1', text: 'partial' });
    await dispatch({ type: 'user-input-request', nodeId: 'n1', userInput: { requestId: 7, questions: [{ question: 'Which?', options: [], multiSelect: false } as never], answers: [] } });
    expectProbesMatchStore('ask');
    expect((status.values.waits as unknown[]).length).toBe(1);
    await dispatch({ type: 'user-input-resolved', nodeId: 'n1', requestId: 7, answers: [], outcome: 'answered' });
    // The dispatch noted the answer for Today, which drops the conversation's row in this commit.
    expect(waitEndedHere({ subtype: 'michi_waiting', facts: { wait: 'question', nodeId: 'n1', waitingSince: 0 } }, control.nodes())).toBe(true);
    await dispatch({ type: 'subagent-list-update', nodeId: 'n1', subagents: [{ sessionId: 'sa', status: 'working', background: true, name: 'helper' } as never] });
    expectProbesMatchStore('subagent');
    expect(status.values.subagents).toEqual(['ws-1']);
    await dispatch({ type: 'done', nodeId: 'n1', assistantId: 'n1-a1', turnId: 'turn-1', completion: { completionSeq: 3, seenCompletionSeq: 0 } });
    expectProbesMatchStore('done unread');
    expect(derived.values!.total).toBe(1);

    await dispatch({ type: 'user-send', nodeId: 'n2', userText: 'branch', assistantId: 'n2-a1' });
    await dispatch({ type: 'error', nodeId: 'n2', assistantId: 'n2-a1', message: 'boom', errorKind: 'runtime_restarted', turnId: 'turn-2' });
    expectProbesMatchStore('error');

    act(() => { control.store!.setFocusedNodeId('n1'); });
    expectProbesMatchStore('focus');
    expect(derived.values!.total).toBe(0);
    act(() => { control.store!.setFocusedNodeId(null); });

    act(() => { control.store!.deleteNode('n2'); });
    expectProbesMatchStore('delete branch');
    expect(sorted(status.values.deleted as Set<string>)).toEqual(['n2']);
    act(() => { control.store!.restoreLastDeletion(); });
    expectProbesMatchStore('restore');

    act(() => { control.store!.deleteTree('t2'); });
    expectProbesMatchStore('delete thread');

    act(() => { control.actions!.markAllRead(); });
    expectProbesMatchStore('read all');
    expect(derived.values!.total).toBe(0);

    await act(async () => { await control.store!.moveTreeToWorkspace('t1', 'ws-2'); });
    expectProbesMatchStore('move');

    let child = '';
    await act(async () => { child = await control.store!.createBlankChild('n9'); });
    expectProbesMatchStore('create');
    await dispatch({ type: 'user-send', nodeId: child, userText: 'hi', assistantId: `${child}-a1` });
    await dispatch({ type: 'done', nodeId: child, assistantId: `${child}-a1`, completion: { completionSeq: 1, seenCompletionSeq: 0 } });
    expectProbesMatchStore('new branch unread');
    view.unmount();
  });

  it('matches the whole-map scans after every step of seeded random sessions', async () => {
    for (const seed of [11, 23, 37]) {
      let s = seed;
      const rand = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
      const view = await hydrated();
      const created: string[] = [];
      for (let step = 0; step < 45; step += 1) {
        const ids = Object.keys(control.nodes());
        const id = ids[Math.floor(rand() * ids.length)];
        const node = control.nodes()[id];
        const assistantId = node?.messages.findLast((m) => m.role === 'assistant')?.id ?? `${id}-a0`;
        const roll = Math.floor(rand() * 14);
        const where = `seed ${seed} step ${step} (${roll} on ${id})`;
        switch (roll) {
          case 0: await dispatch({ type: 'user-send', nodeId: id, userText: 'q', assistantId: `${id}-a${step}` }); break;
          case 1: await dispatch({ type: 'chunk', nodeId: id, assistantId, text: 'x' }); break;
          case 2: await dispatch({ type: 'done', nodeId: id, assistantId, completion: { completionSeq: step + 1, seenCompletionSeq: rand() < 0.5 ? step + 1 : 0 } }); break;
          case 3: await dispatch({ type: 'error', nodeId: id, assistantId, message: 'boom', errorKind: rand() < 0.5 ? 'runtime_restarted' : undefined, turnId: `turn-${step}` }); break;
          case 4: await dispatch({ type: 'user-input-request', nodeId: id, userInput: { requestId: step, questions: [{ question: 'Why?', options: [], multiSelect: false } as never], answers: [] } }); break;
          case 5: await dispatch({ type: 'user-input-resolved', nodeId: id, answers: [], outcome: 'skipped' }); break;
          case 6: await dispatch({ type: 'node-viewed', nodeId: id, viewedAt: Date.now(), seen: true }); break;
          case 7: act(() => { control.store!.deleteNode(id); }); break;
          case 8: act(() => { control.store!.restoreLastDeletion(); }); break;
          case 9: act(() => { control.actions!.markAllRead(); }); break;
          case 10: act(() => { control.store!.setFocusedNodeId(rand() < 0.7 ? id : null); }); break;
          case 11: {
            if (created.length > 3) break;
            let child = '';
            await act(async () => { child = await control.store!.createBlankChild(id); });
            if (child) created.push(child);
            break;
          }
          case 12: await dispatch({ type: 'subagent-list-update', nodeId: id, subagents: [{ sessionId: 's', status: rand() < 0.5 ? 'working' : 'completed', background: true } as never] }); break;
          default: await dispatch({ type: 'set-title', nodeId: id, title: `t${step}` }); break;
        }
        expectProbesMatchStore(where);
      }
      view.unmount();
    }
  });

  it('keeps the status probe still while a reply streams', async () => {
    const view = await hydrated();
    await dispatch({ type: 'user-send', nodeId: 'n1', userText: 'go', assistantId: 'n1-a1' });
    const before = status.renders;
    const streaming = status.values.streaming;
    const replying = control.nodes().n1;
    for (let i = 0; i < 20; i += 1) {
      await dispatch({ type: 'chunk', nodeId: 'n1', assistantId: 'n1-a1', text: `${i} ` });
      await dispatch({ type: 'tool-call', nodeId: 'n1', assistantId: 'n1-a1', tool: { id: `tool-${i}`, title: 'Read', status: 'in_progress' } });
    }
    expect(control.nodes().n1).not.toBe(replying);
    expect(status.renders).toBe(before);
    expect(status.values.streaming).toBe(streaming);

    await dispatch({ type: 'done', nodeId: 'n1', assistantId: 'n1-a1' });
    expect(status.renders).toBe(before + 1);
    expect(sorted(status.values.streaming as Set<string>)).toEqual([]);
    view.unmount();
  });
});
