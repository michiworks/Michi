import { isolatedConfigDir } from './isolatedConfigDir';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { initDb, closeDb, getDb } from '../src/services/db';
import { saveWorkspace, saveTree, saveNode } from '../src/services/dbRepository';
import { chatSettingsTool } from '../src/services/chatSettings';
import { getNotificationLevel } from '../src/services/attention/notificationLevel';
import { subscribeChatSettings } from '../src/services/chatSettingEvents';
import { readPrefs, writePrefs } from '../src/services/prefsConfig';
import { activeTurnRow } from './helpers/checkinNodes';
import { assistantTool, assistantToolsFor } from '../src/assistant/tools';
import { McpSlotRegistry, buildMcpServerForSlot } from '../src/services/mcpServer';
import { chatOwner } from './helpers/owners';
import { getRuntimeManager } from '../src/agents/sessionRegistry';
import { registerRuntime } from '../src/agents/registry';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/core/descriptors';
import { getAgentConfig, updateAgentConfig } from '../src/services/agentConfig';

const caller = { nodeId: 'node-settings', ownerUserId: null };
const change = (key: string, expected: string, value: string) => ({ key, expected, value });
const update = (changes: ReturnType<typeof change>[]) => chatSettingsTool('update_settings', caller, { changes });
before(() => {
  initDb();
  saveWorkspace({ id: 'ws', name: 'Settings', cwd: '/tmp', created_at: 1, updated_at: 1, settings: null });
  saveTree({ id: 'tree', workspace_id: 'ws', root_node_id: caller.nodeId, last_active_at: 1, created_at: 1 });
  saveNode({ id: caller.nodeId, workspace_id: 'ws', tree_id: 'tree', kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0,
    runtime_id: 'chat-runtime', model_id: 'chat-model', created_at: 1 });
  activeTurnRow(caller.nodeId, 'turn-settings', 'a-turn-settings');
});
after(() => closeDb());

test('ordinary MCP and Companion reads use the owned live settings; device values and secrets stay private', async () => {
  writeFileSync(join(isolatedConfigDir, 'config.json'), JSON.stringify({ providerApiKeys: { mock: 'secret-provider-key' },
    prefs: { userInstructions: 'secret-instructions', extraPrivateSetting: 'do-not-expose', messageFontSize: 14.5 } }));
  const slot = new McpSlotRegistry().create(caller.nodeId, '/tmp', null, { owner: chatOwner(caller.nodeId) }, { workspaceId: 'ws', nodeId: caller.nodeId });
  const tool = (buildMcpServerForSlot(slot) as any)._registeredTools.read_settings;
  const read = await tool.handler({}, {});
  assert.doesNotMatch(read.content[0].text, /secret-provider-key|secret-instructions|extraPrivateSetting|do-not-expose/);
  const settings = JSON.parse(read.content[0].text).settings as Array<{ key: string; value: unknown; source: string }>;
  assert.equal(settings.find(s => s.key === 'messageFontSize')?.value, 14.5);
  assert.equal(settings.find(s => s.key === 'chat.model')?.value, 'chat-model');
  assert.equal(settings.find(s => s.key === 'windowGlass')?.value, null);
  const companion = assistantTool('read_settings')!;
  const answer = await companion.execute({ ...caller, workspaceId: 'ws', approveThreadMessage: async () => ({ approved: false, reason: 'declined' }) }, { query: '正文字号' });
  assert.equal(JSON.parse(answer.content[0]!.text).settings[0].key, 'messageFontSize');
  assert.ok(!assistantToolsFor('checkin').some(t => t.name === 'update_settings'));
});

test('field-level conflicts preserve manual changes while other requested fields apply and notify windows', async () => {
  writePrefs({ messageFontSize: 16, notifications: 'all' });
  const events: string[] = [];
  const release = subscribeChatSettings(undefined, key => events.push(key));
  try {
    const result = await update([change('messageFontSize', '14.5', '18'), change('notifications', 'all', 'approval-only')]);
    assert.equal(result.isError, true);
    assert.deepEqual(JSON.parse(result.content[0]!.text).changes[0], { key: 'messageFontSize', status: 'conflict', current: 16 });
    assert.equal(readPrefs()?.messageFontSize, 16);
    assert.equal(getNotificationLevel(), 'approval-only');
    assert.equal(readPrefs()?.notifications, 'approval-only');
    assert.equal((await update([change('messageFontSize', '16', '18')])).isError, undefined);
    assert.deepEqual(events, ['notifications', 'messageFontSize']);
    assert.equal((await update([change('messageFontSize', '18', '80')])).isError, true);
    assert.equal(readPrefs()?.messageFontSize, 18);
    assert.equal((await update([change('permissionMode', 'ask', 'trust')])).isError, true);
  } finally { release(); }
});

test('the default runtime can change only in a user turn and leaves the existing conversation on its runtime', async () => {
  const id = 'settings-test-runtime';
  registerRuntime({ id, label: 'Settings test', descriptor: UNKNOWN_RUNTIME_DESCRIPTOR,
    capabilities: { modes: false, permissions: false, models: false, providerModels: false, reasoning: false, supportedReasoningLevels: [], apiKeys: false, warmSessions: false, saveContext: false, spawnBranches: false, nativeResume: false },
    async warm() {}, async releaseSession() {}, async shutdown() {}, async newSession() { throw new Error('unused'); } });
  try {
    updateAgentConfig({ runtime: '' });
    const previous = getAgentConfig().runtime;
    assert.equal((await update([change('runtime', previous, 'not-registered')])).isError, true);
    assert.equal((await update([change('runtime', previous, id)])).isError, undefined);
    assert.equal(getAgentConfig().runtime, id);
    assert.equal(getDb().prepare('SELECT runtime_id FROM nodes WHERE id=?').get(caller.nodeId)?.runtime_id, 'chat-runtime');
    getDb().prepare("UPDATE turns SET assistant_message_id='self-background' WHERE turn_id='turn-settings'").run();
    assert.equal((await update([change('notifications', 'approval-only', 'off')])).isError, true);
    getDb().prepare("UPDATE turns SET assistant_message_id='a-turn-settings' WHERE turn_id='turn-settings'").run();
  } finally { getRuntimeManager().unregister(id); }
});

test('hosted reads and updates cannot cross owners or expose installation-wide preferences', async () => {
  const previous = process.env.MICHI_CLOUD;
  process.env.MICHI_CLOUD = '1';
  try {
    getDb().prepare("UPDATE workspaces SET owner_user_id='alice' WHERE id='ws'").run();
    for (const ownerUserId of [null, 'bob']) assert.equal((await chatSettingsTool('read_settings', { ...caller, ownerUserId }, {})).isError, true);
    const alice = { ...caller, ownerUserId: 'alice' };
    const read = await chatSettingsTool('read_settings', alice, {});
    assert.doesNotMatch(read.content[0]!.text, /messageFontSize|userInstructions/);
    assert.equal((await chatSettingsTool('update_settings', alice, { changes: [change('messageFontSize', '18', '15')] })).isError, true);
  } finally { if (previous === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = previous; }
});
