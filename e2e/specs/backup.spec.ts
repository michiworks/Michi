import { expect, test } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';
import { openSettings } from '../fixtures/shell';

const MB = 1024 * 1024;
const backupContents = { gzipRatio: 0.25, workspaces: [
  { id: 'ws-a', name: 'Michi-Remote', conversations: 972, archivedConversations: 141, artifacts: 100,
    bytes: { conversations: 173 * MB, archived: 15 * MB, toolOutput: 383 * MB, archivedToolOutput: 21 * MB, agentRuns: 35 * MB } },
  { id: 'ws-b', name: 'Dashboard-Remote', conversations: 334, archivedConversations: 29, artifacts: 21,
    bytes: { conversations: 62 * MB, archived: 2 * MB, toolOutput: 128 * MB, archivedToolOutput: 3 * MB, agentRuns: 0 } },
  { id: 'ws-c', name: 'life', conversations: 66, archivedConversations: 0, artifacts: 3,
    bytes: { conversations: 5 * MB, archived: 0, toolOutput: 12 * MB, archivedToolOutput: 0, agentRuns: 0 } },
] };

test('exports the chosen workspaces and restores only after preview confirmation', async ({ page }) => {
  const archive = { app: 'michi', version: 1, workspaces: [
    { workspace: { id: 'old', name: 'Recovered' }, trees: [], nodes: [], edges: [], messages: [], contexts: [] },
  ] };
  let imports = 0;
  let selection: unknown = null;
  await installMockApi(page, { custom: async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/backup/contents') {
      await route.fulfill({ json: backupContents });
      return true;
    }
    if (url.pathname === '/api/backup/export' && route.request().method() === 'POST') {
      selection = route.request().postDataJSON();
      await route.fulfill({ body: Buffer.from([0x1f, 0x8b, 0, 0]), contentType: 'application/gzip' });
      return true;
    }
    if (url.pathname === '/api/backup/import') {
      expect(url.searchParams.get('mode')).toBe('merge');
      expect(route.request().postDataJSON()).toEqual(archive);
      imports++;
      await route.fulfill({ json: { imported: true, workspaceCount: 1 } });
      return true;
    }
    return false;
  } });
  await bootWithWorkspace(page, 'Backup test');
  const settings = await openSettings(page, 'Data & backup');
  await settings.getByRole('checkbox', { name: /Dashboard-Remote/ }).click();
  await settings.getByRole('button', { name: /Tool output/ }).click();
  const download = page.waitForEvent('download');
  await settings.getByRole('button', { name: 'Export backup' }).click();
  expect((await download).suggestedFilename()).toMatch(/^michi-backup-.*\.jsonl\.gz$/);
  expect(selection).toEqual({ workspaceIds: ['ws-a', 'ws-c'],
    include: { artifacts: true, archived: false, toolOutput: true, agentRuns: true } });
  await settings.getByLabel('Backup file').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(archive)) });
  await expect(settings.getByText('backup.json', { exact: true })).toBeVisible();
  expect(imports).toBe(0);
  await settings.getByRole('button', { name: 'Restore backup', exact: true }).click();
  await expect(settings.getByRole('button', { name: 'Reload Michi' })).toBeVisible();
  expect(imports).toBe(1);
  await page.setViewportSize({ width: 390, height: 844 });
  // The window gives way to the phone's drawer once the page handles the resize.
  await expect(settings).toHaveAttribute('data-stacked', '');
  const content = settings.locator('.terminal-settings-content');
  expect(await content.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
});
