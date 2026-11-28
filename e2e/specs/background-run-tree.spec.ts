import { test, expect, type Route } from '@playwright/test';
import type { MultiModelRunView, MultiModelThreadView, RunSummaryV1, WorkflowRunDtoV1 } from '../../shared/src';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

/**
 * The Background work drawer reads the unified Run tree from
 * /runs/subscribe: an Agent Run started under a Compare (here in its Codex
 * branch) is listed under the Compare's card, by name and unified status,
 * and the card says how many Runs it has. The branches stay the card's own
 * rows. Mocked: the Compare comes from the workflow-runs feed as today, the
 * tree from the runs feed's snapshot.
 */

const RUN_ID = 'wfr_tree';
const now = Date.now();

function thread(key: string, patch: Partial<MultiModelThreadView>): MultiModelThreadView {
  return {
    key, runtimeId: 'codex', providerId: null, modelId: 'sol', reasoning: null, runtimeLabel: 'Codex', modelLabel: 'GPT-6.1 Sol',
    context: 'fork', promptPreview: 'Assess reliability and crash recovery.', childNodeId: null, steps: [], ...patch,
  };
}

const view: MultiModelRunView = {
  version: 1, phase: 'running', title: 'Memory extraction timing', askPreview: 'Per turn or idle batch? Also ask Codex and Gemini.',
  callerNodeId: 'tr-caller', callerMessageId: 'tr-answer', callerRuntimeId: 'claude', callerRuntimeLabel: 'Claude Code',
  callerModelLabel: 'Opus 5.5', permissionMode: 'ask', reviewRounds: 0, startedAt: now - 40_000,
  threads: [
    thread('t1', { childNodeId: 'tr-c1', steps: [{ kind: 'answer', round: 0, status: 'running', startedAt: now - 40_000, now: 'Waiting on its Agent Run' }] }),
    thread('t2', {
      runtimeId: 'pi', providerId: 'google', modelId: 'argon', runtimeLabel: 'Pi', modelLabel: 'Gemini 4 Argon', context: 'fresh', childNodeId: 'tr-c2',
      promptPreview: 'Per turn or idle batch? List the trade-offs.',
      steps: [{ kind: 'answer', round: 0, status: 'completed', startedAt: now - 40_000, endedAt: now - 12_000, summary: 'Batch when idle: dedupe across turns.' }],
    }),
  ],
  synthesis: { status: 'pending' },
};

const compare: WorkflowRunDtoV1 = {
  version: 1, id: RUN_ID, runtime: 'michi', nativeId: 'mm_tree', workspaceId: 'tr-ws', nodeId: 'tr-caller', parentToolCallId: null,
  name: view.title, description: view.askPreview, status: 'running', nodes: [], log: [], actions: ['stop'],
  startedAt: now - 40_000, updatedAt: now, revision: 2, multiModel: view,
};

function run(id: string, patch: Partial<RunSummaryV1>): RunSummaryV1 {
  return {
    version: 1, id, workspaceId: 'tr-ws', executor: 'headless', skin: 'task', parentRunId: RUN_ID, rootRunId: RUN_ID, nodeId: null,
    caller: { nodeId: 'tr-caller', turnId: null, messageId: null, toolCallId: null }, title: null, runtime: 'codex',
    status: 'running', waitingReason: null, activeAttemptId: null, revision: 1, latestEventSeq: -1,
    createdAt: now - 40_000, startedAt: now - 40_000, updatedAt: now, endedAt: null, ...patch,
  };
}

/** The Compare (a script Run of the compare skin), its two branch chats, and the Agent Run the Codex branch started. */
const tree: RunSummaryV1[] = [
  run(RUN_ID, { executor: 'script', skin: 'compare', parentRunId: null, title: view.title, runtime: null }),
  run('tr-b1', { executor: 'thread', nodeId: 'tr-c1', createdAt: now - 39_000 }),
  run('tr-b2', { executor: 'thread', nodeId: 'tr-c2', runtime: 'pi', status: 'idle', createdAt: now - 39_000 }),
  run('tr-agent', {
    parentRunId: 'tr-b1', title: 'Check crash recovery in the extraction worker', createdAt: now - 30_000,
    caller: { nodeId: 'tr-c1', turnId: 'turn-c1', messageId: null, toolCallId: 'toolu_spawn' },
  }),
];

const node = (id: string, title: string, patch: Record<string, unknown> = {}) => ({
  id, workspace_id: 'tr-ws', tree_id: 'tr-tree', kind: 'chat', title, runtime_id: 'claude', status: 'idle', created_at: 1, ...patch,
});

const workspace = {
  workspace: { id: 'tr-ws', name: 'Run tree', active_tree_id: 'tr-tree', created_at: 1 },
  trees: [{ id: 'tr-tree', workspace_id: 'tr-ws', root_node_id: 'tr-caller', name: 'Memory extraction timing', created_at: 1, last_active_at: 1 }],
  nodes: [
    node('tr-caller', 'Memory extraction timing'),
    node('tr-c1', 'Codex · GPT-6.1 Sol', { runtime_id: 'codex', parent_node_id: 'tr-caller', spawned_by_agent: 1, multi_model_run_id: RUN_ID, created_at: 2 }),
    node('tr-c2', 'Pi · Gemini 4 Argon', { runtime_id: 'pi', parent_node_id: 'tr-caller', spawned_by_agent: 1, multi_model_run_id: RUN_ID, fresh_context: 1, created_at: 3 }),
  ],
  edges: [
    { id: 'branch-tr-caller-tr-c1', source_node_id: 'tr-caller', target_node_id: 'tr-c1', kind: 'branch', created_at: 2 },
    { id: 'branch-tr-caller-tr-c2', source_node_id: 'tr-caller', target_node_id: 'tr-c2', kind: 'branch', created_at: 3 },
  ],
  contexts: [],
  messages: [
    { id: 'tr-ask', node_id: 'tr-caller', role: 'user', seq: 1, content: view.askPreview },
    { id: 'tr-answer', node_id: 'tr-caller', role: 'assistant', seq: 2, content: 'Two models answer separately, then I write the synthesis.' },
    { id: 'tr-c1-q', node_id: 'tr-c1', role: 'user', seq: 1, content: 'Assess reliability and crash recovery.' },
    { id: 'tr-c2-q', node_id: 'tr-c2', role: 'user', seq: 1, content: 'Per turn or idle batch? List the trade-offs.' },
  ],
};

test('the drawer nests the Agent Run a Compare branch started under the Compare card', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let runFeeds = 0;
  const custom = async (route: Route): Promise<boolean> => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^.*\/api/, '');
    const method = route.request().method();
    if (method === 'GET' && path === '/workflow-runs/subscribe') {
      await route.fulfill({
        status: 200, headers: { 'content-type': 'text/event-stream' },
        body: `event: workflow_run\ndata: ${JSON.stringify({ version: 1, event: 'workflow_run', run: compare, emittedAt: now })}\n\n`,
      });
      return true;
    }
    if (method === 'GET' && path === `/workflow-runs/${RUN_ID}`) { await route.fulfill({ json: { run: compare } }); return true; }
    if (path === '/workflow-runs') { await route.fulfill({ json: { runs: [compare] } }); return true; }
    if (method === 'GET' && path === '/runs/subscribe') {
      runFeeds += 1;
      expect(url.searchParams.get('workspaceId')).toBe('tr-ws');
      await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: `event: snapshot\ndata: ${JSON.stringify({ runs: tree })}\n\n` });
      return true;
    }
    if (method === 'GET' && path === '/multi-model/ready-models') { await route.fulfill({ json: { version: 1, runtimes: [] } }); return true; }
    if (path === '/agent-runs') { await route.fulfill({ json: { runs: [] } }); return true; }
    if (path === '/agent-runs/subscribe') { await route.fulfill({ contentType: 'text/event-stream', body: ': keepalive\n\n' }); return true; }
    return false;
  };
  await installMockApi(page, { workspaces: [workspace], custom });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false })));
  await page.goto('/');
  await openThreadFromSidebar(page, 'Memory extraction timing');

  await page.getByTestId('pane-background-work-badge').click();
  const drawer = page.getByRole('dialog', { name: 'Background work' });
  await expect(drawer).toBeVisible();
  const family = drawer.getByTestId('background-run-family');
  await expect(family.getByTestId('background-workflow-row')).toHaveAttribute('data-run-key', JSON.stringify(['local', RUN_ID]));
  const children = family.getByTestId('background-run-children');
  await expect(children).toBeVisible();
  expect(runFeeds).toBeGreaterThan(0);
  await expect(children.getByTestId('background-run-children-count')).toHaveText('Runs · 1');
  // The branch chats are the card's own rows; only the Agent Run nests, at the branch's level.
  const rows = children.getByTestId('background-run-child');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveAttribute('data-run-id', 'tr-agent');
  await expect(rows.first()).toHaveAttribute('data-depth', '0');
  await expect(rows.first().getByTestId('background-run-child-name')).toHaveText('Check crash recovery in the extraction worker');
  await expect(rows.first().getByTestId('background-run-child-status')).toHaveText('Running');
  // Under the card, indented from its left edge.
  const [cardBox, listBox] = await Promise.all([family.getByTestId('background-workflow-row').boundingBox(), children.boundingBox()]);
  expect(listBox!.y).toBeGreaterThanOrEqual(cardBox!.y + cardBox!.height - 1);
  expect(listBox!.x).toBeGreaterThan(cardBox!.x);

  await page.evaluate(async () => { await document.fonts.ready; });
  await children.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('drawer-run-tree.png'), animations: 'disabled' });
  expect(errors).toEqual([]);
});
