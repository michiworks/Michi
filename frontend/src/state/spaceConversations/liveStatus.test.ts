import { describe, expect, it } from 'vitest';
import type { ChatNodeState } from '../chatTypes';
import { nodeAwaiting, threadTitle } from './liveStatus';

const node = (patch: Partial<ChatNodeState> = {}): ChatNodeState => ({
  nodeId: 'n1', kind: 'chat', chatId: 'n1', projectId: 'w1',
  messages: [{ id: 'u', role: 'user', text: 'First message\nMore details', toolCalls: [] }],
  followUps: [], status: 'streaming', ...patch,
} as ChatNodeState);

describe('conversation details', () => {
  it('uses the conversation title, backend fallback or first message line', () => {
    expect(threadTitle(node())).toBe('First message');
    expect(threadTitle(node({ title: 'Named chat' }))).toBe('Named chat');
    expect(threadTitle(undefined, 'From backend')).toBe('From backend');
    expect(threadTitle(undefined)).toBe('New chat');
  });

  it('distinguishes approvals, unanswered questions and resolved requests', () => {
    const pendingUserInput = { requestId: 2, questions: [], answers: [] };
    expect(nodeAwaiting(node())).toBeNull();
    expect(nodeAwaiting(node({ pendingUserInput }))).toBe('question');
    expect(nodeAwaiting(node({ pendingUserInput: { ...pendingUserInput, resolved: true } }))).toBeNull();
    expect(nodeAwaiting(node({ pendingPermission: { requestId: 1, title: 'Run tests', options: [] }, pendingUserInput }))).toBe('approval');
  });
});
