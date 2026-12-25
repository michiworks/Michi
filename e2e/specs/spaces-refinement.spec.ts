import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import { PAGE_BLOCK_CATALOG, PAGE_BLOCK_TYPES, type PageLayoutRule } from 'michi-shared';
import { bootWithWorkspace, installMockApi, chooseOption } from '../fixtures/mockApi';
import { createPagesMockController } from '../fixtures/pagesFixtures';
import { leaveSettings, openArea, openSettings } from '../fixtures/shell';

const evidence = resolve('.artifacts/spaces-michi-refinement');
// The catalog lists every block type that has an example, except references (BuiltinComponents.tsx).
const builtinCount = PAGE_BLOCK_TYPES.filter((type) => PAGE_BLOCK_CATALOG[type].example && PAGE_BLOCK_CATALOG[type].category !== 'references').length;

for (const palette of ['bone', 'monokai']) test(`Space settings and component previews stay plain and usable in ${palette}`, async ({ page }) => {
  mkdirSync(evidence, { recursive: true });
  const mock = createPagesMockController();
  const errors: string[] = [];
  let rules: PageLayoutRule[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1050 });
  await installMockApi(page, { custom: async route => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (path === '/api/prefs' && method === 'GET') {
      await route.fulfill({ json: { prefs: { onboardingCompletedAt: 1, terminalPalette: palette, uiFont: 'Geist' } } }); return true;
    }
    if (/\/workspaces\/[^/]+\/components$/.test(path)) {
      await route.fulfill({ json: { revision: 0, items: [] } }); return true;
    }
    if (/\/workspaces\/[^/]+\/maintenance$/.test(path)) {
      await route.fulfill({ json: { config: null, job: null, status: null, backlog: { plans: [], pendingSources: 0, attentionSources: 0 }, excludedSpaceIds: [], catchUpSuggestions: [] } }); return true;
    }
    if (path.startsWith('/api/pages/page-1/layout-rules')) {
      if (method === 'POST') {
        const body = route.request().postDataJSON();
        const rule: PageLayoutRule = { id: 'rule-1', text: body.text, createdBy: 'user', createdAt: Date.now(), sourceMessage: null };
        rules = [rule];
        await route.fulfill({ json: rule });
      } else {
        if (method === 'DELETE') rules = [];
        await route.fulfill({ json: { items: rules } });
      }
      return true;
    }
    if (path === '/api/pages/page-1' && method === 'PATCH') {
      const body = route.request().postDataJSON();
      const saved = mock.pages.get('page-1')!;
      expect(body.revision).toBe(saved.revision);
      saved.title = body.title; saved.revision++;
      await route.fulfill({ json: { page: saved } }); return true;
    }
    return mock.handle(route);
  } });
  await bootWithWorkspace(page, 'Release workspace');
  await openArea(page, 'spaces');
  await page.locator('.spaces-side').getByRole('button', { name: 'New page', exact: true }).click();
  const create = page.locator('.spaces-modal');
  await create.getByLabel('Name').fill('Launch plan');
  await chooseOption(page, create, 'Start from', 'Release');
  await create.getByRole('button', { name: 'Create', exact: true }).click();
  const space = page.locator('main.space-doc');
  await expect(space.getByRole('heading', { name: 'Launch plan', exact: true })).toBeVisible();
  await expect(space.getByText('The release is in review.')).toBeVisible();
  await page.screenshot({ path: resolve(evidence, `space-${palette}.png`) });

  // Page settings is the first item of the page's ⋯, in the top bar (owner 2026-12-23).
  await page.locator('.terminal-topbar').getByRole('button', { name: 'Page actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Page settings', exact: true }).click();
  const settings = page.getByRole('region', { name: 'Page settings', exact: true });
  await expect(settings.getByText('No layout rules yet.')).toBeVisible();
  await settings.getByLabel('Page name').fill('Release plan');
  await settings.getByRole('button', { name: 'Save name' }).click();
  await expect(settings.getByRole('heading', { name: 'Release plan · Settings' })).toBeVisible();
  await settings.getByRole('button', { name: 'Put risks first', exact: true }).click();
  await settings.getByRole('button', { name: 'Add rule', exact: true }).click();
  await expect(settings.getByRole('button', { name: 'Delete rule: Put risks first' })).toBeVisible();
  await page.screenshot({ path: resolve(evidence, `space-settings-${palette}.png`) });
  await settings.getByRole('button', { name: 'Browse components' }).click();
  const catalog = page.getByRole('region', { name: 'Built-in components' });
  await expect(catalog.getByRole('article')).toHaveCount(builtinCount);
  await expect(page.getByLabel('Component code')).toHaveCount(0);
  await expect(catalog.getByRole('button', { name: 'All', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const previewTask = catalog.getByRole('checkbox', { name: 'Verify the installer' });
  await previewTask.click();
  // A ticked item folds under its checklist's "Show N done" row.
  await catalog.getByRole('button', { name: 'Show 2 done', exact: true }).click();
  await expect(previewTask).toBeChecked();
  expect(mock.pages.get('page-1')!.blocks.some(block => block.type === 'checklist')).toBe(false);
  await page.screenshot({ path: resolve(evidence, `space-components-${palette}.png`) });
  await catalog.getByRole('searchbox').fill('metrics');
  await expect(catalog.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Metrics', exact: true }) })).toHaveCount(1);
  await catalog.getByRole('button', { name: /^Add metrics to the page$/i }).click();
  // The closing panel stays in the DOM, hidden and inert, until its collapse ends.
  await expect(space.locator('.component-catalog')).toHaveCount(0);
  await expect(space.locator('[data-michi-block="metrics"]')).toBeVisible();
  expect(mock.pages.get('page-1')!.blocks.some(block => block.type === 'metrics')).toBe(true);

  // Page settings is the first item of the page's ⋯, in the top bar (owner 2026-12-23).
  await page.locator('.terminal-topbar').getByRole('button', { name: 'Page actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Page settings', exact: true }).click();
  await expect(settings.getByLabel('Page name')).toHaveValue('Release plan');
  await settings.getByRole('button', { name: 'Delete rule: Put risks first' }).click();
  await expect(settings.getByText('No layout rules yet.')).toBeVisible();
  await page.setViewportSize({ width: 940, height: 850 });
  expect(await settings.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: resolve(evidence, `space-settings-narrow-${palette}.png`) });

  await page.setViewportSize({ width: 1440, height: 1050 });
  await settings.getByLabel('Page name').fill('Draft name stays here');
  const settingsElement = await settings.elementHandle();
  await openSettings(page, 'Appearance');
  const globalDrawer = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(globalDrawer).toBeVisible();
  await expect(space).toBeVisible();
  await expect(page.locator('.terminal-topbar')).toHaveAttribute('data-page', 'space');
  await page.screenshot({ path: resolve(evidence, `global-settings-drawer-${palette}.png`) });
  await leaveSettings(page);
  expect(await settingsElement?.evaluate(element => element.isConnected)).toBe(true);
  await expect(settings.getByLabel('Page name')).toHaveValue('Draft name stays here');

  // The desktop's Pages sidebar has no Pages settings row; the component library is in Settings › <name> › Pages
  // (owner 2026-12-23).
  await expect(page.locator('.spaces-side').getByRole('button', { name: 'Pages settings' })).toHaveCount(0);
  // Settings › Meta agent is part of Settings › <name> now (DESIGN-v2 §1.5): Background work under Model, First read under Pages.
  const agent = await openSettings(page, 'Michi');
  const library = agent.getByRole('region', { name: 'Pages', exact: true });
  await library.getByRole('button', { name: 'Browse components' }).click();
  await expect(library.getByRole('region', { name: 'Built-in components' }).getByRole('article')).toHaveCount(builtinCount);
  await expect(library.getByLabel('Workspace', { exact: true })).toBeVisible();
  await page.screenshot({ path: resolve(evidence, `settings-components-${palette}.png`) });
  await library.getByRole('button', { name: 'Close components' }).click();
  await expect(library.getByRole('region', { name: 'Built-in components' })).toHaveCount(0);
  const model = agent.getByRole('region', { name: 'Model', exact: true });
  await expect(model.getByRole('combobox', { name: 'Check-ins and Pages upkeep', exact: true })).toBeVisible();
  await expect(agent.getByRole('region', { name: 'Pages', exact: true }).getByRole('combobox', { name: 'First read' })).toBeVisible();
  for (const row of await model.locator('.settings-row').all()) {
    await expect(row).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  }
  await page.screenshot({ path: resolve(evidence, `settings-meta-agent-${palette}.png`) });
  expect(errors).toEqual([]);
});
