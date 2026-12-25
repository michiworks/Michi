import type { Locator, Page } from '@playwright/test';

/**
 * The conversation composers' editors: not the agent's panel's (one panel in
 * every area, DESIGN-v2 §1.2; `.meta-chat-panel` is the retired Spaces window).
 */
export const COMPOSER_EDITOR = '[contenteditable="true"]:not(.meta-chat-panel *):not(.companion-panel *)';

/** A conversation composer (Home, a pane, Digest), not the agent's panel's. */
export const CONVERSATION_COMPOSER = '.terminal-composer:not(.meta-chat-panel *):not(.companion-panel *)';

export function composerEditor(scope: Page | Locator): Locator {
  return scope.locator(COMPOSER_EDITOR);
}

/**
 * The command palette's row for `label` itself, not a longer command that
 * starts with it ("Map as doc"): the label is followed only by its shortcut.
 */
export function paletteRow(page: Page, label: string): Locator {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return page.getByRole('dialog', { name: 'Command palette' })
    .getByRole('listitem')
    .filter({ hasText: new RegExp(`^${escaped}(?![ a-z])`) });
}

/** Opens the shared palette through Search, including the phone's drawer entry. */
export async function openThreadView(page: Page, view: 'map' | 'digest'): Promise<void> {
  const search = page.getByRole('button', { name: 'Search', exact: true });
  if (!(await search.isVisible())) {
    await page.getByRole('button', { name: 'Open sidebar', exact: true }).click();
  }
  await search.click();
  const label = view === 'map' ? 'Map' : 'Thread digest';
  await page.getByPlaceholder('Find or do anything').fill(label);
  await paletteRow(page, label).click();
}

export type ShellArea = 'conversations' | 'spaces' | 'scheduled' | 'settings';

/** One of the left rail's area buttons. Its accessible name carries its badge, so match by area. */
export function areaButton(page: Page, area: ShellArea): Locator {
  return page.getByRole('navigation', { name: 'Areas' }).locator(`button[data-area="${area}"]`);
}

export async function openArea(page: Page, area: ShellArea): Promise<void> {
  const button = areaButton(page, area);
  // A narrow window has no rail: its area tabs live in the sidebar overlay.
  const openSidebar = page.getByRole('button', { name: 'Open sidebar', exact: true });
  await button.or(openSidebar).first().waitFor();
  if (!(await button.isVisible())) await openSidebar.click();
  await button.click();
}

/** A Settings page, or one of the older sections whose names specs still use. */
export type SettingsSection = 'General' | 'Runtime (global)' | 'Memory' | 'Components' | 'Appearance' | 'Data & backup'
  | 'Runtime & model' | 'Machines' | 'Notifications' | 'Links' | 'Trash' | 'Archived' | 'Backup & restore'
  | 'Scheduled jobs' | 'Time' | 'Keyboard shortcuts' | 'Account' | 'Michi';

/** The global Settings (a window, or a drawer on a phone), separate from a Space's own settings. */
export function settingsMain(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Settings', exact: true }).locator('.terminal-settings');
}

/** The Settings header control: × for the window, Back on a phone. */
function settingsHeaderButton(page: Page, name: 'Close' | 'Back'): Locator {
  return page.getByRole('dialog', { name: 'Settings', exact: true }).locator('.ui-overlay-header button, .settings-window__close').and(page.getByRole('button', { name, exact: true }));
}

/**
 * The page that holds what an older section is opened for: General's
 * machines, the global runtime and backup. Pages named like their section
 * need no entry (Pages upkeep's settings are Settings › <name>: 'Michi'
 * in these mocks).
 */
const PAGE_FOR_SECTION: Partial<Record<SettingsSection, SettingsSection>> = {
  General: 'Machines',
  'Runtime (global)': 'Runtime & model',
  'Data & backup': 'Backup & restore',
};

/** True when Settings fills a phone screen and shows its list and a page one at a time. */
async function settingsIsStacked(page: Page): Promise<boolean> {
  return (await settingsMain(page).getAttribute('data-stacked')) !== null;
}

/**
 * Opens a Settings page from its navigation. A phone shows one level at a
 * time, so from a page its header Back returns to the list first; there Data
 * & backup stays on the list, whose Data group holds Trash, Archived and backup.
 */
export async function selectSettingsSection(page: Page, section: SettingsSection): Promise<void> {
  const nav = settingsMain(page).getByRole('navigation', { name: 'Settings sections' });
  const heading = settingsMain(page).getByRole('heading', { level: 1 });
  await nav.or(heading).filter({ visible: true }).first().waitFor();
  const stacked = await settingsIsStacked(page);
  if (stacked && !(await nav.isVisible())) await settingsHeaderButton(page, 'Back').click();
  if (stacked && section === 'Data & backup') {
    await nav.getByRole('group', { name: 'Data' }).waitFor();
    return;
  }
  const target = PAGE_FOR_SECTION[section] ?? section;
  await nav.getByRole('button', { name: target, exact: true }).click();
  await settingsMain(page).getByRole('heading', { level: 1, name: target, exact: true }).waitFor();
}

/**
 * Opens the global Settings, then the given page from its navigation.
 */
export async function openSettings(page: Page, section?: SettingsSection): Promise<Locator> {
  const main = settingsMain(page);
  if (!(await main.isVisible())) await openArea(page, 'settings');
  await main.waitFor();
  if (section) await selectSettingsSection(page, section);
  return main;
}

/**
 * Dismisses Settings and leaves the underlying page where it was. A phone's
 * Back steps from a section to the list before it closes.
 */
export async function leaveSettings(page: Page): Promise<void> {
  const close = settingsHeaderButton(page, 'Close');
  const back = settingsHeaderButton(page, 'Back');
  await close.or(back).first().waitFor();
  if (await close.isVisible()) await close.click();
  else {
    const nav = settingsMain(page).getByRole('navigation', { name: 'Settings sections' });
    if (!(await nav.isVisible())) { await back.click(); await nav.waitFor(); }
    await back.click();
  }
  await settingsMain(page).waitFor({ state: 'detached' });
}

/**
 * Opens a conversation from the Conversations sidebar, as Home no longer lists
 * recent threads. A collapsed wide sidebar opens for the click and collapses
 * again; the narrow overlay closes by itself once a thread opens.
 */
/**
 * The Michi panel's header: its one row (the face, the name, Chat and Today,
 * ⋯ and ×). It stands in the top bar while the panel is docked beside the
 * page, outside the panel's own element, and in the panel over the page (a
 * narrow window), so specs find it here, not inside the panel.
 */
export function companionHead(page: Page): Locator {
  return page.locator('header.companion-head');
}

/**
 * The phone drawer while it is open or on its way out. Closed, it stays
 * mounted off screen, parked (data-parked, aria-hidden, content-visibility:
 * hidden), so "closed" is none of these.
 */
export function shownPhoneDrawer(page: Page): Locator {
  return page.locator('aside.terminal-sidebar:not([data-parked])');
}

export async function openThreadFromSidebar(page: Page, name: string): Promise<void> {
  const row = page.locator('.terminal-sidebar').getByText(name, { exact: true }).first();
  const open = page.getByRole('button', { name: 'Open sidebar', exact: true });
  await row.or(open).first().waitFor();
  if (!(await open.isVisible()) && await row.isVisible()) {
    await row.click();
    return;
  }
  // A narrow window renders no sidebar until its overlay opens.
  const wideCollapsed = (await page.locator('.terminal-sidebar[data-collapsed]').count()) > 0;
  await open.click();
  await row.click();
  if (wideCollapsed) await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
}

/**
 * Every element drawn with a backdrop filter. A backdrop filter reads the
 * page already drawn behind it, in the middle of the window's own frame, so
 * the desktop Dashboard and its overlays carry none (docs/design/motion.md
 * MO-16). An element without a box (display: none) draws nothing and does not
 * count; a surface that is still fading out does.
 */
export function liveBackdropFilters(page: Page): Promise<string[]> {
  return page.evaluate(() => Array.from(document.querySelectorAll('*'))
    .filter(element => getComputedStyle(element).backdropFilter !== 'none' && element.checkVisibility())
    .map(element => `${element.tagName.toLowerCase()}.${element.getAttribute('class') ?? ''} ${getComputedStyle(element).backdropFilter}`));
}
