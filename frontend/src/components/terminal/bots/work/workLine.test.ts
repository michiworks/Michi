import { taskMap } from 'michi-shared';
import { describe, expect, it } from 'vitest';
import { NOW, fixtureSnapshot, task } from './workFixtures';
import { dayWord, workLine } from './workLine';

const snapshot = fixtureSnapshot();
const tasks = taskMap(snapshot.tasks);
const line = (id: string) => workLine(tasks.get(id)!, { tasks, now: snapshot.now[id], at: NOW });

describe('workLine', () => {
  it('says what a step came to, what it is at, or who it waits for', () => {
    expect(line('dates')).toBe('Dec 27 to Jan 3');
    expect(line('flights')).toBe('Needs you');
    expect(line('pickup')).toBe('After Flights');
    expect(line('gifts')).toBe('Checking what ships by the 26th, 6');
    expect(line('huts')).toBe('Waiting for Flåm, asks again tomorrow');
  });

  it('says why a step is done again, and why one is not needed', () => {
    const again = fixtureSnapshot().tasks.map((t) => (t.id === 'pickup' ? { ...t, why: 'there are three of you now' } : t));
    expect(workLine(taskMap(again).get('pickup')!, { tasks: taskMap(again), at: NOW })).toBe('Again: there are three of you now');
    const dropped = { ...task('x', 'travel', 'Car', { parentId: 'home', outcome: 'dropped', why: 'You go by train' }), state: 'dropped' as const, wait: null };
    expect(workLine(dropped, { tasks, at: NOW })).toBe('You go by train');
  });

  it('counts days by the calendar, not by hours', () => {
    const late = new Date(2026, 11, 23, 23, 50).getTime();
    expect(dayWord(new Date(2026, 11, 24, 0, 10).getTime(), late)).toBe('tomorrow');
    expect(dayWord(new Date(2026, 11, 26, 9).getTime(), late)).toBe('Saturday');
    expect(dayWord(new Date(2027, 0, 4, 9).getTime(), late)).toBe('Jan 4');
  });
});
