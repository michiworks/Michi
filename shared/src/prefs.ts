/**
 * The preferences the backend keeps in config.json (GET/PUT /prefs), so
 * every browser and device (a new port, the phone, another machine) uses
 * the same ones; a browser's own copy only caches them. They are what
 * Settings shows, except per-device choices. Others stay in each browser.
 * The frontend marks every pref with where it lives (PREF_STORAGE in
 * frontend/src/state/prefs.tsx), and its 'server' entries are these.
 */
export const SERVER_PREF_KEYS = [
  'homeRecommendations',
  'linkOpenTarget',
  'terminalPalette',
  'terminalAccentOverrides',
  'uiFont',
  'messageFont',
  'messageFontSize',
  'composerFontSize',
  // Phone-only text size preset; shared so a Safari tab and a home-screen
  // app (separate localStorage) use the same size.
  'phoneTextSize',
  'sidebarDensity',
  'sidebarRowStyle',
  'showSidebarTimestamps',
  'cornerRadius',
  'codeBlockStyle',
  'codeWrap',
  'focusDim',
  'defaultPaneWidth',
  'paneWidthMode',
  'singlePaneContentWidth',
  'paneRules',
  'notifications',
  'notificationSounds',
  'trashTTLDays',
  'digestEnabled',
  'enableKiroSidecarTitles',
  'enableFollowUps',
  // Settings › Runtime & model › Follow-up questions: how many of an answer's
  // follow-ups a chat shows (1–3; 0 is enableFollowUps off), and whether a
  // phone shows them open. The agent still writes three.
  'followUpCount',
  'expandFollowUpsOnPhone',
  // Settings › Experimental: whether chats may hand work to Agent Runs (Custom Agents, delegation policies).
  'enableAgentRuns',
  // Settings › Experimental: script workflows (shared/src/workflowScript.ts); on only while enableAgentRuns is.
  // Only the UI changes it (backend/src/routes/middleware/uiToken.ts).
  'enableScriptWorkflows',
  // Settings › Experimental: Artifacts become pages (docs/features/unified-pages.md); the backend advertises unifiedPages 'v1'.
  'enableUnifiedPages',
  // Whether Michi reads a new revision of a CR waiting on the user's review by itself, only what changed
  // since its last read (backend/src/services/review/read/autoRead.ts). Off turns running reads off too.
  'reviewAutoRead',
  // Settings › Runtime & model › Your instructions: how the user wants agents
  // to work with them, given to new chats on every runtime (agents/userInstructions.ts).
  'userInstructions',
  // Settings › Runtime & model › Prompt cache: '1h' or '5m', what a Claude
  // chat's process asks for when it starts (agents/michiClaudeOptions.ts).
  'claudePromptCacheTtl',
  // Settings › Runtime & model › Claude subagent defaults: the model and effort of the
  // Claude CLI's own subagents and workflow agents when nothing else names one.
  // Empty: the CLI's default (the chat's model and effort). Read at each spawn
  // of a Claude process (agents/claudeSubagentDefaults.ts).
  'claudeSubagentModel',
  'claudeSubagentEffort',
] as const;

export type ServerPrefKey = (typeof SERVER_PREF_KEYS)[number];

/** Server prefs only the UI may change (backend/src/routes/middleware/uiToken.ts); a write that changes one without it gets 403 ui_token_required. */
export const UI_ONLY_SERVER_PREFS: readonly ServerPrefKey[] = ['enableScriptWorkflows'];

/**
 * Which server prefs machines that sync settings share (docs/features/settings-sync.md);
 * `local` ones stay this machine's: they depend on its screen, its runtimes or
 * what it may do. A new pref has to say which it is.
 */
export const SERVER_PREF_SYNC = {
  homeRecommendations: 'shared',
  linkOpenTarget: 'local',
  terminalPalette: 'shared',
  terminalAccentOverrides: 'shared',
  uiFont: 'shared',
  messageFont: 'shared',
  messageFontSize: 'shared',
  composerFontSize: 'shared',
  phoneTextSize: 'shared',
  sidebarDensity: 'shared',
  sidebarRowStyle: 'shared',
  showSidebarTimestamps: 'shared',
  cornerRadius: 'shared',
  codeBlockStyle: 'shared',
  codeWrap: 'shared',
  focusDim: 'shared',
  defaultPaneWidth: 'local',
  paneWidthMode: 'local',
  singlePaneContentWidth: 'local',
  paneRules: 'shared',
  notifications: 'shared',
  notificationSounds: 'local',
  trashTTLDays: 'local',
  digestEnabled: 'shared',
  enableKiroSidecarTitles: 'shared',
  enableFollowUps: 'shared',
  followUpCount: 'shared',
  expandFollowUpsOnPhone: 'shared',
  enableAgentRuns: 'local',
  enableScriptWorkflows: 'local',
  enableUnifiedPages: 'local',
  reviewAutoRead: 'local',
  userInstructions: 'shared',
  claudePromptCacheTtl: 'local',
  claudeSubagentModel: 'local',
  claudeSubagentEffort: 'local',
} as const satisfies Record<ServerPrefKey, 'shared' | 'local'>;

export const SHARED_SERVER_PREFS: readonly ServerPrefKey[] = SERVER_PREF_KEYS.filter((key) => SERVER_PREF_SYNC[key] === 'shared');

/** GET: this machine's SharedPrefsFile. PUT a SharedPrefsFile: merged into this machine's, which comes back. */
export const SETTINGS_SYNC_PATH = '/settings-sync';

/**
 * A shared pref as one machine holds it: `at`, when a person last changed it
 * there or on the machine it came from (ms; 0 for a value no one chose: a
 * default, a seed, a migration), and `by`, that machine's name.
 */
export interface SharedPrefEntry {
  value: unknown;
  at: number;
  by: string;
}

/** What machines that sync settings exchange: their shared prefs, each with when it last changed. */
export interface SharedPrefsFile {
  version: 1;
  entries: Record<string, SharedPrefEntry>;
}

export function isSharedPrefsFile(body: unknown): body is SharedPrefsFile {
  if (!isPlainRecord(body) || body.version !== 1 || !isPlainRecord(body.entries)) return false;
  return Object.values(body.entries).every((entry) => isPlainRecord(entry) && 'value' in entry
    && typeof entry.at === 'number' && Number.isFinite(entry.at) && entry.at >= 0 && typeof entry.by === 'string');
}

/** Which of two entries for one pref every machine keeps: the later change, then the larger machine name. */
export function newerSharedPrefEntry(a: SharedPrefEntry, b: SharedPrefEntry): SharedPrefEntry {
  if (a.at !== b.at) return a.at > b.at ? a : b;
  return a.by >= b.by ? a : b;
}

/**
 * Texts the user writes whole: a save made over a text this window did not
 * have is refused, because it would drop what was written elsewhere.
 */
export const CHECKED_TEXT_PREFS: readonly ServerPrefKey[] = ['userInstructions'];

/**
 * A PUT /prefs body that says where each change came from. `base` holds what
 * the window took to be saved for each key. Against what the backend holds:
 * an edit (the user just made it) is written, except a CHECKED_TEXT_PREFS text
 * made over another; an automatic resend (a save that failed) only while the
 * backend still holds its base; a seed (this browser's cached value for a
 * pref the backend lacked) only while it still lacks it.
 */
export interface PrefsWrite {
  edits?: Record<string, unknown>;
  auto?: Record<string, unknown>;
  seeds?: Record<string, unknown>;
  base?: Record<string, unknown>;
}

/** What a PrefsWrite came to: the keys now holding the sent value, and the value held instead for each one that does not. */
export interface PrefsWriteResult {
  ok: true;
  applied: string[];
  conflicts: Record<string, unknown>;
}

const PREFS_WRITE_PARTS = ['edits', 'auto', 'seeds', 'base'] as const;
const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether a PUT /prefs body is a PrefsWrite rather than the plain prefs older windows send. */
export function isPrefsWrite(body: unknown): body is PrefsWrite {
  if (!isPlainRecord(body)) return false;
  const keys = Object.keys(body);
  return keys.some((key) => key !== 'base') && keys.every((key) => (PREFS_WRITE_PARTS as readonly string[]).includes(key) && isPlainRecord(body[key]));
}

export function isPrefsWriteResult(body: unknown): body is PrefsWriteResult {
  return isPlainRecord(body) && body.ok === true && Array.isArray(body.applied) && isPlainRecord(body.conflicts);
}

/** Pref values compared by value: a copy read from JSON holds its own objects. */
export function samePrefValue(a: unknown, b: unknown): boolean {
  return Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);
}

/** The efforts CLAUDE_CODE_SUBAGENT_EFFORT accepts (claude --effort's levels). */
export const CLAUDE_SUBAGENT_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ClaudeSubagentEffort = (typeof CLAUDE_SUBAGENT_EFFORTS)[number];

/** The longest userInstructions a chat is given; Settings stops typing there. */
export const USER_INSTRUCTIONS_MAX_LENGTH = 4000;

/** Defaults used by both the renderer and live reads of backend preferences. */
export const SERVER_PREF_DEFAULTS = {
  homeRecommendations: true,
  linkOpenTarget: 'internal',
  terminalPalette: 'slate',
  terminalAccentOverrides: {},
  uiFont: 'Geist',
  messageFont: 'Geist',
  messageFontSize: 16,
  composerFontSize: 14.5,
  phoneTextSize: 's',
  codeBlockStyle: 'hairline',
  codeWrap: false,
  paneRules: true,
  sidebarDensity: 'comfortable',
  sidebarRowStyle: 'square-full',
  showSidebarTimestamps: false,
  cornerRadius: 4,
  trashTTLDays: 30,
  focusDim: 20,
  notifications: 'all',
  notificationSounds: true,
  defaultPaneWidth: 600,
  paneWidthMode: 'half',
  singlePaneContentWidth: 676,
  digestEnabled: false,
  enableKiroSidecarTitles: false,
  enableFollowUps: true,
  followUpCount: 3,
  expandFollowUpsOnPhone: false,
  enableAgentRuns: false,
  enableScriptWorkflows: false,
  enableUnifiedPages: false,
  reviewAutoRead: false,
  userInstructions: '',
  claudePromptCacheTtl: '1h',
  claudeSubagentModel: '',
  claudeSubagentEffort: '',
} as const satisfies Record<ServerPrefKey, unknown>;

export const MESSAGE_TEXT_SIZES = [14, 15, 16, 18] as const;
export function isMessageTextSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 11 && value <= 28;
}

/** Invalidation carried on the existing owner-scoped background feed. */
export const CHAT_SETTINGS_CHANGED_EVENT = 'chat_settings_changed';
export const AGENT_WRITABLE_SETTINGS = ['messageFontSize', 'notifications', 'runtime'] as const;
export type AgentWritableSetting = typeof AGENT_WRITABLE_SETTINGS[number];
/**
 * A CHAT_SETTINGS_CHANGED_EVENT frame's `key`: the setting an agent changed, or `prefs` when server
 * prefs changed outside PUT /prefs (settings sync) and windows read them all again.
 */
export type ChatSettingsChangedKey = AgentWritableSetting | 'prefs';
