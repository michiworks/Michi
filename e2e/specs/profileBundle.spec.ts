import { expect, test } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';
import { openSettings } from '../fixtures/shell';

const envelope = {
  format: 'michi-profile', version: 1, createdAt: 1,
  kdf: { name: 'scrypt', logN: 17, r: 8, p: 1, salt: 'AAAAAAAAAAAAAAAAAAAAAA==' },
  cipher: { name: 'aes-256-gcm', iv: 'AAAAAAAAAAAAAAAA', tag: 'AAAAAAAAAAAAAAAAAAAAAA==' },
  data: 'AA==',
};
const preview = {
  exportedAt: Date.UTC(2026, 10, 26, 9), sourceVersion: '0.9.0',
  sections: [
    { id: 'prefs', total: 24, add: 0, update: 3, same: 21, skip: 0, notes: [] },
    { id: 'agent', total: 7, add: 0, update: 0, same: 7, skip: 0, notes: [] },
    { id: 'memory', total: 319, add: 319, update: 0, same: 0, skip: 0, notes: [{ code: 'workspaces_created', count: 5, names: ['michi', 'Beaver', 'Documentation', 'Desk', 'Status'] }] },
    { id: 'skills', total: 2, add: 1, update: 0, same: 0, skip: 1, notes: [{ code: 'skills_kept', count: 1, names: ['sync-to-public'] }] },
    { id: 'delegation', total: 1, add: 1, update: 0, same: 0, skip: 0, notes: [] },
    { id: 'scheduledJobs', total: 9, add: 9, update: 0, same: 0, skip: 0, notes: [{ code: 'jobs_paused', count: 9 }] },
    { id: 'companion', total: 1, add: 0, update: 1, same: 0, skip: 0, notes: [] },
  ],
};

test('exports an encrypted profile, then previews and imports one part by part', async ({ page }, testInfo) => {
  const imports: unknown[] = [];
  await installMockApi(page, { custom: async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/profile-bundle/export') {
      expect(route.request().postDataJSON()).toEqual({ passphrase: 'correct horse battery' });
      await route.fulfill({ json: envelope });
      return true;
    }
    if (url.pathname === '/api/profile-bundle/preview') {
      await route.fulfill({ json: preview });
      return true;
    }
    if (url.pathname === '/api/profile-bundle/import') {
      imports.push(route.request().postDataJSON());
      await route.fulfill({ json: { sections: preview.sections, failed: [], reload: true } });
      return true;
    }
    return false;
  } });
  await bootWithWorkspace(page, 'Profile test');
  const settings = await openSettings(page, 'Data & backup');
  const section = settings.locator('.settings-profile');

  await section.getByRole('button', { name: 'Export…' }).click();
  await section.getByLabel('Passphrase').fill('correct horse battery');
  await section.getByLabel('Again').fill('correct horse battery');
  await page.evaluate(() => document.fonts.ready);
  await section.screenshot({ path: testInfo.outputPath('profile-export.png') });
  const download = page.waitForEvent('download');
  await section.getByRole('button', { name: 'Download' }).click();
  expect((await download).suggestedFilename()).toMatch(/^michi-profile-\d{4}-\d{2}-\d{2}\.michi-profile$/);

  await section.getByLabel('Profile file').setInputFiles({ name: 'mine.michi-profile', mimeType: 'application/octet-stream', buffer: Buffer.from(JSON.stringify(envelope)) });
  await section.getByLabel('Passphrase').fill('correct horse battery');
  await section.getByRole('button', { name: 'Preview' }).click();
  await expect(section.getByText('Import into this Michi')).toBeVisible();
  await expect(section.getByText('Arrive paused')).toBeVisible();
  await section.getByRole('switch', { name: 'Import Companion' }).click();
  await section.screenshot({ path: testInfo.outputPath('profile-preview.png') });
  expect(imports).toHaveLength(0);
  await section.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(section.getByRole('button', { name: 'Reload Michi' })).toBeVisible();
  expect(imports).toEqual([{ bundle: envelope, passphrase: 'correct horse battery', sections: ['prefs', 'memory', 'skills', 'delegation', 'scheduledJobs'] }]);
  await section.screenshot({ path: testInfo.outputPath('profile-done.png') });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(settings).toHaveAttribute('data-stacked', '');
  const content = settings.locator('.terminal-settings-content');
  expect(await content.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});
