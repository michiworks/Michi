import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { AgentRunInvocationMode, AgentRunStatus, type AgentRunDtoV1, type RunSummaryV1, type WorkflowRunDtoV1 } from 'michi-shared';
import { ChatNodeStoreContext } from '../../../state/chatStore';
import type { ChatMessage, ChatNodeState } from '../../../state/chatTypes';
import { AgentDomainProvider, useOptionalAgentDomain, type AgentDomainApi, type AgentDomainContextValue } from '../../../state/agentDomain';
import { RunsDomainProvider, type RunsDomainApi } from '../../../state/runsDomain';
import { WorkflowDomainProvider, type WorkflowDomainApi } from '../../../state/workflowDomain';
import type { RunsFeedHandlers } from '../../../services/api/runs';
import { SseHttpError } from '../../../services/api/sseParser';
import BackgroundWorkDrawer from './BackgroundWorkDrawer';
import type { OpenBackgroundWorkDetail } from './backgroundWorkEvents';
import { COMPARE_RUN_ID, startedCompareRun } from '../multiModel/compareRunTestData';

/**
 * The Background work drawer with the unified Run tree: a Compare's card
 * lists the Runs started under it (through its branch chats too), and an
 * Agent Run listed there is not listed again on its own.
 */

const project = vi.hoisted(() => ({
  current: {
    id: 'ws', name: 'WS', chatIds: ['caller', 'n-t1', 'n-t2'], createdAt: 0, activeTreeId: 'tree',
    trees: [{ id: 'tree', rootNodeId: 'caller', name: 'Thread', createdAt: 0 }],
    edges: [{ source: 'caller', target: 'n-t1' }, { source: 'caller', target: 'n-t2' }],
  },
}));

vi.mock('../../../state/chatStore', async () => {
  const actual = await vi.importActual<typeof import('../../../state/chatStore')>('../../../state/chatStore');
  return { ...actual, useChatProjects: () => ({ activeProject: project.current }), useOptionalChatActions: () => null, useOptionalChatProjects: () => null };
});

vi.mock('../../../services/api/multiModelRuns', async () => {
  const actual = await vi.importActual<typeof import('../../../services/api/multiModelRuns')>('../../../services/api/multiModelRuns');
  return { ...actual, fetchReadyModels: vi.fn(async () => ({ version: 1, runtimes: [] })) };
});

const assistant = (id: string, patch: Partial<ChatMessage> = {}): ChatMessage => ({ id, role: 'assistant', text: '', toolCalls: [], ...patch });
const user = (id: string): ChatMessage => ({ id, role: 'user', text: 'go', toolCalls: [] });
function chat(nodeId: string, messages: ChatMessage[]): ChatNodeState {
  return { nodeId, title: nodeId, kind: 'chat', chatId: null, projectId: 'ws', messages, followUps: [], status: 'idle', messagesLoaded: true } as ChatNodeState;
}

const nodes: Record<string, ChatNodeState> = {
  caller: chat('caller', [user('u1'), assistant('a1', { toolCalls: [{ id: 'toolu_1', title: 'Compare', status: 'completed' }] })]),
  'n-t1': chat('n-t1', [user('u-t1'), assistant('m-t1')]),
  'n-t2': chat('n-t2', [user('u-t2'), assistant('m-t2')]),
};

function nodeStore() {
  return {
    getNode: (id: string) => nodes[id],
    getNodes: () => nodes,
    subscribeNode: () => () => {},
    subscribe: () => () => {},
    getStructureVersion: () => 0,
    subscribeStructure: () => () => {},
  };
}

/** The Agent Run the Codex branch (n-t1) started, as the agent domain has it. */
function agentRun(patch: Partial<AgentRunDtoV1> = {}) {
  return { backendConnectionId: 'local', value: {
    version: 1, id: 'agent', workspaceId: 'ws', parentNodeId: 'n-t1', parentMessageId: 'm-t1', parentRunId: null, parentTurnId: null, parentToolCallId: null,
    invocationMode: AgentRunInvocationMode.Delegated, task: 'Check crash recovery in the extraction worker.', title: 'Crash recovery check',
    status: AgentRunStatus.Running, latestEventSeq: -1, createdAt: 10, startedAt: 10, completedAt: null, archivedAt: null, waitingReason: null,
    definitionId: null, activeAttemptId: null, resultBundle: null,
    effectiveDefinition: { name: 'reviewer', runtimeProfile: { runtimeId: 'codex' } }, executionEnvironment: { kind: 'shared_workspace' },
    ...patch,
  } as AgentRunDtoV1 };
}

function summary(id: string, patch: Partial<RunSummaryV1> = {}): RunSummaryV1 {
  return {
    version: 1, id, workspaceId: 'ws', executor: 'headless', skin: 'task', parentRunId: null, rootRunId: COMPARE_RUN_ID, nodeId: null,
    caller: { nodeId: 'caller', turnId: null, messageId: null, toolCallId: null }, title: null, runtime: 'codex',
    status: 'running', waitingReason: null, activeAttemptId: null, revision: 1, latestEventSeq: -1,
    createdAt: 1, startedAt: 1, updatedAt: 1, endedAt: null, ...patch,
  };
}

/** The Compare, its branch chats, the branch's Agent Run and its own child, and a Run the Compare started that only the runs feed knows. */
const tree = [
  summary(COMPARE_RUN_ID, { executor: 'script', skin: 'compare', title: 'Memory extraction timing' }),
  summary('b1', { parentRunId: COMPARE_RUN_ID, executor: 'thread', nodeId: 'n-t1', runtime: 'codex', createdAt: 2 }),
  summary('b2', { parentRunId: COMPARE_RUN_ID, executor: 'thread', nodeId: 'n-t2', runtime: 'kiro', status: 'failed', endedAt: 3, createdAt: 3 }),
  summary('agent', { parentRunId: 'b1', title: 'Crash recovery check', createdAt: 4, caller: { nodeId: 'n-t1', turnId: null, messageId: 'm-t1', toolCallId: null } }),
  summary('probe', { parentRunId: 'agent', title: 'Probe the worker', status: 'completed', endedAt: 6, createdAt: 5 }),
  summary('direct', { parentRunId: COMPARE_RUN_ID, title: null, runtime: 'pi', status: 'waiting', createdAt: 6 }),
];

function setup(request: OpenBackgroundWorkDetail, compare: WorkflowRunDtoV1 | null = startedCompareRun({ nodeId: 'caller' })) {
  const workflowApi: WorkflowDomainApi = {
    get: vi.fn(async () => compare!), act: vi.fn(), answer: vi.fn(),
    subscribe: vi.fn((_workspaceId, options) => { if (compare) options.onRun(compare); return () => {}; }),
  };
  const agentApi: AgentDomainApi = {
    subscribe: vi.fn(() => () => {}), listRuns: vi.fn(async () => []),
    getDetail: vi.fn(async () => ({ backendConnectionId: 'local', value: { run: agentRun().value, events: [], interactions: [], attempts: [], delegation: null } })),
    getEvents: vi.fn(async () => []), spawnRun: vi.fn(), sendInput: vi.fn(), cancelRun: vi.fn(),
  };
  const feeds: RunsFeedHandlers[] = [];
  const runsApi: RunsDomainApi = { subscribe: vi.fn((_workspaceId, handlers) => { feeds.push(handlers); return () => {}; }) };
  let agents: AgentDomainContextValue | null = null;
  function Capture() { agents = useOptionalAgentDomain(); return null; }
  const view = render(
    <ChatNodeStoreContext.Provider value={nodeStore()}>
      <AgentDomainProvider api={agentApi}>
        <RunsDomainProvider api={runsApi}>
          <WorkflowDomainProvider api={workflowApi}>
            <Capture />
            <BackgroundWorkDrawer open motion="instant" onClose={() => {}} request={request} requestSeq={1} />
          </WorkflowDomainProvider>
        </RunsDomainProvider>
      </AgentDomainProvider>
    </ChatNodeStoreContext.Provider>,
  );
  act(() => { agents!.dispatch({ type: 'upsert-runs', resources: [agentRun()] }); });
  return { ...view, feeds, runsApi, snapshot: (runs: RunSummaryV1[]) => act(() => feeds[0].onSnapshot(runs)) };
}

function chooseScope(name: 'This conversation' | 'Whole thread') {
  fireEvent.click(screen.getByRole('button', { name: /^Show background work for/ }));
  fireEvent.click(screen.getByRole('menuitemradio', { name }));
}

const nested = () => screen.queryAllByTestId('background-run-child').map((row) => [
  row.getAttribute('data-run-id'),
  row.getAttribute('data-depth'),
  within(row).getByTestId('background-run-child-name').textContent,
  within(row).getByTestId('background-run-child-status').textContent,
]);
const subagentIds = () => screen.queryAllByTestId('background-subagent-row').map((row) => row.getAttribute('data-subagent-id'));

beforeEach(() => { Element.prototype.scrollIntoView = vi.fn(); });
afterEach(() => { delete (Element.prototype as Partial<Element>).scrollIntoView; });

describe('BackgroundWorkDrawer with the Run tree', () => {
  it("nests the Runs a Compare's branches started under its card, by name and unified status, with their count", () => {
    const { runsApi, snapshot } = setup({ nodeId: 'caller' });
    expect(runsApi.subscribe).toHaveBeenCalledWith('ws', expect.anything());
    // Before the tree arrives, the card stands alone.
    expect(screen.queryByTestId('background-run-children')).toBeNull();
    snapshot(tree);
    const family = screen.getByTestId('background-run-family');
    const children = within(family).getByTestId('background-run-children');
    expect(within(family).getByTestId('background-workflow-row').getAttribute('data-run-key')).toBe(JSON.stringify(['local', COMPARE_RUN_ID]));
    expect(within(children).getByTestId('background-run-children-count').textContent).toBe('Runs · 3');
    // The branches are the card's own rows; their Runs come up to the branch's level. A Run without a title goes by its runtime.
    expect(nested()).toEqual([
      ['agent', '0', 'Crash recovery check', 'Running'],
      ['probe', '1', 'Probe the worker', 'Done'],
      ['direct', '0', 'Pi', 'Waiting'],
    ]);
  });

  it('shows the server count even when the snapshot contains none of the children', () => {
    const { snapshot, feeds } = setup({ nodeId: 'caller' });
    const card = { ...tree[0], childCounts: { total: 7, active: 2 } };
    snapshot([card]);
    expect(screen.getByTestId('background-run-children-count').textContent).toBe('Runs · 7');
    act(() => feeds[0].onSummary({ ...card, childCounts: { total: 6, active: 2 } }));
    expect(screen.getByTestId('background-run-children-count').textContent).toBe('Runs · 6');
    expect(nested()).toEqual([]);
  });

  it("opens a nested Agent Run's detail in place, from the agent domain", () => {
    const { snapshot } = setup({ nodeId: 'caller' });
    snapshot(tree);
    const row = screen.getAllByTestId('background-run-child')[0];
    const button = within(row).getByRole('button', { name: 'Crash recovery check, Running' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(within(row).getByTestId('subagent-detail').textContent).toContain('Check crash recovery in the extraction worker.');
    // A Run only the feed knows has no detail to open.
    expect(within(screen.getAllByTestId('background-run-child')[2]).queryByRole('button')).toBeNull();
  });

  it("does not list the branch's Agent Run again in the whole thread, and lists it as before without the tree", () => {
    const { snapshot, feeds } = setup({ nodeId: 'caller' });
    chooseScope('Whole thread');
    // Without the tree: the branch's own row, as today.
    expect(subagentIds()).toEqual(['agent-run:local:agent']);
    snapshot(tree);
    expect(subagentIds()).toEqual([]);
    expect(nested().map(([id]) => id)).toEqual(['agent', 'probe', 'direct']);
    // The backend turns out to have no feed (its own 404): everything is as before.
    act(() => feeds[0].onDisconnect?.(new SseHttpError(404)));
    expect(nested()).toEqual([]);
    expect(subagentIds()).toEqual(['agent-run:local:agent']);
  });

  it("nests an Agent Run's own Runs under its row when no card is above it", () => {
    const { snapshot } = setup({ nodeId: 'n-t1' }, null);
    snapshot(tree);
    expect(subagentIds()).toEqual(['agent-run:local:agent']);
    const card = screen.getByTestId('background-subagent-card');
    const children = within(card).getByTestId('background-run-children');
    expect(children.getAttribute('data-placement')).toBe('row');
    expect(nested()).toEqual([['probe', '0', 'Probe the worker', 'Done']]);
  });
});
