import { expect, test } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';

// The palette's rows are grouped in several menu lists inside one scrolling
// container. A wheel over any group must scroll that container.
test.use({ viewport: { width: 1280, height: 560 } });

test('the command palette scrolls with the mouse wheel', async ({ page }) => {
  await installMockApi(page);
  await bootWithWorkspace(page, 'Palette scroll');
  // Clicking waits for the closing workspace dialog to release its overlay.
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const list = page.locator('[data-menu="palette"]');
  await expect(list).toBeVisible();
  const overflow = await list.evaluate((el) => el.scrollHeight - el.clientHeight);
  expect(overflow).toBeGreaterThan(40);

  await list.evaluate((el) => { el.scrollTop = 0; });
  // Over a row of the first group, then over the next group's rows.
  const box = (await list.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 20);
  await page.mouse.wheel(0, 120);
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 20);
  await page.mouse.wheel(0, 2000);
  await expect.poll(() => list.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
});

test('typed words keep Start under the list, in view however far the list scrolls', async ({ page }) => {
  await installMockApi(page);
  await bootWithWorkspace(page, 'Palette scroll');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Command palette' });
  const list = page.locator('[data-menu="palette"]');
  // In a window too short to show the rows the letter finds.
  await page.setViewportSize({ width: 1280, height: 250 });
  await dialog.getByPlaceholder('Find or do anything').fill('a');
  const start = dialog.getByRole('list', { name: 'Start' });
  await expect(start).toContainText('Start “a”');
  await expect.poll(() => list.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(40);
  const edges = async () => {
    const [l, s, d] = await Promise.all([list.boundingBox(), start.boundingBox(), dialog.boundingBox()]);
    return { listBottom: l!.y + l!.height, startTop: s!.y, startBottom: s!.y + s!.height, dialogBottom: d!.y + d!.height };
  };
  for (const top of [0, 100_000]) {
    await list.evaluate((el, y) => { el.scrollTop = y; }, top);
    const at = await edges();
    // The list ends where Start begins, and Start ends inside the panel.
    expect(Math.abs(at.listBottom - at.startTop)).toBeLessThanOrEqual(1);
    expect(at.startBottom).toBeLessThanOrEqual(at.dialogBottom + 1);
  }
});
