import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AssistantBlock, ChatMessage, ToolCallState } from '../../state/chatTypes';
import { MessageBlock } from './MessageBlock';
import { SteerSlotContext } from './steerPlacement';

afterEach(cleanup);

const LEAD = 'A few details first.';
const showBlocks = (status: string): ToolCallState => ({ id: 'tc-1', title: 'show_blocks', status, kind: 'other', inputJson: JSON.stringify({ title: 'Trip' }) });
const blocks = (drawn: boolean): AssistantBlock[] => [
  { id: 'a1-b-0', kind: 'answer', rawText: LEAD },
  { id: 'a1-b-1', kind: 'tool', toolCallId: 'tc-1', section: 'answer', rawOffset: LEAD.length },
  ...(drawn ? [{ id: 'a1-b-2', kind: 'blocks' as const, title: 'Trip', fallbackText: 'Trip', blocks: [{ type: 'poll', id: 'cb-poll', question: 'Which day?', options: ['Friday', 'Saturday'] }] }] : []),
];

const reply = (tool: ToolCallState, drawn: boolean, streaming = false): ChatMessage =>
  ({ id: 'a1', role: 'assistant', text: LEAD, toolCalls: [tool], blocks: blocks(drawn), streaming });
const block = (m: ChatMessage) => <MessageBlock m={m} index={1} isDark={false} copyText={() => ''} showThoughts={false} density="comfortable" />;

function renderReply(tool: ToolCallState, drawn = true) {
  return render(block(reply(tool, drawn)));
}

describe('MessageBlock: a reply that shows blocks', () => {
  it('drops the finished show_blocks row once its cards are drawn: they say what it did', () => {
    const { container } = renderReply(showBlocks('completed'));
    expect(container.querySelector('.t-chat-blocks [data-block-id="cb-poll"]')).not.toBeNull();
    expect(screen.getByText(LEAD)).toBeTruthy();
    expect(container.querySelector('.agent-line-group')).toBeNull();
  });

  it('keeps a message steered in after the cards under them, the hidden row counted', () => {
    const m: ChatMessage = {
      id: 'a1', role: 'assistant', text: `${LEAD}More.`, toolCalls: [showBlocks('completed')], streaming: false,
      blocks: [...blocks(true), { id: 'a1-b-3', kind: 'answer', rawText: 'More.' }],
    };
    // It arrived after the call and its cards: three of the reply's blocks show above it.
    const { container } = render(
      <SteerSlotContext.Provider value={(id) => <span data-steer={id} />}>
        <MessageBlock m={m} index={1} isDark={false} copyText={() => ''} showThoughts={false} density="comfortable" steers={[{ at: 3, id: 's1' }]} />
      </SteerSlotContext.Provider>,
    );
    const steer = container.querySelector('[data-steer="s1"]')!;
    const card = container.querySelector('.t-chat-blocks [data-block-id="cb-poll"]')!;
    expect(card.compareDocumentPosition(steer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(steer.compareDocumentPosition(screen.getByText('More.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector('.agent-line-group')).toBeNull();
  });

  it('keeps the row of a call that failed, or one whose blocks never came', () => {
    const failed = renderReply(showBlocks('failed'), false);
    expect(failed.container.querySelector('.agent-line-group')).not.toBeNull();
    failed.unmount();
    const missing = renderReply(showBlocks('completed'), false);
    expect(missing.container.querySelector('.agent-line-group')).not.toBeNull();
  });

  it('enters a set that arrives while the reply streams on screen, and only that one (MO-01)', () => {
    const section = () => document.querySelector('.t-chat-blocks') as HTMLElement;
    // A running reply that already holds its set when it is drawn (a reload, a thread first opened mid-turn), never
    // drawn in this window before: settled.
    const held = render(block({ ...reply(showBlocks('completed'), true, true), id: 'a-hydrated' }));
    expect(section().style.opacity).toBe('1');
    held.unmount();
    const arriving = (drawn: boolean) => ({ ...reply(showBlocks(drawn ? 'completed' : 'running'), drawn, true), id: 'a-live' });
    const live = render(block(arriving(false)));
    live.rerender(block(arriving(true)));
    expect(section().style.opacity).toBe('0');
  });
});
