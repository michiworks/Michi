import { expect, test } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';

/**
 * A Review bound to its chat: the chat's caption toggle opens it right beside
 * the chat, a window too narrow for both shows it as a sheet over the chat's
 * slot, and closing it returns to the chat. The mock backend has no
 * review provider (review reads answer 424 unavailable), so the Review says "Not
 * loaded", never an empty list.
 */
test('the chat’s Review opens beside it, covers it when narrow, and closes back to it', async ({ page }) => {
  await installMockApi(page);
  await bootWithWorkspace(page);
  await page.locator(COMPOSER_EDITOR).first().fill('What is left on CR-123456?');
  await page.getByRole('button', { name: /Send \(Enter\)/ }).click();

  const strip = page.locator('.terminal-dashboard');
  const tracks = strip.locator(':scope > [data-node-id]');
  await expect(tracks).toHaveCount(1);
  const chatId = await tracks.first().getAttribute('data-node-id');

  const toggle = page.getByTestId('pane-review-toggle');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');

  // Beside its chat, as the next track.
  await expect(tracks).toHaveCount(2);
  await expect(tracks.nth(0)).toHaveAttribute('data-node-id', chatId!);
  await expect(tracks.nth(1)).toHaveAttribute('data-node-id', `pane:review:chat:${encodeURIComponent(chatId!)}`);
  const review = page.locator('[data-pane-kind="review"]');
  await expect(review.getByText('Not loaded').first()).toBeVisible();
  await expect(review.locator('.review-tree')).toHaveCount(0);
  await expect(page.getByRole('separator', { name: 'Resize pane 1 and its Review' })).toBeVisible();

  // Too narrow for both: the Review covers the chat's slot, the chat inert beneath.
  await page.setViewportSize({ width: 900, height: 720 });
  expect(await strip.evaluate((el) => el.clientWidth)).toBeLessThan(720);
  const sheet = page.locator('[data-review-sheet]');
  await expect(sheet).toBeVisible();
  await expect(tracks).toHaveCount(1);
  await expect(tracks.first()).toHaveAttribute('inert', '');
  const slot = await tracks.first().boundingBox();
  const cover = await sheet.boundingBox();
  expect(Math.abs(slot!.x - cover!.x)).toBeLessThan(2);
  expect(Math.abs(slot!.width - cover!.width)).toBeLessThan(2);

  await sheet.getByRole('button', { name: 'Close Review' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(tracks.first()).not.toHaveAttribute('inert', '');
  await expect(page.locator(COMPOSER_EDITOR).first()).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
});
