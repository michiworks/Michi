import { test, expect, type Page, type Route } from '@playwright/test';
import type { BackgroundTaskInfo, BackgroundTasksUpdateV1 } from '../../shared/src';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

/**
 * Background commands, browser-side: a Claude chat whose agent left two
 * shell commands and a Monitor watch running. The workflow-runs feed lists
 * them (`background_tasks`); the pane badge counts the running ones, a
 * card at the end of the transcript has a seat for each and opens one in
 * place on its last output. In the Background work drawer a command's page
 * reads its output and offers Stop, and the list has the failed one on a
 * card and those that run in rows. Isolated: every backend request is the
 * mock's.
 */

const NODE = 'cmd-node';
const now = Date.now();
const tasks: BackgroundTaskInfo[] = [
  {
    taskId: 'b-fps', kind: 'shell', description: 'Full build of updated sample UI branch', status: 'running', startedAt: now - 252_000, live: true,
    command: 'cd ~/projects/sample-ui/packages/ExamplePortal && npm run build > sample-build.log 2>&1',
  },
  { taskId: 'm-wait', kind: 'monitor', description: 'Wait for sample UI build result', status: 'running', startedAt: now - 248_000, live: true, command: 'until grep -q BUILD sample-build.log; do sleep 15; done' },
  {
    taskId: 'b-tsc', kind: 'shell', description: 'Type-check integration branch', status: 'failed', startedAt: now - 120_000, endedAt: now - 48_000, live: true,
    summary: 'Background command "Type-check integration branch" failed (exit code 2)', command: 'npx tsc --noEmit -p tsconfig.json',
  },
];

const workspace = {
  workspace: { id: 'cmd-ws', name: 'Commands', active_tree_id: 'cmd-tree', created_at: 1 },
  trees: [{ id: 'cmd-tree', workspace_id: 'cmd-ws', root_node_id: NODE, name: 'FE CR fixes', created_at: 1, last_active_at: 1 }],
  nodes: [{ id: NODE, workspace_id: 'cmd-ws', tree_id: 'cmd-tree', kind: 'chat', title: 'FE CR fixes', runtime_id: 'claude', status: 'idle', created_at: 1 }],
  edges: [], contexts: [],
  messages: [
    { id: 'ask', node_id: NODE, role: 'user', seq: 1, content: 'Build the branches and tell me when they pass.', created_at: now - 300_000 },
    { id: 'answer', node_id: NODE, role: 'assistant', seq: 2, content: 'The sample UI build is still running in the background.', created_at: now - 290_000 },
  ],
};

function frame(update: BackgroundTasksUpdateV1): string {
  const envelope = { version: 1, event: 'background_tasks', run: null, backgroundTasks: update, emittedAt: Date.now() };
  return `event: background_tasks\ndata: ${JSON.stringify(envelope)}\n\n`;
}

async function checkBackgroundCommands(page: Page, phone: boolean) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const stops: string[] = [];
  let reads = 0;
  const custom = async (route: Route): Promise<boolean> => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^.*\/api/, '');
    const method = route.request().method();
    if (method === 'GET' && path === '/workflow-runs/subscribe') {
      await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: frame({ snapshot: true, nodes: { [NODE]: tasks } }) }).catch(() => {});
      return true;
    }
    if (method === 'GET' && path === `/background-tasks/${NODE}/b-fps/output`) {
      reads += 1;
      const lines = ['> jest --ci --silent', ...Array.from({ length: 4 + reads }, (_, index) => `\u001b[32mPASS\u001b[0m src/components/Configuration/Case${index}.test.tsx`)];
      await route.fulfill({ json: { output: `${lines.join('\n')}\n`, totalBytes: 48_213, truncated: true } });
      return true;
    }
    if (method === 'POST' && path.startsWith('/background-tasks/')) {
      stops.push(path);
      await route.fulfill({ json: { ok: true } });
      return true;
    }
    if (path === '/workflow-runs') { await route.fulfill({ json: { runs: [] } }); return true; }
    if (path === '/agent-runs') { await route.fulfill({ json: { runs: [] } }); return true; }
    if (path === '/agent-runs/subscribe') { await route.fulfill({ contentType: 'text/event-stream', body: ': keepalive\n\n' }); return true; }
    return false;
  };
  await installMockApi(page, { workspaces: [workspace], custom });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false })));
  await page.goto('/');
  await openThreadFromSidebar(page, 'FE CR fixes');
  await expect(page.locator('[data-msg-id="answer"]')).toBeVisible();

  if (!phone) {
    const badge = page.getByTestId('pane-background-work-badge');
    await expect(badge).toHaveText('2');
    await expect(badge).toHaveAttribute('aria-label', '2 commands running. Show background work');
  }
  // The transcript says so too, at its end: one seat for each that runs, with still marks.
  const atWork = page.getByTestId('at-work-card');
  const running = atWork.getByTestId('at-work-row');
  await expect(running).toHaveCount(2);
  await expect(running.nth(0)).toContainText('Full build of updated sample UI branch');
  await expect(running.nth(1)).toContainText('Wait for sample UI build result');
  await expect(atWork.locator('[data-spinner]')).toHaveCount(0);
  expect(reads).toBe(0);
  // A seat opens in place on the last lines the command wrote, and from there in the drawer.
  await running.nth(0).click();
  await expect(atWork.getByLabel('Latest output')).toContainText('Case4.test.tsx');
  await expect(page.getByRole('dialog', { name: 'Background work' })).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  await page.locator('.terminal-pane').first().screenshot({ path: test.info().outputPath('background-commands-card.png') });
  await expect(atWork.getByRole('button', { name: 'Stop' })).toBeVisible();
  await atWork.getByRole('button', { name: 'Open in Background work' }).click();

  // The drawer opens inside the command it was opened from.
  const drawer = page.getByRole('dialog', { name: 'Background work' });
  const inside = drawer.getByTestId('background-work-command');
  await expect(inside.getByTestId('background-work-head')).toContainText('Full build of updated sample UI branch');
  const output = inside.getByTestId('background-command-output');
  await expect(output).toContainText('PASS src/components/Configuration/Case0.test.tsx');
  await expect(output).not.toContainText('\u001b');
  await expect(inside).toContainText('npm run build');
  await expect(inside).toContainText('of 47 KB');
  // It reads again while the command runs.
  await expect(output).toContainText('Case5.test.tsx', { timeout: 6_000 });
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole('dialog').screenshot({ path: test.info().outputPath('background-commands-drawer.png') });

  await drawer.getByTestId('background-command-stop').click();
  await expect.poll(() => stops).toEqual([`/background-tasks/${NODE}/b-fps/stop`]);

  // Back on the list: the failed one asks for a look, the two that run have a row each.
  await drawer.getByRole('button', { name: 'Back to All' }).click();
  const failed = drawer.getByTestId('background-work-card');
  await expect(failed).toHaveCount(1);
  await expect(failed).toContainText('Type-check integration branch');
  await expect(failed).toContainText('exit 2');
  const rows = drawer.locator('[data-section="running"]').getByTestId('background-work-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Full build of updated sample UI branch');
  await expect(rows.nth(1)).toContainText('Wait for sample UI build result');
  // The row says what the command is for; its command line waits inside.
  await expect(rows.nth(1)).not.toContainText('until grep');
  expect(errors).toEqual([]);
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test.describe(`${viewport.width}px`, () => {
    test.use({ viewport, isMobile: viewport.width === 390, hasTouch: viewport.width === 390 });
    test('a chat\'s background commands are counted, listed in the drawer, read live and stopped', async ({ page }) => {
      await checkBackgroundCommands(page, viewport.width === 390);
    });
  });
}
