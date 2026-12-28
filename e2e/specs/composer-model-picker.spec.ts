import { expect, test, type Page } from '@playwright/test';
import { bootWithWorkspace } from '../fixtures/mockApi';
import { installComposerModels, pickEffort } from '../fixtures/composerModels';
import { COMPOSER_EDITOR } from '../fixtures/shell';

async function open(page: Page) {
  await page.getByRole('button', { name: /^Model settings:/ }).click();
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  await expect(picker).toBeVisible();
  return picker;
}

test('a model or effort click applies and keeps settings open; Escape returns to the draft', async ({ page }, testInfo) => {
  const { status, ensures } = await installComposerModels(page);
  await bootWithWorkspace(page, 'Model picker');
  const editor = page.locator(COMPOSER_EDITOR).first();
  await editor.fill('Keep this draft');
  const picker = await open(page);
  await expect(picker.getByRole('searchbox')).toBeFocused();
  await picker.getByRole('menuitemradio', { name: 'GPT-5.3 Codex', exact: true }).click();
  await expect(picker).toBeVisible();
  await expect.poll(() => status.model).toBe('gpt-5.3-codex');
  await expect(picker.getByRole('menuitemradio', { name: 'GPT-5.3 Codex', exact: true })).toHaveAttribute('aria-checked', 'true');
  await expect(picker.locator('.composer-picker-skeletons')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  await picker.evaluate(async element => {
    await Promise.all(element.getAnimations({ subtree: true }).filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})));
  });
  await picker.screenshot({ path: testInfo.outputPath('desktop-picker.png') });
  await pickEffort(picker, 'High');
  await expect.poll(() => status.reasoning).toBe('high');
  await expect(picker.getByRole('slider', { name: 'Thinking effort' })).toHaveAttribute('aria-valuetext', 'High');
  await expect(picker).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await expect(editor).toHaveText('Keep this draft');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect.poll(() => ensures.length).toBe(1);
});

test('search, arrows and Enter operate only on visible models', async ({ page }) => {
  const { status } = await installComposerModels(page);
  await bootWithWorkspace(page, 'Keyboard models');
  const picker = await open(page), input = picker.getByRole('searchbox');
  await input.fill('Limited model');
  await input.press('Enter');
  await expect.poll(() => status.model).toBe('limited');
  await expect(picker).toBeVisible();
  await input.press('ArrowRight');
  await input.press('Enter');
  await expect(picker).toBeHidden();
  await expect.poll(() => status.reasoning).toBe('high');
  const again = await open(page);
  await again.getByRole('searchbox').fill('no-such-model');
  await expect(again.getByText('No matching models')).toBeVisible();
  await again.getByRole('searchbox').press('Enter');
  expect(status.model).toBe('limited');
});

test('favorites survive reopening and a new pin does not move open shortcuts', async ({ page }) => {
  const { status } = await installComposerModels(page);
  await bootWithWorkspace(page, 'Favorite models');
  let picker = await open(page);
  await picker.getByRole('button', { name: 'Pin GPT-5.3 Codex', exact: true }).click();
  await expect(picker.getByRole('button', { name: 'Unpin GPT-5.3 Codex', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  picker = await open(page);
  const favorites = picker.locator('[data-group="favorites"]');
  await picker.getByRole('button', { name: 'Favorites', exact: true }).click();
  await expect(favorites.getByRole('menuitemradio', { name: 'GPT-5.3 Codex', exact: true })).toBeVisible();
  await expect(favorites.getByText('⌘1')).toBeVisible();
  await picker.getByRole('button', { name: 'Codex', exact: true }).click();
  await picker.getByRole('button', { name: 'Pin GPT-5.4', exact: true }).click();
  await expect(picker.getByRole('button', { name: 'Unpin GPT-5.4', exact: true })).toBeVisible();
  await picker.getByRole('button', { name: 'Favorites', exact: true }).click();
  await expect(favorites.getByRole('menuitemradio')).toHaveCount(1);
  await picker.getByRole('searchbox').press('Meta+1');
  await expect(picker).toBeHidden();
  await expect.poll(() => status.model).toBe('gpt-5.3-codex');
  // The model in use is a favorite now, so the picker opens there.
  picker = await open(page);
  await expect(picker.getByRole('button', { name: 'Favorites', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(favorites.getByRole('menuitemradio', { checked: true })).toHaveAccessibleName('GPT-5.3 Codex');
  await expect(favorites.getByRole('menuitemradio')).toHaveCount(2);
});

test('a click on a runtime switches to its first model; another model and effort apply without closing', async ({ page }) => {
  const { status } = await installComposerModels(page);
  await bootWithWorkspace(page, 'Runtime groups');
  const picker = await open(page);
  await picker.getByRole('button', { name: 'Claude', exact: true }).click();
  await expect.poll(() => status.runtime).toBe('claude');
  await expect.poll(() => status.model).toBe('claude-opus-4-6');
  await expect(picker.getByRole('menuitemradio', { checked: true })).toHaveAccessibleName('Claude Opus 4.6');
  await picker.getByRole('menuitemradio', { name: 'Claude Sonnet 4.6', exact: true }).click();
  await expect.poll(() => status.model).toBe('claude-sonnet-4-6');
  await expect(picker).toBeVisible();
  await expect(picker.getByRole('group', { name: 'Model in use' })).toContainText('Claude Sonnet 4.6');
  await pickEffort(picker, 'High');
  await expect.poll(() => status.reasoning).toBe('high');
  await expect(picker).toBeVisible();
});

test('each Pi provider has its own row in the left column; search finds models of any runtime', async ({ page }) => {
  await installComposerModels(page);
  await bootWithWorkspace(page, 'Provider groups');
  const picker = await open(page);
  await picker.getByRole('button', { name: 'OpenRouter · Pi', exact: true }).click();
  await expect(picker.getByRole('group', { name: 'OpenRouter · Pi', exact: true }).getByRole('menuitemradio')).toHaveCount(12);
  await picker.getByRole('button', { name: 'Codex', exact: true }).click();
  await picker.getByRole('searchbox').fill('Provider Model 11');
  // The three configured providers of this fixture share one catalog.
  await expect(picker.getByRole('menuitemradio', { name: 'Provider Model 11', exact: true })).toHaveCount(3);
});

test('saving errors keep the model list available for another choice', async ({ page }) => {
  await installComposerModels(page, { failSave: true });
  await bootWithWorkspace(page, 'Retry models');
  const picker = await open(page);
  await picker.getByRole('menuitemradio', { name: 'GPT-5.3 Codex', exact: true }).click();
  await expect(picker.getByRole('alert')).toContainText('could not be saved');
  await expect(picker).toBeVisible();
  await picker.getByRole('menuitemradio', { name: 'GPT-5.3 Codex', exact: true }).click();
  await expect(picker.getByRole('menuitemradio', { name: 'GPT-5.3 Codex', exact: true })).toHaveAttribute('aria-checked', 'true');
});

test('one click on a runtime shows its models, picks one and keeps the runtime lit', async ({ page }) => {
  await installComposerModels(page);
  await bootWithWorkspace(page, 'Runtime rail');
  const picker = await open(page);
  await expect(picker.locator('.composer-picker-skeletons')).toHaveCount(0);
  const groups = picker.getByRole('menu', { name: 'Models', exact: true }).getByRole('group');
  for (const [name, count] of [['Local · Pi', 12], ['Codex', 6], ['OpenAI · Pi', 12], ['Claude', 2], ['OpenRouter · Pi', 12]] as const) {
    const row = picker.getByRole('button', { name, exact: true });
    await row.click();
    await expect(row).toHaveAttribute('aria-pressed', 'true');
    await expect(picker.locator('.composer-picker-rail [aria-pressed="true"]')).toHaveCount(1);
    await expect(groups).toHaveCount(1);
    await expect(groups).toHaveAccessibleName(name);
    await expect(groups.getByRole('menuitemradio')).toHaveCount(count);
    await expect(groups.getByRole('menuitemradio', { checked: true })).toHaveCount(1);
  }
});

test('a name the list cuts off is shown whole on hover', async ({ page }) => {
  await installComposerModels(page);
  const long = 'GPT-5.4 Codex Experimental Preview With A Long Name';
  await page.route(/\/api\/agent\/(models|runtime-catalog)/, async (route) => {
    await route.fulfill({ json: { models: [{ id: 'gpt-5.4', label: 'GPT-5.4' }, { id: 'long', label: long }], providers: [], sanitizedModel: null } });
  });
  await bootWithWorkspace(page, 'Long names');
  const picker = await open(page), tip = page.getByRole('tooltip');
  await picker.getByRole('menuitemradio', { name: 'GPT-5.4', exact: true }).first().hover();
  await picker.getByRole('menuitemradio', { name: long, exact: true }).first().hover();
  await expect(tip).toHaveText(long);
});
