import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WORK_TOOL, type WorkTalk } from 'michi-shared';
import { workWorld } from './helpers/workWorld';
import { runPageTool } from '../src/agents/pageTools';
import { getDb } from '../src/services/db';
import { saveContext, saveNode } from '../src/services/dbRepository';
import { conversationPlace } from '../src/services/bots/work/caller';
import { workSpeech } from '../src/services/bots/work/speech';
import { workSnapshots } from '../src/services/bots/work/snapshot';
import { workTasks } from '../src/services/bots/work/tasks';

const T = WORK_TOOL;
const world = workWorld();
const lines = (talk: WorkTalk[]) => talk.map(({ from, to, text }) => `${from} > ${to ?? 'all'}: ${text}`);

test('what Bots said over a task is read back in order; its own steps and what a person said are not talk', async () => {
  getDb().prepare("UPDATE bots SET default_workspace_id='ws' WHERE id='reviewer'").run();
  getDb().prepare("UPDATE nodes SET workspace_id='ws' WHERE id='reviewer-main'").run();
  let part = '';
  world.next('reviewer-main', () => 'Looks right');
  const task = await world.start({}, async turn => {
    await turn.tool(T.steps, { steps: [{ title: 'Build it' }] });
    await turn.tool(T.open, { title: 'Mine', detail: 'A part of my own' });
    part = (await turn.tool(T.open, { title: 'Check it', detail: 'Check the patch', bot: 'reviewer' })).taskId;
    world.next(workTasks.get('alice', part)!.nodeId!, other => other.tool(T.wait, { who: 'the build' }).then(() => {}));
    await turn.tool(T.say, { task: part, text: 'Phone only' });
    await turn.tool(T.askBot, { bot: 'reviewer', question: 'Is this patch correct?' });
  });
  await world.quiet();
  await workSpeech.say('alice', part, { text: 'Hurry', by: 'user' });
  await world.quiet();
  const { talk } = workSnapshots.tree('alice', part);
  assert.deepEqual(lines(talk), [
    'builder > reviewer: Check the patch', 'builder > reviewer: Phone only',
    'builder > reviewer: Is this patch correct?', 'reviewer > all: Looks right',
  ]);
  assert.ok(talk.every(line => line.taskId === task.id), 'all of it belongs to the whole task');
  assert.equal(new Set(talk.map(line => line.id)).size, talk.length);
  assert.deepEqual(workSnapshots.read('alice').talk, talk);
  await workTasks.open('alice', { botId: 'builder', title: 'Alone', detail: 'x', operationId: 'alone' });
  assert.equal(workSnapshots.read('alice').talk.length, talk.length);
  assert.deepEqual(workSnapshots.read('bob').talk, []);
});

test('a page is its maker’s: the Bot that wrote it first or saved it, not one that only edited it', async () => {
  saveNode({ id: 'person', workspace_id: 'ws', kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
  const page = async (nodeId: string, tool: 'create_page' | 'edit_page', args: Record<string, unknown>): Promise<string> => {
    let answer: { isError?: boolean; content: Array<{ text: string }> } | undefined;
    world.next(nodeId, turn => {
      const { id } = getDb().prepare('SELECT assistant_message_id AS id FROM turns WHERE turn_id=?').get(turn.turnId) as { id: string };
      answer = runPageTool(tool, { ownerUserId: 'alice', workspaceId: 'ws', nodeId, ownerKind: 'chat_node', getActivePageTurnAttribution: () => ({ turnId: turn.turnId, assistantId: id }) }, args) as typeof answer;
    });
    await world.type(nodeId, 'Write it down');
    assert.ok(!answer!.isError, answer!.content[0]!.text);
    return answer!.content[0]!.text;
  };
  await page('builder-main', 'create_page', { title: 'Trip' });
  await page('person', 'create_page', { title: 'Notes' });
  const idOf = (title: string) => (getDb().prepare('SELECT id FROM pages WHERE title=?').get(title) as { id: string }).id;
  const trip = idOf('Trip');
  await page('builder-main', 'edit_page', { pageId: idOf('Notes'), ops: [{ op: 'insert', after: null, block: { type: 'markdown', text: 'More' } }] });
  saveContext({ id: 'ctx-report', workspace_id: 'ws', name: 'Report', file_path: '.contexts/report.md', size: 3, source: 'agent', type: 'doc', url: null,
    kind: 'embedded', origin_node_id: 'builder-main', created_at: 1, updated_at: 2 }, 'alice');
  const made = () => workSnapshots.read('alice').made.map(page => [page.title, page.botId]).sort();
  assert.deepEqual(made(), [['Report', 'builder'], ['Trip', 'builder']]);
  assert.deepEqual(workSnapshots.read('bob').made, []);
  // One made in a task, or in a step of it, says which task; one made in the main chat has none.
  const whole = await workTasks.open('alice', { botId: 'builder', title: 'Whole', detail: '', operationId: 'whole' });
  const part = await workTasks.open('alice', { botId: 'reviewer', title: 'Part', detail: '', operationId: 'part', parentId: whole.id });
  const taskOf = (nodeId: string) => {
    getDb().prepare("UPDATE contexts SET origin_node_id=? WHERE id='ctx-report'").run(nodeId);
    return workSnapshots.read('alice').made.find(page => page.title === 'Report')!.task;
  };
  assert.equal(taskOf('builder-main'), undefined);
  assert.deepEqual([taskOf(whole.nodeId!), taskOf(part.nodeId!)], [{ id: whole.id, title: 'Whole' }, { id: whole.id, title: 'Whole' }]);
  taskOf('builder-main');
  getDb().prepare('UPDATE pages SET deleted_at=5 WHERE id=?').run(trip);
  assert.deepEqual(made(), [['Report', 'builder']], 'one in the trash is gone');
  getDb().prepare("UPDATE bots SET archived_at=5 WHERE id='builder'").run();
  assert.deepEqual(made(), []);
});

test('a conversation is shown where its work is: the Bot, the whole task and the step in it, or beside them', async () => {
  const open = (operationId: string, parentId?: string, botId = 'builder') => workTasks.open('alice', { botId, title: operationId, detail: '', operationId, ...(parentId ? { parentId } : {}) });
  const whole = await open('whole'), part = await open('part', whole.id, 'reviewer');
  const side = (id: string, parent: string | null) => getDb().prepare("INSERT INTO nodes(id,workspace_id,bot_id,parent_node_id,kind,title,created_at) SELECT ?,n.workspace_id,'builder',?,'chat','Side',1 FROM nodes n WHERE n.id=?")
    .run(id, parent, parent ?? 'builder-main');
  side('side-of-task', whole.nodeId); side('side-of-main', 'builder-main');
  const at = (nodeId: string) => conversationPlace(nodeId, 'alice');
  assert.deepEqual(at('builder-main'), { botId: 'builder', at: 'main', taskId: null, stepId: null });
  assert.deepEqual(at(whole.nodeId!), { botId: 'builder', at: 'task', taskId: whole.id, stepId: null });
  assert.deepEqual(at(part.nodeId!), { botId: 'reviewer', at: 'task', taskId: whole.id, stepId: part.id });
  assert.deepEqual(at('side-of-task'), { botId: 'builder', at: 'aside', taskId: whole.id, stepId: null });
  assert.deepEqual(at('side-of-main'), { botId: 'builder', at: 'aside', taskId: null, stepId: null });
  saveNode({ id: 'person', workspace_id: 'ws', kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
  assert.equal(at('person'), null);
  assert.equal(conversationPlace('builder-main', 'bob'), null);
  getDb().prepare("UPDATE bots SET archived_at=5 WHERE id='builder'").run();
  assert.equal(at('builder-main'), null);
});
