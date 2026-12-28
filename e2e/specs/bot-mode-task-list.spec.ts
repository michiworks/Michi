import { expect, test, type Page } from '@playwright/test';
import { BOTS_WORKSPACE, bootBots, botRow, createBotsMock, openBots, openFromTasks, suggestionFixture, tasksList } from '../fixtures/botsFixtures';

/** Every task of a Bot in one list (docs/features/bots.md): answered, started and refused in it, and beside the task when zoomed. */

const mocked = () => createBotsMock({
  change: (data) => {
    data.suggestions.push(suggestionFixture('s-seats', 'travel', 'Pick seats for the flight home', {
      why: 'Seats open tomorrow, and this flight fills up.', detail: 'Two seats together, near the front, before they are gone.', until: Date.now() + 86_400_000,
    }));
    data.made.push({ id: 'pg-norway', botId: 'travel', title: 'Norway in ten days', workspaceId: BOTS_WORKSPACE, nodeId: 'n-norway', file: null, updatedAt: 1 });
  },
});
const group = (page: Page, name: string) => tasksList(page).getByRole('region', { name: new RegExp(`^${name}`) });
const showTasks = (page: Page) => page.getByRole('button', { name: 'Travel tasks', exact: true }).click();
const main = (page: Page) => page.locator('[data-bot-pane="main"]');

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('questions are answered in their lines, one after the other', async ({ page }) => {
    const mock = mocked();
    await bootBots(page, mock);
    await openBots(page);
    await showTasks(page);
    await group(page, 'Needs you').getByRole('button', { name: /Which flight home\?/ }).click();
    const flight = tasksList(page).getByRole('region', { name: 'Which flight home?', exact: true });
    await flight.getByRole('radio', { name: /^07:15/ }).check();
    await flight.getByRole('button', { name: 'Book it', exact: true }).click();
    const next = tasksList(page).getByRole('region', { name: 'Pay Yuki a ¥8,000 deposit?', exact: true });
    await expect(next).toBeFocused();
    await expect(flight).toHaveCount(0);
    expect(mock.sent('answer').map((req) => req.path)).toEqual(['/bots/decisions/d-flight/answer']);
    await expect(page.getByRole('region', { name: 'Needs you, 2' })).toBeVisible();
  });

  test('a suggestion is refused with a way back, then started; typed words are a task', async ({ page }) => {
    const mock = mocked();
    await bootBots(page, mock);
    await openBots(page);
    // Nothing outside the list counts it.
    await expect(page.getByRole('region', { name: 'Needs you, 3' })).toBeVisible();
    await showTasks(page);
    const title = 'Pick seats for the flight home';
    await tasksList(page).getByRole('button', { name: `Not this: ${title}` }).click();
    await expect(tasksList(page).getByText(title)).toHaveCount(0);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(group(page, 'Suggested').getByText(title)).toBeVisible();
    expect(mock.sent('dismiss').map((req) => req.body)).toEqual([{ dismissed: true }, { dismissed: false }]);
    await tasksList(page).getByRole('button', { name: `Start “${title}”` }).click();
    await expect(group(page, 'Working').getByText(title)).toBeVisible();
    await expect(group(page, 'Suggested')).toHaveCount(0);

    const field = tasksList(page).getByRole('textbox', { name: 'Add a task' });
    await field.fill('Find a pet hotel');
    await field.press('Enter');
    await expect(group(page, 'Working').getByText('Find a pet hotel')).toBeVisible();
    await expect(field).toHaveValue('');
  });

  test('zoomed, the list stands beside the task, and Esc brings the conversation back', async ({ page }) => {
    await bootBots(page, mocked());
    await openBots(page);
    await showTasks(page);
    await tasksList(page).getByRole('button', { name: 'Zoom', exact: true }).click();
    const details = page.getByRole('complementary', { name: 'Details' });
    await expect(details.getByRole('heading', { name: 'Home for New Year', exact: true })).toBeVisible();
    await expect(main(page)).toBeHidden();
    await openFromTasks(page, 'Norway, next summer');
    const task = page.locator('[data-bot-panel="task"]');
    await expect(task.getByRole('heading', { name: 'Norway, next summer', exact: true })).toBeVisible();
    const [left, right] = [(await tasksList(page).boundingBox())!, (await task.boundingBox())!];
    expect(left.width).toBe(460);
    expect(right.x).toBe(left.x + left.width);
    await page.keyboard.press('Escape');
    await expect(main(page)).toBeVisible();
    await task.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(tasksList(page)).toBeVisible();
    await tasksList(page).getByRole('button', { name: 'Close', exact: true }).click();
    await expect(details).toHaveCount(0);
  });
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the list is a page of its own with full-size targets, and Back returns to it', async ({ page }) => {
    await bootBots(page, mocked());
    await openBots(page);
    await page.getByRole('button', { name: 'Travel tasks', exact: true }).tap();
    const list = tasksList(page);
    await expect(group(page, 'Suggested')).toBeVisible();
    const small = await list.evaluate((root) => [...root.querySelectorAll('button')].filter((button) => {
      const box = button.getBoundingClientRect();
      return box.width > 0 && (box.height < 44 || box.width < 44);
    }).map((button) => `${button.getAttribute('aria-label') ?? button.textContent} ${button.getBoundingClientRect().width}x${button.getBoundingClientRect().height}`));
    expect(small).toEqual([]);
    expect(await list.evaluate((root) => root.scrollWidth - root.clientWidth)).toBe(0);
    await openFromTasks(page, 'Norway, next summer');
    await expect(page.locator('[data-bot-page="task"]')).toHaveAttribute('data-shown', 'true');
    await page.getByRole('button', { name: 'Go back', exact: true }).tap();
    await expect(page.locator('[data-bot-page="tasks"]')).toHaveAttribute('data-shown', 'true');
    await page.getByRole('button', { name: 'Go back', exact: true }).tap();
    await expect(page.locator('[data-bot-page="chat"]')).toHaveAttribute('data-shown', 'true');
    await expect(botRow(page, 'Travel')).toBeHidden();
  });
});
