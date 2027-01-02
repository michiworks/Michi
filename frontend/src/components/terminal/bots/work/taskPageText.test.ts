import type { WorkWord } from 'michi-shared';
import { describe, expect, it } from 'vitest';
import { saidWords, touchedSteps, type HeardWord } from './taskPageText';
import { NOW, fixtureSnapshot } from './workFixtures';

const home = fixtureSnapshot().tasks.find((task) => task.id === 'home')!;
const word = (id: string, text: string, over: Partial<WorkWord> = {}): WorkWord => ({ id, text, at: NOW, by: 'user', turnId: null, ...over });
const heard = (text: string, how: HeardWord['how'] = null): HeardWord => ({ id: 'sent', text, at: NOW, how });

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

describe('touchedSteps', () => {
  it('names the steps that are new, have new words, or got a reason, not one that only moved on', () => {
    const before = fixtureSnapshot().tasks.filter((step) => step.parentId === 'home');
    const after = before.map((step) => (
      step.id === 'pickup' ? { ...step, why: 'three of you' } : step.id === 'gifts' ? { ...step, title: 'Gifts for three' }
        : step.id === 'flights' ? { ...step, outcome: 'done' as const, result: 'Booked', updatedAt: NOW } : step));
    expect([...touchedSteps(before, [...after, { ...before[0], id: 'seats', title: 'Seats' }])].sort()).toEqual(['gifts', 'pickup', 'seats']);
    expect(touchedSteps(after, after.map((step) => ({ ...step, updatedAt: NOW }))).size).toBe(0);
  });
});
