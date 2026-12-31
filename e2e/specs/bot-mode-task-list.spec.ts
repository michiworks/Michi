import { expect, test, type Page } from '@playwright/test';
import { artifactsList, BOTS_WORKSPACE, bootBots, botRow, createBotsMock, openBots, openDetails, openFromArtifacts, openFromTasks, suggestionFixture, tasksList } from '../fixtures/botsFixtures';

/** A Bot's details (docs/features/bots.md): its tasks answered, started and refused in their list, what it made in the other, and each beside what it opens when zoomed. */

const mocked = () => createBotsMock({
  routines: { travel: [{ jobId: 'fares', name: 'Morning fares', schedule: 'Every day at 8', enabled: true, nextRunAt: null, runs: Array.from({ length: 9 }, (_, i) => ({ at: Date.now() - (i + 1) * 86_400_000, outcome: (['spoke', 'nothing', 'failed'] as const)[i % 3] })), said: 'Tokyo fell to ¥48,000.' }] },
  change: (data) => {
    data.suggestions.push(suggestionFixture('s-seats', 'travel', 'Pick seats for the flight home', {
      why: 'Seats open tomorrow, and this flight fills up.', detail: 'Two seats together, near the front, before they are gone.', until: Date.now() + 86_400_000,
    }));
    data.made.push({ id: 'pg-norway', botId: 'travel', title: 'Norway in ten days', workspaceId: BOTS_WORKSPACE, nodeId: 'n-norway', file: null, task: { id: 'norway', title: 'Norway, next summer' }, updatedAt: 1 });
    data.made.unshift({ id: 'pg-fares', botId: 'travel', title: 'Fare table', workspaceId: BOTS_WORKSPACE, nodeId: 'n-travel', file: 'fares.csv', updatedAt: 2 });
  },
});
const group = (page: Page, name: string) => tasksList(page).getByRole('region', { name: new RegExp(`^${name}`) });
const showTasks = (page: Page) => openDetails(page, 'Tasks');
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
    const details = page.getByRole('complementary', { name: 'Details' });
    await details.getByRole('button', { name: 'Zoom', exact: true }).click();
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
    await details.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(details).toHaveCount(0);
  });

  test('what it made is found by its task, opens with a way to that task, and zoomed stands beside the list', async ({ page }) => {
    await bootBots(page, mocked());
    await openBots(page);
    await openDetails(page, 'Artifacts');
    const details = page.getByRole('complementary', { name: 'Details' });
    await artifactsList(page).getByRole('searchbox', { name: 'Search artifacts' }).fill('next summer');
    await expect(artifactsList(page).locator('.made-row')).toHaveCount(1);
    await openFromArtifacts(page, 'Norway in ten days');
    await details.getByRole('button', { name: 'Made for Norway, next summer', exact: true }).click();
    await expect(details.getByRole('heading', { name: 'Norway, next summer', exact: true })).toBeVisible();
    await details.getByRole('button', { name: 'Back', exact: true }).click();
    await details.getByRole('button', { name: 'Back', exact: true }).click();
    await details.getByRole('button', { name: 'Zoom', exact: true }).click();
    await expect(details.getByRole('heading', { name: 'Fare table', exact: true })).toBeVisible();
    expect((await artifactsList(page).boundingBox())!.width).toBe(460);
    await openFromArtifacts(page, 'Norway in ten days');
    await expect(details.getByRole('heading', { name: 'Norway in ten days', exact: true })).toBeVisible();
    await expect(artifactsList(page)).toBeVisible();
    // One of each for the two of them, and what is open stays open.
    await expect(details.getByRole('button', { name: 'Close', exact: true })).toHaveCount(1);
    await details.getByRole('button', { name: 'Exit zoom', exact: true }).click();
    await expect(main(page)).toBeVisible();
    await expect(details.getByRole('heading', { name: 'Norway in ten days', exact: true })).toBeVisible();
  });
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the details are a page of their own with full-size targets, and Back returns to them', async ({ page }) => {
    await bootBots(page, mocked());
    await openBots(page);
    await openDetails(page, 'Artifacts');
    const list = page.locator('[data-bot-page="details"]');
    // What a finger reaches, whatever is drawn there: 44px across and down through its middle.
    const small = () => list.evaluate((root) => [...root.querySelectorAll('button')].filter((button) => {
      button.scrollIntoView({ block: 'center' });
      const box = button.getBoundingClientRect();
      if (!box.width) return false;
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      const reach = (dx: number, dy: number) => { let n = 0; while (n < 44 && button.contains(document.elementFromPoint(x + dx * (n + 1), y + dy * (n + 1)))) n++; return n; };
      return reach(-1, 0) + reach(1, 0) < 43 || reach(0, -1) + reach(0, 1) < 43;
    }).map((button) => `${button.getAttribute('aria-label') ?? button.textContent} ${button.getBoundingClientRect().width}x${button.getBoundingClientRect().height}`));
    await expect(artifactsList(page).locator('.made-row')).toHaveCount(2);
    expect(await small()).toEqual([]);
    expect(await list.evaluate((root) => root.scrollWidth - root.clientWidth)).toBe(0);
    await openDetails(page, 'Tasks');
    await group(page, 'Scheduled').getByRole('button', { name: /^Morning fares/ }).tap();
    await expect(group(page, 'Scheduled').getByRole('button', { name: 'Run now' })).toBeVisible();
    expect(await small()).toEqual([]);
    expect(await list.evaluate((root) => root.scrollWidth - root.clientWidth)).toBe(0);
    await openFromTasks(page, 'Norway, next summer');
    const task = page.locator('[data-bot-page="task"]');
    await expect(task).toHaveAttribute('data-shown', 'true');
    // The shell's Back is the one way out.
    await expect(task.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
    await expect(task.getByRole('button', { name: 'Close', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Go back', exact: true }).tap();
    await expect(page.locator('[data-bot-page="details"]')).toHaveAttribute('data-shown', 'true');
    await page.getByRole('button', { name: 'Go back', exact: true }).tap();
    await expect(page.locator('[data-bot-page="chat"]')).toHaveAttribute('data-shown', 'true');
    await expect(botRow(page, 'Travel')).toBeHidden();
  });
});
