import { expect, test } from '@playwright/test';
import { bootBots, botRow, createBotsMock, openBots } from '../fixtures/botsFixtures';
import { composerEditor } from '../fixtures/shell';
import { expectTranscriptWithinPane } from '../fixtures/transcriptScrubber';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test('phone Bot transcript stays inside its pane before and after scrolling', async ({ page }) => {
  const mock = createBotsMock();
  const reply = `${Array(12).fill('Each answer runs long enough that the conversation spans many screens.').join('\n\n')}\n\nEnd of phone reply.`;
  await mock.install(page, true, { streamEvents: [
    { event: 'chunk', data: { text: reply } },
    { event: 'done', data: { stopReason: 'end_turn' } },
  ] });
  await page.goto('/');
  await openBots(page);
  const main = page.locator('[data-bot-page="chat"]');
  const pane = main.locator('.terminal-pane');
  const transcript = pane.locator('.terminal-pane__transcript');
  const handle = pane.locator('.transcript-scrubber__handle');
  const send = main.getByRole('button', { name: 'Send (Enter)', exact: true });
  for (let i = 1; i <= 3; i++) {
    await composerEditor(main).fill(`Phone message ${i}`);
    await send.tap();
    await expect(pane.locator('.terminal-message-assistant')).toHaveCount(i + 1);
    await expect(pane.locator('.terminal-message-assistant').last()).toContainText('End of phone reply.');
    await expect(send).toBeVisible();
    if (i === 2) {
      await expect(handle).not.toHaveAttribute('data-shown', '');
      await expectTranscriptWithinPane(pane);
    }
  }
  // A fourth question makes the long conversation's handle available.
  await expect(transcript).toHaveAttribute('data-scrubber', '');
  await transcript.evaluate((element) => {
    element.dispatchEvent(new Event('touchstart'));
    element.scrollTop = element.scrollHeight / 2;
  });
  await expect(handle).toHaveAttribute('data-shown', '');
  await expectTranscriptWithinPane(pane);
});

test('Bots in the phone drawer closes it on the list', async ({ page }) => {
  await bootBots(page, createBotsMock());
  await page.getByRole('button', { name: 'Open sidebar', exact: true }).tap();
  await page.getByRole('navigation', { name: 'Areas' }).locator('[data-area="bots"]').tap();
  const list = page.locator('[data-bot-page="list"]');
  await expect(list).toHaveAttribute('data-shown', 'true');
  await expect(page.getByRole('navigation', { name: 'Areas' })).toBeHidden();
  // The heads stand on the line their rows do, not at the screen's edge.
  const left = (text: string) => list.getByText(text, { exact: true }).evaluate((element) => element.getBoundingClientRect().left);
  const mark = await list.locator('.bot-row__mark').first().evaluate((element) => element.getBoundingClientRect().left);
  expect([await left('Needs you'), await left('Bots')]).toEqual([mark, mark]);
});

test('phone Back steps branch → task → conversation → list, and the conversation keeps its draft', async ({ page }) => {
  await bootBots(page, createBotsMock());
  await openBots(page);
  const main = page.locator('[data-bot-page="chat"]');
  const back = page.getByRole('button', { name: 'Go back', exact: true });
  await expect(main).toHaveAttribute('data-shown', 'true');
  await expect(main).toContainText('Travel main chat history stays here.');
  await composerEditor(main).fill('Phone draft still here');
  await main.evaluate((node) => { node.setAttribute('data-e2e-main', 'original'); });

  await main.getByRole('button', { name: 'Open branch: Main chat branch', exact: true }).tap();
  const branch = page.locator('[data-bot-page="conversation"]');
  await expect(branch).toHaveAttribute('data-shown', 'true');
  await expect(branch).toContainText('Main chat branch history stays here.');
  await expect(main).toHaveAttribute('aria-hidden', 'true');
  await back.tap();
  await expect(branch).toHaveCount(0);
  await expect(main).toHaveAttribute('data-shown', 'true');
  await expect(main).toHaveAttribute('data-e2e-main', 'original');
  await expect(composerEditor(main)).toHaveText('Phone draft still here');
  await back.tap();
  await expect(page.locator('[data-bot-page="list"]')).toHaveAttribute('data-shown', 'true');

  // A question whose task has no card here opens the task at the step that asks; its conversation lies over that.
  await botRow(page, /^Which flight home\?/).tap();
  const task = page.locator('[data-bot-page="task"]');
  await expect(task).toHaveAttribute('data-shown', 'true');
  await expect(task.getByRole('heading', { name: 'Which flight home?' })).toBeVisible();
  await task.getByRole('button', { name: 'Open conversation', exact: true }).first().tap();
  await expect(branch).toHaveAttribute('data-shown', 'true');
  await back.tap();
  await expect(task).toHaveAttribute('data-shown', 'true');
  await back.tap();
  await expect(main).toHaveAttribute('data-shown', 'true');
});

test('phone: a question opens in its card from Needs you, the next one after the answer, and the line brings a far one back', async ({ page }) => {
  const mock = createBotsMock({ cards: ['home'], since: 8 });
  await bootBots(page, mock);
  await openBots(page);
  const main = page.locator('[data-bot-page="chat"]');
  const back = page.getByRole('button', { name: 'Go back', exact: true });
  const flight = main.getByRole('region', { name: 'Which flight home?', exact: true });
  const line = main.locator('.ask-line');
  await expect(line).toHaveAttribute('data-shown', '');
  expect((await line.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await line.tap();
  await expect(flight.getByRole('button', { name: 'Book it', exact: true })).toBeInViewport({ ratio: 1 });
  await expect(line).not.toHaveAttribute('data-shown', '');
  await back.tap();
  await expect(page.locator('[data-bot-page="list"]')).toHaveAttribute('data-shown', 'true');

  await botRow(page, /^Which flight home\?/).tap();
  await expect(main).toHaveAttribute('data-shown', 'true');
  await expect(page.locator('[data-bot-page="task"]')).toHaveCount(0);
  await expect(flight.getByRole('button', { name: 'Book it', exact: true })).toBeInViewport({ ratio: 1 });
  await flight.getByText('07:15 → 12:10', { exact: true }).tap();
  await flight.getByRole('button', { name: 'Book it', exact: true }).tap();
  await expect(main.getByRole('region', { name: 'Pay Yuki a ¥8,000 deposit?', exact: true })).toBeVisible();
  expect(mock.sent('answer').map((req) => req.path)).toEqual(['/bots/decisions/d-flight/answer']);
  await expect(page.locator('[data-bot-page="task"]')).toHaveCount(0);
});
