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
  // Settings › Experimental: whether chats may hand work to Agent Runs (Custom Agents, delegation policies).
  'enableAgentRuns',
  // Settings › Experimental: Artifacts become pages (docs/features/unified-pages.md); the backend advertises unifiedPages 'v1'.
  'enableUnifiedPages',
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
  enableAgentRuns: false,
  enableUnifiedPages: false,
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
