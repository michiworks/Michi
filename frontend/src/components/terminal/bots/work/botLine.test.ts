import { needsYou, withWorkState, type BotsSnapshot, type WorkTask } from 'michi-shared';
import { describe, expect, it } from 'vitest';
import { botLine } from './botLine';
import { NOW, bot, decision, fixtureSnapshot, task } from './workFixtures';

const MIN = 60_000;
const travel = bot('travel', 'Travel', 0);

/** What Travel's row says with these tasks alone. */
function line(rows: WorkTask[], { over = {}, busy = [], replying = false, charter = '' }: { over?: Partial<BotsSnapshot>; busy?: string[]; replying?: boolean; charter?: string } = {}) {
  const open = (over.decisions ?? []).flatMap((one) => (one.taskId ? [[one.taskId, one.id] as const] : []));
  const snapshot: BotsSnapshot = {
    ...fixtureSnapshot(), bots: [{ ...travel, charter }], decisions: [], now: {},
    tasks: withWorkState(rows, { openDecision: new Map(open), busyNodes: new Set(busy), activeTurns: new Set() }), ...over,
  };
  return botLine(snapshot.bots[0], snapshot, { waiting: needsYou(snapshot), replying, at: NOW });
}
const done = (id: string, minutes: number, over: Partial<WorkTask> = {}) =>
  task(id, 'travel', id, { outcome: 'done', result: `${id} is done`, closedAt: NOW - minutes * MIN, seenAt: NOW, ...over });

describe('botLine', () => {
  it('waits for you first, for as long as its oldest question has, whatever else goes on', () => {
    const decisions = [decision('a', 'travel', 'A?', { taskId: 'trip', askedAt: NOW - 4 * MIN }), decision('b', 'travel', 'B?', { askedAt: NOW - 90 * MIN }), decision('c', 'front', 'C?', { askedAt: 0 })];
    expect(line([task('trip', 'travel', 'Trip'), task('huts', 'travel', 'Huts'), done('news', 1, { seenAt: null })], { over: { decisions }, busy: ['n-huts'] }))
      .toEqual({ mood: 'needs', mark: 'needs', text: 'Waiting for you', time: '1h', quiet: false });
  });

  it('then says what ended and was not seen, while the mark says that it goes on working', () => {
    expect(line([done('old', 50, { seenAt: null }), done('new', 5, { seenAt: null }), task('huts', 'travel', 'Huts')], { busy: ['n-huts'] }))
      .toEqual({ mood: 'done', mark: 'working', text: 'new is done', ended: 'Done', time: '5m', quiet: false });
    expect(line([done('fares', 5, { outcome: 'failed', result: null, seenAt: null })])).toMatchObject({ mood: 'failed', mark: null, text: 'Didn’t work', ended: undefined });
  });

  it('at work, says its last action without a count, or that it replies', () => {
    const rows = [task('huts', 'travel', 'Huts'), task('fares', 'travel', 'Fares')];
    const now = { huts: { text: 'Reading the web', n: 3, at: NOW - 9 }, fares: { text: 'Comparing fares', n: 7, at: NOW } };
    expect(line(rows, { busy: ['n-huts', 'n-fares'], over: { now } })).toEqual({ mood: 'working', mark: 'working', text: 'Comparing fares', time: '', quiet: false });
    // Fares is at rest: what it did last is not what Travel is at.
    expect(line(rows, { busy: ['n-huts'], over: { now } }).text).toBe('Reading the web');
    expect(line(rows, { busy: ['n-huts'] }).text).toBe('Working');
    expect(line([], { replying: true })).toMatchObject({ mood: 'working', mark: 'working', text: 'Replying' });
  });

  it('names whom it waits for and when it looks again', () => {
    const waits = (checkAt: number | null) => line([task('huts', 'travel', 'Huts', { waitsFor: 'Flåm', checkAt }), done('old', 5)]);
    expect(waits(NOW + 3 * 24 * 60 * MIN)).toEqual({ mood: 'idle', mark: 'waiting', text: 'Waiting for Flåm', time: 'Sat', quiet: false });
    expect(waits(NOW - MIN).time).toBe('');
    expect(waits(null).time).toBe('');
  });

  it('sleeps while its task is stopped', () => {
    expect(line([task('huts', 'travel', 'Huts', { haltedAt: NOW })])).toMatchObject({ mood: 'asleep', mark: null, text: 'Stopped', quiet: true });
  });

  it('at rest, says the last thing it did, else what it is for', () => {
    expect(line([done('old', 60 * 24 * 3), done('last', 180), done('silent', 5, { result: '' })], { charter: 'Plans trips.' }))
      .toEqual({ mood: 'idle', mark: null, text: 'last is done', time: '3h', quiet: true });
    expect(line([], { charter: 'Plans trips.' })).toMatchObject({ mood: 'idle', text: 'Plans trips.', time: '', quiet: true });
    expect(line([]).text).toBe('');
    // A step nobody saw keeps an old task in the snapshot.
    expect(line([done('old', 60 * 24 * 8)], { charter: 'Plans trips.' }).text).toBe('Plans trips.');
  });

  it('counts a part another Bot handed to it as its own, and not a step', () => {
    const part = (over: Partial<WorkTask>) => [task('trip', 'front', 'Trip', { outcome: 'done', closedAt: NOW, seenAt: NOW }), done('part', 30, { parentId: 'trip', place: 'own', ...over })];
    expect(line(part({}))).toMatchObject({ text: 'part is done', time: '30m' });
    expect(line(part({ outcome: null, closedAt: null, haltedAt: NOW }))).toMatchObject({ mood: 'asleep', text: 'Stopped' });
    expect(line([task('mine', 'travel', 'Mine', { outcome: 'done', closedAt: NOW, seenAt: NOW }), done('step', 30, { parentId: 'mine', place: 'inline' })]).text).toBe('');
  });
});
