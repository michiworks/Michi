import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { AgentRunInvocationMode, AgentRunStatus, AgentRunWaitingReason, type AgentRunDtoV1, type WorkflowRunDtoV1 } from 'michi-shared';
import { ChatNodeStoreContext } from './chatStore';
import { resetPendingSightingsForTest } from './backgroundWork';
import type { ChatNodeState, SubagentInfo } from './chatTypes';
import {
  WorkflowDomainProvider, useBackgroundSubagentLiveness, useOptionalWorkflowDomain,
  type BackgroundSubagentLiveness, type WorkflowDomainApi,
} from './workflowDomain';
import { nodesWithRunningSubagents, useHoldBackgroundSubagentFeeds, useRunningWorkNodeIds } from './runningWork';
import { AgentDomainProvider, useOptionalAgentDomain, type AgentDomainApi } from './agentDomain';
import { locatedAgentResource } from './agentIdentity';
import { useWaitingOnYouNodeIds } from './attention/waitingNodes';
import { backendEntityId } from '../config/backendIdentity';
import { openRunningWorkFeed, resetRunningWorkStore } from './runningWorkStore';

function subagent(patch: Partial<SubagentInfo> & { sessionId: string }): SubagentInfo {
  return { sessionName: '', agentName: '', initialQuery: '', status: 'working', group: '', dependsOn: [], ...patch };
}

/** An idle conversation whose last turn left `roster` behind. */
function chat(nodeId: string, roster: SubagentInfo[], projectId = 'ws', text = ''): ChatNodeState {
  return {
    nodeId, kind: 'chat', chatId: null, projectId, followUps: [], status: 'idle',
    messages: [{ id: `${nodeId}-a1`, role: 'assistant', text, toolCalls: [], subagents: roster }],
  } as ChatNodeState;
}

const inBackground = (sessionId: string) => subagent({ sessionId, status: 'terminated', background: true, startedAt: 1_000 });

function run(patch: Partial<WorkflowRunDtoV1> = {}): WorkflowRunDtoV1 {
  return {
    version: 1, id: 'wfr_1', runtime: 'kiro', nativeId: 'wf', workspaceId: 'ws', nodeId: 'n3', parentToolCallId: null,
    name: 'probe', status: 'running', nodes: [], log: [], actions: ['stop'], startedAt: 1, updatedAt: 1, revision: 1,
    ...patch,
  };
}

/** A nodes store the test drives directly, like ChatProvider's commits. */
function nodeStore(initial: Record<string, ChatNodeState>) {
  let nodes = initial;
  const listeners = new Set<() => void>();
  const nodeListeners = new Map<string, Set<() => void>>();
  /** How many node subscriptions are open now. */
  let nodeSubscriptions = 0;
  const value = {
    getNode: (id: string) => nodes[id],
    getNodes: () => nodes, getSettledNodes: () => nodes,
    subscribeNode: (id: string, listener: () => void) => {
      let set = nodeListeners.get(id);
      if (!set) nodeListeners.set(id, set = new Set());
      set.add(listener);
      nodeSubscriptions += 1;
      return () => { if (set!.delete(listener)) nodeSubscriptions -= 1; };
    },
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getStructureVersion: () => 0,
    subscribeStructure: () => () => {},
  };
  return {
    value,
    nodeSubscriptions: () => nodeSubscriptions,
    patch(next: Record<string, ChatNodeState>) {
      nodes = { ...nodes, ...next };
      for (const id of Object.keys(next)) for (const listener of [...(nodeListeners.get(id) ?? [])]) listener();
      for (const listener of listeners) listener();
    },
  };
}

function feedApi() {
  const handlers = new Map<string, Parameters<WorkflowDomainApi['subscribe']>[1]>();
  const unsubscribed: string[] = [];
  const api: WorkflowDomainApi = {
    get: vi.fn(), act: vi.fn(), answer: vi.fn(),
    subscribe: vi.fn((workspaceId: string, options) => {
      handlers.set(workspaceId, options);
      return () => { unsubscribed.push(workspaceId); };
    }),
  };
  return { api, handlers, unsubscribed };
}

beforeEach(() => {
  resetPendingSightingsForTest();
  resetRunningWorkStore();
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
});
afterEach(() => {
  vi.useRealTimers();
  resetPendingSightingsForTest();
  resetRunningWorkStore();
});

describe('useRunningWorkNodeIds', () => {
  it('lists conversations whose background agents or workflow runs outlive their turn', () => {
    const store = nodeStore({ n1: chat('n1', [inBackground('bg1')]), n2: chat('n2', [inBackground('bg2')]), n3: chat('n3', []) });
    const { api, handlers } = feedApi();
    let ids: ReadonlySet<string> = new Set();
    let renders = 0;
    let domain: ReturnType<typeof useOptionalWorkflowDomain> = null;
    function Probe() {
      renders += 1;
      domain = useOptionalWorkflowDomain();
      ids = useRunningWorkNodeIds();
      return null;
    }
    render(
      <ChatNodeStoreContext.Provider value={store.value}>
        <WorkflowDomainProvider api={api}><Probe /></WorkflowDomainProvider>
      </ChatNodeStoreContext.Provider>,
    );
    // Liveness unknown: the rosters say both still run.
    expect([...ids].sort()).toEqual(['n1', 'n2']);

    // Unrelated commits (a reply streaming elsewhere) leave the set alone.
    const before = renders;
    const kept = ids;
    act(() => store.patch({ n3: chat('n3', [], 'ws', 'Hel') }));
    act(() => store.patch({ n3: chat('n3', [], 'ws', 'Hello') }));
    expect(renders).toBe(before);
    expect(ids).toBe(kept);

    act(() => { domain!.subscribeWorkspace('ws'); });
    // n1's agent ran in a process that ended; n2's still runs.
    act(() => handlers.get('ws')!.onBackgroundSubagents?.({ snapshot: true, nodes: { n2: ['bg2'] } }));
    expect([...ids]).toEqual(['n2']);

    act(() => handlers.get('ws')!.onRun(run()));
    expect([...ids].sort()).toEqual(['n2', 'n3']);

    // n2's outcome lands; n3's run completes.
    act(() => store.patch({ n2: chat('n2', [{ ...inBackground('bg2'), outcome: 'completed' }]) }));
    act(() => handlers.get('ws')!.onRun(run({ revision: 2, status: 'completed', actions: [] })));
    expect(ids.size).toBe(0);
  });

  it("lists the chats whose own Agent Runs have not ended, and marks the ones a Run waits on you for", () => {
    const store = nodeStore({});
    const { api } = feedApi();
    const agentApi: AgentDomainApi = {
      listRuns: vi.fn(async () => []), getDetail: vi.fn(), getEvents: vi.fn(), cancelRun: vi.fn(),
      subscribe: vi.fn(() => () => {}),
    };
    const agentRun = (backend: string, patch: Partial<AgentRunDtoV1>) => locatedAgentResource(backend, {
      id: 'r', workspaceId: 'ws', parentRunId: null, parentNodeId: null, status: AgentRunStatus.Running, waitingReason: null,
      latestEventSeq: 0, ...patch,
    } as AgentRunDtoV1);
    let running: ReadonlySet<string> = new Set();
    let waiting: ReadonlySet<string> = new Set();
    let agents: ReturnType<typeof useOptionalAgentDomain> = null;
    function Probe() {
      agents = useOptionalAgentDomain();
      running = useRunningWorkNodeIds();
      waiting = useWaitingOnYouNodeIds();
      return null;
    }
    render(
      <ChatNodeStoreContext.Provider value={store.value}>
        <AgentDomainProvider api={agentApi}>
          <WorkflowDomainProvider api={api}><Probe /></WorkflowDomainProvider>
        </AgentDomainProvider>
      </ChatNodeStoreContext.Provider>,
    );
    const upsert = (...resources: ReturnType<typeof agentRun>[]) => act(() => agents!.dispatch({ type: 'upsert-runs', resources }));
    upsert(
      agentRun('local', { id: 'r1', parentNodeId: 'n1' }),
      agentRun('local', { id: 'r2', parentNodeId: 'n2', status: AgentRunStatus.Waiting, waitingReason: AgentRunWaitingReason.UserInput }),
      agentRun('local', { id: 'r3', parentNodeId: 'n3', status: AgentRunStatus.Completed }),
      agentRun('local', { id: 'r4', parentNodeId: 'n4', parentRunId: 'r1' }),
      agentRun('local', { id: 'r5', parentNodeId: 'n5', invocationMode: AgentRunInvocationMode.Delegated, status: AgentRunStatus.Waiting, waitingReason: AgentRunWaitingReason.Permission }),
      agentRun('remote-a', { id: 'r6', parentNodeId: 'n6' }),
    );
    const remote = backendEntityId('remote-a', 'n6');
    expect([...running].sort()).toEqual(['n1', 'n2', 'n5', remote].sort());
    expect([...waiting]).toEqual(['n2']);

    // Progress that changes no chat's state leaves both sets alone.
    const [keptRunning, keptWaiting] = [running, waiting];
    upsert(agentRun('local', { id: 'r1', parentNodeId: 'n1', latestEventSeq: 3 }));
    expect(running).toBe(keptRunning);
    expect(waiting).toBe(keptWaiting);

    upsert(
      agentRun('local', { id: 'r1', parentNodeId: 'n1', status: AgentRunStatus.Completed, latestEventSeq: 4 }),
      agentRun('local', { id: 'r2', parentNodeId: 'n2', latestEventSeq: 1 }),
    );
    expect([...running].sort()).toEqual(['n2', 'n5', remote].sort());
    expect(waiting.size).toBe(0);
  });

  it('marks the chat whose workflow waits on an approval, until it is answered', () => {
    const { api, handlers } = feedApi();
    let waiting: ReadonlySet<string> = new Set();
    let domain: ReturnType<typeof useOptionalWorkflowDomain> = null;
    function Probe() {
      domain = useOptionalWorkflowDomain();
      waiting = useWaitingOnYouNodeIds();
      return null;
    }
    render(
      <ChatNodeStoreContext.Provider value={nodeStore({}).value}>
        <WorkflowDomainProvider api={api}><Probe /></WorkflowDomainProvider>
      </ChatNodeStoreContext.Provider>,
    );
    act(() => { domain!.subscribeWorkspace('ws'); });
    act(() => handlers.get('ws')!.onRun(run()));
    expect(waiting.size).toBe(0);
    const approval = { id: 'ap', title: 'Run npm test', requestedAt: 1, options: [] };
    act(() => handlers.get('ws')!.onRun(run({ revision: 2, approvals: [approval] })));
    expect([...waiting]).toEqual([run().nodeId]);
    act(() => handlers.get('ws')!.onRun(run({ revision: 3, approvals: [] })));
    expect(waiting.size).toBe(0);
  });

  it('leaves out deleted conversations', () => {
    const store = nodeStore({ n1: { ...chat('n1', [inBackground('bg1')]), deletedAt: 5 } as ChatNodeState });
    const { api } = feedApi();
    let ids: ReadonlySet<string> = new Set(['unset']);
    function Probe() {
      ids = useRunningWorkNodeIds();
      return null;
    }
    render(
      <ChatNodeStoreContext.Provider value={store.value}>
        <WorkflowDomainProvider api={api}><Probe /></WorkflowDomainProvider>
      </ChatNodeStoreContext.Provider>,
    );
    expect(ids.size).toBe(0);
  });

  it('gives every caller the same liveness lookup, so they share one walk of the nodes', () => {
    const store = nodeStore({ n1: chat('n1', [inBackground('bg1')]) });
    const { api, handlers } = feedApi();
    const seen: BackgroundSubagentLiveness[] = [];
    let domain: ReturnType<typeof useOptionalWorkflowDomain> = null;
    function Probe() {
      domain = useOptionalWorkflowDomain();
      seen.push(useBackgroundSubagentLiveness());
      return null;
    }
    render(
      <ChatNodeStoreContext.Provider value={store.value}>
        <WorkflowDomainProvider api={api}><Probe /><Probe /></WorkflowDomainProvider>
      </ChatNodeStoreContext.Provider>,
    );
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(new Set(seen).size).toBe(1);

    act(() => { domain!.subscribeWorkspace('ws'); });
    const before = seen[0];
    seen.length = 0;
    // A feed's liveness changes: both get the same new lookup.
    act(() => handlers.get('ws')!.onBackgroundSubagents?.({ snapshot: true, nodes: { n1: ['bg1'] } }));
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(new Set(seen).size).toBe(1);
    expect(seen[0]).not.toBe(before);
  });
});

describe('useRunningWorkNodeIds with the backend\'s running-work list', () => {
  const snapshot = (nodeIds: string[], seq = 0) => JSON.stringify({
    protocol: 'v1', epoch: 'e1', seq, type: 'snapshot',
    entries: nodeIds.map((nodeId) => ({ nodeId, workspaceId: 'ws', subagents: 1, workflows: 0 })),
  });

  function mount(initial: Record<string, ChatNodeState>) {
    const store = nodeStore(initial);
    const { api, handlers } = feedApi();
    const seen = { ids: new Set<string>() as ReadonlySet<string>, renders: 0, domain: null as ReturnType<typeof useOptionalWorkflowDomain> };
    function Probe() {
      seen.renders += 1;
      seen.domain = useOptionalWorkflowDomain();
      seen.ids = useRunningWorkNodeIds();
      return null;
    }
    render(
      <ChatNodeStoreContext.Provider value={store.value}>
        <WorkflowDomainProvider api={api}><Probe /></WorkflowDomainProvider>
      </ChatNodeStoreContext.Provider>,
    );
    return { store, handlers, seen };
  }

  it('answers from the list, with the open runs this window knows, once the backend sent it; rosters no longer count', () => {
    const { store, handlers, seen } = mount({ n1: chat('n1', [inBackground('bg1')]), n2: chat('n2', []) });
    expect([...seen.ids]).toEqual(['n1']);

    const feed = openRunningWorkFeed('local');
    act(() => { feed.frame('running_work', snapshot(['n2'])); });
    expect([...seen.ids]).toEqual(['n2']);

    act(() => { seen.domain!.subscribeWorkspace('ws'); });
    act(() => handlers.get('ws')!.onRun(run()));
    expect([...seen.ids].sort()).toEqual(['n2', 'n3']);

    // A roster that says an agent still runs changes nothing: the backend decides.
    const before = seen.renders;
    const kept = seen.ids;
    act(() => store.patch({ n4: chat('n4', [inBackground('bg4')]) }));
    expect(seen.ids).toBe(kept);
    expect(seen.renders).toBe(before);
  });

  it('keeps the same set while its members stay the same', () => {
    const { handlers, seen } = mount({ n3: chat('n3', []) });
    const feed = openRunningWorkFeed('local');
    act(() => { feed.frame('running_work', snapshot(['n3'])); });
    const kept = seen.ids;
    act(() => { seen.domain!.subscribeWorkspace('ws'); });
    act(() => handlers.get('ws')!.onRun(run()));
    expect(seen.ids).toBe(kept);
    act(() => { feed.frame('running_work', JSON.stringify({ protocol: 'v1', epoch: 'e1', seq: 1, type: 'upsert', entry: { nodeId: 'n3', workspaceId: 'ws', subagents: 0, workflows: 1 } })); });
    expect(seen.ids).toBe(kept);
  });

  it('adds the chats whose own Agent Runs have not ended, which no backend list has', () => {
    const store = nodeStore({ n3: chat('n3', [{ ...inBackground('bg3'), outcome: 'completed' }]) });
    const { api } = feedApi();
    const agentApi: AgentDomainApi = {
      listRuns: vi.fn(async () => []), getDetail: vi.fn(), getEvents: vi.fn(), cancelRun: vi.fn(),
      subscribe: vi.fn(() => () => {}),
    };
    const agentRun = (patch: Partial<AgentRunDtoV1>) => locatedAgentResource('local', {
      id: 'r', workspaceId: 'ws', parentRunId: null, parentNodeId: null, status: AgentRunStatus.Running, waitingReason: null,
      latestEventSeq: 0, ...patch,
    } as AgentRunDtoV1);
    let ids: ReadonlySet<string> = new Set();
    let agents: ReturnType<typeof useOptionalAgentDomain> = null;
    function Probe() {
      agents = useOptionalAgentDomain();
      ids = useRunningWorkNodeIds();
      return null;
    }
    render(
      <ChatNodeStoreContext.Provider value={store.value}>
        <AgentDomainProvider api={agentApi}>
          <WorkflowDomainProvider api={api}><Probe /></WorkflowDomainProvider>
        </AgentDomainProvider>
      </ChatNodeStoreContext.Provider>,
    );
    const feed = openRunningWorkFeed('local');
    act(() => { feed.frame('running_work', snapshot(['n2', 'n3'])); });
    // n3 is listed for its subagents alone, and its copy has their outcome.
    expect([...ids]).toEqual(['n2']);

    const upsert = (...resources: ReturnType<typeof agentRun>[]) => act(() => agents!.dispatch({ type: 'upsert-runs', resources }));
    upsert(agentRun({ id: 'r1', parentNodeId: 'n1' }), agentRun({ id: 'r3', parentNodeId: 'n3' }));
    expect([...ids].sort(), 'an unfinished Agent Run keeps its chat listed, also one whose subagents ended').toEqual(['n1', 'n2', 'n3']);

    upsert(
      agentRun({ id: 'r1', parentNodeId: 'n1', status: AgentRunStatus.Completed, latestEventSeq: 1 }),
      agentRun({ id: 'r3', parentNodeId: 'n3', status: AgentRunStatus.Completed, latestEventSeq: 1 }),
    );
    expect([...ids]).toEqual(['n2']);
  });

  it('drops a conversation listed for its subagents alone once its own copy has their outcome, and nothing else', () => {
    const entry = (nodeId: string, workflows = 0) => ({ nodeId, workspaceId: 'ws', subagents: workflows ? 0 : 1, workflows });
    const { store, seen } = mount({
      n1: chat('n1', [inBackground('bg1')]),
      n2: chat('n2', [inBackground('bg2')]),
      n3: chat('n3', [{ ...inBackground('bg3'), outcome: 'completed' }]),
      // History not loaded: its copy has seen no agent, so it says nothing.
      n4: chat('n4', []),
    });
    const feed = openRunningWorkFeed('local');
    act(() => {
      feed.frame('running_work', JSON.stringify({
        protocol: 'v1', epoch: 'e1', seq: 0, type: 'snapshot', entries: [entry('n1'), entry('n2'), entry('n3', 1), entry('n4')],
      }));
    });
    expect([...seen.ids].sort(), 'a run keeps n3 listed whatever its roster says').toEqual(['n1', 'n2', 'n3', 'n4']);
    expect(store.nodeSubscriptions(), 'only the subagent-only listed conversations are watched').toBe(3);

    // n1's outcome lands on the chat stream; the backend still lists it for its removal grace.
    act(() => store.patch({ n1: chat('n1', [{ ...inBackground('bg1'), outcome: 'completed' }]) }));
    expect([...seen.ids].sort()).toEqual(['n2', 'n3', 'n4']);
    const kept = seen.ids;
    act(() => store.patch({ n2: chat('n2', [inBackground('bg2')], 'ws', 'still going') }));
    expect(seen.ids).toBe(kept);

    // The grace ends: the backend removes it, and nothing changes.
    act(() => { feed.frame('running_work', JSON.stringify({ protocol: 'v1', epoch: 'e1', seq: 1, type: 'remove', nodeId: 'n1' })); });
    expect(seen.ids).toBe(kept);
    // A settled copy of a conversation the backend does not list adds nothing.
    act(() => store.patch({ n5: chat('n5', [{ ...inBackground('bg5'), outcome: 'completed' }]) }));
    expect(seen.ids).toBe(kept);
  });

  it('works the set out itself again when a connection keeps no list', () => {
    const { seen } = mount({ n1: chat('n1', [inBackground('bg1')]) });
    const feed = openRunningWorkFeed('local');
    act(() => { feed.frame('running_work', snapshot([])); });
    expect(seen.ids.size).toBe(0);
    // The backend was replaced by an older build: its feed opens with another frame.
    const older = openRunningWorkFeed('local');
    act(() => { older.frame('session_state', '{}'); });
    expect([...seen.ids]).toEqual(['n1']);
  });
});

describe('nodesWithRunningSubagents', () => {
  it('looks liveness up only for conversations that spawned a subagent, once per nodes map', () => {
    const nodes = { n1: chat('n1', [inBackground('bg1')]), n2: chat('n2', []), n3: chat('n3', [inBackground('bg3')]) };
    const liveness = vi.fn<BackgroundSubagentLiveness>((_, nodeId) => new Set(nodeId === 'n1' ? ['bg1'] : []));
    const ids = nodesWithRunningSubagents(nodes, liveness);
    // n3's agent is missing from its live set: its process ended.
    expect(ids).toEqual(['n1']);
    expect(liveness.mock.calls.map(([, nodeId]) => nodeId).sort()).toEqual(['n1', 'n3']);

    expect(nodesWithRunningSubagents(nodes, liveness)).toBe(ids);
    expect(liveness).toHaveBeenCalledTimes(2);
    // A new nodes map (any commit) or new liveness works it out again.
    expect(nodesWithRunningSubagents({ ...nodes }, liveness)).toEqual(['n1']);
    expect(liveness).toHaveBeenCalledTimes(4);
  });
});

describe('useHoldBackgroundSubagentFeeds', () => {
  it('keeps a pending workspace held while every connection sends its running-work list', () => {
    const store = nodeStore({ n1: chat('n1', [inBackground('bg1')], 'ws-a') });
    const { api, handlers, unsubscribed } = feedApi();
    const feed = openRunningWorkFeed('local');
    feed.frame('running_work', JSON.stringify({ protocol: 'v1', epoch: 'e1', seq: 0, type: 'snapshot', entries: [] }));
    function Probe() {
      useHoldBackgroundSubagentFeeds();
      return null;
    }
    render(
      <ChatNodeStoreContext.Provider value={store.value}>
        <WorkflowDomainProvider api={api}><Probe /></WorkflowDomainProvider>
      </ChatNodeStoreContext.Provider>,
    );
    // Pane badges and transcript lines still read its liveness, and the ends
    // of its agents reach only its workspace's feed.
    expect([...handlers.keys()]).toEqual(['ws-a']);
    act(() => store.patch({ n2: chat('n2', [inBackground('bg2')], 'ws-b') }));
    act(() => { feed.frame('running_work', JSON.stringify({ protocol: 'v1', epoch: 'e1', seq: 1, type: 'upsert', entry: { nodeId: 'n2', workspaceId: 'ws-b', subagents: 1, workflows: 0 } })); });
    expect([...handlers.keys()].sort()).toEqual(['ws-a', 'ws-b']);
    expect(unsubscribed).toEqual([]);
  });

  it('keeps the feed of each workspace with a pending background agent live until none is pending', () => {
    const store = nodeStore({
      n1: chat('n1', [inBackground('bg1')], 'ws-a'),
      n2: chat('n2', [subagent({ sessionId: 'fg', status: 'terminated', outcome: 'completed' })], 'ws-b'),
    });
    const { api, handlers, unsubscribed } = feedApi();
    function Probe() {
      useHoldBackgroundSubagentFeeds();
      return null;
    }
    const view = render(
      <ChatNodeStoreContext.Provider value={store.value}>
        <WorkflowDomainProvider api={api}><Probe /></WorkflowDomainProvider>
      </ChatNodeStoreContext.Provider>,
    );
    expect([...handlers.keys()]).toEqual(['ws-a']);

    // The feed says no process tracks it: still pending by its roster, so the
    // feed that said so stays live rather than dropping its answer.
    act(() => handlers.get('ws-a')!.onBackgroundSubagents?.({ snapshot: true, nodes: {} }));
    act(() => store.patch({ n3: chat('n3', [inBackground('bg3')], 'ws-b') }));
    expect([...handlers.keys()]).toEqual(['ws-a', 'ws-b']);
    expect(unsubscribed).toEqual([]);
    expect(api.subscribe).toHaveBeenCalledTimes(2);

    act(() => store.patch({ n1: chat('n1', [{ ...inBackground('bg1'), outcome: 'completed' }], 'ws-a') }));
    expect(unsubscribed).toEqual(['ws-a']);

    view.unmount();
    expect(unsubscribed).toEqual(['ws-a', 'ws-b']);
  });
});
