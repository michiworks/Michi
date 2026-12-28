import { expect, test, type Page } from '@playwright/test';
import { botRow, createBotsMock, createRemoteBots, openBots } from '../fixtures/botsFixtures';

/** This machine's Bots beside another's: the ids are the same on both, as two backends' can be. */
test.use({ viewport: { width: 1440, height: 900 } });

const mainChat = (page: Page) => page.getByRole('region', { name: 'Main chat', exact: true });

async function boot(page: Page) {
  const here = createBotsMock();
  const dev = createRemoteBots('Build box', { cards: ['drafts'], change: (data) => {
    data.bots = data.bots.filter((bot) => bot.id === 'builder' || bot.id === 'front').map((bot) => (bot.id === 'builder' ? { ...bot, name: 'Dot' } : { ...bot, name: 'Lint' }));
    data.tasks = data.tasks.filter((task) => task.botId === 'builder' || task.botId === 'front');
    data.decisions = [{ ...data.decisions[0], id: 'd-ring', botId: 'builder', taskId: 'drafts', nodeId: 'n-drafts', question: 'Keep drafts for a week?', why: null, dueAt: null,
      options: [{ label: 'A week' }, { label: 'For ever' }] as typeof data.decisions[0]['options'], pick: 0, act: null }];
    data.suggestions = [];
    data.made = [];
  } });
  await here.install(page, true, { custom: dev.custom });
  await page.goto('/');
  await expect(page.locator('.home-page')).toBeVisible();
  return { here, dev };
}

test('a remote Bot is listed under its machine, talks and asks there, and nothing of it reaches this one', async ({ page }, testInfo) => {
  const { here, dev } = await boot(page);
  await openBots(page);
  const group = page.getByRole('region', { name: 'Bots on Build box' });
  await expect(group.locator('.bot-row__title')).toHaveText(['Dot', 'Lint']);
  await expect(page.getByRole('region', { name: /^Needs you/ })).toContainText('Keep drafts for a week?');

  await botRow(page, 'Dot, on Build box').click();
  await expect(mainChat(page).getByRole('heading', { name: 'Dot' })).toBeVisible();
  await expect(mainChat(page).locator('.bot-mode__machine')).toContainText('Build box');
  await expect(mainChat(page).getByText('Builder main chat history stays here.').or(mainChat(page).getByText('Dot main chat history stays here.'))).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: testInfo.outputPath('remote-bot.png') });

  const field = mainChat(page).getByRole('textbox');
  await field.fill('Ship it on Friday');
  await field.press('Enter');
  await expect.poll(() => dev.messages.map(({ path }) => path)).toEqual(['/chats/n-builder/message']);
  expect(JSON.stringify(dev.messages[0].body)).toContain('Ship it on Friday');
  expect(JSON.stringify(dev.messages[0].body)).not.toContain('remote:');

  await page.getByRole('region', { name: /^Needs you/ }).getByRole('button', { name: /^Keep drafts for a week/ }).click();
  await mainChat(page).getByText('A week', { exact: true }).click();
  await mainChat(page).getByRole('button', { name: 'Choose', exact: true }).click();
  await expect.poll(() => dev.mock.sent('answer').map(({ path, body }) => ({ path, body }))).toEqual([{ path: '/bots/decisions/d-ring/answer', body: { option: 0 } }]);
  await expect(page.getByRole('region', { name: /^Needs you/ })).not.toContainText('Keep drafts for a week?');
  expect(here.requests.filter(({ method, path }) => method !== 'GET' && path.startsWith('/bots/') && path !== '/bots/seen')).toEqual([]);
  // The rows of this machine with the same ids are as they were.
  await expect(page.getByRole('region', { name: /^Needs you/ })).toContainText('Notes: darker sidebar, or a white ring?');
});

test('New Bot is made on the machine that is picked, with that machine’s projects', async ({ page }, testInfo) => {
  const { here, dev } = await boot(page);
  await openBots(page);
  await expect(page.getByRole('region', { name: 'Bots on Build box' })).toBeVisible();
  await page.getByRole('button', { name: 'New Bot', exact: true }).click();
  const form = page.locator('.bot-surface-form');
  await form.getByRole('group', { name: 'Runs on' }).getByRole('button', { name: 'Build box' }).click();
  await form.getByRole('textbox', { name: 'Name', exact: true }).fill('Travel');
  await form.getByRole('group', { name: 'Where' }).getByRole('button', { name: 'Michi' }).click();
  await page.screenshot({ path: testInfo.outputPath('new-bot-runs-on.png') });
  await form.getByRole('button', { name: 'Create Travel', exact: true }).click();
  await expect.poll(() => dev.mock.sent('profiles').map(({ body }) => body)).toEqual([expect.objectContaining({ name: 'Travel', scope: [{ workspaceId: 'w-michi' }] })]);
  expect(here.sent('profiles')).toEqual([]);
  await expect(botRow(page, 'Travel, on Build box')).toHaveAttribute('aria-current', 'true');
});

test('an offline machine keeps its Bots in the list and offers Reconnect where the composer was', async ({ page }, testInfo) => {
  await page.clock.install();
  const { dev } = await boot(page);
  await openBots(page);
  await botRow(page, 'Dot, on Build box').click();
  await expect(mainChat(page).getByRole('textbox')).toBeVisible();
  dev.online = false;
  await expect.poll(() => page.evaluate(async () => {
    const modulePath = '/src/state/remoteRecovery.ts';
    const { getRemoteRecoveryIssues } = await import(modulePath);
    return getRemoteRecoveryIssues().length;
  }), { timeout: 20_000 }).toBe(1);
  // A short drop says nothing.
  await expect(mainChat(page).getByRole('textbox')).toBeVisible();
  await page.clock.fastForward(5 * 60_000);
  await expect(mainChat(page).getByText('Build box is offline')).toBeVisible();
  await expect(mainChat(page).getByRole('textbox')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Bots on Build box' }).getByText('Offline')).toHaveCount(1);
  await expect(botRow(page, 'Dot, on Build box, offline')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('remote-offline.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText('Build box is offline').filter({ visible: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('remote-offline-390.png') });
  await page.setViewportSize({ width: 1440, height: 900 });
  dev.online = true;
  await mainChat(page).getByRole('button', { name: /^(Reconnect|Connecting…)$/ }).click();
  await expect(mainChat(page).getByRole('textbox')).toBeVisible({ timeout: 20_000 });
  await expect(botRow(page, 'Dot, on Build box')).toBeVisible();
});
