import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/core/descriptors';
import { nodePermissionForTier, type BotProfileInput } from 'michi-shared';
import type { AgentRuntime, AgentSession } from '../src/agents/types';
import { registerRuntime, unregisterRuntime } from '../src/agents/registry';
import { closeDb, getDb, getDbPath, initDb, runInTransaction } from '../src/services/db';
import { getNode, saveNode, saveWorkspace } from '../src/services/dbRepository';
import { workCaller } from '../src/services/bots/work/caller';
import { archiveProfile, createProfile, readyBots, updateProfile } from '../src/services/bots/work/profiles';
import { workSnapshots } from '../src/services/bots/work/snapshot';
import { workTasks } from '../src/services/bots/work/tasks';
import { botEvents, encodeBotsChangedEvent } from '../src/services/bots/events';
import { ensureDurableGraphNode } from '../src/services/graphCommands';
import { dbWorker, initDbWorker, shutdownDbWorker } from '../src/services/dbWorkerClient';
import { insertChildThreadNode } from '../src/services/childThreadSession';
import { applyPendingChatModel, hasPendingChatModel, queueChatModelChange } from '../src/services/chatModelChange';
import { writeNodePermissionMode } from '../src/services/chatPermissions';
import { updateAgentConfig } from '../src/services/agentConfig';
import { ChatManager } from '../src/services/chatManager';

let dir: string;
const originalCloud = process.env.MICHI_CLOUD;
const originalDir = process.env.MICHI_DATA_DIR;
const botInput = (): BotProfileInput => ({
  name: 'Builder', charter: 'Build things', homeWorkspaceId: 'ws',
  runtime: { runtimeId: 'bots-test', modelId: 'small', reasoning: 'low' }, permissionTier: 'approve_for_me',
});
const profiles = (owner: string) => workSnapshots.read(owner).bots;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-bots-'));
  process.env.MICHI_DATA_DIR = dir;
  process.env.MICHI_CLOUD = '1';
  closeDb(); initDb();
  saveWorkspace({ id: 'ws', name: 'Workspace', owner_user_id: 'alice', created_at: 1, updated_at: 1 });
  saveWorkspace({ id: 'other', name: 'Other', owner_user_id: 'alice', created_at: 0, updated_at: 0 });
  saveWorkspace({ id: 'foreign', name: 'Foreign', owner_user_id: 'bob', created_at: 1, updated_at: 1 });
  registerRuntime({
    id: 'bots-test', label: 'Bots test', descriptor: UNKNOWN_RUNTIME_DESCRIPTOR,
    capabilities: { models: true, providerModels: false, reasoning: true, supportedReasoningLevels: ['low', 'high'] },
    listModels: async () => ['small', 'large'].map(id => ({ id, label: id, supportedReasoningLevels: ['low', 'high'] })),
  } as unknown as AgentRuntime);
  updateAgentConfig({ runtime: 'bots-test', modelByRuntime: { 'bots-test': 'small' } }, 'alice');
});
afterEach(async () => {
  await shutdownDbWorker();
  unregisterRuntime('bots-test');
  closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
  if (originalCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = originalCloud;
  if (originalDir === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = originalDir;
});

test('creates one owned conversation, keeps names free of doubles, and archives without deleting it', async () => {
  const events: string[] = [], foreignEvents: string[] = [];
  const off = botEvents.subscribe('alice', e => { if (e.change === 'bot') events.push(e.botId); });
  const offBob = botEvents.subscribe('bob', e => foreignEvents.push(e.botId));
  try {
    const bot = await createProfile('alice', botInput());
    const node = getNode(bot.nodeId)!;
    assert.equal(node.bot_id, bot.id);
    assert.equal(node.parent_node_id, null);
    assert.equal(node.runtime_id, 'bots-test');
    assert.equal(node.model_id, 'small');
    assert.equal(node.reasoning, 'low');
    assert.equal(node.permission_mode, 'ask');
    assert.equal(node.permission_approve_for_me, 1);
    assert.deepEqual(events, [bot.id]);
    assert.deepEqual(foreignEvents, []);
    await assert.rejects(createProfile('alice', { ...botInput(), name: ' ＢＵＩＬＤＥＲ ' }), { code: 'conflict' });
    const both = await Promise.allSettled([createProfile('alice', { name: 'Twin' }), createProfile('alice', { name: 'twin' })]);
    assert.deepEqual(both.map(made => made.status).sort(), ['fulfilled', 'rejected'], 'two at once');
    assert.equal((getDb().prepare('SELECT COUNT(*) AS n FROM nodes WHERE bot_id=?').get(bot.id) as { n: number }).n, 1);
    assert.throws(() => updateProfile('alice', bot.id, { expectRevision: 9, charter: 'stale' }), { code: 'conflict' });
    assert.throws(() => updateProfile('bob', bot.id, { expectRevision: 1, charter: 'mine' }), { code: 'not_found' });
    const updated = updateProfile('alice', bot.id, { expectRevision: 1, runtime: { ...bot.runtime, modelId: 'large' }, permissionTier: 'trust' });
    assert.equal(updated.revision, 2);
    assert.equal(getNode(node.id)?.model_id, 'small');
    assert.equal(JSON.parse(getNode(node.id)!.pending_model_change!).modelId, 'large');
    assert.equal(getNode(node.id)?.permission_mode, 'trust');
    assert.throws(() => archiveProfile('bob', bot.id, true), { code: 'not_found' });
    archiveProfile('alice', bot.id, true);
    assert.deepEqual(profiles('alice').map(one => one.name.toLowerCase()), ['twin']);
    assert.ok(getNode(node.id));
    assert.equal((await createProfile('alice', botInput())).name, 'Builder');
    assert.throws(() => archiveProfile('alice', bot.id, false), { code: 'conflict' }, 'its name is taken meanwhile');
  } finally { off(); offBob(); }
});

test('refuses what it cannot keep, without partial writes', async () => {
  for (const patch of [
    { name: ' ' }, { name: '😀'.repeat(41) }, { name: 7 }, { charter: 'x'.repeat(2001) }, { permissionTier: 'admin' },
    { homeWorkspaceId: 'foreign' }, { homeWorkspaceId: 'absent' }, { scope: 'ws' }, { scope: [{ workspaceId: 'foreign' }] },
    { runtime: { runtimeId: 'bots-test', modelId: '' } }, { runtime: { runtimeId: 'absent', modelId: 'small' } },
    { runtime: { runtimeId: 'bots-test', modelId: 'small', reasoning: 'invalid' } },
  ]) await assert.rejects(createProfile('alice', { ...botInput(), ...patch } as BotProfileInput), { name: 'BotError' }, JSON.stringify(patch));
  assert.equal(profiles('alice').length, 0);
  getDb().prepare('UPDATE workspaces SET archived_at=2 WHERE id=?').run('ws');
  await assert.rejects(createProfile('alice', botInput()), { code: 'not_found' });
});

test('the built-in Bot is made once, under concurrent first reads, and keeps its name and face', async () => {
  await Promise.all([readyBots('alice'), readyBots('alice')]);
  const [michi, ...more] = profiles('alice');
  assert.deepEqual(more, []);
  assert.equal(michi.name, 'Michi');
  assert.equal(michi.builtin, true);
  assert.equal(michi.permissionTier, 'trust');
  assert.equal(getNode(michi.nodeId)?.permission_mode, nodePermissionForTier('trust').mode);
  assert.throws(() => archiveProfile('alice', michi.id, true), { code: 'forbidden' });
  for (const patch of [{ name: 'Other' }, { seed: 'x' }, { hue: 2 }]) {
    assert.throws(() => updateProfile('alice', michi.id, { expectRevision: 1, ...patch }), { code: 'forbidden' });
  }
  assert.equal(updateProfile('alice', michi.id, { expectRevision: 1, charter: 'Everything' }).charter, 'Everything');
});

test('no model for the built-in Bot leaves the others readable; a Bot whose conversation is gone gets a new one', async () => {
  const bot = await createProfile('alice', { ...botInput(), homeWorkspaceId: 'other' });
  getDb().prepare('DELETE FROM nodes WHERE id=?').run(bot.nodeId);
  assert.equal(profiles('alice')[0].nodeId, '');
  getDb().prepare("UPDATE workspaces SET updated_at=? WHERE id='ws'").run(Date.now() + 60_000);
  updateAgentConfig({ runtime: 'absent', modelByRuntime: {} }, 'alice');
  await readyBots('alice');
  const [again, ...more] = profiles('alice');
  assert.deepEqual(more, []);
  assert.notEqual(again.nodeId, '');
  assert.equal(getNode(again.nodeId)?.bot_id, bot.id);
  assert.equal(getNode(again.nodeId)?.workspace_id, 'other', 'at home, not where the person was last');
  assert.equal(again.homeWorkspaceId, 'other');
  getDb().prepare("DELETE FROM nodes WHERE id=?").run(again.nodeId);
  getDb().prepare("UPDATE workspaces SET archived_at=2 WHERE id='other'").run();
  await readyBots('alice');
  assert.equal(profiles('alice')[0].homeWorkspaceId, 'ws', 'a home that is gone is not reopened');
});

test('both graph writers and agent child threads inherit Bot ownership; snapshots cannot change it', async () => {
  const bot = await createProfile('alice', botInput());
  const parent = getNode(bot.nodeId)!;
  const input = (id: string) => ({
    workspace: { id: 'ws', name: 'Workspace', createdAt: 1, activeTreeId: parent.tree_id },
    node: { id, treeId: parent.tree_id, parentNodeId: parent.id, kind: 'chat', createdAt: 2 },
    edges: [], ownerUserId: 'alice',
  });
  ensureDurableGraphNode(input('child'));
  await initDbWorker(getDbPath());
  await dbWorker.ensureDurableGraphNode(input('worker'));
  insertChildThreadNode({ parent, childNodeId: 'agent-child', title: 'Branch', createdAt: 3 });
  for (const id of ['child', 'worker', 'agent-child']) {
    assert.equal(getNode(id)?.bot_id, bot.id);
    assert.equal(getNode(id)?.model_id, 'small');
    const row = getNode(id)!;
    saveNode({ id, workspace_id: row.workspace_id, tree_id: row.tree_id, parent_node_id: row.parent_node_id, kind: row.kind,
      status: row.status, minimized: 0, spawned_by_agent: row.spawned_by_agent, created_at: row.created_at,
      bot_id: null, model_id: 'forged', reasoning: 'high' }, 'alice');
    assert.equal(getNode(id)?.bot_id, bot.id);
    assert.equal(getNode(id)?.model_id, 'small');
    assert.equal(workCaller(id, 'alice')?.role, 'branch');
    assert.equal(workCaller(id, 'bob'), null);
  }
  saveNode({ id: 'ordinary', workspace_id: 'ws', kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 4, bot_id: bot.id });
  assert.equal(getNode('ordinary')?.bot_id, null);
  assert.equal(workCaller('ordinary', 'alice'), null);
  assert.equal(workCaller(parent.id, 'alice')?.role, 'main');
});

test('chat settings writers refuse Bot model and permission edits, ordinary chats still work', async () => {
  const bot = await createProfile('alice', botInput());
  assert.throws(() => writeNodePermissionMode(bot.nodeId, 'yolo', 'alice'), /Change it in Bot settings/);
  await assert.rejects(queueChatModelChange(getNode(bot.nodeId)!, { modelId: 'large' }, 'user', 'alice'), /Change it in Bot settings/);
  saveNode({ id: 'ordinary', workspace_id: 'ws', kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 4 });
  writeNodePermissionMode('ordinary', 'yolo', 'alice');
  assert.equal(getNode('ordinary')?.permission_mode, 'yolo');
  getDb().prepare("UPDATE nodes SET runtime_id='bots-test', model_id='small' WHERE id='ordinary'").run();
  assert.equal((await queueChatModelChange(getNode('ordinary')!, { modelId: 'large' }, 'user', 'alice')).modelId, 'large');
});

test('Bot feed encoding is one SSE frame', () => {
  assert.equal(encodeBotsChangedEvent({ change: 'bot', botId: 'b', workspaceId: 'w', at: 42 }),
    'event: bots_changed\ndata: {"change":"bot","botId":"b","workspaceId":"w","at":42}\n\n');
});

test('a rolled-back settings transaction publishes no invalidation and leaves the profile unchanged', async () => {
  const bot = await createProfile('alice', botInput());
  const events: string[] = [];
  const off = botEvents.subscribe('alice', event => events.push(event.botId));
  try {
    assert.throws(() => runInTransaction(() => {
      updateProfile('alice', bot.id, { expectRevision: 1, name: 'Rolled back', runtime: { ...bot.runtime, modelId: 'large' } });
      throw new Error('abort');
    }), /abort/);
    assert.equal(profiles('alice')[0].name, 'Builder');
    assert.equal(profiles('alice')[0].revision, 1);
    assert.equal(getNode(bot.nodeId)?.pending_model_change, null);
    assert.deepEqual(events, []);
  } finally { off(); }
});

test('a Bot pending profile crosses runtime/provider only at the next turn, and restores on failure', async () => {
  const bot = await createProfile('alice', botInput());
  registerRuntime({ id: 'bots-next' } as AgentRuntime);
  try {
    updateProfile('alice', bot.id, { expectRevision: 1,
      runtime: { runtimeId: 'bots-next', providerId: 'provider', modelId: 'other', reasoning: 'high' } });
    assert.equal(getNode(bot.nodeId)?.runtime_id, 'bots-test');
    assert.equal(hasPendingChatModel(bot.nodeId), true);
    const session = { id: bot.nodeId, runtimeId: 'bots-test' } as AgentSession;
    const replacement = { id: bot.nodeId, runtimeId: 'bots-next' } as AgentSession;
    let selection: unknown;
    const result = await applyPendingChatModel(bot.nodeId, session, 'alice', async (_id, profile) => {
      selection = profile; return replacement;
    });
    assert.equal(result.session, replacement);
    assert.deepEqual(selection, { runtimeId: 'bots-next', providerId: 'provider', modelId: 'other', reasoning: 'high', source: 'user' });
    assert.equal(hasPendingChatModel(bot.nodeId), false);
    updateProfile('alice', bot.id, { expectRevision: 2,
      runtime: { runtimeId: 'bots-next', providerId: 'provider', modelId: 'other', reasoning: 'high' } });
    let calls = 0;
    const recovered = await applyPendingChatModel(bot.nodeId, session, 'alice', async (_id, profile) => {
      if (++calls === 1) throw new Error('unavailable');
      assert.equal(profile.runtimeId, 'bots-test');
      return session;
    });
    assert.equal(recovered.session, session);
    assert.equal(recovered.warning?.code, 'model_change_failed');
    assert.equal(hasPendingChatModel(bot.nodeId), false);
    await assert.rejects(new ChatManager(undefined).resolvePrimaryAgentBinding({
      ownerUserId: 'alice', workspaceId: 'ws', nodeId: bot.nodeId, definitionId: 'anything',
    }), /Change it in Bot settings/);
  } finally { unregisterRuntime('bots-next'); }
});

test('opening a Bot session brings a drifted permission back to its tier without the chat writer', async () => {
  const bot = await createProfile('alice', botInput());
  getDb().prepare("UPDATE nodes SET permission_mode='yolo', permission_approve_for_me=0 WHERE id=?").run(bot.nodeId);
  const binding = await new ChatManager(undefined).resolvePrimaryAgentBinding({ ownerUserId: 'alice', workspaceId: 'ws', nodeId: bot.nodeId });
  assert.equal(binding?.definitionRevision, bot.revision);
  assert.equal(getNode(bot.nodeId)?.permission_mode, 'ask');
  assert.equal(getNode(bot.nodeId)?.permission_approve_for_me, 1);
});

test('new settings reach every conversation of the Bot; an open task takes them when it ends', async () => {
  const bot = await createProfile('alice', botInput());
  insertChildThreadNode({ parent: getNode(bot.nodeId)!, childNodeId: 'bot-branch', title: 'Branch', createdAt: 3 });
  saveNode({ id: 'ordinary', workspace_id: 'ws', kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 4 });
  const open = (operationId: string) => workTasks.open('alice', { botId: bot.id, title: operationId, detail: '', from: null, operationId });
  const done = await open('done'), going = await open('going');
  workTasks.close('alice', done.id, { outcome: 'done', by: 'user' });
  const before = getNode(going.nodeId!)!;
  updateProfile('alice', bot.id, { expectRevision: 1, runtime: { ...bot.runtime, modelId: 'large' }, permissionTier: 'yolo' });
  const follows = (id: string) => {
    assert.equal(getNode(id)?.permission_mode, 'yolo', id);
    assert.equal(JSON.parse(getNode(id)!.pending_model_change!).modelId, 'large', id);
  };
  for (const id of [bot.nodeId, 'bot-branch', done.nodeId!]) follows(id);
  assert.deepEqual(getNode(going.nodeId!), before, 'open work finishes on what it started with');
  workTasks.close('alice', going.id, { outcome: 'done', by: 'user' });
  follows(going.nodeId!);
  assert.equal(getNode('ordinary')?.pending_model_change ?? null, null);
  assert.notEqual(getNode('ordinary')?.permission_mode, 'yolo');
});
