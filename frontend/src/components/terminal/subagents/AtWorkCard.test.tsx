import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentRunStatus, AgentRunWaitingReason, type AgentRunDtoV1, type AgentRunInteractionDtoV1, type BackgroundTaskInfo } from 'michi-shared';
import * as agentDomain from '../../../state/agentDomain';
import { agentResourceKey } from '../../../state/agentIdentity';
import type { ChatNodeState, SubagentInfo, ToolCallState } from '../../../state/chatTypes';
import { DEFAULT_PREFS } from '../../../state/prefs';
import * as workflowDomain from '../../../state/workflowDomain';
import { readBackgroundTaskOutput, stopBackgroundTask } from '../../../services/api/workflowRuns';
import { OPEN_BACKGROUND_WORK_EVENT, type OpenBackgroundWorkDetail } from '../backgroundWork/backgroundWorkEvents';
import { PaneMessageList } from '../PaneMessageList';
import * as runActions from '../agentRuns/useRunActions';
import { FindQueryContext, usePaneFindFolds } from '../findFolds';
import { AtWorkCard, COMMAND_DONE_HOLD_MS } from './AtWorkCard';
import { MessageSubagentsMeta } from './SubagentRoster';

vi.mock('../../MarkdownContent', () => ({ default: ({ text }: { text: string }) => <span>{text}</span> }));
vi.mock('../../../services/api/workflowRuns', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../services/api/workflowRuns')>(),
  readBackgroundTaskOutput: vi.fn(async () => ({ output: 'one\ntwo\nthree\nfour\nfive\n\u001b[32msix\u001b[0m\n', totalBytes: 30, truncated: false })),
  stopBackgroundTask: vi.fn(async () => undefined),
}));

const faces = vi.hoisted(() => ({ drawn: 0 }));
vi.mock('../backgroundWork/WorkFace', async (importOriginal) => {
  const real = await importOriginal<typeof import('../backgroundWork/WorkFace')>();
  return { ...real, WorkFace: (props: Parameters<typeof real.WorkFace>[0]) => { faces.drawn += 1; return real.WorkFace(props); } };
});

const START = Date.UTC(2026, 11, 24, 5, 0, 0);
const agent = (sessionId: string, patch: Partial<SubagentInfo> = {}): SubagentInfo => ({
  sessionId, sessionName: '', agentName: 'Explore', initialQuery: '', description: `Check ${sessionId}`, status: 'terminated', background: true,
  group: '', dependsOn: [], parentToolCallId: `t-${sessionId}`, startedAt: START, ...patch,
});
const done = (sessionId: string, patch: Partial<SubagentInfo> = {}) => agent(sessionId, { outcome: 'completed', endedAt: START + 240_000, ...patch });
const failed = (sessionId: string, patch: Partial<SubagentInfo> = {}) => agent(sessionId, { outcome: 'failed', endedAt: START + 120_000, error: 'Context limit reached\ntrace', ...patch });
const task = (taskId: string, patch: Partial<BackgroundTaskInfo> = {}): BackgroundTaskInfo => ({
  taskId, kind: 'shell', description: `Run ${taskId}`, command: `make ${taskId}`, status: 'running', startedAt: START, live: true, ...patch,
});

let tasks: readonly BackgroundTaskInfo[] = [];
function withTasks(next: readonly BackgroundTaskInfo[]) {
  tasks = next;
  vi.spyOn(workflowDomain, 'useBackgroundTasks').mockReturnValue(() => tasks);
}

const cards = () => screen.queryAllByTestId('at-work-card');
const rows = () => screen.queryAllByTestId('at-work-row');
/** Each seat as [mark, name, second line]. */
const said = () => rows().map((row) => {
  return [row.dataset.mark, row.querySelector('.seat__title')!.textContent, row.querySelector('.seat__second')?.textContent ?? null];
});
/** What a seat opened to. */
const body = (row: HTMLElement) => document.getElementById(row.getAttribute('aria-controls')!)!;
const more = () => [...document.querySelectorAll('.seat-more')].map((line) => line.textContent);
const head = (name: string) => screen.getByRole('button', { name: new RegExp(name) });

function drawerRequests() {
  const opened: OpenBackgroundWorkDetail[] = [];
  const listener = (event: Event) => opened.push((event as CustomEvent<OpenBackgroundWorkDetail>).detail);
  window.addEventListener(OPEN_BACKGROUND_WORK_EVENT, listener);
  cleanups.push(() => window.removeEventListener(OPEN_BACKGROUND_WORK_EVENT, listener));
  return opened;
}

const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('AtWorkCard', () => {
  it('lists agents and commands in launch order, with what runs now and why one failed', () => {
    withTasks([task('sync', { startedAt: START + 1_000 })]);
    render(<AtWorkCard nodeId="n1" workspaceId="ws" agents={[
      agent('a', { currentTool: 'Read settings.ts' }), failed('b', { startedAt: START + 3_000 }), done('c', { startedAt: START + 2_000, result: 'Two found' }),
    ]} />);
    expect(said()).toEqual([
      ['running', 'Check a', 'Read settings.ts'],
      ['running', 'Run sync', null],
      ['done', 'Check c', 'Two found'],
      ['failed', 'Check b', 'Context limit reached'],
    ]);
    expect(screen.getByRole('region', { name: '3 agents, 1 background command' })).toBeTruthy();
    // Still dots, no spinner and no pulse (UX-AG-03).
    expect(cards()[0].querySelector('[data-spinner], .term-dot-i--run')).toBeNull();
  });

  it('with more than six, seats what is not done and folds the done ones to a line of faces', () => {
    withTasks([]);
    render(<AtWorkCard nodeId="n1" workspaceId="ws" agents={[...['a', 'b', 'c', 'd', 'e'].map((id) => done(id)), failed('f'), agent('g'), agent('h')]} />);
    expect(said().map(([, name]) => name)).toEqual(['Check f', 'Check g', 'Check h']);
    expect(more()).toEqual(['5 done']);
    expect(document.querySelectorAll('.seat-more .bgw-face[data-state="done"]')).toHaveLength(5);
    fireEvent.click(screen.getByRole('button', { name: '5 done' }));
    expect(said().map(([, name]) => name).slice(3)).toEqual(['Check a', 'Check b', 'Check c', 'Check d', 'Check e']);
    // The keyboard goes on from the first seat it opened, and back to the line.
    expect(document.activeElement).toBe(head('Check a'));
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(rows()).toHaveLength(3);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '5 done' }));
  });

  it('seats at most six, and counts the rest by state with at most twelve faces a line', () => {
    withTasks([]);
    const many = (state: typeof done, name: string, count: number) => Array.from({ length: count }, (_, i) => state(`${name}${i}`));
    render(<AtWorkCard nodeId="n1" workspaceId="ws" agents={[...many(done, 'd', 14), ...many(agent, 'r', 9), failed('f')]} />);
    expect(said().map(([mark]) => mark)).toEqual(['failed', 'running', 'running', 'running', 'running', 'running']);
    expect(more()).toEqual(['4 running', '14 done']);
    expect([...document.querySelectorAll('.seat-more')].map((line) => line.querySelectorAll('.bgw-face').length)).toEqual([4, 12]);
  });

  it('keeps every seat in its place at six, whatever becomes of it', () => {
    withTasks([]);
    const six = [done('a'), agent('b'), failed('c'), done('d'), agent('e'), agent('f')];
    render(<AtWorkCard nodeId="n1" workspaceId="ws" agents={six} />);
    expect(said().map(([, name]) => name)).toEqual(six.map(({ sessionId }) => `Check ${sessionId}`));
    expect(more()).toEqual([]);
  });

  it('is the ground itself with one seat', () => {
    withTasks([]);
    const view = render(<AtWorkCard nodeId="n1" agents={[agent('a')]} />);
    expect(cards()[0].dataset.solo).toBe('');
    view.unmount();
    render(<AtWorkCard nodeId="n1" agents={[agent('a'), agent('b')]} />);
    expect(cards()[0].dataset.solo).toBeUndefined();
  });

  it('unfolds the done ones while find looks for what one of them found', async () => {
    withTasks([]);
    function Finding({ query }: { query: string }) {
      const find = usePaneFindFolds(true);
      const { onSearch } = find;
      React.useEffect(() => onSearch(query), [onSearch, query]);
      return <FindQueryContext.Provider value={find.query}><AtWorkCard nodeId="n1" agents={[...['a', 'b', 'c', 'd', 'e'].map((id) => done(id, { result: `Report ${id}` })), agent('g'), agent('h')]} /></FindQueryContext.Provider>;
    }
    const view = render(<Finding query="nothing" />);
    await act(async () => {});
    expect(rows()).toHaveLength(2);
    view.rerender(<Finding query="report d" />);
    await act(async () => {});
    expect(rows()).toHaveLength(7);
    view.rerender(<Finding query="nothing" />);
    await act(async () => {});
    expect(rows()).toHaveLength(2);
  });

  it('opens an agent in place on its latest three steps, and the drawer from there', () => {
    withTasks([]);
    const opened = drawerRequests();
    const step = (n: number, patch = {}) => ({ id: `s${n}`, kind: 'tool' as const, title: `Read ${n}.ts`, toolKind: 'Read', detail: `${n}.ts`, status: 'completed', startedAt: START, endedAt: START + 8_000, ...patch });
    render(<AtWorkCard nodeId="n1" workspaceId="ws" agents={[agent('a', { activity: [step(1), step(2), step(3), step(4)] }), failed('b', { activity: [step(9)] }), done('c', { result: '## Found\n- **two** readers' })]} />);
    expect(screen.queryByText('Read 4.ts')).toBeNull();
    fireEvent.click(head('Check a'));
    const steps = within(screen.getByRole('list', { name: 'Latest steps' })).getAllByRole('listitem');
    expect(steps.map((item) => item.firstChild!.textContent)).toEqual(['Read 2.ts', 'Read 3.ts', 'Read 4.ts']);
    expect(opened).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'View details' }));
    expect(opened).toEqual([{ nodeId: 'n1', focus: { kind: 'subagent', sessionId: 'a' } }]);
    fireEvent.click(head('Check b'));
    expect(body(rows()[1]).querySelector('.at-work__words')?.textContent).toBe('Context limit reached\ntrace');
    expect(body(rows()[1]).textContent).toContain('Read 9.ts');
    // Its runtime started it: nothing here stops it or opens it as a chat.
    expect(screen.queryByRole('button', { name: /^(Stop|Open as chat)$/ })).toBeNull();
    fireEvent.click(head('Check c'));
    expect(body(rows()[2]).querySelector('.at-work__words')?.textContent).toBe('Found\ntwo readers');
  });

  it('reads a command\'s output only once its row is open, and shows its last lines', async () => {
    withTasks([task('build')]);
    const opened = drawerRequests();
    render(<AtWorkCard nodeId="n1" workspaceId="ws" tail={{ streaming: false }} />);
    expect(readBackgroundTaskOutput).not.toHaveBeenCalled();
    fireEvent.click(head('Run build'));
    expect((await screen.findByLabelText('Latest output')).textContent).toBe('two\nthree\nfour\nfive\nsix');
    // What was read stays on its seat once it is shut.
    expect(said()).toEqual([['running', 'Run build', 'six']]);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(stopBackgroundTask).toHaveBeenCalledWith('ws', 'n1', 'build');
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'View details' }));
    expect(opened).toEqual([{ nodeId: 'n1', focus: { kind: 'command', taskId: 'build' } }]);
  });

  it('counts a running time in whole seconds', () => {
    vi.useFakeTimers({ now: START + 192_000 });
    withTasks([task('build')]);
    render(<AtWorkCard nodeId="n1" workspaceId="ws" tail={{ streaming: false }} />);
    const time = () => rows()[0].querySelector('.seat__end')!.firstElementChild!.textContent;
    expect(time()).toBe('3m 12s');
    const drawn = faces.drawn;
    act(() => { vi.advanceTimersByTime(2_000); });
    expect(time()).toBe('3m 14s');
    // Only the time: a tick renders no seat.
    expect(faces.drawn).toBe(drawn);
  });

  it('keeps a completed command\'s check for a moment, and drops a failed one at once', () => {
    vi.useFakeTimers({ now: START + 60_000 });
    withTasks([task('a'), task('b'), task('c')]);
    const card = () => <AtWorkCard nodeId="n1" workspaceId="ws" tail={{ streaming: false }} />;
    // The lookup is new when a feed changes; the memoized card reads it on its own render.
    const view = render(<React.Fragment key="1">{card()}</React.Fragment>);
    withTasks([task('a', { status: 'completed', endedAt: START + 61_000 }), task('b', { status: 'failed', endedAt: START + 61_000 }), task('c')]);
    act(() => { vi.advanceTimersByTime(0); });
    view.rerender(<React.Fragment key="1"><AtWorkCard nodeId="n1" workspaceId="ws" tail={{ streaming: false }} agents={[agent('x')]} /></React.Fragment>);
    expect(said().map(([mark, name]) => [mark, name])).toEqual([['running', 'Check x'], ['running', 'Run c'], ['done', 'Run a']]);
    act(() => { vi.advanceTimersByTime(COMMAND_DONE_HOLD_MS); });
    expect(said().map(([, name]) => name)).toEqual(['Check x', 'Run c']);
  });

  it('marks a Run that waits for your approval and says for what', () => {
    withTasks([]);
    const identity = { backendConnectionId: 'local', id: 'run-1' };
    const key = agentResourceKey(identity);
    const value = {
      id: 'run-1', title: 'Map the prefs', status: AgentRunStatus.Waiting, waitingReason: AgentRunWaitingReason.Permission, task: 'Map', createdAt: START, startedAt: START,
      completedAt: null, latestEventSeq: 0, resultBundle: null, executionEnvironment: { kind: 'git_worktree' }, effectiveDefinition: { name: 'exec', runtimeProfile: { runtimeId: 'codex', modelId: null } },
    } as unknown as AgentRunDtoV1;
    const request = { id: 'i1', kind: 'permission', status: 'pending', request: { title: 'npm test' } } as unknown as AgentRunInteractionDtoV1;
    vi.spyOn(agentDomain, 'useOptionalAgentDomain').mockReturnValue({
      state: { ...agentDomain.initialAgentDomainState, runs: { [key]: { backendConnectionId: 'local', value } }, interactionsByRun: { [key]: [request] } },
      loadRuns: vi.fn(), reconcileRun: vi.fn(async () => {}), subscribeWorkspace: vi.fn(), cancel: vi.fn(), dispatch: vi.fn(),
    } as agentDomain.AgentDomainContextValue);
    render(<AtWorkCard nodeId="n1" agents={[agent('agent-run:local:run-1')]} />);
    expect(said()).toEqual([['waiting', 'Map the prefs', 'Waiting for you: npm test']]);
    // Opened, it stops by the drawer's handler; Open as chat is in the drawer only.
    const stop = vi.fn();
    vi.spyOn(runActions, 'useStopRun').mockReturnValue({ stop, stopping: false, error: { headline: 'Couldn’t confirm the stop', detail: 'offline' } });
    fireEvent.click(head('Map the prefs'));
    expect(within(body(rows()[0])).getAllByRole('button').map((button) => button.textContent)).toEqual(['Stop', 'View details']);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(stop).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert').textContent).toContain('Couldn’t confirm the stop');
  });
});

describe('the count of the done', () => {
  it('leads with at most six of their faces', () => {
    const roster = Array.from({ length: 8 }, (_, i) => done(`d${i}`));
    render(<MessageSubagentsMeta subagents={roster} />);
    const meta = screen.getByTestId('message-subagents-meta');
    expect(meta.querySelectorAll('.bot-face')).toHaveLength(6);
    expect(meta.textContent).toBe('8 agents');
  });
});

describe('the one card of a conversation', () => {
  const call = (id: string): ToolCallState => ({ id: `t-${id}`, title: 'Agent', kind: 'tool', status: 'completed', detail: JSON.stringify({ subagent_type: 'Explore', description: `Check ${id}` }) });
  const conversation = (agents: SubagentInfo[], patch: Partial<ChatNodeState> = {}): ChatNodeState => ({
    nodeId: 'n1', kind: 'chat', chatId: null, projectId: 'ws', status: 'idle', messagesLoaded: true, followUps: [],
    messages: [
      { id: 'u1', role: 'user', text: 'Look.', toolCalls: [] },
      { id: 'a1', role: 'assistant', text: 'They are looking.', toolCalls: agents.map(({ sessionId }) => call(sessionId)), subagents: agents },
    ],
    ...patch,
  });
  const list = (node: ChatNodeState) => (
    <PaneMessageList node={node} prefs={DEFAULT_PREFS} contentStyle={{}} streaming={node.status === 'streaming'}
      onRetryTurn={() => {}} onContinueFollowUp={() => {}} onBranchFollowUp={() => {}} />
  );
  const placed = () => cards().map((card) => card.closest<HTMLElement>('[data-msg-id]')?.dataset.msgId ?? 'tail');

  it('takes the commands in under the reply while its agents are at work, and stands at the end with commands only', () => {
    withTasks([task('sync')]);
    const view = render(list(conversation([agent('a'), agent('b')])));
    expect(placed()).toEqual(['a1']);
    expect(rows()).toHaveLength(3);
    // The agents' launch lines are not drawn beside it.
    expect(screen.queryByTestId('agent-stack')).toBeNull();
    view.unmount();

    render(list(conversation([done('a'), done('b')])));
    expect(placed()).toEqual(['tail']);
    expect(said().map(([, name]) => name)).toEqual(['Run sync']);
    expect(screen.getByTestId('message-subagents-meta').textContent).toBe('2 agents');
    // The card no longer has them: their calls have their folded line back.
    expect(screen.getByTestId('agent-stack').textContent).toContain('Started 2 agents');
  });

  it('keeps the line of an agent the card does not show', () => {
    withTasks([]);
    // An earlier turn waited for `w`; the newest one started `b`.
    const earlier = conversation([agent('w', { background: undefined, outcome: 'completed', result: 'Two readers' })]);
    const [ask, first] = earlier.messages;
    const newest = conversation([agent('b')]).messages.map((message) => ({ ...message, id: `${message.id}-next` }));
    render(list({ ...earlier, messages: [ask, first, ...newest] }));
    expect(said().map(([, name]) => name)).toEqual(['Check b']);
    const lines = screen.getAllByTestId('subagent-card');
    expect(lines).toHaveLength(1);
    expect(lines[0].textContent).toContain('Two readers');
  });

  it('has a seat for each agent the streaming turn waits for, with no line among its steps', () => {
    withTasks([]);
    const waited = ['a', 'b'].map((id) => agent(id, { background: undefined, status: 'working' }));
    render(list(conversation([], { status: 'streaming', subagents: waited, messages: [
      { id: 'u1', role: 'user', text: 'Look.', toolCalls: [] },
      { id: 'a1', role: 'assistant', text: '', streaming: true, subagents: waited, toolCalls: ['a', 'b'].map((id) => ({ ...call(id), status: 'in_progress' })),
        blocks: ['a', 'b'].map((id) => ({ id: `b-${id}`, kind: 'tool', toolCallId: `t-${id}`, section: 'answer', rawOffset: 0 })) },
    ] })));
    expect(placed()).toEqual(['a1']);
    expect(said().map(([, name]) => name)).toEqual(['Check a', 'Check b']);
    expect(screen.queryByTestId('agent-stack')).toBeNull();
    expect(screen.queryByTestId('subagent-card')).toBeNull();
    // Its seats' marks are still: the activity row is the one turn signal (UX-AG-03).
    expect(screen.getAllByText(/^Working/)).toHaveLength(1);
  });

  it('while a reply streams, stands on no commands alone and leaves the activity row as the one turn signal', () => {
    withTasks([task('sync')]);
    const turn = (messages: ChatNodeState['messages'], subagents?: SubagentInfo[]) => conversation([], { status: 'streaming', messages, subagents });
    const view = render(list(turn([{ id: 'u1', role: 'user', text: 'Look.', toolCalls: [] }, { id: 'a1', role: 'assistant', text: '', toolCalls: [], streaming: true }])));
    expect(cards()).toHaveLength(0);
    view.unmount();

    const working = agent('a', { status: 'working' });
    render(list(turn([
      { id: 'u1', role: 'user', text: 'Look.', toolCalls: [] },
      { id: 'a1', role: 'assistant', text: '', toolCalls: [call('a')], subagents: [working], streaming: true, blocks: [{ id: 'b1', kind: 'tool', toolCallId: 't-a', section: 'answer', rawOffset: 0 }] },
    ], [working])));
    expect(placed()).toEqual(['a1']);
    expect(screen.getAllByText(/^Working/)).toHaveLength(1);
  });

  it('stands at the end while its reply is folded into another thread\'s turns', () => {
    withTasks([task('sync')]);
    const base = conversation([]);
    render(list({ ...base, messages: [
      ...base.messages,
      { id: 'u2', role: 'user', text: 'The mock is ready.', toolCalls: [], threadMessage: { fromNodeId: 'other', fromTitle: 'Mock review', hop: 1 } },
      { id: 'a2', role: 'assistant', text: 'Noted.', toolCalls: [call('a')], subagents: [agent('a')] },
    ] }));
    expect(placed()).toEqual(['tail']);
    expect(said().map(([, name]) => name)).toEqual(['Check a', 'Run sync']);
  });
});
