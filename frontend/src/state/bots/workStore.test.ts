import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotsSnapshot, WorkTaskDto } from 'michi-shared';
import { bot, decision, fixtureSnapshot, suggestion, task } from '../../components/terminal/bots/work/workFixtures';
import { receiveBotsChangedFrame, receiveBotsFeedOpened } from './botsChangedFeed';
import {
  dismissWorkFailure, getWorkStore, openWork, reloadWork, resetWorkStoreForTests, setWorkMachines, subscribeWorkStore, watchRoutines, watchTree, workActions,
} from './workStore';

/** A backend that answers each request when the test says so. */
interface Request { line: string; body: unknown; aborted: () => boolean; answer: (body: unknown, status?: number) => Promise<void>; fail: () => Promise<void> }
let requests: Request[] = [];
const settle = () => vi.advanceTimersByTimeAsync(0);
const soon = () => vi.advanceTimersByTimeAsync(100);

const sent = (line: string) => requests.filter((request) => request.line === line);
const last = (line: string) => {
  const found = sent(line).at(-1);
  if (!found) throw new Error(`Not sent: ${line}. Sent: ${requests.map((request) => request.line).join(', ')}`);
  return found;
};
const SNAPSHOT = 'GET /bots/snapshot';
const frame = (event: object) => receiveBotsChangedFrame('local', JSON.stringify({ botId: '', workspaceId: '', at: 1, ...event }));

/** The snapshot as another read would bring it: equal rows, none the same object. */
const copy = <T>(value: T): T => structuredClone(value);
const edit = (snapshot: BotsSnapshot, id: string, over: Partial<WorkTaskDto>): BotsSnapshot =>
  ({ ...copy(snapshot), tasks: copy(snapshot.tasks).map((row) => (row.id === id ? { ...row, ...over } : row)) });
const taskOf = (id: string) => getWorkStore().snapshot.tasks.find((row) => row.id === id)!;
const decisionOf = (id: string) => getWorkStore().snapshot.decisions.find((row) => row.id === id)!;

const first = fixtureSnapshot();
async function open(snapshot: BotsSnapshot = first) {
  const release = openWork();
  await last(SNAPSHOT).answer(copy(snapshot));
  return release;
}

beforeEach(() => {
  vi.useFakeTimers();
  resetWorkStoreForTests();
  requests = [];
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => new Promise((resolve, reject) => {
    requests.push({
      line: `${init?.method ?? 'GET'} ${String(url).replace(/^.*?\/api/, '')}`,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      aborted: () => init?.signal?.aborted ?? false,
      answer: async (body, status = 200) => { resolve(new Response(JSON.stringify(body), { status })); await settle(); },
      fail: async () => { reject(new Error('offline')); await settle(); },
    });
  }));
});
afterEach(() => {
  resetWorkStoreForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('reading the snapshot', () => {
  it('reads only while Bot mode is open, once for however many open it', async () => {
    frame({ change: 'work' });
    await soon();
    expect(requests).toHaveLength(0);

    const release = openWork();
    const other = openWork();
    expect(getWorkStore().machines.local).toBe('loading');
    await last(SNAPSHOT).answer(first);
    expect(sent(SNAPSHOT)).toHaveLength(1);
    expect(getWorkStore()).toMatchObject({ machines: { local: 'ready' }, snapshot: { bots: first.bots } });

    release();
    release();
    frame({ change: 'work' });
    await soon();
    expect(sent(SNAPSHOT)).toHaveLength(2);
    other();
    frame({ change: 'work' });
    await soon();
    expect(sent(SNAPSHOT)).toHaveLength(2);
    openWork();
    expect(sent(SNAPSHOT)).toHaveLength(3);
  });

  it('makes one read of what comes together, and one more of what comes during it', async () => {
    await open();
    frame({ change: 'work' });
    frame({ change: 'bot' });
    frame({ change: 'work' });
    await soon();
    expect(sent(SNAPSHOT)).toHaveLength(2);
    frame({ change: 'work' });
    frame({ change: 'work' });
    await soon();
    expect(sent(SNAPSHOT)).toHaveLength(2);
    await last(SNAPSHOT).answer(first);
    await soon();
    expect(sent(SNAPSHOT)).toHaveLength(3);
    await last(SNAPSHOT).answer(first);
    await soon();
    expect(sent(SNAPSHOT)).toHaveLength(3);
  });

  it('reads at once when the feed reopens, and drops the read that was out', async () => {
    await open();
    frame({ change: 'work' });
    await soon();
    const lost = last(SNAPSHOT);
    receiveBotsFeedOpened('local');
    expect(sent(SNAPSHOT)).toHaveLength(3);
    expect(lost.aborted()).toBe(true);
    await last(SNAPSHOT).answer(edit(first, 'ring', { title: 'new' }));
    await lost.answer(edit(first, 'ring', { title: 'old' }));
    expect(taskOf('ring').title).toBe('new');
  });

  it('keeps what it has when a read fails, says so, and reads again on demand', async () => {
    openWork();
    await last(SNAPSHOT).fail();
    expect(getWorkStore().machines.local).toBe('error');
    void reloadWork();
    expect(getWorkStore().machines.local).toBe('loading');
    await last(SNAPSHOT).answer(first);
    void reloadWork();
    await last(SNAPSHOT).fail();
    expect(getWorkStore().machines.local).toBe('error');
    expect(getWorkStore().snapshot.tasks).toHaveLength(first.tasks.length);
  });

  it('keeps every row that did not change, and tells no one when none did', async () => {
    await open();
    const before = getWorkStore();
    const told = vi.fn();
    subscribeWorkStore(told);
    void reloadWork();
    await last(SNAPSHOT).answer(copy(first));
    expect(getWorkStore()).toBe(before);
    expect(told).not.toHaveBeenCalled();

    void reloadWork();
    await last(SNAPSHOT).answer(edit(first, 'ring', { title: 'Two rings' }));
    const after = getWorkStore();
    expect(taskOf('ring').title).toBe('Two rings');
    expect(after.snapshot.bots).toBe(before.snapshot.bots);
    expect(after.snapshot.decisions).toBe(before.snapshot.decisions);
    expect(after.snapshot.tasks.filter((row, at) => row !== before.snapshot.tasks[at]).map((row) => row.id)).toEqual(['ring']);
  });
});

describe('what a task is at', () => {
  const now = { text: 'Reading the menu', n: 2, at: 5 };

  it('takes it from the frame, without a read, and leaves the tasks alone', async () => {
    await open();
    const { tasks } = getWorkStore().snapshot;
    frame({ change: 'now', now: { taskId: 'flights', now } });
    expect(getWorkStore().snapshot.now.flights).toEqual(now);
    expect(getWorkStore().snapshot.tasks).toBe(tasks);
    frame({ change: 'now', now: { taskId: 'flights', now: null } });
    expect(getWorkStore().snapshot.now).not.toHaveProperty('flights');
    expect(getWorkStore().snapshot.now).toHaveProperty('gifts');
    await soon();
    expect(sent(SNAPSHOT)).toHaveLength(1);
  });

  it('ignores a frame that does not say which task, or what it is at', async () => {
    await open();
    const before = getWorkStore();
    for (const bad of [{}, { rowId: 'gifts' }, { rowId: 'gifts', now }, { now: null }, { now: { now } }, { now: { taskId: 'gifts' } }, { now: { taskId: 'gifts', now: { text: 'x' } } }]) {
      frame({ change: 'now', ...bad });
    }
    expect(getWorkStore()).toBe(before);
  });

  it('is not put back by a read that started before the frame', async () => {
    await open();
    void reloadWork();
    frame({ change: 'now', now: { taskId: 'flights', now } });
    frame({ change: 'now', now: { taskId: 'gifts', now: null } });
    await last(SNAPSHOT).answer(first);
    expect(getWorkStore().snapshot.now.flights).toEqual(now);
    expect(getWorkStore().snapshot.now).not.toHaveProperty('gifts');
    void reloadWork();
    await last(SNAPSHOT).answer(first);
    expect(getWorkStore().snapshot.now).toEqual(first.now);
  });
});

describe('actions', () => {
  const HALT = 'POST /bots/work/drafts/halt';

  it('stops a task and all in it at once, and goes on again', async () => {
    await open();
    void workActions.halt('drafts');
    expect(['drafts', 'show', 'move', 'join'].map((id) => taskOf(id).state)).toEqual(['stopped', 'stopped', 'stopped', 'stopped']);
    expect(taskOf('save').state).toBe('done');
    expect(taskOf('home').state).toBe('needs_you');
    await last(HALT).answer({ task: taskOf('drafts') });
    void workActions.resume('drafts');
    expect(taskOf('drafts').state).toBe('waiting');
    expect(taskOf('drafts').haltedAt).toBeNull();
  });

  it('does not count a stopped step’s conversation as work going on', async () => {
    // The step is worked in its task's own conversation, which stops with it.
    await open(edit(first, 'gifts', { nodeId: 'n-home' }));
    void workActions.answer('d-flight', { option: 0 });
    void workActions.answer('d-sitter', { option: 0 });
    expect(taskOf('home').state).toBe('working');
    void workActions.halt('gifts');
    expect(taskOf('gifts').state).toBe('stopped');
    expect(taskOf('home').state).toBe('waiting');
  });

  it('closes a task at once: open steps dropped, questions withdrawn', async () => {
    await open();
    void workActions.close('home', 'done');
    expect(last('POST /bots/work/home/close').body).toEqual({ outcome: 'done' });
    expect(taskOf('home')).toMatchObject({ outcome: 'done', state: 'done' });
    expect(taskOf('flights')).toMatchObject({ outcome: 'dropped', state: 'dropped' });
    expect(taskOf('dates').state).toBe('done');
    expect(decisionOf('d-flight').status).toBe('withdrawn');
    expect(decisionOf('d-ring').status).toBe('open');
  });

  it('answers at once, and the task no longer needs the person', async () => {
    await open();
    void workActions.answer('d-ring', { option: 1 });
    expect(decisionOf('d-ring')).toMatchObject({ status: 'answered', answer: 'White ring', answeredBy: 'user', pick: 1 });
    expect(taskOf('ring').state).toBe('waiting');
    void workActions.answer('d-steps', { text: 'Three steps' });
    expect(decisionOf('d-steps')).toMatchObject({ answer: 'Three steps', answeredBy: 'user', pick: 1 });
  });

  it('is not undone by a read that started before it settled', async () => {
    await open();
    void reloadWork();
    const slow = last(SNAPSHOT);
    void workActions.halt('drafts');
    await last(HALT).answer({ task: { ...taskOf('drafts') } });
    await slow.answer(first);
    expect(taskOf('drafts').state).toBe('stopped');
    // The read after it has the last word.
    await soon();
    expect(sent(SNAPSHOT)).toHaveLength(3);
    await last(SNAPSHOT).answer(edit(first, 'drafts', { title: 'As the server has it' }));
    expect(taskOf('drafts')).toMatchObject({ title: 'As the server has it', state: 'working' });
  });

  it('takes a refused one back to what the server says by then, and says why', async () => {
    await open();
    const result = workActions.halt('drafts');
    void reloadWork();
    await last(SNAPSHOT).answer(edit(first, 'drafts', { title: 'Renamed meanwhile' }));
    expect(taskOf('drafts').state).toBe('stopped');
    await last(HALT).answer({ error: 'Not now.', code: 'conflict' }, 409);
    expect(await result).toEqual({ ok: false, error: 'Not now.' });
    expect(taskOf('drafts')).toMatchObject({ title: 'Renamed meanwhile', state: 'working', haltedAt: null });
    expect(getWorkStore().failures).toMatchObject([{ action: 'halt', target: 'drafts', error: 'Not now.' }]);
    // A new try takes the error away.
    void workActions.halt('drafts');
    expect(getWorkStore().failures).toEqual([]);
  });

  it('keeps words that were not sent until they are, or are dismissed', async () => {
    await open();
    const SAY = 'POST /bots/work/ring/say';
    const said = workActions.say('ring', { text: 'Make it blue', decisionId: 'd-ring' });
    await last(SAY).fail();
    expect(await said).toEqual({ ok: false, error: 'Couldn’t send it.' });
    const kept = { action: 'say', target: 'ring', text: 'Make it blue', decisionId: 'd-ring' };
    expect(getWorkStore().failures).toMatchObject([kept]);
    void workActions.say('ring', { text: 'And thicker' });
    await last(SAY).answer({ how: 'reading' });
    expect(getWorkStore().failures).toMatchObject([kept]);
    void workActions.say('ring', { text: 'Make it blue', decisionId: 'd-ring' });
    expect(getWorkStore().failures).toEqual([]);
    await last(SAY).fail();
    dismissWorkFailure(getWorkStore().failures[0].id);
    expect(getWorkStore().failures).toEqual([]);

    void workActions.answer('d-ring', { text: 'Neither' });
    await last('POST /bots/decisions/d-ring/answer').fail();
    expect(decisionOf('d-ring').status).toBe('open');
    expect(getWorkStore().failures).toMatchObject([{ action: 'answer', target: 'd-ring', text: 'Neither' }]);
  });

  it('sends the same thing once while it is out, and again after', async () => {
    await open();
    const one = workActions.halt('drafts');
    expect(workActions.halt('drafts')).toBe(one);
    expect(sent(HALT)).toHaveLength(1);
    await last(HALT).answer({ task: taskOf('drafts') });
    void workActions.halt('drafts');
    expect(sent(HALT)).toHaveLength(2);
  });

  it('sends on, off, on one after another and ends on', async () => {
    await open();
    const line = 'PATCH /bots/travel/routines/j';
    const last3 = [true, false, true].map((enabled) => workActions.setRoutine('travel', 'j', enabled)).at(-1)!;
    // The first one ending leaves the last one in its lane.
    await last(line).answer({ routines: [] });
    expect(workActions.setRoutine('travel', 'j', true)).toBe(last3);
    await last(line).answer({ routines: [] });
    await last(line).answer({ routines: [{ jobId: 'j', enabled: true }] });
    expect(sent(line).map((request) => request.body)).toEqual([{ enabled: true }, { enabled: false }, { enabled: true }]);
    expect(getWorkStore().routines.travel.routines).toEqual([{ jobId: 'j', enabled: true }]);
  });

  it('marks news seen, and sends nothing for nothing', async () => {
    await open();
    await workActions.seen({});
    expect(requests).toHaveLength(1);
    void workActions.seen({ taskIds: ['passports'] });
    expect(last('POST /bots/seen').body).toEqual({ taskIds: ['passports'], decisionIds: [] });
    expect(taskOf('passports').seenAt).toBeNull();
  });
});

describe('what a Bot suggests', () => {
  const idea = suggestion('s1', 'travel', 'Book the seats');
  const ideas = () => getWorkStore().snapshot.suggestions.map((one) => one.id);

  it('goes at once when it is started, and its task is there before the next read', async () => {
    await open({ ...first, suggestions: [idea] });
    const result = workActions.start('s1');
    expect(ideas()).toEqual([]);
    const made = { ...task('seats', 'travel', 'Book the seats'), state: 'waiting', wait: { on: 'nobody' } } as WorkTaskDto;
    await last('POST /bots/suggestions/s1/start').answer({ task: made });
    expect(await result).toMatchObject({ ok: true });
    expect(taskOf('seats').state).toBe('working');
    expect(ideas()).toEqual([]);
  });

  it('comes back when putting it away failed', async () => {
    await open({ ...first, suggestions: [idea] });
    const result = workActions.dismiss('s1', true);
    expect(ideas()).toEqual([]);
    await last('POST /bots/suggestions/s1/dismiss').fail();
    expect(await result).toMatchObject({ ok: false });
    expect(ideas()).toEqual(['s1']);
  });
});

describe('Bots', () => {
  const botIds = () => getWorkStore().snapshot.bots.map((row) => row.id);

  it('sends each edit on the revision the one before it left', async () => {
    await open();
    const line = 'PATCH /bots/profiles/travel';
    void workActions.update('travel', { name: 'Trips' });
    void workActions.update('travel', { hue: 3 });
    expect(sent(line)).toHaveLength(1);
    await last(line).answer({ bot: bot('travel', 'Trips', 0, { revision: 2 }) });
    expect(sent(line).map((request) => request.body)).toEqual([{ name: 'Trips', expectRevision: 1 }, { hue: 3, expectRevision: 2 }]);
    expect(getWorkStore().snapshot.bots[0].name).toBe('Trips');
  });

  it('shows a new one, and hides and brings back an archived one, over a read that was out', async () => {
    await open();
    void reloadWork();
    void workActions.create({ name: 'Notes' });
    await last('POST /bots/profiles').answer({ bot: bot('notes', 'Notes', 2) });
    void workActions.archive('travel', true);
    await last('POST /bots/profiles/travel/archive').answer({ bot: { ...first.bots[0], revision: 2, archivedAt: 9 } });
    await last(SNAPSHOT).answer(first);
    expect(botIds()).toEqual(['builder', 'front', 'tester', 'notes']);
    void workActions.archive('travel', false);
    await last('POST /bots/profiles/travel/archive').answer({ bot: { ...first.bots[0], revision: 3 } });
    expect(botIds()).toContain('travel');
  });

  it('reads the routines on screen with each snapshot, and drops a reply older than a change', async () => {
    await open();
    const line = 'GET /bots/travel/routines';
    const release = watchRoutines('travel');
    const slow = last(line);
    void workActions.setRoutine('travel', 'j', false);
    await last('PATCH /bots/travel/routines/j').answer({ routines: [{ jobId: 'j', enabled: false }] });
    await slow.answer({ routines: [{ jobId: 'j', enabled: true }] });
    expect(getWorkStore().routines.travel).toEqual({ status: 'ready', routines: [{ jobId: 'j', enabled: false }] });
    await soon();
    await last(SNAPSHOT).answer(first);
    expect(sent(line)).toHaveLength(2);
    void workActions.runRoutine('travel', 'j');
    await last('POST /bots/travel/routines/j/run').answer({ started: true });
    expect(sent(line)).toHaveLength(3);
    release();
    void reloadWork();
    await last(SNAPSHOT).answer(first);
    expect(sent(line)).toHaveLength(3);
  });
});

describe('older tasks', () => {
  const old = { ...task('old', 'travel', 'Last year', { outcome: 'done' }), state: 'done' as const, wait: null };

  it('keeps an old tree while it is on screen, with what was done to it', async () => {
    await open();
    const picked = decision('d-old', 'travel', 'Aisle?', { taskId: 'old', status: 'answered', answeredBy: 'bot', answer: 'Aisle' });
    const release = watchTree('old');
    await last('GET /bots/work/old').answer({ tasks: [old], decisions: [picked] });
    expect(getWorkStore().trees.old).toMatchObject({ status: 'ready', tasks: [{ id: 'old' }] });
    void workActions.answer('d-old', { text: 'Window' });
    expect(getWorkStore().trees.old.decisions[0]).toMatchObject({ answer: 'Window', answeredBy: 'user' });
    void reloadWork();
    await last(SNAPSHOT).answer(first);
    expect(sent('GET /bots/work/old')).toHaveLength(2);
    release();
    expect(getWorkStore().trees).toEqual({});
  });

  it('tells a task that is gone from one that could not be read', async () => {
    await open();
    watchTree('gone');
    await last('GET /bots/work/gone').answer({ error: 'Not found', code: 'not_found' }, 404);
    expect(getWorkStore().trees.gone.status).toBe('missing');
    watchTree('lost');
    await last('GET /bots/work/lost').fail();
    expect(getWorkStore().trees.lost.status).toBe('error');
  });
});

describe('more than one machine', () => {
  const DEV = 'GET /backend-connections/dev/proxy/bots/snapshot';
  const dev = (id: string) => `remote:dev:${id}`;
  const machines = () => getWorkStore().machines;
  const botIds = () => getWorkStore().snapshot.bots.map((row) => row.id);
  /** The same Bots on both: ids are only unique on their own machine. */
  async function openBoth() {
    setWorkMachines(['dev']);
    openWork();
    await last(SNAPSHOT).answer(copy(first));
    await last(DEV).answer(copy(first));
  }

  it('lays both together, this one first, and a row of one is never the other’s', async () => {
    await openBoth();
    expect(machines()).toEqual({ local: 'ready', dev: 'ready' });
    expect(botIds()).toEqual([...first.bots.map((row) => row.id), ...first.bots.map((row) => dev(row.id))]);
    void workActions.halt(dev('ring'));
    expect(taskOf(dev('ring')).state).toBe('stopped');
    expect(taskOf('ring').state).not.toBe('stopped');
    expect(last('POST /backend-connections/dev/proxy/bots/work/ring/halt')).toBeTruthy();
  });

  it('reads each on its own: one that is slow, fails or changes leaves the other as it is', async () => {
    setWorkMachines(['dev']);
    openWork();
    await last(DEV).fail();
    expect(machines()).toEqual({ local: 'loading', dev: 'error' });
    await last(SNAPSHOT).answer(copy(first));
    expect(machines()).toEqual({ local: 'ready', dev: 'error' });
    const here = getWorkStore().snapshot.bots[0];
    receiveBotsChangedFrame('dev', JSON.stringify({ botId: '', workspaceId: '', at: 1, change: 'work' }));
    await soon();
    expect(sent(SNAPSHOT)).toHaveLength(1);
    await last(DEV).answer(copy(first));
    expect(machines()).toEqual({ local: 'ready', dev: 'ready' });
    expect(getWorkStore().snapshot.bots[0]).toBe(here);
    // It drops: what was read of it stays.
    receiveBotsFeedOpened('dev');
    await last(DEV).fail();
    expect(machines().dev).toBe('error');
    expect(botIds()).toContain(dev('travel'));
  });

  it('keeps an action over its own machine’s read, whatever the other one reads meanwhile', async () => {
    await openBoth();
    void reloadWork('dev');
    void workActions.halt(dev('ring'));
    void reloadWork('local');
    await last(SNAPSHOT).answer(copy(first));
    await last('POST /backend-connections/dev/proxy/bots/work/ring/halt').answer({ task: { ...first.tasks.find((row) => row.id === 'ring')!, haltedAt: 5, state: 'stopped' } });
    // Out since before the action: it does not have it.
    await last(DEV).answer(copy(first));
    expect(taskOf(dev('ring')).state).toBe('stopped');
  });

  it('takes what a task is at from its own machine’s feed', async () => {
    await openBoth();
    receiveBotsChangedFrame('dev', JSON.stringify({ botId: 'front', workspaceId: '', at: 1, change: 'now', now: { taskId: 'ring', now: { text: 'Reading', n: 9, at: 1 } } }));
    expect(getWorkStore().snapshot.now[dev('ring')]).toEqual({ text: 'Reading', n: 9, at: 1 });
    expect(getWorkStore().snapshot.now.ring).toEqual(first.now.ring);
  });

  it('tells a Michi from before Bots from one that failed', async () => {
    setWorkMachines(['dev']);
    openWork();
    await last(DEV).answer({ error: 'Not found' }, 404);
    expect(machines().dev).toBe('absent');
  });

  it('reads one that joins, and drops one that leaves with its Bots and its late answer', async () => {
    await open();
    setWorkMachines(['dev']);
    const late = last(DEV);
    setWorkMachines([]);
    expect(late.aborted()).toBe(true);
    await late.answer(copy(first));
    expect(machines()).toEqual({ local: 'ready' });
    expect(botIds()).toEqual(first.bots.map((row) => row.id));
    expect(sent(SNAPSHOT)).toHaveLength(1);
  });

  it('makes a Bot where it was asked to, and marks news seen on the machine it is of', async () => {
    await openBoth();
    void workActions.create({ name: 'Notes' }, 'dev');
    await last('POST /backend-connections/dev/proxy/bots/profiles').answer({ bot: bot('notes', 'Notes', 2) });
    expect(botIds()).toContain(dev('notes'));
    void workActions.seen({ taskIds: [dev('ring')], decisionIds: [] });
    expect(last('POST /backend-connections/dev/proxy/bots/seen').body).toEqual({ taskIds: ['ring'], decisionIds: [] });
    expect(sent('POST /bots/seen')).toHaveLength(0);
  });
});
