import { describe, expect, it } from 'vitest';
import type { AssistantBlock, SubagentInfo, ToolCallState } from '../../state/chatTypes';
import { hasSteps, REMARK_CHARS, splitSteps, stepItems, type StepSplit, type StepStatus } from './stepParts';

const LONG = 'x'.repeat(REMARK_CHARS + 1);
const MARK: Record<string, StepStatus> = { '-': 'pending', '>': 'in_progress', '+': 'completed', '!': 'blocked' };

/**
 * A reply from a script: `steps:> a|- b` is a steps call, `run x` and `ask`
 * calls and questions, `script x` a Code Mode script's row, `think x` a thought,
 * anything else text. Each entry starts a second after the one before.
 */
function reply(script: string[], over: Partial<Record<number, Partial<ToolCallState>>> = {}) {
  const blocks: AssistantBlock[] = [];
  const toolCalls: ToolCallState[] = [];
  let run = 0;
  script.forEach((line, k) => {
    const at = 1000 * (k + 1);
    const call = (title: string, input: unknown) => {
      toolCalls.push({ id: `t${k}`, title, status: 'completed', inputJson: JSON.stringify(input), startedAt: at, endedAt: at + 500, ...over[k] } as ToolCallState);
      blocks.push({ id: `b${k}`, kind: 'tool', toolCallId: `t${k}`, section: 'answer', rawOffset: run });
    };
    if (line.startsWith('steps:')) {
      call('mcp____michi_internal____steps', { steps: line.slice(6).split('|').map((step) => {
        const [text, note] = step.slice(2).split(' ~ ');
        return { text, status: MARK[step[0]], ...(note ? { note } : {}) };
      }) });
    } else if (line.startsWith('run ')) call('Bash', { command: line.slice(4) });
    else if (line.startsWith('script ')) call('REPL', { code: line.slice(7), command: line });
    else if (line === 'ask') blocks.push({ id: `b${k}`, kind: 'user-input', requestId: k, section: 'answer', rawOffset: run });
    else if (line.startsWith('think ')) { blocks.push({ id: `b${k}`, kind: 'thinking', rawText: line.slice(6), startedAt: at }); run = 0; }
    else { blocks.push({ id: `b${k}`, kind: 'answer', rawText: line, startedAt: at }); run += line.length; }
  });
  return { blocks, toolCalls };
}

const said = (blocks: readonly AssistantBlock[], tools: readonly ToolCallState[]) => blocks.map((block) => (block.kind === 'tool'
  ? JSON.parse(tools.find((tool) => tool.id === block.toolCallId)!.inputJson!).command
  : block.kind === 'user-input' ? 'ask' : (block as { rawText: string }).rawText));

function cut(script: string[], opts: Partial<Parameters<typeof splitSteps>[2]> = {}, over?: Parameters<typeof reply>[1]) {
  const { blocks, toolCalls } = reply(script, over);
  const split = splitSteps(blocks, toolCalls, { live: false, ...opts });
  if (!split) return null;
  const words = (list: readonly AssistantBlock[]) => said(list, toolCalls);
  return {
    split,
    before: words(split.before),
    rows: split.rows.map((row) => [row.steps.map((step) => step.text).join('+'), ...words(row.blocks)]),
    rest: words(split.rest),
  };
}

const all = (split: StepSplit) => [...split.above, ...split.before, ...split.rows.flatMap((row) => row.blocks), ...split.lifted, ...split.rest];

describe('splitSteps', () => {
  it('leaves a reply without a list as it is, and one whose list was refused or is not whole yet', () => {
    expect(cut(['run a', 'Done.'])).toBeNull();
    expect(cut(['steps:> a', 'Done.'], {}, { 0: { status: 'failed' } })).toBeNull();
    expect(cut(['steps:> a'], { live: true }, { 0: { status: 'in_progress', inputJson: '{"steps":[{"te' } })).toBeNull();
    expect(cut(['steps:>  '], {})).toBeNull();
  });

  it('puts work under the step that was in progress, and the work before the list in its own row', () => {
    const { before, rows, rest } = cut([
      'Let me look.', 'run read', 'steps:> a|- b', 'run a1', 'A note.', 'run a2', 'steps:+ a|> b', 'run b1', 'steps:+ a|+ b', 'All done.',
    ])!;
    expect(before).toEqual(['Let me look.', 'read']);
    expect(rows).toEqual([['a', 'a1', 'A note.', 'a2'], ['b', 'b1']]);
    expect(rest).toEqual(['All done.']);
  });

  it('puts a script that opened by writing the list with the calls it made after it', () => {
    const { split, before, rows } = cut(['script 1', 'steps:> a|- b', 'run a1', 'script 2', 'steps:+ a|> b', 'run b1', 'script 3', 'run b2', 'steps:+ a|+ b', 'Done.'])!;
    expect(before).toEqual([]);
    expect(rows).toEqual([['a', 'script 1', 'a1'], ['b', 'script 2', 'b1', 'script 3', 'b2']]);
    expect(split.id, 'the card is named by its steps call').toBe('t1');
    expect(split.rows[0].steps[0].ms, 'timed from the list').toBe(3000);
    expect(cut(['script 0', 'run read', 'steps:> a', 'run a1', 'Done.']), 'a script that looked around first stays above')
      .toMatchObject({ before: ['script 0', 'read'], rows: [['a', 'a1']] });
  });

  it('gives steps done together one part: started in one call, or ended without a start', () => {
    expect(cut(['steps:> a|- b|- c', 'run 1', 'steps:+ a|+ b|> c', 'run 2', 'steps:+ a|+ b|+ c', 'Done.'])!.rows)
      .toEqual([['a+b', '1'], ['c', '2']]);
    expect(cut(['steps:> a|> b', 'run 1', 'steps:+ a|+ b', 'Done.'])!.rows).toEqual([['a+b', '1']]);
  });

  it('leaves a step that was over in the first list without a part', () => {
    expect(cut(['run 0', 'steps:+ a|> b', 'run 1', 'steps:+ a|+ b', 'Done.'])).toMatchObject({ before: ['0'], rows: [['a'], ['b', '1']] });
  });

  it('files work done while no step was in progress under the step that starts or ends next', () => {
    expect(cut(['steps:- a|- b', 'run 1', 'steps:> a|- b', 'run 2', 'steps:+ a|+ b', 'Done.'])!.rows).toEqual([['a+b', '1', '2']]);
    expect(cut(['steps:- a|- b', 'run 1', 'steps:+ a|- b', 'run 2', 'steps:+ a|+ b', 'Done.'])!.rows).toEqual([['a+b', '1', '2']]);
  });

  it('keeps the work of a step the agent dropped, reworded or never started', () => {
    expect(cut(['steps:> a|- b', 'run 1', 'steps:> c|- b', 'run 2', 'Done.'])!.rows, 'reworded: the same step').toEqual([['c', '1', '2'], ['b']]);
    expect(cut(['steps:> a|- b', 'run 1', 'steps:+ a|> x|- b', 'run 2', 'steps:+ a|> b', 'run 3', 'Done.'])!.rows, 'dropped: with the step before')
      .toEqual([['a', '1', '2'], ['b', '3']]);
    expect(cut(['run 0', 'steps:- a|- b', 'run 1', 'Done.'])).toMatchObject({ before: ['0', '1'], rows: [['a'], ['b']] });
  });

  it('never loses or repeats a block', () => {
    const script = ['Hi.', 'think t', 'run 0', 'steps:> a|- b|- c', 'run 1', 'ask', 'steps:! a|- b|> c', 'run 2', 'steps:> a|> d|+ c', 'run 3', 'steps:+ c|+ d', 'run 4', LONG, 'Bye.'];
    for (let n = 4; n <= script.length; n++) {
      for (const live of [true, false]) {
        const { blocks, toolCalls } = reply(script.slice(0, n));
        const kept = all(splitSteps(blocks, toolCalls, { live })!).map((block) => block.id).sort();
        const steps = new Set(toolCalls.filter((tool) => tool.title.endsWith('steps')).map((tool) => tool.id));
        expect(kept, `${n} live=${live}`).toEqual(blocks.filter((block) => block.kind !== 'tool' || !steps.has(block.toolCallId)).map((block) => block.id).sort());
      }
    }
  });

  it('times a step from its start to its end, over every time it ran', () => {
    const { split } = cut(['steps:> a|- b', 'run 1', 'steps:! a|> b', 'run 2', 'steps:> a|+ b', 'run 3', 'steps:+ a|+ b', 'Done.'])!;
    expect(split.rows.map((row) => row.steps[0].ms)).toEqual([4000, 2000]);
    const live = cut(['steps:> a|- b', 'run 1'], { live: true })!.split.rows.map((row) => row.steps[0]);
    expect(live).toMatchObject([{ startedAt: 1000, ms: 0 }, {}]);
    expect(live[1].ms).toBeUndefined();
  });

  it('keeps a blocked step’s note', () => {
    expect(cut(['steps:> a', 'run 1', 'steps:! a ~ a signing key', 'I need a key.'])!.split.rows[0].steps[0]).toMatchObject({ status: 'blocked', note: 'a signing key' });
  });

  describe('where the answer starts', () => {
    const work = ['steps:> a|- b', 'run 1'];
    it('live, short text belongs to the step under way, and text too long for a remark is the answer', () => {
      expect(cut([...work, 'Now b.'], { live: true })).toMatchObject({ rows: [['a', '1', 'Now b.'], ['b']], rest: [] });
      expect(cut([...work, LONG], { live: true })).toMatchObject({ rows: [['a', '1'], ['b']], rest: [LONG] });
    });
    it('live, once every step has ended even short text is the answer', () => {
      expect(cut([...work, 'steps:+ a|+ b', 'Done.'], { live: true })!.rest).toEqual(['Done.']);
    });
    it('over, it follows the last list; an answer written before the last list is still the answer', () => {
      expect(cut([...work, 'Marking it done.', 'steps:+ a|+ b', 'Done.'])).toMatchObject({ rows: [['a+b', '1', 'Marking it done.']], rest: ['Done.'] });
      expect(cut([...work, LONG, 'steps:+ a|+ b'])!.rest).toEqual([LONG]);
      expect(cut([...work, LONG, 'steps:+ a|+ b', 'Anything else?'])!.rest).toEqual([LONG, 'Anything else?']);
      expect(cut([...work, 'Short.', 'steps:+ a|+ b'])!.rest).toEqual(['Short.']);
      expect(cut([...work, 'Stopped here.'])!.rest).toEqual(['Stopped here.']);
    });
    it('over or live, a script that only wrote the list or asked leaves the answer before it out, and has no row under it', () => {
      for (const live of [false, true]) {
        expect(cut([...work, LONG, 'script 2', 'steps:+ a|+ b', 'ask', 'Pick one.'], { live })).toMatchObject({ rows: [['a+b', '1']], rest: [LONG, 'ask', 'Pick one.'] });
      }
      expect(cut([...work, LONG, 'script 2', 'steps:+ a|+ b', 'run 2', 'Done.'])!.rest, 'one that worked too').toEqual(['Done.']);
    });
    it('a reply cut off at its work has none', () => {
      expect(cut([...work, 'Next.', 'run 2'])).toMatchObject({ rows: [['a', '1', 'Next.', '2'], ['b']], rest: [] });
    });
    it('places what follows the answer’s text by that text alone', () => {
      const { split } = cut(['Look. ', 'steps:> a', 'run 1', 'steps:+ a', 'Answer.', 'ask'])!;
      expect(split.rest.at(-1)).toMatchObject({ kind: 'user-input', rawOffset: 'Answer.'.length });
    });
  });

  it('keeps questions and pictures out of the steps', () => {
    const { split, rows } = cut(['steps:> a', 'run 1', 'ask', 'run 2'], { live: true })!;
    expect(rows).toEqual([['a', '1', '2']]);
    expect(split.lifted).toMatchObject([{ kind: 'user-input', rawOffset: 0 }]);
  });

  it('leaves long text before the list, and what answers a steered message, plain over the card', () => {
    const over = (script: string[], steered = false) => { const { split, before } = cut(script, { steered })!; return [split.above.length, before]; };
    expect(over(['run 0', LONG, 'run 1', 'steps:> a', 'run 2'])).toEqual([2, ['1']]);
    expect(over(['Sure, I’ll do that.', 'run 1', 'steps:> a', 'run 2'])).toEqual([0, ['Sure, I’ll do that.', '1']]);
    expect(over(['Sure, I’ll do that.', 'run 1', 'steps:> a', 'run 2'], true)).toEqual([1, ['1']]);
  });

  it('reads a list sent as a JSON string, and takes no subagent’s list for the reply’s', () => {
    const asText = JSON.stringify({ steps: JSON.stringify([{ text: 'a', status: 'in_progress' }]) });
    expect(cut(['steps:- z', 'run 1'], {}, { 0: { inputJson: asText } })!.rows).toEqual([['a', '1']]);
    const relayed = [{ sessionId: 's', activity: [{ kind: 'tool', id: 't2' }] }] as unknown as SubagentInfo[];
    expect(cut(['steps:> a', 'run 1', 'steps:> other', 'run 2'], { subagents: relayed })!.split.rows.map((row) => row.steps[0].text)).toEqual(['a']);
    expect(cut(['steps:> a'], { subagents: [{ sessionId: 's', activity: [{ kind: 'tool', id: 't0' }] }] as unknown as SubagentInfo[] })).toBeNull();
  });
});

describe('hasSteps', () => {
  it('is true for a list in the stretch that starts at `from`', () => {
    const { blocks, toolCalls } = reply(['steps:> a', 'run 1', 'run 2']);
    expect([hasSteps(blocks, toolCalls), hasSteps(blocks, toolCalls, 1), hasSteps([], toolCalls)]).toEqual([true, false, false]);
  });
});

describe('stepItems', () => {
  it('shows thoughts, remarks and calls in order, joins the fragments of a thought and hides the reply’s metadata lines', () => {
    const { blocks, toolCalls } = reply(['think one ', 'think two', 'run 1', '\n\n', 'A note.\n[TITLE: x]']);
    const byId = new Map(toolCalls.map((tool) => [tool.id, tool]));
    expect(stepItems(blocks, byId, true).map((item) => [item.kind, item.kind === 'tool' ? item.tool.id : item.text]))
      .toEqual([['thought', 'one two'], ['tool', 't2'], ['remark', 'A note.']]);
    expect(stepItems(blocks, byId, false).map((item) => item.kind)).toEqual(['tool', 'remark']);
  });
});
