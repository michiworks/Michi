import { expect, test } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';

// ⌘K sits where a panel at its height cap is centered, and its input stays
// put while typing shrinks the list below it.
for (const [width, height] of [[1440, 1000], [1280, 560]] as const) {
  test(`the command palette is centered and its input holds still (${width}×${height})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await installMockApi(page);
    await bootWithWorkspace(page, 'Palette position');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const panel = page.getByRole('dialog', { name: 'Command palette' });
    const input = panel.getByPlaceholder('Search chats, commands, messages…');
    await expect(input).toBeFocused();

    const cap = Math.min(height * 0.7, 640);
    await expect.poll(async () => Math.round((await panel.boundingBox())!.y)).toBe(Math.round((height - cap) / 2));
    const before = (await input.boundingBox())!.y;
    const opened = (await panel.boundingBox())!.height;

    await input.fill('settings');
    await expect.poll(async () => (await panel.boundingBox())!.height).toBeLessThan(opened);
    expect((await input.boundingBox())!.y).toBe(before);
  });
}
