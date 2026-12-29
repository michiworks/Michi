import { test } from 'node:test';
import assert from 'node:assert/strict';
import { botFixtures } from './helpers/botFixtures';
import { workTasks } from '../src/services/bots/work/tasks';
import { workDecisions } from '../src/services/bots/work/decisions';
import { createWorkSnapshots, setWorkNow, workLiveFacts } from '../src/services/bots/work/snapshot';
import { getDb } from '../src/services/db';
import { madeFile } from './helpers/workEditFixtures';

botFixtures();
const snapshots = createWorkSnapshots({ busyNodes: () => new Set(['busy']), activeTurns: () => new Set(['turn']) });
const open = (operationId: string, extra = {}) => workTasks.open('alice', { botId: 'builder', title: operationId, detail: '', operationId, ...extra });

test('snapshot includes whole trees, news and Bot choices, omitting archived Bots and owners', async () => {
  const root = await open('root');
  const child = await open('child', { parentId: root.id });
  workTasks.close('alice', child.id, { outcome: 'done', by: 'bot' });
  getDb().prepare('UPDATE tasks SET closed_at=1,seen_at=1 WHERE id=?').run(child.id);
  const old = await open('old');
  workTasks.close('alice', old.id, { outcome: 'done', by: 'bot' });
  getDb().prepare('UPDATE tasks SET closed_at=1,seen_at=1 WHERE id=?').run(old.id);
  const news = await open('news');
  workTasks.close('alice', news.id, { outcome: 'done', by: 'bot' });
  getDb().prepare('UPDATE tasks SET closed_at=1 WHERE id=?').run(news.id);
  const taken = workDecisions.take('alice', { botId: 'builder', nodeId: 'builder-main', taskId: null, source: 'question', question: 'Choice?', options: [{ label: 'Yes' }], pick: 0 });
  const value = { text: 'Reading', n: 2, at: 1 };
  setWorkNow(root.id, value);
  const snapshot = snapshots.read('alice');
  assert.deepEqual(new Set(snapshot.tasks.map(t => t.id)), new Set([root.id, child.id, news.id]));
  assert.ok(snapshot.decisions.some(d => d.id === taken.id));
  assert.deepEqual(snapshot.now[root.id], value);
  assert.equal(snapshot.bots[0].seed, snapshot.bots[0].name);
  assert.ok(snapshot.bots[0].hue >= 0 && snapshot.bots[0].hue < 5);
  assert.throws(() => snapshots.tree('bob', root.id), { code: 'not_found' });
  assert.equal(snapshots.read('bob').tasks.length, 0);
  getDb().prepare("UPDATE bots SET archived_at=1 WHERE id='builder'").run();
  assert.equal(snapshots.read('alice').tasks.length, 0);
  assert.equal(snapshots.read('alice').decisions.length, 0);
  setWorkNow(root.id, null);
});

test('200 tasks read with a constant number of prepared statements and computed live state', async () => {
  const root = await open('root');
  const steps = workTasks.addSteps('alice', root.id, ['Work']);
  workTasks.step('alice', root.id, steps[0].id, { state: 'working' }, 'turn');
  for (let n = 0; n < 200; n++) await open(`task-${n}`);
  const db = getDb(), prepare = db.prepare;
  let count = 0;
  db.prepare = sql => { count++; return prepare.call(db, sql); };
  try {
    const snapshot = snapshots.read('alice');
    assert.equal(snapshot.tasks.length, 202);
    assert.equal(snapshot.tasks.find(t => t.id === root.id)!.state, 'working');
    assert.ok(count <= 8, `prepared ${count} statements for one snapshot`);
  } finally { db.prepare = prepare; }
});

test('live facts come from the conversations tasks are worked in, not from every conversation', async () => {
  const own = await open('own'), idle = await open('idle'), talked = await open('talked');
  const [step] = workTasks.addSteps('alice', talked.id, ['Work']);
  workTasks.step('alice', talked.id, step.id, { state: 'working' }, 'main-turn');
  const active = (turn: string, node: string) => getDb().prepare(`INSERT INTO turns(turn_id,node_id,assistant_message_id,status,started_at,updated_at)
    VALUES(?,?,?,'active',1,1)`).run(turn, node, `a-${turn}`);
  active('own-turn', own.nodeId!);
  // A step worked by a turn of another conversation than its task's own.
  active('main-turn', 'builder-main');
  const state = new Map(createWorkSnapshots().read('alice').tasks.map(task => [task.id, task.state]));
  assert.deepEqual([own.id, idle.id, step.id].map(id => state.get(id)), ['working', 'waiting', 'working']);
  getDb().prepare(`INSERT INTO nodes(id,workspace_id,kind,title,status,minimized,spawned_by_agent,created_at) VALUES('chat','ws','chat','Chat','idle',0,0,1)`).run();
  active('chat-turn', 'chat');
  assert.deepEqual([...workLiveFacts.activeTurns('alice')].sort(), ['main-turn', 'own-turn']);
  assert.equal(workLiveFacts.busyNodes('bob').size, 0);
});

test('what a task made names its conversation, and the file of an Artifact', async () => {
  const task = await workTasks.open('alice', { botId: 'builder', title: 'Trip', detail: '', operationId: 'made' });
  const page = madeFile(task.nodeId!), saved = madeFile(task.nodeId!, 'plan.html');
  getDb().prepare(`INSERT INTO contexts(id,workspace_id,name,file_path,size,source,created_at,updated_at,type,origin_node_id,page_id)
    VALUES('c-plan','ws','Plan','plan.html',1,'agent',1,1,'file',?,?)`).run(task.nodeId, saved.id);
  const made = new Map(snapshots.read('alice').made.map(one => [one.id, one]));
  assert.deepEqual([page.id, saved.id].map(id => [made.get(id)!.nodeId, made.get(id)!.file]), [[task.nodeId, null], [task.nodeId, 'plan.html']]);
});
