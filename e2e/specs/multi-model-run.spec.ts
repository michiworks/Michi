import { test, expect, type Locator, type Page, type Route } from '@playwright/test';
import type { MultiModelRunView, MultiModelThreadView, RunSummaryV1, WorkflowRunDtoV1 } from '../../shared/src';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';
import { approvalArmed } from '../fixtures/approvalArm';

/**
 * A multi-model plan in the chat that proposed it, browser-side: the agent's
 * propose_multi_model_plan call renders the plan card from its result; Start
 * posts to the run, and the card turns into progress in place. A branch's
 * approval is answered on its seat; a seat opens in place, and from there the
 * Background work drawer; once every branch has ended the answers sit side by
 * side, each with the Runs its branch spawned; and Side by side opens the
 * chat and its branches as panes. The backend is
 * mocked: workflow-run frames come from the subscribe stream, which hands
 * out the run's current state on every (re)connect.
 */

const RUN_ID = 'wfr_mm';

const proposal = {
  status: 'proposed', runId: RUN_ID, nativeId: 'mm_e2e',
  threads: [{ key: 't1', label: 'Codex · GPT-6.1 Sol', context: 'fork' }, { key: 't2', label: 'Pi · Gemini 4 Argon', context: 'fresh' }],
  reviewRounds: 1,
  next: 'The plan card is shown to the user. End your turn now with one short sentence; do not repeat the plan.',
};

function thread(key: string, patch: Partial<MultiModelThreadView>): MultiModelThreadView {
  return {
    key, runtimeId: 'codex', providerId: null, modelId: 'sol', reasoning: null, runtimeLabel: 'Codex', modelLabel: 'GPT-6.1 Sol',
    context: 'fork', promptPreview: 'Assess reliability and crash recovery.', childNodeId: null, steps: [], ...patch,
  };
}

const sol = (patch: Partial<MultiModelThreadView> = {}) => thread('t1', patch);
const argon = (patch: Partial<MultiModelThreadView> = {}) => thread('t2', {
  runtimeId: 'pi', providerId: 'google', modelId: 'argon', runtimeLabel: 'Pi', modelLabel: 'Gemini 4 Argon', context: 'fresh',
  promptPreview: 'Per turn or idle batch? List the trade-offs.', ...patch,
});

function view(patch: Partial<MultiModelRunView> = {}): MultiModelRunView {
  return {
    version: 1, phase: 'proposed', title: 'Memory extraction timing', askPreview: 'Per turn or idle batch? Also ask Codex and Gemini.',
    callerNodeId: 'mm-caller', callerMessageId: 'mm-answer', callerRuntimeId: 'claude', callerRuntimeLabel: 'Claude Code',
    callerModelLabel: 'Opus 5.5', permissionMode: 'ask', reviewRounds: 1,
    threads: [sol(), argon()], synthesis: { status: 'pending' }, ...patch,
  };
}

function mmRun(multiModel: MultiModelRunView, revision: number, patch: Partial<WorkflowRunDtoV1> = {}): WorkflowRunDtoV1 {
  return {
    version: 1, id: RUN_ID, runtime: 'michi', nativeId: 'mm_e2e', workspaceId: 'mm-ws', nodeId: 'mm-caller', parentToolCallId: null,
    name: multiModel.title, description: multiModel.askPreview, status: multiModel.phase === 'proposed' ? 'paused' : 'running',
    nodes: [], log: [], actions: multiModel.phase === 'proposed' ? ['resume', 'stop'] : ['stop'],
    startedAt: Date.now() - 60_000, updatedAt: Date.now(), revision, multiModel, ...patch,
  };
}

/** Codex's answer so far, in Markdown, longer than the drawer's excerpt box. */
const LIVE_TAIL = ['#### Where the turns go', '', ...Array.from({ length: 12 }, (_, index) => `- **Step ${index + 1}** writes a \`cursor\` per turn`), '', 'Newest line so far'].join('\n');

const proposed = () => mmRun(view(), 1);
/** Codex's answer failed; Pi still answers. */
const failedRow = () => mmRun(view({
  phase: 'running', startedAt: Date.now() - 9_000,
  threads: [
    sol({ childNodeId: 'mm-c1', steps: [{ kind: 'answer', round: 0, status: 'failed', startedAt: Date.now() - 9_000, endedAt: Date.now() - 4_000, error: 'session expired' }, { kind: 'review', round: 1, status: 'pending' }] }),
    argon({ childNodeId: 'mm-c2', steps: [{ kind: 'answer', round: 0, status: 'running', startedAt: Date.now() - 9_000, now: 'Reading the extraction code' }, { kind: 'review', round: 1, status: 'pending' }] }),
  ],
}), 4);

/** The models the Replace and Add pickers offer (GET /multi-model/ready-models). */
const READY_MODELS = {
  version: 1,
  runtimes: [
    { runtimeId: 'codex', label: 'Codex', defaultModelId: 'sol', defaultProviderId: null, models: [{ modelId: 'sol', label: 'GPT-6.1 Sol' }, { modelId: 'astra', label: 'GPT-6 Astra' }] },
    {
      runtimeId: 'pi', label: 'Pi', defaultModelId: 'argon', defaultProviderId: 'google', models: [],
      providers: [{ providerId: 'google', label: 'Google', models: [{ modelId: 'argon', label: 'Gemini 4 Argon' }, { modelId: 'neon', label: 'Gemini 4 Neon' }] }],
    },
  ],
};
const started = () => mmRun(view({
  phase: 'running', startedAt: Date.now() - 5_000,
  threads: [
    sol({ childNodeId: 'mm-c1', steps: [{ kind: 'answer', round: 0, status: 'running', startedAt: Date.now() - 5_000, now: 'Running rg -n extraction', excerpt: LIVE_TAIL }, { kind: 'review', round: 1, status: 'pending' }] }),
    argon({ childNodeId: 'mm-c2', steps: [{ kind: 'answer', round: 0, status: 'queued' }, { kind: 'review', round: 1, status: 'pending' }] }),
  ],
}), 2);
const awaitingApproval = () => mmRun(view({
  phase: 'running', startedAt: Date.now() - 9_000,
  threads: [
    sol({ childNodeId: 'mm-c1', steps: [{ kind: 'answer', round: 0, status: 'waiting', startedAt: Date.now() - 9_000 }, { kind: 'review', round: 1, status: 'pending' }] }),
    argon({ childNodeId: 'mm-c2', steps: [{ kind: 'answer', round: 0, status: 'completed', startedAt: Date.now() - 9_000, endedAt: Date.now() - 2_000, summary: 'Batch when idle: dedupe across turns.' }, { kind: 'review', round: 1, status: 'pending' }] }),
  ],
}), 3, {
  approvals: [{
    id: 't1:mm-x-t1-g0-s0-a1:7', nodeId: 't1@0', title: 'Approve Bash?', detail: 'rg -n "extraction" backend/src/services',
    options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' }],
    requestedAt: Date.now(),
  }],
});

/** Both branches answered and reviewed, and the synthesis was written. */
const completed = () => mmRun(view({
  phase: 'completed', startedAt: Date.now() - 60_000,
  threads: [
    sol({ childNodeId: 'mm-c1', steps: [
      { kind: 'answer', round: 0, status: 'completed', startedAt: Date.now() - 60_000, endedAt: Date.now() - 40_000, summary: 'Per turn: a cursor per turn keeps recovery simple.' },
      { kind: 'review', round: 1, status: 'completed', startedAt: Date.now() - 30_000, endedAt: Date.now() - 20_000, summary: 'Still per turn, with the writes batched.' },
    ] }),
    argon({ childNodeId: 'mm-c2', steps: [
      { kind: 'answer', round: 0, status: 'completed', startedAt: Date.now() - 60_000, endedAt: Date.now() - 45_000, summary: 'Batch when idle: dedupe across turns.' },
      { kind: 'review', round: 1, status: 'completed', startedAt: Date.now() - 30_000, endedAt: Date.now() - 25_000, summary: 'Idle batching, with a five minute ceiling.' },
    ] }),
  ],
  synthesis: { status: 'completed', messageId: 'mm-answer' },
}), 6, { status: 'completed', actions: [], endedAt: Date.now() - 10_000 });

/** A Run in the workspace's runs feed (GET /runs/subscribe). */
function runSummary(id: string, patch: Partial<RunSummaryV1>): RunSummaryV1 {
  return {
    version: 1, id, workspaceId: 'mm-ws', executor: 'thread', skin: 'task', rootRunId: RUN_ID, parentRunId: RUN_ID, nodeId: null,
    caller: { nodeId: 'mm-caller', turnId: null, messageId: null, toolCallId: null }, title: null, runtime: 'codex',
    status: 'completed', waitingReason: null, activeAttemptId: null, revision: 1, latestEventSeq: -1,
    createdAt: 1, startedAt: 1, updatedAt: 1, endedAt: 2, ...patch,
  };
}

const node = (id: string, title: string, patch: Record<string, unknown> = {}) => ({
  id, workspace_id: 'mm-ws', tree_id: 'mm-tree', kind: 'chat', title, runtime_id: 'claude', status: 'idle', created_at: 1, ...patch,
});

const workspace = {
  workspace: { id: 'mm-ws', name: 'Multi-model', active_tree_id: 'mm-tree', created_at: 1 },
  trees: [{ id: 'mm-tree', workspace_id: 'mm-ws', root_node_id: 'mm-caller', name: 'Memory extraction timing', created_at: 1, last_active_at: 1 }],
  nodes: [
    node('mm-caller', 'Memory extraction timing'),
    node('mm-c1', 'Codex · GPT-6.1 Sol', { runtime_id: 'codex', parent_node_id: 'mm-caller', spawned_by_agent: 1, multi_model_run_id: RUN_ID, created_at: 2 }),
    node('mm-c2', 'Pi · Gemini 4 Argon', { runtime_id: 'pi', parent_node_id: 'mm-caller', spawned_by_agent: 1, multi_model_run_id: RUN_ID, fresh_context: 1, created_at: 3 }),
  ],
  edges: [
    { id: 'branch-mm-caller-mm-c1', source_node_id: 'mm-caller', target_node_id: 'mm-c1', kind: 'branch', created_at: 2 },
    { id: 'branch-mm-caller-mm-c2', source_node_id: 'mm-caller', target_node_id: 'mm-c2', kind: 'branch', created_at: 3 },
  ],
  contexts: [],
  messages: [
    { id: 'mm-ask', node_id: 'mm-caller', role: 'user', seq: 1, content: 'Per turn or idle batch? Also ask Codex and Gemini.' },
    {
      id: 'mm-answer', node_id: 'mm-caller', role: 'assistant', seq: 2, content: 'Here is a plan: two models answer, review once, then I write the synthesis.',
      tool_calls: JSON.stringify([{
        id: 'toolu_mm', title: 'mcp____michi_internal____propose_multi_model_plan', status: 'completed', kind: 'tool',
        inputJson: JSON.stringify({ title: 'Memory extraction timing' }),
        output: JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(proposal) }] }),
      }]),
      blocks: JSON.stringify([
        { id: 'b0', kind: 'tool', toolCallId: 'toolu_mm', section: 'answer', rawOffset: 0 },
        { id: 'b1', kind: 'answer', rawText: 'Here is a plan: two models answer, review once, then I write the synthesis.' },
      ]),
    },
    { id: 'mm-c1-q', node_id: 'mm-c1', role: 'user', seq: 1, content: 'Assess reliability and crash recovery.' },
    { id: 'mm-c2-q', node_id: 'mm-c2', role: 'user', seq: 1, content: 'Per turn or idle batch? List the trade-offs.' },
  ],
};

/** The run's endpoints over one mutable run; records what the card posts. `runs` is the workspace's runs feed. */
async function openChat(page: Page, opts: { runs?: RunSummaryV1[] } = {}) {
  let current = proposed();
  const posts: string[] = [];
  const answers: Array<{ approvalId: string; optionId: string }> = [];
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const custom = async (route: Route): Promise<boolean> => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^.*\/api/, '');
    const method = route.request().method();
    if (method === 'GET' && path === '/workflow-runs/subscribe') {
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
        body: `event: workflow_run\ndata: ${JSON.stringify({ version: 1, event: 'workflow_run', run: current, emittedAt: Date.now() })}\n\n`,
      });
      return true;
    }
    if (method === 'GET' && path === `/workflow-runs/${RUN_ID}`) { await route.fulfill({ json: { run: current } }); return true; }
    if (path === '/workflow-runs') { await route.fulfill({ json: { runs: [current] } }); return true; }
    if (method === 'POST' && path === `/multi-model-runs/${RUN_ID}/start`) {
      posts.push('start');
      current = started();
      await route.fulfill({ json: { run: current } });
      return true;
    }
    const answer = method === 'POST' ? path.match(new RegExp(`^/workflow-runs/${RUN_ID}/approvals/([^/]+)$`)) : null;
    if (answer) {
      const { optionId } = route.request().postDataJSON() as { optionId: string };
      answers.push({ approvalId: decodeURIComponent(answer[1]), optionId });
      current = { ...started(), revision: current.revision + 1 };
      await route.fulfill({ json: { run: current } });
      return true;
    }
    if (method === 'GET' && path === '/multi-model/ready-models') { await route.fulfill({ json: READY_MODELS }); return true; }
    const edit = path === `/multi-model-runs/${RUN_ID}/plan` ? 'plan' : path.match(new RegExp(`^/multi-model-runs/${RUN_ID}/threads/([^/]+)/replace$`))?.[1];
    if ((method === 'PATCH' || method === 'POST') && edit) {
      posts.push(`${edit === 'plan' ? 'plan' : `replace ${edit}`} ${route.request().postData()}`);
      await route.fulfill({ json: { run: current } });
      return true;
    }
    if (path === '/agent-runs') { await route.fulfill({ json: { runs: [] } }); return true; }
    if (path === '/agent-runs/subscribe') { await route.fulfill({ contentType: 'text/event-stream', body: ': keepalive\n\n' }); return true; }
    return false;
  };
  await installMockApi(page, { workspaces: [workspace], custom, runs: opts.runs, prefs: { workflowsNeedApproval: true } });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false })));
  await page.goto('/');
  await openThreadFromSidebar(page, 'Memory extraction timing');
  const message = page.locator('[data-msg-id="mm-answer"]');
  await expect(message).toBeVisible();
  return { message, posts, answers, errors, push: (run: WorkflowRunDtoV1) => { current = run; } };
}

/** The end of a branch's seat: the controls and Runs beside its button. */
const footOf = (card: Locator, key: string) => card.locator(`[data-testid="mm-seat-foot"][data-key="${key}"]`);

/** A click opens the seat where it is, not the drawer; the last link in it opens the drawer on its step. */
async function openInDrawer(page: Page, card: Locator, key: string): Promise<void> {
  const seat = card.locator(`button.seat[data-key="${key}"]`);
  await seat.click();
  await expect(seat).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('dialog', { name: 'Background work' })).toHaveCount(0);
  await card.getByRole('button', { name: 'View details' }).click();
}

test('the plan card starts the run and turns into progress; a branch approval is answered on its seat', async ({ page }, info) => {
  const { message, posts, answers, errors, push } = await openChat(page);
  const card = message.getByTestId('multi-model-card');
  await expect(card).toHaveAttribute('data-phase', 'proposed');
  await expect(card).toHaveAttribute('aria-label', 'Multi-model plan Memory extraction timing, needs you');
  // The whole card waits: no dot before its title.
  await expect(card.locator('.seat-ground__head svg')).toHaveCount(0);
  await expect(card.getByTestId('mm-plan-row')).toHaveCount(2);
  await expect(card.getByRole('button', { name: 'Fresh' })).toHaveAttribute('title', 'Fresh: only the prompt the agent wrote');
  // A plan waiting for Start is not background work: no badge, no top bar count.
  await expect(page.getByTestId('pane-background-work-badge')).toHaveCount(0);
  await expect(page.getByTestId('topbar-background-work')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('plan-card.png'), animations: 'disabled' });

  await card.getByRole('button', { name: 'Start 2 branches' }).click();
  await expect.poll(() => posts).toEqual(['start']);
  // The answered run morphs the card in place.
  await expect(card).toHaveAttribute('data-phase', 'running');
  await expect(card.getByTestId('mm-chip')).toContainText('Running');
  // The start time is in the footer, not a line above the card.
  await expect(message.getByTestId('mm-started')).toHaveCount(0);
  await expect(card.getByTestId('mm-start-time')).toBeVisible();
  await expect(card.getByTestId('mm-row').first()).toContainText('Running rg -n extraction');

  // A pushed frame: Codex waits on an approval; Pi answered.
  push(awaitingApproval());
  const approval = card.getByRole('group', { name: 'Approval needed: Approve Bash?' });
  await expect(approval).toBeVisible({ timeout: 10_000 });
  await expect(approval).toContainText('Run');
  await expect(card.getByTestId('mm-row').nth(1)).toContainText('Batch when idle: dedupe across turns.');
  // The pane's badge turns amber while the approval waits.
  const badge = page.getByTestId('pane-background-work-badge');
  await expect(badge).toHaveAttribute('data-state', 'waiting');
  await expect(badge).toContainText('1 · Needs you');
  await page.screenshot({ path: info.outputPath('progress-card.png'), animations: 'disabled' });
  await approvalArmed(page);
  await approval.getByRole('button', { name: 'Allow once' }).click();
  await expect.poll(() => answers).toEqual([{ approvalId: 't1:mm-x-t1-g0-s0-a1:7', optionId: 'allow_once' }]);
  await expect(approval).toHaveCount(0);
  await expect(badge).toHaveAttribute('data-state', 'running');
  expect(errors).toEqual([]);
});

test.describe('the ready-models picker', () => {
  // Short enough that the chat scrolls under the card.
  test.use({ viewport: { width: 1280, height: 560 } });

  test('hangs under its seat in a portal, follows the chat as it scrolls, and picks without opening anything', async ({ page }, info) => {
    const { message, posts, errors } = await openChat(page);
    const card = message.getByTestId('multi-model-card');
    const row = card.getByTestId('mm-plan-row').first();
    // The seat itself is the toggle; its other controls stand in the end of its tile.
    const toggle = card.getByRole('button', { name: 'Replace Codex · GPT-6.1 Sol' });
    const end = footOf(card, 't1');
    await toggle.click();
    const picker = page.getByRole('dialog', { name: 'Replace Codex · GPT-6.1 Sol · ready models only' });
    await expect(picker).toBeVisible();
    expect(await picker.evaluate((el) => [el.parentElement === document.body, el.classList.contains('michi-menu'), el.getAttribute('data-escape-layer')])).toEqual([true, true, 'over']);
    await expect(picker.getByRole('button', { name: /GPT-6\.1 Sol/ })).toBeFocused();
    await expect(picker.getByRole('button', { name: /GPT-6\.1 Sol/ })).toContainText('Current');
    await expect(picker.getByRole('button', { name: /Gemini 4 Argon/ })).toBeDisabled();
    await page.screenshot({ path: info.outputPath('replace-picker.png'), animations: 'disabled' });

    // Under its tile (or over it, where the window runs out below), its left edge on the tile's.
    const attached = async () => {
      const [rowBox, endBox, box] = await Promise.all([row.boundingBox(), end.boundingBox(), picker.boundingBox()]);
      if (!rowBox || !endBox || !box) return null;
      const below = Math.abs(box.y - (endBox.y + endBox.height + 4)) < 1.5;
      const above = Math.abs(box.y + box.height - (rowBox.y - 4)) < 1.5;
      return (below || above) && Math.abs(box.x - rowBox.x) < 1.5 ? rowBox.y : null;
    };
    await expect.poll(attached).not.toBeNull();
    const rowAt = await attached();
    // The chat scrolls under it: it goes with its row.
    const moved = await page.locator('.terminal-pane[data-node-id="mm-caller"] .terminal-pane__transcript').evaluate((el) => {
      const from = el.scrollTop;
      el.scrollTop = from > 0 ? from - 40 : from + 40;
      return el.scrollTop !== from;
    });
    expect(moved).toBe(true);
    await expect.poll(async () => { const at = await attached(); return at !== null && at !== rowAt; }).toBe(true);

    // A press inside it is its own: the card and the chat under it see nothing.
    await picker.getByText('Pi', { exact: true }).click();
    await expect(picker).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
    await expect(toggle).toBeFocused();
    await expect(page.getByRole('dialog', { name: 'Background work' })).toHaveCount(0);

    await toggle.click();
    await picker.getByRole('button', { name: /GPT-6 Astra/ }).click();
    await expect(picker).toBeHidden();
    await expect.poll(() => posts).toEqual([`plan ${JSON.stringify({ op: 'replace', key: 't1', pick: { runtimeId: 'codex', providerId: null, modelId: 'astra' } })}`]);
    expect(errors).toEqual([]);
  });

  test('in the Background work drawer it floats over the card it would be clipped in; Escape closes it, then the drawer', async ({ page }, info) => {
    const { message, posts, errors, push } = await openChat(page);
    push(failedRow());
    const card = message.getByTestId('multi-model-card');
    await expect(card).toHaveAttribute('data-phase', 'running', { timeout: 10_000 });
    await openInDrawer(page, card, 't2');
    const drawer = page.getByRole('dialog', { name: 'Background work' });
    await expect(drawer).toBeVisible();
    const failed = drawer.getByTestId('multi-model-failed');
    await failed.getByRole('button', { name: 'Replace model' }).click();
    const picker = page.getByRole('dialog', { name: 'Replace Codex · GPT-6.1 Sol · ready models only' });
    await expect(picker).toBeVisible();
    // Outside the drawer, so neither the card nor the drawer's scroller clips it.
    expect(await picker.evaluate((el) => !el.closest('[role="dialog"][aria-label="Background work"]'))).toBe(true);
    const option = picker.getByRole('button', { name: /Gemini 4 Neon/ });
    await expect(option).toBeVisible();
    await page.screenshot({ path: info.outputPath('drawer-replace-picker.png'), animations: 'disabled' });
    expect(await option.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    })).toBe(true);
    await picker.getByText('Google', { exact: true }).click();
    await expect(picker).toBeVisible();
    await expect(drawer).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
    await expect(drawer).toBeVisible();
    await expect(failed.getByRole('button', { name: 'Replace model' })).toBeFocused();
    await failed.getByRole('button', { name: 'Replace model' }).click();
    await option.click();
    await expect(picker).toBeHidden();
    await expect(drawer).toBeVisible();
    await expect.poll(() => posts).toEqual([`replace t1 ${JSON.stringify({ pick: { runtimeId: 'pi', providerId: 'google', modelId: 'neon' } })}`]);
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    expect(errors).toEqual([]);
  });
});

test('an opened seat leads to the Background work drawer, and Side by side opens the branches next to the chat', async ({ page }) => {
  const { message, errors, push } = await openChat(page);
  push(started());
  const card = message.getByTestId('multi-model-card');
  await expect(card).toHaveAttribute('data-phase', 'running', { timeout: 10_000 });

  await openInDrawer(page, card, 't1');
  const drawer = page.getByRole('dialog', { name: 'Background work' });
  await expect(drawer).toBeVisible();
  // The drawer opens inside the run, with that branch's row expanded.
  const drawerCard = drawer.getByTestId('background-work-multi');
  await expect(drawerCard).toHaveCount(1);
  await expect(drawerCard.locator('[data-testid="multi-model-row"][data-thread-key="t1"][data-step="0"] > button')).toHaveAttribute('aria-expanded', 'true');
  await expect(drawerCard.locator('[data-testid="multi-model-row"][data-thread-key="t2"][data-step="0"] > button')).toHaveAttribute('aria-expanded', 'false');
  // The live tail renders its Markdown in a short box that keeps the newest lines, fading out at the top.
  const excerpt = drawerCard.getByTestId('multi-model-excerpt');
  await expect(excerpt.getByRole('heading', { name: 'Where the turns go' })).toHaveCount(1);
  await expect(excerpt).not.toContainText('####');
  await expect(excerpt.locator('strong').first()).toHaveText('Step 1');
  const body = excerpt.getByTestId('multi-model-excerpt-body');
  await expect(body).toHaveAttribute('data-clipped', 'true');
  const [box, newest] = await Promise.all([body.boundingBox(), excerpt.getByText('Newest line so far').boundingBox()]);
  expect(box!.height).toBeLessThanOrEqual(168);
  expect(newest!.y + newest!.height).toBeLessThanOrEqual(box!.y + box!.height + 1);
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();

  await card.getByRole('button', { name: 'Side by side' }).click();
  const panes = page.locator('.terminal-pane[data-node-id]');
  await expect(panes).toHaveCount(3);
  expect(await panes.evaluateAll((els) => els.map((el) => el.getAttribute('data-node-id')))).toEqual(['mm-caller', 'mm-c1', 'mm-c2']);
  const c2Banner = page.locator('.terminal-pane[data-node-id="mm-c2"]').getByTestId('pane-spawn-banner');
  await expect(c2Banner).toHaveText('multi-model branch · fresh context, prompt onlyOpen plan');
  await expect(page.locator('.terminal-pane[data-node-id="mm-c1"]').getByTestId('pane-spawn-banner')).toHaveText('multi-model branch · inherits Memory extraction timingOpen plan');

  // A branch leads back to its plan: the caller's drawer opens on that branch's row.
  await c2Banner.getByRole('button', { name: 'Open plan' }).click();
  await expect(drawer).toBeVisible();
  await expect(drawerCard.locator('[data-testid="multi-model-row"][data-thread-key="t2"][data-step="0"] > button')).toHaveAttribute('aria-expanded', 'true');
  expect(errors).toEqual([]);
});

test('a step number keeps its 15px circle, and a two-digit number widens the mark around the line to the next step', async ({ page }) => {
  const { message, errors, push } = await openChat(page);
  push(started());
  const card = message.getByTestId('multi-model-card');
  await expect(card).toHaveAttribute('data-phase', 'running', { timeout: 10_000 });
  await openInDrawer(page, card, 't1');
  const drawer = page.getByRole('dialog', { name: 'Background work' });
  const numbered = drawer.getByTestId('multi-model-step-mark').filter({ hasText: /^\d$/ }).first();
  await expect(numbered).toBeVisible();
  // Followed by a name of its own: its number changes below.
  await numbered.evaluate((el) => el.setAttribute('data-measured', ''));
  const mark = drawer.locator('[data-measured]');
  const measure = () => mark.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(el);
    const digits = range.getBoundingClientRect();
    const line = el.parentElement!.querySelector(':scope > span[aria-hidden]:not([data-testid])')!.getBoundingClientRect();
    return {
      width: box.width, height: box.height, centre: box.left + box.width / 2, line: line.left + line.width / 2,
      // Room between the digits and the mark's edge, its 1px border included.
      left: digits.left - box.left, right: box.right - digits.right,
    };
  });
  // The drawer has finished opening once the mark holds its size.
  await expect.poll(async () => (await measure()).width).toBe(15);
  const one = await measure();
  expect(one.height).toBe(15);
  expect(Math.abs(one.centre - one.line)).toBeLessThanOrEqual(0.5);

  // No plan has ten steps (two review rounds at most), so the number is put in by hand.
  await mark.evaluate((el) => { el.textContent = '12'; });
  const two = await measure();
  expect(two.height).toBe(15);
  expect(two.width).toBeGreaterThan(15);
  expect(Math.min(two.left, two.right)).toBeGreaterThanOrEqual(2.5);
  expect(Math.abs(two.centre - two.line)).toBeLessThanOrEqual(0.5);
  expect(errors).toEqual([]);
});

test('once every branch has ended, the answers sit side by side, a branch\'s spawned Run at the end of its seat', async ({ page }, info) => {
  const branch = runSummary('mm-branch-1', { nodeId: 'mm-c1' });
  const title = 'Check the cursor writes';
  const { message, errors, push } = await openChat(page, {
    runs: [branch, runSummary('ar_cursor', { executor: 'headless', parentRunId: branch.id, title })],
  });
  push(completed());
  const card = message.getByTestId('multi-model-card');
  await expect(card).toHaveAttribute('data-phase', 'completed', { timeout: 10_000 });
  // A seat per branch, side by side, each on its last step.
  const columns = card.getByTestId('mm-col');
  await expect(columns).toHaveCount(2);
  await expect(card.getByTestId('mm-row')).toHaveCount(0);
  await expect(columns.nth(1)).toContainText('Idle batching, with a five minute ceiling.');
  const tops = await columns.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
  // Codex's branch keeps the Run it spawned, in its own tile.
  const column = footOf(card, 't1');
  const child = column.getByTestId('background-run-child');
  await expect(child).toHaveText(`${title}Done`);
  const [columnBox, childBox] = await Promise.all([column.boundingBox(), child.boundingBox()]);
  expect(childBox!.x).toBeGreaterThanOrEqual(columnBox!.x);
  expect(childBox!.x + childBox!.width).toBeLessThanOrEqual(columnBox!.x + columnBox!.width + 0.5);
  await expect(footOf(card, 't2').getByTestId('background-run-child')).toHaveCount(0);
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('completed-columns.png'), animations: 'disabled' });
  // A click on the Run's row is its own: neither the drawer nor the seat opens.
  // The seat opens to both its texts, and from there the drawer on its latest step.
  await child.click();
  await expect(page.getByRole('dialog', { name: 'Background work' })).toHaveCount(0);
  await expect(columns.first()).toHaveAttribute('aria-expanded', 'false');
  const beside = await columns.nth(1).boundingBox();
  await openInDrawer(page, card, 't1');
  await expect(card).toContainText('Per turn: a cursor per turn keeps recovery simple.');
  await expect(card).toContainText('Still per turn, with the writes batched.');
  // The seat beside it keeps its place.
  const after = await columns.nth(1).boundingBox();
  expect([Math.round(after!.x), Math.round(after!.width)]).toEqual([Math.round(beside!.x), Math.round(beside!.width)]);
  const drawer = page.getByRole('dialog', { name: 'Background work' });
  await expect(drawer).toBeVisible();
  await expect(drawer.locator('[data-testid="multi-model-row"][data-thread-key="t1"][data-step="1"] > button')).toHaveAttribute('aria-expanded', 'true');
  expect(errors).toEqual([]);
});

test.describe('phone', () => {
  test.use({ viewport: { width: 400, height: 800 }, hasTouch: true, isMobile: true });

  test('a plan seat, its context tag and its Remove each take a finger, and Side by side shows the first branch', async ({ page }, info) => {
    const { message, errors, push } = await openChat(page);
    const card = message.getByTestId('multi-model-card');
    const seat = card.locator('button.seat[data-key="t2"]');
    const tag = footOf(card, 't2').getByRole('button', { name: 'Fresh' });
    const remove = footOf(card, 't2').getByRole('button', { name: /^Remove/ });
    // Each is at least 40px tall, shown without a hover, and takes a press from its top edge to its bottom one.
    for (const control of [seat, tag, remove]) {
      await control.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      expect(await control.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const hit = (y: number) => el.contains(document.elementFromPoint(x, y));
        return [rect.height >= 40, getComputedStyle(el).opacity, hit(rect.top + 3), hit(rect.bottom - 3)];
      })).toEqual([true, '1', true, true]);
    }
    // The model on the seat; its tag and Remove on one line under it.
    const [who, tagBox, removeBox] = await Promise.all([seat.locator('.seat__name'), tag, remove].map((part) => part.boundingBox()));
    expect(tagBox!.y).toBeGreaterThanOrEqual(who!.y + who!.height - 1);
    expect(Math.abs((removeBox!.y + removeBox!.height / 2) - (tagBox!.y + tagBox!.height / 2))).toBeLessThanOrEqual(4);
    push(started());
    await expect(card).toHaveAttribute('data-phase', 'running', { timeout: 10_000 });
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('phone-progress-card.png'), animations: 'disabled' });
    await card.getByRole('button', { name: 'Side by side' }).click();
    await expect(page.locator('.mobile-pane-title')).toHaveText('Codex · GPT-6.1 Sol');
    expect(errors).toEqual([]);
  });

  test('the drawer fills the screen, and its Side by side closes it on the first branch', async ({ page }) => {
    const { message, errors, push } = await openChat(page);
    const card = message.getByTestId('multi-model-card');
    push(started());
    await expect(card).toHaveAttribute('data-phase', 'running', { timeout: 10_000 });
    await openInDrawer(page, card, 't1');
    const drawer = page.getByRole('dialog', { name: 'Background work' });
    await expect(drawer).toBeVisible();
    const box = await drawer.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(398);
    expect(box?.height).toBeGreaterThanOrEqual(790);
    await drawer.getByRole('button', { name: 'Side by side' }).click();
    await expect(drawer).toBeHidden();
    await expect(page.locator('.mobile-pane-title')).toHaveText('Codex · GPT-6.1 Sol');
    await expect(page.locator('.terminal-pane[data-node-id="mm-c1"]')).toBeVisible();
    expect(errors).toEqual([]);
  });
});
