import { describe, it, expect } from 'vitest';
import {
  heldByWaitQueue,
  isAwaitingUserInput,
  pendingWaitsEqual,
  selectPendingWaits,
} from './askUserSelectors';
import type { ChatNodeState, UserInputRequest } from './chatTypes';

function request(overrides: Partial<UserInputRequest> = {}): UserInputRequest {
  return {
    requestId: 1,
    questions: [{ question: 'Which database?', header: 'db', options: [], multiSelect: false }],
    answers: [],
    ...overrides,
  };
}

function node(overrides: Partial<ChatNodeState> = {}): ChatNodeState {
  return {
    nodeId: 'n-1',
    kind: 'chat',
    chatId: 'n-1',
    projectId: 'p-1',
    messages: [{ id: 'm-1', role: 'assistant', text: 'thinking' }],
    followUps: [],
    status: 'streaming',
    ...overrides,
  } as unknown as ChatNodeState;
}

describe('isAwaitingUserInput', () => {
  it('is false with no pending request, a null request, or a missing node', () => {
    expect(isAwaitingUserInput(node())).toBe(false);
    expect(isAwaitingUserInput(node({ pendingUserInput: null }))).toBe(false);
    expect(isAwaitingUserInput(undefined)).toBe(false);
  });
});

describe('selectPendingWaits', () => {
  it('lists questions and approvals together, oldest wait first, an unknown start before the rest', () => {
    const pending = selectPendingWaits({
      'n-1': node({ nodeId: 'n-1', title: 'First' }),
      'n-2': node({ nodeId: 'n-2', title: 'Second', pendingUserInput: request({ requestId: 7, since: 300 }), pendingPermission: { requestId: 2, title: 'git push origin dev', options: [], since: 100 } }),
      'n-3': node({ nodeId: 'n-3', title: 'Third', pendingUserInput: request({ requestId: 8, since: 200 }) }),
      'n-4': node({ nodeId: 'n-4', title: 'Fourth', pendingUserInput: request({ requestId: 9 }) }),
      'n-5': node({ nodeId: 'n-5', title: 'Gone', deletedAt: 1, pendingPermission: { requestId: 1, title: 'rm', options: [], since: 1 } }),
    });
    expect(pending.map((wait) => `${wait.kind}:${wait.nodeId}`)).toEqual(['question:n-4', 'approval:n-2', 'question:n-3', 'question:n-2']);
    expect(pending[1]).toMatchObject({ title: 'Second', text: 'git push origin dev', requestId: 2, anchorMessageId: 'm-1', since: 100 });
  });

  it('dates an ask restored from its stored card by the end of the text before it', () => {
    const [wait] = selectPendingWaits({
      'n-1': node({
        messages: [{ id: 'm-1', role: 'assistant', text: '', blocks: [
          { id: 'b0', kind: 'answer', rawText: 'Draft ready.', startedAt: 40, endedAt: 90 },
          { id: 'b1', kind: 'user-input', requestId: 1, section: 'answer', rawOffset: 12 },
        ] }] as never,
        pendingUserInput: request(),
      }),
    });
    expect(wait.since).toBe(90);
  });

  it('points at the message that asks, not one sent after it that waits for its turn', () => {
    const [wait] = selectPendingWaits({
      'n-1': node({
        messages: [
          { id: 'asking', role: 'assistant', text: '', blocks: [
            { id: 'b0', kind: 'answer', rawText: 'Draft ready.', startedAt: 40, endedAt: 90 },
            { id: 'b1', kind: 'user-input', requestId: 1, section: 'answer', rawOffset: 12 },
          ] },
          { id: 'u-waiting', role: 'user', text: 'Add it' },
          { id: 'waiting', role: 'assistant', text: '', blocks: [] },
        ] as never,
        pendingUserInput: request(),
      }),
    });
    expect(wait).toMatchObject({ anchorMessageId: 'asking', since: 90 });
  });

  it('falls back to empty strings / null rather than throwing on sparse nodes', () => {
    const pending = selectPendingWaits({
      'n-1': node({
        title: undefined,
        messages: [],
        pendingUserInput: request({ questions: [] }),
      }),
    });
    expect(pending).toEqual([
      { kind: 'question', nodeId: 'n-1', title: '', text: '', requestId: 1, anchorMessageId: null, since: null },
    ]);
  });
});

describe('heldByWaitQueue', () => {
  it('holds an open question or a tool approval of a live node', () => {
    const permission = { requestId: 1, title: 'Run', options: [] };
    expect(heldByWaitQueue(node({ pendingPermission: permission }), 'approval')).toBe(true);
    expect(heldByWaitQueue(node({ pendingPermission: permission, deletedAt: 1 }), 'approval')).toBe(false);
    expect(heldByWaitQueue(node({ pendingPermission: permission }), 'question')).toBe(false);
    expect(heldByWaitQueue(node({ pendingUserInput: request() }), 'question')).toBe(true);
    expect(heldByWaitQueue(node({ pendingUserInput: request({ resolved: true }) }), 'question')).toBe(false);
  });
});

describe('pendingWaitsEqual', () => {
  const a = { kind: 'question' as const, nodeId: 'n-1', title: 'T', text: 'Q?', requestId: 1, anchorMessageId: 'm-1', since: 5 };

  it('treats field-wise identical lists as equal', () => {
    expect(pendingWaitsEqual([a], [{ ...a }])).toBe(true);
  });

  it('detects length, kind, text, requestId and wait start changes', () => {
    expect(pendingWaitsEqual([a], [])).toBe(false);
    expect(pendingWaitsEqual([a], [{ ...a, kind: 'approval' }])).toBe(false);
    expect(pendingWaitsEqual([a], [{ ...a, text: 'other?' }])).toBe(false);
    expect(pendingWaitsEqual([a], [{ ...a, requestId: 2 }])).toBe(false);
    expect(pendingWaitsEqual([a], [{ ...a, since: 6 }])).toBe(false);
  });
});
