import type { WorkWord } from 'michi-shared';
import { describe, expect, it } from 'vitest';
import { changedSteps, freshRuns, saidWords, type HeardWord } from './taskPageText';
import { NOW, fixtureSnapshot } from './workFixtures';

const home = fixtureSnapshot().tasks.find((task) => task.id === 'home')!;
const word = (id: string, text: string, over: Partial<WorkWord> = {}): WorkWord => ({ id, text, at: NOW, by: 'user', turnId: null, ...over });
const heard = (text: string, how: HeardWord['how'] = null): HeardWord => ({ id: 'sent', text, at: NOW, how });
const fresh = (was: string, text: string) => freshRuns(was, text).filter((run) => run.fresh).map((run) => run.text);

describe('freshRuns', () => {
  it('finds the words that are new and loses none of the text', () => {
    const was = 'Six nights in Hokkaido from February 8. Hot springs first, then food.';
    const text = 'Four nights in Hokkaido from February 8, one of them in Otaru. Hot springs first, then food.';
    expect(fresh(was, text)).toEqual(['Four nights in Hokkaido from February 8, one of them in Otaru.']);
    expect(freshRuns(was, text).map((run) => run.text).join('')).toBe(text);
  });

  it('takes Chinese by the clause, never by the character, and keeps every space and line', () => {
    expect(fresh('在北海道住六晚，先泡温泉。', '在北海道住四晚，先泡温泉。')).toEqual(['在北海道住四晚，']);
    expect(fresh('Costs 3.5 a day.', 'Costs 3.6 a day.')).toEqual(['Costs 3.6 a day.']);
    const text = '  One.\n\nTwo  three ';
    expect(freshRuns('One. three', text).map((run) => run.text).join('')).toBe(text);
  });

  it('tints nothing in a text that did not change', () => {
    expect(fresh('Same.', 'Same.')).toEqual([]);
    expect(freshRuns(null, 'New.')).toEqual([{ text: 'New.', fresh: false }]);
  });
});

describe('saidWords', () => {
  it('shows a word the moment it is sent, before the task has it', () => {
    expect(saidWords([home], [heard('No raw fish.')], null).at(-1)).toMatchObject({ text: 'No raw fish.', reads: 'Reading…' });
  });

  it('shows it once when the task has it, and nothing beside it once it was read', () => {
    const stored = { ...home, words: [...home.words, word('w2', 'No raw fish.')] };
    expect(saidWords([stored], [heard('No raw fish.')], null).map((said) => said.reads)).toEqual([null, 'Reading…']);
    const read = { ...home, words: [...home.words, word('w2', 'No raw fish.', { turnId: 't2' })] };
    expect(saidWords([read], [heard('No raw fish.')], null).map((said) => said.reads)).toEqual([null, null]);
  });

  it('does not take the same words said long before for the ones just sent', () => {
    expect(saidWords([home], [heard(home.words[0].text)], null)).toHaveLength(2);
  });

  it('says when it will be read: after the action at work, or when the task goes on', () => {
    expect(saidWords([home], [heard('Wait', 'after_action')], 'Booking the flight').at(-1)!.reads).toBe('Reads it right after booking the flight');
    expect(saidWords([{ ...home, state: 'stopped' }], [heard('Wait')], null).at(-1)!.reads).toBe('Reads it when it goes on');
  });
});

describe('changedSteps', () => {
  it('names the steps the last word added, sent back or dropped, only while the text is tinted', () => {
    const { tasks } = fixtureSnapshot();
    const task = { ...home, words: [word('w2', 'Three of us', { turnId: 't2', at: NOW - 1000 })] };
    const steps = tasks.filter((step) => step.parentId === 'home').map((step) => (
      step.id === 'pickup' ? { ...step, why: 'three of you' } : step.id === 'gifts' ? { ...step, createdAt: NOW } : step));
    expect([...changedSteps(task, steps, true)]).toEqual(['pickup', 'gifts']);
    expect(changedSteps(task, steps, false).size).toBe(0);
  });
});
