import { test, expect, type Route } from '@playwright/test';
import type { SubagentInfo } from '../../shared/src';
import { installMockApi, runningWorkFrame } from '../fixtures/mockApi';

/**
 * The sidebar's running rail from the backend's running-work list
 * (running_work frames on the background feed, shared/src/runningWork.ts).
 * Two idle conversations: one the backend lists as running, with nothing in
 * its transcript that says so; one whose roster still holds a background
 * agent without an outcome, which the window's own derivation would read as
 * running, but which the backend does not list. The rail follows the list:
 * it lights on the listed one, stays lit while the feed reconnects (the
 * list's last word), and goes out when a frame removes it.
 */

const LISTED = 'rw-listed';
const ROSTER = 'rw-roster';

const finishedWhileIdle: SubagentInfo = {
  sessionId: 'toolu_bg', parentToolCallId: 'toolu_bg', sessionName: 'Run the slow suite', agentName: 'Explore',
  initialQuery: 'Run the slow suite', status: 'terminated', background: true, group: '', dependsOn: [], source: 'claude',
  startedAt: Date.now() - 10 * 60_000,
};

const workspace = {
  workspace: { id: 'rw-ws', name: 'Running work', active_tree_id: 'rw-tree-1', created_at: 1 },
  trees: [
    { id: 'rw-tree-1', workspace_id: 'rw-ws', root_node_id: LISTED, name: 'Nightly build', created_at: 1, last_active_at: 2 },
    { id: 'rw-tree-2', workspace_id: 'rw-ws', root_node_id: ROSTER, name: 'Slow suite', created_at: 1, last_active_at: 1 },
  ],
  nodes: [
    { id: LISTED, workspace_id: 'rw-ws', tree_id: 'rw-tree-1', kind: 'chat', title: 'Nightly build', runtime_id: 'claude', status: 'idle', created_at: 1 },
    { id: ROSTER, workspace_id: 'rw-ws', tree_id: 'rw-tree-2', kind: 'chat', title: 'Slow suite', runtime_id: 'claude', status: 'idle', created_at: 1 },
  ],
  edges: [], contexts: [],
  messages: [
    { id: 'l-ask', node_id: LISTED, role: 'user', seq: 1, content: 'Run the nightly build.' },
    { id: 'l-answer', node_id: LISTED, role: 'assistant', seq: 2, content: 'Started it.' },
    { id: 'r-ask', node_id: ROSTER, role: 'user', seq: 1, content: 'Run the slow suite in the background.' },
    {
      id: 'r-answer', node_id: ROSTER, role: 'assistant', seq: 2, content: 'Started it in the background.',
      metadata: JSON.stringify({ subagents: [finishedWhileIdle] }),
    },
  ],
};

const entry = { nodeId: LISTED, workspaceId: 'rw-ws', subagents: 1, workflows: 0 };

test('the sidebar marks what the backend lists as running, keeps it while the feed reconnects, and clears it on removal', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let connections = 0;
  let releaseSecond!: () => void;
  const second = new Promise<void>((resolve) => { releaseSecond = resolve; });
  const custom = async (route: Route): Promise<boolean> => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/api/, '');
    if (path === '/workflow-runs') { await route.fulfill({ json: { runs: [] } }); return true; }
    if (path === '/workflow-runs/subscribe' || path === '/agent-runs/subscribe') {
      await route.fulfill({ contentType: 'text/event-stream', body: ': keepalive\n\n' });
      return true;
    }
    if (path === '/agent-runs') { await route.fulfill({ json: { runs: [] } }); return true; }
    return false;
  };
  await installMockApi(page, {
    workspaces: [workspace],
    custom,
    backgroundFeed: async (connection) => {
      connections = connection;
      if (connection === 1) return runningWorkFrame({ seq: 3, type: 'snapshot', entries: [entry] });
      if (connection === 2) {
        await second;
        return runningWorkFrame({ seq: 3, type: 'snapshot', entries: [entry] })
          + runningWorkFrame({ seq: 4, type: 'remove', nodeId: LISTED });
      }
      return runningWorkFrame({ seq: 4, type: 'snapshot', entries: [] });
    },
  });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false })));
  await page.goto('/');

  const runningRail = (nodeId: string) => page.locator(`.terminal-sidebar [data-sidebar-row="${nodeId}"] [data-rail="streaming"]`);
  try {
    await expect(page.locator(`.terminal-sidebar [data-sidebar-row="${LISTED}"]`)).toBeVisible();
    await expect(page.locator(`.terminal-sidebar [data-sidebar-row="${ROSTER}"]`)).toBeVisible();

    // The first connection listed it and ended; the client reconnects, and
    // the list's last word stands meanwhile.
    await expect.poll(() => connections).toBe(2);
    await expect(runningRail(LISTED)).toHaveCount(1);
    await expect(runningRail(ROSTER), 'its roster alone does not mark it running').toHaveCount(0);

    // The second connection lists it, then removes it.
    releaseSecond();
    await expect(runningRail(LISTED)).toHaveCount(0);
    await expect.poll(() => connections).toBeGreaterThanOrEqual(3);
    await expect(runningRail(LISTED)).toHaveCount(0);
    await expect(runningRail(ROSTER)).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    releaseSecond();
  }
});

test('with an older backend\'s feed the window works running work out itself, from the roster', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await installMockApi(page, {
    workspaces: [workspace],
    custom: async (route) => {
      const path = new URL(route.request().url()).pathname.replace(/^.*\/api/, '');
      if (path === '/workflow-runs' || path === '/agent-runs') { await route.fulfill({ json: { runs: [] } }); return true; }
      if (path === '/workflow-runs/subscribe' || path === '/agent-runs/subscribe') {
        await route.fulfill({ contentType: 'text/event-stream', body: ': keepalive\n\n' });
        return true;
      }
      return false;
    },
  });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false })));
  await page.goto('/');
  const runningRail = (nodeId: string) => page.locator(`.terminal-sidebar [data-sidebar-row="${nodeId}"] [data-rail="streaming"]`);
  await expect(page.locator(`.terminal-sidebar [data-sidebar-row="${LISTED}"]`)).toBeVisible();
  // No feed says the agent's process is gone: its roster says it still runs.
  await expect(runningRail(ROSTER)).toHaveCount(1);
  await expect(runningRail(LISTED)).toHaveCount(0);
  expect(errors).toEqual([]);
});
