import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';

// ⌘K's workspace rows land on Home, which has no row of its own in the sidebar. The list used to
// nudge the pane the switch focused into view, which left the workspace at the list's bottom edge
// with its threads cut off. It brings the workspace's header to the top of the list instead.

const NAMES = ['Michi', 'Hackathon', 'Gmail Archive', 'life', 'Chats', 'Orchard', 'RemoteTest', 'Pipeline', 'Garden Config', 'Reading', 'Travel', 'Sandbox'];
const now = Date.now();
const workspaces = NAMES.map((name, w) => ({
  workspace: { id: `ws-${w}`, name, created_at: now - w * 1000, active_tree_id: `t-${w}-0` },
  trees: [0, 1, 2, 3].map((t) => ({
    id: `t-${w}-${t}`, workspace_id: `ws-${w}`, root_node_id: `n-${w}-${t}`,
    name: `${name} thread ${t + 1}`, created_at: now - 5000, last_active_at: now - t * 1000,
  })),
  nodes: [0, 1, 2, 3].map((t) => ({
    id: `n-${w}-${t}`, tree_id: `t-${w}-${t}`, workspace_id: `ws-${w}`, kind: 'chat',
    title: `${name} thread ${t + 1}`, created_at: now - 5000, message_count: 1, last_assistant_at: now - 4000, status: 'idle',
  })),
  edges: [], messages: [], artifacts: [],
}));

/** Where `selector` sits in the sidebar list's viewport: px below its top edge, and px its end runs past the bottom edge. */
async function placeInList(page: Page, selector: string) {
  return page.evaluate((sel) => {
    const view = document.querySelector('.terminal-sidebar .sb-scroller__view')!.getBoundingClientRect();
    const el = document.querySelector(`.terminal-sidebar ${sel}`)!.getBoundingClientRect();
    return { fromTop: Math.round(el.top - view.top), pastBottom: Math.round(el.bottom - view.bottom) };
  }, selector);
}

async function jumpTo(page: Page, name: string) {
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByPlaceholder('Find or do anything').fill(name);
  await page.getByRole('list', { name: 'Workspaces' }).locator('.ui-menu-item').first().click();
}

// `folds`: the workspace the user leaves was open only as the active one, so it folds as the jump leaves it.
for (const folds of [false, true]) {
  test(`⌘K to a workspace brings its header to the top of the sidebar list${folds ? ', as the one left folds' : ''}`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1280, height: 760 });
    await installMockApi(page, { workspaces });
    await page.addInitScript(({ ids, folds: leaveFolds }) => localStorage.setItem('michi:v1:prefs', JSON.stringify({
      onboardingCompletedAt: 1, sidebarCollapsed: false, sidebarView: 'structure',
      sidebarExpanded: { workspaces: Object.fromEntries(ids.slice(leaveFolds ? 1 : 0).map((id) => [id, true])), threads: {}, branches: {} },
    })), { ids: workspaces.map((w) => w.workspace.id), folds });
    await page.goto('/');
    await page.locator('.terminal-sidebar [data-testid="workspace-row-ws-0"]').waitFor();
    await page.screenshot({ path: info.outputPath('before-jump.png') });

    await jumpTo(page, 'Orchard');
    // The header under the tabs, with the 10px a workspace keeps above it, and every thread of it in view.
    await expect.poll(() => placeInList(page, '[data-testid="workspace-row-ws-5"]')).toEqual({ fromTop: 10, pastBottom: expect.any(Number) });
    expect((await placeInList(page, '[data-testid="workspace-row-ws-5"]')).pastBottom).toBeLessThanOrEqual(0);
    await expect(page.locator('.terminal-sidebar [data-testid="workspace-row-ws-5"]')).toHaveAttribute('data-ws-open', 'true');
    await page.screenshot({ path: info.outputPath('after-jump.png') });

    // The jump is over: a conversation opened next is shown by its own row again. ⌘K opens it, so the list scrolls by itself.
    await page.keyboard.press('ControlOrMeta+k');
    await page.getByPlaceholder('Find or do anything').fill('Michi thread 1');
    await page.getByRole('list', { name: 'Chats', exact: true }).getByText('Michi thread 1', { exact: true }).click();
    await page.locator('.terminal-sidebar [data-sidebar-row="n-0-0"]').waitFor({ state: 'attached' });
    await expect.poll(async () => {
      const row = await placeInList(page, '[data-sidebar-row="n-0-0"]');
      return row.fromTop >= 0 && row.pastBottom <= 0;
    }).toBe(true);
  });
}

test('a workspace near the end of the list comes as far up as the list scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 760 });
  await installMockApi(page, { workspaces });
  await page.addInitScript((ids) => localStorage.setItem('michi:v1:prefs', JSON.stringify({
    onboardingCompletedAt: 1, sidebarCollapsed: false, sidebarView: 'structure',
    sidebarExpanded: { workspaces: Object.fromEntries(ids.map((id) => [id, true])), threads: {}, branches: {} },
  })), workspaces.map((w) => w.workspace.id));
  await page.goto('/');
  await page.locator('.terminal-sidebar [data-testid="workspace-row-ws-0"]').waitFor();

  await jumpTo(page, 'Travel');
  await expect.poll(() => page.evaluate(() => {
    const view = document.querySelector('.terminal-sidebar .sb-scroller__view')!;
    return Math.round(view.scrollHeight - view.clientHeight - view.scrollTop);
  })).toBe(0);
  expect((await placeInList(page, '[data-testid="workspace-row-ws-10"]')).pastBottom).toBeLessThanOrEqual(0);
});

// Recent has no workspace headers. ⌘K to a workspace used to scroll it down to the conversation that
// workspace last had open, which Home does not show. The list stays where the user was reading it.
test('⌘K to a workspace leaves Recent where it was', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 760 });
  // Sandbox's conversations are an hour old, below every other workspace's, and it last had its oldest open.
  const sandboxOld = workspaces.map((w) => (w.workspace.id !== 'ws-11' ? w : {
    ...w,
    workspace: { ...w.workspace, active_tree_id: 't-11-3' },
    trees: w.trees.map((tree, t) => ({ ...tree, last_active_at: now - 3_600_000 - t * 1000 })),
  }));
  await installMockApi(page, { workspaces: sandboxOld });
  await page.addInitScript(() => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false, sidebarView: 'activity' }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'ws-11::t-11-3': ['n-11-3'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'ws-11::t-11-3': 'n-11-3' }));
  });
  await page.goto('/');
  await page.locator('.terminal-sidebar [data-sidebar-row="n-0-0"]').waitFor();
  // Past Recent's first 20 rows: only the switch's focus on it renders this row.
  await expect(page.locator('.terminal-sidebar [data-sidebar-row="n-11-3"]')).toHaveCount(0);

  await jumpTo(page, 'Sandbox');
  await page.locator('.terminal-sidebar [data-sidebar-row="n-11-3"]').waitFor({ state: 'attached' });
  // Half a second of frames after the switch focused it: the list never moves.
  const scrollTops = await page.evaluate(async () => {
    const view = document.querySelector('.terminal-sidebar .sb-scroller__view')!;
    const seen: number[] = [];
    for (let frame = 0; frame < 30; frame += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      seen.push(Math.round(view.scrollTop));
    }
    return seen;
  });
  expect(Math.max(...scrollTops)).toBe(0);
});
