import { describe, expect, it } from 'vitest';
import type { AssistantBlock, ToolCallState } from '../../state/chatTypes';
import { splitFinishedTurn } from './workFold';

const bash = (id: string, status: ToolCallState['status'] = 'completed'): ToolCallState => ({
  id, title: 'Bash', kind: 'bash', status, inputJson: JSON.stringify({ command: `echo ${id}`, description: `Run ${id}` }),
});
const answer = (id: string, rawText: string): AssistantBlock => ({ id, kind: 'answer', rawText });
const tool = (id: string, rawOffset: number): AssistantBlock => ({ id: `b-${id}`, kind: 'tool', toolCallId: id, section: 'answer', rawOffset });

const NOTE = 'No overlap. Committing.';
const FINAL = 'Merged into dev.';
// The screenshot turn's shape: one answer run, prose and tools alternating.
const turn: AssistantBlock[] = [
  tool('t1', 0),
  answer('a1', NOTE),
  tool('t2', NOTE.length),
  answer('a2', FINAL),
];

describe('splitFinishedTurn', () => {
  it('folds everything up to the last tool and keeps what follows as the final answer', () => {
    const split = splitFinishedTurn(turn, [bash('t1'), bash('t2')], true);
    expect(split?.work.map((b) => b.id)).toEqual(['b-t1', 'a1', 'b-t2']);
    expect(split?.final.map((b) => b.id)).toEqual(['a2']);
    expect(split?.tools.map((t) => t.id)).toEqual(['t1', 't2']);
    expect(split?.notes).toBe(1);
    expect(split?.lifted).toEqual([]);
  });

  it('leaves a turn without a final answer alone', () => {
    expect(splitFinishedTurn(turn.slice(0, 3), [bash('t1'), bash('t2')], true)).toBeNull();
    // Sentinels alone are not an answer.
    expect(splitFinishedTurn([...turn.slice(0, 3), answer('a2', '\n\n[TITLE: Merge]')], [bash('t1'), bash('t2')], true)).toBeNull();
  });

  it('leaves work that would show as one line alone', () => {
    const blocks = [tool('t1', 0), tool('t2', 0), answer('a1', FINAL)];
    expect(splitFinishedTurn(blocks, [bash('t1'), bash('t2')], true)).toBeNull();
  });

  it('folds a turn whose hidden metadata call came after its answer', () => {
    const overview: ToolCallState = { id: 'h1', title: 'set_branch_overview', status: 'completed' };
    const split = splitFinishedTurn([...turn, tool('h1', NOTE.length + FINAL.length)], [bash('t1'), bash('t2'), overview], true);
    expect(split?.work.map((b) => b.id)).toEqual(['b-t1', 'a1', 'b-t2']);
    expect(split?.final.map((b) => b.id)).toEqual(['a2', 'b-h1']);
    expect(split?.tools.map((t) => t.id)).toEqual(['t1', 't2']);
  });

  it('leaves a turn alone while one of its tools still runs', () => {
    expect(splitFinishedTurn(turn, [bash('t1', 'running'), bash('t2')], true)).toBeNull();
  });

  it('rebases the final answer’s question onto its own run and lifts images and questions out of the work', () => {
    const image: AssistantBlock = { id: 'img', kind: 'image', workspaceId: 'w', path: 'shot.png', mimeType: 'image/png', size: 1 };
    const early: AssistantBlock = { id: 'q1', kind: 'user-input', requestId: 1, section: 'answer', rawOffset: NOTE.length };
    const late: AssistantBlock = { id: 'q2', kind: 'user-input', requestId: 2, section: 'answer', rawOffset: NOTE.length + 6 };
    const blocks = [tool('t1', 0), answer('a1', NOTE), early, image, tool('t2', NOTE.length), answer('a2', 'Asked:'), late, answer('a3', FINAL)];
    const split = splitFinishedTurn(blocks, [bash('t1'), bash('t2')], true);
    expect(split?.work.map((b) => b.id)).toEqual(['b-t1', 'a1', 'b-t2']);
    expect(split?.lifted).toEqual([{ ...early, rawOffset: 0 }, image]);
    // q2 sat 6 characters into "Asked:" once the note before it is left behind.
    expect(split?.final).toEqual([answer('a2', 'Asked:'), { ...late, rawOffset: 6 }, answer('a3', FINAL)]);
  });

  it('ends the work at the last thought and counts hidden thoughts as nothing', () => {
    const thought: AssistantBlock = { id: 'th', kind: 'thinking', rawText: 'Checking the merge base.' };
    const blocks = [answer('a1', NOTE), tool('t1', NOTE.length), thought, answer('a2', FINAL)];
    expect(splitFinishedTurn(blocks, [bash('t1')], true)?.work.map((b) => b.id)).toEqual(['a1', 'b-t1', 'th']);
    // Hidden, the thought adds no line; the note and the tool still fold.
    expect(splitFinishedTurn(blocks, [bash('t1')], false)?.notes).toBe(1);
    // A lone thought is one line.
    expect(splitFinishedTurn([thought, answer('a2', FINAL)], [], true)).toBeNull();
    expect(splitFinishedTurn([answer('a1', NOTE), thought, answer('a2', FINAL)], [], false)).toBeNull();
  });

  // 2026-12-16: an answer, a show_blocks that failed, a thought, its retry's form and one closing
  // line folded the whole answer as a note. Calls that only show or record are not work.
  const ANSWER = '[TITLE: Menu]\n\n#### 结论\nKeep Regenerate title; drop Copy link.';
  const CLOSE = 'That is one line in threadRowContextMenu.ts.';
  const michiCall = (id: string, title: string, status: ToolCallState['status'] = 'completed'): ToolCallState => ({ id, title, status });

  it('keeps the answer out when only a card, a question or a note to memory follows it', () => {
    const work = [tool('t1', 0), answer('a1', NOTE), tool('t2', NOTE.length)];
    const thought: AssistantBlock = { id: 'th', kind: 'thinking', rawText: 'Use keyvalue instead.' };
    const form: AssistantBlock = { id: 'set', kind: 'blocks', blocks: [], fallbackText: '' };
    const cases: Array<[string, AssistantBlock[], ToolCallState[]]> = [
      ['a failed show_blocks, a thought and its retry', [answer('a2', ANSWER), tool('s1', ANSWER.length), thought, form, answer('a3', CLOSE)],
        [michiCall('s1', 'mcp____michi_internal____show_blocks', 'failed')]],
      ['a question (Kiro)', [answer('a2', ANSWER), tool('q1', ANSWER.length), answer('a3', CLOSE)], [michiCall('q1', 'Completed: @michi/ask_user')]],
      ['a schema load, a plan card and a memory (Codex, Pi)', [answer('a2', ANSWER), tool('l1', ANSWER.length), tool('p1', ANSWER.length),
        tool('m1', ANSWER.length), answer('a3', CLOSE)],
        [michiCall('l1', 'tool_search'), michiCall('p1', 'michi_internal____propose_delegation_policy'), michiCall('m1', 'memory_save')]],
      // 2026-12-31: the script's own row counted as work.
      ['a Code Mode script that only asked (Claude)', [answer('a2', ANSWER), tool('r1', ANSWER.length), tool('q1', ANSWER.length), answer('a3', CLOSE)],
        [michiCall('r1', 'REPL'), michiCall('q1', 'mcp____michi_internal____ask_user')]],
    ];
    for (const [name, after, calls] of cases) {
      const split = splitFinishedTurn([...work, ...after], [bash('t1'), bash('t2'), ...calls], true);
      expect(split?.work.map((b) => b.id), name).toEqual(['b-t1', 'a1', 'b-t2']);
      expect(split?.final[0], name).toEqual(answer('a2', ANSWER));
      expect(split?.final.at(-1), name).toEqual(answer('a3', CLOSE));
      expect(split?.notes, name).toBe(1);
    }
    // Without a note, the work is one line and the turn stays as it is.
    expect(splitFinishedTurn([tool('t1', 0), tool('t2', 0), ...cases[0][1]], [bash('t1'), bash('t2'), ...cases[0][2]], true)).toBeNull();
  });

  it('still folds an answer the agent replaced after more work', () => {
    const blocks = [tool('t1', 0), answer('a1', ANSWER), tool('t2', ANSWER.length), answer('a2', CLOSE)];
    const split = splitFinishedTurn(blocks, [bash('t1'), bash('t2')], true);
    expect(split?.work.map((b) => b.id)).toEqual(['b-t1', 'a1', 'b-t2']);
    expect(split?.final.map((b) => b.id)).toEqual(['a2']);
  });

  it('leaves a turn that only showed and recorded things alone', () => {
    const blocks = [answer('a1', ANSWER), tool('q1', ANSWER.length), tool('m1', ANSWER.length), answer('a2', CLOSE)];
    expect(splitFinishedTurn(blocks, [michiCall('q1', 'mcp____michi_internal____ask_user'), michiCall('m1', 'mcp____michi_internal____memory_save')], true)).toBeNull();
  });
});
