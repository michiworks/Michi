import { test, expect, type Page } from '@playwright/test';
import { installMockApi, bootWithWorkspace } from '../fixtures/mockApi';
import { openSettings } from '../fixtures/shell';

async function installPiCatalog(page: Page) {
  await installMockApi(page, {
    custom: async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname.replace(/^.*\/api/, '');

      if (path === '/agent/status') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            runtime: 'pi',
            label: 'Pi (multi-provider)',
            capabilities: {
              modes: false,
              permissions: true,
              models: true,
              providerModels: true,
              reasoning: true,
              supportedReasoningLevels: ['low', 'medium', 'high', 'xhigh'],
              apiKeys: true,
              warmSessions: false,
              saveContext: true,
              spawnBranches: true,
            },
            availableRuntimes: [{ id: 'pi', label: 'Pi (multi-provider)', available: true }],
            provider: 'openrouter',
            providers: [{
              id: 'openrouter',
              label: 'OpenRouter',
              keyLabel: 'OpenRouter API key',
              keyUrl: 'https://openrouter.ai/keys',
              envVars: ['OPENROUTER_API_KEY'],
              defaultModel: 'stealth/ox-alpha',
              supportsReasoning: true,
              hasKey: true,
            }],
            model: 'stealth/ox-alpha',
            reasoning: 'high',
            hasRequiredKey: true,
          }),
        });
        return true;
      }

      if (path === '/agent/models' || path === '/agent/runtime-catalog') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            models: [
              { id: 'stealth/ox-alpha', label: 'Ox Alpha', description: 'Reasoning model for coding' },
              { id: 'anthropic/claude-sonnet-4.6', label: 'Claude Sonnet 4.6' },
              { id: 'google/gemini-3-pro', label: 'Gemini 3 Pro' },
            ],
            sanitizedModel: null,
            providers: [],
            capabilities: null,
          }),
        });
        return true;
      }

      return false;
    },
  });
  await bootWithWorkspace(page, 'Model Filter Workspace');
  return openSettings(page, 'Runtime (global)');
}

test('New chats opens the composer model picker under its chip, inside the window', async ({ page }, testInfo) => {
  const settings = await installPiCatalog(page);

  const chip = settings.getByRole('button', { name: /^New chats Pi/ });
  await expect(chip).toContainText('Ox Alpha');
  await chip.click();
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  await expect(picker.getByRole('menuitemradio', { name: 'Ox Alpha' })).toBeVisible();
  await expect(picker.getByRole('slider', { name: 'Thinking effort' })).toBeVisible();

  const chipBox = (await chip.boundingBox())!;
  const pickerBox = (await picker.boundingBox())!;
  expect(pickerBox.y).toBeGreaterThan(chipBox.y + chipBox.height - 1);
  expect(pickerBox.x + pickerBox.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.screenshot({ path: testInfo.outputPath('new-chats-picker.png'), fullPage: true });

  // Esc closes the picker and leaves Settings open, focus on the chip.
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await expect(chip).toBeFocused();
});

test('a saved API key is said in words on the line of the buttons beside it', async ({ page }, testInfo) => {
  const settings = await installPiCatalog(page);

  const status = settings.getByText('Key saved', { exact: true });
  await expect(status).toBeVisible();
  await expect(settings.getByLabel('OpenRouter API key')).toHaveCount(0);
  // Where the words themselves stand: the buttons have a box around theirs.
  const words = (locator: typeof status) => locator.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element.lastChild!);
    const { top, bottom } = range.getBoundingClientRect();
    return (top + bottom) / 2;
  });
  const line = await words(status);
  for (const name of ['Verify', 'Replace…', 'Clear']) {
    expect(Math.abs(await words(settings.getByRole('button', { name, exact: true })) - line), name).toBeLessThan(1);
  }
  const font = (locator: typeof status) => locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return [style.fontFamily, style.fontSize];
  });
  expect(await font(status)).toEqual(await font(settings.getByRole('button', { name: 'Verify', exact: true })));
  // Words, not a box that looks like a control (Settings since 2026-12-24).
  await expect(status).toHaveCSS('border-top-width', '0px');
  await page.screenshot({ path: testInfo.outputPath('api-key-saved.png'), fullPage: true });

  await settings.getByRole('button', { name: 'Replace…', exact: true }).click();
  const field = settings.getByLabel('OpenRouter API key');
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute('type', 'password');
  const fieldBox = (await field.boundingBox())!;
  const saveBox = (await settings.getByRole('button', { name: 'Save key', exact: true }).boundingBox())!;
  expect(Math.abs(fieldBox.height - saveBox.height)).toBeLessThan(1);
  await page.screenshot({ path: testInfo.outputPath('api-key-replacing.png'), fullPage: true });
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(settings.getByLabel('OpenRouter API key')).toHaveCount(0);
});
