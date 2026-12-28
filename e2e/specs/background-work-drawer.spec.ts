import { test, expect, type Locator, type Page } from '@playwright/test';
import { backgroundWorkState, openBackgroundWork } from '../fixtures/backgroundWorkFixtures';

/**
 * The Background work drawer on a conversation with everything going at once:
 * what needs the person on top and answered on its card, what runs in rows,
 * what is done behind a line; each item a page that goes back to the list as
 * it was. Mocked: Runs, workflows and commands come from the feeds'
 * snapshots, and the fixture records what the drawer asks the backend to do.
 */

const drawerOf = (page: Page) => page.getByRole('dialog', { name: 'Background work' });
const section = (drawer: Locator, id: 'needs' | 'running' | 'done') => drawer.locator(`[data-section="${id}"]`);

async function openList(page: Page, tap = false) {
  const badge = page.getByTestId('pane-background-work-badge').or(page.getByRole('button', { name: /background work/i })).first();
  await (tap ? badge.tap() : badge.click());
  const drawer = drawerOf(page);
  await expect(drawer.getByTestId('background-work-list')).toBeVisible();
  return drawer;
}

/** Nothing in the drawer is wider than the drawer. */
async function noSidewaysScroll(drawer: Locator) {
  expect(await drawer.evaluate((root) => [root, ...root.querySelectorAll('.bgw-scroll')]
    .filter((element) => element.scrollWidth > element.clientWidth + 1).map((element) => element.className))).toEqual([]);
}

test('what needs you is on top, and is answered or opened as a chat from its card', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const calls = await openBackgroundWork(page, backgroundWorkState(), {});
  const drawer = await openList(page);

  // Asks first, the longest wait on top, then the failure. A finished Run's changes are its parent agent's.
  const cards = section(drawer, 'needs').getByTestId('background-work-card');
  await expect(cards).toHaveCount(3);
  expect((await cards.evaluateAll((items) => items.map((item) => item.getAttribute('data-reason')))).slice(0, 2)).toEqual(['asks', 'asks']);
  await expect(section(drawer, 'running').getByTestId('background-work-row')).toHaveCount(4);
  const [needs, running, done] = await Promise.all((['needs', 'running', 'done'] as const).map((id) => section(drawer, id).boundingBox()));
  expect(running!.y).toBeGreaterThan(needs!.y);
  expect(done!.y).toBeGreaterThan(running!.y);
  await noSidewaysScroll(drawer);

  const question = cards.filter({ hasText: 'Check the phone layout' });
  await question.getByRole('textbox', { name: 'Your reply' }).fill('Let it wrap');
  await question.getByRole('button', { name: 'Send reply' }).click();
  await expect.poll(() => calls.answered.map((call) => call.runId)).toEqual(['run-phone']);

  await drawer.getByTestId('background-work-done').click();
  await section(drawer, 'done').getByTestId('background-work-row').filter({ hasText: 'Rename the settings keys' }).click();
  const changes = drawer.getByTestId('background-work-changes');
  await expect(changes).toContainText('14 files');
  await expect(changes.getByRole('button')).toHaveCount(0);
  await drawer.getByRole('button', { name: 'Back to All' }).click();

  await cards.filter({ hasText: 'Where Michi writes prefs today' }).getByRole('button', { name: 'Open as chat' }).click();
  await expect.poll(() => calls.opened).toEqual(['run-prefs']);
  // The new chat shows beside the one it came from, with the agent's face and its task as the first message.
  await expect(drawer).toHaveCount(0);
  const caption = page.locator('.pane-caption', { hasText: 'Where Michi writes prefs today' });
  await expect(caption.locator('.bot-face')).toBeVisible();
  await expect(page.locator('.terminal-sidebar .sb-branch-row', { hasText: 'Where Michi writes prefs today' }).locator('.bot-face')).toBeVisible();
  await expect(page.locator('.terminal-message-user', { hasText: 'Where Michi writes prefs today' }).locator('.terminal-message-thread-source')).toHaveText('From Payment retry design');
  expect(errors).toEqual([]);
});

test('an agent is a page: its task, its steps, what it does now; and Back finds the list where it was', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  const calls = await openBackgroundWork(page, backgroundWorkState(Date.now(), true), {});
  const drawer = await openList(page);
  await drawer.getByTestId('background-work-more').click();
  await drawer.getByTestId('background-work-done').click();
  const list = drawer.getByTestId('background-work-list');
  const row = section(drawer, 'running').getByTestId('background-work-row').filter({ hasText: 'How VS Code resolves conflicts' });
  await row.scrollIntoViewIfNeeded();
  const scrolled = await list.evaluate((element) => element.scrollTop);
  const count = await list.getByTestId('background-work-row').count();

  await row.click();
  const inside = drawer.getByTestId('background-work-agent');
  await expect(inside.getByTestId('background-work-task')).toContainText('merges settings when two machines changed the same key');
  await expect(inside).toContainText('It keeps three copies');
  await expect(inside).toContainText('settingsMerge.ts');
  await drawer.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect.poll(() => calls.cancelled).toEqual(['run-vscode']);

  await drawer.getByRole('button', { name: 'Back to All' }).click();
  await expect(row).toBeFocused();
  expect(await list.evaluate((element) => element.scrollTop)).toBe(scrolled);
  await expect(list.getByTestId('background-work-row')).toHaveCount(count);
});

test('a workflow is a page of its stages, and one of its agents a page inside it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openBackgroundWork(page, backgroundWorkState(), {});
  const drawer = await openList(page);
  const row = section(drawer, 'running').getByTestId('background-work-row').filter({ hasText: 'Migrate callers' });
  // Its stages show on the row already.
  await expect(row.locator('.bgw-bar > span')).toHaveCount(4);
  await expect(row).toContainText('2 of 4');
  await row.click();
  const workflow = drawer.getByTestId('background-work-workflow');
  await expect(workflow.getByTestId('background-work-head')).toContainText('Stage 2 of 4');
  await workflow.getByTestId('workflow-node').filter({ hasText: 'invoice.ts' }).click();
  await expect(drawer.getByTestId('background-work-step').or(drawer.getByTestId('background-work-agent')).getByTestId('background-work-head')).toContainText('invoice.ts');
  await drawer.getByRole('button', { name: 'Back to Migrate callers' }).click();
  await expect(workflow).toBeVisible();
  await drawer.getByRole('button', { name: 'Back to All' }).click();
  await expect(drawer.getByTestId('background-work-list')).toBeVisible();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the same screens fill it, with finger-sized targets, and Back goes up one level', async ({ page }) => {
    await openBackgroundWork(page, backgroundWorkState(Date.now(), true), {});
    const drawer = await openList(page, true);
    expect((await drawer.boundingBox())!.width).toBeGreaterThanOrEqual(388);
    await noSidewaysScroll(drawer);
    const small = await drawer.evaluate((root) => [...root.querySelectorAll('button')]
      .filter((button) => { const box = button.getBoundingClientRect(); return box.width > 0 && box.height < 43.5; }).map((button) => button.textContent || button.getAttribute('aria-label')));
    expect(small).toEqual([]);

    await section(drawer, 'running').getByTestId('background-work-row').filter({ hasText: 'How VS Code resolves conflicts' }).tap();
    await expect(drawer.getByTestId('background-work-agent')).toBeVisible();
    await noSidewaysScroll(drawer);
    await page.goBack();
    await expect(drawer.getByTestId('background-work-list')).toBeVisible();
    await drawer.getByRole('button', { name: 'Close' }).tap();
    await expect(drawer).toHaveCount(0);
  });
});
