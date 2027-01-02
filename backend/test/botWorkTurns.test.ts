import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WORK_TOOL } from 'michi-shared';
import { workWorld } from './helpers/workWorld';
import { getDb } from '../src/services/db';
import { chatHub } from '../src/agents/chatHub';
import { sayToWork, workSpeech } from '../src/services/bots/work/speech';
import { actionApproved, workRequestAnswered } from '../src/services/bots/work/interactions';
import { workDecisions } from '../src/services/bots/work/decisions';
import { workTasks } from '../src/services/bots/work/tasks';
import { createWorkWakeSource, oweWork, settleWork, sweepWork } from '../src/services/bots/work/wakes';
import type { RenderedWake } from '../src/services/wakes/wakeSources';
import { getWake, settleWake } from '../src/services/wakes/wakeStore';

const T = WORK_TOOL;
const world = workWorld();
const finish = (result = 'Shipped') => async (turn: { tool(name: string, args?: object): Promise<unknown> }) => { await turn.tool(T.finish, { result }); };
const now = (id: string) => workTasks.get('alice', id)!;
const userLine = (nodeId: string) => (getDb().prepare("SELECT content FROM messages WHERE node_id=? AND role='user' ORDER BY created_at,seq").all(nodeId) as Array<{ content: string }>).map(row => row.content);

test('a Bot opens a task, the task works in its own conversation, and the Bot reads the result with its next turn', async () => {
  const task = await world.start({}, async turn => {
    assert.match(turn.text, /Start this task/);
    assert.match(turn.header, /The task: Make it work/);
    const { steps } = await turn.tool(T.steps, { steps: [{ title: 'Look' }, { title: 'Fix' }] });
    for (const step of steps) {
      await turn.tool(T.step, { id: step.id, state: 'working' });
      await turn.tool(T.step, { id: step.id, state: 'done', result: `${step.title} done` });
    }
    await turn.tool(T.finish, { result: 'It works' });
  });
  await world.quiet();
  assert.equal(now(task.id).state, 'done');
  assert.equal(world.turnsOf(task.nodeId!).length, 1);
  assert.equal(world.turnsOf('builder-main').length, 1, 'the end of a task wakes nobody');
  await world.type('builder-main', 'How did it go?');
  const main = world.turnsOf('builder-main')[1]!;
  assert.match(main.header, /Since your last turn:\n- “Ship it” \(w-\w+\) done: It works/);
  await world.type('builder-main', 'And now?');
  assert.doesNotMatch(world.turnsOf('builder-main')[2]!.header, /It works/, 'said once');
});

test('something said while it works stops the turn, and the next one reads it with the change rule', async () => {
  const task = await world.start({}, turn => turn.stopped, async turn => {
    assert.match(turn.text, /^Only the phone\n\n\[Michi\] This was said while the task is going on: call task_change first/);
    await turn.tool(T.change, { title: 'Ship the phone', detail: 'Make it work on the phone' });
    await turn.tool(T.finish, { result: 'Phone works' });
  });
  await world.until(() => world.turnsOf(task.nodeId!).length === 1, 'the task starts');
  assert.deepEqual(await workSpeech.say('alice', task.id, { text: 'Only the phone', by: 'user' }), { how: 'reading' });
  await world.quiet();
  const done = now(task.id);
  assert.equal(world.turnsOf(task.nodeId!).length, 2, 'one turn for it, however many reasons there were');
  assert.equal(done.title, 'Ship the phone');
  assert.equal(done.detail, 'Make it work on the phone');
  assert.equal(done.detailWas, 'Make it work');
  assert.equal(done.words[0]!.turnId, world.turnsOf(task.nodeId!)[1]!.turnId);
  assert.equal(userLine(task.nodeId!).at(-1), 'Only the phone', 'the conversation shows their words, not Michi’s');
});

test('a question is folded into the running turn; its answer is kept with it', async () => {
  let go = () => {};
  const task = await world.start({}, async turn => {
    await new Promise<void>(resolve => { go = resolve; });
    await turn.tool(T.change, { reply: 'Half done' });
    await turn.tool(T.finish, { result: 'Shipped' });
  });
  await world.until(() => world.turnsOf(task.nodeId!).length === 1, 'the task starts');
  assert.deepEqual(await workSpeech.say('alice', task.id, { text: 'How far are you?', by: 'user' }), { how: 'folded_in' });
  assert.match(world.steered[0]!, /How far are you\?/);
  go();
  await world.quiet();
  assert.equal(world.turnsOf(task.nodeId!).length, 1);
  assert.deepEqual(now(task.id).words.map(word => [word.text, word.reply]), [['How far are you?', 'Half done']]);
});

test('a question the runtime cannot take in waits for the turn to end; an answer given as text is kept too', async () => {
  world.canSteer = false;
  let go = () => {};
  const task = await world.start({}, () => new Promise<void>(resolve => { go = resolve; }), () => 'Nearly there', finish());
  await world.until(() => world.turnsOf(task.nodeId!).length === 1, 'the task starts');
  assert.deepEqual(await workSpeech.say('alice', task.id, { text: 'How far are you?', by: 'user' }), { how: 'after_action' });
  go();
  await world.quiet();
  assert.equal(now(task.id).words[0]!.reply, 'Nearly there');
  assert.equal(now(task.id).state, 'done', 'and then it goes on');
});

test('a command that waits for approval is named by its program', async () => {
  const task = await world.start({}, async turn => {
    turn.emit({ kind: 'permission_request', requestId: 1, toolCallId: 'post', title: 'Approve bash?', detail: 'Leaves this machine.\n\nCommand: cd /srv && curl -d hello https://example.test',
      options: [{ optionId: 'yes', name: 'Allow once', kind: 'allow_once' }] } as never);
    await turn.stopped;
  }, finish());
  await world.until(() => now(task.id).state === 'needs_you', 'its person is asked');
  const [asked] = workDecisions.open('alice');
  assert.equal(asked!.question, 'Run curl?');
  assert.match(asked!.why!, /curl -d hello/);
  workTasks.halt('alice', task.id);
  await world.quiet();
});

test('a server’s tool that waits for approval goes by its own name', async () => {
  for (const [title, question] of [['Approve mcp__npm__playwright_mcp__browser_navigate?', 'Use browser_navigate?'], ['Approve @slack-mcp/post_message?', 'Use post_message?'], ['Pay ¥3,980', 'Pay ¥3,980']]) {
    const task = await world.start({}, async turn => {
      turn.emit({ kind: 'permission_request', requestId: 1, toolCallId: 'use', title, options: [{ optionId: 'yes', name: 'Allow once', kind: 'allow_once' }] } as never);
      await turn.stopped;
    }, finish());
    await world.until(() => now(task.id).state === 'needs_you', 'its person is asked');
    assert.equal(workDecisions.open('alice').find(one => one.taskId === task.id)!.question, question);
    workTasks.halt('alice', task.id);
    await world.quiet();
  }
});

test('an allowed action runs to its end before what was said stops the turn', async () => {
  const task = await world.start({}, async turn => {
    turn.emit({ kind: 'permission_request', requestId: 1, toolCallId: 'pay', title: 'Pay ¥3,980', options: [{ optionId: 'yes', name: 'Allow once', kind: 'allow_once' }] } as never);
    await turn.stopped;
  }, finish());
  const { nodeId } = task;
  await world.until(() => now(task.id).state === 'needs_you', 'its person is asked');
  const [asked] = workDecisions.open('alice');
  assert.equal(asked!.question, 'Pay ¥3,980');
  assert.equal(asked!.source, 'approval');
  const pending = chatHub.getPendingPermission(nodeId!)!;
  actionApproved(nodeId!, pending.turnId, 'pay');
  workRequestAnswered(pending.turnId, 'permission', 1, 'Allow once');
  chatHub.resolvePermission(nodeId!, 1);
  assert.equal(workDecisions.get('alice', asked!.id)!.answer, 'Allow once');
  assert.deepEqual(await workSpeech.say('alice', task.id, { text: 'Use the other card', by: 'user' }), { how: 'after_action' });
  assert.ok(chatHub.activeTurnIdForNode(nodeId!), 'still running');
  world.turnsOf(nodeId!)[0]!.emit({ kind: 'tool_call_update', toolCallId: 'pay', title: 'pay', status: 'completed' } as never);
  await world.quiet();
  assert.equal(world.turnsOf(nodeId!).length, 2);
  assert.match(world.turnsOf(nodeId!)[1]!.text, /Use the other card/);
});

test('typing into the task’s conversation says it to the task, once', async () => {
  const task = await world.start({}, async turn => { await turn.tool(T.wait, { who: 'the bank' }); }, finish());
  await world.quiet();
  await world.type(task.nodeId!, 'The bank called back');
  await world.quiet();
  const turns = world.turnsOf(task.nodeId!);
  assert.equal(turns.length, 2);
  assert.deepEqual(now(task.id).words.map(word => [word.text, word.by, word.turnId]), [['The bank called back', 'user', turns[1]!.turnId]]);
});

test('a stopped task does nothing: no turn starts, a word changes its plan only, and Go on starts it', async () => {
  const task = await world.start({}, turn => turn.stopped, async turn => {
    assert.match(turn.header, /STOPPED by the user/);
    assert.match(turn.text, /The user stopped this task/);
    await turn.tool(T.change, { detail: 'Make it work, but not today' });
    await assert.rejects(turn.tool(T.steps, { steps: [{ title: 'A' }] }).then(async ({ steps }) => turn.tool(T.step, { id: steps[0].id, state: 'working' })), /stopped this task/);
  }, async turn => { assert.match(turn.text, /Go on with this task/); await turn.tool(T.change, { drop: now(task.id) && workTasks.tree('alice', task.id).filter(one => one.parentId === task.id).map(one => ({ id: one.id, because: 'not needed' })) }); await turn.tool(T.finish, { result: 'Shipped' }); });
  await world.until(() => world.turnsOf(task.nodeId!).length === 1, 'the task starts');
  workTasks.halt('alice', task.id);
  await world.quiet();
  assert.equal(now(task.id).state, 'stopped');
  sweepWork(); settleWork('alice', task.id);
  await world.quiet();
  assert.equal(world.turnsOf(task.nodeId!).length, 1, 'nothing starts by itself');
  assert.deepEqual(await workSpeech.say('alice', task.id, { text: 'Not today', by: 'user' }), { how: 'kept_stopped' });
  await world.quiet();
  assert.equal(now(task.id).state, 'stopped');
  assert.equal(now(task.id).detail, 'Make it work, but not today');
  workTasks.resume('alice', task.id);
  await world.quiet();
  assert.equal(now(task.id).state, 'done');
  assert.equal(world.turnsOf(task.nodeId!).length, 3);
});

test('a turn that leaves the task with nobody is nudged once, then its person is asked once', async () => {
  const task = await world.start({}, () => 'I looked at it.', () => 'I am not sure how to go on.');
  await world.quiet();
  const turns = world.turnsOf(task.nodeId!);
  assert.equal(turns.length, 2);
  assert.match(turns[1]!.text, /nobody is working on it/);
  const [asked, ...more] = workDecisions.open('alice');
  assert.equal(more.length, 0);
  assert.equal(asked!.question, 'Stopped here. Go on?');
  assert.equal(asked!.why, 'I am not sure how to go on.');
  sweepWork(); sweepWork();
  await world.quiet();
  assert.equal(world.turnsOf(task.nodeId!).length, 2);
  world.next(task.nodeId!, finish());
  workDecisions.answer('alice', asked!.id, { option: 0, by: 'user' });
  await world.quiet();
  assert.equal(now(task.id).state, 'done');
  assert.equal(world.turnsOf(task.nodeId!).length, 3, 'one turn per answer');
});

test('“Stop” on that question ends the task without a turn', async () => {
  const task = await world.start({}, () => { throw new Error('usage limit reached'); }, () => { throw new Error('usage limit reached'); });
  await world.quiet();
  const [asked] = workDecisions.open('alice');
  assert.match(asked!.why!, /usage limit/);
  workDecisions.answer('alice', asked!.id, { option: 1, by: 'user' });
  await world.quiet();
  assert.equal(now(task.id).outcome, 'dropped');
  assert.equal(world.turnsOf(task.nodeId!).length, 2);
});

test('a question does not hold the task; its answer wakes it with one turn that reads it', async () => {
  let id = '';
  const task = await world.start({}, async turn => {
    id = (await turn.tool(T.ask, { question: 'Which colour?', stakes: 'none', decide: 'user', options: [{ label: 'Red' }, { label: 'Blue' }], pick: 'Blue' })).question;
  }, async turn => {
    assert.match(turn.text, new RegExp(`The user answered ${id}, “Which colour\\?”: Red`));
    await turn.tool(T.finish, { result: 'Red it is' });
  });
  await world.quiet();
  assert.equal(now(task.id).state, 'needs_you');
  workDecisions.answer('alice', id, { option: 0, by: 'user' });
  await world.quiet();
  assert.equal(world.turnsOf(task.nodeId!).length, 2);
  assert.equal(userLine(task.nodeId!).at(-1), 'Which colour? → Red');
  assert.equal(now(task.id).state, 'done');
});

test('an answer given while the turn still runs is read by one more turn, not by two', async () => {
  let go = () => {};
  const task = await world.start({}, async turn => {
    await turn.tool(T.ask, { question: 'Which colour?', stakes: 'none', decide: 'user' });
    await new Promise<void>(resolve => { go = resolve; });
  }, finish());
  await world.until(() => workDecisions.open('alice').length === 1, 'it asks');
  workDecisions.answer('alice', workDecisions.open('alice')[0]!.id, { text: 'Red', by: 'user' });
  go();
  await world.quiet();
  assert.equal(world.turnsOf(task.nodeId!).length, 2);
});

test('words read in the turn may answer a question with stakes; a turn that read none may not', async () => {
  let id = '';
  const task = await world.start({}, async turn => {
    id = (await turn.tool(T.ask, { question: 'Pay ¥3,980?', stakes: 'pays', decide: 'user', options: [{ label: 'Pay' }, { label: 'Wait' }] })).question;
    await assert.rejects(turn.tool(T.change, { answers: { question: id, answer: 'Pay' } }), /Only the person can answer/);
    await assert.rejects(turn.tool(T.finish, { result: 'Paid' }), /Answer or withdraw/);
  }, async turn => {
    await turn.tool(T.change, { answers: { question: id, answer: 'Pay' } });
    await turn.tool(T.finish, { result: 'Paid' });
  });
  await world.quiet();
  await workSpeech.say('alice', task.id, { text: 'Yes, pay it', by: 'user', decisionId: id });
  await world.quiet();
  assert.equal(workDecisions.get('alice', id)!.answeredBy, 'user');
  assert.equal(world.turnsOf(task.nodeId!).length, 2, 'the answer it read itself owes no turn');
  assert.match(world.turnsOf(task.nodeId!)[1]!.text, /under your question d-\w+|under your question/);
});

test('a part wakes the whole when it ends; what waits for a failed one is not started by itself', async () => {
  let first = '', second = '', third = '';
  const nodeOf = (id: string) => now(id).nodeId!;
  const task = await world.start({}, async turn => {
    first = (await turn.tool(T.open, { title: 'Read', detail: 'Read it' })).taskId;
    second = (await turn.tool(T.open, { title: 'Write', detail: 'Write it', after: first })).taskId;
    third = (await turn.tool(T.open, { title: 'Send', detail: 'Send it', after: second })).taskId;
    world.next(nodeOf(first), finish('Read it all'));
    world.next(nodeOf(second), async part => { await part.tool(T.finish, { result: 'No access', outcome: 'failed' }); });
  }, async turn => { assert.match(turn.header, /“Read” \(w-\w+\) done: Read it all/); },
  async turn => {
    assert.match(turn.header, /“Write” \(w-\w+\) failed: No access/);
    await assert.rejects(turn.tool(T.finish, { result: 'All done' }), /Finish or drop "Send"/);
    await turn.tool(T.wait, { who: 'access to the drive' });
  });
  await world.quiet();
  assert.equal(now(first).state, 'done');
  assert.equal(now(second).outcome, 'failed');
  assert.equal(world.turnsOf(nodeOf(third)).length, 0, 'whoever opened it says whether it goes on');
  assert.equal(world.turnsOf(nodeOf(second)).length, 1);
  assert.equal(world.turnsOf(task.nodeId!).length, 3);
});

test('a time to look again wakes the task when it comes, and only then', async () => {
  const task = await world.start({}, async turn => { await turn.tool(T.wait, { who: 'the courier', check_at: new Date(Date.now() + 3_600_000).toISOString() }); }, async turn => {
    assert.match(turn.text, /You were waiting for the courier\. Look again now/);
    await turn.tool(T.finish, { result: 'It came' });
  });
  await world.quiet();
  sweepWork();
  await world.quiet();
  assert.equal(world.turnsOf(task.nodeId!).length, 1);
  assert.deepEqual(now(task.id).wait?.on, 'outside');
  getDb().prepare('UPDATE tasks SET check_at=? WHERE id=?').run(Date.now() - 1, task.id);
  sweepWork(); sweepWork();
  await world.quiet();
  assert.equal(world.turnsOf(task.nodeId!).length, 2);
  assert.equal(now(task.id).state, 'done');
});

test('a restart neither loses a wake nor makes two', async () => {
  const task = await world.start({}, turn => turn.tool(T.wait, { who: 'the bank' }).then(() => {}), finish());
  await world.quiet();
  world.dispatcher.stop();
  await sayToWork('alice', task.id, { text: 'They answered', by: 'user' });
  sweepWork();
  assert.equal(world.turnsOf(task.nodeId!).length, 1);
  world.restart();
  await world.quiet();
  assert.equal(world.turnsOf(task.nodeId!).length, 2);
  assert.equal(now(task.id).state, 'done');
  world.restart();
  await world.quiet();
  assert.equal(world.turnsOf(task.nodeId!).length, 2);
});

test('a wake that waited behind a turn which read it all, or behind a stop, starts nothing', async () => {
  const task = await world.start({}, turn => turn.tool(T.wait, { who: 'the bank' }).then(() => {}), async turn => {
    assert.match(turn.header, /Since your last turn:\n- The user said: They answered/);
    await turn.tool(T.wait, { who: 'the bank again' });
  }, finish());
  await world.quiet();
  world.dispatcher.stop();
  await sayToWork('alice', task.id, { text: 'They answered', by: 'user' });
  // A turn of the same millisecond counts as earlier: one turn too many rather than one lost.
  await new Promise(resolve => setTimeout(resolve, 3));
  await world.type(task.nodeId!, 'See above');
  world.restart();
  await world.quiet();
  assert.equal(world.turnsOf(task.nodeId!).length, 2, 'the typed turn read it');
  world.dispatcher.stop();
  getDb().prepare('UPDATE tasks SET check_at=? WHERE id=?').run(Date.now() - 1, task.id);
  sweepWork();
  workTasks.halt('alice', task.id);
  world.restart();
  await world.quiet();
  assert.equal(world.turnsOf(task.nodeId!).length, 2, 'stopped meanwhile');
  workTasks.resume('alice', task.id);
  await world.quiet();
  assert.equal(world.turnsOf(task.nodeId!).length, 3);
});

test('what is said after a wake’s words were written gets a wake of its own; a wake that fails then gives its words back', async () => {
  const task = await world.start({}, turn => turn.tool(T.wait, { who: 'the bank' }).then(() => {}));
  await world.quiet();
  world.dispatcher.stop();
  const source = createWorkWakeSource(() => {});
  workTasks.hear('alice', task.id, { text: 'First', by: 'user' });
  const first = oweWork('alice', task.id)!;
  assert.equal(oweWork('alice', task.id), first, 'joined while nothing is written');
  const rendered = await source.render(getWake(first)!) as RenderedWake;
  assert.match((rendered.prepareAtStart!() as RenderedWake).text, /^First/);
  workTasks.hear('alice', task.id, { text: 'Second', by: 'user' });
  const second = oweWork('alice', task.id)!;
  assert.notEqual(second, first);
  assert.equal(now(task.id).words[0]!.turnId, first);
  settleWake(first, 'undeliverable', 'database is locked');
  assert.equal(now(task.id).words[0]!.turnId, null);
  const again = (await source.render(getWake(second)!) as RenderedWake).prepareAtStart!() as RenderedWake;
  assert.match(again.text, /^First\n\nSecond/);
  settleWake(second, 'withdrawn', 'test over');
});

test('what a dead process asked for expires at boot, and the task goes on', async () => {
  const task = await world.start({}, turn => turn.tool(T.wait, { who: 'the bank' }).then(() => {}));
  await world.quiet();
  workDecisions.ask('alice', { botId: 'builder', nodeId: task.nodeId!, taskId: task.id, source: 'approval', ref: 'permission:gone:1', question: 'Run it?' });
  world.restart();
  assert.equal(workDecisions.open('alice').length, 0);
  await world.quiet();
});

test('a task that cannot start asks its person, and its words stay unread', async () => {
  const task = await world.start({}, turn => turn.tool(T.wait, { who: 'the bank' }).then(() => {}), finish());
  await world.quiet();
  world.failSession = true;
  await sayToWork('alice', task.id, { text: 'They answered', by: 'user' });
  await world.until(() => world.undeliverable.length === 1 || getDb().prepare("SELECT 1 FROM wakes WHERE not_before IS NOT NULL").get(), 'the first failure');
  for (let i = 0; i < 8 && !world.undeliverable.length; i++) { getDb().prepare("UPDATE wakes SET not_before=1 WHERE state='pending'").run(); world.restart(); await new Promise(resolve => setTimeout(resolve, 20)); }
  assert.equal(world.undeliverable.length, 1);
  assert.equal(now(task.id).state, 'needs_you');
  assert.equal(now(task.id).words[0]!.turnId, null);
  world.failSession = false;
  workDecisions.answer('alice', workDecisions.open('alice')[0]!.id, { option: 0, by: 'user' });
  await world.quiet();
  assert.match(world.turnsOf(task.nodeId!)[1]!.text, /They answered/);
});

test('a turn Michi will carry on by itself is not nudged', async () => {
  world.carriesOn = true;
  const task = await world.start({}, () => { throw new Error('overloaded'); }, finish());
  await world.quiet();
  sweepWork();
  await world.quiet();
  assert.equal(world.turnsOf(task.nodeId!).length, 1);
  world.carriesOn = false;
  sweepWork();
  await world.quiet();
  assert.equal(world.turnsOf(task.nodeId!).length, 2);
});

test('ordinary conversations start, read and end as they did', async () => {
  getDb().prepare("INSERT INTO nodes(id,workspace_id,kind,title,created_at) VALUES('plain','ws','chat','Plain',1)").run();
  await world.type('plain', 'Hello');
  await world.quiet();
  const [turn] = world.turnsOf('plain');
  assert.equal(turn!.header, '');
  await assert.rejects(turn!.tool(T.open, { title: 'x', detail: 'y' }), /not available in this non-Bot session/);
});
