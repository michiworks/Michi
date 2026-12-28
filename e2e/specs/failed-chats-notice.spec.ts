import { expect, test, type Page } from '@playwright/test';
import { installMockApi, sseBody } from '../fixtures/mockApi';

// Several chats that failed unseen: one corner notice, Retry all (owner 2026-12-26).

const titles = ['Fix the login redirect', 'Compare cache options', 'Summarize design notes', 'Update the test fixtures'];
const workspaceId = 'failed-ws';

async function boot(page: Page, palette: 'black' | 'bone') {
  const now = Date.now();
  const posts: string[] = [];
  const ids = [...titles.map((_, i) => `f${i}`), 'stopped', 'fine'];
  const name = (id: string) => (id === 'stopped' ? 'Interrupted by a restart' : id === 'fine' ? 'Draft the release notes' : titles[Number(id.slice(1))]);
  await page.addInitScript((terminalPalette) => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, terminalPalette, sidebarCollapsed: false }));
    localStorage.setItem('michi:migrated', '1');
  }, palette);
  await installMockApi(page, {
    workspaces: [{
      workspace: { id: workspaceId, name: 'Launch', active_tree_id: 'tree-fine', created_at: 1 },
      trees: ids.map((id) => ({ id: `tree-${id}`, workspace_id: workspaceId, root_node_id: id, created_at: 1, last_active_at: 1 })),
      nodes: ids.map((id, i) => ({
        id, kind: 'chat', workspace_id: workspaceId, tree_id: `tree-${id}`, acp_session_id: id, runtime_id: 'mock',
        title: name(id), created_at: 1, message_count: 2, last_applied_turn_id: `turn-${id}`, last_applied_seq: 1,
        ...(id === 'fine' ? { status: 'idle' } : {
          status: 'error', last_turn_id: `turn-${id}`, last_turn_status: 'error',
          last_turn_error: id === 'stopped' ? 'backend_restarted' : 'provider_overloaded', last_turn_completed_at: now - (i + 1) * 60_000,
        }),
      })),
      edges: [], artifacts: [],
      messages: ids.flatMap((id) => [
        { id: `u-${id}`, node_id: id, role: 'user', content: `Please: ${name(id)}`, seq: 0, created_at: 1 },
        { id: `a-${id}`, node_id: id, role: 'assistant', content: 'Partial.', seq: 1, created_at: 2 },
      ]),
    }],
    custom: async (route) => {
      const request = route.request();
      const match = /\/chats\/([^/]+)\/message$/.exec(new URL(request.url()).pathname);
      if (!match || request.method() !== 'POST') return false;
      const body = request.postDataJSON();
      posts.push(body.nodeId);
      const envelope = { turnId: body.turnId, nodeId: body.nodeId, assistantId: `again-${body.nodeId}` };
      await route.fulfill({ contentType: 'text/event-stream', body: sseBody([
        { event: 'turn_start', data: { ...envelope, seq: 0, userText: body.text } },
        { event: 'chunk', data: { ...envelope, seq: 1, text: 'Done this time.' } },
        { event: 'done', data: { ...envelope, seq: 2, persisted: true, stopReason: 'end_turn' } },
      ]) });
      return true;
    },
  });
  await page.goto('/');
  return posts;
}

for (const palette of ['black', 'bone'] as const) {
  test(`Retry all sends each failed chat again in place (${palette})`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const posts = await boot(page, palette);
    const card = page.getByRole('region', { name: 'Failed chats' });
    await expect(card.locator('.shell-notice-count')).toContainText('4');
    await expect(card.getByText('Interrupted by a restart')).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(600);
    await page.screenshot({ path: info.outputPath(`failed-${palette}.png`) });
    await card.getByRole('button', { name: 'All 4' }).click();
    await expect(card.getByText(titles[3])).toBeVisible();
    await card.getByRole('button', { name: 'Retry all' }).click();
    await expect(card).toHaveCount(0);
    await expect.poll(() => [...posts].sort()).toEqual(['f0', 'f1', 'f2', 'f3']);
    await page.waitForTimeout(600);
    await page.screenshot({ path: info.outputPath(`retried-${palette}.png`) });
    await expect(card).toHaveCount(0);
  });
}

test('Dismiss all clears the notice and sends nothing', async ({ page }) => {
  const posts = await boot(page, 'black');
  const card = page.getByRole('region', { name: 'Failed chats' });
  await card.getByRole('button', { name: 'Dismiss all' }).click();
  await expect(card).toHaveCount(0);
  expect(posts).toEqual([]);
});

test('a phone starts it as its tab', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await boot(page, 'black');
  await page.getByRole('button', { name: 'Show 4 failed chats' }).click();
  const card = page.getByRole('region', { name: 'Failed chats' });
  await expect(card.getByRole('button', { name: 'Retry all' })).toBeVisible();
  await page.waitForTimeout(600);
  await page.screenshot({ path: info.outputPath('failed-phone.png') });
});
