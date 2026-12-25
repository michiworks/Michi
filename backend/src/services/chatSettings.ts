import {
  AGENT_WRITABLE_SETTINGS, AGENT_SETTING_TIERS, SERVER_PREF_AGENT, CHAT_NOTIFICATION_LEVELS, CLAUDE_SUBAGENT_EFFORTS, DICTATION_LANGUAGES, MESSAGE_TEXT_SIZES,
  SERVER_PREF_DEFAULTS, SERVER_PREF_KEYS, isChatNotificationLevel, isMessageTextSize, isReasoningLevel,
  isCheckinNodeId, isKeybindingOverrides, isMemoryMode, isConversationMemoryMode, MEMORY_MODES, CONVERSATION_MEMORY_MODES,
  type AgentSettingKey, type ServerPrefKey } from 'michi-shared';
import { getRuntime, listRuntimes } from '../agents/registry';
import { getAgentConfig, resolveRuntimeProfile } from './agentConfig';
import { applyAgentOptions } from './agentOptions';
import { requestAgentOwnerOrNull } from './agentOwner';
import { getNotificationLevel } from './attention/notificationLevel';
import { notifyChatSettingChanged } from './chatSettingEvents';
import { readChatPermissionSettings } from './chatPermissions';
import { getNode } from './repository/nodes';
import { applyChatModelChange, pendingChatModel, chatModelSelection } from './chatModelChange';
import { getNodeSessionBinding } from './repository/ownership';
import { readSettingsPrefs } from './prefsConfig';
import { saveServerPrefs } from './prefsApply';
import { readOutsideContent, OUTSIDE_CONTENT_LINE, activeTurnTrust } from './turnTrust';
import { getMemorySettings, setMemorySettings, getConversationMemoryMode, chooseConversationMemoryMode } from './memory/memoryService';
import { getExtractionState } from './memory/extractionRepository';
import { setMemoryExtractionPaused } from './memory/extractionService';
import { isAssistantNode } from '../assistant/identity';
import { askUserApprover, type HostApprover } from '../agents/hostApproval';
import { declinedApprovalNext } from '../agents/singleUseApproval';
import { userSentRunningTurn } from './turnGuard';
import { codedErrorResult, jsonResult, type McpTextResult } from '../agents/tools/types';

type SettingInfo = { page: string; name: string; keywords?: string; options?: readonly unknown[]; applies?: string };
const appearance = (name: string, options?: readonly unknown[], keywords?: string): SettingInfo => ({ page: 'Appearance', name, options, keywords });
const runtime = (name: string, applies: string): SettingInfo => ({ page: 'Runtime & model', name, applies });
const PREFS = {
  homeRecommendations: appearance('Home recommendations'),
  linkOpenTarget: { page: 'Links', name: 'Open links in', options: ['internal', 'external'] },
  terminalPalette: appearance('Palette', ['slate', 'bone', 'white', 'monokai', 'gruvbox', 'black'], 'theme 主题 配色 黑白'),
  terminalAccentOverrides: appearance('Accent color overrides'),
  uiFont: appearance('Interface font', ['Geist', 'Inter', 'IBM Plex Sans']),
  messageFontSize: { ...appearance('Message text size', MESSAGE_TEXT_SIZES, 'font size 字号 正文字号 字体大小'), applies: 'Desktop and web chat text immediately. Phone uses phoneTextSize.' },
  composerFontSize: appearance('Composer font size'),
  phoneTextSize: appearance('Phone text size', ['s', 'm', 'l'], '手机字号'),
  sidebarDensity: appearance('Density', ['compact', 'comfortable', 'airy']),
  showSidebarTimestamps: appearance('Sidebar timestamps'),
  focusDim: appearance('Dim unfocused panes'),
  defaultPaneWidth: appearance('Default pane width'),
  paneWidthMode: appearance('Pane width mode', ['fixed', 'half', 'adaptive']),
  singlePaneContentWidth: appearance('Single pane content width'),
  notifications: { page: 'Notifications', name: 'Notify me', keywords: 'notification level alerts 通知 提醒', options: CHAT_NOTIFICATION_LEVELS, applies: 'Open windows and background desktop notifications immediately.' },
  notificationSounds: { page: 'Notifications', name: 'Notification sounds', keywords: '通知声音' },
  trashTTLDays: { page: 'Trash', name: 'Trash retention in days' },
  digestEnabled: appearance('Digest'),
  enableKiroSidecarTitles: runtime('Generate Kiro titles in background', 'New title requests'),
  enableFollowUps: runtime('Generate follow-up questions', 'New turns'),
  followUpCount: { ...runtime('Follow-up questions shown', 'Open windows'), keywords: 'follow up suggestions count 追问 数量', options: [1, 2, 3] },
  expandFollowUpsOnPhone: runtime('Expand follow-ups on phone', 'Open windows'),
  enableAgentRuns: { page: 'Experimental', name: 'Agent Runs', applies: 'Agent Runs on this backend' },
  enableScriptWorkflows: { page: 'Experimental', name: 'Workflows', applies: 'Workflow scripts on this backend, while Agent Runs are on' },
  workflowsNeedApproval: { page: 'Experimental', name: 'Workflows need approval', applies: 'New workflow proposals on this backend' },
  reviewAutoRead: { page: 'Experimental', name: 'Read new CR revisions automatically', keywords: 'review CR read 自动 读', applies: 'CRs waiting on your review, on this backend' },
  userInstructions: runtime('Your instructions', 'New chats'),
  claudePromptCacheTtl: { ...runtime('Claude prompt cache', 'New Claude processes'), options: ['5m', '1h'] },
  claudeSubagentModel: runtime('Claude subagent default model', 'New Claude processes'),
  claudeSubagentEffort: { ...runtime('Claude subagent default effort', 'New Claude processes'), options: ['', ...CLAUDE_SUBAGENT_EFFORTS] },
  claudeCodeMode: { page: 'Experimental', name: 'Claude Code Mode', keywords: 'code mode REPL script javascript 代码模式 脚本', applies: 'New Claude chats on this computer; a chat keeps the mode it started in' },
  enableBotMode: { page: 'Experimental', name: 'Bots', keywords: 'bot mode bots 机器人', applies: 'The Bots area of Michi windows on this backend' },
  enableSteps: { page: 'Experimental', name: 'Steps for longer work', keywords: 'steps plan todo progress 步骤 计划 进度', applies: 'New chats on this backend' },
  dictationLanguage: { ...runtime('Dictation language', 'The next dictation in any composer'),
    keywords: 'dictation voice speech language mic 听写 语音 语言', options: ['auto', ...DICTATION_LANGUAGES.map((language) => language.code)] },
  keybindings: { page: 'Keyboard shortcuts', name: 'Changed shortcuts', keywords: 'keyboard shortcut keybinding hotkey 快捷键' },
} satisfies Record<ServerPrefKey, SettingInfo>;

/** The tool that changes a `tool`-tier setting, asking on its own card (agents/userInstructionsTool.ts). */
const SETTING_TOOLS: Partial<Record<ServerPrefKey, string>> = { userInstructions: 'update_user_instructions' };

interface Setting extends SettingInfo { key: string; value: unknown; source: string; scope: string; writable: boolean; approval?: 'none' | 'card'; tool?: string }
function prefValue(key: ServerPrefKey, saved: Record<string, unknown>): { value: unknown; source: string } {
  const value = saved[key];
  if (key === 'notifications' && !isChatNotificationLevel(value)) return { value: getNotificationLevel(), source: 'desktop notification service' };
  const fallback = SERVER_PREF_DEFAULTS[key];
  const valid = validPrefValue(key, value);
  // Custom instructions can contain private text. Expose only whether the user set them.
  if (key === 'userInstructions') return { value: valid && Boolean(value) ? 'configured' : 'empty', source: valid ? 'saved' : 'default' };
  return { value: valid ? value : fallback, source: valid ? 'saved' : 'default' };
}

function selectableRuntimes(): string[] {
  return listRuntimes().filter((entry) => {
    try { return entry.checkAvailability?.().available !== false; } catch { return false; }
  }).map((entry) => entry.id);
}

function readSettings(query: string, userId: string | undefined, mayWrite: boolean, nodeId: string) {
  const cloud = process.env.MICHI_CLOUD === '1';
  const settings: Setting[] = [];
  const outside = mayWrite && readOutsideContent(nodeId);
  const access = (key: AgentSettingKey) => {
    const tier = AGENT_SETTING_TIERS[key];
    if (tier === 'tool') return { writable: false, approval: 'card' as const, tool: SETTING_TOOLS[key as ServerPrefKey] };
    return { writable: mayWrite && tier !== 'ui', approval: (tier !== 'ui' && (tier === 'card' || outside) ? 'card' : 'none') as 'card' | 'none' };
  };
  if (!cloud) {
    const saved = readSettingsPrefs();
    for (const key of SERVER_PREF_KEYS) {
      const info: SettingInfo = PREFS[key];
      const current = prefValue(key, saved);
      const options = info.options ?? (typeof SERVER_PREF_DEFAULTS[key] === 'boolean' ? [true, false] : undefined);
      settings.push({ ...info, options, key, ...current, scope: 'this backend',
        ...access(key) });
    }
  }
  const current = getAgentConfig(userId).runtime;
  const scope = cloud ? 'your account on this backend' : 'this backend';
  settings.push({ ...runtime('Default runtime', 'New chats'), key: 'runtime', keywords: '运行时 默认引擎', value: current, source: 'runtime configuration', scope, options: selectableRuntimes(), ...access('runtime') });
  const defaults = resolveRuntimeProfile(current, getRuntime(current)?.capabilities.providerModels === true, {}, userId);
  const permissions = readChatPermissionSettings(userId);
  for (const [key, name, value, applies] of [
    ['model', 'Default model', defaults.modelId, 'Defaults for the selected runtime'],
    ['provider', 'Provider', defaults.providerId, 'Defaults for the selected runtime'],
    ['reasoning', 'Reasoning effort', defaults.reasoning, 'Defaults for the selected runtime'],
    ['permissions', 'Global permissions', permissions, 'Next turn when global control is on'],
  ] as const) settings.push({ ...runtime(name, applies), key, value, source: 'backend', scope, ...(key === 'permissions' ? { writable: false, approval: 'none' as const } : access(key)) });
  const owner = requestAgentOwnerOrNull(userId)!;
  if (!cloud) {
    settings.push({ page: 'Memory', name: 'Memory mode', key: 'memory.mode', value: getMemorySettings(owner).mode, source: 'backend', scope, options: MEMORY_MODES, ...access('memory.mode') });
    settings.push({ page: 'Memory', name: 'Memory extraction', key: 'memory.extraction', value: getExtractionState(owner).paused ? 'paused' : 'running', source: 'backend', scope, options: ['running', 'paused'], ...access('memory.extraction') });
  }
  const node = getNode(nodeId);
  if (node) {
    settings.push({ page: 'Conversation', name: 'Conversation memory', key: 'chat.memory', value: getConversationMemoryMode({ ownerUserId: owner }, nodeId), source: 'saved on this chat', scope: 'this chat', options: CONVERSATION_MEMORY_MODES, ...access('chat.memory') });
    const selected = node.runtime_id || current;
    const selection = chatModelSelection(node, userId);
    const pending = pendingChatModel(node);
    for (const [key, label, value, stored] of [
      ['chat.runtime', 'Conversation runtime', selected, node.runtime_id],
      ['chat.model', 'Conversation model', selection.modelId, node.model_id],
      ['chat.reasoning', 'Conversation reasoning effort', selection.reasoning, node.reasoning],
    ] as const) settings.push({ page: 'Conversation', name: label, key, value,
      source: key !== 'chat.runtime' && pending ? 'pending for next turn' : stored ? 'saved on this chat' : 'runtime default',
      scope: 'this chat', writable: mayWrite && !node.bot_id && key !== 'chat.runtime' && pending?.source !== 'user',
      ...(key !== 'chat.runtime' ? { applies: 'Next turn in this conversation' } : {}) });
  }
  for (const [key, name] of [['reduceMotion', 'Reduce motion'], ['windowGlass', 'Window glass'], ['showThoughts', 'Show thoughts'], ['singlePageMode', 'Single-page mode']]) {
    settings.push({ ...appearance(name), key, value: null, source: 'only available on the device', scope: 'device', writable: false });
  }
  const words = query.trim().toLowerCase().split(/\s+/);
  return settings.filter(s => words.every(word => `${s.key} ${s.name} ${s.page} ${s.keywords ?? ''}`.toLowerCase().includes(word)))
    .map(({ keywords: _keywords, ...setting }) => ({ approval: 'none' as const, ...setting }));
}

/** The same rule is used when reading a saved pref and validating a proposed write. */
function validPrefValue(key: ServerPrefKey, value: unknown): boolean {
  if (key === 'messageFontSize' || key === 'composerFontSize') return isMessageTextSize(value);
  if (key === 'singlePaneContentWidth') return value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 480 && value <= 1280);
  if (key === 'terminalAccentOverrides') return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.entries(value).every(([palette, color]) => (PREFS.terminalPalette.options ?? []).includes(palette) && typeof color === 'string' && /^#[\da-f]{6}$/i.test(color));
  if (key === 'keybindings') return isKeybindingOverrides(value);
  if (key === 'focusDim') return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
  if (key === 'defaultPaneWidth') return typeof value === 'number' && Number.isFinite(value) && value >= 360 && value <= 1200;
  if (key === 'trashTTLDays') return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  const info: SettingInfo = PREFS[key];
  if (info.options) return info.options.includes(value);
  return typeof value === typeof SERVER_PREF_DEFAULTS[key];
}

interface Change { key: AgentSettingKey; expected: string; value: string }
function isChange(value: unknown): value is Change {
  if (!value || typeof value !== 'object') return false;
  const change = value as Partial<Change>;
  return typeof change.key === 'string' && Object.hasOwn(AGENT_SETTING_TIERS, change.key)
    && typeof change.expected === 'string' && typeof change.value === 'string';
}

function isPref(key: AgentSettingKey): key is ServerPrefKey { return Object.hasOwn(SERVER_PREF_AGENT, key); }
function text(value: unknown): string { return typeof value === 'object' ? JSON.stringify(value) : String(value ?? ''); }
function expectedMatches(expected: string, value: unknown): boolean {
  if (typeof value !== 'object') return expected === text(value);
  try { return JSON.stringify(JSON.parse(expected)) === JSON.stringify(value); } catch { return false; }
}
function parseValue(change: Change): unknown {
  if (!isPref(change.key) || typeof SERVER_PREF_DEFAULTS[change.key] === 'string') return change.value;
  try { return JSON.parse(change.value); } catch { return undefined; }
}
function isChatModelKey(key: AgentSettingKey): key is 'chat.model' | 'chat.reasoning' { return key === 'chat.model' || key === 'chat.reasoning'; }
function currentValue(key: AgentSettingKey, userId: string | undefined, nodeId: string): unknown {
  if (isPref(key)) return prefValue(key, readSettingsPrefs()).value;
  if (isChatModelKey(key)) {
    const node = getNode(nodeId);
    const selection = node ? chatModelSelection(node, userId) : null;
    return key === 'chat.model' ? selection?.modelId ?? null : selection?.reasoning ?? null;
  }
  const owner = requestAgentOwnerOrNull(userId)!;
  if (key === 'memory.mode') return getMemorySettings(owner).mode;
  if (key === 'memory.extraction') return getExtractionState(owner).paused ? 'paused' : 'running';
  if (key === 'chat.memory') return getConversationMemoryMode({ ownerUserId: owner }, nodeId);
  const config = getAgentConfig(userId);
  if (key === 'runtime') return config.runtime;
  const profile = resolveRuntimeProfile(config.runtime, getRuntime(config.runtime)?.capabilities.providerModels === true, {}, userId);
  return key === 'model' ? profile.modelId : key === 'provider' ? profile.providerId : profile.reasoning;
}

function validateChange(change: Change, nodeId: string): string | null {
  const { key, value } = change;
  if (isPref(key)) return validPrefValue(key, parseValue(change)) ? null : 'Choose a supported value from read_settings.';
  // The runtime's model list and effort levels are checked where the selection is queued (chatModelChange.ts).
  if (isChatModelKey(key)) return null;
  if (key === 'runtime') return selectableRuntimes().includes(value) ? null : 'Choose an available runtime from read_settings.';
  if (key === 'reasoning') return isReasoningLevel(value) ? null : 'Choose a supported reasoning level.';
  if (key === 'memory.mode') return isMemoryMode(value) ? null : 'Choose off, explicit or auto.';
  if (key === 'memory.extraction') return ['running', 'paused'].includes(value) ? null : 'Choose running or paused.';
  if (key === 'chat.memory') {
    if (isCheckinNodeId(nodeId)) return 'This conversation is reserved for Michi’s check-ins.';
    if (isAssistantNode(nodeId)) return 'Michi’s own conversation always learns and uses Michi Memory.';
    return isConversationMemoryMode(value) ? null : 'Choose learn, use_only or off.';
  }
  return value.trim() ? null : 'Choose a non-empty model or provider.';
}

type Outcome = { key: string; status: string; current?: unknown; previous?: unknown; value?: unknown; error?: string };

/** The session binding supplies the backend, owner and node, regardless of tool arguments. */
export async function chatSettingsTool(
  name: 'read_settings' | 'update_settings', caller: { ownerUserId?: string | null; nodeId: string | null }, args: unknown,
  approve: HostApprover = askUserApprover(undefined, 'Settings'),
): Promise<McpTextResult> {
  const userId = caller.ownerUserId ?? undefined;
  const binding = requestAgentOwnerOrNull(userId) && caller.nodeId ? getNodeSessionBinding(caller.nodeId, userId) : null;
  if (!binding) return codedErrorResult('UNAVAILABLE', 'This tool needs a conversation owned by the current user.');
  if (args != null && (typeof args !== 'object' || Array.isArray(args))) return codedErrorResult('INVALID_ARGUMENT', 'Give settings arguments as an object.');
  const input = (args ?? {}) as { query?: unknown; changes?: unknown };
  const mayWrite = userSentRunningTurn(binding.nodeId);
  if (name === 'read_settings') {
    if (input.query !== undefined && (typeof input.query !== 'string' || input.query.length > 200)) return codedErrorResult('INVALID_ARGUMENT', 'Give a search query up to 200 characters.');
    return jsonResult({ settings: readSettings(input.query ?? '', userId, mayWrite, binding.nodeId) });
  }
  if (!mayWrite) return codedErrorResult('REFUSED', 'Settings can be changed only in a conversation turn sent by the user.');
  if (!Array.isArray(input.changes) || input.changes.length < 1 || input.changes.length > AGENT_WRITABLE_SETTINGS.length || !input.changes.every(isChange)
    || new Set(input.changes.map(change => change.key)).size !== input.changes.length) return codedErrorResult('INVALID_ARGUMENT', 'Give one change per setting, with its expected and new value.');
  const requested: Change[] = input.changes;
  const changes: Outcome[] = [];
  const pending: Change[] = [];
  for (const change of requested) {
    const { key } = change;
    if (AGENT_SETTING_TIERS[key] === 'tool') {
      changes.push({ key, status: 'refused', error: `Use ${SETTING_TOOLS[key as ServerPrefKey]}; it asks the user on a card.` });
      continue;
    }
    if (AGENT_SETTING_TIERS[key] === 'ui') {
      changes.push({ key, status: 'refused', error: `Change ${PREFS[key as ServerPrefKey].name} on the Settings › ${PREFS[key as ServerPrefKey].page} page.` });
      continue;
    }
    if (process.env.MICHI_CLOUD === '1' && (isPref(key) || key.startsWith('memory.'))) {
      changes.push({ key, status: 'unavailable', error: 'This preference is shared by the installation and has no account-specific storage.' });
      continue;
    }
    const error = validateChange(change, binding.nodeId);
    if (error) { changes.push({ key, status: 'invalid', error }); continue; }
    const current = currentValue(key, userId, binding.nodeId);
    if (!expectedMatches(change.expected, current)) { changes.push({ key, status: 'conflict', current }); continue; }
    pending.push(change);
  }
  const turnId = activeTurnTrust(binding.nodeId)?.turnId;
  const stillInTurn = () => userSentRunningTurn(binding.nodeId) && turnId === activeTurnTrust(binding.nodeId)?.turnId;
  const outside = readOutsideContent(binding.nodeId);
  let approved = false;
  if (pending.some(change => AGENT_SETTING_TIERS[change.key] === 'card' || outside)) {
    const approval = await approve({
      toolName: 'update_settings', title: 'Change settings?', approveLabel: 'Save',
      presentation: { verb: 'Change settings', subject: 'Michi' },
      lines: [...pending.map(change => `${isPref(change.key) ? PREFS[change.key].name : change.key}: “${change.expected}” → “${change.value}”`), ...(outside ? [OUTSIDE_CONTENT_LINE] : [])],
    });
    if (!approval.approved) {
      if (approval.reason === 'unavailable') return codedErrorResult('APPROVAL_UNAVAILABLE', 'This runtime cannot ask the user for approval; the settings were not changed.');
      return jsonResult({ status: 'declined', ...(approval.note ? { userNote: approval.note } : {}), next: declinedApprovalNext(approval.reason, 'the settings were not changed') });
    }
    approved = true;
  }
  const mayStillWrite = () => stillInTurn() && (approved || !readOutsideContent(binding.nodeId));
  if (!mayStillWrite())
    return codedErrorResult('REFUSED', 'The user-sent turn ended while the settings change was waiting; nothing was saved.');
  // Check the complete approved batch again before any write; a card can wait for minutes.
  const stale = pending.filter(change => !expectedMatches(change.expected, currentValue(change.key, userId, binding.nodeId)));
  if (stale.length) {
    return { ...jsonResult({ changes: requested.map(change => changes.find(result => result.key === change.key)
      ?? (stale.includes(change) ? { key: change.key, status: 'conflict', current: currentValue(change.key, userId, binding.nodeId) }
        : { key: change.key, status: 'not_applied', error: 'Another setting changed while approval was pending; nothing was saved.' })) }), isError: true };
  }
  const defaults = pending.filter(change => ['runtime', 'model', 'provider', 'reasoning'].includes(change.key));
  if (defaults.length) {
    const previous = new Map(defaults.map(change => [change.key, currentValue(change.key, userId, binding.nodeId)]));
    const optionBase = (['runtime', 'model', 'provider', 'reasoning'] as const).map(key => ({ key, value: currentValue(key, userId, binding.nodeId) }));
    const runtimeId = getAgentConfig(userId).runtime;
    const conflict = new Error('settings_conflict');
    try {
      const result = await applyAgentOptions({ ...Object.fromEntries(defaults.map(change => [change.key, change.value])), ...(runtimeId ? { expectedRuntime: runtimeId } : {}) }, userId, () => {
        if (!mayStillWrite() || optionBase.some(option => option.value !== currentValue(option.key, userId, binding.nodeId))) throw conflict;
      });
      for (const change of defaults) {
        changes.push(result.body.ok ? { key: change.key, status: 'applied', previous: previous.get(change.key), value: currentValue(change.key, userId, binding.nodeId) }
          : { key: change.key, status: result.status === 409 ? 'conflict' : 'invalid', error: result.body.error });
        if (result.body.ok) notifyChatSettingChanged(change.key as 'runtime' | 'model' | 'provider' | 'reasoning', userId);
      }
    } catch (error) {
      for (const change of defaults) changes.push(error === conflict
        ? { key: change.key, status: 'conflict', current: currentValue(change.key, userId, binding.nodeId) }
        : { key: change.key, status: 'failed', error: 'Could not finish saving runtime settings. Read their current values before retrying.' });
    }
  }
  const prefs = pending.filter(change => isPref(change.key));
  if (prefs.length) {
    const previous = new Map<AgentSettingKey, unknown>();
    const conflict = new Error('settings_conflict');
    try {
      await saveServerPrefs(Object.fromEntries(prefs.map(change => [change.key, parseValue(change)])), saved => {
        if (!mayStillWrite()) throw conflict;
        for (const change of prefs) {
          const current = prefValue(change.key as ServerPrefKey, saved).value;
          previous.set(change.key, current);
          if (!expectedMatches(change.expected, current)) throw conflict;
        }
      });
      for (const change of prefs) changes.push({ key: change.key, status: 'applied', previous: previous.get(change.key), value: parseValue(change) });
    } catch (error) {
      for (const change of prefs) changes.push(error === conflict ? { key: change.key, status: 'conflict', current: currentValue(change.key, userId, binding.nodeId) }
        : { key: change.key, status: 'failed', error: 'Could not finish saving this setting. Read its current value before retrying.' });
    }
  }
  for (const change of pending.filter(change => isChatModelKey(change.key))) {
    if (!mayStillWrite()) { changes.push({ key: change.key, status: 'conflict', current: currentValue(change.key, userId, binding.nodeId) }); continue; }
    try { changes.push(await applyChatModelChange({ ...change, key: change.key as 'chat.model' | 'chat.reasoning' }, binding.nodeId, userId)); }
    catch { changes.push({ key: change.key, status: 'failed', error: 'Could not finish saving this setting. Read its current value before retrying.' }); }
  }
  const owner = requestAgentOwnerOrNull(userId)!;
  for (const change of pending.filter(change => change.key.startsWith('memory.') || change.key === 'chat.memory')) {
    try {
      const current = currentValue(change.key, userId, binding.nodeId);
      if (!mayStillWrite() || !expectedMatches(change.expected, current)) { changes.push({ key: change.key, status: 'conflict', current }); continue; }
      if (change.key === 'memory.mode') setMemorySettings(owner, { mode: change.value as 'off' | 'explicit' | 'auto' });
      else if (change.key === 'memory.extraction') setMemoryExtractionPaused({ ownerUserId: owner, paused: change.value === 'paused', now: Date.now() });
      else chooseConversationMemoryMode({ ownerUserId: owner }, binding.nodeId, change.value);
      changes.push({ key: change.key, status: 'applied', previous: change.expected, value: currentValue(change.key, userId, binding.nodeId) });
      notifyChatSettingChanged(change.key as 'memory.mode' | 'memory.extraction' | 'chat.memory', userId);
    } catch (error) {
      changes.push({ key: change.key, status: 'refused', error: error instanceof Error ? `${'code' in error ? error.code : 'failed'}: ${error.message}` : 'Could not save the memory setting.' });
    }
  }
  const result = jsonResult({ changes: requested.map(request => changes.find(change => change.key === request.key)) });
  if (changes.some(change => change.status !== 'applied')) result.isError = true;
  return result;
}
