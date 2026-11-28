import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { blockSubmissionSignature, CHAT_INTERACTIVE_BLOCK_TYPES, type BlockSubmission } from 'michi-shared';
import type { AssistantBlock } from '../../state/chatTypes';
import { ChatBlocksHostContext, ChatBlocksView, type ChatBlocksHost, type DrawnBlockSets } from './ChatBlocksView';
import type { ChatBlockFollowUps, ReplyFollowUps } from './chatBlocks/chatBlockFollowUps';
import { SEND_GRACE_MS } from './chatBlocks/useChatBlockAnswer';

const api = vi.hoisted(() => ({
  stored: [] as BlockSubmission[],
  list: vi.fn(),
  create: vi.fn(),
}));
vi.mock('../../services/api/blockSubmissions', () => ({
  listBlockSubmissions: api.list,
  createBlockSubmission: api.create,
}));
const jump = vi.hoisted(() => vi.fn());
vi.mock('../../state/sourceNav/sourceNav', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../state/sourceNav/sourceNav')>()), requestMessageJump: jump }));

afterEach(() => { cleanup(); jump.mockReset(); api.stored = []; api.list.mockReset(); api.create.mockReset(); vi.restoreAllMocks(); });

const FORM = { type: 'form', id: 'cb-form', title: 'Details', prompt: 'Plan my trip', fields: [
  { key: 'city', label: 'City', type: 'text', required: true },
  { key: 'nights', label: 'Nights', type: 'number', unit: 'nights' },
] };
const POLL = { type: 'poll', id: 'cb-poll', question: 'Which day?', options: ['Monday', 'Tuesday'] };
const CHOICE = { type: 'choice', id: 'cb-choice', question: 'Seat?', options: ['Window', 'Aisle'] };
const ACTIONS = { type: 'actions', id: 'cb-actions', buttons: [{ label: 'Book it', prompt: 'Book the trip' }] };
const stat = (id: string, label: string, value: string) => ({ type: 'stat', id, label, value });

let setCount = 0;
const shown = (blocks: unknown[], title = 'Trip'): AssistantBlock => ({ id: `a-1-b-${setCount++}`, kind: 'blocks', title, fallbackText: title, blocks });

function draw(host: ChatBlocksHost | null, blocks: AssistantBlock[] = [shown([FORM, POLL, CHOICE, ACTIONS])], live = false, drawn?: DrawnBlockSets) {
  return render(<ChatBlocksHostContext.Provider value={host}><ChatBlocksView blocks={blocks} messageId="a-1" live={live} drawn={drawn} /></ChatBlocksHostContext.Provider>);
}
const card = (name: string) => screen.getByRole('group', { name });
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const reply = (extra: Partial<ReplyFollowUps>): ChatBlockFollowUps => ({
  replies: new Map([['a-1', { usersAfter: 0, queued: new Set<string>(), ...extra }]]), streaming: false,
});
/** A card's answers as text, label → value (AnswerList). */
const answerRows = (el: HTMLElement) => [...el.querySelectorAll('.t-cb-kv dt')].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]);

describe('ChatBlocksView', () => {
  it('draws each block a person answers as a card of its own, under one title, and display blocks in the reply’s flow', () => {
    const { container } = draw({ nodeId: 'n', send: () => true }, [shown([
      FORM, POLL, CHOICE, ACTIONS, stat('s1', 'Budget left', '$420'), stat('s2', 'Booked', '2 / 3'),
      { type: 'keyvalue', id: 'kv', items: [{ key: 'Hotel', value: 'Inn' }] },
    ])]);
    // The set's title names the region; the agent's lead-in heads it, so it is not drawn again.
    const region = screen.getByRole('region', { name: 'Trip' });
    expect(within(region).queryByText('Trip')).toBeNull();
    for (const name of ['Details', 'Which day?', 'Seat?', 'Actions']) expect(card(name)).toBeTruthy();
    expect([...container.querySelectorAll('[data-block-id]')].map((el) => el.getAttribute('data-block-id')))
      .toEqual(['cb-form', 'cb-poll', 'cb-choice', 'cb-actions', 's1', 's2', 'kv']);
    // A card waiting on the person carries the Needs you chip (the buttons too: their header says Next step), and no yellow dot.
    expect(container.querySelectorAll('.t-cb-card .run-chip')).toHaveLength(4);
    expect(container.querySelectorAll('.t-cb-dot')).toHaveLength(0);
    expect(within(card('Actions')).getByText('Next step')).toBeTruthy();
    // Stats that come together sit in one row, with no frame of their own.
    expect(container.querySelectorAll('.t-cb-stats')).toHaveLength(1);
    expect(container.querySelectorAll('.t-cb-stats .t-cb-stat')).toHaveLength(2);
    expect(container.querySelector('.michi-doc-metric')).toBeNull();
    expect(screen.getByText('Inn')).toBeTruthy();
    expect(container.querySelector('[data-michi-block="unknown"]')).toBeNull();
  });

  it('draws as a card each type the backend reads as waiting on the person (the shared list), and no other', () => {
    const asks: Record<string, unknown> = { form: FORM, poll: POLL, choice: CHOICE, actions: ACTIONS };
    const { container } = draw({ nodeId: 'n', send: () => true }, [shown([
      ...CHAT_INTERACTIVE_BLOCK_TYPES.map((type) => asks[type] ?? { type, id: `cb-${type}` }),
      stat('s1', 'Budget left', '$420'), { type: 'keyvalue', id: 'kv', items: [{ key: 'Hotel', value: 'Inn' }] },
    ])]);
    expect([...container.querySelectorAll('.t-chat-blocks__card')].map((el) => el.getAttribute('data-block-id')))
      .toEqual(CHAT_INTERACTIVE_BLOCK_TYPES.map((type) => `cb-${type}`));
    // A type added to the list needs a card of its own here, not the one-line fallback.
    expect(container.querySelector('.t-chat-blocks__card [data-michi-block="unknown"]')).toBeNull();
  });

  it('sends a vote, a pick, a press and a form as the person’s message, naming the block each answers', () => {
    const send = vi.fn((_text: string, _answer?: unknown) => true);
    draw({ nodeId: 'n', send });
    fireEvent.click(screen.getByRole('radio', { name: 'Tuesday' }));
    fireEvent.click(within(card('Which day?')).getByRole('button', { name: 'Vote' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Aisle' }));
    fireEvent.click(within(card('Seat?')).getByRole('button', { name: 'Send' }));
    fireEvent.click(screen.getByRole('button', { name: /^Book it/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'City' }), { target: { value: ' Paris ' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Nights' }), { target: { value: '3' } });
    fireEvent.click(within(card('Details')).getByRole('button', { name: 'Send' }));
    expect(send.mock.calls.map(([text]) => text)).toEqual([
      'For “Which day?” I pick: Tuesday',
      'For “Seat?” I pick: Aisle',
      'Book the trip',
      'Plan my trip\n\n{"city":"Paris","nights":3}',
    ]);
    expect(send.mock.calls.map(([, answer]) => answer)).toEqual([
      { messageId: 'a-1', blockId: 'cb-poll', title: 'Which day?' },
      { messageId: 'a-1', blockId: 'cb-choice', title: 'Seat?' },
      { messageId: 'a-1', blockId: 'cb-actions', title: 'Book it' },
      { messageId: 'a-1', blockId: 'cb-form', title: 'Details' },
    ]);
    // Each card is now what was sent, in place: no controls to send it again.
    expect(screen.getAllByText(/^Submitted ·/)).toHaveLength(4);
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(within(card('Which day?')).getByText('Tuesday')).toBeTruthy();
    // The buttons card shows only the one pressed, as the answer to its Next step.
    expect(within(card('Next step')).getByText('Book it')).toBeTruthy();
    expect(within(card('Next step')).getByText('Next step')).toBeTruthy();
    // A form is its title's row with every answer under it, label → value.
    expect(answerRows(card('Details'))).toEqual([['City', 'Paris'], ['Nights', '3 nights']]);
  });

  it('takes the person’s own words for any pick: in place of a choice’s option, after a poll’s, and in a form’s select and multiselect', () => {
    const send = vi.fn((_text: string, _answer?: unknown) => true);
    const form = { type: 'form', id: 'cb-own', title: 'Launch', prompt: 'Plan it', fields: [
      { key: 'region', label: 'Region', type: 'select', options: ['NA', 'EU'] },
      { key: 'tags', label: 'Tags', type: 'multiselect', options: ['Red', 'Blue'] },
      { key: 'gamma', label: 'Gamma', type: 'select', options: ['Off', 'On'] },
    ] };
    draw({ nodeId: 'n', send }, [shown([CHOICE, { ...POLL, multi: true }, form])]);

    const seat = within(card('Seat?'));
    fireEvent.click(seat.getByRole('radio', { name: 'Aisle' }));
    fireEvent.change(seat.getByRole('textbox', { name: 'Other' }), { target: { value: ' Exit row ' } });
    // One pick: typing drops the option; picking one again sets the words aside, and coming back to them takes them again.
    expect(seat.getByRole<HTMLInputElement>('radio', { name: 'Aisle' }).checked).toBe(false);
    fireEvent.click(seat.getByRole('radio', { name: 'Window' }));
    expect(seat.getByRole('textbox', { name: 'Other' }).closest('.t-cb-own')!.hasAttribute('data-on')).toBe(false);
    fireEvent.focus(seat.getByRole('textbox', { name: 'Other' }));
    expect(seat.getByRole<HTMLInputElement>('radio', { name: 'Window' }).checked).toBe(false);
    fireEvent.click(seat.getByRole('button', { name: 'Send' }));

    // A poll of several picks names its options' group as its card: the card is the outer one.
    const day = within(screen.getAllByRole('group', { name: 'Which day?' })[0]);
    expect(day.getByRole<HTMLButtonElement>('button', { name: 'Vote' }).disabled).toBe(true);
    fireEvent.change(day.getByRole('textbox', { name: 'Other' }), { target: { value: 'Friday' } });
    fireEvent.click(day.getByRole('checkbox', { name: 'Monday' }));
    fireEvent.click(day.getByRole('button', { name: 'Vote' }));

    const launch = within(card('Launch'));
    expect(launch.queryByRole('textbox', { name: 'Region: Other' })).toBeNull();
    fireEvent.change(launch.getByRole('combobox', { name: 'Region' }), { target: { value: 'own' } });
    const region = launch.getByRole('textbox', { name: 'Region: Other' });
    expect(document.activeElement).toBe(region);
    fireEvent.change(region, { target: { value: ' NA + JP ' } });
    fireEvent.change(launch.getByRole('combobox', { name: 'Gamma' }), { target: { value: 'own' } });
    fireEvent.change(launch.getByRole('combobox', { name: 'Gamma' }), { target: { value: '1' } });
    fireEvent.click(launch.getByRole('checkbox', { name: 'Blue' }));
    fireEvent.change(launch.getByRole('textbox', { name: 'Other' }), { target: { value: 'Green' } });
    fireEvent.click(launch.getByRole('button', { name: 'Send' }));

    expect(send.mock.calls.map(([text]) => text)).toEqual([
      'For “Seat?” I pick: Exit row',
      'For “Which day?” I pick: Monday, Friday',
      'Plan it\n\n{"region":"NA + JP","tags":["Blue","Green"],"gamma":"On"}',
    ]);
    expect(within(card('Seat?')).getByText('Exit row')).toBeTruthy();
    expect(within(card('Which day?')).getByText('Monday, Friday')).toBeTruthy();
    expect(answerRows(card('Launch'))).toEqual([['Region', 'NA + JP'], ['Tags', 'Blue, Green'], ['Gamma', 'On']]);
  });

  it('sends a form with empty fields as empty, required or not, and shows a dash for them', () => {
    const send = vi.fn((_text: string) => true);
    draw({ nodeId: 'n', send }, [shown([FORM])]);
    expect(screen.queryByText('*')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(send).toHaveBeenCalledExactlyOnceWith('Plan my trip\n\n{"city":"","nights":null}', expect.anything(), expect.any(Function));
    expect(answerRows(card('Details'))).toEqual([['City', '—'], ['Nights', '—']]);
  });

  it('turns back a value it cannot read beside its field, and moves focus there', () => {
    const send = vi.fn((_text: string) => true);
    draw({ nodeId: 'n', send }, [shown([{ type: 'form', id: 'f', title: 'When', prompt: 'Book it', fields: [
      { key: 'n', label: 'Nights', type: 'number', help: 'Whole nights' },
      { key: 't', label: 'Leave at', type: 'time' },
    ] }])]);
    const nights = screen.getByRole('textbox', { name: 'Nights' });
    fireEvent.change(nights, { target: { value: 'two' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Leave at' }), { target: { value: '25:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(send).not.toHaveBeenCalled();
    // The error takes the help's place, so nothing below it moves.
    expect(screen.getByText('Enter a number')).toBeTruthy();
    expect(screen.queryByText('Whole nights')).toBeNull();
    expect(screen.getByText('Use HH:mm, such as 09:30')).toBeTruthy();
    expect(nights.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(nights);
    fireEvent.change(nights, { target: { value: '2' } });
    expect(screen.queryByText('Enter a number')).toBeNull();
    // A time typed loosely is read as HH:mm.
    fireEvent.change(screen.getByRole('textbox', { name: 'Leave at' }), { target: { value: '745' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(send).toHaveBeenCalledExactlyOnceWith('Book it\n\n{"n":2,"t":"07:45"}', expect.anything(), expect.any(Function));
  });

  it('words its chrome in English when the agent wrote the card in Chinese', () => {
    const send = vi.fn((_text: string) => true);
    draw({ nodeId: 'n', send }, [shown([{ type: 'poll', id: 'zh', question: '哪天出发？', options: ['周日晚上', '周一一早'] }])]);
    const zh = card('哪天出发？');
    expect(within(zh).getByText('Sends your pick')).toBeTruthy();
    expect(within(zh).getByRole('button', { name: 'Skip' })).toBeTruthy();
    fireEvent.click(within(zh).getByRole('radio', { name: '周一一早' }));
    fireEvent.click(within(zh).getByRole('button', { name: 'Vote' }));
    expect(send).toHaveBeenCalledWith('For “哪天出发？” I pick: 周一一早', expect.anything(), expect.any(Function));
    expect(within(card('哪天出发？')).getByText(/^Submitted ·/)).toBeTruthy();
  });

  it('is a preview where the thread cannot answer: what each card asks, as plain text, with no controls and a quiet line saying so', () => {
    for (const host of [{ nodeId: 'n' }, null]) {
      const { container, unmount } = draw(host, [shown([FORM, POLL, CHOICE, ACTIONS])]);
      expect(container.querySelectorAll('.t-chat-blocks button, .t-chat-blocks input, .t-chat-blocks select')).toHaveLength(0);
      expect([...card('Which day?').querySelectorAll('li')].map((li) => li.textContent)).toEqual(['Monday', 'Tuesday']);
      // A button with words of its own shows them after its label.
      expect([...card('Actions').querySelectorAll('li')].map((li) => li.textContent)).toEqual(['Book it — Book the trip']);
      expect(within(card('Actions')).getByText('Next step')).toBeTruthy();
      expect(answerRows(card('Details'))).toEqual([['City', '—'], ['Nights', '—']]);
      expect(within(card('Details')).getByText('Form · 2 fields')).toBeTruthy();
      // Nothing waits on the person here: no chip, no status line, and each card says it cannot be answered here.
      expect(container.querySelector('.run-chip')).toBeNull();
      expect(container.querySelector('[role="status"]')).toBeNull();
      expect(container.querySelector('[data-disabled]')).toBeNull();
      expect(screen.getAllByText('Can’t answer here')).toHaveLength(4);
      unmount();
    }
  });

  it('takes no focus when it appears', () => {
    const before = document.activeElement;
    draw({ nodeId: 'n', send: () => true });
    expect(document.activeElement).toBe(before);
  });

  it('enters once, only when it arrives while its reply streams (MO-01)', () => {
    const set = shown([POLL]);
    const section = () => document.querySelector('.t-chat-blocks') as HTMLElement;
    const live = { nodeId: 'n', send: () => true };
    // New to the reply's record of what it has drawn: it arrives.
    const drawn = new Set<string>();
    const first = draw(live, [set], true, drawn);
    expect(section().style.opacity).toBe('0');
    first.unmount();
    // Drawn again by the same reply (the turn's fold): settled.
    const again = draw(live, [set], true, drawn);
    expect(section().style.opacity).toBe('1');
    again.unmount();
    // Held by the reply when it was drawn (a reload, a thread opened while its turn runs), or with no record: settled.
    for (const record of [new Set([set.id]), undefined]) {
      const held = draw(live, [set], true, record);
      expect(section().style.opacity).toBe('1');
      held.unmount();
    }
    // A stored reply: settled.
    draw(live, [shown([POLL])], false, new Set());
    expect(section().style.opacity).toBe('1');
  });
});

describe('ChatBlocksView: how a card reads what the agent wrote', () => {
  it('heads each card with a kicker saying what kind it is, and the Needs you chip at its right', () => {
    draw({ nodeId: 'n', send: () => true }, [shown([FORM, POLL, { ...POLL, id: 'cb-many', question: 'Which days?', multi: true }, CHOICE, ACTIONS])]);
    // A poll of several picks names its options' group too: the card is the outer one.
    const kicker = (name: string) => screen.getAllByRole('group', { name })[0].querySelector('.t-cb-meta > .t-cb-kicker')!.textContent;
    expect(['Details', 'Which day?', 'Which days?', 'Seat?', 'Actions'].map(kicker))
      .toEqual(['Form · 2 fields', 'Poll', 'Poll · pick any', 'Choice', 'Next step']);
    for (const name of ['Details', 'Which day?', 'Actions']) expect(card(name).querySelector('.t-cb-meta > .run-chip')!.textContent).toBe('Needs you');
    // A Next step has no title: the reply's lead-in asks what it answers.
    expect(card('Actions').querySelector('.t-cb-title')).toBeNull();
  });

  it('titles a long question with its ask and puts what it says around it under it', () => {
    const question = 'Settings has grown to forty rows across six groups, and people say they cannot find what they changed last week. Which way should we shrink the page?';
    draw({ nodeId: 'n', send: () => true }, [shown([{ type: 'poll', id: 'cb-long', question, options: ['Fold groups', 'Two columns'] }])]);
    const poll = card('Which way should we shrink the page?');
    expect(poll.querySelector('.t-cb-title')!.textContent).toBe('Which way should we shrink the page?');
    expect(poll.querySelector('.t-q-context')!.textContent).toContain('Settings has grown to forty rows');
  });

  it('shows an option as its name over its description and tags the recommended one, yet stores and sends it as written', async () => {
    api.list.mockImplementation(async () => api.stored);
    api.create.mockImplementation(async (_c: string, _w: string, input: { blockId: string; signature: string; value: unknown; text: string }) => {
      const submission = { ...input, submittedAt: Date.now() };
      api.stored.push(submission);
      return { status: 'created', submission };
    });
    const send = vi.fn((_text: string, _answer?: unknown) => true);
    const options = ['分组折叠：每组默认只显示 3 项常用设置', '两栏布局：左侧分组导航固定（推荐）', '10:30 开会'];
    draw({ nodeId: 'n', workspaceId: 'ws', connectionId: 'local', send }, [shown([{ type: 'choice', id: 'cb-zh', question: '按哪种方式压缩？', options }])]);
    await flush();
    const zh = within(card('按哪种方式压缩？'));
    const two = zh.getByRole('radio', { name: '两栏布局' });
    expect([...two.getAttribute('aria-describedby')!.split(' ')].map((ref) => document.getElementById(ref)!.textContent)).toEqual(['Recommended', '左侧分组导航固定']);
    expect(two.closest('.t-cb-opt')!.querySelector('.t-cb-rec')!.textContent).toBe('Recommended');
    // A time is never split as a name and its description.
    expect(zh.getByRole('radio', { name: '10:30 开会' })).toBeTruthy();
    // Descriptions make them tiles on the card's columns, not a row of short ones.
    const tiles = card('按哪种方式压缩？').querySelector<HTMLElement>('.t-cb-opts')!;
    expect(tiles.hasAttribute('data-flow')).toBe(false);
    expect(tiles.style.getPropertyValue('--cb-at2')).toBe('2');
    expect(tiles.style.getPropertyValue('--cb-at4')).toBe('4');
    fireEvent.click(two);
    fireEvent.click(zh.getByRole('button', { name: 'Send' }));
    await flush();
    expect(api.create).toHaveBeenCalledWith('local', 'ws', expect.objectContaining({ value: 1, text: 'For “按哪种方式压缩？” I pick: 两栏布局：左侧分组导航固定（推荐）' }));
    expect(send).toHaveBeenCalledExactlyOnceWith('For “按哪种方式压缩？” I pick: 两栏布局：左侧分组导航固定（推荐）', expect.anything(), expect.any(Function),
      expect.any(Promise));
    // The receipt names the pick as its tile did, the option as written on hover.
    const answer = card('按哪种方式压缩？').querySelector('.t-cb-row__a')!;
    expect(answer.textContent).toBe('两栏布局');
    expect(answer.getAttribute('title')).toBe(options[1]);
  });

  it('lays short options in a row at their own width', () => {
    draw({ nodeId: 'n', send: () => true }, [shown([POLL])]);
    const tiles = card('Which day?').querySelector<HTMLElement>('.t-cb-opts')!;
    expect(tiles.hasAttribute('data-flow')).toBe(true);
    // The own answer is one more tile of the row.
    expect([...tiles.children].map((el) => el.classList.contains('t-cb-own'))).toEqual([false, false, true]);
  });

  it('shows what each Next step sends in full, line breaks kept, on cards evened into columns; buttons that send their label are a row', () => {
    const prompt = 'Implement B in its own worktree.\nRun the tests, then commit to dev with a long message that never fits on one line of a narrow pane';
    const buttons = Array.from({ length: 6 }, (_, i) => ({ label: `Plan ${i + 1}`, prompt: i === 0 ? prompt : `Do plan ${i + 1}` }));
    draw({ nodeId: 'n', send: () => true }, [shown([{ type: 'actions', id: 'cb-six', buttons }, { type: 'actions', id: 'cb-short', buttons: [{ label: 'Yes', prompt: 'Yes' }, { label: 'No', prompt: 'No' }] }])]);
    const [six, short] = screen.getAllByRole('group', { name: 'Actions' });
    const acts = six.querySelector<HTMLElement>('.t-cb-acts')!;
    expect(acts.querySelector('.t-cb-act__prompt')!.textContent).toBe(prompt);
    // Six where four fit go three and three.
    expect([acts.style.getPropertyValue('--cb-at3'), acts.style.getPropertyValue('--cb-at4')]).toEqual(['3', '3']);
    expect(acts.hasAttribute('data-flow')).toBe(false);
    // No border and no indicator: these send on a press.
    expect(six.querySelector('.t-cb-act .t-cb-ind')).toBeNull();
    const row = short.querySelector<HTMLElement>('.t-cb-acts')!;
    expect(row.hasAttribute('data-flow')).toBe(true);
    expect(row.querySelector('.t-cb-act__prompt')).toBeNull();
  });
});

describe('ChatBlocksView with the thread’s block submissions', () => {
  const host = (send?: (text: string, answer?: unknown) => boolean, followUps?: ChatBlockFollowUps): ChatBlocksHost =>
    ({ nodeId: 'n', workspaceId: 'ws', connectionId: 'local', ...(send ? { send } : {}), ...(followUps ? { followUps } : {}) });
  const storing = () => api.create.mockImplementation(async (_c: string, _w: string, input: { blockId: string; signature: string; value: unknown; text: string }) => {
    const submission = { blockId: input.blockId, signature: input.signature, value: input.value, text: input.text, submittedAt: Date.now() };
    api.stored.push(submission);
    return { status: 'created', submission };
  });
  /** What the `call`th send was told to wait for before its message goes: the answer being stored. */
  const storeWait = (send: { mock: { calls: unknown[][] } }, call = 0) => send.mock.calls[call][3] as Promise<boolean>;
  const pollSubmission = (extra: Partial<BlockSubmission> = {}): BlockSubmission =>
    ({ blockId: 'cb-poll', signature: blockSubmissionSignature(POLL), value: [1], text: 'For “Which day?” I pick: Tuesday', submittedAt: Date.now() - 10 * 60_000, ...extra });

  it('sends an answer as it stores it under this reply, the message waiting for the store, then shows it in place and takes the focus, after a remount too', async () => {
    api.list.mockImplementation(async () => api.stored);
    storing();
    const send = vi.fn((_text: string, _answer?: unknown) => true);
    const first = draw(host(send), [shown([POLL])]);
    await flush();
    // The read is no longer aborted on unmount: it lands in the shared resource cache (2dea5525d).
    expect(api.list).toHaveBeenCalledWith('local', 'ws', { kind: 'chat', nodeId: 'n', messageId: 'a-1' });
    fireEvent.click(screen.getByRole('radio', { name: 'Tuesday' }));
    const vote = screen.getByRole('button', { name: 'Vote' });
    vote.focus();
    fireEvent.click(vote);
    // Sending: the button says so, keeps its place and its focus.
    expect(vote.getAttribute('aria-busy')).toBe('true');
    expect(document.activeElement).toBe(vote);
    await flush();
    expect(api.create).toHaveBeenCalledWith('local', 'ws', {
      host: { kind: 'chat', nodeId: 'n', messageId: 'a-1' }, blockId: 'cb-poll', signature: blockSubmissionSignature(POLL),
      value: [1], text: 'For “Which day?” I pick: Tuesday',
    });
    expect(send).toHaveBeenCalledExactlyOnceWith('For “Which day?” I pick: Tuesday', { messageId: 'a-1', blockId: 'cb-poll', title: 'Which day?' },
      expect.any(Function), expect.any(Promise));
    await expect(storeWait(send)).resolves.toBe(true);
    expect(screen.queryByRole('button', { name: 'Vote' })).toBeNull();
    expect(document.activeElement).toBe(card('Which day?'));
    first.unmount();

    draw(host(send, reply({ usersAfter: 1 })), [shown([POLL])]);
    await flush();
    expect(within(card('Which day?')).getByText(/^Submitted ·/)).toBeTruthy();
    expect(within(card('Which day?')).getByText('Tuesday')).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('flows the fields at their own widths, words across the row and a checkbox beside its label; submitted, every field is listed under the title', async () => {
    const form = { type: 'form', id: 'cb-owners', title: 'Owners', prompt: 'Assign', fields: [
      ...['a', 'b'].map((key) => ({ key, label: key, type: 'select', options: ['Ann', 'Bo'] })),
      { key: 'due', label: 'Due', type: 'date' },
      { key: 'n', label: 'Reviewers', type: 'number', min: 1, max: 5 },
      { key: 'ok', label: 'Confirmed', type: 'checkbox', help: 'Tell the owners' },
      { key: 'note', label: 'Note', type: 'textarea' },
    ] };
    api.list.mockImplementation(async () => api.stored);
    const first = draw(host(() => true), [shown([form])]);
    await flush();
    const owners = card('Owners');
    expect(within(owners).getByText('Form · 6 fields')).toBeTruthy();
    // One flow of fields, no columns: each says how wide it lays out.
    const fields = owners.querySelector<HTMLElement>('.t-cb-form')!;
    expect([...fields.children].map((el) => el.getAttribute('data-size'))).toEqual(['select', 'select', 'short', 'short', 'auto', 'full']);
    // A checkbox is the native box with its label beside it, its help under them.
    const box = within(owners).getByRole<HTMLInputElement>('checkbox', { name: 'Confirmed' });
    expect(box.type).toBe('checkbox');
    expect([...box.closest('.t-cb-check')!.children].map((el) => el.tagName)).toEqual(['INPUT', 'SPAN']);
    expect(document.getElementById(box.getAttribute('aria-describedby')!)!.textContent).toBe('Tell the owners');
    // A number shows its range inside its box, and reads it with the box.
    const reviewers = within(owners).getByRole('textbox', { name: 'Reviewers' });
    expect(reviewers.closest('.t-cb-num')!.querySelector('.t-cb-num__range')!.textContent).toBe('1–5');
    expect(reviewers.getAttribute('aria-describedby')!.split(' ').map((ref) => document.getElementById(ref)!.textContent)).toEqual(['1–5']);
    first.unmount();

    api.stored = [{ blockId: 'cb-owners', signature: blockSubmissionSignature(form),
      value: { a: 'Ann', b: 'Bo', due: '2026-12-01', n: 2, ok: true, note: 'Soon\nand often' }, text: 'Assign', submittedAt: Date.now() }];
    const answered = draw(host(() => true, reply({ usersAfter: 1 })), [shown([form])]);
    await flush();
    const receipt = card('Owners');
    expect(receipt.getAttribute('data-row')).toBe('stack');
    expect(within(receipt).getByText(/^Submitted ·/)).toBeTruthy();
    expect(answerRows(receipt)).toEqual([['a', 'Ann'], ['b', 'Bo'], ['Due', '2026-12-01'], ['Reviewers', '2'], ['Confirmed', 'Yes'], ['Note', 'Soon\nand often']]);
    expect(within(receipt).queryByRole('textbox')).toBeNull();
    answered.unmount();

    // Stored but not sent: the same list in a tinted box, and no ✓.
    api.stored = [{ ...api.stored[0], submittedAt: Date.now() - 10 * 60_000 }];
    draw(host(() => true, reply({})), [shown([form])]);
    await flush();
    const failed = card('Owners');
    expect(failed.querySelector('.t-cb-picked .t-cb-kv')).toBeTruthy();
    expect(failed.querySelector('.t-cb-check')).toBeNull();
    expect(within(failed).getByRole('button', { name: 'Send again' })).toBeTruthy();
  });

  it('draws a slider of up to five steps as a segmented control, and one of more as a range', async () => {
    const send = vi.fn((_text: string, _answer?: unknown) => true);
    const form = { type: 'form', id: 'cb-lines', title: 'Context', prompt: 'Use these', fields: [
      { key: 'lines', label: 'Lines shown', type: 'slider', min: 2, max: 6, step: 1, unit: 'lines', help: 'Before it folds' },
      { key: 'pct', label: 'Share', type: 'slider', min: 0, max: 100, step: 10 },
    ] };
    draw({ nodeId: 'n', send }, [shown([form])]);
    const lines = screen.getByRole('radiogroup', { name: 'Lines shown' });
    expect(within(lines).getAllByRole('radio').map((radio) => (radio as HTMLInputElement).value)).toEqual(['2', '3', '4', '5', '6']);
    expect(within(lines).getByRole<HTMLInputElement>('radio', { name: '2' }).checked).toBe(true);
    expect(document.getElementById(lines.getAttribute('aria-describedby')!)!.textContent).toBe('Before it folds');
    expect(lines.closest('.t-cb-seg')!.textContent).toContain('lines');
    fireEvent.click(within(lines).getByRole('radio', { name: '4' }));
    expect(screen.getByRole('slider', { name: 'Share' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(send).toHaveBeenCalledExactlyOnceWith('Use these\n\n{"lines":4,"pct":0}', expect.anything(), expect.any(Function));
  });

  it('draws a multiselect as toggle chips whose box is always there, and its own answer as one more chip', () => {
    const form = { type: 'form', id: 'cb-tags', title: 'Tags', prompt: 'Tag it', fields: [
      { key: 'tags', label: 'Tags', type: 'multiselect', options: ['Red', 'Blue'] },
    ] };
    draw({ nodeId: 'n', send: () => true }, [shown([form])]);
    const red = screen.getByRole('checkbox', { name: 'Red' });
    const chip = red.closest('.t-cb-chip')!;
    expect(chip.querySelector('.t-cb-ind')).toBeTruthy();
    fireEvent.click(red);
    expect((red as HTMLInputElement).checked).toBe(true);
    expect(chip.querySelector('.t-cb-ind')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Other' }).closest('.t-cb-chip.t-cb-own')).toBeTruthy();
  });

  it('Skip stores a skip and sends nothing; the card is one quiet line, after a reload too', async () => {
    api.list.mockImplementation(async () => api.stored);
    storing();
    const send = vi.fn((_text: string) => true);
    const first = draw(host(send), [shown([POLL])]);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await flush();
    expect(api.create).toHaveBeenCalledWith('local', 'ws', expect.objectContaining({ blockId: 'cb-poll', value: null, text: '' }));
    expect(send).not.toHaveBeenCalled();
    expect(within(card('Which day?')).getByText('Skipped')).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(document.activeElement).toBe(card('Which day?'));
    first.unmount();
    draw(host(send), [shown([POLL])]);
    await flush();
    expect(within(card('Which day?')).getByText('Skipped')).toBeTruthy();
  });

  it('sends nothing when another window answered first: its message waits for a store that is refused; the card shows that answer', async () => {
    const other = pollSubmission({ value: [0], text: 'For “Which day?” I pick: Monday', submittedAt: Date.now() });
    api.list.mockResolvedValue([]);
    api.create.mockResolvedValue({ status: 'exists', submission: other });
    const send = vi.fn((_text: string) => true);
    draw(host(send), [shown([POLL])]);
    await flush();
    fireEvent.click(screen.getByRole('radio', { name: 'Tuesday' }));
    fireEvent.click(screen.getByRole('button', { name: 'Vote' }));
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    await expect(storeWait(send)).resolves.toBe(false);
    expect(within(card('Which day?')).getByText('Monday')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says so when the answer could not be stored, sends nothing and keeps the controls', async () => {
    api.list.mockResolvedValue([]);
    api.create.mockRejectedValueOnce(new Error('offline'));
    const send = vi.fn((_text: string) => true);
    draw(host(send), [shown([POLL])]);
    await flush();
    fireEvent.click(screen.getByRole('radio', { name: 'Tuesday' }));
    fireEvent.click(screen.getByRole('button', { name: 'Vote' }));
    await flush();
    await expect(storeWait(send)).resolves.toBe(false);
    expect(screen.getByRole('alert').textContent).toBe('Couldn’t save your answer, so it wasn’t sent. Try again.');
    expect((screen.getByRole('radio', { name: 'Tuesday' }) as HTMLInputElement).checked).toBe(true);
    storing();
    fireEvent.click(screen.getByRole('button', { name: 'Vote' }));
    await flush();
    expect(send).toHaveBeenCalledTimes(2);
    await expect(storeWait(send, 1)).resolves.toBe(true);
  });

  // The pane's send (TPane's sendBlockAnswer) takes an answer and may refuse it afterwards, through onRejected:
  // later when another send to the thread is still preparing or its history would not load, at once when a command
  // runs in it (chatStore's rejectSend).
  type Refusing = (text: string, answer?: unknown, onRejected?: () => void, sendAfter?: Promise<boolean>) => boolean;

  it('turns an answer the thread refused after taking it into Send again, which sends it without storing it again', async () => {
    api.list.mockImplementation(async () => api.stored);
    storing();
    let refuse: (() => void) | undefined;
    const send = vi.fn<Refusing>((_text, _answer, onRejected) => { refuse = onRejected; return true; });
    draw(host(send), [shown([POLL])]);
    await flush();
    fireEvent.click(screen.getByRole('radio', { name: 'Tuesday' }));
    fireEvent.click(screen.getByRole('button', { name: 'Vote' }));
    await flush();
    expect(within(card('Which day?')).getByText(/^Submitted ·/)).toBeTruthy();
    await act(async () => refuse!());
    expect(screen.getByRole('alert').textContent).toBe('Couldn’t send. Your answer is saved.');
    expect(within(card('Which day?')).getByText('Tuesday')).toBeTruthy();
    const again = screen.getByRole('button', { name: 'Send again' });
    expect(document.activeElement).toBe(again);
    fireEvent.click(again);
    expect(send).toHaveBeenLastCalledWith('For “Which day?” I pick: Tuesday', { messageId: 'a-1', blockId: 'cb-poll', title: 'Which day?' },
      expect.any(Function));
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(within(card('Which day?')).getByText(/^Submitted ·/)).toBeTruthy();
  });

  it('never says Submitted for an answer the thread refused as it was sent; an unstored one gets its controls back', async () => {
    api.list.mockImplementation(async () => api.stored);
    storing();
    const send = vi.fn<Refusing>((_text, _answer, onRejected) => { onRejected?.(); return true; });
    const recorded = draw(host(send), [shown([POLL])]);
    await flush();
    fireEvent.click(screen.getByRole('radio', { name: 'Tuesday' }));
    fireEvent.click(screen.getByRole('button', { name: 'Vote' }));
    await flush();
    expect(screen.queryByText(/^Submitted ·/)).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe('Couldn’t send. Your answer is saved.');
    recorded.unmount();
    // Where the host keeps no submissions, nothing is saved: the pick stays, to try again.
    draw({ nodeId: 'n', send }, [shown([POLL])]);
    fireEvent.click(screen.getByRole('radio', { name: 'Tuesday' }));
    fireEvent.click(screen.getByRole('button', { name: 'Vote' }));
    expect(screen.getByRole('alert').textContent).toBe('Couldn’t send. Try again.');
    expect((screen.getByRole('radio', { name: 'Tuesday' }) as HTMLInputElement).checked).toBe(true);
  });

  it('sends an answer that was still being stored when its card closed, once it is stored: the person pressed Vote', async () => {
    api.list.mockResolvedValue([]);
    let store!: () => void;
    api.create.mockImplementation((_c: string, _w: string, input: { blockId: string; signature: string; value: unknown; text: string }) =>
      new Promise((resolve) => { store = () => resolve({ status: 'created', submission: { ...input, submittedAt: Date.now() } }); }));
    const send = vi.fn((_text: string, _answer?: unknown) => true);
    const view = draw(host(send), [shown([POLL])]);
    await flush();
    fireEvent.click(screen.getByRole('radio', { name: 'Tuesday' }));
    fireEvent.click(screen.getByRole('button', { name: 'Vote' }));
    expect(send).toHaveBeenCalledExactlyOnceWith('For “Which day?” I pick: Tuesday', { messageId: 'a-1', blockId: 'cb-poll', title: 'Which day?' },
      expect.any(Function), expect.any(Promise));
    let stored: boolean | undefined;
    void storeWait(send).then((go) => { stored = go; });
    // A switch of thread or tree while it is stored.
    view.unmount();
    await act(async () => { await Promise.resolve(); });
    expect(stored).toBeUndefined();
    await act(async () => { store(); });
    expect(stored).toBe(true);
  });

  it('drawn again while another window may still be sending its answer, it offers Send again once that minute is over', async () => {
    vi.useFakeTimers();
    try {
      api.list.mockResolvedValue([pollSubmission({ submittedAt: Date.now() - SEND_GRACE_MS + 5_000 })]);
      const send = vi.fn((_text: string) => true);
      draw(host(send, reply({})), [shown([POLL])]);
      await flush();
      expect(within(card('Which day?')).getByText(/^Submitted ·/)).toBeTruthy();
      await act(async () => { vi.advanceTimersByTime(4_000); });
      expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
      await act(async () => { vi.advanceTimersByTime(1_000); });
      expect(screen.getByRole('button', { name: 'Send again' })).toBeTruthy();
      expect(send).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('after a reload, offers to send an answer no message carries, once nothing says it is on its way', async () => {
    api.list.mockResolvedValue([pollSubmission()]);
    const send = vi.fn((_text: string) => true);
    const idle = draw(host(send, reply({})), [shown([POLL])]);
    await flush();
    // Only here: the backend's Waiting on you counts a stored answer as given (chatBlockWait.test.ts).
    expect(screen.getByRole('button', { name: 'Send again' })).toBeTruthy();
    // Nobody here just pressed anything: a status, not an alert (ST-17).
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Couldn’t send. Your answer is saved.');
    idle.unmount();
    for (const followUps of [reply({ usersAfter: 1 }), reply({ queued: new Set(['cb-poll']) }), { ...reply({}), streaming: true }]) {
      const view = draw(host(send, followUps), [shown([POLL])]);
      await flush();
      expect(within(card('Which day?')).getByText(/^Submitted ·/)).toBeTruthy();
      view.unmount();
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('collapses an unanswered card to one line once the person writes after its reply; a stored answer keeps its receipt', async () => {
    api.list.mockResolvedValue([pollSubmission()]);
    const send = vi.fn((_text: string) => true);
    const open = draw(host(send, reply({})), [shown([POLL, CHOICE])]);
    await flush();
    expect(screen.getByRole('radio', { name: 'Aisle' })).toBeTruthy();
    open.unmount();
    // The poll's own answer is that message: the choice beside it is answered in the chat too.
    draw(host(send, reply({ usersAfter: 1 })), [shown([POLL, CHOICE])]);
    await flush();
    const seat = card('Seat?');
    expect(within(seat).getByText('Answered in chat')).toBeTruthy();
    expect(within(seat).queryByRole('radio')).toBeNull();
    expect(within(seat).queryByRole('button')).toBeNull();
    expect(seat.querySelector('.run-chip')).toBeNull();
    expect(within(card('Which day?')).getByText(/^Submitted ·/)).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
  });

  it('takes a stored answer under another signature of the block as its answer, as the backend does', async () => {
    api.list.mockResolvedValue([pollSubmission({ signature: 'poll-older-1' })]);
    draw(host(() => true, reply({ usersAfter: 1 })), [shown([POLL])]);
    await flush();
    expect(within(card('Which day?')).getByText(/^Submitted ·/)).toBeTruthy();
    expect(within(card('Which day?')).getByText('Tuesday')).toBeTruthy();
  });

  it('keeps a pressed card as wide while it sends: ↵ and Sending… share one cell on its label’s row (ST-13)', async () => {
    api.list.mockResolvedValue([]);
    api.create.mockReturnValue(new Promise(() => {}));
    draw(host(() => true), [shown([{ ...ACTIONS, buttons: [...ACTIONS.buttons, { label: 'Wait', prompt: 'Hold the booking for a day' }] }])]);
    await flush();
    const press = screen.getByRole('button', { name: /^Book it/ });
    const go = press.querySelector('.t-cb-act__head > .t-cb-act__go')!;
    const layers = () => [...go.querySelectorAll('.ui-busy-label > span')].map((el) => [el.textContent, el.getAttribute('aria-hidden')]);
    expect(layers()).toEqual([['↵', null], ['Sending…', 'true']]);
    fireEvent.click(press);
    expect(press.getAttribute('aria-busy')).toBe('true');
    expect(layers()).toEqual([['↵', 'true'], ['Sending…', null]]);
    // The card says it is busy; the other card stays, inert, and nothing more is sent.
    expect(card('Actions').getAttribute('data-busy')).toBe('submit');
    const other = screen.getByRole('button', { name: /^Wait/ });
    expect(other.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(other);
    expect(api.create).toHaveBeenCalledTimes(1);
  });

  it('lets buttons be skipped too: the skip is stored, nothing is sent', async () => {
    api.list.mockImplementation(async () => api.stored);
    storing();
    const send = vi.fn((_text: string) => true);
    draw(host(send), [shown([ACTIONS])]);
    await flush();
    const actions = card('Actions');
    // Its rows are the actions; the footer holds only Skip.
    expect(within(actions).getAllByRole('button')).toHaveLength(2);
    fireEvent.click(within(actions).getByRole('button', { name: 'Skip' }));
    await flush();
    expect(api.create).toHaveBeenCalledWith('local', 'ws', expect.objectContaining({ blockId: 'cb-actions', value: null, text: '' }));
    expect(send).not.toHaveBeenCalled();
    // Which of its buttons was pressed is not known: the row answers its Next step.
    expect(within(card('Next step')).getByText('Skipped')).toBeTruthy();
  });

  it('says what a primary action sends in its description, not on a line of its own', async () => {
    api.list.mockResolvedValue([]);
    draw(host(() => true), [shown([FORM, POLL])]);
    await flush();
    const submit = within(card('Details')).getByRole<HTMLButtonElement>('button', { name: 'Send' });
    const sends = document.getElementById(submit.getAttribute('aria-describedby')!)!;
    expect(sends.textContent).toBe('Plan my trip');
    expect(sends.classList.contains('t-cb-sr')).toBe(true);
    expect(card('Details').textContent).not.toContain('↳');
    // The vote, with nothing picked yet, is still described by what it sends.
    expect(document.getElementById(within(card('Which day?')).getByRole('button', { name: 'Vote' }).getAttribute('aria-describedby')!)!.textContent).toBe('Sends your pick');
  });

  it('answered in the chat: a link to the message that answered where it is known, else plain words; buttons then answer their Next step', async () => {
    api.list.mockResolvedValue([]);
    const withMessage = reply({ usersAfter: 1, firstAfterId: 'u-9' });
    const view = draw(host(() => true, withMessage), [shown([POLL, { ...ACTIONS, buttons: [...ACTIONS.buttons, { label: 'Not yet', prompt: 'Not yet' }] }])]);
    await flush();
    fireEvent.click(within(card('Which day?')).getByRole('button', { name: 'Answered in chat ↓' }));
    expect(jump).toHaveBeenCalledExactlyOnceWith('n', 'u-9');
    const actions = card('Next step');
    expect(actions.hasAttribute('data-row')).toBe(true);
    expect(within(actions).getByText('→')).toBeTruthy();
    expect(within(actions).getByRole('button', { name: 'Answered in chat ↓' })).toBeTruthy();
    expect(actions.textContent).not.toContain('Book it');
    view.unmount();
    draw(host(() => true, reply({ usersAfter: 1 })), [shown([POLL])]);
    await flush();
    expect(within(card('Which day?')).getByText('Answered in chat')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Answered in chat/ })).toBeNull();
  });

  it('a thread that cannot answer shows what was submitted and stores nothing', async () => {
    api.list.mockResolvedValue([pollSubmission({ value: [0] })]);
    draw(host(undefined, reply({})), [shown([POLL])]);
    await flush();
    expect(within(card('Which day?')).getByText('Monday')).toBeTruthy();
    expect(within(card('Which day?')).getByText(/^Submitted ·/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(api.create).not.toHaveBeenCalled();
  });
});
