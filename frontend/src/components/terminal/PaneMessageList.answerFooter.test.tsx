import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ChatNodeState, SubagentInfo, ToolCallState } from '../../state/chatTypes';
import { DEFAULT_PREFS } from '../../state/prefs';
import { PaneMessageList } from './PaneMessageList';

const { markdownRenders } = vi.hoisted(() => ({ markdownRenders: vi.fn() }));
vi.mock('../MarkdownContent', () => ({
  default: ({ text }: { text: string }) => {
    markdownRenders(text);
    return <span>{text}</span>;
  },
}));

// The footer under an answer reads, top to bottom: the answer, ± N files
// changed, the card of agents at work, the meta line, then Explore further.

/** A background agent its launch chip does not show in full: it stays on the card of agents at work, still running. */
const agent: SubagentInfo = {
  sessionId: 'w', sessionName: 'w', agentName: 'Explore', initialQuery: 'Check w', description: 'Check w',
  status: 'terminated', background: true, group: '', dependsOn: [], parentToolCallId: 't-w',
};
const launch: ToolCallState = { id: 't-w', title: 'Agent', kind: 'tool', status: 'completed' };
/** An edit whose path the receipt recovers: "1 file changed". */
const edit: ToolCallState = { id: 't-edit', title: 'Write', status: 'completed', detail: 'Write: /repo/src/a.ts' };

const ask: ChatMessage = { id: 'u1', role: 'user', text: 'Check the worktrees.', toolCalls: [] };
const node = (messages: ChatMessage[], extra: Partial<ChatNodeState> = {}): ChatNodeState => ({
  nodeId: 'footer-node', kind: 'chat', chatId: null, projectId: 'footer-ws', status: 'idle', messagesLoaded: true,
  followUps: ['Compare the two worktrees'], messages, ...extra,
});
const list = (state: ChatNodeState) => (
  <PaneMessageList node={state} prefs={{ ...DEFAULT_PREFS, enableFollowUps: true }} contentStyle={{}}
    streaming={state.status === 'streaming'} onRetryTurn={() => {}} onContinueFollowUp={() => {}} onBranchFollowUp={() => {}} />
);

/** The footer's parts that are on the page, in document order. */
function footerOrder(container: HTMLElement, answer: string): string[] {
  const parts: Array<[string, Element | null]> = [
    ['answer', [...container.querySelectorAll('span')].find((span) => span.textContent === answer) ?? null],
    ['error', container.querySelector('.error-tail')],
    ['files', container.querySelector('[data-testid="diff-receipt"]')],
    ['subagents', container.querySelector('[data-testid="at-work-card"]')],
    ['meta', container.querySelector('.t-answer-meta')],
    ['explore', container.querySelector('.t-followups')],
  ];
  return parts.filter((part): part is [string, Element] => !!part[1])
    .sort(([, a], [, b]) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
    .map(([name]) => name);
}

describe("an answer's footer", () => {
  beforeEach(() => markdownRenders.mockClear());

  it('puts files changed and the card of agents at work between the answer and its meta line, Explore further last', () => {
    const { container } = render(list(node([ask, { id: 'a1', role: 'assistant', text: 'Both checked.', toolCalls: [launch, edit], subagents: [agent] }])));
    expect(footerOrder(container, 'Both checked.')).toEqual(['answer', 'files', 'subagents', 'meta', 'explore']);
  });

  it('keeps that order at the end of a run of replies, the roster moved from the part that reported it', () => {
    const { container } = render(list(node([
      ask,
      { id: 'a1', role: 'assistant', text: 'Started the agent.', toolCalls: [launch], subagents: [agent] },
      { id: 'a2', role: 'assistant', text: 'Edited a.ts.', toolCalls: [edit] },
    ])));
    const first = container.querySelector('[data-msg-id="a1"]')!;
    expect(first.querySelector('[data-testid="at-work-card"]')).toBeNull();
    const last = container.querySelector('[data-msg-id="a2"]') as HTMLElement;
    expect(footerOrder(last, 'Edited a.ts.')).toEqual(['answer', 'files', 'subagents', 'meta']);
    expect(footerOrder(container, 'Edited a.ts.')).toEqual(['answer', 'files', 'subagents', 'meta', 'explore']);
  });

  it('keeps it under a failed turn: the failure, files changed, the card of agents at work, then the meta line', () => {
    const { container } = render(list(node(
      [ask, { id: 'a1', role: 'assistant', text: 'Half done.', toolCalls: [launch, edit], subagents: [agent] }],
      { status: 'error', error: 'The model stopped answering', followUps: [] },
    )));
    expect(footerOrder(container, 'Half done.')).toEqual(['answer', 'error', 'files', 'subagents', 'meta']);
  });

  it('shows the card of agents at work under a reply that has no meta line yet', () => {
    const { container } = render(list(node(
      [ask, { id: 'a1', role: 'assistant', text: 'Working on it.', toolCalls: [launch], subagents: [agent], streaming: true }],
      { status: 'streaming', followUps: [] },
    )));
    expect(footerOrder(container, 'Working on it.')).toEqual(['answer', 'subagents']);
  });

  it('does not re-render a finished reply that holds the card of agents at work while a later reply streams', () => {
    const reply: ChatMessage = { id: 'a2', role: 'assistant', text: 'Going', toolCalls: [], streaming: true };
    const live = node([
      ask, { id: 'a1', role: 'assistant', text: 'Started the agent.', toolCalls: [launch], subagents: [agent] },
      { id: 'u2', role: 'user', text: 'Go on.', toolCalls: [] }, reply,
    ], { status: 'streaming', followUps: [] });
    const { container, rerender } = render(list(live));
    expect(container.querySelector('[data-msg-id="a1"] [data-testid="at-work-card"]')).not.toBeNull();
    markdownRenders.mockClear();
    // A chunk: a new node and messages array, the finished reply's message kept.
    rerender(list({ ...live, messages: [...live.messages.slice(0, -1), { ...reply, text: 'Going on' }] }));
    expect(markdownRenders).not.toHaveBeenCalledWith('Started the agent.');
  });

  describe('when a turn another thread started folds the last answer away', () => {
    const peer: ChatMessage = {
      id: 'u2', role: 'user', text: 'The mock is ready.', toolCalls: [],
      threadMessage: { fromNodeId: 'other', fromTitle: 'Mock review', hop: 1 },
    };
    const toggles = (container: HTMLElement) => container.querySelectorAll('.t-followups-toggle, .t-followups-meta-toggle');

    it('puts the Explore further toggle on its own line under the fold', () => {
      const { container } = render(list(node([
        ask, { id: 'a1', role: 'assistant', text: 'Both checked.', toolCalls: [] },
        peer, { id: 'a2', role: 'assistant', text: 'Noted.', toolCalls: [] },
      ])));
      expect(toggles(container)).toHaveLength(1);
      expect(container.querySelector('.t-followups[data-heading="fold"] .t-followups-toggle')?.getAttribute('aria-label')).toBe('Explore further, 1');
    });

    it('leaves it in the meta line of what that turn sent the user', () => {
      const { container } = render(list(node([
        ask, { id: 'a1', role: 'assistant', text: 'Both checked.', toolCalls: [] },
        peer, {
          id: 'a2', role: 'assistant', text: 'Noted.',
          toolCalls: [{ id: 't-told', title: 'mcp____michi_internal____show_to_user', status: 'completed', inputJson: JSON.stringify({ text: 'It is ready.' }) }],
        },
      ])));
      expect(toggles(container)).toHaveLength(1);
      expect(container.querySelector('[data-msg-id="a2#told-0"] .t-followups-meta-toggle')).not.toBeNull();
    });
  });
});
