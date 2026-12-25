import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { BotConversationPlace, BotProfile, BotsSnapshot, WorkTaskDto } from 'michi-shared';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/core/descriptors';
import type { AgentRuntime, NewAgentSessionOptions } from '../src/agents/types';
import { registerRuntime, unregisterRuntime } from '../src/agents/registry';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { clearAllSessions } from '../src/agents/sessionRegistry';
import { updateAgentConfig } from '../src/services/agentConfig';
import { setupBotWorkRoutes } from '../src/routes/botWork';
import { setupMichiRoutes } from '../src/routes/michi';
import { setupPersistenceRoutes } from '../src/routes/persistence';
import { ChatManager } from '../src/services/chatManager';
import { getNode, getWorkspace, saveNode } from '../src/services/dbRepository';
import { workTasks } from '../src/services/bots/work/tasks';
import { getDb } from '../src/services/db';
import { madeFile, readComment, sandboxFile } from './helpers/workEditFixtures';
import { workEdits } from '../src/services/bots/work/edits';
import { workDecisions } from '../src/services/bots/work/decisions';
import { botFixtures } from './helpers/botFixtures';

botFixtures();
let server: Server, base: string, heard: unknown[], opened: NewAgentSessionOptions[];
beforeEach(async () => {
  heard = []; opened = [];
  registerRuntime({ id: 'work-routes', label: 'Routes', descriptor: UNKNOWN_RUNTIME_DESCRIPTOR, capabilities: { providerModels: false },
    listModels: async () => [{ id: 'small', label: 'Small' }],
    newSession: async (options: NewAgentSessionOptions) => {
      opened.push(options);
      return { id: options.sessionId!, runtimeId: 'work-routes', currentModelId: options.model, getHistory: () => [], getPendingAssistant: () => undefined, async *send() {}, async cancel() {} };
    } } as unknown as AgentRuntime);
  updateAgentConfig({ runtime: 'work-routes', modelByRuntime: { 'work-routes': 'small' } }, 'alice');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const id = req.header('x-user') ?? 'alice';
    if (id !== 'anonymous') req.user = { id } as NonNullable<typeof req.user>;
    next();
  });
  app.use('/api', setupBotWorkRoutes({ say: async (...said) => { heard.push(said); return { how: 'reading' }; } }));
  app.use('/api', setupPersistenceRoutes());
  app.use('/api', setupMichiRoutes(new ChatManager(undefined, '/tmp')));
  server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  unregisterRuntime('work-routes'); clearAllSessions(); __resetRuntimeDeps();
});
async function call<T>(method: string, url: string, body?: unknown, user = 'alice'): Promise<{ status: number; body: T & { error?: { code: string } } }> {
  const response = await fetch(base + url, { method, headers: { 'content-type': 'application/json', 'x-user': user },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, body: await response.json() as T & { error?: { code: string } } };
}
const open = (operationId = 'op', botId = 'builder') => workTasks.open('alice', { botId, title: 'Fix phone', detail: 'Make it work', from: null, operationId });

test('every route needs a signed-in person and answers only about their own Bots', async () => {
  const task = await open();
  const question = workDecisions.ask('alice', { botId: 'builder', nodeId: task.nodeId!, taskId: task.id, source: 'question', question: 'Which?' });
  const page = madeFile(task.nodeId!);
  getDb().prepare(`INSERT INTO work_edits(id,owner_user_id,task_id,page_id,note_id,before,versions,picked,lead,trail,created_at)
    VALUES('route-edit','alice',?,?,'note','old','["new"]',0,'','',?)`).run(task.id, page.id, Date.now());
  getDb().prepare(`INSERT INTO work_suggestions(id,owner_user_id,bot_id,workspace_id,task_id,title,why,detail,node_id,turn_id,until_at,created_at)
    VALUES('route-idea','alice','builder','ws',?,'Next','Why','All of it',?,'turn',?,1)`).run(task.id, task.nodeId, Date.now() + 60_000);
  const routes: Array<[string, string, unknown?]> = [
    ['POST', '/bots/builder/tasks', { text: 'Mine now' }], ['POST', '/bots/suggestions/route-idea/start', {}], ['POST', '/bots/suggestions/route-idea/dismiss', { dismissed: true }],
    ['POST', `/bots/made/${page.id}/comments`, { noteId: 'note' }],
    ['GET', `/bots/made/${page.id}/edits`], ['POST', '/bots/edits/route-edit/pick', { version: -1 }],
    ['GET', `/bots/work/${task.id}`], ['GET', '/bots/builder/routines'], ['GET', '/bots/builder/memory'],
    ['POST', `/bots/work/${task.id}/halt`, {}], ['POST', `/bots/work/${task.id}/resume`, {}], ['POST', `/bots/work/${task.id}/close`, { outcome: 'done' }],
    ['POST', '/bots/seen', { taskIds: [task.id] }], ['POST', '/bots/seen', { decisionIds: [question.id] }],
    ['POST', `/bots/decisions/${question.id}/answer`, { text: 'This' }],
    ['PATCH', '/bots/profiles/builder', { name: 'Mine now', expectRevision: 1 }], ['POST', '/bots/profiles/builder/archive', { archived: true }],
    ['PATCH', '/bots/builder/routines/job', { enabled: false }], ['POST', '/bots/builder/routines/job/run', {}],
  ];
  for (const [method, url, body] of routes) {
    assert.equal((await call(method, url, body, 'anonymous')).status, 401, `${method} ${url} anonymous`);
    assert.equal((await call(method, url, body, 'bob')).status, 404, `${method} ${url} as another person`);
  }
  assert.equal((await call('POST', `/bots/work/${task.id}/say`, { text: 'Hi' }, 'anonymous')).status, 401);
  assert.equal((await call('GET', '/bots/snapshot', undefined, 'anonymous')).status, 401);
  assert.equal((await call('GET', '/bots/conversations/builder-main', undefined, 'anonymous')).status, 401);
  assert.deepEqual((await call('GET', '/bots/conversations/builder-main', undefined, 'bob')).body, { place: null });
  assert.equal((await call<{ place: BotConversationPlace }>('GET', '/bots/conversations/builder-main')).body.place.at, 'main');
  assert.equal((await call('POST', '/bots/profiles', { name: 'New' }, 'anonymous')).status, 401);
  assert.deepEqual((await call<BotsSnapshot>('GET', '/bots/snapshot', undefined, 'bob')).body.tasks, []);
  assert.equal(workTasks.get('alice', task.id)!.outcome, null);
  assert.equal(workDecisions.get('alice', question.id)!.status, 'open');
});

test('a task is spoken to, answered, stopped, continued and closed', async () => {
  const task = await open(), at = `/bots/work/${task.id}`;
  const question = workDecisions.ask('alice', { botId: 'builder', nodeId: task.nodeId!, taskId: task.id, source: 'question', question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] });
  assert.deepEqual((await call('POST', `${at}/say`, { text: 'The other one', decisionId: question.id })).body, { how: 'reading' });
  assert.deepEqual(heard, [['alice', task.id, { text: 'The other one', by: 'user', decisionId: question.id }]]);
  assert.equal((await call('POST', `${at}/say`, { text: '  ' })).status, 400);
  assert.equal((await call('POST', `/bots/decisions/${question.id}/answer`, { option: 1, text: 'B' })).status, 400);
  assert.equal((await call('POST', `/bots/decisions/${question.id}/answer`, { option: 5 })).status, 400);
  assert.equal((await call<{ decision: { answer: string } }>('POST', `/bots/decisions/${question.id}/answer`, { option: 1 })).body.decision.answer, 'B');
  assert.equal((await call<{ task: WorkTaskDto }>('POST', `${at}/halt`)).body.task.state, 'stopped');
  assert.equal((await call<{ task: WorkTaskDto }>('POST', `${at}/resume`)).body.task.haltedAt, null);
  assert.equal((await call('POST', `${at}/close`, { outcome: 'failed' })).status, 400);
  assert.equal((await call<{ task: WorkTaskDto }>('POST', `${at}/close`, { outcome: 'done' })).body.task.state, 'done');
});

test('a suggestion is refused, taken back and started; a typed task needs words', async () => {
  const task = await open();
  getDb().prepare(`INSERT INTO work_suggestions(id,owner_user_id,bot_id,workspace_id,task_id,title,why,detail,node_id,turn_id,until_at,created_at)
    VALUES('idea','alice','builder','ws',?,'Next','Why','All of it',?,'turn',?,1)`).run(task.id, task.nodeId, Date.now() + 60_000);
  workTasks.close('alice', task.id, { outcome: 'done', by: 'user' });
  const listed = async () => (await call<BotsSnapshot>('GET', '/bots/snapshot')).body.suggestions.map(one => one.id);
  const at = '/bots/suggestions/idea';
  assert.deepEqual(await listed(), ['idea']);
  assert.equal((await call('POST', `${at}/dismiss`, {})).status, 400);
  assert.equal((await call('POST', `${at}/dismiss`, { dismissed: true })).status, 200);
  assert.deepEqual(await listed(), []);
  assert.equal((await call('POST', `${at}/start`)).status, 409);
  await call('POST', `${at}/dismiss`, { dismissed: false });
  assert.equal((await call<{ task: WorkTaskDto }>('POST', `${at}/start`)).body.task.title, 'Next');
  assert.equal((await call('POST', '/bots/builder/tasks', { text: ' ' })).status, 400);
  const typed = await call<{ task: WorkTaskDto }>('POST', '/bots/builder/tasks', { text: 'Fix the door' });
  assert.equal(typed.status, 201); assert.equal(typed.body.task.title, 'Fix the door');
});

test('leaving a page takes the tint off its new words; reading it does not', async () => {
  const task = await open();
  workTasks.change('alice', task.id, { detail: 'Make it work on iPhone too' }, 'turn');
  const read = await call<{ tasks: WorkTaskDto[] }>('GET', `/bots/work/${task.id}`);
  assert.equal(read.body.tasks[0].detailWas, 'Make it work');
  assert.equal(workTasks.get('alice', task.id)!.detailWas, 'Make it work');
  await call('POST', '/bots/seen', { taskIds: [task.id] });
  assert.equal(workTasks.get('alice', task.id)!.detailWas, null);
});

test('a name is enough for a Bot, and its page changes one thing at a time', async () => {
  const made = await call<{ bot: BotProfile }>('POST', '/bots/profiles', { name: 'Travel' });
  assert.equal(made.status, 201);
  const { bot } = made.body;
  assert.equal(bot.runtime.modelId, 'small'); assert.ok(bot.nodeId); assert.ok(bot.homeWorkspaceId); assert.notEqual(bot.seed, bot.name);
  const url = `/bots/profiles/${bot.id}`;
  const scoped = await call<{ bot: BotProfile }>('PATCH', url, { scope: [{ workspaceId: 'other', path: 'trips' }], hue: 3, expectRevision: bot.revision });
  assert.deepEqual(scoped.body.bot.scope, [{ workspaceId: 'other', path: 'trips' }]);
  assert.equal(scoped.body.bot.hue, 3); assert.equal(scoped.body.bot.seed, bot.seed);
  assert.equal((await call('PATCH', url, { name: 'Trips', expectRevision: bot.revision })).status, 409);
  const next = scoped.body.bot.revision;
  assert.equal((await call('PATCH', url, { scope: [{ workspaceId: 'foreign' }], expectRevision: next })).status, 404);
  for (const bad of [{ hue: 9 }, { scope: [{ workspaceId: 'other', path: '../x' }] }, { owner: 'bob' }]) {
    assert.equal((await call('PATCH', url, { ...bad, expectRevision: next })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call<{ bot: BotProfile }>('PATCH', url, { name: 'Trips', expectRevision: next })).body.bot.name, 'Trips');
});

test('archiving a Bot stops its open tasks; taking it back continues all but the one its person had stopped', async () => {
  const going = await open('a'), stopped = await open('b');
  const halts: string[] = [], off = workTasks.onHalt((_owner, nodeId) => halts.push(nodeId));
  try {
    workTasks.halt('alice', stopped.id);
    await new Promise(resolve => setTimeout(resolve, 5));
    const archived = await call<{ bot: BotProfile }>('POST', '/bots/profiles/builder/archive', { archived: true });
    assert.ok(archived.body.bot.archivedAt);
    assert.ok(halts.includes(going.nodeId!));
    assert.ok(!(await call<BotsSnapshot>('GET', '/bots/snapshot')).body.bots.some(b => b.id === 'builder'));
    await call('POST', '/bots/profiles/builder/archive', { archived: false });
    assert.equal(workTasks.get('alice', going.id)!.haltedAt, null);
    assert.notEqual(workTasks.get('alice', stopped.id)!.haltedAt, null);
  } finally { off(); }
});

test('a Bot whose settings changed is spoken to on the new ones, whatever the window last knew', async () => {
  const { bot } = (await call<{ bot: BotProfile }>('POST', '/bots/profiles', { name: 'Travel', runtime: { runtimeId: 'work-routes', modelId: 'small' } })).body;
  assert.equal((await call('PATCH', `/bots/profiles/${bot.id}`, { permissionTier: 'ask', expectRevision: bot.revision })).status, 200);
  configureRuntimeDeps({ dataDir: '/tmp', historyStore: { getNode, getWorkspace, listMessages: () => [], getWorkspaceInstructions: () => null, getBranchHistory: () => undefined } } as unknown as Parameters<typeof configureRuntimeDeps>[0]);
  const stale = { workspaceId: getNode(bot.nodeId)!.workspace_id, runtimeId: 'work-routes', modelId: 'large', permissionMode: 'trust' };
  const session = await call('POST', `/nodes/${bot.nodeId}/ensure-session`, stale);
  assert.equal(session.status, 200, JSON.stringify(session.body));
  assert.deepEqual(opened.map(options => options.model), ['small']);
  assert.equal(getNode(bot.nodeId)!.permission_mode, 'ask');
});

test('all chat settings entry points return the Bot settings conflict while ordinary permissions remain editable', async () => {
  const { bot } = (await call<{ bot: BotProfile }>('POST', '/bots/profiles', { name: 'Travel', runtime: { runtimeId: 'work-routes', modelId: 'small' } })).body;
  for (const [url, method, body] of [
    [`/nodes/${bot.nodeId}/permissions`, 'PUT', { mode: 'yolo' }],
    [`/chats/${bot.nodeId}/set-model`, 'POST', { modelId: 'large' }],
    [`/chats/${bot.nodeId}/set-model`, 'POST', { modelId: 'large', defer: true }],
    [`/chats/${bot.nodeId}/set-mode`, 'POST', { modeId: 'other' }],
    [`/chats/${bot.nodeId}/execute-command`, 'POST', { command: 'model', args: { value: 'large' } }],
    [`/nodes/${bot.nodeId}/ensure-session`, 'POST', { modelId: 'large', manualModelSelection: true }],
    [`/chats/${bot.nodeId}/load`, 'POST', { model: 'large', manualModelSelection: true, cwd: '/tmp' }],
  ] as const) {
    const response = await call(method, url, body);
    assert.equal(response.status, 409, url);
    assert.deepEqual(response.body, { error: 'Change it in Bot settings', code: 'bot_settings' });
  }
  saveNode({ id: 'ordinary', workspace_id: 'ws', kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
  assert.equal((await call('PUT', '/nodes/ordinary/permissions', { mode: 'yolo' })).status, 200);
});

test('made-page routes take only stored notes and reject external paths and unknown versions', async () => {
  const { file } = sandboxFile(), page = madeFile();
  configureRuntimeDeps({ dataDir: process.env.MICHI_DATA_DIR!,
    historyStore: { getNode, getWorkspace, listMessages: () => [], getWorkspaceInstructions: () => null } } as never);
  const at = `/bots/made/${page.id}`;
  assert.equal((await call('POST', `${at}/comments`, { noteId: 'note', path: file })).status, 400);
  assert.equal((await call('POST', `${at}/comments`, { noteId: 'missing' })).status, 404);
  const ids = await readComment(page.id);
  assert.equal((await call<{ taskId: string }>('POST', `${at}/comments`, { noteId: 'note' })).body.taskId, ids.taskId);
  const edit = workEdits.change('alice', ids.taskId, { wordId: ids.wordId, old: 'old words', versions: ['new words'] });
  assert.equal((await call<{ edits: unknown[] }>('GET', `${at}/edits`)).body.edits.length, 1);
  assert.equal((await call('POST', `/bots/edits/${edit.id}/pick`, { version: 2 })).status, 400);
  assert.equal((await call('POST', `/bots/edits/${edit.id}/pick`, { version: -1 })).status, 200);
  workEdits.pick('alice', edit.id, 0);
  const fs = await import('node:fs'); fs.writeFileSync(file, 'changed by someone else');
  assert.equal((await call('POST', `/bots/edits/${edit.id}/pick`, { version: -1 })).status, 409);
  assert.equal(fs.readFileSync(file, 'utf8'), 'changed by someone else');
});
