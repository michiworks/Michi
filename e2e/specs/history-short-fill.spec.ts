import { expect, test } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';

// A paged conversation too short to scroll cannot be read upward, so its
// older page comes in on its own: a "Loading older messages…" status while it
// reads, never a "Load older messages" button to press, and the newest message
// stays in view once it lands.
test('a thread too short to scroll loads its older history on its own', async ({ page }) => {
  const connection = { id: 'paged-remote', name: 'Remote', transport: 'ssh', sshHost: 'build+', hasToken: true, createdAt: 1, updatedAt: 1 };
  const prefix = '/api/backend-connections/paged-remote/proxy';
  const rows = Array.from({ length: 8 }, (_, seq) => ({ id: `m${seq}`, node_id: 'node', role: seq % 2 ? 'assistant' : 'user',
    content: `History item ${seq}`, seq, created_at: seq + 1 }));
  const workspace = { workspace: { id: 'ws', name: 'Remote history', active_tree_id: 'tree', created_at: 1 },
    trees: [{ id: 'tree', workspace_id: 'ws', root_node_id: 'node', created_at: 1, last_active_at: 1 }],
    nodes: [{ id: 'node', workspace_id: 'ws', tree_id: 'tree', title: 'Short conversation', runtime_id: 'mock', acp_session_id: 'node', status: 'idle', message_count: rows.length, created_at: 1 }],
    edges: [], messages: [], contexts: [] };
  const reads: URL[] = [];
  // The older page waits for the test, so it can see the loading status.
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1 })));
  await installMockApi(page, { workspaces: [], custom: async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/backend-connections') { await route.fulfill({ json: { connections: [connection] } }); return true; }
    if (!url.pathname.startsWith(prefix)) return false;
    const path = url.pathname.slice(prefix.length);
    if (path === '/workspaces/all') { await route.fulfill({ json: { workspaces: [workspace] } }); return true; }
    if (path === '/workspaces/ws/trees/tree/messages') {
      reads.push(url);
      if (url.searchParams.has('beforeSeq')) await gate;
      // Four messages a page, as a byte cap would cut them, whatever the limit.
      const end = Number(url.searchParams.get('beforeSeq') ?? rows.length);
      const messages = rows.slice(Math.max(0, end - 4), end);
      await route.fulfill({ json: { messages, pages: [{ nodeId: 'node', total: rows.length,
        before: end > 4 ? { id: messages[0].id, seq: messages[0].seq } : null }] } });
      return true;
    }
    if (path === '/health') { await route.fulfill({ json: { service: 'michi-backend', status: 'healthy' } }); return true; }
    if (path === '/chats/background/subscribe') { await route.fulfill({ contentType: 'text/event-stream', body: ': keepalive\n\n' }); return true; }
    if (path === '/agent/status') { await route.fulfill({ json: { runtime: 'mock', label: 'Mock', hasRequiredKey: true, capabilities: {},
      availableRuntimes: [{ id: 'mock', label: 'Mock', available: true }] } }); return true; }
    if (path === '/ready') { await route.fulfill({ json: { status: 'ready' } }); return true; }
    await route.fulfill({ json: { ok: true } }); return true;
  } });
  await page.goto('/');
  const remote = page.getByTestId('workspace-row-remote:paged-remote:ws');
  await expect(remote).toBeVisible();
  await remote.getByText('Short conversation', { exact: true }).click();
  await expect(page.getByText('History item 7', { exact: true })).toBeVisible();

  const transcript = page.locator('.terminal-pane__transcript').first();
  expect(await transcript.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  await expect.poll(() => reads.filter(url => url.searchParams.get('beforeSeq') === '4').length).toBe(1);
  await expect(page.getByRole('status').filter({ hasText: 'Loading older messages…' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Load older messages', exact: true })).toHaveCount(0);

  release();
  await expect(page.getByText('History item 0', { exact: true })).toBeAttached();
  await expect(page.getByRole('status').filter({ hasText: 'Loading older messages…' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Load older messages', exact: true })).toHaveCount(0);
  // The view stays on the newest message: the page landed above it.
  await expect.poll(() => transcript.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await expect.poll(() => transcript.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
  expect(reads.filter(url => url.searchParams.has('beforeSeq')).map(url => url.searchParams.get('beforeSeq'))).toEqual(['4']);
});
