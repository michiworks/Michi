import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import {
  AgentRunEventType, AgentRunInvocationMode, AgentRunStatus, AgentRunWaitingReason, SUBAGENT_UNTRACKED_ERROR,
  type AgentRunDtoV1, type AgentRunEventV1, type AgentRunInteractionDtoV1, type MultiModelRunView, type WorkflowRunDtoV1,
} from 'michi-shared';
import { ChatNodeStoreContext } from '../../../state/chatStore';
import type { ChatMessage, ChatNodeState, SubagentInfo } from '../../../state/chatTypes';
import { WorkflowDomainProvider, type WorkflowDomainApi } from '../../../state/workflowDomain';
import BackgroundWorkDrawer from './BackgroundWorkDrawer';
import type { OpenBackgroundWorkDetail } from './backgroundWorkEvents';
import { AgentDomainProvider, useOptionalAgentDomain, type AgentDomainApi, type AgentDomainContextValue } from '../../../state/agentDomain';
import { openedWork } from '../../../state/needsYou';
import { resetRunChangesForTest } from '../agentRuns/runChanges';
import { startedCompareRun } from '../multiModel/compareRunTestData';

const project = vi.hoisted(() => {
  const initial = () => ({
    id: 'ws', name: 'WS', chatIds: ['root', 'child', 'idle', 'unloaded', 'other-root'], createdAt: 0, activeTreeId: 'tree',
    trees: [{ id: 'tree', rootNodeId: 'root', name: 'Thread', createdAt: 0 }, { id: 'other', rootNodeId: 'other-root', name: 'Other', createdAt: 0 }],
    edges: [{ source: 'root', target: 'child' }, { source: 'root', target: 'idle' }, { source: 'child', target: 'unloaded' }],
  });
  // Chat actions, as ChatProvider gives them; null outside it (the default here).
  return { initial, current: initial(), actions: null as null | Record<string, ReturnType<typeof vi.fn>> };
});

vi.mock('../../../state/chatStore', async () => {
  const actual = await vi.importActual<typeof import('../../../state/chatStore')>('../../../state/chatStore');
  return {
    ...actual,
    useChatProjects: () => ({ activeProject: project.current }),
    useOptionalChatActions: () => project.actions,
    useOptionalChatProjects: () => (project.actions ? { projects: [project.current], activeProject: project.current } : null),
  };
});

// The Replace model picker's list: nothing to fetch here.
vi.mock('../../../services/api/multiModelRuns', async () => {
  const actual = await vi.importActual<typeof import('../../../services/api/multiModelRuns')>('../../../services/api/multiModelRuns');
  return { ...actual, fetchReadyModels: vi.fn(async () => ({ version: 1, runtimes: [] })) };
});

const actions = vi.hoisted(() => ({
  getAgentRunChanges: vi.fn(), openAgentRunAsChat: vi.fn(), respondAgentRunInteraction: vi.fn(async () => undefined),
}));
vi.mock('../../../services/api/agentRunActions', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../services/api/agentRunActions')>(),
  getAgentRunChanges: actions.getAgentRunChanges, openAgentRunAsChat: actions.openAgentRunAsChat,
}));
vi.mock('../../../services/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../services/api')>(),
  respondAgentRunInteraction: actions.respondAgentRunInteraction,
}));

function subagent(patch: Partial<SubagentInfo> & { sessionId: string }): SubagentInfo {
  return { sessionName: '', agentName: '', initialQuery: '', status: 'working', group: '', dependsOn: [], ...patch };
}

const assistant = (id: string, patch: Partial<ChatMessage> = {}): ChatMessage => ({ id, role: 'assistant', text: '', toolCalls: [], ...patch });
const user = (id: string): ChatMessage => ({ id, role: 'user', text: 'go', toolCalls: [] });

function chat(nodeId: string, title: string, messages: ChatMessage[], patch: Partial<ChatNodeState> = {}): ChatNodeState {
  return { nodeId, title, kind: 'chat', chatId: null, projectId: 'ws', messages, followUps: [], status: 'idle', messagesLoaded: true, ...patch } as ChatNodeState;
}

const oldDone = subagent({ sessionId: 'old-done', agentName: 'Archivist', status: 'terminated', outcome: 'completed', prompt: 'Summarize the archive.', result: 'Archive summarized.' });
// Launched in the earlier turn, which ended 12s in; it keeps running in the background.
const oldBackground = subagent({ sessionId: 'old-bg', agentName: 'Scanner', status: 'terminated', background: true, prompt: 'Scan the repo.', startedAt: 1_000, endedAt: 13_000 });
const latestDone = subagent({ sessionId: 'latest-done', agentName: 'Planner', status: 'terminated', outcome: 'completed', result: '**Plan** ready', usage: { durationMs: 3_200, toolUses: 6 } });
const latestRunning = subagent({ sessionId: 'latest-running', agentName: 'Explore', currentTool: 'Read src/auth.ts', startedAt: 1_000, activity: [{ id: 't1', kind: 'tool', title: 'Read src/auth.ts', status: 'in_progress' }] });

function run(patch: Partial<WorkflowRunDtoV1> = {}): WorkflowRunDtoV1 {
  return {
    version: 1, id: 'wfr_1', runtime: 'kiro', nativeId: 'wf_1', workspaceId: 'ws', nodeId: 'root', parentToolCallId: 'tool-wf',
    name: 'probe', status: 'running',
    nodes: [
      { id: 'alpha', kind: 'step', title: 'alpha', status: 'completed', result: 'ALPHA' },
      { id: 'beta', kind: 'step', title: 'beta', status: 'running', currentTool: 'Read beta.txt' },
    ],
    log: [], actions: ['pause', 'stop'], startedAt: 50, updatedAt: 60, revision: 1,
    ...patch,
  };
}

function nodes(): Record<string, ChatNodeState> {
  return {
    root: chat('root', 'Root chat', [
      user('u1'),
      assistant('a1', { subagents: [oldDone, oldBackground], toolCalls: [{ id: 'tool-wf', title: 'Workflow', status: 'completed' }] }),
      user('u2'),
      assistant('a2', { subagents: [latestDone, latestRunning] }),
    ], { status: 'streaming' }),
    child: chat('child', 'Child branch', [user('u1'), assistant('c1', { subagents: [subagent({ sessionId: 'child-agent', agentName: 'Tester', statusMessage: 'Running the suite' })] })], { status: 'streaming' }),
    idle: chat('idle', 'Quiet branch', [user('u1'), assistant('i1')]),
    unloaded: chat('unloaded', 'Not loaded yet', [], { messagesLoaded: false }),
    // Another thread, the active one in some tests.
    'other-root': chat('other-root', 'Other thread', [user('u1'), assistant('o1', { subagents: [subagent({ sessionId: 'other-agent', agentName: 'Elsewhere' })] })], { status: 'streaming' }),
    busy: busyChat(),
  };
}

/** One agent still working, three that finished (one failed), all in the latest turn. */
function busyChat(patch: Partial<SubagentInfo> = {}, extra: ChatMessage[] = []): ChatNodeState {
  return chat('busy', 'Busy chat', [
    user('u1'),
    assistant('b1', {
      subagents: [
        subagent({ sessionId: 'run-1', agentName: 'Runner', currentTool: 'Grep', ...patch }),
        subagent({ sessionId: 'done-1', agentName: 'First', status: 'terminated', outcome: 'completed', result: 'One.' }),
        subagent({ sessionId: 'done-2', agentName: 'Second', status: 'terminated', outcome: 'failed', error: 'Boom.', prompt: 'Try it.' }),
        subagent({ sessionId: 'done-3', agentName: 'Third', status: 'terminated', outcome: 'completed', result: 'Three.' }),
      ],
    }),
    ...extra,
  ], { status: 'streaming' });
}

function nodeStore(initial: Record<string, ChatNodeState>) {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    value: {
      getNode: (id: string) => current[id],
      getNodes: () => current, getSettledNodes: () => current,
      subscribeNode: () => () => {},
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      getStructureVersion: () => 0,
      subscribeStructure: () => () => {},
    },
    set(next: Record<string, ChatNodeState>) { current = next; for (const listener of listeners) listener(); },
  };
}

function setup(request: OpenBackgroundWorkDetail, initialRuns: WorkflowRunDtoV1[] = [run()], initialNodes = nodes()) {
  const store = nodeStore(initialNodes);
  const handlers: Array<Parameters<WorkflowDomainApi['subscribe']>[1]> = [];
  let latest = initialRuns[0];
  const api: WorkflowDomainApi = {
    get: vi.fn(async () => latest),
    act: vi.fn(async (_backend, _id, action) => { latest = run({ status: action === 'stop' ? 'cancelled' : 'paused', actions: [], revision: latest.revision + 1 }); return latest; }),
    answer: vi.fn(async () => { latest = { ...latest, approvals: [], revision: latest.revision + 1 }; return latest; }),
    subscribe: vi.fn((_workspaceId, options) => {
      handlers.push(options);
      for (const value of initialRuns) options.onRun(value);
      return () => {};
    }),
  };
  const agentApi: AgentDomainApi = {
    subscribe: vi.fn(() => () => {}), listRuns: vi.fn(async () => []), getEvents: vi.fn(async () => []), cancelRun: vi.fn(async () => undefined as never),
    getDetail: vi.fn(async ({ id }: { id: string }) => {
      const resource = agents!.state.runs[JSON.stringify(['local', id])];
      return { backendConnectionId: 'local', value: { run: resource.value, events: agents!.state.eventsByRun[JSON.stringify(['local', id])] ?? [], interactions: agents!.state.interactionsByRun[JSON.stringify(['local', id])] ?? [], attempts: [], delegation: null } };
    }),
  };
  let agents: AgentDomainContextValue | null = null;
  function Capture() { agents = useOptionalAgentDomain(); return null; }
  const onClose = vi.fn();
  const closeAtOnce = vi.fn();
  const ui = (detail: OpenBackgroundWorkDetail, seq: number) => (
    <ChatNodeStoreContext.Provider value={store.value}>
      <AgentDomainProvider api={agentApi}>
        <WorkflowDomainProvider api={api}>
          <Capture />
          <BackgroundWorkDrawer open motion="instant" onClose={onClose} closeAtOnce={closeAtOnce} request={detail} requestSeq={seq} />
        </WorkflowDomainProvider>
      </AgentDomainProvider>
    </ChatNodeStoreContext.Provider>
  );
  const result = render(ui(request, 1));
  /** The conversation's own Runs, as the agent domain hears of them. */
  const giveRuns = async (...values: Array<{ run: AgentRunDtoV1; events?: AgentRunEventV1[]; interactions?: AgentRunInteractionDtoV1[] }>) => {
    await act(async () => {
      for (const { run: value, events = [], interactions = [] } of values) {
        agents!.dispatch({ type: 'replace-run-feed', resource: { backendConnectionId: 'local', value }, events, interactions });
      }
    });
  };
  return { ...result, giveRuns, agentApi, store, api, handlers, onClose, closeAtOnce, reopen: (detail: OpenBackgroundWorkDetail, seq: number) => result.rerender(ui(detail, seq)) };
}

const scrollIntoView = vi.fn();
beforeEach(() => {
  scrollIntoView.mockReset();
  Element.prototype.scrollIntoView = scrollIntoView;
  project.current = project.initial();
  project.actions = null;
  // Not after a test: closing the drawer marks the item it was on.
  openedWork.resetForTest();
  resetRunChangesForTest();
});
afterEach(() => {
  vi.useRealTimers();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
  for (const mock of Object.values(actions)) mock.mockReset();
});

/** A Run the root chat started. */
function agentRun(id: string, patch: Partial<AgentRunDtoV1> = {}): AgentRunDtoV1 {
  return {
    version: 1, id, workspaceId: 'ws', parentNodeId: 'root', parentMessageId: 'a2', parentRunId: null, parentTurnId: null, parentToolCallId: null,
    invocationMode: AgentRunInvocationMode.Delegated, task: `Task of ${id}`, title: id, status: AgentRunStatus.Running, latestEventSeq: -1, createdAt: 10,
    startedAt: 10, completedAt: null, archivedAt: null, waitingReason: null, definitionId: null, activeAttemptId: 'at', resultBundle: null,
    effectiveDefinition: { name: 'reviewer', runtimeProfile: { runtimeId: 'codex' } }, executionEnvironment: { kind: 'git_worktree', cwd: '/w' }, ...patch,
  } as AgentRunDtoV1;
}
const RUN_KEY = JSON.stringify(['local', 'wfr_1']);
const section = (id: 'needs' | 'running' | 'done') => screen.queryAllByTestId('background-work-section').find((element) => element.dataset.section === id);
/** What an item is keyed by: its session, run or task. */
const idOf = (element: Element) => {
  const id = (JSON.parse(element.getAttribute('data-work-key')!) as string[]).at(-1)!;
  return id.startsWith('[') ? (JSON.parse(id) as string[])[1] : id.replace(/^agent-run:local:/, '');
};
const rows = (within_: HTMLElement | undefined = screen.getByTestId('background-work-list')) => Array.from(within_?.querySelectorAll('[data-testid="background-work-row"]') ?? []) as HTMLElement[];
const rowIds = (id?: 'running' | 'done') => rows(id && (section(id) ?? document.createElement('div'))).map(idOf);
const cards = () => screen.queryAllByTestId('background-work-card').map((card) => [idOf(card.querySelector('[data-work-key]')!), card.dataset.reason]);
const card = (name: string) => screen.getByRole('article', { name });
const openRow = (name: RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const back = (name = 'Back to All') => fireEvent.click(screen.getByRole('button', { name }));
const scopeButton = () => screen.getByRole('button', { name: /^Show background work for/ });
function chooseScope(name: 'This chat' | 'Whole thread') {
  fireEvent.click(scopeButton());
  fireEvent.click(screen.getByRole('menuitemradio', { name }));
}
const stageList = () => Array.from(document.querySelectorAll('.bgw-stage')).map((stage) => [stage.getAttribute('data-stage-name'), stage.getAttribute('data-stage-state')]);
const stageButton = (name: string) => within(document.querySelector<HTMLElement>(`.bgw-stage[data-stage-name="${name}"]`)!).getByTestId('workflow-stage');
const nodeIds = () => screen.queryAllByTestId('workflow-node').map((node) => node.getAttribute('data-node-id'));
/** The root chat with no turn running, so what failed or left changes is nobody's yet. */
function quietNodes(startedAt?: number): Record<string, ChatNodeState> {
  const all = nodes();
  all.root = { ...all.root, status: 'idle', messages: all.root.messages.map((message, index) => (index === 3 ? { ...message, subagents: [], createdAt: startedAt } : message)) };
  return all;
}

describe('the list', () => {
  it('has a section for what runs and one line for what is done, each item one row', () => {
    setup({ nodeId: 'root' });
    const dialog = screen.getByRole('dialog', { name: 'Background work' });
    expect(within(dialog).getByText('Background work')).toBeTruthy();
    expect(section('needs')).toBeUndefined();
    // Workflows, then agents as they started. The earlier turn's finished agent is not listed; its background one still runs.
    expect(section('running')!.getAttribute('aria-label')).toBe('Running, 3');
    expect(rowIds('running')).toEqual(['wfr_1', 'old-bg', 'latest-running']);
    expect(rows(section('running'))[0].textContent).toContain('2 of 2');
    // A row is a name and a time, not what the agent does.
    expect(rows(section('running'))[2].textContent).toMatch(/^Running: Explore/);
    expect(rows(section('running'))[2].textContent).not.toContain('Read src/auth.ts');
    // Done is folded until asked for.
    const done = screen.getByTestId('background-work-done');
    expect(done.textContent).toBe('1 done');
    expect(rowIds('done')).toEqual([]);
    fireEvent.click(done);
    expect(rowIds('done')).toEqual(['latest-done']);
    fireEvent.click(done);
    expect(rowIds('done')).toEqual([]);
  });

  it('puts what needs the person on top: what asks, then failures', async () => {
    const { giveRuns } = setup({ nodeId: 'root' }, [run({ approvals: [{ id: 'appr', nodeId: 'beta', title: 'Read beta.txt', options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }], requestedAt: 1 }] })], quietNodes());
    await giveRuns(
      { run: agentRun('broken', { status: AgentRunStatus.Failed, completedAt: 80, activeAttemptId: null, stopReason: { code: 'x', message: 'Ran out of context' } }) },
      { run: agentRun('asker', { status: AgentRunStatus.Waiting, waitingReason: AgentRunWaitingReason.UserInput }),
        interactions: [{ version: 1, id: 'i1', runId: 'asker', attemptId: 'at', kind: 'user_input', status: 'pending', request: { question: 'Wrap or scroll?' }, response: null, createdAt: 20, resolvedAt: null }] },
    );
    expect(section('needs')!.getAttribute('aria-label')).toBe('Needs you, 3');
    expect(cards()).toEqual([['asker', 'asks'], ['wfr_1', 'asks'], ['broken', 'failed']]);
    expect(card('asker').textContent).toContain('Wrap or scroll?');
    expect(card('broken').textContent).toContain('Ran out of context');
  });

  it('does not ask about a failure while the conversation works, or once it went on', async () => {
    const broken = agentRun('broken', { status: AgentRunStatus.Failed, completedAt: 80, activeAttemptId: null });
    const { giveRuns, store } = setup({ nodeId: 'root' }, [], { ...quietNodes(), root: { ...quietNodes().root, status: 'streaming' } });
    await giveRuns({ run: broken });
    expect(cards()).toEqual([]);
    expect(screen.getByTestId('background-work-done').textContent).toBe('1 done, 1 failed');
    act(() => store.set(quietNodes(50)));
    expect(cards()).toEqual([['broken', 'failed']]);
    act(() => store.set(quietNodes(200)));
    expect(cards()).toEqual([]);
  });

  it('drops a failure from what needs you once you have been inside it', async () => {
    const { giveRuns } = setup({ nodeId: 'root' }, [], quietNodes());
    await giveRuns({ run: agentRun('broken', { status: AgentRunStatus.Failed, completedAt: 80, activeAttemptId: null }) });
    // A click beside the buttons goes inside, too.
    fireEvent.click(card('broken'));
    expect(screen.getByTestId('background-work-head').textContent).toContain('Failed');
    back();
    expect(cards()).toEqual([]);
    // It was asked about while the drawer was open, so it stays in view.
    expect(rowIds('done')).toEqual(['broken']);
  });

  it('answers on the card without going inside', async () => {
    const pending = run({ approvals: [{ id: 'appr_1', nodeId: 'beta', title: 'Read beta.txt', detail: 'cat beta.txt', options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }], requestedAt: 1 }] });
    const { api } = setup({ nodeId: 'root' }, [pending]);
    expect(card('Probe').textContent).toContain('cat beta.txt');
    await act(async () => { fireEvent.click(within(card('Probe')).getByRole('button', { name: 'Allow once' })); });
    expect(api.answer).toHaveBeenCalledWith('local', 'wfr_1', 'appr_1', 'allow');
    expect(cards()).toEqual([]);
    expect(rowIds('running')).toContain('wfr_1');
  });

  it('leaves a finished Run\'s changes to its parent agent: done, with the files to read and nothing to press', async () => {
    actions.getAgentRunChanges.mockResolvedValue({ version: 1, runId: 'changed', status: 'pending', files: [{ path: 'a.ts', added: 3, removed: 1 }], conflicts: [] });
    const { giveRuns } = setup({ nodeId: 'root' }, [], quietNodes());
    await giveRuns({ run: agentRun('changed', { status: AgentRunStatus.Completed, completedAt: 90, activeAttemptId: null }) });
    expect(cards()).toEqual([]);
    fireEvent.click(screen.getByTestId('background-work-done'));
    await act(async () => { fireEvent.click(rows(section('done')).find((row) => idOf(row) === 'changed')!); });
    const changes = screen.getByTestId('background-work-changes');
    expect(changes.textContent).toContain('1 file +3 −1');
    expect(within(changes).getByText('a.ts')).toBeTruthy();
    expect(within(changes).queryAllByRole('button')).toEqual([]);
  });

  it('opens a failed Run as a chat, and closes at once', async () => {
    // The backend has just made the chat: this window reads it before it can show it.
    let arrive = (_shown: boolean) => {};
    project.actions = { revealBackendNode: vi.fn(() => new Promise<boolean>((resolve) => { arrive = resolve; })) };
    actions.openAgentRunAsChat.mockResolvedValue({ version: 1, runId: 'broken', workspaceId: 'ws', nodeId: 'new-chat', treeId: 't', parentNodeId: 'root', created: true });
    const { giveRuns, closeAtOnce } = setup({ nodeId: 'root' }, [], quietNodes());
    await giveRuns({ run: agentRun('broken', { status: AgentRunStatus.Failed, completedAt: 80, activeAttemptId: null }) });
    await act(async () => { fireEvent.click(within(card('broken')).getByRole('button', { name: 'Open as chat' })); });
    expect(actions.openAgentRunAsChat).toHaveBeenCalledWith({ backendConnectionId: 'local', id: 'broken' }, 'ws', expect.any(String));
    expect(project.actions.revealBackendNode).toHaveBeenCalledWith('ws', 'new-chat', 't');
    expect(closeAtOnce).not.toHaveBeenCalled();
    await act(async () => { arrive(true); });
    expect(closeAtOnce).toHaveBeenCalledTimes(1);
  });

  it('shows six running rows and folds the rest, unless only one is over', async () => {
    const { giveRuns } = setup({ nodeId: 'root' }, [], quietNodes());
    // old-bg runs already.
    await giveRuns(...Array.from({ length: 6 }, (_, index) => ({ run: agentRun(`r${index}`) })));
    expect(rowIds('running')).toHaveLength(7);
    expect(screen.queryByTestId('background-work-more')).toBeNull();
    await giveRuns({ run: agentRun('r6') });
    expect(rowIds('running')).toHaveLength(6);
    const more = screen.getByTestId('background-work-more');
    expect(more.textContent).toBe('2 more');
    fireEvent.click(more);
    expect(rowIds('running')).toHaveLength(8);
    expect(section('running')!.getAttribute('aria-label')).toBe('Running, 8');
  });

  it('lists the whole thread in one go, naming the other conversations', () => {
    setup({ nodeId: 'root' });
    expect(rowIds()).not.toContain('child-agent');
    chooseScope('Whole thread');
    expect(rowIds('running')).toEqual(['wfr_1', 'child-agent', 'old-bg', 'latest-running']);
    const text = Object.fromEntries(rows().map((row) => [idOf(row), row.textContent]));
    expect(text['child-agent']).toContain('Child branch');
    expect(text['latest-running']).not.toContain('Root chat');
    // The other thread is not this one's.
    expect(rowIds()).not.toContain('other-agent');
  });

  it('is scoped by the requested conversation\'s thread, not the active one, and offers no scope where there is no choice', () => {
    project.current = { ...project.initial(), activeTreeId: 'other' };
    const { reopen } = setup({ nodeId: 'child' });
    chooseScope('Whole thread');
    expect(rowIds()).toContain('latest-running');
    // A new request starts on its own conversation again.
    reopen({ nodeId: 'child' }, 2);
    expect(rowIds()).toEqual(['child-agent']);
    reopen({ nodeId: 'other-root' }, 3);
    expect(screen.queryByRole('button', { name: /^Show background work for/ })).toBeNull();
    expect(rowIds()).toEqual(['other-agent']);
  });

  it('keeps an agent that finishes while open in view, and folds afresh on the next open', () => {
    const { store, reopen } = setup({ nodeId: 'busy' }, []);
    expect(rowIds()).toEqual(['run-1']);
    act(() => store.set({ ...nodes(), busy: busyChat({ status: 'terminated', outcome: 'completed' }) }));
    expect(section('running')).toBeUndefined();
    expect(rowIds('done')).toEqual(['run-1']);
    expect(screen.getByTestId('background-work-done').textContent).toBe('4 done, 1 failed');
    reopen({ nodeId: 'busy' }, 2);
    expect(rowIds('done')).toEqual([]);
  });

  it('says a background agent no live process tracks has stopped, with no clock', () => {
    vi.useFakeTimers();
    vi.setSystemTime(601_000);
    const { handlers, reopen } = setup({ nodeId: 'root' });
    expect(rows().find((row) => idOf(row) === 'old-bg')!.textContent).toContain('10m');
    act(() => handlers[0].onBackgroundSubagents?.({ snapshot: true, nodes: { child: ['child-agent'] } }));
    expect(rowIds('running')).toEqual(['wfr_1', 'latest-running']);
    const row = rows(section('done')).find((element) => idOf(element) === 'old-bg')!;
    expect(row.dataset.state).toBe('stopped');
    expect(row.textContent).not.toContain('10m');
    fireEvent.click(row);
    expect(screen.getByTestId('background-work-error').textContent).toBe(SUBAGENT_UNTRACKED_ERROR);
    // Why it stopped, not a failure.
    expect(screen.getByTestId('background-work-error').dataset.tone).toBeUndefined();
    // Opening again applies the history rule: earlier-turn work that stopped is not listed.
    reopen({ nodeId: 'root' }, 2);
    fireEvent.click(screen.getByTestId('background-work-done'));
    expect(rowIds()).toEqual(['wfr_1', 'latest-running', 'latest-done']);
  });

  it('says so when nothing runs, and that a conversation is loading', () => {
    const { reopen } = setup({ nodeId: 'idle' });
    expect(screen.getByText('Nothing running in this chat')).toBeTruthy();
    chooseScope('Whole thread');
    expect(rowIds()).toContain('wfr_1');
    reopen({ nodeId: 'unloaded' }, 2);
    expect(screen.getByRole('status', { name: 'Loading background work…' })).toBeTruthy();
  });

  it('closes the scope menu on Escape without closing the drawer', () => {
    const { onClose } = setup({ nodeId: 'root' });
    fireEvent.click(scopeButton());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('inside an item', () => {
  it('takes the whole drawer and goes back to the list as it was: scrolled, unfolded, on its row', () => {
    setup({ nodeId: 'root' });
    fireEvent.click(screen.getByTestId('background-work-done'));
    const list = screen.getByTestId('background-work-list');
    Object.defineProperty(list, 'scrollTop', { value: 120, writable: true });
    fireEvent.scroll(list);
    openRow(/^Running: Explore/);
    expect(screen.queryByTestId('background-work-list')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Explore' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Back to All' }));
    back();
    expect(screen.getByTestId('background-work-list').scrollTop).toBe(120);
    expect(rowIds('done')).toEqual(['latest-done']);
    expect(idOf(document.activeElement!)).toBe('latest-running');
  });

  it('lands inside the item a request names, even one from an earlier turn, and the next request starts over', () => {
    const { reopen } = setup({ nodeId: 'root', focus: { kind: 'subagent', sessionId: 'old-done' } });
    expect(screen.getByTestId('background-work-task').textContent).toContain('Summarize the archive.');
    expect(screen.getByTestId('background-work-result').textContent).toBe('Archive summarized.');
    back();
    // The badge names none: always the list.
    fireEvent.click(screen.getByTestId('background-work-done'));
    expect(rowIds('done')).toContain('old-done');
    openRow(/^Running: Explore/);
    reopen({ nodeId: 'root' }, 2);
    expect(rowIds()).toEqual(['wfr_1', 'old-bg', 'latest-running']);
    reopen({ nodeId: 'root', focus: { kind: 'subagent', sessionId: 'latest-done' } }, 3);
    expect(screen.getByTestId('background-work-result').textContent).toContain('Plan ready');
  });

  it("shows a runtime's own agent without Open as chat or Stop", () => {
    setup({ nodeId: 'root', focus: { kind: 'subagent', sessionId: 'latest-running' } });
    expect(screen.getByTestId('background-work-steps').textContent).toContain('src/auth.ts');
    expect(screen.queryByRole('button', { name: /Open as chat|Stop/ })).toBeNull();
  });

  it('stops a Run and opens it as a chat from inside', async () => {
    const { giveRuns, agentApi } = setup({ nodeId: 'root', focus: { kind: 'subagent', sessionId: 'agent-run:local:live' } });
    await giveRuns({ run: agentRun('live') });
    expect(screen.getByTestId('background-work-task').textContent).toBe('Task of live');
    actions.openAgentRunAsChat.mockRejectedValueOnce(new Error('private diagnostic'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open as chat' })); });
    expect(screen.getByRole('alert').firstChild?.textContent).toBe('Couldn’t open it as a chat');
    // Made, but not to be shown here: said, and the drawer stays.
    actions.openAgentRunAsChat.mockResolvedValueOnce({ version: 1, runId: 'live', workspaceId: 'ws', nodeId: 'new-chat', treeId: 't', parentNodeId: 'root', created: true });
    project.actions = { revealBackendNode: vi.fn(async () => false) };
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open as chat' })); });
    expect(screen.getByRole('alert').firstChild?.textContent).toBe('Couldn’t open it as a chat');
    expect(screen.getByTestId('background-work-agent')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop' })); });
    expect(agentApi.cancelRun).toHaveBeenCalledTimes(1);
  });

  it('shows an ended Run’s result once: its last words, else what it handed over', async () => {
    const event = (seq: number, type: AgentRunEventType, payload: Record<string, unknown>) => ({ version: 1, runId: 'live', seq, attemptId: 'at', type, createdAt: 20 + seq, payload: { version: 1, ...payload } }) as AgentRunEventV1;
    const submit = event(0, AgentRunEventType.ToolCall, { toolCallId: 't1', title: 'submit_agent_result', status: 'completed' });
    const ended = (latestEventSeq: number) => agentRun('live', {
      status: AgentRunStatus.Completed, completedAt: 40, activeAttemptId: null, latestEventSeq, executionEnvironment: { kind: 'shared_workspace', cwd: '/w' } as AgentRunDtoV1['executionEnvironment'],
      resultBundle: { version: 1, status: 'completed', source: 'submitted', handoff: { conclusion: 'Handed over: 3 lines.', artifactsOrChanges: 'None.', unresolvedIssues: '' }, artifacts: [], resourceMutations: [], externalActions: [] },
    });
    const { giveRuns } = setup({ nodeId: 'root', focus: { kind: 'subagent', sessionId: 'agent-run:local:live' } });
    await giveRuns({ run: ended(0), events: [submit] });
    expect(screen.getByTestId('background-work-result').textContent).toBe('Handed over: 3 lines.\nNone.');
    await giveRuns({ run: ended(1), events: [submit, event(1, AgentRunEventType.Assistant, { text: 'The picture has three lines.' })] });
    expect(screen.getByTestId('background-work-result').textContent).toBe('The picture has three lines.');
    expect(screen.getByTestId('background-work-agent').textContent).not.toContain('Handed over');
    expect(screen.getByTestId('background-work-steps').textContent).not.toContain('three lines');
  });

  it('answers at the foot of a Run that asks', async () => {
    const { giveRuns } = setup({ nodeId: 'root', focus: { kind: 'subagent', sessionId: 'agent-run:local:asker' } });
    await giveRuns({ run: agentRun('asker', { status: AgentRunStatus.Waiting, waitingReason: AgentRunWaitingReason.UserInput }),
      interactions: [{ version: 1, id: 'i1', runId: 'asker', attemptId: 'at', kind: 'user_input', status: 'pending', request: { question: 'Wrap or scroll?' }, response: null, createdAt: 20, resolvedAt: null }] });
    expect(screen.getByTestId('background-work-head').textContent).toContain('Waiting for you');
    const ask = screen.getByTestId('background-work-ask');
    expect(ask.textContent).toContain('Wrap or scroll?');
    fireEvent.change(within(ask).getByRole('textbox'), { target: { value: 'Wrap' } });
    await act(async () => { fireEvent.click(within(ask).getByRole('button', { name: 'Send reply' })); });
    expect(actions.respondAgentRunInteraction).toHaveBeenCalledWith(expect.objectContaining({ identity: { backendConnectionId: 'local', id: 'asker' } }), 'i1', expect.objectContaining({ version: 1 }));
  });
});

describe('inside a workflow', () => {
  const claudeRun = (patch: Partial<WorkflowRunDtoV1> = {}) => run({
    runtime: 'claude', actions: ['stop'],
    nodes: [
      { id: 'phase:0', kind: 'phase', title: 'Investigate', status: 'running' },
      { id: 'agent:0', parentId: 'phase:0', kind: 'agent', title: 'investigate:sdk-cli', status: 'running', currentTool: 'Read probe.log', prompt: 'Map the SDK.', startedAt: 50 },
      { id: 'agent:1', parentId: 'phase:0', kind: 'agent', title: 'investigate:risks', status: 'failed', error: '429 rate_limit_error', startedAt: 50, endedAt: 2_050 },
      { id: 'agent:2', parentId: 'phase:0', kind: 'agent', title: 'investigate:adapter', status: 'completed', result: 'One injection point.', startedAt: 50, endedAt: 3_050 },
      { id: 'agent:3', parentId: 'phase:0', kind: 'agent', title: 'investigate:docs', status: 'completed', startedAt: 50, endedAt: 4_050 },
      { id: 'phase:1', kind: 'phase', title: 'Verify', status: 'queued' },
    ],
    ...patch,
  });
  const inside = (value: WorkflowRunDtoV1) => setup({ nodeId: 'root', focus: { kind: 'workflow', runKey: RUN_KEY } }, [value]);

  it('stands open on the stage at work: failed first, then running, the done ones behind a line', () => {
    inside(claudeRun());
    expect(screen.getByTestId('background-work-head').textContent).toContain('Stage 1 of 2');
    expect(stageList()).toEqual([['Investigate', 'running'], ['Verify', 'queued']]);
    expect(stageButton('Investigate').getAttribute('aria-expanded')).toBe('true');
    expect(stageButton('Investigate').textContent).toContain('2 of 4');
    expect(nodeIds()).toEqual(['agent:1', 'agent:0']);
    expect(screen.getByTestId('workflow-done-fold').textContent).toBe('2 done');
    fireEvent.click(screen.getByTestId('workflow-done-fold'));
    expect(nodeIds()).toEqual(['agent:1', 'agent:0', 'agent:2', 'agent:3']);
    // A stage not begun has nothing to open.
    expect(stageButton('Verify').tagName).not.toBe('BUTTON');
  });

  it('goes into an agent and back to the workflow as it was', () => {
    inside(claudeRun());
    fireEvent.click(screen.getByTestId('workflow-done-fold'));
    fireEvent.click(screen.getByRole('button', { name: /adapter/ }));
    expect(screen.getByRole('heading', { name: 'adapter' })).toBeTruthy();
    expect(screen.getByTestId('workflow-node-detail').textContent).toContain('One injection point.');
    back('Back to Probe');
    expect(nodeIds()).toEqual(['agent:1', 'agent:0', 'agent:2', 'agent:3']);
    fireEvent.click(screen.getByRole('button', { name: /risks/ }));
    expect(screen.getByTestId('background-work-head').textContent).toContain('Failed');
    expect(screen.getByTestId('workflow-node-detail').textContent).toContain('429 rate_limit_error');
    back('Back to Probe');
    back();
    expect(screen.getByTestId('background-work-list')).toBeTruthy();
  });

  it("shows what the workflow kept of an agent whose own Run cannot be read", async () => {
    inside(claudeRun({ nodes: [
      { id: 'phase:0', kind: 'phase', title: 'Fix', status: 'running' },
      { id: 'agent:0', parentId: 'phase:0', kind: 'agent', title: 'invoice.ts', status: 'failed', error: 'Tests failed after the edit', open: { run: 'gone' } },
      { id: 'agent:1', parentId: 'phase:0', kind: 'agent', title: 'refund.ts', status: 'running' },
    ] }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /invoice/ })); });
    expect(screen.queryByText('This agent is no longer here')).toBeNull();
    expect(screen.getByTestId('background-work-step').textContent).toContain('Tests failed after the edit');
  });

  it.each([['applied', 'Applied'], ['discarded', 'Discarded'], ['pending', 'Changes']] as const)('says what became of its changes: %s', (status, title) => {
    inside(claudeRun({ status: 'completed', endedAt: 5_000, actions: [], changes: { status, worktrees: 1, files: [{ path: 'a.ts', added: 2, removed: 1 }] } }));
    expect(screen.getByRole('heading', { name: new RegExp(`^${title} 1 file`) })).toBeTruthy();
  });

  it('puts agents past twelve behind a line', () => {
    const value = claudeRun();
    value.nodes = [value.nodes[0], ...Array.from({ length: 15 }, (_, index) => ({ id: `a${index}`, parentId: 'phase:0', kind: 'agent' as const, title: `a${index}`, status: 'running' as const }))];
    inside(value);
    expect(nodeIds()).toHaveLength(12);
    expect(screen.getByTestId('workflow-more-rows').textContent).toBe('3 more');
    fireEvent.click(screen.getByTestId('workflow-more-rows'));
    expect(nodeIds()).toHaveLength(15);
  });

  it('is answered at its foot and stopped from its head', async () => {
    const { api } = inside(run({ approvals: [{ id: 'appr_1', nodeId: 'beta', title: 'Read beta.txt', options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }], requestedAt: 1 }] }));
    // The full run is read for its page.
    expect(api.get).toHaveBeenCalledWith('local', 'wfr_1');
    expect(stageList()).toEqual([['alpha', 'done'], ['beta', 'waiting']]);
    await act(async () => { fireEvent.click(within(screen.getByTestId('background-work-ask')).getByRole('button', { name: 'Allow once' })); });
    expect(api.answer).toHaveBeenCalledWith('local', 'wfr_1', 'appr_1', 'allow');
    expect(screen.queryByTestId('background-work-ask')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop' })); });
    expect(api.act).toHaveBeenCalledWith('local', 'wfr_1', 'stop');
    expect(screen.getByTestId('background-work-head').textContent).toContain('Stopped');
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });

  it("follows a loop: its attempt, why the last one failed, and the step at work under it", () => {
    inside(run({
      nodes: [
        { id: 'items', kind: 'loop', title: 'items', status: 'running', loop: { maxIterations: 12, until: 'all done' } },
        { id: 'pick', kind: 'step', title: 'pick', parentId: 'items', status: 'completed', iteration: 2, result: 'Item 3/12' },
        { id: 'fix', kind: 'loop', title: 'fix', parentId: 'items', status: 'running', loop: { maxIterations: 3, until: 'tests pass' } },
        { id: 'code', kind: 'step', title: 'code', parentId: 'fix', status: 'completed', iteration: 1 },
        { id: 'e2e', kind: 'step', title: 'e2e', parentId: 'fix', status: 'running', iteration: 1, rounds: [{ iteration: 0, status: 'failed', error: '2 tests failed' }] },
      ],
    }));
    const loop = screen.getByTestId('workflow-loop');
    expect(loop.textContent).toContain('attempt 2/3');
    expect(loop.textContent).toContain('2 tests failed');
    expect(nodeIds()).toContain('e2e');
  });

  it('shows the result and keeps inputs and log behind ⋯', () => {
    inside(run({
      status: 'completed', actions: [], result: '**All read.**', definition: '{"files":["alpha","beta"]}', endedAt: 950,
      nodes: [{ id: 'alpha', kind: 'step', title: 'alpha', status: 'completed', result: 'ALPHA' }], log: [{ at: 60, text: 'alpha done', nodeId: 'alpha' }],
    }));
    const result = screen.getByTestId('workflow-result');
    expect(result.textContent).toContain('All read.');
    // .prose gives it the palette's colours (proseColors.css.test.js).
    expect(result.querySelector('.prose')).toBeTruthy();
    expect(screen.queryByTestId('workflow-definition')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Inputs' }));
    expect(screen.getByTestId('workflow-definition').textContent).toBe('{"files":["alpha","beta"]}');
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Log, 1' }));
    expect(screen.getByRole('list', { name: 'Workflow messages' }).textContent).toContain('alpha done');
  });

  it('lays out a JSON result by its shape, with the text behind JSON', () => {
    inside(claudeRun({ status: 'completed', actions: [], result: '{"docs": [{"file": "/tmp/out/tokens.md", "rules": 34}, {"file": "/tmp/out/motion.md", "rules": 8}]}' }));
    const result = screen.getByTestId('workflow-result');
    expect(within(result).getAllByRole('row').map((row) => row.textContent)).toEqual(['FileRules', '/tmp/out/tokens.md34', '/tmp/out/motion.md8']);
    fireEvent.click(screen.getByRole('button', { name: 'JSON' }));
    expect(result.textContent).toContain('"rules": 34');
  });

  it('shows a report alone, the rest behind JSON', () => {
    inside(claudeRun({ status: 'completed', actions: [], result: JSON.stringify({ report: '# Findings\n\nAll read.', verdict: 'Checked twice.' }) }));
    const result = screen.getByTestId('workflow-result');
    expect(within(result).getByRole('heading', { name: 'Findings' })).toBeTruthy();
    expect(result.textContent).not.toContain('Checked twice.');
    fireEvent.click(screen.getByRole('button', { name: 'JSON' }));
    expect(result.textContent).toContain('Checked twice.');
  });

  it('says a failed run\'s reason, with Try again, on its card and inside', async () => {
    const failed = run({ parentToolCallId: 'tool-new', status: 'failed', statusDetail: 'The runtime ended', actions: ['retry'], endedAt: 90 });
    const latest = quietNodes();
    latest.root = { ...latest.root, messages: latest.root.messages.map((message) => (message.id === 'a2' ? { ...message, toolCalls: [{ id: 'tool-new', title: 'Workflow', status: 'completed' }] } : message)) };
    const { api } = setup({ nodeId: 'root' }, [failed], latest);
    expect(cards()).toEqual([['wfr_1', 'failed']]);
    expect(card('Probe').textContent).toContain('The runtime ended');
    expect(within(card('Probe')).getByRole('button', { name: 'Try again' })).toBeTruthy();
    fireEvent.click(card('Probe'));
    expect(screen.getByTestId('background-work-workflow').textContent).toContain('The runtime ended');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
    expect(api.act).toHaveBeenCalledWith('local', 'wfr_1', 'retry');
  });
});

describe('a multi-model run', () => {
  const runKey = RUN_KEY;
  const branch = (key: string, status: 'waiting' | 'running'): MultiModelRunView['threads'][number] => ({
    key, runtimeId: 'codex', providerId: null, modelId: null, reasoning: null, runtimeLabel: `Codex ${key}`, modelLabel: 'GPT-6.1 Sol',
    context: 'fresh', promptPreview: 'Weigh it.', childNodeId: 'child', steps: [{ kind: 'answer', round: 0, status, startedAt: 50 }],
  });
  function planRun(patch: Partial<MultiModelRunView> = {}): WorkflowRunDtoV1 {
    return run({
      runtime: 'michi', parentToolCallId: null, name: 'Extraction timing', nodes: [], actions: [],
      approvals: [{ id: 'appr_1', nodeId: 't1@0', title: 'Approve Bash?', detail: 'rg -n x', options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }], requestedAt: 60 }],
      multiModel: {
        version: 1, phase: 'running', title: 'Extraction timing', askPreview: 'Per turn or idle?', callerNodeId: 'root', callerMessageId: 'a1',
        callerRuntimeId: 'claude', callerRuntimeLabel: 'Claude Code', callerModelLabel: 'Opus 5.5', permissionMode: 'ask', reviewRounds: 0,
        threads: [branch('t1', 'waiting'), branch('t2', 'running')], synthesis: { status: 'pending' }, startedAt: 50,
        ...patch,
      },
    });
  }

  it('is a multi-model card, opened on the row the card was clicked at, whose pane actions close the drawer at once', () => {
    project.actions = { revealNode: vi.fn(() => true), openPanesSideBySide: vi.fn() };
    const { onClose, closeAtOnce } = setup({ nodeId: 'root', focus: { kind: 'workflow', runKey, threadKey: 't2', step: 0 } }, [planRun()]);
    const page = screen.getByTestId('background-work-multi');
    expect(screen.getByRole('heading', { name: 'Extraction timing' })).toBeTruthy();
    const rows = within(page).getAllByTestId('multi-model-row');
    expect(rows.map((entry) => entry.querySelector('button')?.getAttribute('aria-expanded'))).toEqual(['false', 'true']);

    fireEvent.click(within(rows[1]).getByRole('button', { name: 'Open branch →' }));
    expect(project.actions.revealNode).toHaveBeenCalledWith('child', { messageId: undefined });
    expect(closeAtOnce).toHaveBeenCalledTimes(1);
    fireEvent.click(within(page).getByRole('button', { name: 'Side by side' }));
    expect(project.actions.openPanesSideBySide).toHaveBeenCalledWith('root', ['child', 'child']);
    expect(closeAtOnce).toHaveBeenCalledTimes(2);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes the Replace model picker on Escape without closing the drawer', async () => {
    const failed = planRun();
    failed.multiModel!.threads[1] = { ...failed.multiModel!.threads[1], steps: [{ kind: 'answer', round: 0, status: 'failed', startedAt: 50, endedAt: 90, error: 'Boom' }] };
    const { onClose } = setup({ nodeId: 'root', focus: { kind: 'workflow', runKey } }, [failed]);
    await act(async () => { fireEvent.click(within(screen.getByTestId('multi-model-failed')).getByRole('button', { name: 'Replace model' })); });
    const name = 'Replace Codex t2 · GPT-6.1 Sol · ready models only';
    expect(screen.getByRole('dialog', { name })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('opens the row a new open request names while the card stays mounted', () => {
    const { reopen } = setup({ nodeId: 'root', focus: { kind: 'workflow', runKey, threadKey: 't2', step: 0 } }, [planRun()]);
    const expandedRows = () => within(screen.getByTestId('background-workflow-row')).getAllByTestId('multi-model-row')
      .map((entry) => entry.querySelector('button')?.getAttribute('aria-expanded'));
    expect(expandedRows()).toEqual(['false', 'true']);
    reopen({ nodeId: 'root', focus: { kind: 'workflow', runKey, threadKey: 't1', step: 0 } }, 2);
    expect(expandedRows()).toEqual(['true', 'false']);
  });

  // Where the in-chat card is read-only, its drawer card is too: navigation and approvals, no plan or run controls.
  function expectReadOnly() {
    const page = screen.getByTestId('background-work-multi');
    for (const name of ['Stop', 'Stop all', 'Retry', 'Replace model']) {
      expect(within(page).queryByRole('button', { name }), name).toBeNull();
    }
    expect(within(page).getByRole('button', { name: 'Allow once' })).toBeTruthy();
    expect(within(page).getByRole('button', { name: 'Open branch →' })).toBeTruthy();
    expect(within(page).getByRole('button', { name: 'Side by side' })).toBeTruthy();
  }

  it('is read-only for a Scheduled-only thread', () => {
    project.actions = { selectProject: vi.fn(), openPane: vi.fn(), openPaneInTree: vi.fn(), activateTree: vi.fn(), setFocusedNodeId: vi.fn(), openPanesSideBySide: vi.fn() };
    const scheduled = nodes();
    scheduled.root = { ...scheduled.root, scheduledOnlyJobId: 'job-1' };
    setup({ nodeId: 'root', focus: { kind: 'workflow', runKey, threadKey: 't2', step: 0 } }, [planRun()], scheduled);
    expectReadOnly();
  });

  it('is read-only for an archived thread', () => {
    project.actions = { selectProject: vi.fn(), openPane: vi.fn(), openPaneInTree: vi.fn(), activateTree: vi.fn(), setFocusedNodeId: vi.fn(), openPanesSideBySide: vi.fn() };
    Object.assign(project.current.trees[0], { archivedAt: 1 });
    setup({ nodeId: 'root', focus: { kind: 'workflow', runKey, threadKey: 't2', step: 0 } }, [planRun()]);
    expectReadOnly();
  });

  it('keeps the controls of a thread that is not read-only', () => {
    project.actions = { selectProject: vi.fn(), openPane: vi.fn(), openPaneInTree: vi.fn(), activateTree: vi.fn(), setFocusedNodeId: vi.fn(), openPanesSideBySide: vi.fn() };
    setup({ nodeId: 'root', focus: { kind: 'workflow', runKey, threadKey: 't2', step: 0 } }, [planRun()]);
    const page = screen.getByTestId('background-work-multi');
    for (const name of ['Allow once', 'Stop', 'Stop all']) expect(within(page).getByRole('button', { name }), name).toBeTruthy();
  });

  it('does not list a plan waiting for Start', () => {
    setup({ nodeId: 'idle' }, [{ ...planRun({ phase: 'proposed', startedAt: undefined }), nodeId: 'idle', status: 'paused', approvals: [] }]);
    expect(screen.getByText('Nothing running in this chat')).toBeTruthy();
  });

  it('is the compare skin for a Compare on the workflow engine, not a workflow card', () => {
    const compare = startedCompareRun({ nodeId: 'root' });
    setup({ nodeId: 'root', focus: { kind: 'workflow', runKey: JSON.stringify(['local', compare.id]) } }, [compare]);
    const row = screen.getByTestId('background-work-multi');
    expect(within(row).getByTestId('multi-model-card').querySelector('[data-key="synth"]')).toBeTruthy();
    expect(within(row).queryAllByTestId('workflow-stage')).toHaveLength(0);
  });
});

describe('on a phone', () => {
  const desktopWidth = window.innerWidth;
  beforeEach(() => { Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 }); });
  afterEach(() => { Object.defineProperty(window, 'innerWidth', { configurable: true, value: desktopWidth }); });

  it('is the same list with a ×, and Back goes one level up', () => {
    const { onClose } = setup({ nodeId: 'root' });
    expect(screen.getByRole('dialog', { name: 'Background work' }).hasAttribute('data-phone')).toBe(true);
    expect(rowIds()).toEqual(['wfr_1', 'old-bg', 'latest-running']);
    openRow(/^Running: Explore/);
    back();
    expect(screen.getByTestId('background-work-list')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
