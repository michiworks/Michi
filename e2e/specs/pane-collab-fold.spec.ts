import fs from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { COLLAB_MAIN, COLLAB_NIGHTLY, COLLAB_NIGHTLY_REPORT, COLLAB_SETTINGS, COLLAB_TOLD_SETTINGS, paneCollabWorkspace } from '../fixtures/paneCollabFixtures';

/**
 * Turns another thread started fold into one line each run of them; what
 * the agent sent the user with show_to_user reads as a reply after its fold,
 * and the next thread message starts a new fold. A scheduled job's run reads
 * as it is: its prompt and its answer.
 */

const SHOTS = process.env.MICHI_COLLAB_SHOTS ?? '/tmp/pane-collab-shots';

async function boot(page: Page, live = false) {
  await installMockApi(page, { workspaces: [paneCollabWorkspace({ live })] });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false })));
  await page.goto('/');
}

async function open(page: Page, nodeId: string, { folded = true } = {}) {
  const row = page.locator(`.terminal-sidebar [data-sidebar-row="${nodeId}"]`);
  await expect(row).toBeVisible();
  await row.click();
  const pane = page.locator(`.terminal-pane[data-node-id="${nodeId}"]`);
  if (folded) await expect(pane.locator('.agent-line-collabfold').first()).toBeVisible();
  return pane;
}

test.describe('pane collaboration folds', () => {
  test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }));

  test('thread messages fold, a told line reads as a reply, and the next message starts a new fold', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1280, height: 860 });
    await boot(page);
    const pane = await open(page, COLLAB_MAIN);
    const folds = pane.locator('.agent-line-collabfold');
    await expect(folds).toHaveCount(2);
    await expect(folds.nth(0).getByRole('button', { name: /Talked with Schedule 编辑器, 设置/ })).toHaveAttribute('aria-expanded', 'false');
    await expect(folds.nth(1).getByRole('button', { name: /Talked with Schedule 编辑器/ })).toBeVisible();
    // Folded: the peers' messages and the replies to them are not shown.
    await expect(pane.getByText('收到，Schedule 编辑器这一项记为已验证。')).toBeHidden();
    // What the agent told the user sits between the folds, as a reply.
    const told = pane.getByText(COLLAB_TOLD_SETTINGS, { exact: true });
    await expect(told).toBeVisible();
    const order = await pane.locator('.agent-line-collabfold, [data-msg-id="m-a2#told-0"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-msg-id') ?? 'fold'));
    expect(order).toEqual(['fold', 'm-a2#told-0', 'fold']);
    await page.screenshot({ path: `${SHOTS}/desktop-folded.png`, animations: 'disabled' });

    await folds.nth(0).getByRole('button', { name: /Talked with/ }).click();
    await expect(pane.getByText('收到，Schedule 编辑器这一项记为已验证。')).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/desktop-open.png`, animations: 'disabled' });

    const nightly = await open(page, COLLAB_NIGHTLY, { folded: false });
    await expect(nightly.getByText(COLLAB_NIGHTLY_REPORT, { exact: true })).toBeVisible();
    await expect(nightly.getByText('Scheduled prompt')).toBeVisible();
    await expect(nightly.locator('.agent-line-collabfold')).toHaveCount(0);
    await page.screenshot({ path: `${SHOTS}/desktop-nightly.png`, animations: 'disabled' });

    await open(page, COLLAB_SETTINGS);
    await expect(page.getByRole('button', { name: /Talked with Michi iOS Redesign/ })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('a fold still replying spins and names whom it replies to', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.route(/\/api\/chats\/[^/]+\/stream/, () => { /* the reply is still being written */ });
    await boot(page, true);
    const pane = await open(page, COLLAB_MAIN);
    const row = pane.getByRole('button', { name: /Replying to 设置/ });
    await expect(row).toBeVisible();
    await expect(pane.locator('.agent-line-collabfold[data-live] [data-spinner]')).toHaveCount(1);
    await expect(pane.getByText(COLLAB_TOLD_SETTINGS, { exact: true })).toHaveCount(0);
    await page.screenshot({ path: `${SHOTS}/desktop-live.png`, animations: 'disabled' });
  });

  test('on a phone', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await installMockApi(page, { workspaces: [paneCollabWorkspace()] });
    await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: true })));
    await page.goto('/');
    await page.getByRole('button', { name: 'Open sidebar', exact: true }).click();
    await page.locator(`.terminal-sidebar [data-sidebar-row="${COLLAB_MAIN}"]`).click();
    const pane = page.locator(`.terminal-pane[data-node-id="${COLLAB_MAIN}"]`);
    await expect(pane.locator('.agent-line-collabfold')).toHaveCount(2);
    await expect(pane.getByText(COLLAB_TOLD_SETTINGS, { exact: true })).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/phone-folded.png`, animations: 'disabled' });
    await pane.locator('.agent-line-collabfold').nth(0).getByRole('button').first().click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/phone-open.png`, animations: 'disabled' });

    await page.getByRole('button', { name: 'Open sidebar', exact: true }).click();
    await page.locator(`.terminal-sidebar [data-sidebar-row="${COLLAB_NIGHTLY}"]`).click();
    const nightly = page.locator(`.terminal-pane[data-node-id="${COLLAB_NIGHTLY}"]`);
    await expect(nightly.getByText(COLLAB_NIGHTLY_REPORT, { exact: true })).toBeVisible();
    await expect(nightly.locator('.agent-line-collabfold')).toHaveCount(0);
    await page.screenshot({ path: `${SHOTS}/phone-nightly.png`, animations: 'disabled' });
    await context.close();
  });
});
