import React, { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PALETTES, type TerminalPalette } from '../components/terminal/tokens';
import { fetchPrefs, savePrefs, type PrefsSave } from '../services/api';
// The level PUT lives with the other prefs calls (W3-F3-review #2): tests that keep a provider
// mounted mock this module, and the shared test setup answers its path for those that do not.
import { putChatNotificationLevel, saveUiOnlyPrefs, savePermissionSettings, type ChatNotificationLevelWrite, type UiOnlyPrefsWrite } from '../services/api/prefs';
import { setAttentionPreferences } from '../services/attention/policy';
import {
  isChatNotificationLevel,
  isChatPermissionMode,
  SERVER_PREF_KEYS,
  CHAT_SETTINGS_CHANGED_EVENT,
  SERVER_PREF_DEFAULTS,
  UI_ONLY_SERVER_PREFS,
  isMessageTextSize,
  type ChatNotificationLevel,
  type ChatPermissionSettings,
  type ChatPermissionMode,
  type PrefsWrite,
  type ServerPrefKey,
} from 'michi-shared';
import { SIDEBAR_ROW_STYLES, type SidebarRowStyle } from '../components/terminal/sidebarRowStyle';
import { normalizePaneWidthMode, type PaneWidthMode } from './paneLayout';

export type { SidebarRowStyle };
export type { PaneWidthMode };
export type { TerminalPalette };

/** A pane's message and transcript spacing (index.css .terminal-pane[data-density]). */
export type TerminalDensity = 'comfortable' | 'compact' | 'dense';
/** Settings › Density, named by its sidebar rows; it spaces the messages too (state/density.ts). */
export type SidebarDensity = 'compact' | 'comfortable' | 'airy';

/** Sidebar lens mode: hierarchical tree ('structure') or time-grouped
 *  activity feed ('activity'). */
export type SidebarView = 'structure' | 'activity';

/** Assistant code-block chrome. Two design variants:
 *  - 'hairline' (01): no header bar - language sits as a faint mono overline,
 *    copy reveals on hover, recessed paper fill. Quietest.
 *  - 'header'   (02): classic terminal - divider bar with a lowercase
 *    language label. */
export type CodeBlockStyle = 'hairline' | 'header';

/** UI font presets the user can A/B test. Each preset sets `--ui-face`,
 *  from which index.css builds the sans stacks, and `--font-mono`. Order
 *  matches the picker order in Settings → Interface font. */
export type UiFont = 'IBM Plex Sans' | 'Inter' | 'Geist';

export const UI_FONT_OPTS: readonly UiFont[] = [
  'Geist',
  'IBM Plex Sans',
  'Inter',
] as const;

/** Message body Latin-font presets. Each resolves to a `--message-latin-font`
 *  stack plus a paired `--message-code-font` (for message code blocks) in the
 *  effect below. CJK glyphs are unaffected — they always render in the
 *  `--message-cjk-font` (PingFang) tail appended by the .terminal-message CSS. */
export type MessageFont = 'Source Serif 4' | 'Geist';

/** Phone text size preset (小 / 中 / 大). Read only by the phone layout,
 *  where it replaces messageFontSize, composerFontSize and the sidebar's
 *  text sizes; mobile.css maps it to sizes through html[data-phone-text]. */
export type PhoneTextSize = 's' | 'm' | 'l';

const PHONE_TEXT_SIZE_OPTS: readonly PhoneTextSize[] = ['s', 'm', 'l'] as const;

/** How a diff lays its two sides out (DiffView). */
export type DiffLayout = 'unified' | 'split';

export interface Prefs {
  /** Show Pages recommendations and custom content on Home. */
  homeRecommendations: boolean;
  linkOpenTarget: 'internal' | 'external';
  /** When true, show the agent's streamed reasoning (agent_thought_chunk) + execution plan inside the assistant message. */
  showThoughts: boolean;
  terminalPalette: TerminalPalette;
  /** Per-palette accent override. Missing key → palette's built-in accent.
   *  Resolve via `resolveAccent(prefs, palette)` from `tokens.ts`. */
  terminalAccentOverrides: Partial<Record<TerminalPalette, string>>;
  /** Interface font — every UI element (sidebar, tabs, dialogs, buttons, kbd
   *  hints, badges, code blocks). Drives --ui-face (index.css builds
   *  --ui-font and --message-latin-font from it), --font-mono and
   *  --message-code-font. */
  uiFont: UiFont;
  /** Message body Latin font, no longer read: message text follows uiFont
   *  (owner, 2026-11-24). Kept so saved prefs still parse. */
  messageFont: MessageFont;
  /** Body text size for chat messages (user + assistant). Drives --message-body-size. */
  messageFontSize: number;
  /** Font size for the composer input area. Drives --composer-body-size. */
  composerFontSize: number;
  /** Phone-only text size preset; independent of the desktop sizes above. */
  phoneTextSize: PhoneTextSize;
  /** Assistant code-block chrome. Drives the `data-code-block` attribute on
   *  <html>; the visual treatment lives in index.css (`.michi-code-*`). */
  codeBlockStyle: CodeBlockStyle;
  /** When true, long lines inside assistant code/text blocks wrap at the
   *  container edge instead of horizontally scrolling. Drives the
   *  `data-code-wrap` attribute on <html>; the wrap CSS lives in index.css.
   *  Default off (preserves the scroll behaviour). */
  codeWrap: boolean;
  /** When true, draw a 1px hairline between panes (and between caption-row
   *  cells in the topbar). Off = panes butt up against each other with no
   *  visible seam. */
  paneRules: boolean;
  /** Width of the terminal shell's left sidebar, in CSS pixels. Resizable via drag handle. */
  terminalSidebarWidth: number;
  /** Dragged widths of drawers and side columns, in CSS pixels, by the key
   *  each passes to usePanelWidth. A panel with no entry uses its own
   *  default width. */
  panelWidths: Partial<Record<string, number>>;
  /** Settings › Density. Drives the sidebar's `--sb-*` CSS vars (row padding,
   *  font size, workspace group gap, timestamp size; Sidebar.tsx) and, through
   *  messageDensity (state/density.ts), each pane's `data-density`. */
  sidebarDensity: SidebarDensity;
  /** Shape of the sidebar's thread/branch rows. `classic` is the historical
   *  full-bleed row with a left accent bar; the other three are the "direction
   *  B" card treatment (state lives on the container, not the text) and differ
   *  only in corner radius + fill width. See sidebarRowStyle.ts. */
  sidebarRowStyle: SidebarRowStyle;
  /** When true, show the relative "last active" timestamp (e.g. "3h", "2d")
   *  on each thread row in the sidebar. Default off to keep rows uncluttered. */
  showSidebarTimestamps: boolean;
  /** Sidebar glass translucency, 0–100. 0 = solid surface (opaque), 100 = maximally
   *  see-through. Under macOS window vibrancy this sets how much the desktop shows
   *  through; without vibrancy it just controls the CSS-glass tint. Drives
   *  --term-sidebar-translucency (a 0..1 alpha) on <html>. */
  sidebarTranslucency: number;
  /** Corner radius in px (0–12, default 4) for floating surfaces (menus,
   *  modals, popovers, toasts) and controls. Drives --ui-radius, plus
   *  --ui-radius-sm (half, for rows/buttons/tooltips inside those surfaces)
   *  and --ui-radius-lg (double, for cards, tables and tab pills). */
  cornerRadius: number;
  /** Window glass (Electron+macOS only): native vibrancy shows the desktop
   *  through the sidebar. Off makes the window opaque, which stops drawers, ⌘K
   *  and Settings from vanishing for a frame while agents run. Applied via
   *  window.electron.setWindowGlass; ignored elsewhere. */
  windowGlass: boolean;
  /** When true, the docked terminal sidebar is hidden and a hover popover replaces it.
   *  Toggled via ⌘B and the topbar icon. */
  sidebarCollapsed: boolean;
  /** Sidebar lens mode. 'structure' = traditional tree hierarchy,
   *  'activity' = time-grouped flat list (Now / Today / Yesterday).
   *  Toggled via ⌥⌘U and the Structure/Activity tabs. */
  sidebarView: SidebarView;
  /** Days a soft-deleted node stays in the trash before being purged. 0 = never auto-purge. */
  trashTTLDays: number;
  /** How much to dim unfocused panes. 0 = no dimming, 100 = maximum dimming. */
  focusDim: number;
  /**
   * When to show OS/toast notifications. 'all' = needs input + finished + failed,
   * 'approval-only' = only when an agent needs input (approvals, questions), 'off' = none.
   * The backend gets it too, to notify by it while no Michi window is open (DESIGN-v2 §5.2).
   */
  notifications: ChatNotificationLevel;
  /** Play a short synthesized tone when a notification is shown: one for
   *  "needs input", another for "finished". */
  notificationSounds: boolean;
  /** Default width (px) for new dashboard panes that have no explicit width set. */
  defaultPaneWidth: number;
  /** Width policy for two or more panes; custom per-pane widths take precedence. */
  paneWidthMode: PaneWidthMode;
  /** Maximum content column width when only one pane is open. null = full width. */
  singlePaneContentWidth: number | null;
  /** Browser-style single page: the active tree's panes open as topbar tabs
   *  and only the focused one is shown. Browser panes stay in the dock. */
  singlePageMode: boolean;
  /** Digest feature switch. Off hides every Digest entry point (thread Digest
   *  page, ⌘D / ⇧⌘D, Map and sidebar actions, the Manage tab); existing digest
   *  nodes and their data are kept and come back when it is turned on. */
  digestEnabled: boolean;
  /** How many lines of quoted text to show in the composer's quote bar before clamping. 1 = single-line ellipsis. */
  quoteMaxLines: number;
  /** When true, run a separate Kiro prompt to title untitled chats while the main turn is active. */
  enableKiroSidecarTitles: boolean;
  /** When true, ask kiro to end every reply by calling set_follow_ups. Disable to skip the 2-5s tail latency when you don't use follow-up suggestions. */
  enableFollowUps: boolean;
  /** How many of an answer's follow-ups show, 1–3 (Settings shows 0 for
   *  enableFollowUps off). Display only: the agent still writes three. */
  followUpCount: number;
  /** On a phone, follow-ups start open; folded otherwise. */
  expandFollowUpsOnPhone: boolean;
  /** Settings › Experimental: chats may hand work to Agent Runs. */
  enableAgentRuns: boolean;
  /** Settings › Experimental: script workflows; on only with Agent Runs. Only the Michi app changes it (UI_ONLY_SERVER_PREFS). */
  enableScriptWorkflows: boolean;
  /** Settings › Experimental: Artifacts become pages (docs/features/unified-pages.md). */
  enableUnifiedPages: boolean;
  /** Michi reads a new revision of a CR waiting on the user's review by itself (off by default). */
  reviewAutoRead: boolean;
  /** Settings › Runtime & model › Your instructions: how agents should work with
   *  the user, given to new chats on every runtime. Empty: none. */
  userInstructions: string;
  /** Settings › Runtime & model › Prompt cache: how long a Claude chat stays
   *  cached between replies, asked for when its Claude process starts. */
  claudePromptCacheTtl: '1h' | '5m';
  /** Settings › Runtime & model › Claude subagent defaults: the model and effort of
   *  Claude's own subagents and workflow agents when nothing else names one.
   *  Empty: the CLI's default (the chat's model and effort). */
  claudeSubagentModel: string;
  claudeSubagentEffort: string;
  /** When true, suppress all UI motion (drawer slide-ins, pane animations,
   *  scroll-to-view). Acts as an app-level override on top of the OS-level
   *  `prefers-reduced-motion` media query. Default false. */
  reduceMotion: boolean;
  /** Shared backend permission setting. Per-chat choices live on durable nodes. */
  globalPermissions: boolean;
  permissionMode: ChatPermissionMode;
  /** Approve for me on top of the global Ask (Kiro V3). Mirrors the Backend. */
  permissionApproveForMe: boolean;
  /** Number of unpinned threads to show per workspace before "Show more".
   *  Must be ≥1. Default 5. */
  sidebarThreadLimit: number;
  /** Sparse maps of user-toggled expand state. Missing keys fall back to defaults
   *  computed by sidebarSelectors. Persists across sessions via the existing
   *  500ms debounce. */
  sidebarExpanded: {
    workspaces: Record<string, boolean>;
    threads: Record<string, boolean>;
    branches: Record<string, boolean>;
    /** Sidebar groups that are not a workspace, thread or branch (By project's
     *  Earlier group). Optional: older saved prefs have no such map. */
    groups?: Record<string, boolean>;
  };
  /** Sparse user-defined sidebar order for live workspaces. Project IDs not
   *  present here render first, sorted by createdAt DESC. IDs present here
   *  render after, in array order. Stale IDs (deleted/archived projects)
   *  are ignored at sort time, not pruned eagerly. */
  workspaceOrder: string[];
  /** Epoch ms when the user finished (or was migrated past) the first-run
   *  runtime/model setup. null = never completed → FirstRunSetup shows on a
   *  fresh install with no workspaces. Existing users (any workspace) are
   *  auto-migrated to "done" so upgrades don't pop the wizard. */
  onboardingCompletedAt: number | null;
  /** Every diff's layout, line wrapping and whitespace folding (DiffView): one choice for all. */
  diffLayout: DiffLayout;
  diffWrap: boolean;
  diffIgnoreWhitespace: boolean;
}

export const DEFAULT_PREFS: Prefs = {
  ...SERVER_PREF_DEFAULTS,
  showThoughts: true,
  terminalSidebarWidth: 252,
  panelWidths: {},
  sidebarTranslucency: 60,
  windowGlass: true,
  sidebarCollapsed: false,
  sidebarView: 'structure',
  singlePageMode: false,
  quoteMaxLines: 2,
  reduceMotion: false,
  globalPermissions: false,
  permissionMode: 'ask',
  permissionApproveForMe: false,
  sidebarExpanded: { workspaces: {}, threads: {}, branches: {} },
  sidebarThreadLimit: 5,
  workspaceOrder: [],
  onboardingCompletedAt: null,
  diffLayout: 'unified',
  diffWrap: false,
  diffIgnoreWhitespace: false,
};

/**
 * Where each pref is kept; a new pref does not compile until it picks one.
 * 'server': the backend's config.json (SERVER_PREF_KEYS), which every
 * browser takes when it loads, its own copy only caching them: what
 * Settings shows, unless it is meant per device. 'local': this browser
 * only. 'permissions': the backend's permission settings, which /prefs
 * reports and /permissions/settings writes.
 * @testonly
 */
export const PREF_STORAGE = {
  homeRecommendations: 'server',
  linkOpenTarget: 'server',
  showThoughts: 'local',
  terminalPalette: 'server',
  terminalAccentOverrides: 'server',
  uiFont: 'server',
  messageFont: 'server',
  messageFontSize: 'server',
  composerFontSize: 'server',
  phoneTextSize: 'server',
  codeBlockStyle: 'server',
  codeWrap: 'server',
  paneRules: 'server',
  terminalSidebarWidth: 'local',
  panelWidths: 'local',
  sidebarDensity: 'server',
  sidebarRowStyle: 'server',
  showSidebarTimestamps: 'server',
  sidebarTranslucency: 'local',
  cornerRadius: 'server',
  // Applied to this machine's macOS window; main also keeps it in userData.
  windowGlass: 'local',
  sidebarCollapsed: 'local',
  sidebarView: 'local',
  // A policy over the backend's data: the trash sweep deletes for good by it.
  trashTTLDays: 'server',
  focusDim: 'server',
  notifications: 'server',
  notificationSounds: 'server',
  defaultPaneWidth: 'server',
  paneWidthMode: 'server',
  singlePaneContentWidth: 'server',
  // Changes which panes a window shows, and the phone hides its switch.
  singlePageMode: 'local',
  digestEnabled: 'server',
  quoteMaxLines: 'local',
  enableKiroSidecarTitles: 'server',
  enableFollowUps: 'server',
  followUpCount: 'server',
  expandFollowUpsOnPhone: 'server',
  enableAgentRuns: 'server',
  enableScriptWorkflows: 'server',
  enableUnifiedPages: 'server',
  reviewAutoRead: 'server',
  userInstructions: 'server',
  claudePromptCacheTtl: 'server',
  claudeSubagentModel: 'server',
  claudeSubagentEffort: 'server',
  // Per device, like the OS reduced-motion setting it adds to.
  reduceMotion: 'local',
  globalPermissions: 'permissions',
  permissionMode: 'permissions',
  permissionApproveForMe: 'permissions',
  sidebarThreadLimit: 'local',
  sidebarExpanded: 'local',
  workspaceOrder: 'local',
  onboardingCompletedAt: 'local',
  // Split needs a wide window: a phone and a desktop each keep their own.
  diffLayout: 'local',
  diffWrap: 'local',
  diffIgnoreWhitespace: 'local',
} as const satisfies Record<keyof Prefs, 'server' | 'local' | 'permissions'>;

export function normalizeKiroSidecarTitlesPreference(value: unknown): boolean {
  return typeof value === 'boolean' ? value : DEFAULT_PREFS.enableKiroSidecarTitles;
}

export const CORNER_RADIUS_MAX = 12;

export function normalizeCornerRadius(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_PREFS.cornerRadius;
  return Math.min(CORNER_RADIUS_MAX, Math.max(0, Math.round(value)));
}

/** Pref → the three radius tokens. Inner shapes use half the outer radius so
 *  rows and buttons stay visibly nested inside their surface at any setting;
 *  larger containers use double. Pills and dots use --ui-radius-pill and
 *  never follow this pref. */
export function cornerRadiusVars(
  radius: number,
): { '--ui-radius': string; '--ui-radius-sm': string; '--ui-radius-lg': string } {
  const r = normalizeCornerRadius(radius);
  return { '--ui-radius': `${r}px`, '--ui-radius-sm': `${Math.round(r / 2)}px`, '--ui-radius-lg': `${r * 2}px` };
}

// Every dragged panel clamps to more than 160px; anything outside this range is not a drag.
const PANEL_MIN_STORED = 160;
const PANEL_MAX_STORED = 4000;
const isPanelLength = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= PANEL_MIN_STORED && value <= PANEL_MAX_STORED;

/** Keeps only lengths in range, so a bad entry falls back to the panel's default. */
function normalizePanelWidths(value: unknown): Partial<Record<string, number>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Partial<Record<string, number>> = {};
  for (const [key, width] of Object.entries(value)) if (isPanelLength(width)) out[key] = width;
  return out;
}

/** Also read by the first-frame script in index.html. */
export const PREFS_KEY = 'michi:v1:prefs';
const VALID_PALETTES: ReadonlySet<TerminalPalette> = new Set([
  'bone',
  'slate',
  'white',
  'monokai',
  'gruvbox',
  'black',
]);

const MESSAGE_FONT_OPTS: readonly MessageFont[] = ['Source Serif 4', 'Geist'];
const NOTIFICATION_LEVELS: readonly Prefs['notifications'][] = ['all', 'approval-only', 'off'];

type PermissionPrefs = Pick<Prefs, 'globalPermissions' | 'permissionMode' | 'permissionApproveForMe'>;

/** Permission fields of stored or backend prefs; the former bypass flag means global Trust. */
function normalizePermissionPrefs(raw: Record<string, unknown>): PermissionPrefs {
  const permissionMode = isChatPermissionMode(raw.permissionMode) ? raw.permissionMode : raw.bypassPermissions === true ? 'trust' : 'ask';
  return {
    globalPermissions: typeof raw.globalPermissions === 'boolean' ? raw.globalPermissions : raw.bypassPermissions === true,
    permissionMode,
    permissionApproveForMe: permissionMode === 'ask' && raw.permissionApproveForMe === true,
  };
}

/**
 * Stored preferences, this browser's or the backend's, as Prefs: legacy
 * fields migrated, out-of-range or unknown values replaced by their
 * defaults. PrefsProvider renders outside the app's error boundary, so a
 * value the UI cannot render must not get through.
 */
function normalizePrefs(parsed: Record<string, any>): Prefs {
  const merged = { ...DEFAULT_PREFS, ...parsed, ...normalizePermissionPrefs(parsed) };
  merged.homeRecommendations = typeof parsed.homeRecommendations === 'boolean' ? parsed.homeRecommendations : DEFAULT_PREFS.homeRecommendations;
  delete (merged as { bypassPermissions?: unknown }).bypassPermissions;
  merged.linkOpenTarget = merged.linkOpenTarget === 'external' ? 'external' : 'internal';
  merged.paneWidthMode = normalizePaneWidthMode(merged.paneWidthMode);
  if (![1, 2, 3].includes(merged.followUpCount)) merged.followUpCount = DEFAULT_PREFS.followUpCount;
  if (typeof merged.expandFollowUpsOnPhone !== 'boolean') merged.expandFollowUpsOnPhone = DEFAULT_PREFS.expandFollowUpsOnPhone;
  delete (merged as { theme?: string }).theme;
  if (!VALID_PALETTES.has(merged.terminalPalette)) {
    merged.terminalPalette = DEFAULT_PREFS.terminalPalette;
  }
  // Migrate legacy single `terminalAccent` field into per-palette overrides.
  if (
    !merged.terminalAccentOverrides ||
    typeof merged.terminalAccentOverrides !== 'object'
  ) {
    merged.terminalAccentOverrides = {};
  }
  if (typeof parsed.terminalAccent === 'string') {
    const paletteDefault = PALETTES[merged.terminalPalette as TerminalPalette].accent;
    if (parsed.terminalAccent !== paletteDefault) {
      merged.terminalAccentOverrides = {
        ...merged.terminalAccentOverrides,
        [merged.terminalPalette]: parsed.terminalAccent,
      };
    }
  }
  delete (merged as { terminalAccent?: string }).terminalAccent;
  // Drop legacy mono/prose font fields (replaced by uiFont).
  delete (merged as { terminalMonoFont?: string }).terminalMonoFont;
  delete (merged as { terminalProseFont?: string }).terminalProseFont;
  // Migrate legacy terminalRules object into the flat paneRules boolean.
  // Old shape: { panes, treeRows, ascii } — only `panes` survives.
  if (parsed.terminalRules && typeof parsed.terminalRules === 'object') {
    if (typeof parsed.terminalRules.panes === 'boolean') {
      merged.paneRules = parsed.terminalRules.panes;
    }
  }
  delete (merged as { terminalRules?: unknown }).terminalRules;
  // Drop legacy userBubbleStyle picker (the variant explorations are gone;
  // D is now the only user-bubble treatment, hardcoded in CSS).
  delete (merged as { userBubbleStyle?: unknown }).userBubbleStyle;
  // Drop the retired agent-block style picker ('line' is the only chrome).
  delete (merged as { agentBlockStyle?: unknown }).agentBlockStyle;
  delete (merged as { agentBlockStyleRevision?: unknown }).agentBlockStyleRevision;
  // Drop the retired Glass blur and Glass saturation knobs (the sidebar no longer blurs).
  delete (merged as { glassBlur?: unknown }).glassBlur;
  delete (merged as { glassSaturate?: unknown }).glassSaturate;
  // Drop the retired Sidebar edge padding (classic rows keep CLASSIC_INSET).
  delete (merged as { sidebarInset?: unknown }).sidebarInset;
  // Drop the retired Pane animation picker (soft-fade is the only entrance).
  delete (merged as { paneSpawnAnimation?: unknown }).paneSpawnAnimation;
  // Drop the retired message density: Density (sidebarDensity) spaces the messages too.
  delete (merged as { terminalDensity?: unknown }).terminalDensity;
  // Drop the retired Sidebar material: macOS vibrancy keeps main's 'under-window'.
  delete (merged as { sidebarVibrancy?: unknown }).sidebarVibrancy;
  // Drop the retired message font family and top fade height (no Settings row since 2026-04 / 2026-09).
  delete (merged as { fontFamily?: unknown }).fontFamily;
  delete (merged as { paneTopFadeHeight?: unknown }).paneTopFadeHeight;
  if (!UI_FONT_OPTS.includes(merged.uiFont as UiFont)) merged.uiFont = DEFAULT_PREFS.uiFont;
  if (!MESSAGE_FONT_OPTS.includes(merged.messageFont)) merged.messageFont = DEFAULT_PREFS.messageFont;
  if (!NOTIFICATION_LEVELS.includes(merged.notifications)) merged.notifications = DEFAULT_PREFS.notifications;
  if (!isMessageTextSize(merged.messageFontSize)) {
    merged.messageFontSize = DEFAULT_PREFS.messageFontSize;
  }
  if (typeof merged.composerFontSize !== 'number' || merged.composerFontSize < 11 || merged.composerFontSize > 28) {
    merged.composerFontSize = DEFAULT_PREFS.composerFontSize;
  }
  if (!PHONE_TEXT_SIZE_OPTS.includes(merged.phoneTextSize as PhoneTextSize)) {
    merged.phoneTextSize = DEFAULT_PREFS.phoneTextSize;
  }
  if (merged.codeBlockStyle !== 'hairline' && merged.codeBlockStyle !== 'header') {
    merged.codeBlockStyle = DEFAULT_PREFS.codeBlockStyle;
  }
  if (typeof merged.codeWrap !== 'boolean') {
    merged.codeWrap = DEFAULT_PREFS.codeWrap;
  }
  merged.enableKiroSidecarTitles = normalizeKiroSidecarTitlesPreference(
    merged.enableKiroSidecarTitles,
  );
  if (typeof merged.sidebarTranslucency !== 'number' || merged.sidebarTranslucency < 0 || merged.sidebarTranslucency > 100) {
    merged.sidebarTranslucency = DEFAULT_PREFS.sidebarTranslucency;
  }
  merged.cornerRadius = normalizeCornerRadius(merged.cornerRadius);
  if (typeof merged.windowGlass !== 'boolean') merged.windowGlass = DEFAULT_PREFS.windowGlass;
  if (
    merged.sidebarDensity !== 'compact' &&
    merged.sidebarDensity !== 'comfortable' &&
    merged.sidebarDensity !== 'airy'
  ) {
    merged.sidebarDensity = DEFAULT_PREFS.sidebarDensity;
  }
  merged.panelWidths = normalizePanelWidths(merged.panelWidths);
  // Drop the floating ⌘J card's size: the docked Companion panel keeps its own width.
  delete (merged as { assistantPanelSize?: unknown }).assistantPanelSize;
  if (!SIDEBAR_ROW_STYLES.includes(merged.sidebarRowStyle)) {
    merged.sidebarRowStyle = DEFAULT_PREFS.sidebarRowStyle;
  }
  if (typeof merged.showSidebarTimestamps !== 'boolean') {
    merged.showSidebarTimestamps = DEFAULT_PREFS.showSidebarTimestamps;
  }
  if (typeof merged.reduceMotion !== 'boolean') {
    merged.reduceMotion = DEFAULT_PREFS.reduceMotion;
  }
  if (typeof merged.notificationSounds !== 'boolean') {
    merged.notificationSounds = DEFAULT_PREFS.notificationSounds;
  }
  if (typeof merged.singlePageMode !== 'boolean') {
    merged.singlePageMode = DEFAULT_PREFS.singlePageMode;
  }
  if (typeof merged.digestEnabled !== 'boolean') merged.digestEnabled = DEFAULT_PREFS.digestEnabled;
  if (typeof merged.enableAgentRuns !== 'boolean') merged.enableAgentRuns = DEFAULT_PREFS.enableAgentRuns;
  if (typeof merged.enableScriptWorkflows !== 'boolean') merged.enableScriptWorkflows = DEFAULT_PREFS.enableScriptWorkflows;
  if (typeof merged.enableUnifiedPages !== 'boolean') merged.enableUnifiedPages = DEFAULT_PREFS.enableUnifiedPages;
  if (typeof merged.reviewAutoRead !== 'boolean') merged.reviewAutoRead = DEFAULT_PREFS.reviewAutoRead;
  if (typeof merged.userInstructions !== 'string') merged.userInstructions = DEFAULT_PREFS.userInstructions;
  if (merged.claudePromptCacheTtl !== '1h' && merged.claudePromptCacheTtl !== '5m') {
    merged.claudePromptCacheTtl = DEFAULT_PREFS.claudePromptCacheTtl;
  }
  if (typeof merged.claudeSubagentModel !== 'string') merged.claudeSubagentModel = DEFAULT_PREFS.claudeSubagentModel;
  if (typeof merged.claudeSubagentEffort !== 'string') merged.claudeSubagentEffort = DEFAULT_PREFS.claudeSubagentEffort;
  if (
    merged.singlePaneContentWidth !== null &&
    merged.singlePaneContentWidth !== undefined &&
    (typeof merged.singlePaneContentWidth !== 'number' ||
      merged.singlePaneContentWidth < 480 ||
      merged.singlePaneContentWidth > 1280)
  ) {
    merged.singlePaneContentWidth = DEFAULT_PREFS.singlePaneContentWidth;
  }
  if (
    !merged.sidebarExpanded ||
    typeof merged.sidebarExpanded !== 'object' ||
    !merged.sidebarExpanded.workspaces ||
    !merged.sidebarExpanded.threads ||
    !merged.sidebarExpanded.branches
  ) {
    merged.sidebarExpanded = { workspaces: {}, threads: {}, branches: {} };
  }
  if (
    !Array.isArray(merged.workspaceOrder) ||
    !merged.workspaceOrder.every((id: unknown) => typeof id === 'string')
  ) {
    merged.workspaceOrder = [];
  }
  if (
    merged.onboardingCompletedAt !== null &&
    typeof merged.onboardingCompletedAt !== 'number'
  ) {
    merged.onboardingCompletedAt = DEFAULT_PREFS.onboardingCompletedAt;
  }
  if (merged.diffLayout !== 'unified' && merged.diffLayout !== 'split') merged.diffLayout = DEFAULT_PREFS.diffLayout;
  if (typeof merged.diffWrap !== 'boolean') merged.diffWrap = DEFAULT_PREFS.diffWrap;
  if (typeof merged.diffIgnoreWhitespace !== 'boolean') merged.diffIgnoreWhitespace = DEFAULT_PREFS.diffIgnoreWhitespace;
  return merged;
}

type ServerPrefs = Partial<Pick<Prefs, ServerPrefKey>>;

/** The server prefs of `prefs`, for the keys `held` accepts. */
function serverPrefsOf(prefs: Prefs, held: (key: ServerPrefKey) => boolean = () => true): ServerPrefs {
  return Object.fromEntries(SERVER_PREF_KEYS.filter(held).map((key) => [key, prefs[key]]));
}

// By value: a copy read from localStorage holds its own {} of accent overrides.
const samePref = (a: unknown, b: unknown) => Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);

/** The values a save found held instead of the sent ones; none when it reported none. */
const conflictsOf = (outcome: PrefsSave): Record<string, unknown> => (outcome as Partial<PrefsSave>).conflicts ?? {};

/** The server prefs that differ from those the backend holds; null when none do. */
function unsavedServerPrefs(prefs: Prefs, saved: ServerPrefs): Record<string, unknown> | null {
  const keys = SERVER_PREF_KEYS.filter((key) => !(key in saved) || !samePref(saved[key], prefs[key]));
  return keys.length > 0 ? Object.fromEntries(keys.map((key) => [key, prefs[key]])) : null;
}

function readInitial(): Prefs {
  if (typeof window === 'undefined') return { ...DEFAULT_PREFS };
  const raw = window.localStorage.getItem(PREFS_KEY);
  if (!raw) return { ...DEFAULT_PREFS };
  try {
    return normalizePrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

// ── The chat notification level, as the backend keeps it (DESIGN-v2 §5.2) ──

/** After a write that did not get through, the next goes 2s later, the wait doubling to a minute. */
const CHAT_NOTIFICATION_LEVEL_RETRY_MIN_MS = 2_000;
const CHAT_NOTIFICATION_LEVEL_RETRY_MAX_MS = 60_000;

/**
 * Sends the level to the backend one write at a time, so the last level asked
 * for is the one it keeps (a slow write never lands after a newer one), and
 * nothing it already took is sent again. A write that did not get through is
 * tried again on a backoff timer while the provider is mounted (W3-F3-review
 * #3), and at once by retry() (the window regaining focus).
 */
function chatNotificationLevelSync(write: (level: ChatNotificationLevel) => Promise<ChatNotificationLevelWrite>) {
  let wanted: ChatNotificationLevel | null = null;
  let taken: ChatNotificationLevel | null = null;
  let writing = false;
  let failures = 0;
  let mounted = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  /** Times the next try of a write that did not get through (`again` is run). */
  const schedule = (again: () => void) => {
    if (!mounted || failures === 0 || writing || timer !== null) return;
    const wait = Math.min(CHAT_NOTIFICATION_LEVEL_RETRY_MAX_MS, CHAT_NOTIFICATION_LEVEL_RETRY_MIN_MS * 2 ** (failures - 1));
    timer = setTimeout(() => { timer = null; again(); }, wait);
  };
  const run = async (): Promise<void> => {
    if (writing) return;
    clearTimer();
    writing = true;
    try {
      while (wanted !== null && wanted !== taken) {
        const level = wanted;
        const result = await write(level);
        if (result === 'failed') {
          failures += 1;
          return;
        }
        failures = 0;
        // Saved, or a backend that will never take it: either way not sent again.
        taken = level;
      }
    } finally {
      writing = false;
      schedule(() => { void run(); });
    }
  };
  return {
    request(level: ChatNotificationLevel) { wanted = level; void run(); },
    retry() { if (failures > 0) void run(); },
    /** The provider mounted (again, under StrictMode): a pending retry is timed again. */
    start() { mounted = true; schedule(() => { void run(); }); },
    /** The provider unmounted: no timer outlives it. */
    stop() { mounted = false; clearTimer(); },
  };
}

/** How long the level settles (a backend hydration, a quick change of mind) before it is sent. */
const CHAT_NOTIFICATION_LEVEL_SYNC_MS = 500;

/** Each mounted provider's read of the backend's prefs (noteNotificationLevelChanged). */
const notificationLevelReaders = new Set<() => void>();

/**
 * The backend changed the user's level (Michi's companion_set_notifications,
 * `companion_changed` `notifications`, state/companion/companionFeed.ts):
 * every mounted provider reads its prefs again and takes the level.
 */
export function noteNotificationLevelChanged(): void {
  for (const read of notificationLevelReaders) read();
}

interface PrefsContextValue {
  prefs: Prefs;
  setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): void;
  setPermissionSettings(settings: ChatPermissionSettings): Promise<void>;
  /** Saves a server pref now and shows it once the backend took it (ST-33); false when it did not. */
  saveServerPref<K extends ServerPrefKey>(key: K, value: Prefs[K]): Promise<boolean>;
  /**
   * saveServerPref of a text the user writes whole (CHECKED_TEXT_PREFS): `changed`
   * when the backend held a text this window did not have. That text is shown
   * then, and saving again replaces it.
   */
  saveServerText<K extends ServerPrefKey>(key: K, value: Prefs[K]): Promise<'saved' | 'changed' | 'failed'>;
  /** saveServerPref of a pref only the Michi app may change (UI_ONLY_SERVER_PREFS), saying whether the backend refused it as not the app's. */
  saveUiOnlyServerPref<K extends ServerPrefKey>(key: K, value: Prefs[K]): Promise<UiOnlyPrefsWrite>;
  reset(): void;
  /** Reset only the terminal appearance fields to defaults. */
  resetTerminal(): void;
}

const PrefsContext = createContext<PrefsContextValue | null>(null);
// React 19 propagates an outer context change through nested providers of the
// same context, so sidebar contents read their shielded value from a separate one.
const SidebarContentPrefsContext = createContext<PrefsContextValue | null>(null);

/** Inside the sidebar shield, rows never subscribe to the outer prefs context. */
function usePrefsContext(): PrefsContextValue | null {
  return use(SidebarContentPrefsContext) ?? use(PrefsContext);
}

export function PrefsProvider({ children }: { children: React.ReactNode }) {
  const [prefs, setPrefs] = useState<Prefs>(readInitial);
  const hydratedFromBackend = useRef(false);
  const initialReadSettled = useRef(false);
  const refreshAfterInitialRead = useRef(false);
  const permissionWriteRevision = useRef(0);
  // Whether prefs.notifications is the user's level and may go to the backend (W3-F3-review #3):
  // this device had its own prefs, or the backend's were taken in, or the user picked one. Until
  // then the default would overwrite the level the backend keeps (an empty window whose /prefs
  // is slow or failed).
  const [levelKnown, setLevelKnown] = useState(false);
  // The backend's server prefs win; this browser's copy caches them and keeps its local prefs.
  const [hadLocal] = useState(() => typeof window !== 'undefined' && !!window.localStorage.getItem(PREFS_KEY));
  const initialPrefs = useRef(prefs).current;
  // GET /prefs: nothing goes to the backend before it answers.
  const [backendRead, setBackendRead] = useState<'pending' | 'read' | 'failed'>('pending');
  // Server prefs the backend holds, as far as this window knows; saves send the rest.
  const savedRef = useRef<ServerPrefs>({});
  // Why an unsaved server pref differs from savedRef, for PrefsWrite: a seed is this browser's
  // cached value for a pref the backend lacked at the first read; a failed value was sent once and
  // not saved, so sending it again is automatic. Anything else is a change made here.
  const seedsRef = useRef(new Map<ServerPrefKey, unknown>());
  const failedRef = useRef(new Map<ServerPrefKey, unknown>());
  // Bumped when a save of server prefs settles, so a read it overtook is not taken as newer.
  const serverWriteRevision = useRef(0);

  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  // A browser without a copy keeps none until it has read the backend's or
  // something changes here, so the next load reads the backend's again.
  const keepLocalCopy = hadLocal || backendRead === 'read' || prefs !== initialPrefs;
  const keepLocalCopyRef = useRef(keepLocalCopy);
  keepLocalCopyRef.current = keepLocalCopy;

  // The read below runs once per provider, so a StrictMode effect cleanup cannot own its guard.
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (hydratedFromBackend.current) return;
    hydratedFromBackend.current = true;
    const permissionRevision = permissionWriteRevision.current;
    fetchPrefs().then((remote) => {
      if (!mountedRef.current) return;
      initialReadSettled.current = true;
      if (refreshAfterInitialRead.current) {
        refreshAfterInitialRead.current = false;
        queueMicrotask(() => { if (mountedRef.current) window.dispatchEvent(new Event(CHAT_SETTINGS_CHANGED_EVENT)); });
      }
      // Once /prefs settled: this device's own level stands (DESIGN-v2 §5.2: the renderer's pref).
      if (hadLocal) setLevelKnown(true);
      // Unread (or overtaken by a permission change): send only what changes here.
      if (!remote || permissionRevision !== permissionWriteRevision.current) {
        savedRef.current = serverPrefsOf(initialPrefs);
        setBackendRead('failed');
        return;
      }
      const backend = normalizePrefs(remote);
      // A key the backend lacks counts as the default: this browser sends its
      // value only when it is not, so an untouched default does not become the
      // value every other browser takes.
      savedRef.current = serverPrefsOf(backend);
      if (hadLocal) {
        const shown = prefsRef.current;
        seedsRef.current = new Map(SERVER_PREF_KEYS.filter((key) => !(key in remote)
          && samePref(shown[key], initialPrefs[key]) && !samePref(initialPrefs[key], backend[key])).map((key) => [key, initialPrefs[key]]));
      }
      setPrefs((prev) => {
        const read = hadLocal
          ? { ...prev, ...normalizePermissionPrefs(remote), ...serverPrefsOf(backend, (key) => key in remote) }
          : backend;
        // A change made here before the answer is newer than the backend's.
        const changedHere = Object.fromEntries(Object.entries(prev).filter(([key, value]) => !Object.is(value, initialPrefs[key as keyof Prefs])));
        return { ...read, ...changedHere };
      });
      setBackendRead('read');
      setLevelKnown(true);
    });
  }, [hadLocal, initialPrefs]);

  useEffect(() => {
    let disposed = false;
    // Each server pref the backend holds that is not what this window last knew there (another
    // window, an agent, a machine whose settings were merged in): taken unless changed here since.
    // A value this window would only send automatically (a seed, a resend) is not such a change:
    // the backend no longer lacks the pref or holds its base, so it would refuse it. A change made
    // here and not saved yet stays, and goes over the value now known.
    const adoptServerPrefs = (remote: Record<string, unknown>) => {
      const backend = normalizePrefs(remote);
      const known = savedRef.current;
      // A key the backend lacks is a value no one chose there, not a change (a seed may still go).
      const changed = SERVER_PREF_KEYS.filter((key) => key in remote && !samePref(backend[key], known[key]));
      if (changed.length === 0) return;
      const yielding = new Map(changed.map((key) => [key, [known[key],
        ...[seedsRef.current, failedRef.current].filter((sent) => sent.has(key)).map((sent) => sent.get(key))]]));
      for (const key of changed) {
        seedsRef.current.delete(key);
        failedRef.current.delete(key);
      }
      savedRef.current = { ...known, ...serverPrefsOf(backend, (key) => changed.includes(key)) };
      setPrefs((prev) => {
        const taken = changed.filter((key) => (yielding.get(key) ?? []).some((value) => samePref(prev[key], value)));
        return taken.length > 0 ? { ...prev, ...serverPrefsOf(backend, (key) => taken.includes(key)) } : prev;
      });
    };
    let refreshSequence = 0;
    const refresh = () => {
      if (!initialReadSettled.current) {
        refreshAfterInitialRead.current = true;
        return;
      }
      const sequence = ++refreshSequence;
      const revision = permissionWriteRevision.current;
      const writes = serverWriteRevision.current;
      void fetchPrefs().then((remote) => {
        if (disposed || sequence !== refreshSequence || !remote) return;
        // A save settled meanwhile: this answer may be from before it, so it is read again.
        if (writes !== serverWriteRevision.current) {
          refresh();
          return;
        }
        adoptServerPrefs(remote);
        if (revision !== permissionWriteRevision.current) return;
        // An incomplete answer is not the backend's setting.
        if (typeof remote.globalPermissions !== 'boolean' || !isChatPermissionMode(remote.permissionMode)) return;
        const next = normalizePermissionPrefs(remote);
        setPrefs((prev) => prev.globalPermissions === next.globalPermissions && prev.permissionMode === next.permissionMode
          && prev.permissionApproveForMe === next.permissionApproveForMe ? prev : { ...prev, ...next });
      });
    };
    const onStorage = (event: StorageEvent) => { if (event.key === PREFS_KEY) refresh(); };
    window.addEventListener('focus', refresh);
    window.addEventListener(CHAT_SETTINGS_CHANGED_EVENT, refresh);
    window.addEventListener('storage', onStorage);
    notificationLevelReaders.add(refresh);
    return () => {
      disposed = true;
      window.removeEventListener('focus', refresh);
      window.removeEventListener(CHAT_SETTINGS_CHANGED_EVENT, refresh);
      window.removeEventListener('storage', onStorage);
      notificationLevelReaders.delete(refresh);
    };
  }, []);

  // The PrefsWrite of `unsaved`: each value as a seed, an automatic resend or an edit (seedsRef, failedRef),
  // with what this window took the backend to hold for the last two.
  const writeOf = useCallback((unsaved: Record<string, unknown>): PrefsWrite => {
    const parts: Required<PrefsWrite> = { edits: {}, auto: {}, seeds: {}, base: {} };
    for (const [key, value] of Object.entries(unsaved) as [ServerPrefKey, unknown][]) {
      if (seedsRef.current.has(key) && samePref(seedsRef.current.get(key), value)) {
        parts.seeds[key] = value;
        continue;
      }
      const resend = failedRef.current.has(key) && samePref(failedRef.current.get(key), value);
      (resend ? parts.auto : parts.edits)[key] = value;
      parts.base[key] = savedRef.current[key];
    }
    return Object.fromEntries(Object.entries(parts).filter(([, part]) => Object.keys(part).length > 0));
  }, []);

  // What a save of `sent` came to. Not saved: each value goes again with the next save, as a resend.
  // Saved: the backend holds each sent value, or for a conflict the value it held instead, which
  // is shown unless the pref changed here since.
  const settle = useCallback((sent: Record<string, unknown>, outcome: PrefsSave | null) => {
    const keys = Object.keys(sent) as ServerPrefKey[];
    if (!outcome) {
      for (const key of keys) if (!seedsRef.current.has(key)) failedRef.current.set(key, sent[key]);
      return;
    }
    for (const key of keys) {
      seedsRef.current.delete(key);
      failedRef.current.delete(key);
    }
    const conflicts = conflictsOf(outcome);
    const held = serverPrefsOf(normalizePrefs(conflicts), (key) => key in conflicts);
    serverWriteRevision.current += 1;
    savedRef.current = { ...savedRef.current, ...sent, ...held };
    if (Object.keys(held).length === 0) return;
    setPrefs((prev) => {
      const taken = Object.entries(held).filter(([key]) => samePref(prev[key as ServerPrefKey], sent[key]));
      return taken.length > 0 ? { ...prev, ...Object.fromEntries(taken) } : prev;
    });
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !keepLocalCopy) return;
    const handle = setTimeout(() => {
      try {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
      } catch (err) {
        console.warn('prefs persist failed:', err);
      }
      if (backendRead === 'pending') return;
      const unsaved = unsavedServerPrefs(prefs, savedRef.current);
      if (!unsaved) return;
      void savePrefs(writeOf(unsaved)).then((outcome) => settle(unsaved, outcome));
    }, 500);
    return () => clearTimeout(handle);
  }, [prefs, backendRead, keepLocalCopy, writeOf, settle]);

  // DESIGN-v2 §5.2: while no Michi window is open, the backend sends the approval, question and
  // reply notices this window would have, by this same level. It gets the level at start (once
  // known, see levelKnown) and on every change (W3: F3 → H); one that did not reach it goes again
  // on a backoff timer, and at once when the window is focused.
  const [levelSync] = useState(() => chatNotificationLevelSync(putChatNotificationLevel));
  useEffect(() => {
    const level = prefs.notifications;
    if (!levelKnown || !isChatNotificationLevel(level)) return undefined;
    const handle = setTimeout(() => levelSync.request(level), CHAT_NOTIFICATION_LEVEL_SYNC_MS);
    return () => clearTimeout(handle);
  }, [levelKnown, levelSync, prefs.notifications]);
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    levelSync.start();
    const retry = () => levelSync.retry();
    window.addEventListener('focus', retry);
    return () => {
      window.removeEventListener('focus', retry);
      levelSync.stop();
    };
  }, [levelSync]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const flush = () => {
      if (!keepLocalCopyRef.current) return;
      try {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefsRef.current));
      } catch { /* best-effort */ }
    };
    window.addEventListener('beforeunload', flush);
    return () => window.removeEventListener('beforeunload', flush);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    document.documentElement.setAttribute('data-terminal-palette', prefs.terminalPalette);
  }, [prefs.terminalPalette]);

  useEffect(() => {
    setAttentionPreferences({ level: prefs.notifications, sounds: prefs.notificationSounds });
  }, [prefs.notifications, prefs.notificationSounds]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    document.documentElement.style.setProperty('--message-body-size-base', `${prefs.messageFontSize}px`);
  }, [prefs.messageFontSize]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    document.documentElement.style.setProperty('--composer-body-size', `${prefs.composerFontSize}px`);
  }, [prefs.composerFontSize]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    document.documentElement.dataset.phoneText = prefs.phoneTextSize;
  }, [prefs.phoneTextSize]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    // 0..100 pref → 0..1 alpha. This is the sidebar's SOLIDNESS: higher pref =
    // more see-through = LOWER surface alpha. index.css reads this for both the
    // CSS-glass path and the native-vibrancy tint so one slider drives both.
    const solidAlpha = (1 - prefs.sidebarTranslucency / 100).toFixed(3);
    document.documentElement.style.setProperty('--term-sidebar-solid-alpha', solidAlpha);
  }, [prefs.sidebarTranslucency]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const s = document.documentElement.style;
    for (const [name, value] of Object.entries(cornerRadiusVars(prefs.cornerRadius))) s.setProperty(name, value);
  }, [prefs.cornerRadius]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    document.documentElement.setAttribute('data-code-block', prefs.codeBlockStyle);
  }, [prefs.codeBlockStyle]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    document.documentElement.setAttribute('data-code-wrap', prefs.codeWrap ? 'on' : 'off');
  }, [prefs.codeWrap]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    // Resolve preset → its face. index.css builds the sans stacks from
    // --ui-face, with the CJK tail of the nearest lang, so only the Latin
    // glyphs change between presets. Mono preset has no CJK tail —
    // CJK in mono looks broken, so we drop it.
    // --cjk-alias (index.css, fonts.css) draws CJK at full size ahead of system-ui.
    const plexMono = `'IBM Plex Mono', var(--cjk-alias), Menlo, ui-monospace, monospace`;
    // Each preset declares both its UI face and its paired mono stack.
    // Mono is used by code blocks, tool calls, tabular numbers — Geist
    // pairs with Geist Mono; the others fall back to IBM Plex Mono.
    const [face, monoStack]: [string, string] = (() => {
      switch (prefs.uiFont) {
        case 'IBM Plex Sans':
          return [`'IBM Plex Sans'`, plexMono];
        case 'Inter':
          return [`'Inter'`, plexMono];
        // 'Geist', the default. PrefsProvider is outside the error boundary: never throw here.
        default:
          return [`'Geist'`, `'Geist Mono', ${plexMono}`];
      }
    })();
    document.documentElement.style.setProperty('--ui-face', face);
    document.documentElement.style.setProperty('--font-mono', monoStack);
  }, [prefs.uiFont]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    // Message text follows the interface font (owner, 2026-11-24, Q14): the
    // body takes --ui-face (index.css builds --message-latin-font from it)
    // and code its paired mono, as the interface does. messageFont is no
    // longer read.
    const code = prefs.uiFont === 'IBM Plex Sans' || prefs.uiFont === 'Inter'
      ? `'IBM Plex Mono', 'Fira Mono', ui-monospace, SFMono-Regular, Menlo, monospace`
      : `'Geist Mono', var(--cjk-alias), 'IBM Plex Mono', Menlo, ui-monospace, monospace`;
    document.documentElement.style.setProperty('--message-code-font', code);
  }, [prefs.uiFont]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    document.documentElement.dataset.reduceMotion = prefs.reduceMotion ? 'on' : 'off';
  }, [prefs.reduceMotion]);

  const setPref = useCallback(<K extends keyof Prefs>(key: K, value: Prefs[K]) => {
    setPrefs((prev) => ({ ...prev, [key]: value }));
    if (key === 'notifications') setLevelKnown(true);
  }, []);

  const setPermissionSettings = useCallback(async (settings: ChatPermissionSettings) => {
    permissionWriteRevision.current += 1;
    const saved = await savePermissionSettings(settings).finally(() => { permissionWriteRevision.current += 1; });
    setPrefs((prev) => ({ ...prev, globalPermissions: saved.global, permissionMode: saved.mode, permissionApproveForMe: saved.mode === 'ask' && saved.approveForMe === true }));
  }, []);

  // A pref only the UI may change goes with this window's UI token (backend/src/routes/middleware/uiToken.ts).
  const saveUiOnlyServerPref = useCallback(async <K extends ServerPrefKey>(key: K, value: Prefs[K]) => {
    const write = await saveUiOnlyPrefs({ [key]: value });
    if (write !== 'saved') return write;
    serverWriteRevision.current += 1;
    savedRef.current = { ...savedRef.current, [key]: value };
    setPrefs((prev) => ({ ...prev, [key]: value }));
    return write;
  }, []);

  const saveServerText = useCallback(async <K extends ServerPrefKey>(key: K, value: Prefs[K]): Promise<'saved' | 'changed' | 'failed'> => {
    if (UI_ONLY_SERVER_PREFS.includes(key)) return await saveUiOnlyServerPref(key, value) === 'saved' ? 'saved' : 'failed';
    const outcome = await savePrefs({ edits: { [key]: value }, base: { [key]: savedRef.current[key] } });
    if (!outcome) return 'failed';
    seedsRef.current.delete(key);
    failedRef.current.delete(key);
    const conflicts = conflictsOf(outcome);
    const changed = key in conflicts;
    const shown = changed ? normalizePrefs({ [key]: conflicts[key] })[key] : value;
    serverWriteRevision.current += 1;
    savedRef.current = { ...savedRef.current, [key]: shown };
    setPrefs((prev) => ({ ...prev, [key]: shown }));
    return changed ? 'changed' : 'saved';
  }, [saveUiOnlyServerPref]);

  const saveServerPref = useCallback(async <K extends ServerPrefKey>(key: K, value: Prefs[K]) => (
    await saveServerText(key, value) === 'saved'
  ), [saveServerText]);

  const reset = useCallback(() => {
    setPrefs((prev) => ({ ...DEFAULT_PREFS, globalPermissions: prev.globalPermissions, permissionMode: prev.permissionMode, permissionApproveForMe: prev.permissionApproveForMe }));
    // The user reset everything: the default level is now theirs.
    setLevelKnown(true);
  }, []);

  const resetTerminal = useCallback(() => {
    setPrefs((prev) => ({
      ...prev,
      terminalPalette: DEFAULT_PREFS.terminalPalette,
      terminalAccentOverrides: { ...DEFAULT_PREFS.terminalAccentOverrides },
      uiFont: DEFAULT_PREFS.uiFont,
      messageFont: DEFAULT_PREFS.messageFont,
      messageFontSize: DEFAULT_PREFS.messageFontSize,
      composerFontSize: DEFAULT_PREFS.composerFontSize,
      phoneTextSize: DEFAULT_PREFS.phoneTextSize,
      codeBlockStyle: DEFAULT_PREFS.codeBlockStyle,
      codeWrap: DEFAULT_PREFS.codeWrap,
      paneRules: DEFAULT_PREFS.paneRules,
      paneWidthMode: DEFAULT_PREFS.paneWidthMode,
      defaultPaneWidth: DEFAULT_PREFS.defaultPaneWidth,
      terminalSidebarWidth: DEFAULT_PREFS.terminalSidebarWidth,
      panelWidths: {},
      sidebarDensity: DEFAULT_PREFS.sidebarDensity,
      sidebarRowStyle: DEFAULT_PREFS.sidebarRowStyle,
      cornerRadius: DEFAULT_PREFS.cornerRadius,
      reduceMotion: DEFAULT_PREFS.reduceMotion,
    }));
  }, []);

  const value = useMemo(
    () => ({ prefs, setPref, setPermissionSettings, saveServerPref, saveServerText, saveUiOnlyServerPref, reset, resetTerminal }),
    [prefs, setPref, setPermissionSettings, saveServerPref, saveServerText, saveUiOnlyServerPref, reset, resetTerminal],
  );

  return (
    <PrefsContext.Provider value={value}>{children}</PrefsContext.Provider>
  );
}

export function usePrefs(): PrefsContextValue {
  const v = usePrefsContext();
  if (!v) throw new Error('usePrefs must be used within a PrefsProvider');
  return v;
}

// The sidebar shell owns visibility. Its mounted contents always see an
// expanded sidebar, so toggling visibility does not invalidate every row.
const SidebarContentPrefs = React.memo(function SidebarContentPrefs({
  value,
  children,
}: {
  value: PrefsContextValue;
  children: React.ReactNode;
}) {
  const contentValue = useMemo(
    () => ({ ...value, prefs: { ...value.prefs, sidebarCollapsed: false } }),
    [value],
  );
  return <SidebarContentPrefsContext.Provider value={contentValue}>{children}</SidebarContentPrefsContext.Provider>;
}, (previous, next) => (
  previous.children === next.children &&
  previous.value.setPref === next.value.setPref &&
  previous.value.reset === next.value.reset &&
  previous.value.resetTerminal === next.value.resetTerminal &&
  (Object.keys(next.value.prefs) as (keyof Prefs)[]).every(
    (key) => key === 'sidebarCollapsed' || Object.is(previous.value.prefs[key], next.value.prefs[key]),
  )
));

export function SidebarContentPrefsProvider({ children }: { children: React.ReactNode }) {
  const value = usePrefs();
  return <SidebarContentPrefs value={value}>{children}</SidebarContentPrefs>;
}

/** A resizable drawer's or side column's saved width (e.g. for DrawerShell's
 *  `resize`). Null outside a PrefsProvider (isolated mounts): the panel keeps
 *  its fixed width. */
export function usePanelWidth(key: string): {
  width: number | undefined;
  set: (width: number) => void;
  reset: () => void;
} | null {
  const ctx = usePrefsContext();
  const widths = ctx?.prefs.panelWidths;
  const setPref = ctx?.setPref;
  const set = useCallback((width: number) => {
    setPref?.('panelWidths', { ...widths, [key]: Math.round(width) });
  }, [key, setPref, widths]);
  const reset = useCallback(() => {
    if (!widths || widths[key] === undefined) return;
    const rest = { ...widths };
    delete rest[key];
    setPref?.('panelWidths', rest);
  }, [key, setPref, widths]);
  return useMemo(() => (ctx ? { width: widths?.[key], set, reset } : null), [ctx, widths, key, set, reset]);
}

export interface DiffViewPrefs {
  layout: DiffLayout;
  wrap: boolean;
  ignoreWhitespace: boolean;
}

/**
 * Every diff's layout, wrapping and whitespace folding, and their setter. Outside a PrefsProvider
 * (isolated mounts) the choice lives in the calling component.
 */
export function useDiffViewPrefs(): DiffViewPrefs & { set(patch: Partial<DiffViewPrefs>): void } {
  const ctx = usePrefsContext();
  const [isolated, setIsolated] = useState<DiffViewPrefs>({
    layout: DEFAULT_PREFS.diffLayout,
    wrap: DEFAULT_PREFS.diffWrap,
    ignoreWhitespace: DEFAULT_PREFS.diffIgnoreWhitespace,
  });
  const setPref = ctx?.setPref;
  const layout = ctx ? ctx.prefs.diffLayout : isolated.layout;
  const wrap = ctx ? ctx.prefs.diffWrap : isolated.wrap;
  const ignoreWhitespace = ctx ? ctx.prefs.diffIgnoreWhitespace : isolated.ignoreWhitespace;
  const set = useCallback((patch: Partial<DiffViewPrefs>) => {
    if (!setPref) {
      setIsolated((previous) => ({ ...previous, ...patch }));
      return;
    }
    if (patch.layout !== undefined) setPref('diffLayout', patch.layout);
    if (patch.wrap !== undefined) setPref('diffWrap', patch.wrap);
    if (patch.ignoreWhitespace !== undefined) setPref('diffIgnoreWhitespace', patch.ignoreWhitespace);
  }, [setPref]);
  return useMemo(() => ({ layout, wrap, ignoreWhitespace, set }), [layout, wrap, ignoreWhitespace, set]);
}

/** Home also supports isolated previews outside the app provider. */
export function useHomeRecommendations(): boolean {
  return usePrefsContext()?.prefs.homeRecommendations ?? DEFAULT_PREFS.homeRecommendations;
}

/** Digest entry points render only when the Settings switch is on; isolated
 *  renders outside the provider follow the default (off). */
export function useDigestEnabled(): boolean {
  return usePrefsContext()?.prefs.digestEnabled ?? DEFAULT_PREFS.digestEnabled;
}

/** Page components follow the active palette, including standalone previews. */
export function usePagePalette(): TerminalPalette {
  return usePrefsContext()?.prefs.terminalPalette ?? 'bone';
}
