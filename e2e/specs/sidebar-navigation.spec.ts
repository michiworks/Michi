import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { shownPhoneDrawer } from '../fixtures/shell';

async function bootNavigation(page: Page, sidebarView: 'activity' | 'structure', unread = false, manyBranches = false) {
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
    if (/^\/api\/artifacts\/[^/]+\/read$/.test(path)) {
      await route.fulfill({ json: {
        content: '# Navigation notes', path: 'notes.md', basename: 'notes.md',
        extension: 'md', size: 18, modifiedAt: 1,
      } });
      return true;
    }
    return false;
  } });
  await page.addInitScript(({ view, unread, manyBranches }) => {
    const extras = manyBranches ? ['child-0', 'child-1', 'child-2', 'child-3', 'child-4', 'grand'] : [];
    const ids = ['root', 'branch', 'other', ...extras];
    const nodes = Object.fromEntries(ids.map(nodeId => [nodeId, {
      nodeId, kind: 'chat', chatId: null, projectId: 'navigation-ws',
      title: `${nodeId} conversation`, status: 'idle', followUps: [],
      ...(unread && nodeId === 'other' ? { lastAssistantAt: Date.now() - 500 } : {}),
      ...(nodeId === 'grand' ? {
        lastAssistantAt: Date.now() - 500,
        branchOverviewEntries: [{ at: 2, text: 'Sidebar result。Further detail' }],
      } : {}),
      messages: [{ id: `${nodeId}-message`, role: 'user', text: `${nodeId} content`, toolCalls: [], createdAt: 1 }],
    }]));
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({
      version: 6, activeProjectId: 'navigation-ws', nodes,
      projects: [{
        id: 'navigation-ws', name: 'Navigation workspace', chatIds: ids,
        edges: [
          { source: 'root', target: 'branch', kind: 'branch' },
          ...extras.map(target => ({ source: target === 'grand' ? 'branch' : 'root', target, kind: 'branch' })),
        ],
        trees: [
          { id: 'tree', rootNodeId: 'root', name: 'root conversation', createdAt: 1, lastActiveAt: 1 },
          { id: 'other-tree', rootNodeId: 'other', name: 'other conversation', createdAt: 1, lastActiveAt: 1 },
        ],
        activeTreeId: 'tree', artifacts: [{
          id: 'notes', name: 'navigation-notes', filePath: 'notes.md',
          type: 'doc', source: 'user', createdAt: 1, updatedAt: 1,
        }], createdAt: 1,
      }],
    }));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({
      sidebarView: view, sidebarCollapsed: false, onboardingCompletedAt: 1,
      sidebarExpanded: { workspaces: { 'navigation-ws': true }, threads: { tree: manyBranches || view === 'structure' }, branches: {} },
    }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'navigation-ws::tree': ['root'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'navigation-ws::tree': null }));
  }, { view: sidebarView, unread, manyBranches });
  await page.goto('/');
}

for (const phone of [false, true]) {
  test(`Unread holds an opened conversation until another opens (${phone ? 'phone drawer' : 'desktop'})`, async ({ page }) => {
    if (phone) await page.setViewportSize({ width: 390, height: 844 });
    await bootNavigation(page, 'activity', true);
    const sidebar = page.locator('.terminal-sidebar');
    const openDrawer = async () => {
      if (phone) await page.getByRole('button', { name: 'Open sidebar', exact: true }).click();
    };
    const bucket = () => sidebar.evaluate((element) => {
      let label: string | null = null;
      for (const row of element.querySelectorAll('.activity-time-label, [data-sidebar-row]')) {
        if (row.classList.contains('activity-time-label')) label = row.textContent;
        else if (row.getAttribute('data-sidebar-row') === 'other') return label;
      }
      return null;
    });
    await openDrawer();
    await expect(sidebar.locator('[data-sidebar-row="other"]')).toBeVisible();
    await expect.poll(bucket).toBe('Unread');
    await sidebar.locator('[data-sidebar-row="other"]').click();
    await expect(page.locator('.terminal-dashboard > [data-node-id="other"]')).toBeVisible();
    if (phone) await expect(shownPhoneDrawer(page)).toHaveCount(0);
    await openDrawer();
    await expect.poll(bucket).toBe('Unread');
    await sidebar.locator('[data-sidebar-row="root"]').click();
    await expect(page.locator('.terminal-dashboard > [data-node-id="root"]')).toBeVisible();
    if (phone) await expect(shownPhoneDrawer(page)).toHaveCount(0);
    await openDrawer();
    await expect.poll(bucket).toBe('Earlier');
  });
}

for (const view of ['activity', 'structure'] as const) {
  test(`${view}: branch preview keeps results, folds nested work and opens the owning Map`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await bootNavigation(page, view, false, true);
    const sidebar = page.locator('.terminal-sidebar');
    const root = sidebar.locator('[data-sidebar-row="root"]');
    // Recent names the workspace under the title, and no summary (owner 2026-12-21); By workspace's header already names it.
    if (view === 'activity') {
      await expect(root.locator('[data-row-workspace]')).toHaveText('Navigation workspace');
      await expect(root).not.toHaveAttribute('aria-description', /.*/);
    } else {
      await expect(root.locator('[data-row-workspace]')).toHaveCount(0);
    }
    await expect(sidebar.locator('.sb-branch-row')).toHaveCount(4);
    const branch = sidebar.locator('[data-sidebar-row="branch"]');
    await expect(branch).toHaveAttribute('aria-expanded', 'false');
    await expect(branch.locator('[data-inner-state="unread"]')).toBeVisible();
    await expect(sidebar.locator('[data-sidebar-row="grand"]')).toHaveCount(0);
    await expect(branch).toHaveCSS('min-height', '27px');
    await expect(sidebar.getByRole('button', { name: 'Show 2 more', exact: true })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: info.outputPath(`${view}-branch-preview.png`) });
    await sidebar.getByRole('button', { name: 'Open in Map', exact: true }).click();
    await expect(page.locator('.terminal-topbar')).toHaveAttribute('data-page', 'map');
    await sidebar.getByRole('button', { name: 'Show 2 more', exact: true }).click();
    await expect(sidebar.locator('.sb-branch-row')).toHaveCount(6);
    await branch.locator('[data-card-caret]').click();
    await expect(sidebar.locator('[data-sidebar-row="grand"]')).toBeVisible();
    await expect(branch.locator('[data-inner-state]')).toHaveCount(0);
  });

  test(`${view}: sidebar opens threads and branches from home and after management`, async ({ page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await bootNavigation(page, view);
    const sidebar = page.locator('.terminal-sidebar');
    const panes = page.locator('.terminal-dashboard > [data-node-id]');

    await sidebar.getByText('root conversation', { exact: true }).first().click();
    await expect(panes).toHaveCount(1);
    await expect(panes.first()).toHaveAttribute('data-node-id', 'root');
    await sidebar.getByText('branch conversation', { exact: true }).first().click();
    await expect(panes).toHaveCount(2);
    await expect(page.locator('[data-pane-caption-id="branch"]')).toBeVisible();
    await sidebar.getByText('other conversation', { exact: true }).first().click();
    await expect(panes).toHaveCount(1);
    await expect(panes.first()).toHaveAttribute('data-node-id', 'other');

    // The desktop sidebar has no "All N ›" in either view (owner 2026-12-22):
    // the Workspaces page is ⌘O.
    await expect(sidebar.getByRole('button', { name: /^All \d+ workspaces$/ })).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+O');
    await page.locator('.terminal-content-col').getByText('Navigation workspace', { exact: true }).first().click();
    await page.locator('.terminal-content-col').getByText('root conversation', { exact: true }).first().click();
    await expect(panes).toHaveCount(2);
    await sidebar.getByText('other conversation', { exact: true }).first().click();
    await expect(panes).toHaveCount(1);
    await expect(panes.first()).toHaveAttribute('data-node-id', 'other');
    await expect.poll(() => panes.first().evaluate(el => el.getAnimations().length)).toBe(0);
    await page.screenshot({ path: info.outputPath(`${view}-navigation.png`) });
    expect(errors).toEqual([]);
  });
}

test('Artifacts opens from the dashboard, closes, and reopens', async ({ page }, info) => {
  await bootNavigation(page, 'activity');
  const trigger = page.getByRole('button', { name: /Artifacts/ });
  const drawer = page.getByRole('dialog', { name: 'Artifacts', exact: true });
  await page.locator('.terminal-sidebar').getByText('root conversation', { exact: true }).first().click();
  await expect(page.locator('.terminal-dashboard')).toBeVisible();
  await trigger.click();
  await expect(drawer).toBeVisible();
  // A tap on a row opens it: this doc in a pane beside the conversation.
  await drawer.getByText('navigation-notes', { exact: true }).click();
  await expect(page.locator('.terminal-dashboard > [data-node-id]')).toHaveCount(2);
  await expect(page.locator('.terminal-dashboard').getByRole('heading', { name: 'Navigation notes' })).toBeVisible();
  await trigger.click();
  await expect(drawer).toBeVisible();
  await expect.poll(() => drawer.evaluate(el => el.getAnimations().filter(animation => animation.playState === 'running').length)).toBe(0);
  await expect(drawer).toBeInViewport();
  await page.screenshot({ path: info.outputPath('artifacts-open.png') });
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
});

test('a workspace header folds without leaving the conversation on screen', async ({ page }) => {
  await installMockApi(page);
  await page.addInitScript(() => {
    const now = Date.now();
    const ids = ['a', 'b'];
    const nodes = Object.fromEntries(ids.map(id => [`root-${id}`, {
      nodeId: `root-${id}`, kind: 'chat', chatId: null, projectId: `ws-${id}`,
      title: `Thread ${id}`, status: 'idle', followUps: [],
      messages: [{ id: `m-${id}`, role: 'user', text: `content ${id}`, toolCalls: [], createdAt: now }],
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
      sidebarExpanded: { workspaces: { 'ws-a': true, 'ws-b': false }, threads: {}, branches: {} },
    }));
    // Workspace b was last left with its thread open: the old switch showed it.
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'ws-a::tree-a': ['root-a'], 'ws-b::tree-b': ['root-b'] }));
  });
  await page.goto('/');
  const sidebar = page.getByTestId('workspace-row-ws-a').locator('..');
  await page.getByTestId('workspace-row-ws-a').getByText('Thread a', { exact: true }).click();
  await expect(page.getByText('content a', { exact: true })).toBeVisible();

  const header = page.getByTestId('workspace-row-ws-b').getByRole('button', { name: 'Workspace b', exact: true });
  await header.click();
  await expect(header).toHaveAttribute('aria-expanded', 'true');
  await expect(sidebar.getByText('Thread b', { exact: true })).toBeVisible();
  await expect(page.getByText('content a', { exact: true })).toBeVisible();
  await expect(page.getByText('content b', { exact: true })).toHaveCount(0);

  await header.press('Enter');
  await expect(header).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('content a', { exact: true })).toBeVisible();
});

test('Recent releases the history revealed for an old chat when focus returns', async ({ page }) => {
  await installMockApi(page);
  await page.addInitScript(() => {
    const now = Date.now();
    const ids = Array.from({ length: 2001 }, (_, index) => `recent-${index}`);
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({
      version: 6, activeProjectId: 'recent-ws',
      nodes: Object.fromEntries(ids.map((nodeId, index) => [nodeId, {
        nodeId, kind: 'chat', chatId: null, projectId: 'recent-ws',
        title: index === 2000 ? 'Oldest conversation' : `Recent conversation ${index}`,
        status: 'idle', followUps: [], messages: [],
      }])),
      projects: [{
        id: 'recent-ws', name: 'Recent workspace', chatIds: [ids[2000], ...ids.slice(0, 2000)], edges: [],
        trees: ids.map((rootNodeId, index) => ({
          id: `recent-tree-${index}`, rootNodeId, createdAt: now - index * 1000, lastActiveAt: now - index * 1000,
        })),
        activeTreeId: 'recent-tree-0', artifacts: [], createdAt: now,
      }],
    }));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({
      sidebarView: 'activity', sidebarCollapsed: false, onboardingCompletedAt: 1,
    }));
  });
  await page.goto('/');
  const sidebar = page.locator('.terminal-sidebar');
  await sidebar.getByText('Recent conversation 0', { exact: true }).click();
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByPlaceholder('Find or do anything').fill('Oldest conversation');
  await page.getByRole('list', { name: 'Chats', exact: true }).getByText('Oldest conversation', { exact: true }).click();
  const oldRow = sidebar.locator('[data-sidebar-row="recent-2000"]');
  await expect(oldRow).toBeInViewport();
  await sidebar.getByText('Recent conversation 0', { exact: true }).click();
  await expect(sidebar.locator('[data-sidebar-row="recent-0"]')).toBeInViewport();
  await expect(sidebar.locator('[data-sidebar-row="recent-2000"]')).toHaveCount(0);
  expect(await sidebar.locator('[data-sidebar-row]').count(), 'the old focus must not permanently enlarge the preview').toBeLessThan(100);
});
