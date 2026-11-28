import { DEFAULT_COMPANION_NAME } from 'michi-shared';
import { SETTINGS_AREA_SECTIONS, type SettingsAreaSection } from '../../../state/shellArea';
import { CompanionGlyph } from '../companion/CompanionGlyph';
import {
  ArchiveIcon, BackupIcon, BellIcon, BrainIcon, ChartIcon, ClockIcon, CpuIcon, ExternalLinkIcon, FlagIcon, KeyboardIcon, PaletteIcon, ServerIcon,
  SkillIcon, SubagentIcon, TrashIcon, UpdateIcon, UserIcon, WorkflowIcon, type IconComponent,
} from '../icons';

/**
 * Settings pages, one topic each, shared by the phone list and the desktop
 * window. `section` is the older five-section grouping that requests and
 * tests still name (General holds several pages).
 */
export type SettingsPage =
  | 'account' | 'runtime' | 'companion' | 'memory' | 'skills' | 'delegation' | 'workflows' | 'machines' | 'appearance'
  | 'notifications' | 'links' | 'trash' | 'archived' | 'backup' | 'scheduled' | 'shortcuts' | 'update' | 'experimental';

export interface SettingsPageInfo {
  label: string;
  icon: IconComponent;
  section: SettingsAreaSection;
  /**
   * Shortcuts use the window layout, web clients can update their host,
   * and Links configures the desktop app's built-in browser.
   */
  only?: 'window' | 'web' | 'app';
  /** Only while this backend runs Agent Runs (agentStatus.customAgentsEnabled). */
  customAgents?: true;
  /** Only while Settings › Experimental › Workflows is on (server pref enableScriptWorkflows). */
  scriptWorkflows?: true;
}

export const SETTINGS_PAGES: Readonly<Record<SettingsPage, SettingsPageInfo>> = {
  runtime: { label: 'Runtime & model', icon: CpuIcon, section: 'runtime' },
  /**
   * Settings › <name> (DESIGN-v2 §1.5): the agent the user talks to, with
   * what used to be Settings › Meta agent as its Pages upkeep part. Its label
   * is the agent's name (settingsPageLabel); this one is the default name.
   */
  companion: { label: DEFAULT_COMPANION_NAME, icon: CompanionGlyph, section: 'meta-agent' },
  /** Memory on or off, and what agents remember across runtimes. */
  memory: { label: 'Memory', icon: BrainIcon, section: 'general' },
  /** The Michi skill library, and the skills each runtime finds on its own. */
  skills: { label: 'Skills', icon: SkillIcon, section: 'general' },
  /** Which subagent each kind of task goes to: your defaults, a workspace's, a chat's. */
  delegation: { label: 'Delegation', icon: SubagentIcon, section: 'general', customAgents: true },
  /** Workflow templates from the repo, the user and Michi, and which ones run without a plan card. */
  workflows: { label: 'Workflows', icon: WorkflowIcon, section: 'general', customAgents: true, scriptWorkflows: true },
  /** Connected machines, and phone access, which opens one of them on a phone. */
  machines: { label: 'Machines', icon: ServerIcon, section: 'general' },
  appearance: { label: 'Appearance', icon: PaletteIcon, section: 'appearance' },
  notifications: { label: 'Notifications', icon: BellIcon, section: 'general' },
  links: { label: 'Links', icon: ExternalLinkIcon, section: 'general', only: 'app' },
  /** Deleted threads, pages and workspaces, and how long Trash keeps threads. */
  trash: { label: 'Trash', icon: TrashIcon, section: 'data' },
  /** Threads and nodes archived out of the sidebar. */
  archived: { label: 'Archived', icon: ArchiveIcon, section: 'data' },
  backup: { label: 'Backup & restore', icon: BackupIcon, section: 'data' },
  scheduled: { label: 'Scheduled jobs', icon: ClockIcon, section: 'general' },
  shortcuts: { label: 'Keyboard shortcuts', icon: KeyboardIcon, section: 'general', only: 'window' },
  update: { label: 'Update', icon: UpdateIcon, section: 'general', only: 'web' },
  /** Who is signed in; the window lists it only for a signed-in user. */
  account: { label: 'Account', icon: UserIcon, section: 'general' },
  /** Switches for what this backend runs before it is ready for everyone. */
  experimental: { label: 'Experimental', icon: FlagIcon, section: 'general' },
};

/** A page's label as the navigation and its heading show it: Settings › <name> is called by the agent's name. */
export function settingsPageLabel(page: SettingsPage, name: string): string {
  return page === 'companion' ? name.trim() || DEFAULT_COMPANION_NAME : SETTINGS_PAGES[page].label;
}

/** The groups both layouts list, in order. The phone lists the account above them. */
export const SETTINGS_GROUPS: ReadonlyArray<{ title: string; pages: readonly SettingsPage[] }> = [
  { title: 'Agent', pages: ['runtime', 'companion', 'memory', 'skills', 'delegation', 'workflows'] },
  { title: 'Workspace', pages: ['machines', 'scheduled', 'links'] },
  { title: 'App', pages: ['appearance', 'notifications', 'shortcuts', 'update', 'account', 'experimental'] },
  { title: 'Data', pages: ['trash', 'archived', 'backup'] },
];

export function isSettingsPage(value: unknown): value is SettingsPage {
  return typeof value === 'string' && Object.hasOwn(SETTINGS_PAGES, value);
}

/** The page a request for one of the older sections opens; General opens on its first page. */
export function pageForSection(section: SettingsAreaSection): SettingsPage {
  switch (section) {
    case 'runtime': return 'runtime';
    case 'meta-agent': return 'companion';
    case 'appearance': return 'appearance';
    case 'data': return 'backup';
    case 'general': return 'machines';
  }
}

/** A request names a page, or one of the older sections ('meta-agent' opens Settings › <name>). */
export function settingsPageForRequest(value: unknown): SettingsPage | null {
  if (isSettingsPage(value)) return value;
  const section = SETTINGS_AREA_SECTIONS.find((item) => item.id === value);
  return section ? pageForSection(section.id) : null;
}

/** The heading of Settings › <name>'s part that was Settings › Meta agent: what Pages upkeep writes and reads. */
export const PAGES_UPKEEP_TITLE = 'Pages';

/** The row of Settings › <name> › Model that sets what check-ins and Pages upkeep run on. */
export const BACKGROUND_WORK_LABEL = 'Background work';

/**
 * The setting a request points at on its page, by the name the page shows
 * it under: the request's own `setting`, or, for the old Meta agent page
 * (asked for from Pages to change the runtime), Background work. Null when
 * it names none.
 */
export function settingsRevealForRequest(section: unknown, setting?: unknown): string | null {
  if (typeof setting === 'string' && setting.trim()) return setting.trim();
  return section === 'meta-agent' ? BACKGROUND_WORK_LABEL : null;
}
