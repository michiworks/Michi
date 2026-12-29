import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { COMPOSER_EDITOR, openThreadFromSidebar } from '../fixtures/shell';

/**
 * A blank branch (⇧⌘T, nothing in it yet) is in no list: the sidebar gains its
 * row once something is typed in it, and closing its pane discards it.
 */
async function boot(page: Page, discarded: string[][]) {
  await installMockApi(page, { custom: async (route) => {
    const request = route.request();
    if (request.method() !== 'POST' || !new URL(request.url()).pathname.endsWith('/blank-branches/discard')) return false;
    const { nodeIds } = request.postDataJSON() as { nodeIds: string[] };
    discarded.push(nodeIds);
    await route.fulfill({ json: { ok: true, nodeIds } });
    return true;
  } });
  await page.addInitScript(() => {
    localStorage.clear(); sessionStorage.clear();
    const said = (id: string, text: string) => [{ id: `${id}-q`, role: 'user', text, toolCalls: [], createdAt: 1 },
      { id: `${id}-a`, role: 'assistant', text: 'An answer.', toolCalls: [], createdAt: 2 }];
    const node = (id: string, extra: Record<string, unknown>) => ({
      nodeId: id, kind: 'chat', chatId: null, projectId: 'ws', status: 'idle', followUps: [], messagesLoaded: true, messages: [], ...extra,
    });
    const nodes = {
      root: node('root', { title: 'Root note', messages: said('root', 'Root note') }),
      named: node('named', { title: 'Alternative plan', parentNodeId: 'root', messages: said('named', 'Alternative plan') }),
      // Left blank before blank branches were discarded.
      left: node('left', { parentNodeId: 'root' }),
    };
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({ version: 6, activeProjectId: 'ws', nodes, projects: [{
      id: 'ws', name: 'Workspace', createdAt: 1, chatIds: Object.keys(nodes), activeTreeId: 'tree',
      trees: [{ id: 'tree', rootNodeId: 'root', name: 'Root note', createdAt: 1, lastActiveAt: 2 }],
      edges: [{ source: 'root', target: 'named', anchorMessageId: 'root-a' }, { source: 'root', target: 'left', anchorMessageId: 'root-a' }],
    }] }));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarView: 'structure',
      sidebarExpanded: { workspaces: { ws: true }, threads: { tree: true }, branches: {} }, reduceMotion: true }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'ws::tree': ['root'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'ws::tree': 'root' }));
  });
  await page.goto('/');
  await openThreadFromSidebar(page, 'Root note');
  await expect(page.locator('.terminal-dashboard > [data-node-id="root"]')).toBeVisible();
}

test('a blank branch has a sidebar row only once something is in it, and goes with its pane', async ({ page }) => {
  const discarded: string[][] = [];
  await boot(page, discarded);
  const sidebar = page.locator('.terminal-sidebar');
  const rows = sidebar.locator('[data-sidebar-row]');
  const panes = page.locator('.terminal-dashboard > [data-node-id]');
  await expect(sidebar.locator('[data-sidebar-row="named"]')).toBeVisible();
  await expect(sidebar.locator('[data-sidebar-row="left"]')).toHaveCount(0);
  const listed = await rows.count();

  // ⇧⌘T, then ⌘W: nothing was in it, so nothing is kept.
  await page.keyboard.press('ControlOrMeta+Shift+T');
  await expect(panes).toHaveCount(2);
  const closed = (await panes.nth(1).getAttribute('data-node-id'))!;
  await expect(rows).toHaveCount(listed);
  await page.keyboard.press('ControlOrMeta+w');
  await expect(panes).toHaveCount(1);
  await expect.poll(() => discarded).toEqual([[closed]]);
  await expect(rows).toHaveCount(listed);

  // Typed into, it is a conversation the sidebar lists.
  await page.keyboard.press('ControlOrMeta+Shift+T');
  await expect(panes).toHaveCount(2);
  const typed = (await panes.nth(1).getAttribute('data-node-id'))!;
  expect(typed).not.toBe(closed);
  await expect(rows).toHaveCount(listed);
  await panes.nth(1).locator(COMPOSER_EDITOR).first().fill('A question for later');
  await expect(sidebar.locator(`[data-sidebar-row="${typed}"]`)).toBeVisible();
  await expect(rows).toHaveCount(listed + 1);
});
