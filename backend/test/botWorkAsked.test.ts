import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WORK_TOOL } from 'michi-shared';
import { workWorld } from './helpers/workWorld';
import { chatHub } from '../src/agents/chatHub';
import { workSpeech } from '../src/services/bots/work/speech';
import { workTasks } from '../src/services/bots/work/tasks';

const T = WORK_TOOL;
const world = workWorld();
const now = (id: string) => workTasks.get('alice', id)!;
const SAID = /What the user said about it/;
const photo = { name: 'seat map.png', absPath: '/tmp/seat map.png' };
/** The person types into the Bot's own conversation, as its composer sends it. */
const type = async (text: string, userMetadata: object = {}) =>
  (await chatHub.startTurn({ chatId: 'builder-main', nodeId: 'builder-main', text, ownerUserId: 'alice', session: await world.ensureSession({ nodeId: 'builder-main' }), userMetadata } as never)).done;
/** Its Bot opens a task and words it without the limit. */
const opens = (into: { id: string }, ...acts: Parameters<typeof world.next>[1][]) => world.next('builder-main', async turn => {
  into.id = (await turn.tool(T.open, { title: 'Flights', detail: 'Book flights for Friday' })).taskId;
  world.next(now(into.id).nodeId!, ...acts);
});
const waits = (who: string) => async (turn: { tool(name: string, args?: object): Promise<unknown> }) => { await turn.tool(T.wait, { who }); };

test('a task has the message it was asked for in, word for word and with its files, on every turn', async () => {
  const task = { id: '' };
  opens(task, waits('the airline'), waits('the bank'));
  await type('Flights for Friday.\nNo red-eye.', { attachments: [photo] });
  await world.quiet();
  const [first] = world.turnsOf(now(task.id).nodeId!);
  assert.match(first!.header, /The task: Book flights for Friday\nWhat the user said about it/);
  assert.ok(first!.header.includes('- "Flights for Friday.\\nNo red-eye." [file "seat map.png": /tmp/seat map.png]'), first!.header);
  assert.match(first!.header, /asked for in is builder-main: read it with read_node/);
  assert.deepEqual(first!.attachments, [photo]);
  await workSpeech.say('alice', task.id, { text: 'Aisle seat', by: 'user' });
  await world.quiet();
  const second = world.turnsOf(now(task.id).nodeId!)[1]!;
  assert.match(second.header, /No red-eye/);
  assert.doesNotMatch(second.header, /Aisle seat/, 'the turn’s own text has it');
  assert.equal(second.attachments, undefined, 'the files are handed over once');
});

test('what they said later stands after it, and a part has the words of the whole', async () => {
  const task = { id: '' };
  let part = '';
  opens(task, waits('the airline'), async turn => {
    await turn.tool(T.change, { detail: 'Book flights for Saturday' });
    part = (await turn.tool(T.open, { title: 'Seats', detail: 'Pick the seats' })).taskId;
    world.next(now(part).nodeId!, waits('the airline'));
  });
  await type('Flights for Friday, no red-eye');
  await world.quiet();
  await workSpeech.say('alice', task.id, { text: 'Saturday after all', by: 'user' });
  await world.quiet();
  assert.match(world.turnsOf(now(part).nodeId!)[0]!.header, /- "Flights for Friday, no red-eye"\n- "Saturday after all"/);
});

test('what its Bot passes on to a task that goes on brings the message it came from', async () => {
  const task = { id: '' };
  opens(task, waits('the airline'), waits('the airline'));
  await type('Flights for Friday');
  await world.quiet();
  world.next('builder-main', async turn => { await turn.tool(T.say, { task: task.id, text: 'Two seats' }); });
  await type('Two seats, never by the toilets', { attachments: [photo] });
  await world.quiet();
  const second = world.turnsOf(now(task.id).nodeId!)[1]!;
  assert.match(second.text, /^Two seats\n/);
  assert.match(second.header, /- "Flights for Friday"\n- "Two seats, never by the toilets" \[file/);
  assert.deepEqual(second.attachments, [photo]);
});

test('a message sent into the reply that opens the task counts, one sent after it does not', async () => {
  const task = { id: '' };
  let go = () => {};
  const typed = new Promise<void>(resolve => { go = resolve; });
  world.next('builder-main', async turn => {
    await typed;
    task.id = (await turn.tool(T.open, { title: 'Flights', detail: 'Book flights for Friday' })).taskId;
    world.next(now(task.id).nodeId!, waits('the airline'));
    await new Promise(resolve => setTimeout(resolve, 5));
    await chatHub.steer('builder-main', 'And how is the weather?');
  });
  const done = type('Flights for Friday');
  await world.until(() => world.turnsOf('builder-main').length === 1, 'the Bot starts');
  assert.equal((await chatHub.steer('builder-main', 'No red-eye')).accepted, true);
  go();
  await done;
  await world.quiet();
  const { header } = world.turnsOf(now(task.id).nodeId!)[0]!;
  assert.match(header, /- "Flights for Friday"\n/);
  assert.doesNotMatch(header, /weather/);
  await workSpeech.say('alice', task.id, { text: 'Go on', by: 'user' });
  await world.quiet();
  assert.match(world.turnsOf(now(task.id).nodeId!)[1]!.header, /- "Flights for Friday"\n- "No red-eye"\n/);
});

test('words nobody typed are not called the user’s; a turn Michi carried on has those it was started with', async () => {
  const task = { id: '' };
  opens(task, waits('the airline'));
  await type('Look for flights', { threadMessage: { fromNodeId: 'other', hop: 1 } });
  await world.quiet();
  assert.doesNotMatch(world.turnsOf(now(task.id).nodeId!)[0]!.header, SAID);

  world.next('builder-main', () => { throw new Error('overloaded'); });
  await type('Flights for Friday, no red-eye');
  const failed = world.turnsOf('builder-main').at(-1)!;
  opens(task, waits('the airline'));
  await type('Continue.', { autoContinue: { fromTurnId: failed.turnId, reason: 'transient', n: 1, of: 3 } });
  await world.quiet();
  const { header } = world.turnsOf(now(task.id).nodeId!)[0]!;
  assert.match(header, /- "Flights for Friday, no red-eye"/);
  assert.doesNotMatch(header, /Continue\./);
});

test('a long message is cut, and says so; of what came later the last twenty stay with the first', async () => {
  const task = { id: '' };
  opens(task, waits('the airline'));
  await type(`No red-eye ${'x'.repeat(3_000)}`);
  await world.quiet();
  for (let i = 1; i <= 22; i++) { await workSpeech.say('alice', task.id, { text: `Word ${i}`, by: 'user' }); await world.quiet(); }
  await world.type(now(task.id).nodeId!, 'Last');
  await world.quiet();
  const { header } = world.turnsOf(now(task.id).nodeId!).at(-1)!;
  assert.match(header, /- "No red-eye x+" \(cut here\)/);
  assert.deepEqual(header.match(/- "Word \d+"/g), Array.from({ length: 20 }, (_, i) => `- "Word ${i + 3}"`));
});
