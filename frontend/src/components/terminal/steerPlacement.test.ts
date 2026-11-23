import { describe, expect, it } from 'vitest';
import type { AssistantBlock, ChatMessage, ToolCallState } from '../../state/chatTypes';
import { blocksBefore, splitReplyAtSteers, steerLayout } from './steerPlacement';

const answer = (id: string, rawText: string, startedAt?: number): AssistantBlock =>
  ({ id, kind: 'answer', rawText, ...(startedAt !== undefined ? { startedAt } : {}) });
const tool = (id: string, rawOffset: number, section: 'answer' | 'thinking' = 'answer'): AssistantBlock =>
  ({ id: `b-${id}`, kind: 'tool', toolCallId: id, section, rawOffset });
const call = (id: string, startedAt?: number): ToolCallState =>
  ({ id, title: id, status: 'completed', ...(startedAt !== undefined ? { startedAt } : {}) });

describe('blocksBefore', () => {
  const blocks = [answer('b1', 'Pulling.', 100), tool('t1', 8), answer('b2', 'Merged.', 300)];
  const tools = [call('t1', 200)];

  it('counts the blocks that started before the message arrived', () => {
    expect(blocksBefore(blocks, tools, 50)).toBe(0);
    expect(blocksBefore(blocks, tools, 150)).toBe(1);
    expect(blocksBefore(blocks, tools, 250)).toBe(2);
    expect(blocksBefore(blocks, tools, 400)).toBe(3);
  });

  it('keeps an untimed block with the one before it', () => {
    const image: AssistantBlock = { id: 'img', kind: 'image', workspaceId: 'w', path: 'a.png', mimeType: 'image/png', size: 1 };
    expect(blocksBefore([answer('b1', 'Here.', 100), image, answer('b2', 'More.', 300)], [], 200)).toBe(2);
  });

  it('gives 0 for a reply saved before blocks had times', () => {
    expect(blocksBefore([answer('b1', 'Old.'), tool('t1', 4)], [call('t1')], 200)).toBe(0);
  });
});

describe('steerLayout', () => {
  const user = (id: string, createdAt: number, steered = false): ChatMessage =>
    ({ id, role: 'user', text: id, toolCalls: [], createdAt, ...(steered ? { steered: true } : {}) });
  const reply: ChatMessage = {
    id: 'a1', role: 'assistant', text: '', toolCalls: [call('t1', 200)], createdAt: 60,
    blocks: [answer('b1', 'Pulling.', 100), tool('t1', 8), answer('b2', 'Merged.', 300)],
  };

  it('places each steered message at the blocks shown when it arrived', () => {
    const layout = steerLayout([user('u1', 50), user('s1', 150, true), user('s2', 250, true), reply]);
    expect(layout.byReply.get('a1')).toEqual([{ at: 1, id: 's1' }, { at: 2, id: 's2' }]);
    expect([...layout.inline]).toEqual([['s1', 1], ['s2', 2]]);
  });

  it('leaves a message sent before the reply showed anything above it', () => {
    const layout = steerLayout([user('u1', 50), user('s1', 70, true), user('s2', 250, true), reply]);
    expect(layout.byReply.get('a1')).toEqual([{ at: 2, id: 's2' }]);
    expect(layout.inline.has('s1')).toBe(false);
  });

  it('places nothing without steered messages', () => {
    const layout = steerLayout([user('u1', 50), reply, user('u2', 400)]);
    expect(layout.byReply.size).toBe(0);
    expect(layout.inline.size).toBe(0);
  });
});

describe('splitReplyAtSteers', () => {
  it('cuts the blocks into stretches, each followed by its steered message', () => {
    const blocks = [answer('b1', 'Pulling.', 100), tool('t1', 8), answer('b2', 'Merged.', 300)];
    const segments = splitReplyAtSteers(blocks, [{ at: 2, id: 's1' }]);
    expect(segments.map((s) => [s.blocks.map((b) => b.id), s.steerId])).toEqual([
      [['b1', 'b-t1'], 's1'],
      [['b2'], undefined],
    ]);
  });

  it('rebases a later stretch\'s tool offsets to its own text', () => {
    const blocks = [answer('b1', 'Pulling.', 100), tool('t1', 8), answer('b2', 'Now:', 300), tool('t2', 12)];
    const [, after] = splitReplyAtSteers(blocks, [{ at: 2, id: 's1' }]);
    expect(after.blocks[1]).toMatchObject({ id: 'b-t2', rawOffset: 4 });
    // A thought's tools count from the thought, which is in the stretch.
    const thought = [answer('b1', 'Pulling.', 100), tool('t1', 8),
      { id: 'th', kind: 'thinking', rawText: 'hmm', startedAt: 300 } as AssistantBlock, tool('t2', 3, 'thinking')];
    expect(splitReplyAtSteers(thought, [{ at: 2, id: 's1' }])[1].blocks[1]).toMatchObject({ rawOffset: 3 });
  });

  it('keeps an unchanged stretch from the previous split', () => {
    const blocks = [answer('b1', 'Pulling.', 100), tool('t1', 8)];
    const first = splitReplyAtSteers(blocks, [{ at: 2, id: 's1' }]);
    const next = splitReplyAtSteers([...blocks, answer('b2', 'Merged.', 300)], [{ at: 2, id: 's1' }], first);
    expect(next[0]).toBe(first[0]);
    expect(next[1]).not.toBe(first[1]);
  });
});
