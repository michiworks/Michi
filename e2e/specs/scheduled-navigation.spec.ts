import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openArea } from '../fixtures/shell';

async function boot(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false, reduceMotion: true }));
    localStorage.setItem('michi:migrated', '1');
  });
  await installMockApi(page, {
    workspaces: [{ workspace: { id: 'ws-1', name: 'Scheduled workspace', created_at: 1 }, trees: [], nodes: [], edges: [], messages: [], contexts: [], artifacts: [] }],
    custom: async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/meta-agent/overview') {
        await route.fulfill({ json: {
          state: 'running', runtime: { runtimeId: 'claude', providerId: null, modelId: null, reasoning: null, followsGlobal: true },
          today: { checks: 0, checksTruncated: false, modelCalls: 0, writes: 0, pendingProposals: 0 },
          cursors: [], recentRuns: [], managedJobIds: [],
        } });
        return true;
      }
      if (path === '/api/scheduled-jobs') {
        await route.fulfill({ json: {
          jobs: [{
            id: 'job-1', workspaceId: 'ws-1', name: 'Morning digest', prompt: 'Summarize overnight changes',
            schedule: { kind: 'every', everySeconds: 3600 }, enabled: true, autoPaused: false,
            runtimeId: null, providerId: null, modelId: null, reasoning: null, permissionMode: 'trust',
            sessionMode: 'fresh', notify: true, timeoutSeconds: 1800, consecutiveFailures: 0,
            activeRunId: null, lastRunAt: null, nextRunAt: null, lastStatus: null, lastError: null,
            persistentNodeId: null, createdAt: 1, updatedAt: 1,
          }],
          scheduler: { active: true, serviceMode: false, timezone: 'UTC' },
        } });
        return true;
      }
      if (path === '/api/scheduled-jobs/preview') {
        await route.fulfill({ json: { valid: true, nextRuns: [] } });
        return true;
      }
      if (path === '/api/scheduled-jobs/job-1/runs') {
        await route.fulfill({ json: { runs: [] } });
        return true;
      }
      return false;
    },
  });
  await page.goto('/');
  await expect(page.locator('.home-page')).toBeVisible();
}

test('ordinary job details and sidebar selection restore together after closing', async ({ page }) => {
  await boot(page);
  await openArea(page, 'scheduled');
  const open = page.getByRole('button', { name: 'Open Morning digest', exact: true });
  await open.click();
  // The job opens in a cell beside the list (owner 2026-12-23), not in a dialog over it.
  const job = page.getByRole('region', { name: 'Scheduled job', exact: true });
  await expect(job.getByRole('heading', { name: 'Morning digest', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(open).toBeVisible();
  await expect(open).toHaveAttribute('aria-current', 'true');
  await page.keyboard.press('Escape');
  await expect(job).toBeHidden();
  await expect(open).toBeFocused();
  const row = page.locator('.scheduled-side').getByRole('button', { name: 'Morning digest', exact: true });
  await expect(row).not.toHaveAttribute('aria-current');
  await page.getByRole('button', { name: 'Navigate back', exact: true }).click();
  await expect(job).toBeVisible();
  await expect(page.locator('.scheduled-side [aria-label="Morning digest"]')).toHaveAttribute('aria-current', 'true');
  await job.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(job).toBeHidden();
  await row.click();
  await expect(job).toBeVisible();
});

test('a page too narrow for the list and the cell opens the job in its dialog', async ({ page }) => {
  // 300px of sidebar leave the page 600px: under the 920px the list and the 560px cell need.
  await page.setViewportSize({ width: 900, height: 800 });
  await boot(page);
  await openArea(page, 'scheduled');
  await page.getByRole('button', { name: 'Open Morning digest', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Scheduled job', exact: true });
  await expect(dialog.getByRole('heading', { name: 'Morning digest', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Scheduled job', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

for (const width of [1440, 390]) {
  test.describe(`Unattended editor at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: width === 390 });
    test('fixes permissions, thread and visibility and saves the mode', async ({ page }, testInfo) => {
      await boot(page);
      await openArea(page, 'scheduled');
      // A phone opens Scheduled with its list in the drawer, over the page.
      await (width === 390
        ? page.locator('.scheduled-side').getByRole('button', { name: 'Morning digest', exact: true })
        : page.getByRole('button', { name: 'Open Morning digest', exact: true })).click();
      // The job's cell: beside the list at 1440, the whole screen on a phone.
      await page.getByRole('region', { name: 'Scheduled job', exact: true }).getByRole('button', { name: 'Edit', exact: true }).click();
      const editor = page.getByRole('dialog', { name: 'Edit scheduled job', exact: true });
      await expect(editor.getByRole('radio', { name: 'Interactive', exact: true })).toBeChecked();
      await editor.getByRole('radio', { name: 'Unattended', exact: true }).check();
      await expect(editor.getByRole('radiogroup', { name: 'Permissions', exact: true })).toHaveCount(0);
      await expect(editor.getByRole('radiogroup', { name: 'Thread', exact: true })).toHaveCount(0);
      await expect(editor.getByRole('radiogroup', { name: 'Runs show', exact: true })).toHaveCount(0);
      await expect(editor.getByText('Trust · New thread each run · Only in Scheduled', { exact: true })).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: testInfo.outputPath(`unattended-${width}.png`), animations: 'disabled' });
      await editor.getByRole('radio', { name: 'Interactive', exact: true }).check();
      await expect(editor.getByRole('radio', { name: 'New thread each run', exact: true })).toBeChecked();
      await expect(editor.getByRole('radio', { name: 'Only in Scheduled', exact: true })).toBeChecked();
      await editor.getByRole('radio', { name: 'Unattended', exact: true }).check();
      const saved = page.waitForRequest((request) => request.method() === 'PATCH' && new URL(request.url()).pathname === '/api/scheduled-jobs/job-1');
      await page.route('**/api/scheduled-jobs/job-1', async (route) => {
        await route.fulfill({ json: { ...route.request().postDataJSON(), id: 'job-1' } });
      });
      await editor.getByRole('button', { name: 'Save changes', exact: true }).click();
      expect((await saved).postDataJSON()).toMatchObject({ runMode: 'unattended', permissionMode: 'trust', sessionMode: 'fresh', visibility: 'scheduled' });
    });
  });
}
