import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { areaButton } from '../fixtures/shell';

/**
 * Sidebar polish contracts:
 *  - keyboard focus reveals the row menu instead of leaving it at opacity 0
 *  - workspace actions get a delayed, styled HoverTip instead of native title
 *  - only the sidebar's edge reveals the resize grip; scrolling reveals the scroll thumb
 *  - the collapsed wide sidebar leaves the 48px area rail
 */
async function bootSidebar(page: Page, { reduceMotion = false }: { reduceMotion?: boolean } = {}) {
  await installMockApi(page, { custom: async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/agent-runs') {
      await route.fulfill({ json: { runs: [] } });
      return true;
    }
    if (path === '/api/agent-runs/subscribe') {
      await route.fulfill({ contentType: 'text/event-stream', body: ': keepalive\n\n' });
      return true;
    }
    return false;
  } });
  await page.addInitScript((reduceMotion) => {
    const ids = Array.from({ length: 14 }, (_, i) => `root${i}`);
    const trees = ids.map((nodeId, i) => ({
      id: `tree${i}`,
      rootNodeId: nodeId,
      name: i === 0 ? 'root conversation' : `thread ${i}`,
      createdAt: 1,
      lastActiveAt: 1,
    }));
    const nodes = Object.fromEntries(ids.map(nodeId => [nodeId, {
      nodeId, kind: 'chat', chatId: null, projectId: 'polish-ws',
      title: `${nodeId} conversation`, status: 'idle', followUps: [],
      messages: [{ id: `${nodeId}-message`, role: 'user', text: `${nodeId} content`, toolCalls: [], createdAt: 1 }],
    }]));
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({
      version: 6, activeProjectId: 'polish-ws', nodes,
      projects: [{
        id: 'polish-ws', name: 'Polish workspace', chatIds: ids,
        edges: [], trees,
        activeTreeId: 'tree0', artifacts: [], createdAt: 1,
      }],
    }));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({
      sidebarView: 'structure', sidebarCollapsed: false, onboardingCompletedAt: 1, reduceMotion,
      sidebarExpanded: {
        workspaces: { 'polish-ws': true },
        threads: Object.fromEntries(trees.map(tree => [tree.id, true])),
        branches: {},
      },
    }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({}));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({}));
  }, reduceMotion);
  await page.goto('/');
  await expect(page.locator('.terminal-sidebar')).toBeVisible();
}

test('sidebar polish: focus reveal, HoverTip, resize grip', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await bootSidebar(page);

  const sidebar = page.locator('.terminal-sidebar');
  const thumb = sidebar.locator('.sb-scroller__thumb').first();

  const handle = sidebar.getByRole('separator', { name: 'Resize sidebar' });
  const grip = handle.locator('.resize-handle__grip');
  await expect(grip).toHaveCSS('opacity', '0');
  await sidebar.hover({ position: { x: 40, y: 200 } });
  await expect(grip).toHaveCSS('opacity', '0');
  await expect(thumb).toHaveCSS('opacity', '0');
  await handle.hover();
  await expect(grip).toHaveCSS('opacity', '1');

  // ── keyboard focus reveals the row menu ────────────────────────────────
  const kebab = sidebar.locator('.row-kebab button').first();
  await kebab.focus();
  await expect(kebab).toBeFocused();
  const kebabWrapper = sidebar.locator('.row-kebab').first();
  await expect.poll(() => kebabWrapper.evaluate(el => getComputedStyle(el).opacity)).toBe('1');
  await expect.poll(() => kebab.evaluate(el => getComputedStyle(el).pointerEvents)).toBe('auto');
  await page.screenshot({ path: info.outputPath('sidebar-focus.png'), fullPage: true });
  // Focus tooltips stay until focus leaves; blur before testing hover.
  await kebab.evaluate(el => (el as HTMLElement).blur());
  await expect(page.getByRole('tooltip')).toHaveCount(0);

  // ── workspace action uses the delayed styled tooltip ───────────────────
  const workspaceRow = sidebar.locator('.t-row-hover').filter({ hasText: 'Polish workspace' }).first();
  await workspaceRow.hover();
  const options = workspaceRow.getByRole('button', { name: 'Actions for Polish workspace' });
  await options.hover();
  const tooltip = page.getByRole('tooltip');
  await expect(tooltip).toBeVisible({ timeout: 2000 });
  await expect(tooltip).toContainText('More actions');
  await page.screenshot({ path: info.outputPath('sidebar-tooltip.png'), fullPage: true });

  // The tip is hoverable (WCAG 1.4.13): the pointer crosses the gap onto it and
  // it stays; once the pointer has left both, it goes.
  const tip = await tooltip.boundingBox();
  if (!tip) throw new Error('tooltip has no box');
  await page.mouse.move(tip.x + tip.width / 2, tip.y + tip.height / 2, { steps: 6 });
  // A frame for a close to land, so the check below cannot pass ahead of it.
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText('More actions');
  await page.mouse.move(4, 4);
  await expect(tooltip).toHaveCount(0);

  await page.screenshot({ path: info.outputPath('sidebar-polish.png'), fullPage: true });
  expect(errors).toEqual([]);
});



test("the sidebar list's own thumb takes the outer 2px, beside the rows' rails, and follows the scroll", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 380 });
  await bootSidebar(page);
  const sidebar = page.locator('.terminal-sidebar');
  // All fourteen threads overflow the list at this height, whatever a row's
  // height; the first page alone (sidebarThreadLimit, 5) fits.
  await sidebar.getByRole('button', { name: /^Show \d+ more$/ }).click();
  const frame = sidebar.locator('.sb-scroller').first();
  const view = frame.locator('.sb-scroller__view');
  const thumb = frame.locator('.sb-scroller__thumb');
  await expect(frame).toHaveAttribute('data-overflow', '');
  // The native bar is hidden, so it reserves no gutter and draws over nothing.
  expect(await view.evaluate(el => el.offsetWidth - el.clientWidth)).toBe(0);

  await sidebar.hover({ position: { x: 40, y: 200 } });
  await expect(thumb).toHaveCSS('opacity', '0');
  const viewBox = (await view.boundingBox())!;
  const before = (await thumb.boundingBox())!;
  // Rows draw their running rail from 2px in (ThreadRow, BranchRow, WorkspaceRow).
  expect(before.width).toBe(2);
  expect(before.x).toBeCloseTo(viewBox.x + viewBox.width - 2, 0);

  await page.mouse.wheel(0, 120);
  await expect(thumb).toHaveCSS('opacity', '1');
  await expect.poll(() => view.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await expect.poll(async () => (await thumb.boundingBox())!.y).toBeGreaterThan(before.y);
  await expect(thumb).toHaveCSS('opacity', '0');
});

test('collapsed sidebar leaves the 48px area rail with every area', async ({ page }, info) => {
  await bootSidebar(page);
  const aside = page.locator('.terminal-sidebar');
  // Open a thread first so the pane caption's clearance past Zone 1 is
  // visible once the sidebar collapses.
  await aside.getByText('root conversation', { exact: true }).first().click();
  await expect(page.locator('.terminal-dashboard')).toBeVisible();
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  // Collapsed, only the sidebar's right border remains beside the rail.
  await expect.poll(() => aside.evaluate(el => el.getBoundingClientRect().width)).toBeLessThanOrEqual(1);
  await expect(aside.locator('.terminal-sidebar-content')).toHaveAttribute('aria-hidden', 'true');

  const rail = page.getByRole('navigation', { name: 'Areas' });
  await expect(rail).toBeVisible();
  await expect(rail).toHaveCSS('width', '48px');
  await expect(areaButton(page, 'conversations')).toHaveAttribute('aria-current', 'page');
  for (const area of ['spaces', 'scheduled', 'settings'] as const) await expect(areaButton(page, area)).toBeVisible();
  await page.mouse.move(640, 420);
  // Let the rail's background transition settle before the still.
  await page.waitForTimeout(200);
  await page.screenshot({ path: info.outputPath('sidebar-rail-pane.png'), fullPage: true });

  await areaButton(page, 'scheduled').hover();
  await expect(page.getByRole('tooltip', { name: 'Scheduled' })).toBeVisible({ timeout: 2000 });
  await page.screenshot({ path: info.outputPath('sidebar-rail-tooltip.png'), fullPage: true });

  await areaButton(page, 'scheduled').click();
  await expect(areaButton(page, 'scheduled')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('button', { name: 'Open sidebar' })).toBeVisible();
  await areaButton(page, 'conversations').click();
  await expect(page.locator('.terminal-dashboard')).toBeVisible();
});

test('reduce motion turns the app-pref transitions into near-zero', async ({ page }) => {
  await bootSidebar(page, { reduceMotion: true });
  const durations = await page.locator('.terminal-sidebar').evaluate(el => (
    getComputedStyle(el).transitionDuration.split(',').map(value => Number.parseFloat(value))
  ));
  expect(Math.max(...durations)).toBeLessThan(0.001);
});

test('a workspace header stays under the pointer while it opens and folds', async ({ page }) => {
  await installMockApi(page);
  await page.addInitScript(() => {
    const ids = ['a', 'b', 'c'];
    // Recent, so all three list as workspaces rather than under Earlier.
    const now = Date.now();
    const nodes = Object.fromEntries(ids.map(id => [`root-${id}`, {
      nodeId: `root-${id}`, kind: 'chat', chatId: null, projectId: `ws-${id}`,
      title: `Thread ${id}`, status: 'idle', followUps: [],
      messages: [{ id: `m-${id}`, role: 'user', text: id, toolCalls: [], createdAt: now }],
    }]));
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({
      version: 6, activeProjectId: 'ws-a', nodes,
      projects: ids.map(id => ({
        id: `ws-${id}`, name: `Workspace ${id}`, chatIds: [`root-${id}`], edges: [],
        trees: [{ id: `tree-${id}`, rootNodeId: `root-${id}`, name: `Thread ${id}`, createdAt: now, lastActiveAt: now }],
        activeTreeId: `tree-${id}`, artifacts: [], createdAt: now,
      })),
    }));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({
      sidebarView: 'structure', sidebarCollapsed: false, onboardingCompletedAt: 1,
      sidebarRowStyle: 'rounded-inset', sidebarDensity: 'comfortable',
      sidebarExpanded: { workspaces: { 'ws-a': false, 'ws-b': false, 'ws-c': false }, threads: {}, branches: {} },
    }));
  });
  await page.goto('/');
  const block = page.getByTestId('workspace-row-ws-b');
  const header = (id: string) =>
    page.getByTestId(`workspace-row-ws-${id}`).getByRole('button', { name: `Workspace ${id}`, exact: true });
  const top = async (id: string) => (await header(id).boundingBox())!.y;
  // Air between workspace b's block and the next header.
  const gapAfterB = async () => {
    const b = (await block.boundingBox())!;
    return (await top('c')) - (b.y + b.height);
  };
  await expect(header('b')).toHaveAttribute('aria-expanded', 'false');
  const folded = await top('b');
  const foldedGap = await gapAfterB();

  await header('b').click();
  await expect(header('b')).toHaveAttribute('aria-expanded', 'true');
  await expect(block.getByText('Thread b')).toBeVisible();
  expect(await top('b')).toBeCloseTo(folded, 1);
  // Folded workspaces stack; an open one's threads still sit apart from the next.
  expect(await gapAfterB()).toBeGreaterThan(foldedGap);

  await header('b').click();
  await expect(header('b')).toHaveAttribute('aria-expanded', 'false');
  expect(await top('b')).toBeCloseTo(folded, 1);
  expect(await gapAfterB()).toBeCloseTo(foldedGap, 1);
});
