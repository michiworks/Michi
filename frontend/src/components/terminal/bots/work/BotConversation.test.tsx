/** The talk with a Bot, in the real pane: its work shows as cards, and how it worked does not, live and finished. */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantBlock, ChatNodeState, ToolCallState } from '../../../../state/chatTypes';
import { isInBotMode } from '../../../../state/bots/botModeShown';
import { openDecision } from '../../../../state/bots/botDestination';
import { dispatchBotRoute, forgetBotRouteForTests, getBotRoute } from '../../../../state/bots/botRoute';
import { openWork, resetWorkStoreForTests } from '../../../../state/bots/workStore';
import { UnsentContext, UnsentStore } from '../../../../state/unsent';
import { BotConversation, type BotConversationProps } from './BotConversation';
import { fixtureSnapshot } from './workFixtures';

if (typeof CSS === 'undefined') (globalThis as any).CSS = {};
if (!(CSS as any).highlights) (CSS as any).highlights = new Map();

const idle: ChatNodeState = {
  nodeId: 'n1', chatId: null, projectId: 'p1', kind: 'chat', runtimeId: 'kiro',
  title: 't', messages: [], followUps: [], status: 'idle',
};
let mockNode = idle;
const mockProject = {
  id: 'p1', name: 'P', cwd: '/tmp/p1', chatIds: ['n1'], edges: [],
  trees: [{ id: 'tr1', rootNodeId: 'n1', createdAt: 0, lastActiveAt: 0 }],
  activeTreeId: 'tr1', artifacts: [], createdAt: 0,
};
const sendMessage = vi.fn();
const machine = vi.hoisted(() => ({ connectionId: 'remote-1', name: 'Build box', remote: true, offline: false, connecting: false, reconnect: vi.fn() }));
vi.mock('../../../../state/bots/botMachines', () => ({ useBotMachineOf: () => machine }));
const readNode = (nodeId: string) => (nodeId === 'n1' ? mockNode : undefined);

vi.mock('../../../../state/chatStore', async () => {
  const actual = await vi.importActual<any>('../../../../state/chatStore');
  const no = () => {};
  const actions = () => ({
    createContext: no, focusPane: no, closePane: no, reorderPane: no, sendMessage, retryLastTurn: no, cancelStream: no,
    createChildChat: () => Promise.resolve(), fanoutBranches: () => Promise.resolve(), setFocusedNodeId: no, switchAgent: () => Promise.resolve(),
    resolvePermission: no, addPendingComment: no, removePendingComment: no, clearPendingComments: no, queueMessage: no,
    steerMessage: () => Promise.resolve(true), dequeueMessage: no, setComposerDraft: (_: string, draft: ChatNodeState['composerDraft'] | null) => { mockNode = { ...mockNode, composerDraft: draft ?? undefined }; }, deleteContext: no, setChatPermissionMode: no,
  });
  const projects = () => ({ activeProject: mockProject, projects: [mockProject], availableModes: [], agentStatus: null, refreshAgentStatus: no });
  const panes = () => ({ focusedPane: 'n1', openPanes: ['n1'], focusNonce: 0, paneItems: {}, viewMode: 'single' as const });
  return {
    ...actual,
    useChatStore: () => ({ ...projects(), ...panes(), ...actions() }),
    useChatActions: actions,
    useOptionalChatActions: actions,
    useChatProjects: projects,
    useChatPanes: panes,
    useNodesSelector: (selector: (nodes: Record<string, ChatNodeState>) => unknown) => selector({ n1: mockNode }),
    useOptionalChatNodeReader: () => readNode,
    useStructuralSelector: (selector: (nodes: Record<string, ChatNodeState>) => unknown) => selector({ n1: mockNode }),
    useChatNodesSnapshot: () => ({ n1: mockNode }),
    useChatNode: () => mockNode,
    chatLabel: () => '',
  };
});
// A person who has both turned on: the conversation leaves them out all the same.
vi.mock('../../../../state/prefs', async () => ({
  ...await vi.importActual<any>('../../../../state/prefs'),
  usePrefs: () => ({ prefs: { fontFamily: 'sans', showThoughts: true, enableSteps: true, terminalPalette: 'michi', terminalDensity: 'compact',
    focusDim: 0, quoteMaxLines: 2, permissionMode: 'ask', globalPermissions: false } }),
}));
vi.mock('../../../MentionEditor', () => ({
  default: React.forwardRef(function MentionEditorStub(props: any, ref: any) {
    React.useImperativeHandle(ref, () => ({ focus: () => {}, editor: null }));
    return (
      <>
        <textarea placeholder={props.placeholder} value={props.value} onChange={(event) => props.onChange({ value: event.target.value, mentions: [] })} />
        <button type="button" onClick={() => props.onSubmit?.({ branch: false })}>submit</button>
      </>
    );
  }),
}));
vi.mock('../../../SelectionActions', () => ({ default: () => null }));
vi.mock('../../PaneFind', () => ({ default: () => null }));

const tool = (id: string, name: string, output: unknown): ToolCallState => ({
  id, title: `mcp__michi_internal__${name}`, status: 'completed', output: JSON.stringify(output),
});
const call = (id: string, rawOffset = 0): AssistantBlock => ({ id: `b-${id}`, kind: 'tool', toolCallId: id, section: 'answer', rawOffset });
const words = (rawText: string, streaming = false): AssistantBlock => ({ id: 'x', kind: 'answer', rawText, streaming });
const home = { taskId: 'home', title: 'Home for New Year' };
const shell: ToolCallState = { id: 'sh', title: 'Bash', kind: 'execute', status: 'completed', inputJson: '{"command":"ls fares"}', output: 'ok' };

function talk(tools: ToolCallState[], blocks: AssistantBlock[], over: Partial<ChatNodeState> = {}) {
  const streaming = over.status === 'streaming';
  mockNode = {
    ...idle, ...(streaming && { streamingStartedAt: Date.now() - 20_000 }),
    messages: [
      { id: 'u', role: 'user', text: 'Get us home', toolCalls: [] },
      { id: 'a', role: 'assistant', text: '', toolCalls: tools, blocks, streaming },
    ],
    ...over,
  };
}

let release = () => {};
async function open(over: Partial<Pick<BotConversationProps, 'as'>> = {}) {
  const props = { nodeId: 'n1', botId: 'travel', as: 'main' as const, onOpenTask: vi.fn(), onOpenRoutines: vi.fn(), onOpenMade: vi.fn(), onOpenConversation: vi.fn(), ...over };
  const unsent = new UnsentStore();
  const wrapper = ({ children }: { children: React.ReactNode }) => <UnsentContext.Provider value={unsent}>{children}</UnsentContext.Provider>;
  const view = render(<BotConversation {...props} />, { wrapper });
  await act(async () => { release = openWork(); await new Promise((done) => setTimeout(done, 20)); });
  return {
    ...props, container: view.container,
    // The mocked store tells no one, so a new callback stands for the new node.
    again: () => act(async () => { view.rerender(<BotConversation {...props} onOpenTask={vi.fn()} />); }),
  };
}
const dots = (container: HTMLElement) => container.querySelectorAll('.typing-dot').length;
const process = (container: HTMLElement) => container.querySelector('[class*="agent-line"]');

/** What the window sent to the Bots' routes. */
let sent: Array<[path: string, body: unknown]> = [];
/** The answer is refused, as when another window was first. */
let refuse = false;
let snapshot = fixtureSnapshot();
/** How far the talk was scrolled to bring a question in. */
let scrolled: number[] = [];

beforeEach(() => {
  scrolled = [];
  Object.assign(machine, { offline: false, connecting: false });
  // jsdom has no scrollBy.
  HTMLElement.prototype.scrollBy = function scrollBy(to?: ScrollToOptions | number) { scrolled.push(typeof to === 'object' ? to.top ?? 0 : 0); } as HTMLElement['scrollBy'];
  resetWorkStoreForTests();
  window.sessionStorage.clear();
  forgetBotRouteForTests();
  sendMessage.mockReset();
  sent = [];
  refuse = false;
  snapshot = fixtureSnapshot();
  const answers: Record<string, unknown> = {
    get '/bots/snapshot'() { return snapshot; },
    '/bots/travel/routines': { routines: [{ jobId: 'j1', name: 'Morning fares', schedule: 'Every morning, 8:00', enabled: true, nextRunAt: null, runs: [{ at: 1, outcome: 'nothing' }] }] },
  };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const path = String(url).replace(/^.*?\/api/, '');
    if (init?.method === 'POST' && /^\/bots\/(decisions|work)\//.test(path)) {
      sent.push([path, JSON.parse(String(init.body))]);
      if (path.endsWith('/say')) return new Response(JSON.stringify({ how: 'reading' }), { status: 200 });
      if (refuse) return new Response(JSON.stringify({ error: { code: 'conflict', message: 'Already answered' } }), { status: 409 });
      const id = path.split('/')[3];
      snapshot = {
        ...snapshot,
        decisions: snapshot.decisions.map((one) => (one.id === id ? { ...one, status: 'answered', answeredBy: 'user', answeredAt: 1, answer: one.options[0].label } : one)),
        tasks: snapshot.tasks.map((task) => (task.id === 'flights' ? { ...task, state: 'working' as const } : task)),
      };
      return new Response(JSON.stringify({ decision: snapshot.decisions.find((one) => one.id === id) }), { status: 200 });
    }
    return new Response(JSON.stringify(answers[path] ?? {}), { status: path in answers ? 200 : 404 });
  });
});
afterEach(() => { cleanup(); release(); resetWorkStoreForTests(); vi.unstubAllGlobals(); });

describe('BotConversation', () => {
  it('draws a task once in a reply that named it three times, with its steps, and opens it', async () => {
    talk([tool('1', 'open_task', home), tool('2', 'say_to_task', home), tool('3', 'task_steps', home)], [call('1'), call('2'), call('3'), words('On it.')]);
    const { onOpenTask } = await open();
    expect(screen.getByRole('list', { name: 'Tasks and routines' }).querySelectorAll('.work-card')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /^Home for New Year/ }));
    fireEvent.click(screen.getByRole('button', { name: /Gifts for the family/ }));
    expect(onOpenTask.mock.calls).toEqual([['home'], ['home', 'gifts']]);
  });

  it('opens a step’s card in its task, and a task it no longer holds by its name', async () => {
    talk([tool('1', 'say_to_task', { taskId: 'flights', title: 'Flights' }), tool('2', 'say_to_task', { taskId: 'gone', title: 'Last year' })], [call('1'), call('2')]);
    const { onOpenTask } = await open();
    fireEvent.click(screen.getByRole('button', { name: /^Flights/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Last year' }));
    expect(onOpenTask.mock.calls).toEqual([['home', 'flights'], ['gone']]);
  });

  it('draws a routine it made, which opens the routines', async () => {
    talk([tool('1', 'create_routine', { jobId: 'j1', name: 'Morning fares', schedule: { kind: 'cron' } })], [call('1')]);
    const { onOpenRoutines } = await open();
    expect(screen.getByText('Every morning, 8:00')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Morning fares' }));
    expect(onOpenRoutines).toHaveBeenCalledTimes(1);
  });

  it('says nothing of thinking and tools while they run: dots until the first word, then the word alone', async () => {
    const running = { ...shell, status: 'running' };
    const thought: AssistantBlock = { id: 't', kind: 'thinking', rawText: 'Comparing fares', streaming: true };
    const silent = /Thinking|Working|Running|Comparing|fares/;
    talk([], [thought], { status: 'streaming' });
    const { container, again } = await open();
    expect(container.textContent).not.toMatch(silent);
    expect(dots(container)).toBe(3);
    talk([running], [{ ...thought, streaming: false }, call('sh')], { status: 'streaming' });
    await again();
    expect(container.textContent).not.toMatch(silent);
    expect(dots(container)).toBe(3);
    talk([running], [{ ...thought, streaming: false }, call('sh'), words('Two are left. ', true)], { status: 'streaming' });
    await again();
    await screen.findByText(/Two are left/);
    expect(container.textContent).not.toMatch(silent);
    expect(process(container)).toBeNull();
  });

  it('says nothing of them once it is done, though the raw view of the same reply does', async () => {
    talk([shell], [{ id: 't', kind: 'thinking', rawText: 'Comparing fares' }, call('sh'), words('Two are left.')]);
    const main = await open();
    expect(screen.getByText('Two are left.')).toBeTruthy();
    expect(process(main.container)).toBeNull();
    cleanup();
    expect(process((await open({ as: 'raw' })).container)).toBeTruthy();
  });

  it('shows a task’s turns in the raw view, though its Bot started them', async () => {
    const threadMessage = { fromNodeId: 'bot-main', fromTitle: 'Travel', hop: 1 };
    talk([], [], { messages: [
      { id: 'u1', role: 'user', text: 'Find a flight home', toolCalls: [], threadMessage },
      { id: 'a1', role: 'assistant', text: 'Two are left.', toolCalls: [], blocks: [words('Two are left.')] },
      { id: 'u2', role: 'user', text: 'Look at trains too', toolCalls: [], threadMessage },
      { id: 'a2', role: 'assistant', text: 'No train runs then.', toolCalls: [], blocks: [words('No train runs then.')] },
    ] });
    await open({ as: 'raw' });
    for (const text of ['Find a flight home', 'Two are left.', 'Look at trains too', 'No train runs then.']) expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByText(/Talked with/)).toBeNull();
    cleanup();
    await open();
    expect(screen.getByText(/Talked with/)).toBeTruthy();
  });

  it.each([['Usage policy: this request was refused', undefined], ['Sign in to Claude to go on', 'auth_required' as const]])('still shows what the person has to know: %s', async (error, errorKind) => {
    talk([shell], [call('sh')], { status: 'error', error, errorKind } as Partial<ChatNodeState>);
    const { container } = await open();
    expect(container.querySelector('[class*="error-tail"], [data-testid*="error"], [role="alert"]')).toBeTruthy();
    expect(process(container)).toBeNull();
  });

  it('names its composer after the Bot, sends from it, and counts as shown', async () => {
    talk([], []);
    await open();
    const field = await screen.findByPlaceholderText('Message Travel');
    expect(isInBotMode('n1')).toBe(true);
    await act(async () => { fireEvent.change(field, { target: { value: 'No car' } }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'submit' })); });
    expect(sendMessage.mock.calls.at(-1)?.slice(0, 2)).toEqual(['n1', 'No car']);
    expect(screen.queryByRole('button', { name: /^(Model|Permissions)/ })).toBeNull();
  });

  it('says its machine is offline where the composer was, in the talk and the raw view, and connects again from there', async () => {
    talk([], []);
    machine.offline = true;
    for (const as of ['main', 'raw'] as const) {
      machine.reconnect.mockClear();
      await open({ as });
      expect(await screen.findByText('Build box is offline')).toBeTruthy();
      expect(screen.queryByPlaceholderText('Message Travel')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
      expect(machine.reconnect).toHaveBeenCalledTimes(1);
      cleanup();
      release();
    }
    machine.connecting = true;
    await open();
    expect(await screen.findByRole('button', { name: 'Connecting…' })).toBeTruthy();
  });

  it('has what happened since the last visit on top, in the talk only', async () => {
    talk([], []);
    await open();
    expect(screen.getByRole('region', { name: 'Since you left, 1' })).toBeTruthy();
    cleanup();
    await open({ as: 'raw' });
    expect(screen.queryByRole('region', { name: /^Since you left/ })).toBeNull();
  });
});

describe('BotConversation: what a Bot asks', () => {
  const FLIGHT = /^Needs you: Flights/, SITTER = /^Needs you: Cat sitter/;
  const row = (name: RegExp) => screen.getByRole('button', { name });
  const press = (name: RegExp) => act(async () => { fireEvent.click(row(name)); });
  const question = () => screen.queryByRole('region', { name: /flight home|deposit/ });
  const asked = () => question()?.querySelector('h1, h2, h3, h4')?.textContent;
  // A field with words has no placeholder; the composer around it keeps its name.
  const field = () => document.querySelector<HTMLTextAreaElement>('.bot-composer textarea')!;
  const composer = () => document.querySelector('.bot-composer')!.getAttribute('aria-label');
  const type = (value: string) => act(async () => { fireEvent.change(field(), { target: { value } }); });
  const submit = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'submit' })); });
  const answerFlight = async () => {
    fireEvent.click(screen.getByRole('radio', { name: /^07:15/ }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Book it' })); });
  };
  const openHome = async () => {
    dispatchBotRoute({ type: 'bot', botId: 'travel' });
    talk([tool('1', 'open_task', home)], [call('1'), words('On it.')]);
    const view = await open();
    await screen.findByPlaceholderText('Message Travel');
    return view;
  };

  it('opens in its row, one at a time, and shuts with another press; the task’s page stays where it was', async () => {
    const { onOpenTask } = await openHome();
    await press(FLIGHT);
    expect(asked()).toBe('Which flight home?');
    await press(SITTER);
    expect(row(FLIGHT).getAttribute('aria-expanded')).toBe('false');
    expect(asked()).toBe('Pay Yuki a ¥8,000 deposit?');
    await press(SITTER);
    expect(question()).toBeNull();
    expect(getBotRoute().decisionId).toBeNull();
    expect(onOpenTask).not.toHaveBeenCalled();
  });

  it('leaves what is on the right as it is, and stays when that closes', async () => {
    await openHome();
    await act(async () => { dispatchBotRoute({ type: 'made', pageId: 'plan', botId: 'travel' }); });
    await press(FLIGHT);
    expect(getBotRoute().side).toEqual([{ kind: 'made', pageId: 'plan' }]);
    await act(async () => { dispatchBotRoute({ type: 'close' }); });
    expect(question()).toBeTruthy();
  });

  it('sends the words typed under it to its task; the Bot’s own unsent words wait, and so do its', async () => {
    await openHome();
    await type('For the Bot');
    await press(FLIGHT);
    expect(composer()).toBe('Or say it your way');
    expect(field().value).toBe('');
    await type('The later one');
    await press(FLIGHT);
    expect(composer()).toBe('Message Travel');
    expect(field().value).toBe('For the Bot');
    await press(FLIGHT);
    expect(field().value).toBe('The later one');
    await submit();
    expect(sent).toEqual([['/bots/work/flights/say', { text: 'The later one', decisionId: 'd-flight' }]]);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(screen.getByRole('list', { name: 'What you said' }).textContent).toContain('The later one');
    expect(field().value).toBe('');
  });

  it('opens the next one once the answer is taken, and hands it the keyboard', async () => {
    await openHome();
    await press(FLIGHT);
    screen.getByRole('radio', { name: /^07:15/ }).focus();
    await answerFlight();
    expect(sent).toEqual([['/bots/decisions/d-flight/answer', { option: 1 }]]);
    await waitFor(() => expect(asked()).toBe('Pay Yuki a ¥8,000 deposit?'));
    expect(screen.queryByRole('button', { name: FLIGHT })).toBeNull();
    expect(question()!.contains(document.activeElement)).toBe(true);
  });

  it.each(['the question', 'the Bot'])('opens no other while words for %s are unsent', async (whom) => {
    await openHome();
    if (whom === 'the Bot') mockNode = { ...mockNode, composerDraft: { value: 'And a hotel', mentions: [] } as unknown as ChatNodeState['composerDraft'] };
    await press(FLIGHT);
    if (whom === 'the question') await type('Wait, ');
    await answerFlight();
    await waitFor(() => expect(getBotRoute().decisionId).toBeNull());
    expect(question()).toBeNull();
    expect(row(SITTER).getAttribute('aria-expanded')).toBe('false');
  });

  it('opens no other when it was answered somewhere else', async () => {
    await openHome();
    await press(FLIGHT);
    const { reloadWork } = await import('../../../../state/bots/workStore');
    snapshot = { ...snapshot, decisions: snapshot.decisions.map((one) => (one.id === 'd-flight' ? { ...one, status: 'answered', answeredBy: 'user', answeredAt: 1, answer: 'x' } : one)) };
    await act(async () => { await reloadWork(); });
    await waitFor(() => expect(getBotRoute().decisionId).toBeNull());
    expect(question()).toBeNull();
  });

  it('stays open and says so when the answer did not get through', async () => {
    refuse = true;
    await openHome();
    await press(FLIGHT);
    await answerFlight();
    expect(asked()).toBe('Which flight home?');
    expect(question()!.querySelector('[role="alert"]')?.textContent).toBeTruthy();
    expect(getBotRoute().decisionId).toBe('d-flight');
  });

  it('opens the task’s page for a question whose reply turned out to have no card', async () => {
    snapshot = { ...snapshot, tasks: snapshot.tasks.map((task) => (task.id === 'home' ? { ...task, from: { nodeId: 'n-travel', messageId: 'a' } } : task)) };
    dispatchBotRoute({ type: 'bot', botId: 'travel' });
    talk([], [words('On it.')]);
    await open();
    await act(async () => { openDecision(snapshot.decisions.find((one) => one.id === 'd-flight')!); });
    await waitFor(() => expect(getBotRoute().side).toEqual([expect.objectContaining({ kind: 'task', taskId: 'home', stepId: 'flights' })]));
  });

  describe('the line over the composer', () => {
    /** Where each question's row is; the talk shows 0 to 800, and an open row is 300 tall. */
    let at: Record<string, number> = {};
    const line = () => document.querySelector<HTMLElement>('.ask-line');
    const shown = () => (line()?.dataset.shown === undefined ? null : line()!.textContent);
    const scrollTo = async (next: Record<string, number>, container: HTMLElement) => {
      at = next;
      await act(async () => {
        container.querySelector('.terminal-pane__transcript')!.dispatchEvent(new Event('scroll'));
        await new Promise((done) => setTimeout(done, 40));
      });
    };
    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const id = this.dataset.question;
        return id ? new DOMRect(0, at[id] ?? 0, 600, this.dataset.open === undefined ? 40 : 300) : new DOMRect(0, 0, 600, 800);
      });
    });
    afterEach(() => { vi.restoreAllMocks(); });

    it('shows while every row that asks is out of sight, with how many there are, and leaves with the first one back', async () => {
      const { container } = await openHome();
      await scrollTo({ 'd-flight': 300, 'd-sitter': -500 }, container);
      expect(shown()).toBeNull();
      expect(line()!.tabIndex).toBe(-1);
      await scrollTo({ 'd-flight': -400, 'd-sitter': -300 }, container);
      expect(shown()).toContain('Which flight home?2');
      expect(container.querySelector('.bot-talk')!.hasAttribute('data-asking')).toBe(true);
      fireEvent.click(line()!);
      expect(getBotRoute().decisionId).toBe('d-flight');
    });

    it('shows for an open one with less than 60px of it left, though another row is in sight', async () => {
      const { container } = await openHome();
      await scrollTo({ 'd-flight': 100, 'd-sitter': 500 }, container);
      await press(FLIGHT);
      const fade = parseFloat(container.querySelector<HTMLElement>('.terminal-pane__transcript')!.style.scrollPaddingTop) || 0;
      await scrollTo({ 'd-flight': fade - 235, 'd-sitter': 500 }, container);
      expect(shown()).toBeNull();
      await scrollTo({ 'd-flight': fade - 245, 'd-sitter': 500 }, container);
      expect(shown()).toBe('Needs you: Which flight home?');
    });

    it('scrolls only as far as an opened question needs', async () => {
      const { container } = await openHome();
      await scrollTo({ 'd-flight': 100, 'd-sitter': 620 }, container);
      await press(FLIGHT);
      expect(scrolled).toEqual([]);
      await press(SITTER);
      expect(scrolled).toEqual([120]);
      // What was said is listed at its end.
      scrolled = [];
      await type('Ask her first');
      await submit();
      expect(scrolled.length).toBeGreaterThan(0);
    });

    it('is not there when nothing waits', async () => {
      snapshot = { ...snapshot, decisions: [] };
      const { container } = await openHome();
      await scrollTo({}, container);
      expect(line()).toBeNull();
      expect(container.querySelector('.bot-talk')!.hasAttribute('data-asking')).toBe(false);
    });
  });
});
