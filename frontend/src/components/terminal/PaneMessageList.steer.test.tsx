import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PaneMessageList } from './PaneMessageList';
import type { ChatMessage, ChatNodeState, ToolCallState } from '../../state/chatTypes';
import { DEFAULT_PREFS } from '../../state/prefs';

const noop = () => {};
const runTool: ToolCallState = { id: 't1', title: 'Run git fetch', status: 'completed', kind: 'execute', startedAt: 110, endedAt: 140 };
const opener: ChatMessage = { id: 'u1', role: 'user', text: 'Continue', toolCalls: [], createdAt: 50 };
const steer: ChatMessage = { id: 'u-steer', role: 'user', text: 'Merge the proxy fix too', toolCalls: [], createdAt: 150, steered: true };
const reply = (extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'a1', role: 'assistant', text: '', createdAt: 60, toolCalls: [runTool],
  blocks: [
    { id: 'b1', kind: 'answer', rawText: 'Permissions updated.', startedAt: 100, endedAt: 110 },
    { id: 'b2', kind: 'tool', toolCallId: 't1', section: 'answer', rawOffset: 20 },
    { id: 'b3', kind: 'answer', rawText: 'Merging the proxy fix as well.', startedAt: 200 },
  ],
  ...extra,
});

function list(messages: ChatMessage[], status: ChatNodeState['status'] = 'idle') {
  const node: ChatNodeState = {
    nodeId: 'n', kind: 'chat', chatId: null, projectId: 'project',
    status, followUps: [], messagesLoaded: true, messages,
  };
  return <PaneMessageList
    node={node} prefs={DEFAULT_PREFS} contentStyle={{}} streaming={status === 'streaming'}
    onRetryTurn={noop} onEditUserMessage={noop} onContinueFollowUp={noop} onBranchFollowUp={noop}
  />;
}

const textNode = (container: HTMLElement, text: string) => {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.textContent?.includes(text)) return node;
  throw new Error(`no text ${text}`);
};
const before = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('PaneMessageList steered messages', () => {
  it('shows a steered message where it arrived in the reply, once', () => {
    const { container } = render(list([opener, steer, reply()]));
    const frames = container.querySelectorAll('[data-msg-id="u-steer"]');
    expect(frames).toHaveLength(1);
    expect(container.querySelector('[data-msg-id="a1"]')!.contains(frames[0])).toBe(true);
    const steered = textNode(container, 'Merge the proxy fix too');
    expect(before(textNode(container, 'Permissions updated.'), steered)).toBe(true);
    expect(before(steered, textNode(container, 'Merging the proxy fix as well.'))).toBe(true);
    // The opener is followed by its answer on screen, not by the steered message.
    expect(container.querySelector('[data-msg-id="u1"]')!.getAttribute('data-next-role')).toBe('assistant');
    expect(frames[0].getAttribute('data-next-role')).toBe('assistant');
  });

  it('shows it at the bottom of a running reply, the body staying mounted', () => {
    const running = reply({ streaming: true, blocks: reply().blocks!.slice(0, 2) });
    const { container, rerender } = render(list([opener, running], 'streaming'));
    const lead = textNode(container, 'Permissions updated.');
    rerender(list([opener, { ...steer, createdAt: 160 }, running], 'streaming'));
    expect(lead.isConnected).toBe(true);
    expect(before(lead, textNode(container, 'Merge the proxy fix too'))).toBe(true);
    rerender(list([opener, { ...steer, createdAt: 160 }, reply({ streaming: true })], 'streaming'));
    expect(lead.isConnected).toBe(true);
    expect(before(textNode(container, 'Merge the proxy fix too'), textNode(container, 'Merging the proxy fix as well.'))).toBe(true);
  });

  it('keeps it above a reply saved before blocks had times', () => {
    const untimed = reply({
      toolCalls: [{ ...runTool, startedAt: undefined, endedAt: undefined }],
      blocks: reply().blocks!.map((block) => (block.kind === 'answer' ? { ...block, startedAt: undefined, endedAt: undefined } : block)),
    });
    const { container } = render(list([opener, steer, untimed]));
    const frame = container.querySelector('[data-msg-id="u-steer"]')!;
    expect(container.querySelector('[data-msg-id="a1"]')!.contains(frame)).toBe(false);
    expect(before(frame, container.querySelector('[data-msg-id="a1"]')!)).toBe(true);
  });
});
