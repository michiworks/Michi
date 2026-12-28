import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';
import { openSettings } from '../fixtures/shell';

async function boot(page: Page, enterThread = true, fullRuntime = false, reduceMotion = true) {
  await installMockApi(page, { custom: async route => {
    if (!fullRuntime || !new URL(route.request().url()).pathname.endsWith('/agent/status')) return false;
    await route.fulfill({ json: { runtime: 'kiro', label: 'Kiro', hasRequiredKey: true,
      capabilities: { modes: true, permissions: true, models: true, spawnBranches: true },
      availableRuntimes: [{ id: 'kiro', label: 'Kiro', available: true }] } });
    return true;
  } });
  await page.addInitScript(({ fullRuntime, reduceMotion }) => {
    localStorage.clear(); sessionStorage.clear();
    const ids = ['root', 'branch', 'nested', 'other'];
    const titles = ['Root note', 'Alternative plan', 'Implementation details', 'Separate tree'];
    const nodes = Object.fromEntries(ids.map((id, i) => [id, {
      nodeId: id, title: titles[i], kind: 'chat', chatId: null, projectId: 'phone', status: 'idle', followUps: [], messagesLoaded: true,
      ...(fullRuntime ? { currentModeId: 'michi', contextUsagePercentage: 5 } : {}),
      paneWidth: i === 0 ? 240 : 900,
      messages: [{ id: id + '-q', role: 'user', text: titles[i], toolCalls: [], createdAt: 1 },
        { id: id + '-a', role: 'assistant', text: Array(30).fill('A quiet workspace keeps each conversation and its reading position.').join('\n\n'), toolCalls: [], createdAt: 2 }],
    }]));
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({ version: 6, activeProjectId: 'phone', nodes, projects: [{
      id: 'phone', name: 'Mobile workspace', createdAt: 1, chatIds: ids, activeTreeId: 'tree',
      trees: [{ id: 'tree', rootNodeId: 'root', name: titles[0], createdAt: 1, lastActiveAt: 2 }, { id: 'other-tree', rootNodeId: 'other', name: titles[3], createdAt: 1, lastActiveAt: 1 }],
      edges: [{ source: 'root', target: 'branch' }, { source: 'branch', target: 'nested' }, { source: 'root', target: 'other', kind: 'link' }],
    }] }));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarView: 'structure', sidebarCollapsed: true,
      sidebarExpanded: { workspaces: { phone: true }, threads: {}, branches: {} }, paneWidthMode: 'half', reduceMotion }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'phone::tree': ['root', 'branch'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'phone::tree': 'root' }));
  }, { fullRuntime, reduceMotion });
  await page.goto('/');
  if (enterThread) {
    await openThreadFromSidebar(page, 'Root note');
    await expect(page.locator('.terminal-dashboard')).toBeVisible();
  } else await expect(page.locator('.home-page')).toBeVisible();
}

async function assertOnePane(page: Page, id: string) {
  const pane = page.locator(`.terminal-dashboard > [data-node-id="${id}"]`);
  await expect(pane).toBeVisible();
  await expect(page.locator('.terminal-dashboard > [data-node-id]:visible')).toHaveCount(1);
  await expect.poll(async () => {
    const body = (await page.locator('.terminal-dashboard').boundingBox())!;
    const box = (await pane.boundingBox())!;
    return Math.max(Math.abs(box.x - body.x), Math.abs(box.width - body.width));
  }).toBeLessThan(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe((await page.viewportSize())!.width);
}

test('phone uses the title menu and keeps pane drafts and scroll through switching and resize', async ({ page }, info) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await boot(page);
  await assertOnePane(page, 'root');
  const root = page.locator('.terminal-dashboard > [data-node-id="root"]');
  await root.getByRole('textbox', { name: 'Message' }).fill('Keep my root draft');
  const scroller = root.locator('.term-scrollbar').first();
  await scroller.evaluate(el => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true })); el.scrollTop = 100; });
  const trigger = page.getByRole('button', { name: 'Switch pane' });
  const triggerBox = (await trigger.boundingBox())!;
  expect(triggerBox.width).toBeGreaterThanOrEqual(44);
  expect(triggerBox.height).toBe(34);
  await trigger.click();
  const list = page.getByRole('navigation', { name: 'Branches and panes' });
  await expect(list.locator('.mobile-pane-row')).toHaveText(['Root note', 'Alternative plan', 'Implementation details']);
  // 12px, plus 22px per level (mobile.css): this row is two levels deep.
  expect(await list.getByRole('button', { name: 'Implementation details', exact: true }).evaluate(el => parseFloat(getComputedStyle(el).paddingLeft))).toBe(56);
  await page.screenshot({ path: info.outputPath('phone-pane-switcher.png'), animations: 'disabled' });
  await list.getByRole('button', { name: 'Alternative plan', exact: true }).click();
  await assertOnePane(page, 'branch');
  await page.locator('.terminal-dashboard > [data-node-id="branch"]').getByRole('textbox', { name: 'Message' }).fill('Branch draft');
  await trigger.click(); await list.getByRole('button', { name: 'Root note', exact: true }).click();
  await assertOnePane(page, 'root');
  await expect(root.getByRole('textbox', { name: 'Message' })).toHaveText('Keep my root draft');
  expect(await scroller.evaluate(el => el.scrollTop)).toBeCloseTo(100, 0);
  await trigger.click(); await list.getByRole('button', { name: 'Implementation details', exact: true }).click();
  await assertOnePane(page, 'nested');
  await expect(page.locator('.terminal-dashboard > [data-node-id]')).toHaveCount(3);
  await page.setViewportSize({ width: 320, height: 568 });
  await assertOnePane(page, 'nested');
  const composer = page.locator('.terminal-dashboard > [data-node-id="nested"] .terminal-composer');
  const composerBounds = (await composer.boundingBox())!;
  for (const control of await composer.locator('.t-action-btn, .t-toolbar-chip').all()) {
    if (!await control.isVisible()) continue;
    const box = (await control.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(composerBounds.x);
    expect(box.x + box.width).toBeLessThanOrEqual(composerBounds.x + composerBounds.width);
  }
  await page.screenshot({ path: info.outputPath('phone-320.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(trigger).toHaveCount(0);
  // Two halves and the 1px line between them fill the strip.
  await expect.poll(async () => {
    const width = (await root.boundingBox())!.width;
    return Math.abs(width * 2 + 1 - (await page.locator('.terminal-dashboard').boundingBox())!.width);
  }).toBeLessThan(2);
  await expect(root.getByRole('textbox', { name: 'Message' })).toHaveText('Keep my root draft');
  await page.setViewportSize({ width: 390, height: 844 });
  await assertOnePane(page, 'nested');
  expect(errors).toEqual([]);
});

for (const via of ['setting', 'system'] as const) test(`with reduced motion (${via}) a phone shows the conversation it opens at once`, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  if (via === 'system') await page.emulateMedia({ reducedMotion: 'reduce' });
  await boot(page, false, false, via === 'setting');
  // Every frame from the tap on: the strip's one column already spans the screen, never easing in from 0.
  await page.evaluate(() => {
    const frames: number[][] = [];
    (window as unknown as { stripFrames: number[][] }).stripFrames = frames;
    const look = () => {
      const strip = document.querySelector<HTMLElement>('.terminal-dashboard');
      const pane = strip?.querySelector<HTMLElement>(':scope > [data-node-id="root"]');
      if (strip && pane) frames.push([pane.getBoundingClientRect().width, strip.getBoundingClientRect().width, pane.getBoundingClientRect().left - strip.getBoundingClientRect().left]);
      if (frames.length < 20) requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await openThreadFromSidebar(page, 'Root note');
  await expect.poll(() => page.evaluate(() => (window as unknown as { stripFrames: number[][] }).stripFrames.length)).toBe(20);
  const frames = await page.evaluate(() => (window as unknown as { stripFrames: number[][] }).stripFrames);
  for (const [width, strip, left] of frames) {
    expect(Math.abs(width - strip)).toBeLessThan(2);
    expect(Math.abs(left)).toBeLessThan(2);
  }
});

test('phone list supports Escape, outside dismissal, and active-tree isolation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await boot(page);
  const trigger = page.getByRole('button', { name: 'Switch pane' });
  await trigger.click(); await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused(); await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await trigger.click(); await page.mouse.click(4, 500);
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await openThreadFromSidebar(page, 'Separate tree');
  await assertOnePane(page, 'other');
  await trigger.click();
  await expect(page.locator('.mobile-pane-row')).toHaveText(['Separate tree']);
});

for (const width of [320, 390, 430]) test(`${width}px touch screens keep the full runtime toolbar inside the current pane`, async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await boot(page, true, true); await assertOnePane(page, 'root');
    const composer = page.locator('.terminal-dashboard > [data-node-id="root"] .terminal-composer');
    await composer.getByRole('textbox', { name: 'Message' }).fill('A phone question');
    const box = (await composer.boundingBox())!;
    await expect(composer.getByRole('button', { name: 'Send (Enter)', exact: true })).toBeVisible();
    for (const action of await composer.locator('.t-toolbar-chip:visible, button:visible').all()) {
      const control = (await action.boundingBox())!;
      expect(control.x).toBeGreaterThanOrEqual(box.x);
      expect(control.x + control.width).toBeLessThanOrEqual(box.x + box.width);
    }
  } finally { await context.close(); }
});

test('phone transcript uses narrower sides and wider user cards than desktop', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await boot(page);
  const pane = page.locator('.terminal-dashboard > [data-node-id="root"]');
  const transcript = pane.locator('.terminal-pane__transcript');
  const card = pane.locator('.terminal-message-user');
  const side = () => transcript.evaluate(el => parseFloat(getComputedStyle(el).paddingLeft));
  const cardShare = () => card.evaluate(el => parseFloat(getComputedStyle(el).maxWidth));
  const phone = { side: await side(), card: await cardShare() };
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(side).toBeGreaterThan(phone.side);
  await expect.poll(cardShare).toBeLessThan(phone.card);
});

for (const width of [390, 440]) test(`conversation title menu at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await boot(page);
  const trigger = page.getByRole('button', { name: /^Switch pane or view,/ });
  const menu = page.getByRole('dialog', { name: 'Branches and panes' });
  await trigger.click();
  await expect(menu.getByRole('button', { name: /^Close / })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(trigger).toHaveText('Root note2');
  for (const title of ['Alternative plan', 'Implementation details']) {
    await trigger.click();
    await menu.getByRole('button', { name: title, exact: true }).click();
  }
  await trigger.click();
  await expect(trigger).toHaveText('Implementation details3');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  // Map left the menu; ⌘M and Search still open it, and the title names it.
  await page.keyboard.press('ControlOrMeta+m');
  await expect(trigger).toHaveAccessibleName('Switch pane or view, Map · Root note');
  await expect(page.locator('.t-sidebar-toggle')).toHaveCount(0);
  await page.getByRole('button', { name: 'Go back' }).click();
  await expect(trigger).toHaveAccessibleName('Switch pane or view, Implementation details');
});

test('the title menu opens Review and a blank branch at once, with no Map or New pane', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await boot(page);
  const trigger = page.getByRole('button', { name: /^Switch pane or view,/ });
  const menu = page.getByRole('dialog', { name: 'Branches and panes' });
  await trigger.click();
  const tiles = menu.locator('.mobile-pane-tiles button');
  // Browser needs the desktop app.
  await expect(tiles).toHaveText(['Review', 'Terminal', 'Artifacts']);
  for (const tile of await tiles.all()) expect((await tile.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(menu.getByRole('button', { name: 'Map', exact: true })).toHaveCount(0);
  await expect(menu.getByRole('button', { name: 'New pane', exact: true })).toHaveCount(0);
  await menu.getByRole('button', { name: 'Review', exact: true }).click();
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.terminal-dashboard [data-pane-kind="review"]')).toBeVisible();
  await expect(page.locator('[data-pane-kind="launcher"]')).toHaveCount(0);

  await trigger.click();
  await menu.getByRole('button', { name: 'Blank branch', exact: true }).click();
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.terminal-dashboard > [data-node-id]')).toHaveCount(4);
  await expect(page.locator('[data-pane-kind="launcher"]')).toHaveCount(0);
  await trigger.click();
  // The branch is the root's, one level in, and it is the pane on screen.
  await expect(menu.locator('.mobile-pane-row')).toHaveCount(5);
  await expect(menu.locator('.mobile-pane-row[aria-current="page"]')).toHaveCSS('padding-left', '34px');
  expect(errors).toEqual([]);
});
