import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';
import { areaButton, leaveSettings, openSettings, selectSettingsSection } from '../fixtures/shell';

const evidence = resolve('.artifacts/settings-drawer');

for (const palette of ['bone', 'monokai']) test(`global Settings opens as a window over the page in ${palette}`, async ({ page }) => {
  mkdirSync(evidence, { recursive: true });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await installMockApi(page, { custom: async route => {
    if (new URL(route.request().url()).pathname === '/api/prefs' && route.request().method() === 'GET') {
      await route.fulfill({ json: { prefs: { onboardingCompletedAt: 1, terminalPalette: palette, reduceMotion: true } } });
      return true;
    }
    return false;
  } });
  await bootWithWorkspace(page, 'Settings drawer');
  const originalPage = await page.locator('.terminal-topbar').getAttribute('data-page');
  const originalCrumb = await page.locator('.terminal-topbar-breadcrumb').allTextContents();
  const content = await page.locator('.terminal-content-col').elementHandle();
  await openSettings(page, 'Appearance');
  const drawer = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(drawer).toHaveAttribute('aria-modal', 'true');
  // Its search starts with focus, and its pages sit in groups beside the page.
  const search = drawer.getByRole('searchbox', { name: 'Search settings' });
  const sections = drawer.getByRole('navigation', { name: 'Settings sections' });
  await page.evaluate(() => document.fonts.ready);
  // The search field and page title share one header row across the two columns.
  await expect.poll(async () => {
    const field = (await drawer.locator('.settings-window__search').boundingBox())!;
    const heading = (await drawer.getByRole('heading', { level: 1, name: 'Appearance', exact: true }).boundingBox())!;
    return Math.abs(field.y + field.height / 2 - heading.y - heading.height / 2);
  }).toBeLessThanOrEqual(1);
  await expect(sections.getByRole('group', { name: 'App' }).getByRole('button', { name: 'Machines', exact: true })).toBeVisible();
  await expect(sections.getByRole('button', { name: 'Keyboard shortcuts', exact: true })).toBeVisible();
  await expect(drawer.getByRole('complementary', { name: 'Preview' })).toBeVisible();
  await expect(areaButton(page, 'settings')).toHaveAttribute('aria-expanded', 'true');
  await expect(areaButton(page, 'conversations')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.terminal-topbar')).toHaveAttribute('data-page', originalPage!);
  expect(await page.locator('.terminal-topbar-breadcrumb').allTextContents()).toEqual(originalCrumb);
  // A window centred over the page, not a drawer at its edge. At 1440 there is no
  // room beside a 960px window (that takes 1504px), so the preview is inside it.
  const bounds = (await drawer.boundingBox())!;
  expect(bounds.width).toBe(960);
  expect(Math.abs(bounds.x + bounds.width / 2 - 720)).toBeLessThanOrEqual(1);
  const preview = (await drawer.getByRole('complementary', { name: 'Preview' }).boundingBox())!;
  expect(preview.x).toBeGreaterThanOrEqual(bounds.x);
  expect(preview.x + preview.width).toBeLessThanOrEqual(bounds.x + bounds.width);
  expect(bounds.y).toBeGreaterThan(0);
  expect(bounds.y + bounds.height).toBeLessThan(1000);
  await page.screenshot({ path: resolve(evidence, `global-settings-${palette}.png`) });

  // Searching finds a setting on another page; picking it opens that page and marks it.
  await search.fill('notify');
  await drawer.getByRole('region', { name: 'Search results' }).getByRole('button', { name: /Notifications/ }).first().click();
  await expect(drawer.getByRole('heading', { level: 1, name: 'Notifications', exact: true })).toBeVisible();
  await expect(search).toHaveValue('');
  await search.fill('composer size');
  await page.keyboard.press('Enter');
  await expect(drawer.getByRole('slider', { name: 'Composer size' })).toBeInViewport();
  await expect(drawer.locator('[data-search-hit]')).toHaveCount(1);
  // Escape clears a query before it closes the window.
  await search.fill('zzz');
  await expect(drawer.getByRole('status')).toHaveText('No settings match “zzz”.');
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(drawer).toBeVisible();
  await page.screenshot({ path: resolve(evidence, `global-settings-search-${palette}.png`) });

  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(areaButton(page, 'settings')).toBeFocused();
  expect(await content!.evaluate(element => element.isConnected)).toBe(true);
  await page.keyboard.press('ControlOrMeta+,');
  await expect(drawer).toBeVisible();
  await page.keyboard.press('ControlOrMeta+,');
  await expect(drawer).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  // Settings › Meta agent is Settings › <name> now (DESIGN-v2 §1.5).
  await openSettings(page, 'Michi');
  // A phone shows the chosen section alone; its header Back returns to the list.
  await expect(drawer.getByRole('heading', { level: 1, name: 'Michi', exact: true })).toBeVisible();
  await expect(drawer.getByRole('navigation', { name: 'Settings sections' })).toBeHidden();
  await expect(drawer.getByRole('button', { name: 'Open sidebar', exact: true })).toHaveCount(0);
  const narrow = await drawer.boundingBox();
  expect(narrow!.width).toBe(390);
  expect(await drawer.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  const settingsContent = drawer.locator('.terminal-settings-content');
  expect(await settingsContent.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: resolve(evidence, `global-settings-narrow-${palette}.png`) });
  // The list has one row per page, grouped, each a finger-sized target; a
  // phone has no keyboard shortcuts page.
  await drawer.locator('.ui-overlay-header').getByRole('button', { name: 'Back', exact: true }).click();
  const list = drawer.getByRole('navigation', { name: 'Settings sections' });
  await expect(list).toBeVisible();
  const machines = list.getByRole('group', { name: 'App' }).getByRole('button', { name: 'Machines', exact: true });
  await expect(machines).toBeVisible();
  expect((await machines.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(list.getByRole('button', { name: /shortcuts/i })).toHaveCount(0);
  expect(await drawer.locator('.terminal-settings-sidebar').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: resolve(evidence, `global-settings-narrow-list-${palette}.png`) });
  // Trash is a page of Settings: it opens in the drawer, and Back returns to the list.
  await list.getByRole('button', { name: 'Trash', exact: true }).click();
  await expect(drawer.getByRole('heading', { level: 1, name: 'Trash', exact: true })).toBeVisible();
  await drawer.locator('.ui-overlay-header').getByRole('button', { name: 'Back', exact: true }).click();
  await expect(list).toBeVisible();
  await leaveSettings(page);
  expect(errors).toEqual([]);
});

test('a desktop browser can open Update from Settings or search and check the serving machine', async ({ page }) => {
  const revision = 'a'.repeat(40);
  const status = { supported: true, branch: 'dev', current: { version: '1.0.0', revision }, job: null };
  await installMockApi(page, { custom: async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/self-update') await route.fulfill({ json: status });
    else if (path === '/api/self-update/check' && route.request().method() === 'POST') {
      await route.fulfill({ json: { ...status, state: 'current', latest: revision, commits: [], total: 0, checkedAt: new Date().toISOString() } });
    } else return false;
    return true;
  } });
  await bootWithWorkspace(page, 'Web update');
  const settings = await openSettings(page);
  await settings.getByRole('group', { name: 'App', exact: true }).getByRole('button', { name: 'Update', exact: true }).click();
  const check = settings.getByRole('button', { name: 'Check for updates' });
  await expect(check).toBeVisible();
  await settings.getByRole('searchbox').fill('check for updates');
  await settings.getByRole('region', { name: 'Search results' }).getByRole('button', { name: /App › Update/ }).click();
  await check.click();
  await expect(settings.getByText('Up to date with dev (aaaaaaa).')).toBeVisible();
});

test('a stalled settings category does not block Appearance or category navigation', async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let requested = false;
  await page.route(/\/(?:rail\/GeneralTopicPage\.tsx|assets\/GeneralTopicPage-[^/]+\.js)(?:\?.*)?$/, async route => {
    requested = true;
    await pending;
    await route.continue();
  });
  try {
    await installMockApi(page);
    await bootWithWorkspace(page, 'Settings loading');
    await openSettings(page, 'Appearance');
    const drawer = page.getByRole('dialog', { name: 'Settings', exact: true });
    await expect(drawer.getByText('Palette', { exact: true })).toBeVisible();
    // The idle prefetch may request the chunk before this visit does; either waits on the stall.
    await selectSettingsSection(page, 'Notifications');
    await expect.poll(() => requested).toBe(true);
    await expect(drawer.getByRole('status', { name: 'Loading' })).toBeVisible();
    await selectSettingsSection(page, 'Appearance');
    await expect(drawer.getByText('Palette', { exact: true })).toBeVisible();
    await expect(drawer.getByRole('status')).toHaveCount(0);
  } finally {
    release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('an OS-reduced Settings search hit keeps its accent outline until the marker clears', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await installMockApi(page);
  await bootWithWorkspace(page, 'Settings search hit');
  await openSettings(page, 'Appearance');
  await page.evaluate(() => document.documentElement.removeAttribute('data-reduce-motion'));
  const search = page.getByRole('searchbox', { name: 'Search settings' });
  await search.fill('composer size');
  await search.press('Enter');
  const hit = page.locator('[data-search-hit]');
  await expect(hit).toHaveCSS('animation-name', 'none');
  expect(await hit.evaluate(el => getComputedStyle(el).outlineColor)).not.toBe('rgba(0, 0, 0, 0)');
  await expect(hit).toHaveCount(0);
});
