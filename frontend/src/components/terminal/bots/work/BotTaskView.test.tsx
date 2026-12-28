/** A task's page on the window's data: what is typed, answered and seen. */
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Editor } from '@tiptap/react';
import { withWorkState, type BotsSnapshot, type WorkTask } from 'michi-shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../MentionEditor';
import { isInBotMode } from '../../../../state/bots/botModeShown';
import { openWork, reloadWork, resetWorkStoreForTests } from '../../../../state/bots/workStore';
import { BotTaskView, type BotTaskViewProps } from './BotTaskView';
import { fixtureSnapshot } from './workFixtures';

const machine = vi.hoisted(() => ({ connectionId: 'remote-1', name: 'Build box', remote: true, offline: false, connecting: false, reconnect: vi.fn() }));
vi.mock('../../../../state/bots/botMachines', () => ({ useBotMachineOf: () => machine }));

const createBlankChild = vi.hoisted(() => vi.fn());
vi.mock('../../../../state/chatStore', async (original) => ({
  ...await original<object>(), useChatActions: () => ({ createBlankChild }), useOptionalChatProjects: () => null,
}));

interface Request { line: string; body: any; answer: (body: unknown, status?: number) => Promise<void> }
let requests: Request[];
const all = (line: string) => requests.filter((request) => request.line === line);
const last = (line: string) => {
  const found = all(line).at(-1);
  if (!found) throw new Error(`Not sent: ${line}. Sent: ${requests.map((request) => request.line).join(', ')}`);
  return found;
};
const SEEN = 'POST /bots/seen';

/** The fixture with some of its rows changed, its states computed again. */
function snapshot(changes: Record<string, Partial<WorkTask>> = {}, asks = true): BotsSnapshot {
  const base = fixtureSnapshot();
  const decisions = asks ? base.decisions : [];
  return { ...base, decisions, tasks: withWorkState(base.tasks.map((task) => ({ ...task, ...changes[task.id] })), {
    openDecision: new Map(decisions.filter((one) => one.status === 'open' && one.taskId).map((one) => [one.taskId!, one.id])),
    busyNodes: new Set(['n-show']), activeTurns: new Set(['t-gifts', 't-move']),
  }) };
}

let release = () => {};
async function open(first: BotsSnapshot | null, over: Partial<BotTaskViewProps> = {}) {
  const calls = { onOpenConversation: vi.fn(), onClose: vi.fn() };
  release = openWork();
  const draw = (more: Partial<BotTaskViewProps> = {}) => <BotTaskView taskId="home" {...calls} {...over} {...more} />;
  const view = render(draw());
  if (first) await act(async () => { await last('GET /bots/snapshot').answer(first); });
  return { ...calls, unmount: view.unmount, to: (more: Partial<BotTaskViewProps>) => view.rerender(draw(more)) };
}
const read = async (next: BotsSnapshot) => {
  await act(async () => { void reloadWork(); });
  await act(async () => { await last('GET /bots/snapshot').answer(next); });
};
async function field() {
  const box = await screen.findByRole('textbox') as HTMLElement & { editor?: Editor };
  await waitFor(() => expect(box.editor).toBeTruthy());
  return box as HTMLElement & { editor: Editor };
}
async function say(text: string) {
  const box = await field();
  await act(async () => { box.editor.commands.insertContent(text); });
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
  return box;
}
const words = () => within(screen.getByRole('list', { name: 'What you said' })).getAllByRole('listitem').map((one) => one.textContent);
const opened = () => screen.getAllByRole('button', { expanded: true }).map((one) => one.querySelector('.task-step__title')?.textContent).filter(Boolean);
const press = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 5)); });

beforeEach(() => {
  resetWorkStoreForTests();
  requests = [];
  machine.offline = false;
  createBlankChild.mockReset().mockResolvedValue('new');
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => new Promise((resolve) => {
    requests.push({
      line: `${init?.method ?? 'GET'} ${String(url).replace(/^.*?\/api/, '')}`,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      answer: async (body, status = 200) => { resolve(new Response(JSON.stringify(body), { status })); await new Promise((done) => setTimeout(done)); },
    });
  }));
});
afterEach(async () => {
  cleanup();
  await new Promise((done) => setTimeout(done, 5));
  release();
  resetWorkStoreForTests();
  vi.unstubAllGlobals();
});

describe('what is typed', () => {
  it('shows at once, then says how it was taken, and is one word once the task holds it', async () => {
    await open(snapshot({}, false));
    const box = await say('Mum comes too');
    expect(words()).toEqual(['YouMum comes tooReading…']);
    expect(box.textContent).toBe('');
    expect(last('POST /bots/work/home/say').body).toEqual({ text: 'Mum comes too' });
    await act(async () => { await last('POST /bots/work/home/say').answer({ how: 'after_action' }); });
    expect(words()).toEqual(['YouMum comes tooReads it right after checking what ships by the 26th']);
    const said = { id: 'w9', text: 'Mum comes too', at: Date.now(), by: 'user' as const, turnId: null };
    await read(snapshot({ home: { words: [said] } }, false));
    expect(words()).toEqual(['YouMum comes tooReads it right after checking what ships by the 26th']);
    // Read, and answered rather than put into the text: the answer stays in view.
    await read(snapshot({ home: { words: [{ ...said, turnId: 't1', reply: 'Then we need three seats.' }] } }, false));
    expect(words()).toEqual(['YouMum comes tooThen we need three seats.']);
  });

  it('comes back to the field with the reason when it does not get through', async () => {
    await open(snapshot({}, false));
    const box = await say('Mum comes too');
    await act(async () => { await last('POST /bots/work/home/say').answer({ error: 'nope' }, 503); });
    await waitFor(() => expect(box.textContent).toContain('Mum comes too'));
    expect(document.querySelector('.mention-editor-placeholder')).toBeNull();
    expect(screen.queryByRole('list', { name: 'What you said' })).toBeNull();
    expect(screen.getByRole('alert').textContent).toBeTruthy();
    // Sent again, the reason leaves.
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(all('POST /bots/work/home/say')).toHaveLength(2);
  });

  it('carries the id of the open question, that of the step it was opened at first', async () => {
    const { to } = await open(snapshot());
    expect(screen.getByRole('group', { name: 'Or say it your way' })).toBeTruthy();
    await say('The early one');
    expect(last('POST /bots/work/flights/say').body).toEqual({ text: 'The early one', decisionId: 'd-flight' });
    to({ stepId: 'sitter' });
    await say('Ask for less');
    expect(last('POST /bots/work/sitter/say').body).toEqual({ text: 'Ask for less', decisionId: 'd-sitter' });
  });

  it('waits while its machine is offline', async () => {
    machine.offline = true;
    await open(snapshot({}, false));
    expect(screen.getByText('Build box is offline')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('goes to the Bot that is picked, at the step it works on', async () => {
    await open(snapshot(), { taskId: 'drafts' });
    const face = (name: string) => within(screen.getByRole('group', { name: 'Speak to' })).getByRole('button', { name });
    expect(face('Builder').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(face('Frontend'));
    expect(screen.getByRole('group', { name: 'Message Frontend' })).toBeTruthy();
    await say('Above the field');
    fireEvent.click(face('Tester'));
    await say('Try Linux first');
    expect(requests.filter((one) => one.line.endsWith('/say')).map((one) => one.line)).toEqual(['POST /bots/work/show/say', 'POST /bots/work/drafts/say']);
  });
});

describe('what is answered', () => {
  it('leaves the card usable, with the reason, when it does not get through', async () => {
    await open(snapshot());
    fireEvent.click(screen.getByRole('radio', { name: /07:15/ }));
    await press('Book it');
    expect(last('POST /bots/decisions/d-flight/answer').body).toEqual({ option: 1 });
    await act(async () => { await last('POST /bots/decisions/d-flight/answer').answer({ error: 'nope' }, 503); });
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect((screen.getByRole('radio', { name: /07:15/ }) as HTMLInputElement).checked).toBe(true);
    await press('Book it');
    expect(all('POST /bots/decisions/d-flight/answer')).toHaveLength(2);
  });
});

describe('what is seen', () => {
  const ids = { taskIds: ['drafts', 'repro', 'save', 'show', 'move', 'test', 'join'], decisionIds: ['d-steps'] };

  it('is told when the page is left, not while it is open', async () => {
    const { unmount } = await open(snapshot(), { taskId: 'drafts' });
    await read(snapshot({ drafts: { detail: 'New words.', detailWas: 'Old words.' } }));
    await settle();
    expect(all(SEEN)).toEqual([]);
    unmount();
    await settle();
    expect(all(SEEN).map((one) => one.body)).toEqual([ids]);
  });

  it('is told when another task takes its place, and when the window goes', async () => {
    const { to } = await open(snapshot(), { taskId: 'drafts' });
    to({ taskId: 'ring' });
    await settle();
    expect(all(SEEN).map((one) => one.body)).toEqual([ids]);
    await act(async () => { await last(SEEN).answer({}); });
    window.dispatchEvent(new Event('pagehide'));
    expect(all(SEEN).map((one) => one.body.taskIds)).toEqual([ids.taskIds, ['ring']]);
  });

  it('is not told by React mounting the page twice', async () => {
    release = openWork();
    render(<StrictMode><BotTaskView taskId="drafts" onOpenConversation={() => {}} onClose={() => {}} /></StrictMode>);
    await act(async () => { await last('GET /bots/snapshot').answer(snapshot()); });
    await settle();
    expect(all(SEEN)).toEqual([]);
  });
});

describe('the page', () => {
  it('keeps the rows the person opened and closed as the tree changes, a second Bot joining included', async () => {
    await open(snapshot());
    expect(opened()).toEqual(['Flights', 'Cat sitter']);
    await press(/Agree on the dates/);
    await press(/Cat sitter/);
    await read(snapshot({ gifts: { botId: 'front' } }));
    expect(document.querySelector('.task-room')).toBeTruthy();
    expect(opened()).toEqual(['Agree on the dates', 'Flights']);
  });

  it('stays, with what is open in it, when the task leaves the snapshot', async () => {
    const done = snapshot({ home: { outcome: 'done', result: 'All booked.' } }, false);
    await open(done);
    await press(/5 steps/);
    await press(/Agree on the dates/);
    const tree = done.tasks.filter((one) => one.id === 'home' || one.parentId === 'home');
    await read({ ...done, tasks: done.tasks.filter((one) => !tree.includes(one)) });
    expect(opened()).toEqual(['Agree on the dates']);
    await act(async () => { await last('GET /bots/work/home').answer({ tasks: tree, decisions: [], talk: [] }); });
    expect(opened()).toEqual(['Agree on the dates']);
  });

  it('counts the task’s conversation as shown', async () => {
    const { unmount } = await open(snapshot());
    expect(isInBotMode('n-home')).toBe(true);
    unmount();
    expect(isInBotMode('n-home')).toBe(false);
  });

  it('stops at once, and says so when it could not', async () => {
    await open(snapshot());
    await press('Stop');
    expect(screen.getByRole('button', { name: 'Go on' })).toBeTruthy();
    await act(async () => { await last('POST /bots/work/home/halt').answer({ error: 'nope' }, 503); });
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
  });

  it('branches from the task’s own conversation, and says so when it could not', async () => {
    await open(snapshot());
    createBlankChild.mockRejectedValueOnce(new Error('no parent'));
    await press('Branch');
    expect(createBlankChild).toHaveBeenCalledWith('n-home');
    expect(screen.getByRole('alert').textContent).toBe('Couldn’t branch.');
  });

  it('says it is loading, that it could not be read, and that it is gone', async () => {
    const { onClose } = await open(null, { taskId: 'old' });
    expect(screen.getByRole('status', { name: 'Loading task…' })).toBeTruthy();
    await act(async () => { await last('GET /bots/snapshot').answer(snapshot()); });
    await act(async () => { await last('GET /bots/work/old').answer({}, 500); });
    expect(screen.getByRole('alert').textContent).toBe('Couldn’t load this task.');
    await press('Retry');
    await act(async () => { await last('GET /bots/snapshot').answer(snapshot()); });
    await act(async () => { await last('GET /bots/work/old').answer({}, 404); });
    expect(screen.getByText('This task is gone.')).toBeTruthy();
    await press('Close');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('lists what the task and its steps made, not what its Bot made elsewhere', async () => {
    const made = [['pg-task', 'n-home'], ['pg-step', 'n-flights'], ['pg-other', 'n-norway'], ['pg-chat', 'n-travel']]
      .map(([id, nodeId]) => ({ id, nodeId, title: id, botId: 'travel', workspaceId: 'w-michi', file: null, updatedAt: 1 }));
    await open({ ...snapshot(), made });
    expect(within(screen.getByRole('group', { name: 'Made' })).getAllByRole('button').map((one) => one.textContent)).toEqual(['pg-taskPage', 'pg-stepPage']);
  });
});
