import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WORK_LIMITS, WORK_TOOL } from 'michi-shared';
import { botToolAllowed } from '../src/agents/botTools';
import type { WorkCaller, WorkRole } from '../src/services/bots/work/caller';
import { getDb } from '../src/services/db';
import { workSnapshots } from '../src/services/bots/work/snapshot';
import { openInWords, workSuggestions } from '../src/services/bots/work/suggestions';
import { workTasks } from '../src/services/bots/work/tasks';
import { getTurnTrust, recordUntrustedSource } from '../src/services/turnTrust';
import { workWorld } from './helpers/workWorld';

const world = workWorld();
const idea = (title: string, more: object = {}) => ({ title, why: 'The old one ends in March', detail: `${title}, all of it`, ...more });
const shown = () => workSnapshots.read('alice').suggestions;
/** A finished task that left these behind; refusals come back as their words. */
async function finished(...ideas: object[]) {
  const refused: string[] = [];
  const own = (nodeId: string) => workTasks.byNode('alice', nodeId)!.id;
  const task = await world.start({ title: 'Ship it' }, async turn => {
    for (const one of ideas) await turn.tool(WORK_TOOL.suggest, one as Record<string, unknown>).catch((error: Error) => { refused.push(error.message); });
    assert.deepEqual(shown().filter(one => one.from.id === own(turn.nodeId)), [], 'not before the task is done');
    await turn.tool(WORK_TOOL.finish, { result: 'Shipped' });
  });
  await world.quiet();
  return { task, refused };
}

test('a finished task leaves at most two, and one that did not get done leaves none', async () => {
  const { task, refused } = await finished(idea('Renew it'), idea('Tell the team'), idea('Clean up'));
  assert.deepEqual(shown().map(one => one.title), ['Tell the team', 'Renew it']);
  assert.deepEqual(shown()[0]!.from, { kind: 'task', id: task.id, title: task.title });
  assert.match(refused[0]!, /still waiting/);
  workTasks.reopen('alice', task.id);
  assert.deepEqual(shown(), []);
  workTasks.close('alice', task.id, { outcome: 'dropped', by: 'user' });
  assert.deepEqual(shown(), []);
  assert.equal((await finished(idea('Write it down'))).refused.length, 0, 'those of a dropped task hold no place');
});

test('only a task and a routine’s run can suggest', () => {
  const can = (role: WorkRole) => botToolAllowed(WORK_TOOL.suggest, { role } as WorkCaller);
  assert.deepEqual((['main', 'task', 'routine', 'branch'] as const).map(can), [false, true, true, false]);
});

test('a refused one is not suggested again and its Bot is told; Undo brings it back', async () => {
  await finished(idea('Renew it'));
  const { id } = shown()[0]!;
  workSuggestions.dismiss('alice', id, true);
  assert.deepEqual(shown(), []);
  const again = await finished(idea('  renew IT. '));
  assert.match(again.refused[0]!, /said no/);
  assert.match(world.turnsOf(again.task.nodeId!)[0]!.header, /said no to these[^]*Renew it/);
  assert.deepEqual(shown(), []);
  workSuggestions.dismiss('alice', id, false);
  assert.deepEqual(shown().map(one => one.id), [id]);
});

test('Start makes it one task its Bot works on, with the trust of the turn that wrote it', async () => {
  let wrote = '';
  const source = await world.start({}, async turn => {
    wrote = turn.turnId;
    recordUntrustedSource({ nodeId: turn.nodeId, turnId: turn.turnId }, { tool: 'web_search', runtimeId: 'codex' });
    await turn.tool(WORK_TOOL.suggest, idea('Renew it'));
    await turn.tool(WORK_TOOL.finish, { result: 'Shipped' });
  });
  await world.quiet();
  assert.ok(wrote);
  const { id } = shown()[0]!;
  const [task, twin] = await Promise.all([workSuggestions.start('alice', id), workSuggestions.start('alice', id)]);
  assert.equal(task.id, twin.id);
  assert.equal(task.detail, 'Renew it, all of it'); assert.equal(task.botId, source.botId); assert.equal(task.parentId, null);
  assert.deepEqual(shown(), []);
  await world.quiet();
  const [first] = world.turnsOf(task.nodeId!);
  assert.ok(first, 'its Bot starts on it');
  assert.equal(getTurnTrust({ nodeId: first.nodeId, turnId: first.turnId }).untrusted, true);
  assert.equal((await workSuggestions.start('alice', id)).id, task.id);
  assert.throws(() => workSuggestions.dismiss('alice', id, true), { code: 'conflict' });
});

test('one goes when its time has passed, and is then not started', async () => {
  const soon = new Date(Date.now() + 60_000).toISOString();
  const { refused } = await finished(idea('Too late', { until: '2020-01-01T00:00:00Z' }), idea('Book it', { until: soon }), idea('Renew it'));
  assert.match(refused[0]!, /passed/);
  const booked = shown().find(one => one.title === 'Book it')!, renew = shown().find(one => one.title === 'Renew it')!;
  assert.equal(booked.until, Date.parse(soon)); assert.equal(renew.until, renew.createdAt + WORK_LIMITS.suggestionWindowMs);
  getDb().prepare('UPDATE work_suggestions SET until_at=1 WHERE id=?').run(booked.id);
  assert.deepEqual(shown().map(one => one.id), [renew.id]);
  await assert.rejects(workSuggestions.start('alice', booked.id), { code: 'conflict' });
  assert.equal((await finished(idea('Tell the team'))).refused.length, 0, 'its place is free');
});

test('another person’s suggestion is not found', async () => {
  await finished(idea('Renew it'));
  const { id } = shown()[0]!;
  assert.deepEqual(workSnapshots.read('bob').suggestions, []);
  await assert.rejects(workSuggestions.start('bob', id), { code: 'not_found' });
  assert.throws(() => workSuggestions.dismiss('bob', id, true), { code: 'not_found' });
  await assert.rejects(openInWords('bob', 'builder', 'Mine'), { code: 'not_found' });
});

test('a task typed into the list is named by its first line and its Bot starts on it', async () => {
  const long = `Find ${'a very good '.repeat(10)}hotel`;
  const task = await openInWords('alice', 'builder', ` ${long}\nNear the station `);
  assert.equal([...task.title].length <= WORK_LIMITS.title, true); assert.match(task.title, /^Find a very good.*…$/);
  assert.equal(task.detail, `${long}\nNear the station`);
  await world.quiet();
  assert.ok(world.turnsOf(task.nodeId!).length > 0);
});
