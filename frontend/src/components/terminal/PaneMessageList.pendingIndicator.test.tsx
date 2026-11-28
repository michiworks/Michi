import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AssistantBlock, ChatNodeState } from '../../state/chatTypes';
import { DEFAULT_PREFS } from '../../state/prefs';
import { PaneMessageList } from './PaneMessageList';

vi.mock('../MarkdownContent', () => ({
  default: ({ text }: { text: string }) => <span>{text}</span>,
}));

const node: ChatNodeState = {
  nodeId: 'pending-node',
  kind: 'chat',
  chatId: null,
  projectId: 'p1',
  status: 'streaming',
  messages: [
    { id: 'u1', role: 'user', text: 'michi', toolCalls: [] },
    { id: 'a1', role: 'assistant', text: '', toolCalls: [], streaming: true },
  ],
  followUps: [],
};
const noop = () => {};

function list(value: ChatNodeState, prefs = DEFAULT_PREFS) {
  return <PaneMessageList
    node={value}
    prefs={prefs}
    contentStyle={{}}
    streaming={value.status === 'streaming'}
    onRetryTurn={noop}
    onEditUserMessage={noop}
    onContinueFollowUp={noop}
    onBranchFollowUp={noop}
  />;
}

describe('PaneMessageList pending indicator', () => {
  it('shows the in-bubble dots for an empty turn with no labelled activity', () => {
    render(list(node));
    expect(screen.getByRole('status', { name: 'Loading' })).not.toBeNull();
  });

  it('shows one indicator when a runtime activity labels the empty turn', () => {
    render(list({ ...node, runtimeActivity: 'Restoring original Claude session' }));
    expect(screen.queryByRole('status', { name: 'Loading' })).toBeNull();
    expect(screen.getByRole('status', { name: /Restoring original Claude session/ })).not.toBeNull();
  });

  // Claude opens a reply that starts with a tool with "\n\n" (data.db, 2026-11-28: the
  // first block, 3.8s in; the first tool came 8.8s later), and every final answer
  // opens with a [TITLE: …] line that is not shown. Neither puts anything on screen.
  const opened = (blocks: AssistantBlock[], extra: Partial<ChatNodeState> = {}): ChatNodeState => ({
    ...node,
    ...extra,
    messages: [node.messages[0], { ...node.messages[1], blocks }],
  });

  it.each([
    ['whitespace', '\n\n'],
    ['a sentinel line still streaming', '[TITLE: Fix the gap'],
  ])('keeps the dots while the reply has only shown %s', (_, rawText) => {
    render(list(opened([{ id: 'b0', kind: 'answer', rawText, streaming: true }])));
    expect(screen.getByRole('status', { name: 'Loading' })).not.toBeNull();
    expect(screen.queryByRole('status', { name: /Working/ })).toBeNull();
  });

  it('keeps the dots once the stream has gone quiet on the whitespace', () => {
    render(list(opened([{ id: 'b0', kind: 'answer', rawText: '\n\n', streaming: true }], { streamingIdleMs: 5000 })));
    expect(screen.getByRole('status', { name: 'Loading' })).not.toBeNull();
    expect(screen.queryByRole('status', { name: /Working/ })).toBeNull();
  });

  it('says Working at once when hidden thoughts are followed by whitespace', () => {
    render(list(opened([
      { id: 'b0', kind: 'thinking', rawText: 'Planning the fix', streaming: false },
      { id: 'b1', kind: 'answer', rawText: '\n\n', streaming: true },
    ]), { ...DEFAULT_PREFS, showThoughts: false }));
    expect(screen.getByRole('status', { name: 'Working' })).not.toBeNull();
  });
});
