import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { WORK_LIMITS, nodePermissionForTier, type WorkWord } from 'michi-shared';
import { chatHub } from '../src/agents/chatHub';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { taintedMichiToolGate, noteRuntimeToolApproval } from '../src/agents/taintedToolGate';
import { getDb } from '../src/services/db';
import { getNode, getWorkspace } from '../src/services/dbRepository';
import { workEdits } from '../src/services/bots/work/edits';
import { workTasks } from '../src/services/bots/work/tasks';
import { locatedWorkWord } from '../src/services/bots/work/words';
import { getPage, purgeWorkspacePages } from '../src/services/pages/repository';
import { botEvents } from '../src/services/bots/events';
import { botFixtures } from './helpers/botFixtures';
import { madeFile, readComment, sandboxFile } from './helpers/workEditFixtures';

botFixtures();
beforeEach(() => configureRuntimeDeps({ dataDir: process.env.MICHI_DATA_DIR!,
  historyStore: { getNode, getWorkspace, listMessages: () => [], getWorkspaceInstructions: () => null } } as never));
afterEach(__resetRuntimeDeps);
const change = (ids: { taskId: string; wordId: string }, old = 'old words', versions = ['new words', 'other words', 'third words']) =>
  workEdits.change('alice', ids.taskId, { wordId: ids.wordId, old, versions, names: versions });
const resolved = (pageId: string, noteId = 'note') => getPage(pageId, 'alice').blocks.some(block => block.id === noteId && block.type === 'markdown' && block.resolved);

test('a comment is delivered once even concurrently; another note reopens the same finished task', async () => {
  const task = await workTasks.open('alice', { botId: 'builder', title: 'Trip', detail: '', operationId: 'trip' });
  const page = madeFile(task.nodeId!);
  workTasks.close('alice', task.id, { outcome: 'done', by: 'user' });
  const [one, two] = await Promise.all([workEdits.comment('alice', page.id, 'note'), workEdits.comment('alice', page.id, 'note')]);
  assert.equal(one.taskId, task.id); assert.equal(two.taskId, task.id);
  assert.equal(workTasks.get('alice', task.id)!.words.length, 1);
  assert.equal(workTasks.get('alice', task.id)!.outcome, null);
  const word = workTasks.get('alice', task.id)!.words[0];
  assert.equal(word.text, 'Make this shorter'); assert.equal(word.on?.noteId, 'note');
  assert.match(locatedWorkWord('alice', word), /page.md.*quote "old words"/);
  workTasks.close('alice', task.id, { outcome: 'done', by: 'user' });
  await workEdits.comment('alice', page.id, 'other-note');
  assert.equal(workTasks.get('alice', task.id)!.words.length, 2);
  assert.equal(workTasks.get('alice', task.id)!.outcome, null);
});

test('a main-conversation page opens just one task for simultaneous comments and retries', async () => {
  const page = madeFile();
  const replies = await Promise.all([workEdits.comment('alice', page.id, 'note'), workEdits.comment('alice', page.id, 'note')]);
  assert.equal(replies[0].taskId, replies[1].taskId);
  assert.equal(workTasks.openOf('alice', 'builder').length, 1);
  assert.equal((await workEdits.comment('alice', page.id, 'note')).taskId, replies[0].taskId);
});

test('ownership, creator and saved-file page shape are checked before a comment or edit list', async () => {
  const page = madeFile();
  await assert.rejects(workEdits.comment('bob', page.id, 'note'), { code: 'not_found' });
  assert.throws(() => workEdits.of('bob', page.id), { code: 'not_found' });
  await assert.rejects(workEdits.comment('alice', page.id, 'missing'), { code: 'not_found' });
  getDb().prepare("UPDATE page_revisions SET source='{}' WHERE page_id=?").run(page.id);
  await assert.rejects(workEdits.comment('alice', page.id, 'note'), { code: 'not_found' });
});

test('versions preserve all other bytes; picking Before is exact and selecting the current version is a no-op', async () => {
  const { file } = sandboxFile(), before = fs.readFileSync(file), page = madeFile(), ids = await readComment(page.id);
  let frames = 0;
  const off = botEvents.subscribe('alice', () => frames++);
  try {
    const edit = change(ids);
    assert.equal(resolved(page.id), true); assert.equal(resolved(page.id, 'other-note'), false);
    assert.equal(getPage(page.id, 'alice').updatedBy, 'agent'); assert.equal(frames, 1);
    assert.equal(workEdits.of('alice', page.id).length, 1);
    assert.equal(workEdits.pick('alice', edit.id, 2).picked, 2);
    assert.match(fs.readFileSync(file, 'utf8'), /third words/);
    assert.equal(workEdits.pick('alice', edit.id, -1).picked, -1);
    assert.deepEqual(fs.readFileSync(file), before);
    const count = frames;
    workEdits.pick('alice', edit.id, -1); assert.equal(frames, count);
    assert.throws(() => workEdits.pick('bob', edit.id, 0), { code: 'not_found' });
    assert.throws(() => workEdits.pick('alice', edit.id, 3), { code: 'invalid' });
  } finally { off(); }
});

test('several versions carry a name each', async () => {
  const { file } = sandboxFile(), before = fs.readFileSync(file), page = madeFile(), ids = await readComment(page.id);
  const named = (names?: string[]) => workEdits.change('alice', ids.taskId, { wordId: ids.wordId, old: 'old words', versions: ['#eee', '#fff'], names });
  for (const names of [undefined, ['Warm grey'], ['Warm grey', ' ']]) assert.throws(() => named(names), { code: 'invalid' });
  assert.deepEqual(fs.readFileSync(file), before);
  named(['Warm grey', 'White']);
  assert.deepEqual(workEdits.of('alice', page.id).map(edit => edit.names), [['Warm grey', 'White']]);
});

test('a comment can change several places and deletion can be picked back', async () => {
  const { file } = sandboxFile(), before = fs.readFileSync(file), page = madeFile(), ids = await readComment(page.id);
  const first = change(ids, 'old words', ['']);
  const second = change(ids, 'before', ['BEFORE']);
  assert.equal(workEdits.of('alice', page.id).length, 2);
  workEdits.pick('alice', second.id, -1); workEdits.pick('alice', first.id, -1);
  assert.deepEqual(fs.readFileSync(file), before);
});

test('zero or several matches refuse without writing; changed or ambiguous versions conflict', async () => {
  const { file } = sandboxFile(), page = madeFile(), ids = await readComment(page.id);
  assert.throws(() => change(ids, 'missing'), /not found/);
  fs.writeFileSync(file, 'old words and old words');
  assert.throws(() => change(ids), /2 times/);
  assert.equal(workEdits.of('alice', page.id).length, 0); assert.equal(resolved(page.id), false);
  fs.writeFileSync(file, 'old words'); const edit = change(ids);
  for (const text of ['someone changed it', 'new words new words']) {
    fs.writeFileSync(file, text);
    assert.throws(() => workEdits.pick('alice', edit.id, -1), { code: 'conflict' });
    assert.equal(fs.readFileSync(file, 'utf8'), text);
  }
});

test('escaping paths and symlinks fail; contained symlinks follow the existing resolver', async () => {
  const { file, root } = sandboxFile(), page = madeFile(), ids = await readComment(page.id);
  const outside = path.join(path.dirname(root), 'outside.md'); fs.writeFileSync(outside, 'old words');
  fs.symlinkSync(outside, path.join(root, 'escape.md'));
  for (const unsafe of ['../outside.md', outside, 'escape.md']) {
    getDb().prepare('UPDATE pages SET blocks=json_set(blocks,\'$[0].path\',?) WHERE id=?').run(unsafe, page.id);
    assert.throws(() => change(ids), /inside its workspace/);
    assert.equal(fs.readFileSync(outside, 'utf8'), 'old words');
  }
  fs.symlinkSync(file, path.join(root, 'inside.md'));
  getDb().prepare('UPDATE pages SET blocks=json_set(blocks,\'$[0].path\',?) WHERE id=?').run('inside.md', page.id);
  change(ids); assert.match(fs.readFileSync(file, 'utf8'), /new words/);
});

test('file-swap failure rolls back the note, versions and broadcasts', async () => {
  const { file, root } = sandboxFile(), before = fs.readFileSync(file), page = madeFile(), ids = await readComment(page.id);
  const rename = fs.renameSync; let frames = 0;
  const off = botEvents.subscribe('alice', () => frames++);
  fs.renameSync = () => { throw new Error('write failed'); };
  try { assert.throws(() => change(ids), /write failed/); }
  finally { fs.renameSync = rename; off(); }
  assert.deepEqual(fs.readFileSync(file), before); assert.equal(resolved(page.id), false);
  assert.equal(workEdits.of('alice', page.id).length, 0); assert.equal(frames, 0);
  assert.deepEqual(fs.readdirSync(root), ['page.md']);
});

test('a database commit failure restores the original file and rolls back the note', async () => {
  const { file } = sandboxFile(), before = fs.readFileSync(file), page = madeFile(), ids = await readComment(page.id);
  const db = getDb(), exec = db.exec;
  db.exec = sql => { if (sql === 'COMMIT') throw new Error('commit failed'); return exec.call(db, sql); };
  try { assert.throws(() => change(ids), /commit failed/); }
  finally { db.exec = exec; }
  assert.deepEqual(fs.readFileSync(file), before); assert.equal(resolved(page.id), false);
  assert.equal(workEdits.of('alice', page.id).length, 0);
});

test('a comment that was only answered stays open for the person; the answer goes to the question, not the last thing said', async () => {
  const page = madeFile('builder-main', 'page.md', 'Is this still right?'), ids = await readComment(page.id);
  await workEdits.comment('alice', page.id, 'other-note');
  const other = workTasks.get('alice', ids.taskId)!.words.at(-1)!;
  workTasks.read('alice', ids.taskId, [other.id], ids.turnId);
  workTasks.reply('alice', ids.taskId, ids.turnId, 'Yes, it is.');
  assert.deepEqual(workTasks.get('alice', ids.taskId)!.words.map(word => word.reply), ['Yes, it is.', undefined]);
  workTasks.close('alice', ids.taskId, { outcome: 'done', by: 'user' });
  assert.equal(resolved(page.id), false); assert.equal(resolved(page.id, 'other-note'), true);
});

test('done resolves only read comments; failed and unread comments stay open', async () => {
  const page = madeFile(), ids = await readComment(page.id);
  await workEdits.comment('alice', page.id, 'other-note');
  workTasks.close('alice', ids.taskId, { outcome: 'failed', by: 'user' }); assert.equal(resolved(page.id), false);
  workTasks.reopen('alice', ids.taskId);
  workTasks.close('alice', ids.taskId, { outcome: 'done', by: 'user' });
  assert.equal(resolved(page.id), true); assert.equal(resolved(page.id, 'other-note'), false);
});

test('reads and writes expire seven-day versions without changing the file; workspace purge cascades', async () => {
  const { file } = sandboxFile(), page = madeFile(), ids = await readComment(page.id), edit = change(ids);
  getDb().prepare('UPDATE work_edits SET created_at=? WHERE id=?').run(Date.now() - WORK_LIMITS.editWindowMs, edit.id);
  assert.deepEqual(workEdits.of('alice', page.id), []); assert.match(fs.readFileSync(file, 'utf8'), /new words/);
  const fresh = change(ids, 'new words', ['newer words']);
  getDb().prepare('UPDATE work_edits SET created_at=1 WHERE id=?').run(fresh.id);
  assert.throws(() => workEdits.pick('alice', fresh.id, -1), { code: 'not_found' });
  change(ids, 'newer words', ['last words']); purgeWorkspacePages('ws', 'alice');
  assert.equal((getDb().prepare('SELECT COUNT(*) AS n FROM work_edits').get() as { n: number }).n, 0);
});

test('location text includes HTML selectors, whole pages and the comment id', () => {
  const page = madeFile();
  const word: WorkWord = { id: 'word', at: 1, by: 'user', turnId: null, text: 'Change this',
    on: { pageId: page.id, noteId: 'note', title: page.title, anchor: { kind: 'element', selector: '#heading', text: 'Title', tag: 'h1', x: 0, y: 0 } } };
  assert.match(locatedWorkWord('alice', word), /Comment word.*#heading.*Title/);
  assert.match(locatedWorkWord('alice', { ...word, on: { ...word.on!, anchor: null } }), /whole page/);
});

test('the MCP dispatch asks for edit_place in Ask and Approve for me, including runtimes without native MCP prompts', async () => {
  const page = madeFile(), ids = await readComment(page.id), nodeId = workTasks.get('alice', ids.taskId)!.nodeId!;
  for (const tier of ['ask', 'approve_for_me', 'trust', 'yolo'] as const) {
    const { mode, approveForMe } = nodePermissionForTier(tier);
    getDb().prepare('UPDATE nodes SET permission_mode=?,permission_approve_for_me=? WHERE id=?').run(mode, +approveForMe, nodeId);
    for (const name of ['edit_place', 'mcp____michi_internal____edit_place', '@michi/edit_place', 'mcp_michi_edit_place']) {
      assert.equal(taintedMichiToolGate(nodeId, name).kind, mode === 'ask' ? 'ask' : 'run', `${tier} ${name}`);
    }
  }
  getDb().prepare("UPDATE nodes SET permission_mode='ask' WHERE id=?").run(nodeId);
  noteRuntimeToolApproval(nodeId, 'mcp____michi_internal____edit_place');
  assert.equal(taintedMichiToolGate(nodeId, 'edit_place').kind, 'run', 'the native prompt is not asked twice');
  assert.equal(taintedMichiToolGate(nodeId, 'edit_place').kind, 'ask', 'one approval covers one edit');
});

test('a question folded into the active turn carries its location but displays only the original words', async () => {
  const task = await workTasks.open('alice', { botId: 'builder', title: 'Trip', detail: '', operationId: 'fold' });
  const page = madeFile(task.nodeId!, 'page.md', 'How far are you?');
  const active = chatHub.activeTurnIdForNode, steer = chatHub.steer;
  let prompt = '', display = '';
  chatHub.activeTurnIdForNode = () => 'fold-turn';
  chatHub.steer = async (_node, text, options) => { prompt = text; display = options?.displayText ?? ''; return { accepted: true }; };
  try {
    const result = await workEdits.comment('alice', page.id, 'note');
    assert.equal(result.how, 'folded_in');
    assert.match(prompt, /Comment word-.*page.md.*old words/);
    assert.match(prompt, /Use edit_place/);
    assert.equal(display, 'How far are you?');
    assert.equal(workTasks.get('alice', task.id)!.words[0].turnId, 'fold-turn');
  } finally { chatHub.activeTurnIdForNode = active; chatHub.steer = steer; }
});

test('HTML accepts text edits; images accept comments but cannot get text versions', async () => {
  const { root } = sandboxFile();
  fs.writeFileSync(path.join(root, 'page.html'), '<h1>old words</h1>');
  const html = madeFile('builder-main', 'page.html'), htmlIds = await readComment(html.id);
  change(htmlIds);
  assert.equal(fs.readFileSync(path.join(root, 'page.html'), 'utf8'), '<h1>new words</h1>');
  const image = madeFile('builder-main', 'photo.png'), imageIds = await readComment(image.id);
  assert.throws(() => change(imageIds), /Images have comments/);
  assert.equal(resolved(image.id), false);
});
