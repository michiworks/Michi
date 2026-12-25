import { expect, test, type Page } from '@playwright/test';
import { installMockApi, sseBody, type SseEvent } from '../fixtures/mockApi';

// The Workspaces list and a workspace's own page (owner 2026-12-23): a page's
// name is written once, and what a thread is about is read from the backend.
const WS = 'pages-ws';
const NOW = Date.now();
const HOUR = 3_600_000;
const THREADS = [
  { id: 'waits', title: 'Push the release', at: NOW - HOUR },
  { id: 'told', title: 'Fix the pipeline', at: NOW - 50 * HOUR },
  { id: 'silent', title: 'Budget review', at: NOW - 60 * HOUR },
];

async function openPage(page: Page, { lines = true, waiting = false } = {}) {
  const asked: string[] = [];
  const saved: string[] = [];
  await page.addInitScript(() => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false, reduceMotion: true }));
    localStorage.setItem('michi:migrated', '1');
  });
  await installMockApi(page, {
    workspaces: [{
      workspace: { id: WS, name: 'web-platform', active_tree_id: 'tree-told', created_at: 1, settings: JSON.stringify({ instructions: 'Be brief.' }) },
      trees: THREADS.map(({ id, title, at }) => ({ id: `tree-${id}`, workspace_id: WS, root_node_id: id, name: title, created_at: at, last_active_at: at })),
      nodes: THREADS.map(({ id, title, at }) => ({
        id, kind: 'chat', workspace_id: WS, tree_id: `tree-${id}`, acp_session_id: id, runtime_id: 'mock', title, created_at: at,
        ...(waiting && id === 'waits' ? { status: 'streaming', last_applied_turn_id: 'turn-1', last_applied_seq: 4 } : { status: 'idle' }),
      })),
      edges: [],
      messages: THREADS.flatMap(({ id, at }) => [
        { id: `u-${id}`, node_id: id, role: 'user', content: 'Go on', seq: 0, created_at: at },
        { id: `a-${id}`, node_id: id, role: 'assistant', content: 'Working on it.', seq: 1, created_at: at + 1 },
      ]),
      artifacts: [],
    }],
    custom: async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname.replace(/^.*\/api/, '');
      const body = route.request().postData() ?? '';
      if (body.includes('instructions')) saved.push(body);
      if (path === `/workspaces/${WS}/thread-lines`) {
        asked.push(url.searchParams.get('nodes') ?? '');
        await route.fulfill(lines ? { json: { lines: { told: 'The <b>cache</b> step retries twice.' } } } : { status: 404, json: { error: 'Not found' } });
        return true;
      }
      if (waiting && path === '/chats/waits/stream') {
        const frame = { event: 'permission_request', data: {
          requestId: 3, title: 'git push origin dev', turnId: 'turn-1', seq: 5, assistantId: 'a-waits', observedAt: NOW,
          options: [{ optionId: 'deny', name: 'Deny', kind: 'reject_once' }, { optionId: 'once', name: 'Allow once', kind: 'allow_once' }],
        } } as unknown as SseEvent;
        await route.fulfill({ status: 200, contentType: 'text/event-stream', body: sseBody([frame]) });
        return true;
      }
      return false;
    },
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.locator('.home-page')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+O');
  const column = page.locator('.terminal-content-col');
  const bar = page.locator('.terminal-topbar-main');
  await expect(column.getByRole('heading', { name: 'Workspaces', level: 1 })).toBeVisible();
  await expect(bar.getByText('Workspaces', { exact: true })).toHaveCount(0);
  await page.getByTestId(`workspace-list-row-${WS}`).getByRole('button', { name: 'web-platform' }).click();
  const manage = page.getByTestId('workspace-manage');
  await expect(manage).toBeVisible();
  return { asked, saved, bar, column, manage };
}

test('a page’s name is written once, and the bar leads back to the list', async ({ page }) => {
  const { bar, column, manage } = await openPage(page);
  await expect(manage.getByRole('heading', { name: 'web-platform', level: 1 })).toBeVisible();
  await expect(bar.getByText('web-platform', { exact: true })).toHaveCount(0);
  await bar.getByRole('button', { name: 'Workspaces', exact: true }).click();
  await expect(manage).toHaveCount(0);
  await expect(column.getByRole('heading', { name: 'Workspaces', level: 1 })).toBeVisible();
});

test('a waiting thread is a card with the wait’s words and is not repeated in the list', async ({ page }) => {
  const { manage } = await openPage(page, { waiting: true });
  const card = manage.getByTestId('now-card-tree-waits');
  await expect(card).toContainText('Needs you');
  await expect(card).toContainText('git push origin dev');
  await expect(manage.getByRole('button', { name: 'Push the release', exact: true })).toHaveCount(1);
  // A filter lists every thread in its place, so the cards go.
  await manage.getByRole('button', { name: 'Search', exact: true }).click();
  await manage.getByRole('searchbox').fill('push');
  await expect(card).toHaveCount(0);
  await expect(manage.getByRole('button', { name: 'Push the release', exact: true })).toHaveCount(1);
});

test('instructions are edited in place: Cancel drops the change and Save keeps it', async ({ page }) => {
  const { manage, saved } = await openPage(page);
  const card = manage.getByRole('region', { name: 'Instructions' });
  const field = card.getByRole('textbox', { name: 'Instructions' });
  await card.getByRole('button', { name: 'Edit instructions' }).click();
  await expect(card.getByRole('button', { name: 'Save' })).toBeDisabled();
  await field.fill('Be long.');
  await card.getByRole('button', { name: 'Cancel' }).click();
  await expect(card).toContainText('Be brief.');
  await card.getByRole('button', { name: 'Edit instructions' }).click();
  await expect(field).toHaveValue('Be brief.');
  await field.fill('Be exact.');
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(field).toHaveCount(0);
  await expect(card).toContainText('Be exact.');
  await expect.poll(() => saved.some((body) => body.includes('Be exact.'))).toBe(true);
  expect(saved.some((body) => body.includes('Be long.'))).toBe(false);
});

test('selected threads are archived from the floating bar', async ({ page }) => {
  const { manage } = await openPage(page);
  await manage.getByRole('button', { name: 'Workspace actions' }).click();
  await page.getByRole('menuitem', { name: /^Select threads/ }).click();
  await manage.getByRole('checkbox', { name: 'Select Push the release' }).check();
  // Shift takes the rows between along, wherever on the row the click lands.
  await manage.locator('.wm-row__pick', { hasText: 'Budget review' }).click({ modifiers: ['Shift'], position: { x: 160, y: 10 } });
  // The sidebar's rows are marked too, but the selection has one bar.
  await expect(page.getByRole('toolbar', { name: '3 selected' })).toHaveCount(1);
  await manage.getByRole('toolbar', { name: '3 selected' }).getByRole('button', { name: 'Archive' }).click();
  await expect(manage.getByRole('checkbox', { name: 'Select Budget review' })).toHaveCount(0);
  await expect(manage.getByRole('button', { name: 'Archived 3' })).toBeVisible();
});

test('on a phone a notice shrunk to its tab leaves the page’s menu free', async ({ page }) => {
  const { manage } = await openPage(page, { waiting: true });
  await page.setViewportSize({ width: 390, height: 844 });
  // The composer took focus in the wide window, and the notices step aside for it.
  await manage.getByRole('tab', { name: /^Threads/ }).focus();
  await page.getByRole('button', { name: 'Shrink Needs you' }).click();
  await expect(page.getByRole('button', { name: 'Needs you, 1' })).toBeVisible();
  await manage.getByRole('button', { name: 'Workspace actions' }).click();
  await expect(page.getByRole('menuitem', { name: /^Select threads/ })).toBeVisible();
});

test('a selection begun in the sidebar goes on in the page', async ({ page }) => {
  const { manage } = await openPage(page);
  await page.locator('.terminal-sidebar').getByText('Budget review', { exact: true }).click({ modifiers: ['ControlOrMeta'] });
  await expect(manage.getByRole('checkbox', { name: 'Select Budget review' })).toBeChecked();
  await expect(page.getByRole('toolbar', { name: '1 selected' })).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('toolbar', { name: /selected/ })).toHaveCount(0);
});

test('a thread’s line comes from the backend as plain text, asked for once', async ({ page }) => {
  const { manage, asked } = await openPage(page);
  const row = (title: string) => manage.locator('.wm-row', { hasText: title });
  await expect(row('Fix the pipeline').locator('.wm-row__line')).toHaveText('The <b>cache</b> step retries twice.');
  await expect(row('Budget review').locator('.wm-row__line')).toHaveText('');
  await manage.getByRole('tab', { name: /^Artifacts/ }).click();
  await manage.getByRole('tab', { name: /^Threads/ }).click();
  await expect(row('Fix the pipeline').locator('.wm-row__line')).toHaveText('The <b>cache</b> step retries twice.');
  expect(asked.join(',').split(',').filter((id) => id === 'told')).toHaveLength(1);
});

test('a backend without thread lines leaves the rows as they are, silently', async ({ page }) => {
  const { manage, asked } = await openPage(page, { lines: false });
  await expect.poll(() => asked.length).toBeGreaterThan(0);
  const first = asked.length;
  await page.waitForTimeout(1000);
  expect(asked.length, 'no retry').toBe(first);
  await expect(manage.getByRole('button', { name: 'Budget review', exact: true })).toBeVisible();
  await expect(manage.locator('.wm-line-in')).toHaveCount(0);
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
});
