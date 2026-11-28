import {
  AGENT_WRITABLE_SETTINGS, CHAT_NOTIFICATION_LEVELS, CLAUDE_SUBAGENT_EFFORTS, MESSAGE_TEXT_SIZES,
  SERVER_PREF_DEFAULTS, SERVER_PREF_KEYS, isChatNotificationLevel, isMessageTextSize, isReasoningLevel,
  type AgentWritableSetting, type ServerPrefKey,
} from 'michi-shared';
import { getRuntime, listRuntimes } from '../agents/registry';
import { getAgentConfig, resolveRuntimeProfile } from './agentConfig';
import { applyAgentOptions } from './agentOptions';
import { requestAgentOwnerOrNull } from './agentOwner';
import { changeUserNotificationLevel, getNotificationLevel } from './attention/notificationLevel';
import { notifyChatSettingChanged } from './chatSettingEvents';
import { readChatPermissionSettings } from './chatPermissions';
import { getNode } from './repository/nodes';
import { getNodeSessionBinding } from './repository/ownership';
import { readSettingsPrefs, writePrefs } from './prefsConfig';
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
  messageFont: appearance('Message font', ['Geist', 'Source Serif 4']),
  messageFontSize: { ...appearance('Message text size', MESSAGE_TEXT_SIZES, 'font size 字号 正文字号 字体大小'), applies: 'Desktop and web chat text immediately. Phone uses phoneTextSize.' },
  composerFontSize: appearance('Composer font size'),
  phoneTextSize: appearance('Phone text size', ['s', 'm', 'l'], '手机字号'),
  sidebarDensity: appearance('Density', ['compact', 'comfortable', 'airy']),
  sidebarRowStyle: appearance('Sidebar row style', ['classic', 'rounded-inset', 'square-inset', 'square-full']),
  showSidebarTimestamps: appearance('Sidebar timestamps'),
  cornerRadius: appearance('Corner radius'),
  codeBlockStyle: appearance('Code block style', ['hairline', 'header']),
  codeWrap: appearance('Wrap code'),
  focusDim: appearance('Dim unfocused panes'),
  defaultPaneWidth: appearance('Default pane width'),
  paneWidthMode: appearance('Pane width mode', ['fixed', 'half', 'adaptive']),
  singlePaneContentWidth: appearance('Single pane content width'),
  paneRules: appearance('Chrome rules'),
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
  enableUnifiedPages: { page: 'Experimental', name: 'Unified pages', applies: 'Artifacts and pages on this backend' },
  reviewAutoRead: { page: 'Experimental', name: 'Read new CR revisions automatically', keywords: 'review CR read 自动 读', applies: 'CRs waiting on your review, on this backend' },
  userInstructions: runtime('Your instructions', 'New chats'),
  claudePromptCacheTtl: { ...runtime('Claude prompt cache', 'New Claude processes'), options: ['5m', '1h'] },
  claudeSubagentModel: runtime('Claude subagent default model', 'New Claude processes'),
  claudeSubagentEffort: { ...runtime('Claude subagent default effort', 'New Claude processes'), options: ['', ...CLAUDE_SUBAGENT_EFFORTS] },
} satisfies Record<ServerPrefKey, SettingInfo>;

interface Setting extends SettingInfo { key: string; value: unknown; source: string; scope: string; writable: boolean }
function prefValue(key: ServerPrefKey, saved: Record<string, unknown>): { value: unknown; source: string } {
  const value = saved[key];
  if (key === 'notifications' && !isChatNotificationLevel(value)) return { value: getNotificationLevel(), source: 'desktop notification service' };
  const fallback = SERVER_PREF_DEFAULTS[key];
  const info: SettingInfo = PREFS[key];
  let valid = value !== undefined && typeof value === typeof fallback;
  if (key === 'messageFontSize' || key === 'composerFontSize') valid = isMessageTextSize(value);
  else if (key === 'singlePaneContentWidth') valid = value === null || (typeof value === 'number' && value >= 480 && value <= 1280);
  else if (key === 'cornerRadius' && typeof value === 'number') {
    return { value: Math.min(12, Math.max(0, Math.round(value))), source: 'saved' };
  } else if (key === 'terminalAccentOverrides') {
    const colors = Object.entries(value && typeof value === 'object' ? value : {}).filter(([palette, color]) =>
      PREFS.terminalPalette.options?.includes(palette) && typeof color === 'string' && /^#[\da-f]{6}$/i.test(color));
    return { value: Object.fromEntries(colors), source: valid && value !== null ? 'saved' : 'default' };
  } else if (info.options) valid = info.options.includes(value);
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
  if (!cloud) {
    const saved = readSettingsPrefs();
    for (const key of SERVER_PREF_KEYS) {
      const info: SettingInfo = PREFS[key];
      const current = prefValue(key, saved);
      const options = info.options ?? (typeof SERVER_PREF_DEFAULTS[key] === 'boolean' ? [true, false] : undefined);
      settings.push({ ...info, options, key, ...current, scope: 'this backend',
        writable: mayWrite && (key === 'messageFontSize' || key === 'notifications') });
    }
  }
  const current = getAgentConfig(userId).runtime;
  const scope = cloud ? 'your account on this backend' : 'this backend';
  settings.push({ ...runtime('Default runtime', 'New chats'), key: 'runtime', keywords: '运行时 默认引擎', value: current, source: 'runtime configuration', scope, options: selectableRuntimes(), writable: mayWrite });
  const defaults = resolveRuntimeProfile(current, getRuntime(current)?.capabilities.providerModels === true, {}, userId);
  const permissions = readChatPermissionSettings(userId);
  for (const [key, name, value, applies] of [
    ['model', 'Default model', defaults.modelId, 'Defaults for the selected runtime'],
    ['provider', 'Provider', defaults.providerId, 'Defaults for the selected runtime'],
    ['reasoning', 'Reasoning effort', defaults.reasoning, 'Defaults for the selected runtime'],
    ['permissions', 'Global permissions', permissions, 'Next turn when global control is on'],
  ] as const) settings.push({ ...runtime(name, applies), key, value, source: 'backend', scope, writable: false });
  const node = getNode(nodeId);
  if (node) {
    const selected = node.runtime_id || current;
    const profile = resolveRuntimeProfile(selected, getRuntime(selected)?.capabilities.providerModels === true, {
      providerId: node.provider_id, modelId: node.model_id, reasoning: isReasoningLevel(node.reasoning) ? node.reasoning : null,
    }, userId);
    for (const [key, label, value, stored] of [
      ['chat.runtime', 'Conversation runtime', selected, node.runtime_id],
      ['chat.model', 'Conversation model', profile.modelId, node.model_id],
      ['chat.reasoning', 'Conversation reasoning effort', profile.reasoning, node.reasoning],
    ] as const) settings.push({ page: 'Conversation', name: label, key, value, source: stored ? 'saved on this chat' : 'runtime default', scope: 'this chat', writable: false });
  }
  for (const [key, name] of [['reduceMotion', 'Reduce motion'], ['windowGlass', 'Window glass'], ['showThoughts', 'Show thoughts'], ['singlePageMode', 'Single-page mode']]) {
    settings.push({ ...appearance(name), key, value: null, source: 'only available on the device', scope: 'device', writable: false });
  }
  const words = query.trim().toLowerCase().split(/\s+/);
  return settings.filter(s => words.every(word => `${s.key} ${s.name} ${s.page} ${s.keywords ?? ''}`.toLowerCase().includes(word)))
    .map(({ keywords: _keywords, ...setting }) => setting);
}

interface Change { key: AgentWritableSetting; expected: string; value: string }
function isChange(value: unknown): value is Change {
  if (!value || typeof value !== 'object') return false;
  const change = value as Partial<Change>;
  return change.key !== undefined && AGENT_WRITABLE_SETTINGS.includes(change.key) && typeof change.expected === 'string' && typeof change.value === 'string';
}

async function applyChange({ key, expected, value }: Change, userId?: string) {
  if (key === 'runtime') {
    const previous = getAgentConfig(userId).runtime;
    if (expected !== previous) return { key, status: 'conflict', current: previous };
    if (!selectableRuntimes().includes(value)) return { key, status: 'invalid', error: 'Choose an available runtime from read_settings.' };
    if (previous !== value) {
      // A new public installation has no selected runtime. The equality check above and
      // applyAgentOptions' runtime-only write run synchronously before its promise settles.
      const saved = await applyAgentOptions({ runtime: value, ...(expected ? { expectedRuntime: expected } : {}) }, userId);
      if (!saved.body.ok) return { key, status: 'failed', error: saved.body.error };
    }
    return { key, status: 'applied', previous, value, applies: 'New chats on this backend' };
  }
  if (process.env.MICHI_CLOUD === '1') return { key, status: 'unavailable', error: 'This preference is shared by the installation and has no account-specific storage.' };
  const next = key === 'messageFontSize' ? Number(value) : value;
  if (key === 'messageFontSize' ? !isMessageTextSize(next) : !isChatNotificationLevel(next)) return { key, status: 'invalid', error: 'Choose a supported value from read_settings.' };
  readSettingsPrefs(); // Migrate old installations before comparing or writing one key.
  let previous: unknown;
  const conflict = new Error('setting changed');
  const verify = (prefs: Record<string, unknown>) => {
    previous = prefValue(key, prefs).value;
    if (expected !== String(previous)) throw conflict;
  };
  try {
    if (key === 'notifications' && isChatNotificationLevel(next)) changeUserNotificationLevel(next, verify);
    else writePrefs({ [key]: next }, verify);
  } catch (error) {
    if (error === conflict) return { key, status: 'conflict', current: previous };
    throw error;
  }
  notifyChatSettingChanged(key, userId);
  return { key, status: 'applied', previous, value: next, applies: PREFS[key].applies };
}

/** The session binding supplies the backend, owner and node, regardless of tool arguments. */
export async function chatSettingsTool(name: 'read_settings' | 'update_settings', caller: { ownerUserId?: string | null; nodeId: string | null }, args: unknown): Promise<McpTextResult> {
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
  const changes = [];
  for (const change of input.changes) {
    try { changes.push(await applyChange(change, userId)); }
    catch { changes.push({ key: change.key, status: 'failed', error: 'Could not finish saving this setting. Read its current value before retrying.' }); }
  }
  const result = jsonResult({ changes });
  if (changes.some(change => change.status !== 'applied')) result.isError = true;
  return result;
}
