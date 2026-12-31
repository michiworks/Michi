import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ChatNodeState } from '../../state/chatTypes';
import { DEFAULT_PREFS } from '../../state/prefs';
import { reduceNodes } from '../../state/chatReducers';
import { announceRerun, rerunReplacement } from '../../state/branchAnchors';
import { PaneMessageList } from './PaneMessageList';
import { BOT_PANE_CAPABILITIES } from './paneCapabilities';
import { TranscriptHeaderMessageContext } from './transcriptHeaderMessage';

vi.mock('../MarkdownContent', () => ({
  default: ({ text }: { text: string }) => <span>{text}</span>,
}));

const noop = () => {};
const at = (minutes: number) => new Date(2026, 11, 17, 9, minutes).getTime();
const message = (id: string, role: ChatMessage['role'], minutes: number, extra: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id, role, text: id, toolCalls: [], createdAt: at(minutes), ...extra });
const node = (messages: ChatMessage[], status: ChatNodeState['status'] = 'idle'): ChatNodeState =>
  ({ nodeId: 'n', kind: 'chat', chatId: null, projectId: 'p', messages, status, followUps: [], messagesLoaded: true });
const thread = () => node([message('u1', 'user', 0), message('a1', 'assistant', 1),
  message('u2', 'user', 16), message('a2', 'assistant', 17)]);
const list = (n: ChatNodeState, between = true, mountFrom = 0) => <PaneMessageList node={n}
  messageTimes={between ? BOT_PANE_CAPABILITIES.messageTimes : undefined}
  mountFrom={mountFrom} prefs={DEFAULT_PREFS} contentStyle={{}} streaming={n.status === 'streaming'}
  onRetryTurn={noop} onContinueFollowUp={noop} />;
const dividers = (container: HTMLElement) => [...container.querySelectorAll('.t-message-time')];
const times = (container: HTMLElement) => dividers(container).map(el => el.textContent);
const frame = (container: HTMLElement, id: string) => container.querySelector(`[data-msg-id="${id}"]`)!;
const reduce = (n: ChatNodeState, action: Parameters<typeof reduceNodes>[1]) => reduceNodes({ n }, action).n;

describe('Bot message times', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 18, 12));
  });
  afterEach(() => vi.useRealTimers());

  it('puts time between groups and leaves usage and buttons in the action rows; ordinary panes keep their times', () => {
    const n = thread();
    n.messages[3].usageSummary = { source: 'native', totalTokens: 1000 } as ChatMessage['usageSummary'];
    const { container, rerender } = render(list(n));
    expect(times(container)).toEqual(['12/17 09:00', '12/17 09:16']);
    expect(screen.getAllByRole('separator').map(el => el.getAttribute('aria-label'))).toEqual(times(container));
    expect(dividers(container)[0].querySelector('time')?.getAttribute('datetime')).toBe(new Date(at(0)).toISOString());
    expect(container.querySelectorAll('.t-msg-meta')).toHaveLength(0);
    expect(container.querySelector('.t-answer-meta__text')?.textContent).toBe('1k tokens');
    expect(container.querySelectorAll('[data-message-action="copy"]')).toHaveLength(4);
    rerender(list(n, false));
    expect(dividers(container)).toHaveLength(0);
    expect([...container.querySelectorAll('.t-msg-meta')].map(el => el.textContent)).toEqual(['12/17 09:00', '12/17 09:16']);
    expect(frame(container, 'a2').querySelector('.t-answer-meta__text')?.textContent).toBe('12/17 09:171k tokens');
    rerender(list(n));
    expect(times(container)).toEqual(['12/17 09:00', '12/17 09:16']);
    expect(container.querySelectorAll('.t-msg-meta')).toHaveLength(0);
  });

  it('uses the first shown row, omitting header messages and respecting the mounted window', () => {
    const n = thread();
    const { container, rerender } = render(<TranscriptHeaderMessageContext.Provider value={m => m.id === 'u1'}>
      {list(n)}
    </TranscriptHeaderMessageContext.Provider>);
    expect(times(container)).toEqual(['12/17 09:01', '12/17 09:16']);
    rerender(list(n, true, 2));
    expect(times(container)).toEqual(['12/17 09:16']);
  });

  it('never splits assistant parts, but compares the next row to the last part', () => {
    const { container } = render(list(node([
      message('u1', 'user', 0), message('a1', 'assistant', 1),
      message('a2', 'assistant', 30), message('u2', 'user', 44),
    ])));
    expect(times(container)).toEqual(['12/17 09:00']);
    expect(frame(container, 'a1').getAttribute('data-run-part')).toBe('true');
    expect(frame(container, 'a2').getAttribute('data-run-end')).toBe('true');
  });

  it('separates collaboration folds only at their outer boundary', () => {
    const { container } = render(list(node([
      message('u1', 'user', 0), message('a1', 'assistant', 1),
      message('relay', 'user', 16, { threadMessage: { fromNodeId: 'other', fromTitle: 'Other' } }),
      message('relay-answer', 'assistant', 40), message('u2', 'user', 54),
    ])));
    expect(times(container)).toEqual(['12/17 09:00', '12/17 09:16']);
    fireEvent.click(screen.getByRole('button', { name: /Talked with Other/ }));
    expect(times(container)).toEqual(['12/17 09:00', '12/17 09:16']);
    expect(frame(container, 'relay').closest('.agent-line-collabfold')?.querySelector('.t-message-time')).toBeNull();
  });

  it('keeps rows and dividers mounted through id/time realignment and stream chunks, and replay gives the same headers', () => {
    const sent = node([...thread().messages, message('u-local', 'user', 35),
      message('local', 'assistant', 35, { text: '', streaming: true })], 'streaming');
    const { container, rerender, unmount } = render(list(sent));
    const user = frame(container, 'u-local');
    const tail = frame(container, 'local');
    const before = dividers(container);
    const renamed = reduce(sent, { type: 'realign-assistant-id', nodeId: 'n', fromId: 'local', toId: 'server' });
    const aligned = { ...renamed, messages: renamed.messages.map(m => m.id === 'u-server' || m.id === 'server'
      ? { ...m, createdAt: at(36) } : m) };
    rerender(list(aligned));
    const chunked = { ...aligned, messages: aligned.messages.map(m => m.id === 'server' ? { ...m, text: 'stream chunk' } : m) };
    rerender(list(chunked));
    expect(frame(container, 'u-server')).toBe(user);
    expect(frame(container, 'server')).toBe(tail);
    expect(dividers(container).every((divider, i) => divider === before[i])).toBe(true);
    expect(times(container)).toEqual(['12/17 09:00', '12/17 09:16', '12/17 09:36']);
    const done = { ...chunked, status: 'idle' as const, messages: chunked.messages.map(m => ({ ...m, streaming: false })) };
    rerender(list(done));
    const liveTimes = times(container);
    unmount();
    const replay = render(list({ ...done, messages: done.messages.map(({ clientKey: _, ...m }) => m) }));
    expect(times(replay.container)).toEqual(liveTimes);
  });

  it('uses corrected server time across the threshold without remounting either message', () => {
    const sent = node([...thread().messages, message('u-local', 'user', 31),
      message('local', 'assistant', 31, { text: '', streaming: true })], 'streaming');
    const { container, rerender } = render(list(sent));
    const user = frame(container, 'u-local');
    const tail = frame(container, 'local');
    expect(times(container)).toEqual(['12/17 09:00', '12/17 09:16']);
    const renamed = reduce(sent, { type: 'realign-assistant-id', nodeId: 'n', fromId: 'local', toId: 'server' });
    const aligned = { ...renamed, messages: renamed.messages.map(m => m.id === 'u-server' || m.id === 'server'
      ? { ...m, createdAt: at(32) } : m) };
    rerender(list(aligned));
    expect(times(container)).toEqual(['12/17 09:00', '12/17 09:16', '12/17 09:32']);
    expect(frame(container, 'u-server')).toBe(user);
    expect(frame(container, 'server')).toBe(tail);
  });

  it('retains the full-list boundaries in held and leaving rerun snapshots', async () => {
    const n = thread();
    const { container, rerender } = render(list(n));
    const oldRow = frame(container, 'u2');
    const before = dividers(container);
    const announced = rerunReplacement('n', n.messages, 2, 'u-again', new AbortController().signal)!;
    const trimmed = reduce(n, { type: 'retry-trim', nodeId: 'n', fromIndex: 2 });
    act(() => { announceRerun(announced); rerender(list(trimmed)); });
    expect(dividers(container)).toEqual(before);
    expect(times(container)).toEqual(['12/17 09:00', '12/17 09:16']);
    const sent = reduce(trimmed, { type: 'user-send', nodeId: 'n', assistantId: 'again', userText: 'u2' });
    const resumed = { ...sent, messages: sent.messages.map(m => m.id === 'u-again' || m.id === 'again'
      ? { ...m, createdAt: at(16) } : m) };
    rerender(list(resumed));
    expect(frame(container, 'u-again')).toBe(oldRow);
    const leaving = container.querySelector('.terminal-message-leaving')!;
    // a2 was below a 1-minute gap; rendering that snapshot alone must not turn it into a new first-message header.
    expect(leaving.querySelector('.t-message-time')).toBeNull();
    await waitFor(() => expect(container.querySelector('.terminal-message-leaving')).toBeNull());
    expect(times(container)).toEqual(['12/17 09:00', '12/17 09:16']);
  });
});

it('shows no tokens or cost under a Bot\'s replies, and keeps their buttons', () => {
  const used = (extra: object = {}) => ({ usageSummary: { source: 'native', totalTokens: 1000, turnDurationMs: 1000, ...extra } as ChatMessage['usageSummary'] });
  const n = node([message('u1', 'user', 0), message('a1', 'assistant', 1, used()), message('u2', 'user', 2),
    message('a2', 'assistant', 3, used()), message('a3', 'assistant', 4, used({ totalTokens: undefined, totalCredits: 2 }))]);
  const view = (usage?: 'hidden') => <PaneMessageList node={n} messageTimes="between" usage={usage} prefs={DEFAULT_PREFS}
    contentStyle={{}} streaming={false} onRetryTurn={noop} onContinueFollowUp={noop} />;
  const { container, rerender } = render(view());
  expect(screen.getAllByTestId('turn-usage').length).toBeGreaterThan(0);
  rerender(view(BOT_PANE_CAPABILITIES.usage as 'hidden'));
  expect(screen.queryByTestId('turn-usage')).toBeNull();
  expect(container.querySelector('[title*="token"]')).toBeNull();
  expect(frame(container, 'a3').querySelector('[data-message-action="copy"]')).not.toBeNull();
});

describe("an answer's time", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 18, 12));
  });
  afterEach(() => vi.useRealTimers());

  const took = (minutes: number) => ({ usageSummary: { source: 'native', totalTokens: 100, turnDurationMs: minutes * 60_000 } as ChatMessage['usageSummary'] });
  const metaTime = (container: HTMLElement, id: string) =>
    frame(container, id).querySelector('.t-answer-meta__text .t-answer-meta__part')?.textContent;

  it('says when the reply finished: its start plus its own duration', () => {
    const { container } = render(list(node([message('u1', 'user', 0), message('a1', 'assistant', 1, took(4))]), false));
    expect(metaTime(container, 'a1')).toBe('12/17 09:05');
  });

  it("ends a run of replies at its last part's own end, not its start plus the run's summed duration", () => {
    const { container } = render(list(node([
      message('u1', 'user', 0), message('a1', 'assistant', 1, took(10)), message('a2', 'assistant', 30, took(5)),
    ]), false));
    expect(frame(container, 'a1').querySelector('.t-answer-meta')).toBeNull();
    expect(metaTime(container, 'a2')).toBe('12/17 09:35');
    // The tooltip gives the run's duration and counts; it names no time to disagree with.
    expect(frame(container, 'a2').querySelector('.t-answer-meta__text')?.getAttribute('title')).toBe('Duration 900.0 seconds, 200 total tokens');
  });

  it('keeps the time a stored reply without a duration started, and shows none while a reply streams', () => {
    const { container } = render(list(node([message('u1', 'user', 0), message('a1', 'assistant', 17)]), false));
    expect(metaTime(container, 'a1')).toBe('12/17 09:17');
    const streaming = render(list(node([message('u1', 'user', 0), message('a1', 'assistant', 1, { ...took(4), streaming: true })], 'streaming'), false));
    expect(frame(streaming.container, 'a1').querySelector('.t-answer-meta')).toBeNull();
  });
});
