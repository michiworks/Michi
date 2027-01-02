import { DEFAULT_COMPANION_NAME } from 'michi-shared';
import { shortcutGroups } from '../pages/settings/ShortcutsPane';
import { HIDE_DOCK_LABEL, KEEP_RUNNING_LABEL, OPEN_AT_LOGIN_LABEL, TRAY_LABEL, TRAY_SECTION_TITLE } from '../pages/settings/residencyCopy';
import { PAGES_UPKEEP_TITLE, WORKFLOWS_TITLE, isSettingsPage, settingsPageLabel, type SettingsPage } from './settingsPages';

/**
 * One setting the Settings window can find. `label` is the setting's name as
 * its page shows it, so a result can reveal it on that page; `keywords` hold
 * other words people search with (preference keys, option names).
 */
export interface SettingsSearchEntry {
  page: SettingsPage;
  /** The group heading the setting sits under on its page. */
  group?: string;
  label: string;
  description?: string;
  keywords?: readonly string[];
  /** Shown only where the window can be see-through (the macOS app's vibrancy). */
  vibrancy?: true;
  /** Only shown when this runtime is selected for new chats. */
  runtime?: string;
  /** Shown only while Settings › Agents › Use agents is on. */
  agents?: true;
}

const entries = (page: SettingsPage, group: string | undefined, items: ReadonlyArray<Omit<SettingsSearchEntry, 'page' | 'group'>>) =>
  items.map((item) => ({ page, group, ...item }));

/** Words people search Settings › <name> with: what it was called before v2, and the shortcut that opens it. */
const AGENT_WORDS = ['companion', 'assistant', '⌘j', 'cmd+j', 'check-in'] as const;
const UPKEEP_WORDS = ['meta agent', 'pages upkeep', 'maintenance'] as const;

/**
 * Every setting the window can find, with the agent's `name` where a page
 * shows it (its shortcuts, and the switch that turns it on and off). The
 * other entries of Settings › <name> hold no name, so the same labels find
 * their rows whatever it is called.
 */
export function settingsSearchIndex(name: string): SettingsSearchEntry[] {
  return [
    ...entries('runtime', 'Model', [
      { label: 'New chats', description: 'Runtime, model and thinking effort.',
        keywords: ['runtime', 'model', 'provider', 'claude', 'kiro', 'codex', 'pi', 'crew', 'agent', 'thinking', 'reasoning', 'effort', 'low', 'high', 'max'] },
      { label: 'Native Resume', description: 'Reopen chats in the runtime’s own session.', keywords: ['resume', 'session'] },
      { label: 'Native Fork', description: 'Branch chats in the runtime’s own session.', keywords: ['fork', 'branch', 'session'] },
      { label: 'Prompt cache', runtime: 'claude', description: 'One-hour cache writes cost more.',
        keywords: ['cache', 'prompt cache', 'ttl', 'claude', '1 hour', '5 minutes', 'latency', 'cost'] },
    ]),
    ...entries('runtime', 'Chats', [
      { label: 'Your instructions', description: 'How agents work with you, in every new chat on every runtime.',
        keywords: ['instructions', 'system prompt', 'custom instructions', 'preferences', 'style', 'tone', 'rules'] },
      { label: 'Explore further', keywords: ['suggestions', 'follow up', 'follow-up questions', 'count'] },
      { label: 'Expand on phone', keywords: ['follow up', 'explore further', 'mobile', 'collapsed'] },
      { label: 'Dictation language', description: 'Automatic, or one language to go faster.', keywords: ['dictation', 'voice', 'speech', 'mic', 'microphone', 'language', '听写', '语音'] },
      { label: 'Use global permissions', description: 'One permission mode for all chats, or one per chat.', keywords: ['permissions', 'ask', 'trust', 'yolo', 'approve', 'approval'] },
    ]),
    ...entries('runtime', 'Claude subagent defaults', [
      { label: 'Model', description: 'For subagents and workflow agents that don’t choose their own.', keywords: ['subagent', 'agent', 'workflow', 'claude', 'sonnet', 'opus', 'haiku'] },
      { label: 'Effort', description: 'Subagent reasoning effort; Default follows the chat.', keywords: ['subagent', 'effort', 'thinking', 'xhigh', 'max', 'speed'] },
    ]),
    ...entries('runtime', 'Web search', [{ label: 'Search provider', description: 'Searches run from the backend.', keywords: ['web', 'search', 'jina', 'api key'] }]),
    // The page's first section has its name: a path leaves it out, as it does the page's own title.
    ...entries('companion', undefined, [
      { label: name, description: 'Check-ins, Pages upkeep and checks of your sources.',
        keywords: [...AGENT_WORDS, ...UPKEEP_WORDS, 'turn on', 'turn off', 'enable', 'disable', 'pause', 'resume', 'stop', 'start', 'quiet'] },
      { label: 'Name', description: 'What you call it on its button, in messages, notifications and Settings.', keywords: [...AGENT_WORDS, 'rename', 'display name'] },
      { label: 'Auto-continue your chats', description: 'Carry on a turn that stopped at a limit or failed for a moment.',
        keywords: ['auto-continue', 'continue', 'step limit', 'max tokens', 'retry'] },
    ]),
    ...entries('companion', 'Model', [
      { label: 'Conversations', description: 'Same as Settings › Runtime & model.', keywords: [...AGENT_WORDS, 'runtime', 'model'] },
      { label: 'Check-ins and Pages upkeep', description: 'What check-ins and Pages upkeep run on: the same as conversations, or a runtime, model and reasoning of their own.', keywords: [...AGENT_WORDS, ...UPKEEP_WORDS, 'background work', 'runtime', 'model', 'custom', 'reasoning', 'effort'] },
    ]),
    ...entries('companion', 'Instructions', [
      { label: 'Your rules', description: 'What it must always follow.', keywords: [...AGENT_WORDS, 'instructions', 'rules'] },
      { label: 'Working notes', description: 'What it is following for you, its plans and guesses; edit, keep or clear them.', keywords: [...AGENT_WORDS, 'memory', 'notes', 'working notes'] },
      { label: 'Goals', description: 'What you are working toward.', keywords: [...AGENT_WORDS, 'goals', 'progress'] },
    ]),
    ...entries('companion', PAGES_UPKEEP_TITLE, [
      { label: PAGES_UPKEEP_TITLE, description: 'Keeps your workspace overviews and the summary in Pages up to date.', keywords: [...AGENT_WORDS, ...UPKEEP_WORDS] },
      { label: 'Keep workspace overviews up to date', description: 'Each workspace’s Overview page.', keywords: [...UPKEEP_WORDS, 'workspace homes', 'home page', 'overview'] },
      { label: 'Keep the summary in Pages up to date', description: 'The summary at the top of Pages.', keywords: [...UPKEEP_WORDS, 'pages home', 'summary'] },
      { label: 'First read', description: 'How far back Pages upkeep reads a workspace the first time.', keywords: [...UPKEEP_WORDS, 'first run', 'days', 'history'] },
      { label: 'Recommendations on Home', description: 'Off shows only the composer, even with a custom Home page.', keywords: ['home', 'pages recommendations', 'recommendations', 'suggestions', 'composer'] },
      { label: 'Components', description: 'Built-in blocks and the reusable components of each workspace.', keywords: ['pages', 'blocks', 'component library', 'custom component', 'widgets'] },
    ]),
    ...entries('memory', 'Memory', [
      { label: 'Use memory', description: 'Michi remembers what you tell it.', keywords: ['remember', 'memories', 'forget', 'turn off'] },
      { label: 'Learn from conversations', description: 'Save what your finished conversations say about you, in the background. Off by default.', keywords: ['automatic memory', 'extraction', 'background', 'learn', 'memories'] },
      { label: 'Your memories', description: 'What agents remember, by topic: search, add, edit, move or delete memories.', keywords: ['remember', 'preferences', 'conventions', 'forget', 'topics', 'about the user', 'profile', 'summary', 'rebuild', 'global', 'workspace', 'imported'] },
      { label: 'Delete all memories', description: 'Every saved memory and About the user. Conversations stay.', keywords: ['reset', 'clear', 'erase', 'forget everything'] },
    ]),
    ...entries('delegation', undefined, [
      { label: 'Use agents', description: 'Whether chats hand work to agents and run workflows.',
        keywords: ['delegation', 'delegate tasks', 'agent runs', 'workflows', 'subagents', 'experimental', 'turn on', 'turn off', '委派'] },
      { label: 'Ask before multi-step work', description: 'Each workflow waits for Start, except ones you trust.',
        keywords: ['workflows need approval', 'plan card', 'experimental'] },
      { label: 'Applies to', agents: true, description: 'Your defaults, this workspace’s policy or this chat’s.', keywords: ['delegation', 'delegate tasks', 'use these routes', 'subagent', 'policy', 'scope', '委派'] },
      { label: 'Routes', agents: true, description: 'Which runtime and model each kind of task goes to, and what it may change.', keywords: ['delegation', 'rules', 'profiles', 'task class', 'research', 'execution', 'worktree', 'read-only', 'codex', 'ultrafast', 'speed', 'tier', 'subagent', '委派'] },
      { label: 'Built-in subagents', agents: true, description: 'Allow each runtime’s own subagents, or have agents use the routes.', keywords: ['delegation', 'claude subagents', 'task tool', 'agent tool', 'redirect', 'native', 'spawn agent'] },
      { label: 'Limits', agents: true, description: 'Agents at once, and the time, attempts and tokens each may use.', keywords: ['delegation', 'agent runs', 'concurrency', 'timeout', 'tokens', 'attempts', 'budget'] },
      { label: 'Notes for the agent', agents: true, description: 'How to tell one kind of task from another.', keywords: ['delegation', 'guidance', 'instructions'] },
    ]),
    ...entries('skills', undefined, [
      { label: WORKFLOWS_TITLE, agents: true, description: 'Steps several agents take, from this repo, your folder and Michi; run one with /name.',
        keywords: ['workflow', 'library', 'template', 'recipe', 'script', 'slash', 'trust', 'revoke', 'plan card'] },
      { label: 'Library', description: 'Create, edit, rename, turn off or delete your own skills.',
        keywords: ['skill', 'SKILL.md', 'slash', 'commands', 'new skill', 'instructions', 'enabled'] },
      { label: 'Runtime skills', description: 'The skills each runtime finds on its own, read only.', keywords: ['skill', 'plugin', 'project skills'] },
    ]),
    ...entries('machines', 'Connected machines', [
      { label: 'Connected machines', description: 'Work locally or connect a remote machine.', keywords: ['remote', 'ssh', 'server', 'connect remote', 'tunnel'] },
      { label: KEEP_RUNNING_LABEL, description: 'Scheduled jobs, phone access and notifications go on after you quit.', keywords: ['background', 'service', 'login', 'launchagent', 'scheduled', 'quit', 'local'] },
    ]),
    ...entries('machines', 'Requests from other machines', [
      { label: 'Ask before other machines start tasks', description: 'Approve new chats, agents and scheduled jobs on this machine.', keywords: ['cross-machine', 'approval', 'remote requests', '跨机器', '审批'] },
    ]),
    ...entries('machines', 'Phone access', [
      { label: 'Phone access', keywords: ['phone access', 'web access', 'open in a browser', 'open on your phone', 'mobile', 'qr', 'tunnel', 'tailscale', 'sign-in link', 'connect phone'] },
    ]),
    ...entries('appearance', 'Theme', [
      { label: 'Palette', description: 'Bone, Slate, White, Monokai, Gruvbox or Black.', keywords: ['theme', 'dark', 'light', 'bone', 'slate', 'white', 'monokai', 'gruvbox', 'black', 'color', 'theme.palette'] },
      { label: 'Accent', keywords: ['accent hue', 'highlight', 'color', 'colour', 'rust', 'theme.accent'] },
    ]),
    ...entries('appearance', 'Reading', [
      { label: 'Density', keywords: ['sidebar density', 'message density', 'spacing', 'compact', 'comfortable', 'airy', 'theme.sidebarDensity'] },
      { label: 'Text size', keywords: ['font size', 'message size', 'bigger', 'smaller', 'theme.messageFontSize'] },
      { label: 'Show thoughts', description: 'Thinking and plan blocks in replies, on this device.', keywords: ['thinking', 'reasoning', 'plan', 'thoughts'] },
      { label: 'Reduce motion', description: 'Also shows streamed text as it arrives.', keywords: ['animation', 'motion', 'a11y.reduceMotion', 'accessibility'] },
    ]),
    ...entries('appearance', 'Panes', [
      { label: 'Single-page mode', description: 'One pane at a time; the thread’s other panes become tabs.', keywords: ['tabs', 'panes', 'layout.singlePage'] },
      { label: 'Dim unfocused panes', keywords: ['dim', 'focus dimming', 'unfocused', 'panes', 'theme.focusDim'] },
      { label: 'Dim strength', keywords: ['dim', 'focus dimming', 'unfocused', 'strength', 'theme.focusDim'] },
      { label: 'Pane width mode', keywords: ['panes', 'width', 'layout.paneWidthMode'] },
      { label: 'Default pane width', keywords: ['panes', 'width', 'layout.paneWidth'] },
    ]),
    ...entries('appearance', 'Advanced', [
      { label: 'Interface font', keywords: ['font', 'typeface', 'geist', 'inter', 'plex', 'message font', 'theme.uiFont'] },
      { label: 'Composer size', keywords: ['font size', 'text size', 'theme.composerFontSize'] },
      { label: 'Sidebar timestamps', keywords: ['sidebar', 'time', 'last active', 'theme.sidebarTimestamps'] },
      { label: 'Window glass', description: 'Turn off if drawers or the command palette flicker.', keywords: ['vibrancy', 'transparent', 'translucent', 'see-through', 'flicker', 'macos', 'theme.windowGlass'], vibrancy: true },
      { label: 'Sidebar glass', keywords: ['glass', 'translucency', 'transparent', 'opacity', 'reset', 'default', 'glass defaults', 'theme.sidebarTranslucency'] },
      { label: 'Single-pane reading width', keywords: ['reading', 'width', 'layout.singlePaneWidth'] },
    ]),
    ...entries('notifications', undefined, [
      { label: 'Notify me', description: 'One level for every notification: all, only when something needs you, or off.', keywords: ['notifications', 'notify', 'alerts', 'approval', 'questions', 'needs you', ...AGENT_WORDS] },
      { label: 'Sounds', description: 'A short tone when an agent needs you or finishes.', keywords: ['notification sounds', 'sound', 'audio', 'chime', 'tone', 'beep'] },
    ]),
    ...entries('notifications', TRAY_SECTION_TITLE, [
      { label: TRAY_SECTION_TITLE, description: 'Stay in the menu bar, and notify you while no window is open.', keywords: ['tray', 'menu bar', 'notification area', 'windows closed', 'dock'] },
      { label: TRAY_LABEL, description: 'Closing the last window keeps Michi running.', keywords: ['tray', 'menu bar', 'notification area', 'resident'] },
      { label: HIDE_DOCK_LABEL, keywords: ['dock', 'macos'] },
      { label: OPEN_AT_LOGIN_LABEL, keywords: ['startup', 'login', 'windows'] },
    ]),
    ...entries('links', 'Browser', [
      { label: 'Open links in', description: 'Michi Browser or your system browser.', keywords: ['browser', 'links', 'open_url', 'external'] },
    ]),
    ...entries('trash', 'Cleanup', [
      { label: 'Delete automatically', description: 'How long Trash keeps deleted threads.', keywords: ['trash', 'retention', 'auto delete', 'purge', 'days', 'ttl', 'deleted'] },
      { label: 'Empty Trash', description: 'Permanently delete everything in Trash.', keywords: ['trash', 'purge', 'clear', 'deleted'] },
    ]),
    ...entries('trash', undefined, [
      { label: 'Deleted items', description: 'Restore deleted threads, pages and workspaces.', keywords: ['trash', 'restore', 'undelete', 'recover', 'bin'] },
    ]),
    ...entries('archived', undefined, [
      { label: 'Archived threads', description: 'Unarchive threads and chats, or move them to Trash.', keywords: ['archive', 'unarchive', 'hidden'] },
    ]),
    ...entries('backup', undefined, [
      { label: 'Backup & restore', description: 'Export chosen workspaces, conversations and Agent data, or restore them.', keywords: ['export', 'import', 'restore', 'json', 'tool output'] },
    ]),
    ...entries('scheduled', 'Background', [
      { label: 'Default scheduled job thread', description: 'One ongoing thread, or a new thread each run.', keywords: ['scheduled', 'jobs', 'cron'] },
      { label: 'Agents in scheduled runs', keywords: ['jobs', 'agent runs', 'subagents'] },
    ]),
    ...entries('time', undefined, [
      { label: 'Time spent', description: 'How long each thread, Page or mock was in front of you.', keywords: ['time', 'hours', 'tracking', 'focus'] },
    ]),
    ...entries('update', undefined, [
      { label: 'Michi on this machine', keywords: ['check for updates', 'update now', 'version', 'revision'] },
    ]),
    ...entries('shortcuts', 'Composer', [{ label: 'Dictate', keywords: ['dictation', 'microphone', 'hold', 'toggle'] }]),
    ...shortcutGroups(name).flatMap((group) => group.bindings.map((binding) => ({
      page: 'shortcuts' as const, group: group.title, label: binding.label, description: binding.keys, keywords: ['shortcut', 'keyboard'],
    }))),
    ...entries('account', undefined, [{ label: 'Account', description: 'Who is signed in, and Sign out.', keywords: ['sign out', 'email'] }]),
    ...entries('experimental', undefined, [
    ]),
  ];
}

export interface SettingsSearchResult extends SettingsSearchEntry {
  /** "App › Appearance › Advanced": where the setting is. */
  path: string;
}

const normalize = (value: string) => value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');

/** Pages whose settings sit in one group: the page does not show that group's title, so a path leaves it out too. */
const SINGLE_GROUP_PAGES: ReadonlySet<SettingsPage> = (() => {
  const groups = new Map<SettingsPage, Set<string | undefined>>();
  for (const entry of settingsSearchIndex(DEFAULT_COMPANION_NAME)) groups.set(entry.page, (groups.get(entry.page) ?? new Set()).add(entry.group));
  return new Set([...groups].filter(([, names]) => names.size === 1).map(([page]) => page));
})();

/**
 * Settings whose name, description, page or keywords contain every word of
 * the query, names first: a name that starts with the query, then one that
 * contains it, then the rest. Settings that need the window's vibrancy, or
 * agents turned on, are left out without it, as their pages leave them out.
 */
export function searchSettings(query: string, pages: readonly SettingsPage[], groupOf: (page: SettingsPage) => string,
  { name = DEFAULT_COMPANION_NAME, vibrancy = false, runtime, agents = false }: { name?: string; vibrancy?: boolean; runtime?: string; agents?: boolean } = {}): SettingsSearchResult[] {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const allowed = new Set(pages);
  const scored: Array<{ result: SettingsSearchResult; score: number; order: number }> = [];
  settingsSearchIndex(name).forEach((entry, order) => {
    if (!isSettingsPage(entry.page) || !allowed.has(entry.page) || (entry.vibrancy && !vibrancy) || (entry.agents && !agents)) return;
    if (entry.runtime && entry.runtime !== runtime) return;
    const page = settingsPageLabel(entry.page, name);
    const label = normalize(entry.label);
    const haystack = normalize([entry.label, entry.description, page, entry.group, ...(entry.keywords ?? [])].filter(Boolean).join(' '));
    if (!words.every((word) => haystack.includes(word))) return;
    const phrase = words.join(' ');
    const score = label.startsWith(phrase) ? 0 : label.includes(phrase) ? 1 : words.every((word) => label.includes(word)) ? 2 : 3;
    const shownGroup = entry.group && entry.group !== page && entry.group !== entry.label && !SINGLE_GROUP_PAGES.has(entry.page) ? entry.group : null;
    const path = [groupOf(entry.page), page, shownGroup].filter(Boolean).join(' › ');
    scored.push({ result: { ...entry, path }, score, order });
  });
  return scored.sort((a, b) => a.score - b.score || a.order - b.order).map(({ result }) => result);
}
