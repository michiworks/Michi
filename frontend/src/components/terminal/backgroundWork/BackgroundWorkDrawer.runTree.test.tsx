import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { AgentRunInvocationMode, AgentRunStatus, AgentRunWaitingReason, type AgentRunDtoV1, type RunSummaryV1, type WorkflowRunDtoV1 } from 'michi-shared';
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
 * The Background work drawer with the unified Run tree: a row has the Runs
 * started under it (through a Compare's branch chats too), and an Agent Run
 * listed there is not listed again on its own.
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
    getNodes: () => nodes, getSettledNodes: () => nodes,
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

function setup(request: OpenBackgroundWorkDetail, compare: WorkflowRunDtoV1 | null = startedCompareRun({ nodeId: 'caller' }), runs = [agentRun()]) {
  const workflowApi: WorkflowDomainApi = {
    get: vi.fn(async () => compare!), act: vi.fn(), answer: vi.fn(),
    subscribe: vi.fn((_workspaceId, options) => { if (compare) options.onRun(compare); return () => {}; }),
  };
  const agentApi: AgentDomainApi = {
    subscribe: vi.fn(() => () => {}), listRuns: vi.fn(async () => []),
    getDetail: vi.fn(async () => ({ backendConnectionId: 'local', value: { run: runs[0].value, events: [], interactions: [], attempts: [], delegation: null } })),
    getEvents: vi.fn(async () => []), cancelRun: vi.fn(),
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
  act(() => { agents!.dispatch({ type: 'upsert-runs', resources: runs }); });
  return { ...view, feeds, runsApi, snapshot: (values: RunSummaryV1[]) => act(() => feeds[0].onSnapshot(values)) };
}

function chooseScope(name: 'This chat' | 'Whole thread') {
  fireEvent.click(screen.getByRole('button', { name: /^Show background work for/ }));
  fireEvent.click(screen.getByRole('menuitemradio', { name }));
}

const rowsIn = (root: ParentNode) => Array.from(root.querySelectorAll<HTMLElement>('[data-testid="background-work-row"]'));
const idOf = (row: HTMLElement) => (JSON.parse(row.dataset.workKey!) as string[]).at(-1)!.replace(/^agent-run:local:/, '');
/** The Runs under a row: their id, how far they step in, their name, and how they stand. */
const nested = () => screen.queryAllByTestId('background-work-nested').flatMap(rowsIn)
  .map((row) => [idOf(row), row.style.getPropertyValue('--bgw-depth') || '0', row.querySelector('.bgw-row__title')!.textContent, row.dataset.state]);
/** Agents with a row of their own. */
const agentIds = () => rowsIn(document).filter((row) => row.dataset.kind === 'agent' && !row.closest('[data-testid="background-work-nested"]')).map(idOf);

beforeEach(() => { Element.prototype.scrollIntoView = vi.fn(); });
afterEach(() => { delete (Element.prototype as Partial<Element>).scrollIntoView; });

describe('BackgroundWorkDrawer with the Run tree', () => {
  it("nests the Runs a Compare's branches started under its row, by name and unified status", () => {
    const { runsApi, snapshot } = setup({ nodeId: 'caller' });
    expect(runsApi.subscribe).toHaveBeenCalledWith('ws', expect.anything());
    // Before the tree arrives, the row stands alone.
    expect(nested()).toEqual([]);
    snapshot(tree);
    // The branches are inside it; their Runs come up to the branch's level. A Run without a title goes by its runtime.
    expect(nested()).toEqual([
      ['agent', '1', 'Crash recovery check', 'running'],
      ['probe', '2', 'Probe the worker', 'done'],
      ['direct', '1', 'Pi', 'waiting'],
    ]);
  });

  it('goes into a nested Agent Run, and back to its row', async () => {
    const { snapshot } = setup({ nodeId: 'caller' });
    snapshot(tree);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Crash recovery check/ })); });
    expect(screen.getByTestId('background-work-task').textContent).toContain('Check crash recovery in the extraction worker.');
    // What it started is on its page too.
    expect(nested()).toEqual([['probe', '0', 'Probe the worker', 'done']]);
    fireEvent.click(screen.getByRole('button', { name: 'Back to All' }));
    expect(idOf(document.activeElement as HTMLElement)).toBe('agent');
  });

  it("does not list the branch's Agent Run again in the whole thread, and lists it on its own without the tree", () => {
    const { snapshot, feeds } = setup({ nodeId: 'caller' });
    chooseScope('Whole thread');
    expect(agentIds()).toEqual(['agent']);
    snapshot(tree);
    expect(agentIds()).toEqual([]);
    expect(nested().map(([id]) => id)).toEqual(['agent', 'probe', 'direct']);
    // The backend turns out to have no feed (its own 404): everything is as before.
    act(() => feeds[0].onDisconnect?.(new SseHttpError(404)));
    expect(nested()).toEqual([]);
    expect(agentIds()).toEqual(['agent']);
  });

  it("nests an Agent Run's own Runs under its row when no workflow is above it", () => {
    const { snapshot } = setup({ nodeId: 'n-t1' }, null);
    snapshot(tree);
    expect(agentIds()).toEqual(['agent']);
    expect(nested()).toEqual([['probe', '1', 'Probe the worker', 'done']]);
  });

  it('gives a nested Agent Run that asks its own card, and lists it once', () => {
    const { snapshot } = setup({ nodeId: 'caller' }, undefined, [agentRun({ status: AgentRunStatus.Waiting, waitingReason: AgentRunWaitingReason.UserInput })]);
    chooseScope('Whole thread');
    snapshot(tree);
    const cards = screen.getAllByTestId('background-work-card').map((card) => card.getAttribute('aria-label'));
    expect(cards).toContain('Crash recovery check');
    expect(nested().map(([id]) => id)).not.toContain('agent');
    expect(nested().map(([id]) => id)).toContain('direct');
  });

  it('keeps an ended Agent Run among the running ones while a Run it started still runs', () => {
    const { snapshot } = setup({ nodeId: 'n-t1' }, null, [agentRun({ status: AgentRunStatus.Completed, completedAt: 30 })]);
    snapshot(tree.map((run) => (run.id === 'agent' ? { ...run, status: 'completed' as const, endedAt: 30 }
      : run.id === 'probe' ? { ...run, status: 'running' as const, endedAt: null } : run)));
    const running = screen.getAllByTestId('background-work-section').find((section) => section.dataset.section === 'running')!;
    expect(rowsIn(running).map((row) => [idOf(row), row.dataset.state])).toEqual([['agent', 'done'], ['probe', 'running']]);
  });

  it("goes into a workflow step's Run a request names, though the workflow has it as a step", async () => {
    const script: WorkflowRunDtoV1 = {
      version: 1, id: 'wfr_audit', runtime: 'michi', nativeId: 'wfs_audit', workspaceId: 'ws', nodeId: 'caller', parentToolCallId: 'toolu_1',
      name: 'full-review', status: 'running', revision: 1, startedAt: 1, updatedAt: 1, actions: [], log: [],
      scriptPlan: { phase: 'started', planRevision: 1, roles: [], phases: [{ title: 'Audit' }] },
      nodes: [
        { id: 'p1', kind: 'phase', title: 'Audit', status: 'completed', phaseIndex: 1 },
        { id: 's1', kind: 'agent', parentId: 'p1', title: 'auditor', status: 'completed', runtime: 'codex', open: { run: 'step' }, result: 'Audit done', phaseIndex: 1 },
      ],
    };
    const step = agentRun({
      id: 'step', parentNodeId: 'caller', parentMessageId: 'a1', workflowRunId: 'wfr_audit', title: 'auditor', task: 'Audit the adapters.',
      status: AgentRunStatus.Completed, completedAt: 20,
    });
    const { snapshot } = setup({ nodeId: 'caller', focus: { kind: 'subagent', sessionId: 'agent-run:local:step' } }, script, [step]);
    await act(async () => {});
    snapshot([
      summary('wfr_audit', { executor: 'script', skin: 'workflow', rootRunId: 'wfr_audit', title: 'full-review' }),
      summary('step', { parentRunId: 'wfr_audit', rootRunId: 'wfr_audit', title: 'auditor', status: 'completed', endedAt: 20 }),
    ]);
    expect(screen.getByTestId('background-work-task').textContent).toContain('Audit the adapters.');
    // On the list the workflow does not draw it a second time among its Runs.
    fireEvent.click(screen.getByRole('button', { name: 'Back to All' }));
    expect(nested()).toEqual([]);
  });
});
