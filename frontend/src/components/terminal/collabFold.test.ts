import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../../state/chatTypes';
import { collabFoldWords, planCollabFolds } from './collabFold';

const u = (id: string, from?: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id, role: 'user', text: id, toolCalls: [], ...(from ? { threadMessage: { fromNodeId: `n-${from}`, fromTitle: from } } : {}), ...extra,
});
const a = (id: string, told?: string): ChatMessage => ({
  id, role: 'assistant', text: id,
  toolCalls: told ? [{ id: `${id}-t`, title: 'mcp____michi_internal____show_to_user', status: 'completed', inputJson: JSON.stringify({ text: told }) }] : [],
});

describe('planCollabFolds', () => {
  it('keeps an automatic continuation in its turn and ignores a refused show_to_user', () => {
    const refusedCall = { ...a('r2'), toolCalls: [{ id: 'x', title: 'show_to_user', status: 'completed', inputJson: '{"text":"Hi"}', output: 'NOT_FOLDED: answer the user directly' }] };
    const messages = [u('t1', 'Settings'), a('r1'), u('more', undefined, { autoContinue: { reason: 'cap' } as never }), refusedCall, u('q')];
    const folds = [...planCollabFolds(messages, false).values()];
    expect(folds.map((f) => [f.start, f.end, f.told.length])).toEqual([[0, 4, 0]]);
  });

  it('keeps an Agent Run wake in the turn before it, as one that stored no message did', () => {
    const wake = u('wake', undefined, { agentRunWake: { kind: 'end', runIds: ['run-1'] } });
    const folds = [...planCollabFolds([u('t1', 'Settings'), a('r1'), wake, a('r2'), u('q')], false).values()];
    expect(folds.map((f) => [f.start, f.end])).toEqual([[0, 4]]);
  });

  it('folds consecutive thread turns, ends a fold at a told line and at the person\'s message', () => {
    const messages = [u('q'), a('r'), u('t1', 'Schedule'), a('r1'), u('t2', 'Settings'), a('r2', 'Try it on a phone.'), u('t3', 'Schedule'), a('r3'), u('q2'), a('r4'), u('t4', 'Settings'), a('r5')];
    const folds = [...planCollabFolds(messages, false).values()];
    expect(folds.map((f) => [f.start, f.end])).toEqual([[2, 6], [6, 8], [10, 12]]);
    expect(folds[0].told).toEqual([{ messageIndex: 5, text: 'Try it on a phone.' }]);
    expect(collabFoldWords(folds[0])).toEqual({ lead: 'Talked with Schedule, Settings', rest: '2 messages' });
  });

  it('marks the tail fold live while it streams', () => {
    const live = [...planCollabFolds([u('q'), a('r'), u('t1', 'Settings')], true).values()];
    expect(live[0]).toMatchObject({ start: 2, end: 3, live: true });
    expect(collabFoldWords(live[0]).lead).toBe('Replying to Settings…');
  });

  it('shows scheduled runs as they are, and a scheduled run ends the fold before it', () => {
    const job = (id: string) => u(id, undefined, { scheduledJobId: 'j' });
    expect(planCollabFolds([job('job'), a('r')], false).size).toBe(0);
    expect(planCollabFolds([job('job'), a('r'), job('job2'), a('r2')], true).size).toBe(0);
    const folds = [...planCollabFolds([u('t1', 'Settings'), a('r1'), job('job'), a('r2')], false).values()];
    expect(folds.map((f) => [f.start, f.end])).toEqual([[0, 2]]);
  });

  it('keeps a turn with a card in view', () => {
    const asks = { ...a('r2'), blocks: [{ id: 'b', kind: 'user-input', requestId: 1, section: 'answer', rawOffset: 0 }] } as ChatMessage;
    const folds = [...planCollabFolds([u('t1', 'Settings'), a('r1'), u('t2', 'Settings'), asks, u('t3', 'Settings'), a('r3')], false).values()];
    expect(folds.map((f) => [f.start, f.end])).toEqual([[0, 2], [4, 6]]);
  });

  it('shows a turn the person steered into, and folds one a thread steered into', () => {
    const mine = u('steer', undefined, { steered: true });
    const relayed = u('relay', 'Settings', { steered: true });
    expect([...planCollabFolds([u('t1', 'Settings'), mine, a('r1')], false).values()]).toHaveLength(0);
    expect([...planCollabFolds([u('t1', 'Settings'), relayed, a('r1')], false).values()].map((f) => [f.start, f.end])).toEqual([[0, 3]]);
  });

  it('leaves a thread with no collaboration unfolded, and plan steps and Companion sends shown', () => {
    expect(planCollabFolds([u('q'), a('r'), u('q2'), a('r2')], false).size).toBe(0);
    const step = u('s', 'Plan', { threadMessage: { fromNodeId: 'n-p', fromTitle: 'Plan', plan: { runId: 'r', stepId: 's' } as never } });
    const sent = u('c', 'Michi', { companionSend: { runId: 'c' } as never });
    expect(planCollabFolds([step, a('r1'), sent, a('r2')], false).size).toBe(0);
  });
});
