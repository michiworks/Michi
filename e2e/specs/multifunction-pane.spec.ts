import { expect, test } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';

test('new pane opens an in-pane chooser and transforms the same slot', async ({ page }) => {
  await installMockApi(page);
  await bootWithWorkspace(page);
  await page.locator(COMPOSER_EDITOR).first().fill('open workbench');
  await page.getByRole('button', { name: /Send \(Enter\)/ }).click();
  await expect(page.locator('.terminal-dashboard')).toBeVisible();

  await page.getByRole('button', { name: 'New pane', exact: true }).click();
  const firstLauncher = page.locator('[data-pane-kind="launcher"]');
  await expect(firstLauncher).toHaveCount(1);
  const firstPaneId = await firstLauncher.getAttribute('data-pane-id');
  await expect(firstLauncher.getByRole('button', { name: 'Review' })).toBeVisible();
  await expect(firstLauncher.getByRole('button', { name: 'Files' })).toBeVisible();
  await firstLauncher.getByRole('button', { name: 'Terminal' }).click();
  // A browser has no Electron PTY: the pane uses a terminal the backend runs.
  await expect(page.locator(`[data-pane-id="${firstPaneId}"][data-pane-kind="terminal"][data-terminal-status]`)).toBeVisible();

  await page.getByRole('button', { name: 'New pane', exact: true }).click();
  const secondLauncher = page.locator('[data-pane-kind="launcher"]');
  const secondPaneId = await secondLauncher.getAttribute('data-pane-id');
  await secondLauncher.getByRole('button', { name: 'Files' }).click();
  await expect(page.locator(`[data-pane-id="${secondPaneId}"][data-pane-kind="files"]`)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Filter files' })).toBeVisible();
  await expect(page.getByText('Select a file from the workspace tree')).toBeVisible();

  await page.getByRole('button', { name: 'New pane', exact: true }).click();
  const sideChatLauncher = page.locator('[data-pane-kind="launcher"]');
  const paneWrappers = page.locator('.terminal-dashboard').locator(':scope > [data-node-id]');
  const paneCountBeforeSideChat = await paneWrappers.count();
  await sideChatLauncher.getByRole('button', { name: 'Blank branch' }).click();
  await expect(page.locator('[data-pane-kind="launcher"]')).toHaveCount(0);
  await expect(paneWrappers).toHaveCount(paneCountBeforeSideChat);

  await expect(page.locator('[data-pane-kind="terminal"]')).toHaveCount(1);
  await expect(page.locator('[data-pane-kind="files"]')).toHaveCount(1);

  // The keyboard: the chooser takes it on opening, and Esc closes it back to the +.
  const plus = page.getByRole('button', { name: 'New pane', exact: true });
  await plus.click();
  const keyLauncher = page.locator('[data-pane-kind="launcher"]');
  await expect(keyLauncher.getByRole('button', { name: 'Review' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(keyLauncher.getByRole('button', { name: 'Terminal' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-pane-kind="launcher"]')).toHaveCount(0);
  await expect(plus).toBeFocused();
  // The pane that took over does not take the focus back a moment later.
  await page.waitForTimeout(300);
  await expect(plus).toBeFocused();
});

test('a long reason for no terminals stays inside the pane', async ({ page }) => {
  await installMockApi(page);
  await page.route('**/api/terminals', route => route.fulfill({ json: {
    available: false, reason: 'unsupported', terminals: [],
    message: `Install Python 3.8 or newer, run npm run remote:install in /home/robin/.local/share/michi/devdesktop/releases/${'abcd1234'.repeat(10)}, then restart Michi.`,
  } }));
  await bootWithWorkspace(page);
  await page.locator(COMPOSER_EDITOR).first().fill('open workbench');
  await page.getByRole('button', { name: /Send \(Enter\)/ }).click();
  await page.getByRole('button', { name: 'New pane', exact: true }).click();
  const launcher = page.locator('[data-pane-kind="launcher"]');
  const terminal = launcher.getByRole('button', { name: 'Terminal' });
  await expect(terminal).toContainText('Unavailable on this machine');
  await terminal.click();
  const note = launcher.getByRole('note');
  await expect(note).toBeVisible();
  const chooser = (await launcher.getByRole('group', { name: 'Choose pane type' }).boundingBox())!;
  for (const part of [terminal, note]) {
    const box = (await part.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(chooser.x + chooser.width + 0.5);
  }
  expect(await note.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  await page.screenshot({ path: test.info().outputPath('terminal-unavailable.png') });
});

test('Browser button opens a matching pinned pane with a standard topbar caption', async ({ page }) => {
  // The button exists only in the desktop app, so stand in for its native surface.
  await page.addInitScript(() => {
    (window as any).electron = {
      browserCreate: async (surfaceId: string, _project: string, url: string) => ({ surfaceId, url, title: 'Browser', loading: false, canGoBack: false, canGoForward: false }),
      browserSetBounds: () => {}, browserDestroy: () => {},
    };
  });
  await installMockApi(page);
  await bootWithWorkspace(page);
  await page.locator(COMPOSER_EDITOR).first().fill('browser pane');
  await page.getByRole('button', { name: /Send \(Enter\)/ }).click();
  await page.getByRole('button', { name: 'Browser', exact: true }).click();
  const dock = page.locator('[data-browser-dock]');
  const browser = dock.locator('[data-pane-kind="browser"]');
  await expect(browser).toBeVisible();
  await expect(page.locator('[data-pane-kind="launcher"]')).toHaveCount(0);
  await expect(page.locator('.terminal-dashboard [data-pane-kind="browser"]')).toHaveCount(0);
  const strip = page.locator('.terminal-dashboard');
  await expect.poll(async () => {
    const chat = await strip.locator(':scope > [data-node-id]').first().boundingBox();
    const web = await browser.boundingBox();
    return Math.abs(chat!.width - web!.width);
  }).toBeLessThan(2);
  const caption = page.locator('[data-browser-caption-host]');
  await expect(caption.getByText('Browser', { exact: true })).toBeVisible();
  await expect.poll(async () => {
    const chatCaption = await page.locator('[data-pane-caption-viewport]').boundingBox();
    const webCaption = await caption.boundingBox();
    return Math.abs(chatCaption!.y - webCaption!.y);
  }).toBeLessThan(1);
  await expect.poll(async () => {
    const chat = await strip.boundingBox();
    const web = await browser.boundingBox();
    return Math.abs(chat!.y - web!.y);
  }).toBeLessThan(1);
  await page.screenshot({ path: test.info().outputPath('browser-pane.png') });
  // Reopening focuses the existing pane, without spawning tabs or a chooser.
  await page.getByRole('button', { name: 'Browser', exact: true }).click();
  await expect(page.locator('[data-pane-kind="browser"]')).toHaveCount(1);
  await caption.getByText('Browser', { exact: true }).hover();
  await caption.getByRole('button', { name: 'Close Browser' }).click();
  await expect(dock).toHaveCount(0);
  await expect.poll(async () => {
    const pane = await strip.locator(':scope > [data-node-id]').first().boundingBox();
    const available = await strip.boundingBox();
    return Math.abs(pane!.width - available!.width);
  }).toBeLessThan(2);
  await page.getByRole('button', { name: 'Browser', exact: true }).click();
  await expect(browser).toBeVisible();
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: 'New pane', exact: true }).click();
    await page.locator('[data-pane-kind="launcher"]').getByRole('button', { name: 'Terminal' }).click();
  }
  const before = await dock.boundingBox();
  await strip.evaluate(el => { el.scrollLeft = 0; });
  await expect.poll(() => dock.boundingBox()).toEqual(before);
  await strip.evaluate(el => { el.scrollLeft = el.scrollWidth; });
  await expect.poll(() => strip.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  await expect.poll(() => dock.boundingBox()).toEqual(before);
  await expect.poll(async () => {
    const body = await strip.boundingBox();
    const header = await page.locator('[data-pane-caption-viewport]').boundingBox();
    return Math.abs(body!.width - header!.width);
  }).toBeLessThan(2);
  await caption.getByText('Browser', { exact: true }).hover();
  await caption.getByRole('button', { name: 'Close Browser' }).click();
  await expect(dock).toHaveCount(0);
});
