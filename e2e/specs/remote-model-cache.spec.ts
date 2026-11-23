import { expect, test } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';

test('a reloaded remote picker restores its local file before the SSH catalog answers', async ({ page }) => {
  const connection = { id: 'ssh-models', name: 'SSH machine', transport: 'ssh', sshHost: 'test-host', hasToken: true, createdAt: 1, updatedAt: 1 };
  const workspace = { workspace: { id: 'ws', name: 'Remote models', cwd: '/remote', active_tree_id: 'tree', created_at: 1 },
    trees: [{ id: 'tree', workspace_id: 'ws', root_node_id: 'chat', created_at: 1, last_active_at: Date.now() }],
    nodes: [{ id: 'chat', workspace_id: 'ws', tree_id: 'tree', title: 'Remote chat', runtime_id: 'codex', model_id: 'sol', status: 'idle', created_at: 1 }],
    edges: [], messages: [], contexts: [] };
  const capabilities = { models: true };
  const prefix = '/api/backend-connections/ssh-models/proxy';
  let holdRefresh = false;
  let refreshed = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1 })));
  await installMockApi(page, { custom: async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/backend-connections') {
      await route.fulfill({ json: { connections: [connection] } }); return true;
    }
    if (!url.pathname.startsWith(prefix)) return false;
    const path = url.pathname.slice(prefix.length);
    if (path === '/agent/runtime-catalog') {
      if (holdRefresh) { refreshed = url.searchParams.get('refresh') === '1'; await gate; }
      await route.fulfill({ json: { models: [{ id: 'sol', label: holdRefresh ? 'Updated remote model' : 'Cached remote model' }], providers: [], capabilities } });
    } else if (path === '/agent/status') {
      await route.fulfill({ json: { runtime: 'codex', label: 'Codex', model: 'sol', hasRequiredKey: true, capabilities, availableRuntimes: [{ id: 'codex', label: 'Codex', available: true }] } });
    } else if (path === '/workspaces/all' || path === '/workspaces') {
      await route.fulfill({ json: { workspaces: [workspace] } });
    } else if (path === '/workspaces/ws') {
      await route.fulfill({ json: workspace });
    } else { await route.fulfill({ json: { ok: true, messages: [] } }); }
    return true;
  } });
  const openModels = async () => {
    await page.getByTestId('workspace-row-remote:ssh-models:ws').getByText('Remote models', { exact: true }).click();
    await page.getByRole('button', { name: /^Model settings:/ }).first().click();
    await page.getByRole('button', { name: /Select model:/ }).click();
  };
  await page.goto('/');
  await openModels();
  await expect(page.getByRole('menuitemradio', { name: 'Cached remote model' })).toBeVisible();
  await expect.poll(() => page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('runtime-catalog-v1');
    for await (const handle of dir.values()) {
      if (handle.kind === 'file' && (await (await handle.getFile()).text()).includes('Cached remote model')) return true;
    }
    return false;
  })).toBe(true);
  holdRefresh = true;
  try {
    await page.reload();
    await openModels();
    await expect.poll(() => refreshed).toBe(true);
    await expect(page.getByRole('menuitemradio', { name: 'Cached remote model' })).toBeVisible();
    await expect(page.getByText('Loading models…')).toHaveCount(0);
  } finally { release(); }
  await expect(page.getByRole('menuitemradio', { name: 'Updated remote model' })).toBeVisible();
});
