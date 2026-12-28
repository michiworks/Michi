import { expect, test } from '@playwright/test';
import { bootBots, createBotsMock, openBots } from '../fixtures/botsFixtures';

test.use({ viewport: { width: 1440, height: 900 } });

test('New Bot asks for a face, a name, what it looks after, where and a model, and opens the Bot it made', async ({ page }) => {
  const mock = createBotsMock();
  await mock.install(page, true, { custom: async (route) => {
    if (!new URL(route.request().url()).pathname.endsWith('/agent/runtime-catalog')) return false;
    await route.fulfill({ json: {
      models: [{ id: 'mock-model', label: 'Mock model', isDefault: true }, { id: 'alternate-model', label: 'Alternate model' }],
      providers: [], capabilities: { models: true, modes: false, permissions: true, nativeResume: false },
    } });
    return true;
  } });
  await page.goto('/');
  await expect(page.locator('.home-page')).toBeVisible();
  await openBots(page);
  await page.getByRole('button', { name: 'New Bot', exact: true }).click();
  const form = page.locator('.bot-surface-form');
  await expect(form.getByText(/Permission|Memory/)).toHaveCount(0);
  await form.getByRole('textbox', { name: 'Name', exact: true }).fill('Planner');
  await form.getByRole('textbox', { name: 'What does it look after?', exact: true }).fill('Plans releases.');
  await form.getByRole('button', { name: /^Model/ }).click();
  const picker = page.getByRole('dialog', { name: 'Model settings', exact: true });
  await picker.getByRole('menuitemradio', { name: 'Alternate model' }).click();
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await form.getByRole('button', { name: 'Create Planner', exact: true }).click();
  await expect.poll(() => mock.sent('profiles').map((req) => req.body)).toEqual([
    expect.objectContaining({ name: 'Planner', charter: 'Plans releases.', runtime: expect.objectContaining({ runtimeId: 'mock', modelId: 'alternate-model' }) }),
  ]);
  expect(mock.sent('profiles')[0].body).not.toHaveProperty('permissionTier');
  await expect(form).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Main chat', exact: true }).getByRole('heading', { name: 'Planner', exact: true })).toBeVisible();
});

test('New Bot offers the projects used last, and the rest in a list that Esc closes on its own', async ({ page }) => {
  const mock = createBotsMock({ projects: ['Chats', 'Status', 'Garden', 'Tickets', 'Atlas'] });
  await bootBots(page, mock);
  await openBots(page);
  await page.getByRole('button', { name: 'New Bot', exact: true }).click();
  const form = page.locator('.bot-surface-form');
  const where = form.getByRole('group', { name: 'Where' });
  await expect(where.getByRole('button', { pressed: true })).toHaveText(['Every project']);
  await expect(where.getByRole('button')).toHaveText(['Every project', 'Michi', 'Chats', 'Status', 'Garden', '2 more']);
  await where.getByRole('button', { name: '2 more' }).click();
  const list = page.getByRole('dialog', { name: 'Projects' });
  await expect(list.getByRole('combobox')).toBeFocused();
  await expect(list).toBeInViewport({ ratio: 1 });
  // Where it is laid out, whatever its entrance has reached.
  const left = await list.evaluate((el: HTMLElement) => el.offsetLeft);
  await list.getByRole('option', { name: 'Tickets' }).click();
  await page.keyboard.type('atl');
  await expect(list.getByRole('option')).toHaveCount(1);
  expect(await list.evaluate((el: HTMLElement) => el.offsetLeft)).toBe(left);
  await page.keyboard.press('Enter');
  await expect(where.getByRole('button', { pressed: true })).toHaveText(['Tickets', 'Atlas']);
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await expect(form).toBeVisible();
  await expect(where.getByRole('button', { name: 'More' })).toBeFocused();
  await form.getByRole('textbox', { name: 'Name', exact: true }).fill('Planner');
  await form.getByRole('button', { name: 'Create Planner', exact: true }).click();
  await expect.poll(() => mock.sent('profiles').map((req) => req.body.scope)).toEqual([[{ workspaceId: 'w-Tickets' }, { workspaceId: 'w-Atlas' }]]);
});

test('a Bot’s page saves a field as it is left, with the revision it read; Michi keeps its name and face', async ({ page }) => {
  const mock = createBotsMock();
  await bootBots(page, mock);
  await openBots(page, 'Michi');
  const side = page.getByRole('complementary', { name: 'Details' });
  await page.getByRole('button', { name: 'Michi settings', exact: true }).click();
  await expect(side.getByRole('heading', { name: 'Michi', exact: true })).toBeVisible();
  await expect(side.getByRole('textbox', { name: 'Name', exact: true })).toHaveCount(0);
  await expect(side.getByRole('button', { name: /Change its face|Archive/ })).toHaveCount(0);

  await openBots(page, 'Travel');
  await page.getByRole('button', { name: 'Travel settings', exact: true }).click();
  const charter = side.getByRole('textbox', { name: 'What it looks after', exact: true });
  await charter.fill('Plans every trip.');
  await charter.blur();
  await expect.poll(() => mock.sent('profile')).toEqual([
    expect.objectContaining({ method: 'PATCH', path: '/bots/profiles/travel', body: { charter: 'Plans every trip.', expectRevision: 1 } }),
  ]);
  await expect(charter).toHaveValue('Plans every trip.');
});

test('Archive says what stops, takes the Bot out of the list, and Undo brings it back', async ({ page }) => {
  await bootBots(page, createBotsMock());
  await openBots(page, 'Travel');
  await page.getByRole('button', { name: 'Travel settings', exact: true }).click();
  await page.getByRole('complementary', { name: 'Details' }).getByRole('button', { name: /Archive/ }).click();
  const ask = page.getByRole('dialog', { name: 'Archive Travel?' }).or(page.getByRole('alertdialog', { name: 'Archive Travel?' }));
  await expect(ask).toContainText('2 open tasks stop with it.');
  await ask.getByRole('button', { name: 'Archive', exact: true }).click();
  const travel = page.locator('.area-side .bot-row').filter({ hasText: 'Travel' });
  await expect(travel).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(travel).toHaveCount(1);
});
