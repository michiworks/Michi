import { DEFAULT_COMPANION_NAME } from 'michi-shared';
import { SETTINGS_AREA_SECTIONS, type SettingsAreaSection } from '../../../state/shellArea';
import { CompanionGlyph } from '../companion/CompanionGlyph';
import {
  ArchiveIcon, BackupIcon, BellIcon, BrainIcon, ChartIcon, ClockIcon, CpuIcon, ExternalLinkIcon, FlagIcon, HourglassIcon, KeyboardIcon, PaletteIcon, ServerIcon,
  SkillIcon, SubagentIcon, TrashIcon, UpdateIcon, UserIcon, type IconComponent,
} from '../icons';

/**
 * Settings pages, one topic each, shared by the phone list and the desktop
 * window. `section` is the older five-section grouping that requests and
 * tests still name (General holds several pages).
 */
export type SettingsPage =
  | 'account' | 'runtime' | 'companion' | 'memory' | 'delegation' | 'skills' | 'machines' | 'appearance'
  | 'notifications' | 'links' | 'trash' | 'archived' | 'backup' | 'scheduled' | 'time' | 'shortcuts' | 'update' | 'experimental';

export interface SettingsPageInfo {
  label: string;
  icon: IconComponent;
  section: SettingsAreaSection;
  /**
   * Shortcuts use the window layout, web clients can update their host,
   * and Links configures the desktop app's built-in browser.
   */
  only?: 'window' | 'web' | 'app';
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
  /** Whether chats hand work to agents, and which one each kind of task goes to: your defaults, a workspace's, a chat's. */
  delegation: { label: 'Agents', icon: SubagentIcon, section: 'general' },
  /** Workflows, the Michi skill library, and the skills each runtime finds on its own. */
  skills: { label: 'Skills', icon: SkillIcon, section: 'general' },
  /** Connected machines, and phone access, which opens one of them in a browser. */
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
  /** How long each thread, Page, mock or file was in front of the user. */
  time: { label: 'Time', icon: HourglassIcon, section: 'general' },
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
  { title: 'Agent', pages: ['runtime', 'companion', 'memory', 'delegation', 'skills', 'scheduled'] },
  { title: 'App', pages: ['machines', 'links', 'appearance', 'notifications', 'shortcuts', 'update', 'account', 'experimental'] },
  { title: 'Data', pages: ['trash', 'archived', 'backup', 'time'] },
];

/** The title of the group a page is listed under ("App" for Appearance). */
export function settingsGroupTitle(page: SettingsPage): string {
  return SETTINGS_GROUPS.find((group) => group.pages.includes(page))?.title ?? '';
}

/** The pages this window lists, in order: the app's or the browser's own. */
export function shownSettingsPages({ app }: { app: boolean }): SettingsPage[] {
  return SETTINGS_GROUPS.flatMap((group) => group.pages).filter((id) => {
    if (!isSettingsPage(id)) return false;
    const info = SETTINGS_PAGES[id];
    if (info.only === 'web' && app) return false;
    return info.only !== 'app' || app;
  });
}

/** A page available in this build, including requests from outside Settings. */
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

/** The group of Settings › Skills that was a page of its own, 'workflows'. */
export const WORKFLOWS_TITLE = 'Workflows';

/**
 * A request names a page, or one of the older sections ('meta-agent' opens
 * Settings › <name>) or pages ('workflows' opens Skills, which has them now).
 */
export function settingsPageForRequest(value: unknown): SettingsPage | null {
  if (isSettingsPage(value)) return value;
  if (value === 'workflows') return 'skills';
  const section = SETTINGS_AREA_SECTIONS.find((item) => item.id === value);
  return section ? pageForSection(section.id) : null;
}

/** The heading of Settings › <name>'s part that was Settings › Meta agent: what Pages upkeep writes and reads. */
export const PAGES_UPKEEP_TITLE = 'Pages';

/** The row of Settings › <name> › Model that sets what check-ins and Pages upkeep run on. */
export const BACKGROUND_WORK_LABEL = 'Check-ins and Pages upkeep';

/**
 * The setting a request points at on its page, by the name the page shows
 * it under: the request's own `setting`, or, for the old Meta agent page
 * (asked for from Pages to change the runtime), that row, and for the old
 * Workflows page, that group. Null when it names none.
 */
export function settingsRevealForRequest(section: unknown, setting?: unknown): string | null {
  if (typeof setting === 'string' && setting.trim()) return setting.trim();
  if (section === 'workflows') return WORKFLOWS_TITLE;
  return section === 'meta-agent' ? BACKGROUND_WORK_LABEL : null;
}
