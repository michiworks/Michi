import { test, expect, type Route } from '@playwright/test';
import type { WorkflowRunDtoV1 } from '../../shared/src';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

/**
 * Finished workflow runs arrive on the stream as summaries (`partial`): the
 * Background work drawer lists them from the summaries and reads a run whole
 * once it is opened.
 */

const COUNT = 12;
const calls = Array.from({ length: COUNT }, (_, i) => `toolu_wf${i}`);

function whole(i: number): WorkflowRunDtoV1 {
  return {
    version: 1, id: `wfr_${i}`, runtime: 'claude', nativeId: `wf${i}`, workspaceId: 'layers-ws', nodeId: 'layers-node', parentToolCallId: calls[i],
    name: `audit-${i}`, description: `Audit slice ${i}`, status: 'completed', nodes: [], log: [], actions: [],
    result: JSON.stringify({ findings: [{ id: `F${i}`, title: `WHOLE_${i}`, severity: 'high' }] }),
    startedAt: 1_000 + i, updatedAt: 2_000 + i, endedAt: 2_000 + i, revision: 2,
  };
}
const summary = (i: number): WorkflowRunDtoV1 => ({ ...whole(i), partial: true, result: '{"findings":["… 1 more"]}' });

const workspace = {
  workspace: { id: 'layers-ws', name: 'Layers', active_tree_id: 'layers-tree', created_at: 1 },
  trees: [{ id: 'layers-tree', workspace_id: 'layers-ws', root_node_id: 'layers-node', name: 'Audits', created_at: 1, last_active_at: 1 }],
  nodes: [{ id: 'layers-node', workspace_id: 'layers-ws', tree_id: 'layers-tree', kind: 'chat', title: 'Audits', runtime_id: 'claude', status: 'idle', created_at: 1 }],
  edges: [], contexts: [],
  messages: [
    { id: 'ask', node_id: 'layers-node', role: 'user', seq: 1, content: 'Audit every slice.' },
    {
      id: 'answer', node_id: 'layers-node', role: 'assistant', seq: 2, content: 'Audited.',
      tool_calls: JSON.stringify(calls.map((id) => ({ id, title: 'Workflow', status: 'completed', kind: 'tool' }))),
      blocks: JSON.stringify([
        ...calls.map((id, i) => ({ id: `b${i}`, kind: 'tool', toolCallId: id, section: 'answer', rawOffset: 0 })),
        { id: 'bz', kind: 'answer', rawText: 'Audited.' },
      ]),
    },
  ],
};

test('the finished summary keeps both counts inline and opens from the whole row in a wide or narrow pane', async ({ page }) => {
  const runs = calls.slice(0, 5).map((_, i) => ({
    ...summary(i), status: i === 4 ? 'cancelled' : 'completed',
  }));
  const custom = async (route: Route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith('/workflow-runs/subscribe')) {
      const body = runs.map(run => `event: workflow_run\ndata: ${JSON.stringify({ version: 1, event: 'workflow_run', run, emittedAt: 1 })}\n\n`).join('');
      await route.fulfill({ contentType: 'text/event-stream', body });
      return true;
    }
    if (pathname.endsWith('/workflow-runs')) {
      await route.fulfill({ json: { runs } });
      return true;
    }
    return false;
  };
  await installMockApi(page, { workspaces: [workspace], custom });
  await page.goto('/');
  await openThreadFromSidebar(page, 'Audits');
  const message = page.locator('[data-msg-id="answer"]');
  const head = message.getByRole('button', { name: 'Workflows 4 done, 1 stopped' });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(head).toBeVisible();
    const header = await head.boundingBox();
    const done = await head.getByText('4 done', { exact: true }).boundingBox();
    const stopped = await head.getByText('1 stopped', { exact: true }).boundingBox();
    const icon = await head.locator('.work-row__glyph svg').boundingBox();
    const chevron = await head.locator('.work-row__chev').boundingBox();
    expect(Math.abs(done!.y - stopped!.y)).toBeLessThan(2);
    expect(Math.abs(icon!.y + icon!.height / 2 - done!.y - done!.height / 2)).toBeLessThan(2);
    expect(header!.x + header!.width - chevron!.x - chevron!.width).toBeLessThan(6);
    await head.click({ position: { x: header!.width - 4, y: header!.height / 2 } });
    const rows = message.getByRole('list', { name: 'Finished workflow runs' }).getByRole('button');
    await expect(rows).toHaveCount(5);
    await expect(rows.first()).toHaveAccessibleName(/^Stopped: Audit 4/);
    await head.press('Space');
    await expect(head).toHaveAttribute('aria-expanded', 'false');
    await expect(rows).toHaveCount(0);
  }
});

test('the drawer lists finished runs from their summaries, and reads a run whole when it is opened', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const fetched: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const custom = async (route: Route): Promise<boolean> => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/api/, '');
    if (path === '/workflow-runs/subscribe') {
      const body = calls.map((_, i) => `event: workflow_run\ndata: ${JSON.stringify({ version: 1, event: 'workflow_run', run: summary(i), emittedAt: Date.now() })}\n\n`).join('');
      await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body });
      return true;
    }
    const one = path.match(/^\/workflow-runs\/(wfr_\d+)$/);
    if (one) {
      fetched.push(one[1]);
      await route.fulfill({ json: { run: whole(Number(one[1].slice(4))) } });
      return true;
    }
    if (path === '/workflow-runs') { await route.fulfill({ json: { runs: calls.map((_, i) => summary(i)) } }); return true; }
    if (path === '/agent-runs') { await route.fulfill({ json: { runs: [] } }); return true; }
    if (path === '/agent-runs/subscribe') { await route.fulfill({ contentType: 'text/event-stream', body: ': keepalive\n\n' }); return true; }
    return false;
  };
  await installMockApi(page, { workspaces: [workspace], custom });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false })));
  await page.goto('/');
  await openThreadFromSidebar(page, 'Audits');

  // The drawer opened from the oldest run's line: inside it, read whole.
  const message = page.locator('[data-msg-id="answer"]');
  await message.getByRole('button', { name: /^Workflows / }).click();
  await message.getByRole('button', { name: /^Done: Audit 0/ }).click();
  await message.getByRole('button', { name: 'Open in Background work' }).click();
  const drawer = page.getByRole('dialog', { name: 'Background work' });
  const run = drawer.getByTestId('background-work-workflow');
  await expect(run.getByTestId('background-work-head')).toContainText('Audit 0');
  await expect(run.getByTestId('result-value')).toContainText('WHOLE_0');
  expect(fetched).toContain('wfr_0');
  expect(fetched).not.toContain(`wfr_${COUNT - 1}`);

  // The list needs no run whole: its rows are drawn from the summaries.
  const before = fetched.length;
  await drawer.getByRole('button', { name: 'Back to All' }).click();
  await drawer.getByTestId('background-work-done').click();
  await expect(drawer.getByTestId('background-work-row')).toHaveCount(COUNT);
  await drawer.getByTestId('background-work-row').last().scrollIntoViewIfNeeded();
  expect(fetched).toHaveLength(before);
  await drawer.getByTitle(`Audit ${COUNT - 1}`, { exact: true }).click();
  await expect(run.getByTestId('result-value')).toContainText(`WHOLE_${COUNT - 1}`);
  expect(new Set(fetched).size).toBeLessThanOrEqual(3);
  expect(errors).toEqual([]);
});

test("a running run's progress arrives as patches against the run the feed sent, and its card follows", async ({ page }) => {
  const running: WorkflowRunDtoV1 = {
    ...whole(0), status: 'running', actions: ['stop'], endedAt: undefined, result: undefined,
    nodes: [{ id: 'agent:0', kind: 'agent', title: 'scan', status: 'running', currentTool: 'Read a.ts', statusMessage: 'Inspecting the scanner', prompt: 'p'.repeat(3_000) }],
  };
  const patch = { id: 'wfr_0', baseRevision: running.revision, revision: running.revision + 1, set: { updatedAt: 3_000 }, nodes: [{ id: 'agent:0', set: { currentTool: 'Edit b.ts', statusMessage: 'Updating cancellation guards' } }] };
  let subscribeUrl = '';
  const fetched: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const one = {
    ...workspace,
    messages: [workspace.messages[0], {
      ...workspace.messages[1],
      tool_calls: JSON.stringify([{ id: calls[0], title: 'Workflow', status: 'completed', kind: 'tool' }]),
      blocks: JSON.stringify([{ id: 'b0', kind: 'tool', toolCallId: calls[0], section: 'answer', rawOffset: 0 }, { id: 'bz', kind: 'answer', rawText: 'Audited.' }]),
    }],
  };
  await installMockApi(page, { workspaces: [one], custom: async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^.*\/api/, '');
    if (path === '/workflow-runs/subscribe') {
      subscribeUrl = url.search;
      const frames = [
        { version: 1, event: 'workflow_run', run: running, emittedAt: 1 },
        { version: 1, event: 'workflow_run_patch', run: null, patch, emittedAt: 2 },
      ];
      await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: frames.map((frame) => `event: ${frame.event}\ndata: ${JSON.stringify(frame)}\n\n`).join('') });
      return true;
    }
    if (/^\/workflow-runs\/wfr_\d+$/.test(path)) { fetched.push(path); await route.fulfill({ json: { run: whole(0) } }); return true; }
    if (path === '/workflow-runs') { await route.fulfill({ json: { runs: [running] } }); return true; }
    if (path === '/agent-runs') { await route.fulfill({ json: { runs: [] } }); return true; }
    if (path === '/agent-runs/subscribe') { await route.fulfill({ contentType: 'text/event-stream', body: ': keepalive\n\n' }); return true; }
    return false;
  } });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false })));
  await page.goto('/');
  await openThreadFromSidebar(page, 'Audits');
  const card = page.locator('[data-msg-id="answer"]').getByTestId('workflow-run-card');
  await card.getByRole('button', { name: 'In progress: scan' }).click();
  await expect(card.getByTestId('workflow-now')).toContainText('Updating cancellation guards');
  await expect(card.getByTestId('workflow-now')).not.toContainText('Edit b.ts');
  expect(subscribeUrl).toContain('patches=1');
  // The patch fit the run the feed sent: nothing was read whole.
  expect(fetched).toEqual([]);
  expect(errors).toEqual([]);
});

test("the drawer opened on a run keeps its header in view when the run's clipped result has yes/no fields", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  // A long result whose yes/no fields carry screen-reader text, a box each:
  // those boxes reach far below the clipped preview and the drawer's bottom.
  const run: WorkflowRunDtoV1 = {
    ...whole(0),
    result: JSON.stringify({ gaps: Array.from({ length: 30 }, (_, i) => ({ id: `G${i}`, title: `Gap ${i} needs a fix`, priority: 1, feasible: true, impact: 'Any workflow step with a schema fails when its role runs on this runtime as an agent.', proposedFix: 'Declare structured output on the runtime and add a submit tool that checks the schema.' })) }),
  };
  const one = {
    ...workspace,
    messages: [workspace.messages[0], {
      ...workspace.messages[1],
      tool_calls: JSON.stringify([{ id: calls[0], title: 'Workflow', status: 'completed', kind: 'tool' }]),
      blocks: JSON.stringify([{ id: 'b0', kind: 'tool', toolCallId: calls[0], section: 'answer', rawOffset: 0 }, { id: 'bz', kind: 'answer', rawText: 'Audited.' }]),
    }],
  };
  await installMockApi(page, { workspaces: [one], custom: async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/api/, '');
    if (path === '/workflow-runs/subscribe') {
      await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: `event: workflow_run\ndata: ${JSON.stringify({ version: 1, event: 'workflow_run', run, emittedAt: 1 })}\n\n` });
      return true;
    }
    if (/^\/workflow-runs\/wfr_\d+$/.test(path)) { await route.fulfill({ json: { run } }); return true; }
    if (path === '/workflow-runs') { await route.fulfill({ json: { runs: [run] } }); return true; }
    if (path === '/agent-runs') { await route.fulfill({ json: { runs: [] } }); return true; }
    if (path === '/agent-runs/subscribe') { await route.fulfill({ contentType: 'text/event-stream', body: ': keepalive\n\n' }); return true; }
    return false;
  } });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false })));
  await page.goto('/');
  await openThreadFromSidebar(page, 'Audits');
  // The one finished run is a line under the reply, not a card.
  const line = page.locator('[data-msg-id="answer"]').getByTestId('workflow-run-line');
  await line.getByRole('button', { name: /^Done: Audit 0/ }).click();
  await line.getByRole('button', { name: 'Open in Background work' }).click();
  const drawer = page.getByRole('dialog', { name: 'Background work' });
  await expect(drawer.getByTestId('background-work-workflow').getByTestId('workflow-result')).toBeVisible();
  // Only the page inside scrolls; the panel itself stays put.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await drawer.evaluate((element) => element.scrollTop)).toBe(0);
  const panel = await drawer.boundingBox();
  const close = await drawer.getByRole('button', { name: 'Close' }).boundingBox();
  expect(close!.y).toBeGreaterThanOrEqual(panel!.y);
});
