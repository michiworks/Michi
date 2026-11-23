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

afterEach(() => { cleanup(); api.stored = []; api.list.mockReset(); api.create.mockReset(); vi.restoreAllMocks(); });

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
    // A card waiting on the person carries the waiting dot; buttons ask nothing of their own.
    expect(container.querySelectorAll('.t-cb-dot')).toHaveLength(3);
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
    fireEvent.click(within(card('Seat?')).getByRole('button', { name: 'Submit' }));
    fireEvent.click(screen.getByRole('button', { name: /^Book it/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'City' }), { target: { value: ' Paris ' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Nights' }), { target: { value: '3' } });
    fireEvent.click(within(card('Details')).getByRole('button', { name: 'Submit' }));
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
    expect(within(card('Book it')).getByText('Book the trip')).toBeTruthy();
    expect(within(card('Details')).getByText('Paris').tagName).toBe('DD');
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
    fireEvent.click(seat.getByRole('button', { name: 'Submit' }));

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
    fireEvent.click(launch.getByRole('button', { name: 'Submit' }));

    expect(send.mock.calls.map(([text]) => text)).toEqual([
      'For “Seat?” I pick: Exit row',
      'For “Which day?” I pick: Monday, Friday',
      'Plan it\n\n{"region":"NA + JP","tags":["Blue","Green"],"gamma":"On"}',
    ]);
    expect(within(card('Seat?')).getByText('Exit row')).toBeTruthy();
    expect(within(card('Which day?')).getByText('Monday, Friday')).toBeTruthy();
    expect([...card('Launch').querySelectorAll('dd')].map((dd) => dd.textContent)).toEqual(['NA + JP', 'Blue, Green', 'On']);
  });

  it('sends a form with empty fields as empty, required or not, and shows a dash for them', () => {
    const send = vi.fn((_text: string) => true);
    draw({ nodeId: 'n', send }, [shown([FORM])]);
    expect(screen.queryByText('*')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect(send).toHaveBeenCalledExactlyOnceWith('Plan my trip\n\n{"city":"","nights":null}', expect.anything(), expect.any(Function));
    const rows = [...card('Details').querySelectorAll('dd')].map((dd) => dd.textContent);
    expect(rows).toEqual(['—', '—']);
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
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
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
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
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

  it('is a preview where the thread cannot answer: what each card asks, as text, with no controls and no status line of its own', () => {
    for (const host of [{ nodeId: 'n' }, null]) {
      const { container, unmount } = draw(host, [shown([FORM, POLL, CHOICE, ACTIONS])]);
      expect(container.querySelectorAll('.t-chat-blocks button, .t-chat-blocks input, .t-chat-blocks select')).toHaveLength(0);
      expect(within(card('Which day?')).getByText('Monday · Tuesday')).toBeTruthy();
      expect(within(card('Actions')).getByText('Book it')).toBeTruthy();
      expect([...card('Details').querySelectorAll('dt')].map((dt) => dt.textContent)).toEqual(['City', 'Nights']);
      // Nothing waits on the person here, and the reason is the pane's to say, once.
      expect(container.querySelector('.t-cb-dot')).toBeNull();
      expect(container.querySelector('[role="status"]')).toBeNull();
      expect(container.querySelector('[data-disabled]')).toBeNull();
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

describe('ChatBlocksView with the thread’s block submissions', () => {
  const host = (send?: (text: string, answer?: unknown) => boolean, followUps?: ChatBlockFollowUps): ChatBlocksHost =>
    ({ nodeId: 'n', workspaceId: 'ws', connectionId: 'local', ...(send ? { send } : {}), ...(followUps ? { followUps } : {}) });
  const storing = () => api.create.mockImplementation(async (_c: string, _w: string, input: { blockId: string; signature: string; value: unknown; text: string }) => {
    const submission = { blockId: input.blockId, signature: input.signature, value: input.value, text: input.text, submittedAt: Date.now() };
    api.stored.push(submission);
    return { status: 'created', submission };
  });
  const pollSubmission = (extra: Partial<BlockSubmission> = {}): BlockSubmission =>
    ({ blockId: 'cb-poll', signature: blockSubmissionSignature(POLL), value: [1], text: 'For “Which day?” I pick: Tuesday', submittedAt: Date.now() - 10 * 60_000, ...extra });

  it('stores an answer under this reply before it sends it, then shows it in place and takes the focus, after a remount too', async () => {
    api.list.mockImplementation(async () => api.stored);
    storing();
    const send = vi.fn((_text: string, _answer?: unknown) => true);
    const first = draw(host(send), [shown([POLL])]);
    await flush();
    expect(api.list).toHaveBeenCalledWith('local', 'ws', { kind: 'chat', nodeId: 'n', messageId: 'a-1' }, expect.anything());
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
      expect.any(Function));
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

  it('lays the fields on the card’s columns, a wide one across them, and puts each answer where its control was', async () => {
    const form = { type: 'form', id: 'cb-owners', title: 'Owners', prompt: 'Assign', fields: [
      ...['a', 'b', 'c', 'd'].map((key) => ({ key, label: key, type: 'select', options: ['Ann', 'Bo'] })),
      { key: 'note', label: 'Note', type: 'textarea' },
    ] };
    const columns = (el: HTMLElement) => [el.style.getPropertyValue('--cb-at3'), el.style.getPropertyValue('--cb-at4')];
    api.list.mockImplementation(async () => api.stored);
    const first = draw(host(() => true), [shown([form])]);
    await flush();
    const fields = card('Owners').querySelector<HTMLElement>('.t-cb-body.t-cb-tiles')!;
    // Four fields where three columns fit go 2 × 2, not 3 + 1; the note takes the row.
    expect(columns(fields)).toEqual(['2', '4']);
    expect(within(card('Owners')).getByRole('textbox', { name: 'Note' }).closest('.t-cb-field')!.getAttribute('data-size')).toBe('full');
    first.unmount();

    api.stored = [{ blockId: 'cb-owners', signature: blockSubmissionSignature(form), value: { a: 'Ann', b: 'Bo', c: 'Ann', d: 'Bo', note: 'Soon' },
      text: 'Assign', submittedAt: Date.now() }];
    draw(host(() => true, reply({ usersAfter: 1 })), [shown([form])]);
    await flush();
    const receipt = card('Owners').querySelector<HTMLElement>('.t-cb-receipt.t-cb-tiles')!;
    expect(columns(receipt)).toEqual(['2', '4']);
    expect([...receipt.querySelectorAll('.t-cb-receipt__row')].map((row) => row.hasAttribute('data-wide'))).toEqual([false, false, false, false, true]);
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

  it('sends nothing when another window answered first, and shows that answer', async () => {
    const other = pollSubmission({ value: [0], text: 'For “Which day?” I pick: Monday', submittedAt: Date.now() });
    api.list.mockResolvedValue([]);
    api.create.mockResolvedValue({ status: 'exists', submission: other });
    const send = vi.fn((_text: string) => true);
    draw(host(send), [shown([POLL])]);
    await flush();
    fireEvent.click(screen.getByRole('radio', { name: 'Tuesday' }));
    fireEvent.click(screen.getByRole('button', { name: 'Vote' }));
    await flush();
    expect(send).not.toHaveBeenCalled();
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
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Couldn’t save your answer, so it wasn’t sent. Try again.');
    expect((screen.getByRole('radio', { name: 'Tuesday' }) as HTMLInputElement).checked).toBe(true);
    storing();
    fireEvent.click(screen.getByRole('button', { name: 'Vote' }));
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
  });

  // The pane's send (TPane's sendBlockAnswer) takes an answer and may refuse it afterwards, through onRejected:
  // later when another send to the thread is still preparing or its history would not load, at once when a command
  // runs in it (chatStore's rejectSend).
  type Refusing = (text: string, answer?: unknown, onRejected?: () => void) => boolean;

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
    act(() => refuse!());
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

  it('sends an answer that was still being stored when its card closed: the person pressed Vote', async () => {
    api.list.mockResolvedValue([]);
    let store!: () => void;
    api.create.mockImplementation((_c: string, _w: string, input: { blockId: string; signature: string; value: unknown; text: string }) =>
      new Promise((resolve) => { store = () => resolve({ status: 'created', submission: { ...input, submittedAt: Date.now() } }); }));
    const send = vi.fn((_text: string, _answer?: unknown) => true);
    const view = draw(host(send), [shown([POLL])]);
    await flush();
    fireEvent.click(screen.getByRole('radio', { name: 'Tuesday' }));
    fireEvent.click(screen.getByRole('button', { name: 'Vote' }));
    // A switch of thread or tree while it is stored.
    view.unmount();
    await act(async () => { store(); });
    expect(send).toHaveBeenCalledExactlyOnceWith('For “Which day?” I pick: Tuesday', { messageId: 'a-1', blockId: 'cb-poll', title: 'Which day?' },
      expect.any(Function));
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
    expect(seat.querySelector('.t-cb-dot')).toBeNull();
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

  it('keeps a pressed button’s row as wide while it sends: ↵ and Sending… share one cell (ST-13)', async () => {
    api.list.mockResolvedValue([]);
    api.create.mockReturnValue(new Promise(() => {}));
    draw(host(() => true), [shown([ACTIONS])]);
    await flush();
    const press = screen.getByRole('button', { name: /^Book it/ });
    const layers = () => [...press.querySelectorAll('.t-cb-act__go .ui-busy-label > span')].map((el) => [el.textContent, el.getAttribute('aria-hidden')]);
    expect(layers()).toEqual([['↵', null], ['Sending…', 'true']]);
    fireEvent.click(press);
    expect(press.getAttribute('aria-busy')).toBe('true');
    expect(layers()).toEqual([['↵', 'true'], ['Sending…', null]]);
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
    expect(within(card('Book it')).getByText('Skipped')).toBeTruthy();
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
