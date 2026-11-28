import { describe, expect, it } from 'vitest';
import type { ChatNodeState } from '../../state/chatTypes';
import { askAnsweredInChat, markAskAnsweredInChat } from './askAnsweredInChat';

const ask = (requestId: number) => ({ id: `b-${requestId}`, kind: 'user-input' as const, requestId, section: 'answer' as const, rawOffset: 0 });
const node = (messages: Array<{ role: 'user' | 'assistant'; blocks?: unknown[]; steered?: boolean }>, queued = 0) => ({
  nodeId: 'n1',
  messages: messages.map((m, i) => ({ id: `m${i}`, text: '', toolCalls: [], ...m })),
  pendingQueued: Array.from({ length: queued }, (_, i) => ({ id: `q${i}` })),
}) as unknown as ChatNodeState;

describe('askAnsweredInChat', () => {
  it('is true once the user writes after the question, sent or still queued', () => {
    expect(askAnsweredInChat(node([{ role: 'user' }, { role: 'assistant', blocks: [ask(1)] }, { role: 'user' }]), 1)).toBe(true);
    expect(askAnsweredInChat(node([{ role: 'user' }, { role: 'assistant', blocks: [ask(1)] }], 1), 1)).toBe(true);
  });

  it('is false while nothing follows, and for a question it does not hold', () => {
    expect(askAnsweredInChat(node([{ role: 'user' }, { role: 'assistant', blocks: [ask(1)] }]), 1)).toBe(false);
    expect(askAnsweredInChat(node([{ role: 'assistant', blocks: [ask(1)] }, { role: 'user' }]), 2)).toBe(false);
    expect(askAnsweredInChat(undefined, 1)).toBe(false);
  });

  it('counts a message steered into the question’s turn, which sits before its reply', () => {
    expect(askAnsweredInChat(node([{ role: 'user' }, { role: 'user', steered: true }, { role: 'assistant', blocks: [ask(1)] }]), 1)).toBe(true);
  });

  it('knows a question this window skipped for the user’s message', () => {
    markAskAnsweredInChat('n1', 7);
    expect(askAnsweredInChat(node([{ role: 'user' }, { role: 'assistant', blocks: [ask(7)] }]), 7)).toBe(true);
  });

  it('does not count a queue behind a later reply for an earlier question', () => {
    expect(askAnsweredInChat(node([{ role: 'assistant', blocks: [ask(1)] }, { role: 'assistant' }], 1), 1)).toBe(false);
  });
});
