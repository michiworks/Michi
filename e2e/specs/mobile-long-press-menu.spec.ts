import { expect, test, type BrowserContext, type CDPSession, type Locator, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

// A long press on a phone opens the menu a right-click opens on desktop: the
// pressed element lifts out in its own shape and the menu opens beside it.

async function phone(browser: import('@playwright/test').Browser, baseURL: string | undefined): Promise<{ context: BrowserContext; page: Page; cdp: CDPSession }> {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  return { context, page, cdp };
}

async function boot(page: Page) {
  await installMockApi(page);
  await page.addInitScript(() => {
    localStorage.clear(); sessionStorage.clear();
    const ids = ['root', 'branch', 'nested', 'other'];
    const titles = ['Root note', 'Alternative plan', 'Implementation details', 'Separate tree'];
    const nodes = Object.fromEntries(ids.map((id, i) => [id, {
      nodeId: id, title: titles[i], kind: 'chat', chatId: null, projectId: 'phone', status: 'idle', followUps: [], messagesLoaded: true,
      messages: [{ id: id + '-q', role: 'user', text: titles[i], toolCalls: [], createdAt: 1 },
        { id: id + '-a', role: 'assistant', text: 'A quiet workspace keeps each conversation and its reading position.', toolCalls: [], createdAt: 2 }],
    }]));
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({ version: 6, activeProjectId: 'phone', nodes, projects: [{
      id: 'phone', name: 'Mobile workspace', createdAt: 1, chatIds: ids, activeTreeId: 'tree',
      trees: [{ id: 'tree', rootNodeId: 'root', name: titles[0], createdAt: 1, lastActiveAt: 2 }, { id: 'other-tree', rootNodeId: 'other', name: titles[3], createdAt: 1, lastActiveAt: 1 }],
      edges: [{ source: 'root', target: 'branch' }, { source: 'branch', target: 'nested' }],
    }] }));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarView: 'structure', sidebarCollapsed: true,
      sidebarExpanded: { workspaces: { phone: true }, threads: {}, branches: {} } }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'phone::tree': ['root', 'branch'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'phone::tree': 'root' }));
  });
  await page.goto('/');
}

/** Hold a finger on the element; optionally slide it somewhere before lifting. */
async function longPress(page: Page, cdp: CDPSession, target: Locator, { holdMs = 560, slideTo }: { holdMs?: number; slideTo?: Locator } = {}) {
  const box = await settledBox(target);
  const point = { x: box.x + Math.min(60, box.width / 2), y: box.y + box.height / 2 };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await page.waitForTimeout(holdMs);
  if (slideTo) {
    await expect(slideTo).toBeVisible();
    await page.waitForTimeout(450); // the menu springs out; slide once it has settled
    const to = (await slideTo.boundingBox())!;
    const end = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
    for (let step = 1; step <= 6; step++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x + (end.x - point.x) * step / 6, y: point.y + (end.y - point.y) * step / 6 }] });
      await page.waitForTimeout(16);
    }
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function openDrawer(page: Page) {
  await page.getByRole('button', { name: 'Open sidebar', exact: true }).click();
  await expect(page.locator('.terminal-sidebar [data-sidebar-row="other"]')).toBeVisible();
}

/** The box once the element has stopped moving (the drawer slides in). */
async function settledBox(target: Locator) {
  let last = '';
  for (let i = 0; i < 40; i++) {
    const box = (await target.boundingBox())!;
    const key = [box.x, box.y, box.width, box.height].map(Math.round).join();
    if (key === last) return box;
    last = key;
    await target.page().waitForTimeout(60);
  }
  throw new Error('the element kept moving');
}

test('a long press on a sidebar thread lifts the row in its own shape and opens its menu', async ({ browser, baseURL }, info) => {
  const { context, page, cdp } = await phone(browser, baseURL);
  const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message));
  try {
    await boot(page);
    await openDrawer(page);
    const row = page.locator('.terminal-sidebar [data-sidebar-row="other"]');
    const rowBox = await settledBox(row);
    await longPress(page, cdp, row);

    const menu = page.getByRole('menu', { name: 'Actions' });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem')).toHaveText(['Rename…', 'Pin', 'Archive', 'Export this thread…', 'Delete thread']);
    // The row hides behind a copy of itself: in place, as wide as the row and with its corners.
    const corner = await row.evaluate((el) => Math.round(parseFloat(getComputedStyle(el).borderTopLeftRadius)));
    const lifted = page.locator('.phone-menu-lift');
    await expect(row).toBeHidden();
    await expect.poll(async () => {
      const box = (await lifted.boundingBox())!;
      return [Math.round(box.x), Math.round(box.width), await lifted.evaluate((el) => Math.round(parseFloat(getComputedStyle(el).borderTopLeftRadius)))];
    }).toEqual([Math.round(rowBox.x), Math.round(rowBox.width), corner]);
    // Lifting the finger neither opened the thread nor closed the drawer.
    await expect(page.locator('.terminal-sidebar')).toBeVisible();
    await page.screenshot({ animations: 'disabled', path: info.outputPath('long-press-thread.png') });

    await menu.getByRole('menuitem', { name: 'Pin' }).tap();
    await expect(menu).toHaveCount(0);
    await expect(row).toBeVisible();
    await longPress(page, cdp, row);
    await expect(page.getByRole('menuitem', { name: 'Unpin' })).toBeVisible();
    // A tap that starts on the scrim closes the menu and gives the row back.
    // The menu fades once: folded away, it stays hidden until it is removed.
    const opacities = page.evaluate(() => new Promise<number[]>((resolve) => {
      const menu = document.querySelector<HTMLElement>('.phone-menu')!;
      const seen: number[] = [];
      const sample = () => {
        seen.push(menu.isConnected ? Number(getComputedStyle(menu).opacity) : -1);
        if (menu.isConnected && seen.length < 120) requestAnimationFrame(sample);
        else resolve(seen);
      };
      requestAnimationFrame(sample);
    }));
    await page.locator('.phone-menu-scrim').tap({ position: { x: 380, y: 830 } });
    const seen = await opacities;
    expect(seen.slice(seen.indexOf(0)).every((opacity) => opacity <= 0)).toBe(true);
    await expect(page.getByRole('menu', { name: 'Actions' })).toHaveCount(0);
    await expect(row).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test('the finger that opened the menu can slide onto an item and lift to choose it', async ({ browser, baseURL }) => {
  const { context, page, cdp } = await phone(browser, baseURL);
  try {
    await boot(page);
    await openDrawer(page);
    const row = page.locator('.terminal-sidebar [data-sidebar-row="other"]');
    await longPress(page, cdp, row, { slideTo: page.getByRole('menuitem', { name: 'Archive' }) });
    await expect(page.getByRole('menu', { name: 'Actions' })).toHaveCount(0);
    await expect(row).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('a long press on a workspace row opens its menu', async ({ browser, baseURL }) => {
  const { context, page, cdp } = await phone(browser, baseURL);
  try {
    await boot(page);
    await openDrawer(page);
    await longPress(page, cdp, page.getByTestId('workspace-row-phone').locator('[data-context-target]').first());
    await expect(page.getByRole('menuitem', { name: /^Manage workspace/ })).toBeVisible();
  } finally {
    await context.close();
  }
});

test('a press that moves scrolls instead, and a tap still opens the thread', async ({ browser, baseURL }) => {
  const { context, page, cdp } = await phone(browser, baseURL);
  try {
    await boot(page);
    await openDrawer(page);
    const row = page.locator('.terminal-sidebar [data-sidebar-row="other"]');
    const box = (await row.boundingBox())!;
    const start = { x: box.x + 60, y: box.y + box.height / 2 };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
    await page.waitForTimeout(120);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x, y: start.y + 30 }] });
    await page.waitForTimeout(600);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(page.getByRole('menu', { name: 'Actions' })).toHaveCount(0);
    await expect(row).toBeVisible();
  } finally {
    await context.close();
  }
});

test('tree rows offer conversation actions and inline rename; outside panes keep Close and Close others', async ({ browser, baseURL }) => {
  const { context, page, cdp } = await phone(browser, baseURL);
  try {
    await boot(page);
    await openThreadFromSidebar(page, 'Root note');
    await expect(page.locator('.terminal-dashboard')).toBeVisible();
    const trigger = page.getByRole('button', { name: /^Switch pane or view,/ });
    const menu = page.getByRole('menu', { name: 'Actions' });
    await longPress(page, cdp, page.locator('.mobile-pane-title'));
    await expect(menu).toHaveCount(0);
    if (await trigger.getAttribute('aria-expanded') === 'true') await trigger.click();
    await trigger.click();
    const list = page.getByRole('navigation', { name: 'Branches and panes' });
    const branch = list.locator('.mobile-pane-item', { hasText: 'Alternative plan' });
    await longPress(page, cdp, branch);
    await expect(menu.getByRole('menuitem', { name: 'Rename…', exact: true })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Pin', exact: true })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Archive', exact: true })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Delete subtree', exact: true })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Select', exact: true })).toHaveCount(0);
    await menu.getByRole('menuitem', { name: 'Rename…', exact: true }).tap();
    const rename = list.getByRole('textbox', { name: 'Conversation title' });
    await expect(rename).toBeFocused();
    await rename.fill('A discarded title');
    await rename.press('Escape');
    await expect(rename).toHaveCount(0);
    await expect(list.getByRole('button', { name: 'Alternative plan', exact: true })).toBeFocused();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(list.getByRole('button', { name: /^Close / })).toHaveCount(0);
    await page.getByRole('dialog', { name: 'Branches and panes' }).getByRole('button', { name: 'Review', exact: true }).click();
    await trigger.click();
    await expect(list.getByRole('separator')).toBeVisible();
    const review = list.locator('.mobile-pane-item', { has: page.getByRole('button', { name: 'Close Review', exact: true }) });
    await longPress(page, cdp, review);
    await expect(menu.getByRole('menuitem')).toHaveText(['Close', 'Close others']);
    await expect(menu.getByRole('menuitem', { name: 'Close others' })).toBeDisabled();
    await menu.getByRole('menuitem', { name: 'Close', exact: true }).tap();
    await expect(list).toBeVisible();
    await expect(list.getByRole('button', { name: 'Close Review' })).toHaveCount(0);
    await expect(page.locator('.terminal-dashboard > [data-node-id]')).toHaveCount(2);
  } finally {
    await context.close();
  }
});
