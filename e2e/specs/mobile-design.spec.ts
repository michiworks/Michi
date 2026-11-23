import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

async function boot(page: Page, palette = 'bone', reduceMotion = false) {
  await installMockApi(page);
  await page.addInitScript(({ palette, reduceMotion }) => {
    const now = Date.now();
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:prefs', JSON.stringify({
      onboardingCompletedAt: 1, terminalPalette: palette, reduceMotion,
      sidebarView: 'structure', sidebarCollapsed: false,
      sidebarExpanded: { workspaces: { design: true }, threads: {}, branches: {} },
    }));
    localStorage.setItem('michi:v1:state', JSON.stringify({
      version: 6, activeProjectId: 'design',
      projects: [{ id: 'design', name: 'Research journal', createdAt: now, chatIds: ['root'],
        edges: [], artifacts: [], activeTreeId: 'tree',
        trees: [{ id: 'tree', rootNodeId: 'root', name: 'A quieter way to work', createdAt: now, lastActiveAt: now }] }],
      nodes: { root: { nodeId: 'root', projectId: 'design', chatId: null, kind: 'chat', title: 'A quieter way to work',
        status: 'idle', messagesLoaded: true, followUps: [], messages: [
          { id: 'message', role: 'assistant', text: '## Make room for the thought\n\nA conversation can become a working landscape.', toolCalls: [], createdAt: now },
        ] } },
    }));
    sessionStorage.setItem('michi:panes:open', '{}');
    sessionStorage.setItem('michi:panes:focus', '{}');
  }, { palette, reduceMotion });
  await page.goto('/');
  await expect(page.locator('.home-page')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
}

test('Home adapts to desktop, phone and a short window without clipping its composer', async ({ page }, info) => {
  await boot(page);
  for (const [width, height] of [[1440, 900], [768, 900], [390, 844], [320, 568], [900, 500]]) {
    await page.setViewportSize({ width, height });
    const composer = page.locator('.home-compose .terminal-composer');
    await expect(composer).toBeVisible();
    const bounds = await composer.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ animations: 'disabled', path: info.outputPath(`home-${width}.png`) });
  }
});

test('narrow toolbar retains view navigation, keyboard escape and focus', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await boot(page);
  // The view toolbar acts on a conversation on screen; Home has none.
  await openThreadFromSidebar(page, 'A quieter way to work');
  const trigger = page.getByRole('button', { name: 'Workspace views', exact: true });
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const map = page.getByRole('button', { name: 'Map', exact: true });
  await expect(map).toBeVisible();
  await map.focus();
  await map.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(map).toBeHidden();
  await trigger.click();
  await page.screenshot({ animations: 'disabled', path: info.outputPath('mobile-views.png') });
  await expect(page.getByRole('button', { name: 'Overview', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Map', exact: true }).click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toBeFocused();
  await expect(page.locator('.terminal-topbar')).toHaveAttribute('data-page', 'map');
});

test('system reduced motion also disables the narrow toolbar entrance', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await boot(page);
  await openThreadFromSidebar(page, 'A quieter way to work');
  await page.getByRole('button', { name: 'Workspace views', exact: true }).click();
  const durations = await page.getByRole('group', { name: 'Workspace view controls' }).evaluate((el) => (
    getComputedStyle(el).transitionDuration.split(',').map((value) => Number.parseFloat(value))
  ));
  expect(Math.max(...durations)).toBeLessThan(0.001);
});

test('placeholder is not draft content and clearing restores the empty state', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await boot(page);
  const editor = page.getByRole('textbox', { name: 'Message' });
  const placeholder = page.locator('.mention-editor-placeholder');
  await expect(placeholder).toBeVisible();
  await expect(editor).toHaveText('');
  await editor.fill('A real question');
  await expect(placeholder).toBeHidden();
  await expect(page.getByRole('button', { name: 'Send (Enter)', exact: true })).toBeEnabled();
  await editor.fill('');
  await expect(placeholder).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send (Enter)', exact: true })).toBeDisabled();
});

test('a phone lists workspaces as rows, acts on them from a menu beside the row and manages one in a single column', async ({ browser, baseURL }, info) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await boot(page);
    await page.getByLabel('Open sidebar', { exact: true }).click();
    // Workspaces is the "All N ›" link on the drawer's Projects header.
    await page.getByRole('button', { name: /^All \d+ workspaces$/ }).click();
    const row = page.getByTestId('workspace-row-design');
    await expect(row).toBeVisible();
    await expect(page.getByRole('table')).toHaveCount(0);
    // Search reaches thread titles and marks the hit.
    const search = page.getByRole('searchbox', { name: 'Filter workspaces' });
    await search.fill('quieter');
    await expect(row.locator('mark')).toHaveText('quieter');
    await search.fill('');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    for (const control of [row.getByRole('button', { name: 'More actions' }), page.getByRole('button', { name: 'New workspace' }), search]) {
      expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(40);
    }
    await page.screenshot({ animations: 'disabled', path: info.outputPath('mobile-workspaces.png') });

    const rowBox = (await row.boundingBox())!;
    await row.getByRole('button', { name: 'More actions' }).tap();
    const menu = page.getByRole('menu', { name: 'Actions' });
    await expect(menu).toBeVisible();
    // The row lifts out in its own shape, square and full width, and the menu
    // opens beside it on screen; the row itself hides behind its copy.
    const lifted = page.locator('.phone-menu-lift');
    await expect(lifted).toBeVisible();
    await expect(row).toBeHidden();
    await expect.poll(async () => {
      const box = (await lifted.boundingBox())!;
      return [Math.round(box.x), Math.round(box.width), await lifted.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)];
    }).toEqual([Math.round(rowBox.x), Math.round(rowBox.width), '0px']);
    const menuBox = (await menu.boundingBox())!;
    expect(menuBox.x).toBeGreaterThanOrEqual(0);
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(390);
    expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(844);
    await page.screenshot({ animations: 'disabled', path: info.outputPath('mobile-workspace-menu.png') });
    await menu.getByRole('menuitem', { name: 'Rename…' }).tap();
    await expect(row).toBeVisible();
    const field = page.getByRole('textbox', { name: 'Workspace name' });
    await expect(field).toBeFocused();
    await field.fill('Field notes');
    await field.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(row).toContainText('Field notes');

    // A tap opens the workspace; on a phone its side panels follow the lists.
    await row.getByRole('button', { name: /Field notes/ }).tap();
    const manage = page.getByTestId('workspace-manage');
    await expect(manage).toBeVisible();
    expect(await manage.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    const tabs = (await page.getByRole('tab', { name: /^Chats/ }).boundingBox())!;
    const settings = (await page.getByRole('complementary', { name: 'Workspace settings' }).boundingBox())!;
    expect(settings.y).toBeGreaterThan(tabs.y + tabs.height);
    expect(settings.x).toBeGreaterThanOrEqual(0);
    expect(settings.x + settings.width).toBeLessThanOrEqual(390);
    await page.screenshot({ animations: 'disabled', path: info.outputPath('mobile-workspace-manage.png'), fullPage: true });
  } finally { await context.close(); }
});


test('resizing to desktop restores its original design without losing the draft', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await boot(page);
  const editor = page.getByRole('textbox', { name: 'Message' });
  await editor.fill('Keep this draft through resize');
  await expect(page.locator('.home-greeting__text')).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.locator('.home-greeting__text')).toBeVisible();
  await expect(page.locator('.home-page h1')).toHaveText(/^_ Good (morning|afternoon|evening)$/);
  await expect(page.getByRole('region', { name: 'Jump back in' }).getByTestId('home-recent')).toHaveText(/A quieter way to work/);
  await expect(editor).toHaveText('Keep this draft through resize');
  await expect(page.locator('.terminal-composer__input')).toHaveCSS('padding', '10px 12px 4px');
  await expect(page.locator('.terminal-composer__toolbar')).toHaveCSS('padding', '4px 10px 8px');
  await expect(page.locator('.mention-editor-placeholder')).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.home-greeting__text')).toBeVisible();
  await expect(editor).toHaveText('Keep this draft through resize');
});

for (const palette of ['bone', 'monokai']) {
  test(`${palette}: touch targets fit a phone and respect app reduced motion`, async ({ browser, baseURL }, info) => {
    const context = await browser.newContext({baseURL, viewport: {width: 390, height: 844}, hasTouch: true, isMobile: true});
    const page = await context.newPage();
    try {
      await boot(page, palette, true);
      await expect(page.locator('.home-greeting__text')).toHaveCSS('animation-name', 'none');
      const composer = page.locator('.home-compose .terminal-composer');
      const bounds = (await composer.boundingBox())!;
      for (const control of await composer.locator('.t-toolbar-chip, .t-action-btn').all()) {
        if (!await control.isVisible()) continue;
        const box = (await control.boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(40);
        expect(box.x).toBeGreaterThanOrEqual(bounds.x);
        expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width);
      }
      // The view toolbar acts on a conversation on screen; Home has none.
      await openThreadFromSidebar(page, 'A quieter way to work');
      await page.getByRole('button', { name: 'Workspace views', exact: true }).click();
      await expect(page.getByRole('group', { name: 'Workspace view controls' })).toHaveCSS('animation-name', 'none');
      await page.screenshot({animations: 'disabled', path: info.outputPath(`touch-${palette}.png`)});
    } finally { await context.close(); }
  });
}

test('a phone Home keeps one toolbar row and moves workspace and model to a tray', async ({ browser, baseURL }, info) => {
  const greeting = { text: '几个示例项目正在推进', detail: 'Atlas 笔记还有两段待整理，Orchid 示例还有几项待检查。' };
  // A model with effort levels, so the tray has both to name.
  const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
  const status = {
    runtime: 'codex', label: 'Codex', hasRequiredKey: true, model: 'sample-model', reasoning: 'xhigh',
    capabilities: { modes: false, permissions: true, models: true, providerModels: false, reasoning: true, supportedReasoningLevels: levels,
      apiKeys: false, warmSessions: false, saveContext: true, spawnBranches: true },
    availableRuntimes: [{ id: 'codex', label: 'Codex', available: true }],
  };
  const catalog = { models: [{ id: 'sample-model', label: 'Sample Model', supportsReasoning: true, supportedReasoningLevels: levels, defaultReasoning: 'medium' }],
    providers: [], capabilities: null };
  for (const [width, globalPermissions] of [[390, false], [390, true], [320, false]] as const) {
    const context = await browser.newContext({ baseURL, viewport: { width, height: 844 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    try {
      await installMockApi(page, {
        workspaces: [{ workspace: { id: 'ws', name: 'Cedar Studio', created_at: 1 }, trees: [], nodes: [], messages: [], edges: [], artifacts: [] }],
        custom: async (route) => {
          const path = new URL(route.request().url()).pathname.replace(/^.*\/api/, '');
          if (path === '/home/cards') {
            await route.fulfill({ json: { greeting, sets: [], generatedAt: 1, inputFingerprint: null } });
            return true;
          }
          if (path === '/prefs' && route.request().method() === 'GET') {
            await route.fulfill({ json: { prefs: { onboardingCompletedAt: 1, globalPermissions, permissionMode: 'ask' } } });
            return true;
          }
          if (path === '/agent/status') { await route.fulfill({ json: status }); return true; }
          if (path === '/agent/runtime-catalog') { await route.fulfill({ json: catalog }); return true; }
          return false;
        },
      });
      await page.addInitScript(() => {
        localStorage.setItem('michi:migrated', '1');
        localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1 }));
      });
      await page.goto('/');
      await expect(page.locator('.home-greeting__text')).toBeVisible();
      await expect(page.locator('[data-testid="home-card"]').first()).toBeVisible();
      // The lazy editor changes the composer's height when it arrives.
      await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();

      const composer = (await page.locator('.home-compose .terminal-composer').boundingBox())!;
      const box = async (locator: ReturnType<Page['locator']>) => (await locator.boundingBox())!;
      const toolbar = page.locator('.home-compose .terminal-composer__toolbar');
      const attach = await box(toolbar.locator('.composer-attach'));
      // Typing @ still mentions; the phone has no @ chip.
      await expect(toolbar.getByRole('button', { name: 'Mention context or node', exact: true })).toBeHidden();
      const send = await box(toolbar.getByRole('button', { name: 'Send (Enter)', exact: true }));
      // One toolbar row: +, permissions and send.
      expect(Math.abs(send.y - attach.y)).toBeLessThan(1);
      expect(send.x + send.width).toBeLessThanOrEqual(composer.x + composer.width);
      await expect(toolbar.getByTitle('Switch workspace')).toHaveCount(0);
      await expect(toolbar.locator('.composer-model-trigger')).toHaveCount(0);
      const permissions = toolbar.getByRole('button', { name: /^Permissions:/ });
      if (globalPermissions) await expect(permissions).toHaveCount(0);
      else {
        const permission = await box(permissions);
        expect(Math.abs(permission.y - attach.y)).toBeLessThan(1);
        expect(permission.x + permission.width).toBeLessThanOrEqual(send.x);
      }

      // The tray hangs from the composer, inset on both sides.
      const tray = page.locator('.home-compose .composer-tray');
      const trayBox = await box(tray);
      expect(Math.abs(trayBox.y - (composer.y + composer.height))).toBeLessThan(1);
      expect(trayBox.x).toBeGreaterThan(composer.x);
      expect(trayBox.x + trayBox.width).toBeLessThan(composer.x + composer.width);
      await expect(tray.getByTitle('Switch workspace')).toContainText('Cedar Studio');
      // The model and its effort named on the right, level with the workspace;
      // the effort is never cut short. One layout snapshot, so nothing loading
      // in between can shift one of them.
      const model = tray.locator('.composer-model-trigger');
      await expect(model.locator('.t-chip-label')).toHaveText('Sample Model');
      await expect(model.locator('.composer-model-trigger-effort')).toHaveText('Extra high');
      const { workspace, chip, end, effortCut } = await tray.evaluate((el) => {
        const rect = (node: Element) => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width }; };
        const effort = el.querySelector('.composer-model-trigger-effort')!;
        return {
          workspace: rect(el.querySelector('[title="Switch workspace"]')!),
          chip: rect(el.querySelector('.composer-model-trigger')!),
          end: el.getBoundingClientRect().right,
          effortCut: effort.scrollWidth > effort.clientWidth,
        };
      });
      expect(Math.abs(chip.y - workspace.y)).toBeLessThan(1);
      expect(chip.x).toBeGreaterThan(workspace.x + workspace.width);
      expect(chip.x + chip.width).toBeLessThanOrEqual(end);
      expect(effortCut).toBe(false);
      for (const control of await tray.locator('.t-toolbar-chip').all()) {
        expect((await box(control)).height).toBeGreaterThanOrEqual(40);
      }
      // Neither the page nor Home scrolls sideways.
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      expect(await page.locator('.home-scroll').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
      await page.screenshot({ animations: 'disabled', path: info.outputPath(`home-greeting-${width}-${globalPermissions}.png`) });

      // A tap leaves :hover on the chip; its folder icon stays while the menu is open.
      await tray.getByTitle('Switch workspace').tap();
      const workspaces = page.getByRole('menu', { name: 'Workspaces', exact: true });
      await expect(workspaces).toBeVisible();
      await expect(tray.locator('.home-workspace-chip__folder')).toBeVisible();
      // Tray menus open downward, off the draft above.
      const trayBottom = trayBox.y + trayBox.height;
      await expect.poll(async () => (await workspaces.boundingBox())!.y).toBeGreaterThan(trayBottom);
      await page.screenshot({ animations: 'disabled', path: info.outputPath(`home-greeting-${width}-${globalPermissions}-workspaces.png`) });
      await tray.getByTitle('Switch workspace').tap();
      await expect(workspaces).toBeHidden();
      await model.tap();
      const picker = page.getByRole('dialog', { name: 'Model settings' });
      await expect(picker).toBeVisible();
      await expect.poll(async () => (await picker.boundingBox())!.y).toBeGreaterThan(trayBottom);
      await page.screenshot({ animations: 'disabled', path: info.outputPath(`home-greeting-${width}-${globalPermissions}-model.png`) });
      if (!globalPermissions) {
        await page.keyboard.press('Escape');
        await expect(picker).toBeHidden();
        await permissions.tap();
        await expect(page.getByRole('menu')).toBeVisible();
        await page.screenshot({ animations: 'disabled', path: info.outputPath(`home-greeting-${width}-permissions.png`) });
      }
    } finally { await context.close(); }
  }
});
