import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WORK_LIMITS } from 'michi-shared';
import { botMemory } from '../src/services/bots/work/memory';
import { workTasks } from '../src/services/bots/work/tasks';
import { getDb } from '../src/services/db';
import { createMemory, forgetMemory, updateMemory } from '../src/services/memory/memoryService';
import { botFixtures } from './helpers/botFixtures';

botFixtures();
const alice = { ownerUserId: 'alice' };
const HOUR = 3_600_000, start = 1_700_000_000_000;
let hour = 0;
/** Each one learned an hour after the last. */
function note(body: string, topic: string | null, more: { nodeId?: string; origin?: 'explicit' | 'extracted'; validUntil?: number } = {}) {
  const made = createMemory(alice, { scope: { kind: 'user' }, kind: 'fact', body, topic, status: 'active', origin: more.origin ?? 'extracted',
    source: { nodeId: more.nodeId ?? 'builder-main' }, validUntil: more.validUntil ?? null });
  getDb().prepare('UPDATE memories SET created_at=?,updated_at=? WHERE id=?').run(start + ++hour * HOUR, start + hour * HOUR, made.id);
  return made.id;
}
const names = (memory: ReturnType<typeof botMemory>) => memory.topics.map(topic => [topic.name, ...topic.lines.map(line => line.text)]);

test('it is what this Bot’s conversations left, its tasks’ too, and nobody else’s', async () => {
  const task = await workTasks.open('alice', { botId: 'builder', title: 'Fix phone', detail: 'Make it work', operationId: 'op' });
  note('Said in its conversation', 'Phone');
  note('Learned in a task', 'Phone', { nodeId: task.nodeId! });
  note('Another Bot’s', 'Phone', { nodeId: 'reviewer-main' });
  note('It is over', 'Phone', { validUntil: start });
  const memory = botMemory('alice', 'builder');
  assert.deepEqual(names(memory), [['Phone', 'Learned in a task', 'Said in its conversation']]);
  assert.equal(memory.notes, 2);
  assert.deepEqual(memory.topics[0].lines.map(line => line.nodeId), [task.nodeId, 'builder-main']);
  assert.throws(() => botMemory('bob', 'builder'), /not found/);
});

test('however many notes there are, the page stays as long: the topics in use, the latest of each, the rest by name', () => {
  for (let topic = 1; topic <= WORK_LIMITS.memoryTopics + 2; topic++) for (let n = 1; n <= WORK_LIMITS.memoryLines + 2; n++) note(`${topic}.${n}`, `Topic ${topic}`);
  note('About nothing in particular', null);
  const memory = botMemory('alice', 'builder');
  assert.deepEqual(names(memory), [6, 5, 4, 3].map(topic => [`Topic ${topic}`, `${topic}.5`, `${topic}.4`, `${topic}.3`]));
  assert.deepEqual(memory.also, ['Topic 2', 'Topic 1', 'Other']);
  assert.equal(memory.notes, 31);
});

test('what the person said or corrected comes first and is theirs; what they made it forget is gone', () => {
  const said = note('No landing after 22:00', 'Flights', { origin: 'explicit' });
  const learned = note('You take the direct one', 'Flights'), wrong = note('You like the aisle', 'Flights');
  const lines = () => botMemory('alice', 'builder').topics.flatMap(topic => topic.lines);
  assert.deepEqual(lines().map(line => [line.id, line.said]), [[said, true], [wrong, false], [learned, false]]);
  updateMemory(alice, wrong, { body: 'An aisle only coming back' }, lines()[1].version, { byUser: true });
  assert.deepEqual(lines().slice(0, 2).map(line => [line.text, line.said]), [['An aisle only coming back', true], ['No landing after 22:00', true]]);
  forgetMemory(alice, learned);
  assert.deepEqual(lines().map(line => line.id), [wrong, said]);
});
