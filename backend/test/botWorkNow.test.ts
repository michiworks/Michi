import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BotsChangedEvent, ChatStreamEvent, ToolCallStreamPayload } from 'michi-shared';
import type { BackgroundSubscriber } from '../src/agents/chatHubTypes';
import { getDb } from '../src/services/db';
import { botEvents } from '../src/services/bots/events';
import { actionText, watchWorkNow } from '../src/services/bots/work/now';
import { workSnapshots } from '../src/services/bots/work/snapshot';
import { workTasks } from '../src/services/bots/work/tasks';
import { botFixtures } from './helpers/botFixtures';

botFixtures();
const call = (over: Partial<ToolCallStreamPayload>): ToolCallStreamPayload => ({ toolCallId: 'c', title: 'Read', status: 'pending', ...over });

test('an action says its purpose, then its description, then its kind; bookkeeping says nothing', () => {
  assert.equal(actionText(call({ kind: 'other', title: 'mcp__michi_internal__search_messages', inputJson: '{"__tool_use_purpose":"Checking what ships"}' })), 'Checking what ships');
  assert.equal(actionText(call({ kind: 'execute', title: 'Bash', inputJson: '{"command":"ls","description":"List the\\n drafts"}' })), 'List the drafts');
  assert.equal(actionText(call({ kind: 'read', inputJson: '{"file_path":"/a/b/drafts.ts"}' })), 'Reading drafts.ts');
  assert.equal(actionText(call({ kind: 'execute', inputJson: '{"command":"cat /home/me/secret"}' })), 'Running cat');
  assert.equal(actionText(call({ kind: 'edit', inputJson: '{"file_path":"/a/b/README.md","content":"# He' })), 'Editing README.md', 'a long input arrives cut short');
  assert.equal(actionText(call({ kind: 'edit', inputJson: '{"file_path":"/a/b/REA' })), 'Editing');
  for (const [command, words] of [
    ['cd /a/b && FOO=1 npm test -- --token abc', 'Running npm'], ["/bin/zsh -lc 'git status'", 'Running git'], ['bash -c "ls"', 'Running ls'],
    ['TOKEN=$(cat key) curl x', 'Running a command'], ['for f in *; do rm $f; done', 'Running a command'], ['$TOOL x', 'Running a command'],
  ]) assert.equal(actionText(call({ kind: 'execute', inputJson: JSON.stringify({ command }) })), words, command);
  assert.equal(actionText(call({ kind: 'other', title: 'mcp__michi_internal__task_step', inputJson: '{"__tool_use_purpose":"Mark it"}' })), null);
  assert.equal(actionText(call({ kind: 'execute', inputJson: `{"description":"${'x'.repeat(200)}"}` }))!.length, 80);
});

test('the line sits on the step at work, counts one kind of action, and goes when the turn ends', async () => {
  const task = await workTasks.open('alice', { botId: 'builder', title: 'Gifts', detail: '', from: null, operationId: 'op' });
  const [first, second] = workTasks.addSteps('alice', task.id, ['Look', 'Buy']);
  const turn = (id: string, nodeId: string) => getDb().prepare(`INSERT INTO turns(turn_id,node_id,assistant_message_id,status,started_at,updated_at)
    VALUES(?,?,?,'active',1,1)`).run(id, nodeId, `m-${id}`);
  turn('t1', task.nodeId!); turn('plain', 'builder-main');
  let subscriber!: BackgroundSubscriber;
  const stop = watchWorkNow({ subscribeBackground: sub => { subscriber = sub; return () => {}; } });
  const frames: BotsChangedEvent[] = [], unsub = botEvents.subscribe('alice', event => { if (event.change === 'now') frames.push(event); });
  const send = (event: string, data: object) => subscriber.send('chat', { event, data } as unknown as ChatStreamEvent);
  const read = (id: string, text: string, turnId = 't1') => send('tool_call', { ...call({ toolCallId: id, kind: 'read', inputJson: JSON.stringify({ __tool_use_purpose: text }) }), turnId });
  try {
    read('p', 'Chatting', 'plain');
    assert.equal(frames.length, 0);
    workTasks.step('alice', task.id, first.id, { state: 'working' }, 't1');
    read('1', 'Reading one'); read('2', 'Reading two');
    send('tool_call_update', { ...call({ toolCallId: '2', kind: 'read', inputJson: '{"__tool_use_purpose":"Reading two"}' }), turnId: 't1' });
    assert.deepEqual({ ...workSnapshots.now(first.id)!, at: 0 }, { text: 'Reading two', n: 2, at: 0 });
    assert.equal(frames.length, 1);
    await new Promise(resolve => setTimeout(resolve, 450));
    assert.equal(frames.length, 2); assert.equal(frames[1].now!.now!.text, 'Reading two');
    workTasks.step('alice', task.id, first.id, { state: 'done', result: 'Found' }, 't1');
    workTasks.step('alice', task.id, second.id, { state: 'working' }, 't1');
    read('3', 'Opening the shop');
    assert.equal(workSnapshots.now(first.id), null); assert.equal(workSnapshots.now(second.id)!.n, 1);
    // As Claude's calls arrive: opened empty, then an update that names neither the tool nor its kind.
    const later = (id: string, opened: Partial<ToolCallStreamPayload>, input: object) => {
      send('tool_call', { ...call({ toolCallId: id, ...opened }), turnId: 't1' });
      send('tool_call_update', { toolCallId: id, title: '', status: '', inputJson: JSON.stringify(input), turnId: 't1' });
    };
    later('4', { title: 'Write', kind: 'edit' }, { file_path: '/a/list.md', content: 'x' });
    assert.equal(workSnapshots.now(second.id)!.text, 'Editing list.md');
    later('5', { title: 'mcp__michi_internal__task_step', kind: 'other' }, { __tool_use_purpose: 'Mark it' });
    assert.deepEqual({ ...workSnapshots.now(second.id)!, at: 0 }, { text: 'Editing list.md', n: 1, at: 0 });
    send('done', { turnId: 't1' });
    assert.equal(workSnapshots.now(second.id), null);
  } finally { unsub(); stop(); }
});
