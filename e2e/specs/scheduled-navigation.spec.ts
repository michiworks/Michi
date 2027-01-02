import { expect, test, type Locator, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openArea } from '../fixtures/shell';

const HOUR = 3_600_000;
/** About the median length of a job's prompt (2,350 characters). */
const LONG_PROMPT = Array.from({ length: 14 }, (_, i) =>
  `${i + 1}. Read what changed in area ${i + 1} since the last run, compare it with the plan, and say in two sentences what moved, what is late and who has to decide something.`).join('\n\n');

async function boot(page: Page, { palette = 'black', job = {} }: { palette?: string; job?: Record<string, unknown> } = {}) {
  await page.addInitScript((terminalPalette) => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false, reduceMotion: true, terminalPalette }));
    localStorage.setItem('michi:migrated', '1');
  }, palette);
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
            persistentNodeId: null, createdAt: 1, updatedAt: 1, ...job,
          }],
          scheduler: { active: true, serviceMode: false, timezone: 'UTC' },
        } });
        return true;
      }
      if (path === '/api/scheduled-jobs/preview') {
        const first = new Date(2027, 0, 4, 2, 45).getTime();
        await route.fulfill({ json: { valid: true, nextRuns: [first, first + 8 * HOUR, first + 16 * HOUR] } });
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

/** Opens the job's Edit form from its cell: beside the list on a desktop, the whole screen on a phone. */
async function openEditor(page: Page, phone: boolean): Promise<Locator> {
  await openArea(page, 'scheduled');
  // A phone opens Scheduled with its list in the drawer, over the page.
  await (phone
    ? page.locator('.scheduled-side').getByRole('button', { name: 'Morning digest', exact: true })
    : page.getByRole('button', { name: 'Open Morning digest', exact: true })).click();
  await page.getByRole('region', { name: 'Scheduled job', exact: true }).getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Edit scheduled job', exact: true });
  await expect(editor.getByText(/02:45/)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return editor;
}

async function pick(page: Page, editor: Locator, row: string, option: RegExp) {
  const button = editor.getByRole('button', { name: new RegExp(`^${row} `) });
  // The form's own scroll closes a menu, so it ends before the menu opens.
  await button.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await button.click();
  await page.getByRole('menu', { name: row, exact: true }).getByRole('menuitemradio', { name: option }).click();
}

/** How far the element's content runs past it. */
const overflow = (locator: Locator) => locator.evaluate((el) => ({ x: el.scrollWidth - el.clientWidth, y: el.scrollHeight - el.clientHeight }));
const DAILY = { prompt: LONG_PROMPT, schedule: { kind: 'cron', expression: '45 2 * * *', timezone: 'UTC' } };

for (const palette of ['black', 'bone']) {
  test(`the job form shows its prompt and every setting at once (${palette})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await boot(page, { palette, job: DAILY });
    const editor = await openEditor(page, false);
    await expect(editor.getByRole('button', { name: 'Save', exact: true })).toBeInViewport({ ratio: 1 });
    const panes = [editor, editor.locator('.sched-editor-body'), editor.locator('.sched-editor-side')];
    for (const pane of panes) expect(await overflow(pane)).toEqual({ x: 0, y: 0 });
    const [prompt, side] = await Promise.all([editor.getByRole('textbox', { name: 'Prompt', exact: true }), panes[2]].map((item) => item.boundingBox()));
    // The prompt ends where the settings do.
    expect(Math.abs(prompt!.y + prompt!.height - side!.y - side!.height)).toBeLessThanOrEqual(1);
    await expect(editor.getByRole('textbox', { name: 'Time of day', exact: true })).toHaveValue('02:45');
    await page.screenshot({ path: testInfo.outputPath(`form-${palette}.png`), animations: 'disabled' });
    await editor.getByText(/02:45/).hover();
    await expect(page.getByRole('tooltip')).toHaveText('If Michi is off or asleep at run time, the job runs once when it is back.');
    await editor.getByRole('button', { name: /^Runs show / }).click();
    await expect(page.getByRole('menu', { name: 'Runs show', exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`form-menu-${palette}.png`), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(editor).toBeVisible();
    for (const mode of ['Interval', 'Once', 'Cron']) {
      await editor.getByRole('radio', { name: mode, exact: true }).check();
      await expect(editor.getByText(mode === 'Once' ? /02:45$/ : /02:45 · 10:45 · 18:45$/)).toBeVisible();
      expect((await overflow(panes[2])).x).toBe(0);
      if (mode === 'Once') await expect(editor.getByLabel('Run at', { exact: true })).toHaveCSS('color-scheme', palette === 'black' ? 'dark' : 'light');
      await page.screenshot({ path: testInfo.outputPath(`form-${mode.toLowerCase()}-${palette}.png`), animations: 'disabled' });
    }
  });
}

test('a row opens the model picker, and its menu takes the picker’s place', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page, { job: { ...DAILY, runtimeId: 'claude', modelId: 'sonnet', reasoning: 'high' } });
  const editor = await openEditor(page, false);
  const runsOn = editor.getByRole('button', { name: /^Runs on / });
  await runsOn.click();
  await page.getByRole('menuitem', { name: 'Choose a model…', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Model settings', exact: true });
  await expect(picker).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('form-picker.png'), animations: 'disabled' });
  await runsOn.click();
  await expect(picker).toHaveCount(0);
  await expect(page.getByRole('menu', { name: 'Runs on', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(editor).toBeVisible();
});

test('a narrow window puts the job form in one column over its footer', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 800, height: 800 });
  await boot(page, { job: DAILY });
  await openArea(page, 'scheduled');
  await page.getByRole('button', { name: 'Open Morning digest', exact: true }).click();
  await page.getByRole('dialog', { name: 'Scheduled job', exact: true }).getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Edit scheduled job', exact: true });
  await expect(editor.getByText(/02:45/)).toBeAttached();
  const [prompt, side] = await Promise.all([editor.getByRole('textbox', { name: 'Prompt', exact: true }), editor.locator('.sched-editor-side')].map((item) => item.boundingBox()));
  expect(side!.y).toBeGreaterThan(prompt!.y + prompt!.height);
  expect((await overflow(editor.locator('.sched-editor-body'))).x).toBe(0);
  await expect(editor.getByRole('button', { name: 'Save', exact: true })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath('form-narrow.png'), animations: 'disabled' });
});

test.describe('the job form on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test('is one column that scrolls over its footer', async ({ page }, testInfo) => {
    await boot(page, { job: DAILY });
    const editor = await openEditor(page, true);
    const body = editor.locator('.sched-editor-body');
    const save = editor.getByRole('button', { name: 'Save', exact: true });
    await expect(save).toBeInViewport({ ratio: 1 });
    expect((await overflow(body)).x).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    await expect(editor.getByLabel('Time of day', { exact: true })).toHaveAttribute('type', 'time');
    await expect(editor.getByText('If Michi is off or asleep at run time, the job runs once when it is back.', { exact: true })).toBeVisible();
    const sizes = await editor.locator('.sched-day, .sched-editor-side :is(.ui-input, .ui-select, .ui-form-menu), .sched-editor-actions .ui-btn')
      .evaluateAll((controls) => controls.map((control) => control.getBoundingClientRect().height));
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: testInfo.outputPath('form-phone-top.png'), animations: 'disabled' });
    await body.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect(editor.getByRole('checkbox', { name: 'Notify me when a run finishes', exact: true })).toBeInViewport({ ratio: 1 });
    await expect(save).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: testInfo.outputPath('form-phone-bottom.png'), animations: 'disabled' });
  });
});

for (const width of [1440, 390]) {
  test.describe(`Unattended editor at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: width === 390 });
    test('fixes permissions, thread and visibility and saves the mode', async ({ page }, testInfo) => {
      await boot(page, { job: { prompt: LONG_PROMPT } });
      const editor = await openEditor(page, width === 390);
      await expect(editor.getByRole('button', { name: 'Run mode Interactive', exact: true })).toBeVisible();
      await pick(page, editor, 'Run mode', /^Unattended/);
      const fixed = ['Permissions Trust', 'Thread New thread each run', 'Runs show Only in Scheduled']
        .map((name) => editor.getByRole('button', { name, exact: true }));
      for (const row of fixed) await expect(row).toBeDisabled();
      await page.screenshot({ path: testInfo.outputPath(`unattended-${width}.png`), animations: 'disabled' });
      await pick(page, editor, 'Run mode', /^Interactive/);
      for (const row of fixed) await expect(row).toBeEnabled();
      await pick(page, editor, 'Run mode', /^Unattended/);
      const saved = page.waitForRequest((request) => request.method() === 'PATCH' && new URL(request.url()).pathname === '/api/scheduled-jobs/job-1');
      await page.route('**/api/scheduled-jobs/job-1', async (route) => {
        await route.fulfill({ json: { ...route.request().postDataJSON(), id: 'job-1' } });
      });
      await editor.getByRole('button', { name: 'Save', exact: true }).click();
      expect((await saved).postDataJSON()).toMatchObject({ runMode: 'unattended', permissionMode: 'trust', sessionMode: 'fresh', visibility: 'scheduled' });
    });
  });
}
