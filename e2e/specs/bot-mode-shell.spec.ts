import { expect, test } from '@playwright/test';
import { BOTS_WORKSPACE, bootBots, createBotsMock, openBots, openFromTasks } from '../fixtures/botsFixtures';
import { createPanePresenceMockController } from '../fixtures/mockApi';
import { paletteRow } from '../fixtures/shell';

test.use({ viewport: { width: 1440, height: 900 }, timezoneId: 'UTC' });

const areas = { name: 'Areas' };

test('Bots off has neither a rail entry nor a command', async ({ page }) => {
  const mock = createBotsMock();
  await bootBots(page, mock, false);
  await expect(page.locator('[data-area="bots"]')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('dialog', { name: 'Command palette' }).getByRole('textbox').fill('Bots');
  await expect(paletteRow(page, 'Bots')).toHaveCount(0);
  expect(mock.requests.filter((req) => req.path.startsWith('/bots'))).toEqual([]);
});

test('the rail counts the questions that wait, and opens on them, then the Bots with Michi first', async ({ page }) => {
  await bootBots(page, createBotsMock());
  const rail = page.getByRole('navigation', areas).locator('[data-area="bots"]');
  await expect(rail).toHaveAccessibleName(/3/);
  await rail.click();
  const sidebar = page.locator('.area-side:visible').first();
  await expect(sidebar.getByRole('region', { name: 'Needs you, 3' }).getByRole('button', { name: /^Which flight home\?/ })).toBeVisible();
  const bots = sidebar.getByRole('region', { name: 'Bots', exact: true }).locator('.bot-row');
  await expect(bots).toHaveCount(5);
  await expect(bots.first()).toHaveAccessibleName('Michi');
  await expect(page.getByRole('region', { name: 'Main chat', exact: true })).toContainText('Michi main chat history stays here.');
  // The eye leaves only what waits.
  await sidebar.getByRole('button', { name: 'Show only Needs you' }).click();
  await expect(bots).toHaveCount(0);
  await expect(sidebar.getByRole('button', { name: /^Which flight home\?/ })).toBeVisible();
});

test('Bot mode puts times between message groups; ordinary panes keep times in their action rows', async ({ page }) => {
  await bootBots(page, createBotsMock());
  await openBots(page);
  const main = page.getByRole('region', { name: 'Main chat', exact: true });
  await expect(main.locator('.t-message-time')).toHaveText(['12/17 09:00', '12/17 09:15']);
  await expect(main.locator('.t-msg-meta, .t-answer-meta__part')).toHaveCount(0);
  await expect(main.locator('[data-message-action="copy"]')).toHaveCount(2);
  await page.getByRole('navigation', areas).locator('[data-area="conversations"]').click();
  await page.locator('aside.terminal-sidebar').getByText('Ordinary conversation', { exact: true }).first().click();
  const ordinary = page.locator('[data-node-id="ordinary"]');
  await expect(ordinary.locator('[data-msg-id="ordinary-answer"] .t-answer-meta__part')).toHaveText(/\d{2}:\d{2}/);
  await expect(ordinary.locator('.t-message-time')).toHaveCount(0);
});

test('from anywhere, the command palette opens a main chat, a task and each one’s branch in the Bots area, never as a Dashboard pane', async ({ page }) => {
  await bootBots(page, createBotsMock());
  const main = page.getByRole('region', { name: 'Main chat', exact: true });
  const side = page.getByRole('complementary', { name: 'Details' });
  for (const [title, bot] of [['Builder main chat', 'Builder'], ['Norway, next summer', 'Travel'], ['Task branch', 'Travel'], ['Main chat branch', 'Travel']] as const) {
    await page.getByRole('navigation', areas).locator('[data-area="conversations"]').click();
    await expect(page.locator('.bot-mode')).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+k');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await palette.getByRole('textbox').fill(title);
    await palette.getByRole('listitem').filter({ hasText: title }).first().click();
    await expect(palette).toHaveCount(0);
    await expect(main).toContainText(`${bot} main chat history stays here.`);
    if (title === 'Builder main chat') { await expect(side).toHaveCount(0); continue; }
    await expect(side.locator('[data-shown]').getByRole('heading', { name: title, exact: true })).toBeVisible();
    if (title.endsWith('branch')) await expect(side.locator('[data-shown]')).toContainText(`${title} history stays here.`);
  }
  await page.getByRole('navigation', areas).locator('[data-area="conversations"]').click();
  await expect(page.locator('[data-node-id="bot-branch"], [data-node-id="bot-main-branch"], [data-node-id="n-norway"]')).toHaveCount(0);
});

test('a Bot’s conversations stay out of the ordinary sidebar, Recent and attention marks', async ({ page }) => {
  await bootBots(page, createBotsMock({ approval: true }));
  const sidebar = page.locator('aside.terminal-sidebar');
  await page.getByRole('navigation', areas).locator('[data-area="conversations"]').click();
  await expect(sidebar.getByText('Ordinary conversation', { exact: true }).first()).toBeVisible();
  for (const title of ['Travel main chat', 'Michi main chat', 'Publish 0.2', 'Home for New Year', 'Task branch', 'Main chat branch']) {
    await expect(sidebar.getByText(title, { exact: true })).toHaveCount(0);
  }
  const marks = sidebar.locator('.sb-unread-dot:not([data-unread="none"]), [data-attn="waiting"]');
  await expect(marks).toHaveCount(0);
  const workspace = sidebar.getByRole('button', { name: 'Michi', exact: true });
  await workspace.click();
  await expect(workspace).toHaveAttribute('aria-expanded', 'false');
  await expect(marks).toHaveCount(0);
  await sidebar.getByRole('tab', { name: 'Recent', exact: true }).click();
  await expect(sidebar.locator('[data-sidebar-row]')).toHaveCount(1);
  await expect(marks).toHaveCount(0);
  await expect(page.locator('[data-area="conversations"]')).toHaveAccessibleName('Conversations');
});

test('a conversation Bot mode shows is reported to the backend as visible, and leaves with the Bots area', async ({ page }) => {
  const mock = createBotsMock();
  const presence = createPanePresenceMockController();
  await mock.install(page, true, { custom: (route) => presence.handle(route) });
  await page.goto('/');
  await expect(page.locator('.home-page')).toBeVisible();
  /** What this window's leases of the Bots' workspace hold of the Bots' conversations: every open view, and the visible ones. */
  const reported = () => {
    const leases = presence.liveLeases().filter((lease) => lease.workspaceId === BOTS_WORKSPACE);
    const ofBots = (paneIds: string[]) => [...new Set(paneIds)].filter((paneId) => paneId !== 'node:ordinary').sort();
    return { open: ofBots(leases.flatMap((lease) => lease.paneIds)), visible: ofBots(leases.flatMap((lease) => lease.visiblePaneIds)) };
  };
  await openBots(page);
  await expect.poll(reported).toEqual({ open: ['node:n-travel'], visible: ['node:n-travel'] });
  // A task's page counts as its conversation: what it says is read there.
  await openFromTasks(page, 'Home for New Year');
  const both = ['node:n-home', 'node:n-travel'];
  await expect.poll(reported).toEqual({ open: both, visible: both });
  await page.getByRole('navigation', areas).locator('[data-area="conversations"]').click();
  await expect(page.locator('.bot-mode')).toHaveCount(0);
  await expect.poll(reported).toEqual({ open: [], visible: [] });
});
