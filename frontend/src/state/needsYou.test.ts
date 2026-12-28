import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowNodeDto, WorkflowRunDtoV1 } from 'michi-shared';
import type { ChatMessage } from './chatTypes';
import { conversationTurn, needsYou, openedWork, workflowAsksYou } from './needsYou';

const quiet = { running: false };

describe('needsYou', () => {
  it('counts what asks, whatever the conversation does and however often it was opened', () => {
    expect(needsYou({ asks: true, failed: true, changes: true }, quiet)).toBe('asks');
    expect(needsYou({ asks: true, endedAt: 1, openedAt: 9 }, { running: true, startedAt: 9 })).toBe('asks');
  });

  it.each([['failed'], ['changes']] as const)('counts %s only while nobody is on it', (what) => {
    const item = { [what]: true, endedAt: 100 };
    expect(needsYou(item, quiet)).toBe(what);
    expect(needsYou(item, { running: false, startedAt: 50 })).toBe(what);
    // A turn runs in the conversation that started it.
    expect(needsYou(item, { running: true, startedAt: 50 })).toBeNull();
    // One began after it ended.
    expect(needsYou(item, { running: false, startedAt: 150 })).toBeNull();
    // It ended inside a turn, which got its result and has ended since; a turn that ended before it did not.
    expect(needsYou(item, { running: false, startedAt: 50, endedAt: 150 })).toBeNull();
    expect(needsYou(item, { running: false, startedAt: 50, endedAt: 80 })).toBe(what);
    // The person opened it since; before it ended does not count.
    expect(needsYou({ ...item, openedAt: 150 }, quiet)).toBeNull();
    expect(needsYou({ ...item, openedAt: 50 }, quiet)).toBe(what);
    // No end is known: having opened it is enough.
    expect(needsYou({ [what]: true, openedAt: 1 }, quiet)).toBeNull();
  });

  it("keeps a workflow's own changes until they are applied or discarded", () => {
    expect(needsYou({ changes: true, changesStand: true, endedAt: 100, openedAt: 150 }, { running: true, startedAt: 150 })).toBe('changes');
  });

  it('puts a failure before changes, and nothing else needs the person', () => {
    expect(needsYou({ failed: true, changes: true, endedAt: 1 }, quiet)).toBe('failed');
    expect(needsYou({ endedAt: 1 }, quiet)).toBeNull();
  });
});

describe('conversationTurn', () => {
  const message = (createdAt?: number) => ({ id: 'm', role: 'user', text: '', toolCalls: [], createdAt }) as ChatMessage;
  it('reads the last message with a time, the last completion, and a background turn as running', () => {
    expect(conversationTurn({ status: 'idle', messages: [message(10), message(20), message()], lastCompletedAt: 30 })).toEqual({ running: false, startedAt: 20, endedAt: 30 });
    expect(conversationTurn({ status: 'streaming', messages: [] })).toEqual({ running: true });
    expect(conversationTurn({ status: 'idle', messages: [], backgroundTurnAssistantId: 'a' }).running).toBe(true);
  });
});

describe('workflowAsksYou', () => {
  const run = (patch: Partial<WorkflowRunDtoV1>) => ({ status: 'running', nodes: [], ...patch }) as WorkflowRunDtoV1;
  const step = { id: 's', kind: 'agent', title: 's', status: 'running', needsInput: true } as WorkflowNodeDto;
  it('is an approval, a live step that asks, or a waiting branch', () => {
    expect(workflowAsksYou(run({}))).toBe(false);
    expect(workflowAsksYou(run({ approvals: [{ id: 'a', title: 'Go?', options: [], requestedAt: 1 }] }))).toBe(true);
    expect(workflowAsksYou(run({ nodes: [step] }))).toBe(true);
    expect(workflowAsksYou(run({ nodes: [{ ...step, status: 'completed' }] }))).toBe(false);
    expect(workflowAsksYou(run({ status: 'cancelled', nodes: [step] }))).toBe(false);
    const thread = { key: 't', steps: [{ status: 'waiting' }] };
    expect(workflowAsksYou(run({ multiModel: { threads: [thread] } as unknown as WorkflowRunDtoV1['multiModel'] }))).toBe(true);
    expect(workflowAsksYou(run({ multiModel: { threads: [{ ...thread, removed: true }] } as unknown as WorkflowRunDtoV1['multiModel'] }))).toBe(false);
  });
});

describe('openedWork', () => {
  afterEach(() => openedWork.resetForTest());
  it('keeps the last time an item was open and tells who listens', () => {
    const listener = vi.fn();
    const stop = openedWork.subscribe(listener);
    openedWork.mark('a', 5);
    openedWork.mark('a', 9);
    expect(openedWork.at('a')).toBe(9);
    expect(openedWork.at('b')).toBeUndefined();
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    openedWork.mark('a', 10);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
