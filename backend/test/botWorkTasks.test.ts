import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WORK_LIMITS } from 'michi-shared';
import { botFixtures } from './helpers/botFixtures';
import { workTasks } from '../src/services/bots/work/tasks';
import { workDecisions } from '../src/services/bots/work/decisions';
import { getDb, runInTransaction } from '../src/services/db';
import { botEvents } from '../src/services/bots/events';

botFixtures();
const open = (operationId = 'one', extra = {}) => workTasks.open('alice', {
  botId: 'builder', title: 'Ship it', detail: 'Make it work', operationId, ...extra,
});

test('opening is atomic, idempotent, owner scoped and creates only a conversation', async () => {
  const task = await open();
  assert.deepEqual(await open(), task);
  assert.equal(task.place, 'own');
  assert.equal(workTasks.get('bob', task.id), null);
  assert.throws(() => workTasks.halt('bob', task.id), { code: 'not_found' });
  await assert.rejects(open('foreign', { workspaceId: 'foreign' }), { code: 'not_found' });
  await assert.rejects(open('foreign-bot', { botId: 'foreign-bot' }), { code: 'not_found' });
  getDb().prepare("UPDATE bots SET runtime_profile=?,permission_tier='yolo' WHERE id='reviewer'")
    .run(JSON.stringify({ runtimeId: 'claude', modelId: 'review-model' }));
  const child = await open('child', { parentId: task.id, botId: 'reviewer' });
  const node = getDb().prepare('SELECT * FROM nodes WHERE id=?').get(child.nodeId!)!;
  assert.equal(node.parent_node_id, task.nodeId);
  assert.equal(node.bot_id, 'reviewer');
  assert.equal(node.model_id, 'review-model');
  assert.equal(node.permission_mode, 'yolo');
  const remote = await open('remote', { parentId: task.id, workspaceId: 'other' });
  assert.equal(getDb().prepare('SELECT parent_node_id FROM nodes WHERE id=?').get(remote.nodeId!)!.parent_node_id, null);
  assert.equal(getDb().prepare('SELECT count(*) n FROM page_databases').get()!.n, 0);
  getDb().exec(`CREATE TRIGGER refuse_work BEFORE INSERT ON tasks BEGIN SELECT RAISE(ABORT, 'refused'); END`);
  const before = getDb().prepare('SELECT count(*) n FROM nodes').get()!.n;
  await assert.rejects(open('rollback'), /refused/);
  assert.equal(getDb().prepare('SELECT count(*) n FROM nodes').get()!.n, before);
});

test('steps, atomic changes, unread words, and completion preserve history', async () => {
  const task = await open();
  const [a, b] = workTasks.addSteps('alice', task.id, ['First', 'Second']);
  workTasks.waitFor('alice', task.id, { who: 'Vendor', checkAt: 42 });
  workTasks.step('alice', task.id, a.id, { state: 'working' }, 'turn-a');
  assert.equal(workTasks.get('alice', task.id)!.waitsFor, null);
  workTasks.step('alice', task.id, b.id, { state: 'working' }, 'turn-b');
  assert.equal(workTasks.get('alice', a.id)!.turnId, null);
  workTasks.step('alice', task.id, a.id, { state: 'done', result: 'Built', did: ['Edited'] }, null);
  workTasks.step('alice', task.id, b.id, { state: 'failed' }, null);
  workTasks.change('alice', task.id, { detail: 'Changed', redo: [{ id: a.id, because: 'New scope' }] }, null);
  workTasks.change('alice', task.id, { detail: 'Changed twice' }, null);
  assert.equal(workTasks.get('alice', a.id)!.why, 'New scope');
  const later = workTasks.addSteps('alice', task.id, ['Later']).at(-1)!;
  workTasks.change('alice', task.id, { redo: [{ id: later.id, title: 'Later, wider', because: 'New scope' }] }, null);
  const { title, why } = workTasks.get('alice', later.id)!;
  assert.deepEqual({ title, why }, { title: 'Later, wider', why: null }, 'a step nobody began is not done again');
  workTasks.step('alice', task.id, later.id, { state: 'dropped' }, null);
  assert.equal(workTasks.get('alice', task.id)!.detailWas, 'Make it work');
  assert.deepEqual(workTasks.get('alice', a.id)!.did, ['Edited']);
  assert.equal(workTasks.get('alice', a.id)!.result, null);
  assert.throws(() => workTasks.change('alice', task.id, { detail: 'Bad', drop: [{ id: 'alien', because: 'No' }] }, null), /alien/);
  assert.equal(workTasks.get('alice', task.id)!.detail, 'Changed twice');
  assert.throws(() => workTasks.close('alice', task.id, { by: 'bot', outcome: 'done' }), /First/);
  workTasks.step('alice', task.id, a.id, { state: 'dropped' }, null);
  const { wordId } = workTasks.hear('alice', task.id, { text: 'Remember this', by: 'user' });
  assert.throws(() => workTasks.close('alice', task.id, { by: 'bot', outcome: 'done' }), /Remember this/);
  workTasks.read('alice', task.id, [wordId], 'read-turn');
  const q = workDecisions.ask('alice', { botId: 'builder', nodeId: task.nodeId!, taskId: task.id, source: 'question', question: 'Which?' });
  assert.throws(() => workTasks.close('alice', task.id, { by: 'bot', outcome: 'done' }), /Which/);
  workDecisions.answer('alice', q.id, { text: 'A', by: 'user' });
  assert.throws(() => workTasks.close('alice', task.id, { by: 'bot', outcome: 'done', result: 'Shipped', answer: 'x'.repeat(WORK_LIMITS.answer + 1) }), /answer must fit/);
  assert.equal(workTasks.get('alice', task.id)!.outcome, null);
  workTasks.close('alice', task.id, { by: 'bot', outcome: 'done', result: 'Shipped', answer: '**Shipped.**' });
  assert.equal(workTasks.get('alice', task.id)!.answer, '**Shipped.**');
  const reopened = workTasks.hear('alice', task.id, { text: 'One more', by: 'user' }).task;
  assert.equal(reopened.outcome, null);
  assert.deepEqual(reopened.did, ['Shipped']);
  assert.equal(reopened.answer, '**Shipped.**');
  workTasks.read('alice', task.id, reopened.words.filter(word => word.turnId === null).map(word => word.id), 'again-turn');
  workTasks.close('alice', task.id, { by: 'bot', outcome: 'done', result: 'Nothing more' });
  assert.equal(workTasks.get('alice', task.id)!.answer, '**Shipped.**', 'an answer stands until a new one is given');
  workTasks.textSeen('alice', task.id);
  assert.equal(workTasks.get('alice', task.id)!.detailWas, null);
});

test('a new goal can take a new name, and its conversation follows unless the person named it', async () => {
  const task = await open();
  const named = () => getDb().prepare('SELECT title FROM nodes WHERE id=?').get(task.nodeId!)!.title;
  workTasks.change('alice', task.id, { title: 'Kanazawa', detail: 'Three days in Kanazawa' }, null);
  assert.equal(workTasks.get('alice', task.id)!.title, 'Kanazawa');
  assert.equal(named(), 'Kanazawa');
  assert.throws(() => workTasks.change('alice', task.id, { title: 'x'.repeat(WORK_LIMITS.title + 1) }, null), /title/);
  getDb().prepare('UPDATE nodes SET title=? WHERE id=?').run('My trip', task.nodeId!);
  workTasks.change('alice', task.id, { title: 'Takayama' }, null);
  assert.equal(workTasks.get('alice', task.id)!.title, 'Takayama');
  assert.equal(named(), 'My trip');
});

test('halt and user close reach descendants, hooks and one work frame only after commit', async () => {
  const root = await open();
  const child = await open('child', { parentId: root.id });
  const [step] = workTasks.addSteps('alice', child.id, ['Nested']);
  const q = workDecisions.ask('alice', { botId: 'builder', nodeId: child.nodeId!, taskId: step.id, source: 'question', question: 'Continue?' });
  const stopped: string[] = [], closed: string[] = [], frames: string[] = [];
  const off = workTasks.onHalt((_owner, node) => stopped.push(node));
  const offClosed = workTasks.onClosed((_owner, task) => closed.push(task.id));
  const unsub = botEvents.subscribe('alice', event => frames.push(event.change));
  try {
    assert.throws(() => runInTransaction(() => { workTasks.halt('alice', root.id); throw Error('abort'); }), /abort/);
    assert.deepEqual(stopped, []); assert.deepEqual(frames, []);
    workTasks.halt('alice', root.id);
    assert.equal(workTasks.get('alice', step.id)!.state, 'stopped');
    assert.deepEqual(new Set(stopped), new Set([root.nodeId, child.nodeId]));
    assert.deepEqual(frames, ['work']);
    workTasks.hear('alice', root.id, { text: 'While stopped', by: 'user' });
    assert.equal(workTasks.get('alice', root.id)!.state, 'stopped');
    workTasks.resume('alice', root.id);
    assert.equal(workTasks.get('alice', step.id)!.haltedAt, null);
    frames.length = 0;
    workTasks.close('alice', root.id, { outcome: 'done', by: 'user' });
    assert.equal(workTasks.get('alice', step.id)!.outcome, 'dropped');
    assert.equal(workDecisions.get('alice', q.id)!.status, 'withdrawn');
    assert.deepEqual(frames, ['work']);
    assert.ok(closed.includes(child.id));
  } finally { off(); offClosed(); unsub(); }
});

test('after blocks starting; whole-tree reads and branches retain their owning task', async () => {
  const root = await open();
  const first = await open('first', { parentId: root.id });
  const second = await open('second', { parentId: root.id, afterId: first.id });
  const [s] = workTasks.addSteps('alice', second.id, ['Start']);
  assert.throws(() => workTasks.step('alice', second.id, s.id, { state: 'working' }, 't'), /Ship it/);
  workTasks.close('alice', first.id, { outcome: 'done', by: 'bot' });
  workTasks.step('alice', second.id, s.id, { state: 'working' }, 't');
  assert.equal(workTasks.tree('alice', s.id).length, 4);
  getDb().prepare("INSERT INTO nodes(id,workspace_id,parent_node_id,tree_id,kind,created_at) SELECT 'branch',workspace_id,id,tree_id,'chat',1 FROM nodes WHERE id=?").run(second.nodeId!);
  assert.equal(workTasks.byNode('alice', 'branch')!.id, second.id);
  assert.equal(workTasks.byNode('bob', 'branch'), null);
  const unrelated = await open('other');
  await assert.rejects(open('bad-after', { parentId: root.id, afterId: unrelated.id }), /Only parts of one task/);
});

test('changes answer and withdraw only their own questions and roll back as a unit', async () => {
  const task = await open();
  const other = await open('other');
  const [a, b] = workTasks.addSteps('alice', task.id, ['A', 'B']);
  const ask = (id: string, nodeId: string, question: string) => workDecisions.ask('alice', {
    botId: 'builder', taskId: id, nodeId, source: 'question', question,
  });
  const q = ask(a.id, task.nodeId!, 'A?'), obsolete = ask(task.id, task.nodeId!, 'Old?');
  const foreign = ask(other.id, other.nodeId!, 'Other?');
  const off = workDecisions.onAnswer(() => { throw Error('wake failed'); });
  try {
    assert.throws(() => workTasks.change('alice', task.id, { detail: 'New', answers: { decisionId: q.id, answer: 'Yes' } }, null), /wake failed/);
    assert.equal(workTasks.get('alice', task.id)!.detail, 'Make it work');
  } finally { off(); }
  assert.throws(() => workTasks.change('alice', task.id, { withdraw: [obsolete.id, foreign.id] }, null), /not in task/);
  workTasks.change('alice', task.id, { answers: { decisionId: q.id, answer: 'Yes' }, withdraw: [obsolete.id],
    add: [{ title: 'Middle', afterStep: a.id }] }, null);
  assert.equal(workDecisions.get('alice', q.id)!.answer, 'Yes');
  assert.equal(workDecisions.get('alice', obsolete.id)!.status, 'withdrawn');
  const parts = workTasks.tree('alice', task.id).filter(t => t.parentId === task.id).sort((x, y) => x.position - y.position);
  assert.deepEqual(parts.map(t => t.title), ['A', 'Middle', 'B']);
  assert.equal(workTasks.get('alice', b.id)!.outcome, null);
});

test('money and other lasting acts take their answer from the person, not from their Bot', async () => {
  const task = await open();
  const question = workDecisions.ask('alice', { botId: 'builder', taskId: task.id, nodeId: task.nodeId!, source: 'question', question: 'Buy it?', stakes: 'pays' });
  const answers = { decisionId: question.id, answer: 'Yes' };
  assert.throws(() => workTasks.change('alice', task.id, { answers }, 'turn-1'), { code: 'forbidden' });
  const relayed = workTasks.hear('alice', task.id, { text: 'They said yes', by: 'bot' });
  workTasks.read('alice', task.id, [relayed.wordId], 'turn-1');
  assert.throws(() => workTasks.change('alice', task.id, { answers }, 'turn-1'), { code: 'forbidden' });
  const said = workTasks.hear('alice', task.id, { text: 'Yes, buy it', by: 'user' });
  workTasks.read('alice', task.id, [said.wordId], 'turn-1');
  workTasks.change('alice', task.id, { answers }, 'turn-1');
  assert.equal(workDecisions.get('alice', question.id)!.answer, 'Yes');
});

test('a stopped task takes changes but no work, and is not stopped once it is closed and spoken to', async () => {
  const task = await open();
  const [step] = workTasks.addSteps('alice', task.id, ['A']);
  workTasks.halt('alice', task.id);
  workTasks.change('alice', task.id, { detail: 'Another aim', add: [{ title: 'B' }] }, 'turn-1');
  assert.throws(() => workTasks.step('alice', task.id, step.id, { state: 'working' }, 'turn-1'), /stopped/);
  workTasks.close('alice', task.id, { outcome: 'dropped', by: 'user' });
  assert.equal(workTasks.hear('alice', task.id, { text: 'Go on after all', by: 'user' }).task.haltedAt, null);
});

test('limits, wait clearing, seen markers, closed tasks and parent message provenance', async () => {
  getDb().prepare("INSERT INTO turns(turn_id,node_id,assistant_message_id,status,started_at,updated_at) VALUES('from','builder-main','assistant','completed',1,1)").run();
  const task = await open('source', { from: { nodeId: 'builder-main', turnId: 'from' } });
  assert.deepEqual(task.from, { nodeId: 'builder-main', messageId: 'assistant' });
  assert.equal((await open('bad-source', { from: { nodeId: 'foreign-bot-main', turnId: 'from' } })).from, null);
  assert.throws(() => workTasks.addSteps('alice', task.id, Array.from({ length: 21 }, () => 'Too many')), /20/);
  assert.equal(workTasks.tree('alice', task.id).length, 1);
  workTasks.waitFor('alice', task.id, { who: 'Vendor', checkAt: 100 });
  workTasks.waitFor('alice', task.id, null);
  assert.equal(workTasks.get('alice', task.id)!.checkAt, null);
  workTasks.close('alice', task.id, { outcome: 'done', result: 'Delivered', by: 'bot' });
  workTasks.seen('alice', { taskIds: [task.id] });
  assert.ok(workTasks.get('alice', task.id)!.seenAt);
  assert.ok(workTasks.closedOf('alice', 'builder', 10).some(t => t.id === task.id));
  const reopened = workTasks.reopen('alice', task.id);
  assert.equal(reopened.seenAt, null); assert.deepEqual(reopened.did, ['Delivered']);
  getDb().prepare("UPDATE workspaces SET archived_at=1 WHERE id='ws'").run();
  await assert.rejects(open('archived'), { code: 'not_found' });
});
