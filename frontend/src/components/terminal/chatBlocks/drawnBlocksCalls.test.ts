import { describe, expect, it } from 'vitest';
import type { AssistantBlock, ToolCallState } from '../../../state/chatTypes';
import { withoutDrawnBlocksCalls } from './drawnBlocksCalls';

const tool = (id: string, title: string, status: string): ToolCallState => ({ id, title, status, kind: 'other' });
const call = (id: string): AssistantBlock => ({ id: `b-${id}`, kind: 'tool', toolCallId: id, section: 'answer', rawOffset: 0 });
const shown = (id: string): AssistantBlock => ({ id, kind: 'blocks', blocks: [], fallbackText: '' });
const text = (id: string): AssistantBlock => ({ id, kind: 'answer', rawText: 'A few details first.' });
const ids = (blocks: readonly AssistantBlock[] | undefined) => blocks?.map((b) => b.id);

describe('withoutDrawnBlocksCalls', () => {
  it('drops a finished show_blocks call once its blocks are drawn, in any runtime’s spelling', () => {
    for (const title of ['show_blocks', 'mcp____michi_internal____show_blocks', '@michi/show_blocks', 'Running: @michi/show_blocks']) {
      const blocks = [text('t'), call('c1'), shown('s1')];
      expect(ids(withoutDrawnBlocksCalls(blocks, [tool('c1', title, 'completed')]))).toEqual(['t', 's1']);
    }
  });

  it('keeps the row of a call that runs, failed, stopped or drew nothing', () => {
    const blocks = [call('c1'), shown('s1')];
    expect(ids(withoutDrawnBlocksCalls(blocks, [tool('c1', 'show_blocks', 'in_progress')]))).toEqual(['b-c1', 's1']);
    expect(ids(withoutDrawnBlocksCalls([call('c1')], [tool('c1', 'show_blocks', 'completed')]))).toEqual(['b-c1']);
    // A failed call draws nothing: the set that follows is the next call's.
    const later = [call('c1'), call('c2'), shown('s2')];
    expect(ids(withoutDrawnBlocksCalls(later, [tool('c1', 'show_blocks', 'failed'), tool('c2', 'show_blocks', 'completed')]))).toEqual(['b-c1', 's2']);
    expect(ids(withoutDrawnBlocksCalls(blocks, [tool('c1', 'show_blocks', 'cancelled')]))).toEqual(['b-c1', 's1']);
    // A refusal a runtime reports as completed drew nothing either: the retry after it drew the set.
    const refused = { ...tool('c1', 'show_blocks', 'completed'), output: 'show_blocks failed: blocks[0]: a form in a reply has at most 6 fields' };
    expect(ids(withoutDrawnBlocksCalls(later, [refused, tool('c2', 'show_blocks', 'completed')]))).toEqual(['b-c1', 's2']);
  });

  it('pairs calls and sets in order, and leaves other tools and another server’s show_blocks alone', () => {
    const blocks = [call('c1'), call('x'), shown('s1'), call('c2'), shown('s2'), call('c3')];
    const tools = [tool('c1', 'show_blocks', 'completed'), tool('x', 'Bash', 'completed'), tool('c2', 'show_blocks', 'completed'), tool('c3', 'show_blocks', 'completed')];
    expect(ids(withoutDrawnBlocksCalls(blocks, tools))).toEqual(['b-x', 's1', 's2', 'b-c3']);
    const other = [call('o1'), shown('s1')];
    expect(ids(withoutDrawnBlocksCalls(other, [tool('o1', 'mcp__other__show_blocks', 'completed')]))).toEqual(['b-o1', 's1']);
  });

  it('drops a Code Mode script’s row with the last of its calls, and keeps the row of one that did more', () => {
    const tools = [tool('r1', 'REPL', 'completed'), tool('c1', 'show_blocks', 'completed'), tool('r2', 'REPL', 'completed'), tool('x', 'Bash', 'completed'), tool('c2', 'show_blocks', 'completed')];
    const blocks = [text('t'), call('r1'), call('c1'), shown('s1'), call('r2'), call('x'), call('c2'), shown('s2'), text('u')];
    expect(ids(withoutDrawnBlocksCalls(blocks, tools))).toEqual(['t', 's1', 'b-r2', 'b-x', 's2', 'u']);
    // The next script's calls are not this one's.
    expect(ids(withoutDrawnBlocksCalls([call('r1'), call('c1'), shown('s1'), text('u'), call('x')], tools))).toEqual(['s1', 'u', 'b-x']);
  });

  it('returns the same list when nothing is hidden, so the reply’s runs stay as they were', () => {
    const blocks = [text('t'), call('x')];
    expect(withoutDrawnBlocksCalls(blocks, [tool('x', 'Bash', 'completed')])).toBe(blocks);
    expect(withoutDrawnBlocksCalls(undefined, [])).toBeUndefined();
  });
});
