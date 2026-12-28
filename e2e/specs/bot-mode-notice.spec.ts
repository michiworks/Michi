import { expect, test, type Locator } from '@playwright/test';
import { bootBots, botRow, createBotsMock, openBots, openFromTasks } from '../fixtures/botsFixtures';
import { approvalArmed } from '../fixtures/approvalArm';

/**
 * A tool approval in a Bot's task: the shell's Needs you notice holds it while
 * its conversation is not on screen, and leaves Bot mode's controls usable.
 * On a desktop it sits left of the right column and below the caption row; on
 * a phone, below the page's top row.
 */

const box = async (locator: Locator) => {
  const found = await locator.boundingBox();
  if (!found) throw new Error('not laid out');
  return { left: found.x, right: found.x + found.width, top: found.y, bottom: found.y + found.height };
};

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  for (const [label, optionId] of [['Allow once', 'once'], ['Deny', 'deny']] as const) {
    test(`the notice clears the column and the caption and gives way to the request on screen; ${label} answers only that`, async ({ page }) => {
      const mock = createBotsMock({ approval: true, cards: ['publish'] });
      await bootBots(page, mock);
      await openBots(page);
      const notice = page.getByRole('region', { name: 'Needs you queue' });
      await expect(notice).toContainText('Publish 0.2');
      const main = page.getByRole('region', { name: 'Main chat', exact: true });
      const caption = main.locator('header').first();
      await expect.poll(async () => (await box(notice)).right).toBe(1440);
      expect((await box(notice)).top).toBeGreaterThanOrEqual((await box(caption)).bottom);

      // Another task in the column: its head stays free.
      await openFromTasks(page, 'Norway, next summer');
      const side = page.getByRole('complementary', { name: 'Details' });
      await expect(side.getByRole('heading', { name: 'Norway, next summer' })).toBeVisible();
      await expect.poll(async () => (await box(notice)).right).toBeLessThanOrEqual((await box(side)).left);
      expect((await box(notice)).top).toBeGreaterThanOrEqual((await box(caption)).bottom);

      // From Needs you to the task's card, and on to the one card that takes the answer.
      await botRow(page, /^Run review-demo publish\?/).click();
      await expect(side).toHaveCount(0);
      await main.getByRole('button', { name: 'Open conversation', exact: true }).click();
      const card = page.getByRole('group', { name: 'Permission request', exact: true });
      await expect(card).toHaveCount(1);
      await expect(card).toContainText('review-demo publish draft-7');
      await expect(card).toContainText('/work/review');
      await expect(notice).toHaveCount(0);
      await expect(page.getByRole('button', { name: label, exact: true })).toHaveCount(1);
      await approvalArmed(page);
      await card.getByRole('button', { name: label, exact: true }).click();
      await expect.poll(() => mock.requests.filter((req) => req.path.endsWith('/permission-response'))).toEqual([
        expect.objectContaining({ method: 'POST', path: '/chats/n-publish/permission-response', body: expect.objectContaining({ requestId: 42, optionId }) }),
      ]);
    });
  }
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the notice leaves the caption’s Settings usable', async ({ page }) => {
    await bootBots(page, createBotsMock({ approval: true }));
    await openBots(page);
    const main = page.locator('[data-bot-page="chat"]');
    const notice = page.getByRole('region', { name: 'Needs you queue' });
    await expect(notice).toContainText('Publish 0.2');
    const settings = main.getByRole('button', { name: 'Travel settings', exact: true });
    expect((await box(notice)).top).toBeGreaterThanOrEqual((await box(settings)).bottom);
    await settings.tap();
    await expect(page.locator('[data-bot-page="about"]')).toHaveAttribute('data-shown', 'true');
  });
});
