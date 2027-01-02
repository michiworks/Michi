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
import { UI_ONLY_SERVER_PREFS } from 'michi-shared';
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
    assert.deepEqual(events, ['prefs', 'prefs']);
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
  } finally { getDb().prepare("UPDATE workspaces SET owner_user_id=NULL WHERE id='ws'").run(); if (previous === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = previous; }
});


test('new free prefs validate their own types and ranges and run the shared prefs effects', async () => {
  const { setPrefsWrittenHandler } = await import('../src/services/prefsApply');
  let applied = 0;
  setPrefsWrittenHandler(() => { applied += 1; });
  writePrefs({ terminalPalette: 'slate', followUpCount: 3, focusDim: 20 });
  for (const item of [change('terminalPalette', 'slate', 'bone'), change('followUpCount', '3', '2'), change('focusDim', '20', '35')]) {
    assert.equal((await update([item])).isError, undefined);
  }
  assert.equal(applied, 3);
  for (const item of [change('terminalPalette', 'bone', 'made-up'), change('followUpCount', '2', '4'), change('focusDim', '35', '101'), change('showSidebarTimestamps', 'false', 'yes')]) {
    const result = await update([item]);
    assert.equal(JSON.parse(result.content[0]!.text).changes[0].status, 'invalid');
  }
  setPrefsWrittenHandler(() => {});
});

test('one single-use card covers a batch, applies it, and rechecks values after the wait', async () => {
  const { setPrefsWrittenHandler } = await import('../src/services/prefsApply');
  let applied: unknown;
  setPrefsWrittenHandler(() => { applied = readPrefs()?.reviewAutoRead; });
  writePrefs({ reviewAutoRead: false, trashTTLDays: 30 });
  let cards = 0;
  const result = await chatSettingsTool('update_settings', caller, { changes: [
    change('reviewAutoRead', 'false', 'true'), change('trashTTLDays', '30', '7'),
  ] }, async (request) => {
    cards += 1;
    assert.deepEqual(request.lines, ['Read new CR revisions automatically: “false” → “true”', 'Trash retention in days: “30” → “7”']);
    return { approved: true };
  });
  assert.equal(result.isError, undefined);
  assert.equal(cards, 1);
  assert.equal(applied, true);
  const conflict = await chatSettingsTool('update_settings', caller, { changes: [change('trashTTLDays', '7', '90')] }, async () => {
    writePrefs({ trashTTLDays: 14 });
    return { approved: true };
  });
  assert.equal(JSON.parse(conflict.content[0]!.text).changes[0].status, 'conflict');
  assert.equal(readPrefs()?.trashTTLDays, 14);
  setPrefsWrittenHandler(() => {});
});

test('declined or unavailable cards write nothing, and UI-only prefs name Settings', async () => {
  writePrefs({ trashTTLDays: 30 });
  for (const reason of ['declined', 'unavailable'] as const) {
    const result = await chatSettingsTool('update_settings', caller, { changes: [change('trashTTLDays', '30', '7')] }, async () => ({ approved: false, reason }));
    assert.match(result.content[0]!.text, reason === 'unavailable' ? /APPROVAL_UNAVAILABLE/ : /declined/);
    assert.equal(readPrefs()?.trashTTLDays, 30);
  }
  for (const key of ['enableAgentRuns', 'workflowsNeedApproval', 'claudeCodeMode', 'enableBotMode']) {
    const result = await update([change(key, 'false', 'true')]);
    assert.equal(result.isError, true);
    assert.match(result.content[0]!.text, /Settings/);
  }
  // Your instructions have their own card tool; Settings, the phone and other machines still save them.
  const instructions = await update([change('userInstructions', '', 'Be brief.')]);
  assert.equal(instructions.isError, true);
  assert.match(instructions.content[0]!.text, /update_user_instructions/);
  const read = JSON.parse((await chatSettingsTool('read_settings', caller, { query: 'userInstructions' })).content[0]!.text);
  assert.deepEqual(read.settings.map((setting: { key: string; writable: boolean; tool?: string }) => [setting.key, setting.writable, setting.tool]),
    [['userInstructions', false, 'update_user_instructions']]);
  assert.equal(UI_ONLY_SERVER_PREFS.includes('userInstructions'), false);
});

test('memory settings use their existing services and preserve the conversation mode lock', async () => {
  const { getMemorySettings } = await import('../src/services/memory/memoryService');
  const { requestAgentOwnerOrNull } = await import('../src/services/agentOwner');
  const owner = requestAgentOwnerOrNull(undefined)!;
  const current = getMemorySettings(owner).mode;
  assert.equal((await update([change('memory.mode', current, 'off')])).isError, undefined);
  assert.equal(getMemorySettings(owner).mode, 'off');
  assert.equal((await update([change('memory.mode', 'off', 'explicit')])).isError, undefined);
  assert.equal(getMemorySettings(owner).mode, 'auto');
  const { getExtractionState } = await import('../src/services/memory/extractionRepository');
  const extraction = getExtractionState(owner).paused ? 'paused' : 'running';
  const other = extraction === 'paused' ? 'running' : 'paused';
  assert.equal((await update([change('memory.extraction', extraction, other)])).isError, undefined);
  assert.equal(getExtractionState(owner).paused, other === 'paused');
  assert.equal((await update([change('memory.extraction', other, extraction)])).isError, undefined);
  assert.equal(getExtractionState(owner).paused, extraction === 'paused');
  const result = await update([change('chat.memory', 'learn', 'off')]);
  assert.equal(result.isError, true);
  assert.match(result.content[0]!.text, /memory_mode_locked/);
});

test('outside content requires a card even for a free preference, and reads report approval', async () => {
  const { recordUntrustedSource } = await import('../src/services/turnTrust');
  writePrefs({ showSidebarTimestamps: true });
  recordUntrustedSource({ nodeId: caller.nodeId!, turnId: 'turn-settings' }, { tool: 'web_search', runtimeId: 'pi' });
  try {
    const read = await chatSettingsTool('read_settings', caller, { query: 'showSidebarTimestamps' });
    assert.equal(JSON.parse(read.content[0]!.text).settings[0].approval, 'card');
    const result = await chatSettingsTool('update_settings', caller, { changes: [change('showSidebarTimestamps', 'true', 'false')] }, async request => {
      assert.ok(request.lines.includes('Michi asks because this conversation read content from outside it.'));
      return { approved: false, reason: 'declined' };
    });
    assert.match(result.content[0]!.text, /declined/);
    assert.equal(readPrefs()?.showSidebarTimestamps, true);
  } finally { getDb().prepare('DELETE FROM turn_trust WHERE node_id=?').run(caller.nodeId); }
});
