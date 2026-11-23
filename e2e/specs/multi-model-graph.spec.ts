import { test, expect, type Page, type Route } from '@playwright/test';
import type {
  MultiModelGraphLaneView,
  MultiModelGraphStepView,
  MultiModelGraphView,
  WorkflowNodeDto,
  WorkflowRunDtoV1,
} from '../../shared/src';
import { installMockApi, sseBody, type SseEvent } from '../fixtures/mockApi';
import { CONVERSATION_COMPOSER, openThreadFromSidebar } from '../fixtures/shell';

/**
 * A workflow plan (plan v2) in the chat that proposed it, browser-side: the
 * agent's propose call renders the plan card from its result; asked for a
 * change, the agent proposes again, the plan is revised in place, and the
 * earlier reply's card folds to one line. On the progress card an approval
 * is answered and a step skipped, and a step's drawer opens its lane's
 * branch. A completed run is saved as a preset from the card its draft
 * brings. The Timeline opens from the progress card, and a workflow pane
 * shows the run as its timeline and progress. The backend is mocked:
 * workflow-run frames come from the subscribe stream, which sends the run
 * whenever it changed.
 */

const RUN_ID = 'wfr_graph';
const TITLE = 'Payments retry design';
const PROPOSE = 'mcp____michi_internal____propose_multi_model_plan';

const lane = (key: string, label: string, runtimeId: string, runtimeLabel: string, modelLabel: string, patch: Partial<MultiModelGraphLaneView> = {}): MultiModelGraphLaneView => ({
  key, label, runtimeId, providerId: null, modelId: null, effort: null, runtimeLabel, modelLabel, context: 'fresh', access: 'read-only', childNodeId: null, ...patch,
});

const step = (id: string, laneKey: string, wave: number, patch: Partial<MultiModelGraphStepView> = {}): MultiModelGraphStepView => ({
  id, lane: laneKey, status: 'pending', wave, access: 'read-only', context: 'fresh', inputs: [], minInputs: 0, promptPreview: '', segments: [], ...patch,
});

const author = (patch: Partial<MultiModelGraphLaneView> = {}) => lane('author', 'Author', 'claude', 'Claude Code', 'Opus 5.5', { access: 'write', context: 'fork', ...patch });
const reviewerA = (patch: Partial<MultiModelGraphLaneView> = {}) => lane('ra', 'Reviewer A', 'codex', 'Codex', 'GPT-6.1 Sol', patch);
const reviewerB = (patch: Partial<MultiModelGraphLaneView> = {}) => lane('rb', 'Reviewer B', 'pi', 'Pi', 'Gemini 4 Argon', patch);

const draft = (patch: Partial<MultiModelGraphStepView> = {}) => step('draft', 'author', 1, { access: 'write', context: 'fork', promptPreview: 'Draft the retry design.', ...patch });
const review = (id: string, laneKey: string, patch: Partial<MultiModelGraphStepView> = {}) => step(id, laneKey, 2, {
  inputs: ['draft'], minInputs: 1, promptPreview: 'Review the draft for retry storms.', ...patch,
});

function view(patch: Partial<MultiModelGraphView> = {}): MultiModelGraphView {
  return {
    version: 2, phase: 'proposed', title: TITLE, taskPreview: 'Draft the retry design, then have it reviewed.', planRevision: 1,
    callerNodeId: 'g-caller', callerMessageId: 'g-answer', autonomyChoices: ['ask', 'approve'], budget: { limitTokens: null, usedTokens: 0 },
    lanes: [author(), reviewerA()], steps: [draft(), review('review-a', 'ra')], finish: { kind: 'synthesize', from: ['draft', 'review-a'], status: 'pending' },
    ...patch,
  };
}

function graphRun(graph: MultiModelGraphView, revision: number, patch: Partial<WorkflowRunDtoV1> = {}): WorkflowRunDtoV1 {
  return {
    version: 1, id: RUN_ID, runtime: 'michi', nativeId: 'mm_graph', workspaceId: 'g-ws', nodeId: 'g-caller', parentToolCallId: null,
    name: graph.title, description: graph.taskPreview, status: graph.phase === 'proposed' ? 'paused' : 'running',
    nodes: [], log: [], actions: ['stop'], startedAt: Date.now() - 60_000, updatedAt: Date.now(), revision, multiModelGraph: graph, ...patch,
  };
}

/** A step's workflow node: what changes while it runs. */
const stepNode = (id: string, status: WorkflowNodeDto['status'], patch: Partial<WorkflowNodeDto> = {}): WorkflowNodeDto => ({
  id, kind: 'agent', title: id, status, ...patch,
});

/** The propose call's result, as the tool returns it: the JSON, then the plan in prose. */
const proposeOutput = (revision: number) => JSON.stringify({ content: [
  { type: 'text', text: JSON.stringify({ status: 'proposed', runId: RUN_ID, nativeId: 'mm_graph', shape: 'graph', revision, lanes: [], steps: [], finish: {} }) },
  { type: 'text', text: `Plan revision ${revision}: Author drafts, the reviewers read the draft.` },
] });

const node = (id: string, title: string, patch: Record<string, unknown> = {}) => ({
  id, workspace_id: 'g-ws', tree_id: 'g-tree', kind: 'chat', title, runtime_id: 'mock', status: 'idle', created_at: 1, ...patch,
});
const branch = (id: string, title: string, runtimeId: string, createdAt: number) => node(id, title, {
  runtime_id: runtimeId, parent_node_id: 'g-caller', spawned_by_agent: 1, multi_model_run_id: RUN_ID, created_at: createdAt,
});
const BRANCHES = [branch('g-c1', 'Author · Opus 5.5', 'claude', 2), branch('g-c2', 'Reviewer A · GPT-6.1 Sol', 'codex', 3), branch('g-c3', 'Reviewer B · Gemini 4 Argon', 'pi', 4)];

function workspace(branches: ReturnType<typeof branch>[]) {
  return {
    workspace: { id: 'g-ws', name: 'Workflows', active_tree_id: 'g-tree', created_at: 1 },
    trees: [{ id: 'g-tree', workspace_id: 'g-ws', root_node_id: 'g-caller', name: TITLE, created_at: 1, last_active_at: 1 }],
    nodes: [node('g-caller', TITLE, { acp_session_id: 'g-caller' }), ...branches],
    edges: branches.map((child) => ({ id: `branch-g-caller-${child.id}`, source_node_id: 'g-caller', target_node_id: child.id, kind: 'branch', created_at: child.created_at })),
    contexts: [],
    messages: [
      { id: 'g-ask', node_id: 'g-caller', role: 'user', seq: 1, content: 'Draft the retry design, then have Codex review it.' },
      {
        id: 'g-answer', node_id: 'g-caller', role: 'assistant', seq: 2, content: 'Here is the plan: Author drafts, Reviewer A reviews.',
        tool_calls: JSON.stringify([{ id: 'toolu_g1', title: PROPOSE, status: 'completed', kind: 'tool', inputJson: '{}', output: proposeOutput(1) }]),
        blocks: JSON.stringify([
          { id: 'b0', kind: 'tool', toolCallId: 'toolu_g1', section: 'answer', rawOffset: 0 },
          { id: 'b1', kind: 'answer', rawText: 'Here is the plan: Author drafts, Reviewer A reviews.' },
        ]),
      },
    ],
  };
}

/**
 * The workspace's run feed. route.fulfill sends a whole body, so each
 * connection waits until the run changed since the last frame sent, sends
 * it, and ends; the client reconnects for the next.
 */
function runFeed(initial: WorkflowRunDtoV1) {
  let run = initial;
  let sent = 0;
  let closed = false;
  let waiters: Array<() => void> = [];
  const wake = () => {
    const woken = waiters;
    waiters = [];
    for (const resolve of woken) resolve();
  };
  return {
    get run() { return run; },
    set(next: WorkflowRunDtoV1) { run = next; wake(); },
    close() { closed = true; wake(); },
    async handle(route: Route) {
      while (run.revision <= sent && !closed) await new Promise<void>((resolve) => waiters.push(resolve));
      if (closed) return;
      const frame = run;
      try {
        await route.fulfill({
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
          body: `event: workflow_run\ndata: ${JSON.stringify({ version: 1, event: 'workflow_run', run: frame, emittedAt: Date.now() })}\n\n`,
        });
        sent = frame.revision;
      } catch {
        // The page closed, or the client gave the request up.
      }
    },
  };
}

type Command = 'message' | 'start' | 'answer' | 'skip' | 'save';

/** The step drawer's pages of Reviewer A. */
const STEP_PARTS: Record<string, unknown> = {
  inputs: { part: 'inputs', entries: [{ stepId: 'draft', status: 'used', chars: 4_210, truncated: false }], total: 1, nextCursor: null },
  output: { part: 'output', text: 'The backoff caps at 30s; the jitter is missing.', totalBytes: 47, nextCursor: null, partial: true },
};

/**
 * The run's endpoints over one mutable run, which each command moves to its
 * `next`; records what the page sends.
 */
async function openChat(page: Page, run: WorkflowRunDtoV1, opts: {
  branches?: boolean;
  next: Partial<Record<Command, () => WorkflowRunDtoV1>>;
  /** The agent's reply to a message the user sends. */
  reply?: SseEvent[];
}) {
  const feed = runFeed(run);
  page.once('close', () => feed.close());
  const requests: Array<{ command: Command; path: string; body: unknown }> = [];
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const commandOf = (method: string, path: string): Command | null => {
    if (method !== 'POST') return null;
    if (/^\/chats\/[^/]+\/message$/.test(path)) return 'message';
    if (path === `/multi-model-runs/${RUN_ID}/start`) return 'start';
    if (path === `/multi-model-runs/${RUN_ID}/preset-draft/confirm`) return 'save';
    if (new RegExp(`^/multi-model-runs/${RUN_ID}/steps/[^/]+/skip$`).test(path)) return 'skip';
    return new RegExp(`^/workflow-runs/${RUN_ID}/approvals/[^/]+$`).test(path) ? 'answer' : null;
  };
  const custom = async (route: Route): Promise<boolean> => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^.*\/api/, '');
    const method = route.request().method();
    if (method === 'GET' && path === '/workflow-runs/subscribe') { await feed.handle(route); return true; }
    if (method === 'GET' && path === `/workflow-runs/${RUN_ID}`) { await route.fulfill({ json: { run: feed.run } }); return true; }
    if (path === '/workflow-runs') { await route.fulfill({ json: { runs: [feed.run] } }); return true; }
    const command = commandOf(method, path);
    const next = command ? opts.next[command] : undefined;
    if (command && next) {
      requests.push({ command, path, body: route.request().postDataJSON() });
      // A message's reply proposes again: the hub has the revision before the tool result reaches the reply.
      feed.set(next());
      await route.fulfill(command === 'message'
        ? { status: 200, contentType: 'text/event-stream', body: sseBody(opts.reply ?? []) }
        : { json: { run: feed.run } });
      return true;
    }
    const part = method === 'GET' && path === `/multi-model-runs/${RUN_ID}/steps/review-a` ? STEP_PARTS[url.searchParams.get('part') ?? ''] : undefined;
    if (part) { await route.fulfill({ json: part }); return true; }
    if (path === '/agent-runs') { await route.fulfill({ json: { runs: [] } }); return true; }
    if (path === '/agent-runs/subscribe') { await route.fulfill({ contentType: 'text/event-stream', body: ': keepalive\n\n' }); return true; }
    return false;
  };
  await installMockApi(page, { workspaces: [workspace(opts.branches ? BRANCHES : [])], custom });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false })));
  await page.goto('/');
  await openThreadFromSidebar(page, TITLE);
  const message = page.locator('[data-msg-id="g-answer"]');
  await expect(message).toBeVisible();
  return { message, requests, errors };
}

test('the agent revises the plan in place: the earlier reply folds to one line, and Start sends the revision its card shows', async ({ page }, info) => {
  const revised = view({
    planRevision: 2, lanes: [author(), reviewerA(), reviewerB()], steps: [draft(), review('review-a', 'ra'), review('review-b', 'rb')],
    finish: { kind: 'synthesize', from: ['draft', 'review-a', 'review-b'], status: 'pending' },
  });
  const started = () => view({ ...revised, phase: 'running', autonomy: 'ask', startedAt: Date.now(), steps: [draft({ status: 'running' }), ...revised.steps.slice(1)] });
  const { message, requests, errors } = await openChat(page, graphRun(view(), 1), {
    next: { message: () => graphRun(revised, 2), start: () => graphRun(started(), 3) },
    reply: [
      { event: 'tool_call', data: { toolCallId: 'toolu_g2', title: PROPOSE, status: 'in_progress', kind: 'tool', inputJson: '{}' } },
      { event: 'tool_call_update', data: { toolCallId: 'toolu_g2', title: PROPOSE, status: 'completed', kind: 'tool', output: proposeOutput(2) } },
      { event: 'chunk', data: { text: 'I added Reviewer B on Gemini.' } },
      { event: 'done', data: { stopReason: 'end_turn' } },
    ],
  });
  await expect(message.getByTestId('graph-plan-card')).toHaveAttribute('data-revision', '1');

  const composer = page.locator(CONVERSATION_COMPOSER).first();
  await composer.locator('[contenteditable="true"]').fill('Also have Gemini review the draft.');
  await composer.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect.poll(() => requests.map((entry) => entry.command)).toEqual(['message']);

  // One card, under the reply that proposed the revision; the earlier reply keeps one line.
  const reply = page.locator('[data-msg-id]').filter({ hasText: 'I added Reviewer B on Gemini.' });
  const card = reply.getByTestId('graph-plan-card');
  await expect(card).toHaveAttribute('data-revision', '2');
  await expect(card.locator('.gmeta')).toHaveText('3 lanes · 3 steps · version 2');
  await expect(message.getByTestId('multi-model-card-revised')).toContainText('Plan revised below (version 2)');
  await expect(message.getByTestId('graph-plan-card')).toHaveCount(0);
  await expect(page.getByTestId('graph-plan-card')).toHaveCount(1);
  await message.getByTestId('multi-model-card-revised').scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('revised-plan.png'), animations: 'disabled' });

  await card.getByRole('button', { name: 'Start' }).click();
  await expect.poll(() => requests.filter((entry) => entry.command === 'start').map((entry) => entry.body)).toEqual([{ expectedRevision: 2, autonomy: 'ask' }]);
  // The answered run turns the card into progress in place.
  await expect(reply.getByTestId('graph-progress-card')).toHaveAttribute('data-phase', 'running');
  await expect(reply.getByTestId('graph-plan-card')).toHaveCount(0);
  await expect(message.getByTestId('multi-model-card-revised')).toBeVisible();
  expect(errors).toEqual([]);
});

test('on the progress card an approval is answered and a step skipped, and a step\'s drawer opens its lane\'s branch', async ({ page }, info) => {
  const startedAt = Date.now() - 300_000;
  const lanes = [author({ childNodeId: 'g-c1' }), reviewerA({ childNodeId: 'g-c2' }), reviewerB({ childNodeId: 'g-c3' })];
  const finish = { kind: 'synthesize' as const, from: ['draft', 'review-a', 'review-b'], status: 'pending' as const };
  const running = (steps: MultiModelGraphStepView[]) => view({ phase: 'running', autonomy: 'ask', startedAt, lanes, steps, finish });
  const done = draft({ status: 'completed', startedAt, endedAt: startedAt + 120_000 });
  const approvalRoot = 'Reviewer A waits for your approval of gh pr view 482';
  const awaiting = graphRun(running([
    done,
    review('review-a', 'ra', { status: 'waiting', needsYouRank: 1, startedAt: startedAt + 120_000 }),
    review('review-b', 'rb', { status: 'running', needsYouRank: 2, startedAt: startedAt + 120_000 }),
  ]), 5, {
    nodes: [
      stepNode('draft', 'completed'),
      stepNode('review-a', 'running', { needsInput: true, blockedBy: { kind: 'approval', text: 'waits for your approval of gh pr view 482', refs: ['ap-ra'], root: approvalRoot } }),
      stepNode('review-b', 'running', {
        currentTool: 'rg -n backoff', blockedBy: { kind: 'stalled', text: 'has been running rg -n backoff for 9 min without output', refs: [], root: 'Reviewer B has been running rg -n backoff for 9 min without output' },
      }),
    ],
    approvals: [{
      id: 'ap-ra', nodeId: 'review-a', title: 'gh pr view 482', detail: 'gh pr view 482 --comments', requestedAt: Date.now() - 60_000,
      options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' }],
    }],
  });
  const answered = graphRun(running([
    done,
    review('review-a', 'ra', { status: 'running', startedAt: startedAt + 120_000 }),
    review('review-b', 'rb', { status: 'running', needsYouRank: 1, startedAt: startedAt + 120_000 }),
  ]), 6, { nodes: [stepNode('draft', 'completed'), stepNode('review-a', 'running', { currentTool: 'Read docs/retry.md' }), awaiting.nodes[2]] });
  const skipped = graphRun(running([
    done,
    review('review-a', 'ra', { status: 'running', startedAt: startedAt + 120_000 }),
    review('review-b', 'rb', { status: 'skipped', skippedByUser: true, startedAt: startedAt + 120_000, endedAt: Date.now() }),
  ]), 7, { nodes: [answered.nodes[0], answered.nodes[1], stepNode('review-b', 'skipped')] });
  const { message, requests, errors } = await openChat(page, awaiting, { branches: true, next: { answer: () => answered, skip: () => skipped } });

  const card = message.getByTestId('graph-progress-card');
  await expect(card).toHaveAttribute('data-phase', 'running');
  await expect(card.getByTestId('graph-live')).toHaveText(approvalRoot);
  await expect(card.getByTestId('graph-need')).toHaveCount(2);
  await page.screenshot({ path: info.outputPath('progress-card.png'), animations: 'disabled' });

  const approval = card.getByRole('group', { name: 'Approval needed: gh pr view 482' });
  await approval.getByRole('button', { name: 'Allow once' }).click();
  await expect.poll(() => requests.map((entry) => [entry.command, entry.path, entry.body])).toEqual([
    ['answer', `/workflow-runs/${RUN_ID}/approvals/ap-ra`, { optionId: 'allow_once' }],
  ]);
  await expect(approval).toHaveCount(0);
  await expect(card.getByTestId('graph-need')).toHaveCount(1);

  await card.locator('[data-testid="graph-need"][data-step="review-b"]').getByRole('button', { name: 'Skip this step' }).click();
  await expect.poll(() => requests.map((entry) => [entry.command, entry.path])).toEqual([
    ['answer', `/workflow-runs/${RUN_ID}/approvals/ap-ra`],
    ['skip', `/multi-model-runs/${RUN_ID}/steps/review-b/skip`],
  ]);
  await expect(card.locator('[data-testid="graph-chip"][data-step="review-b"]')).toHaveAttribute('data-tone', 'skip');
  await expect(card.getByTestId('graph-need')).toHaveCount(0);

  await card.getByRole('button', { name: 'Reviewer A, Running' }).click();
  const drawer = page.getByRole('dialog', { name: 'Reviewer A' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByTestId('graph-step-inputs')).toContainText('Used');
  await drawer.getByRole('tab', { name: 'Output' }).click();
  await expect(drawer).toContainText('The backoff caps at 30s; the jitter is missing.');
  await drawer.getByRole('button', { name: 'Open branch' }).click();
  await expect(drawer).toBeHidden();
  const panes = page.locator('.terminal-pane[data-node-id]');
  await expect(panes).toHaveCount(2);
  expect(await panes.evaluateAll((els) => els.map((el) => el.getAttribute('data-node-id')))).toEqual(['g-caller', 'g-c2']);
  expect(errors).toEqual([]);
});

test('a completed run is saved as a preset: Save as preset asks the agent, and the draft\'s card saves it', async ({ page }, info) => {
  const startedAt = Date.now() - 600_000;
  const completed = (patch: Partial<MultiModelGraphView> = {}) => view({
    phase: 'completed', autonomy: 'ask', startedAt,
    steps: [draft({ status: 'completed', startedAt, endedAt: startedAt + 120_000 }), review('review-a', 'ra', { status: 'completed', startedAt: startedAt + 120_000, endedAt: startedAt + 300_000 })],
    finish: { kind: 'synthesize', from: ['draft', 'review-a'], status: 'completed', endedAt: startedAt + 360_000 },
    ...patch,
  });
  const presetDraft = (status: 'proposed' | 'saved'): NonNullable<MultiModelGraphView['presetDraft']> => ({
    revision: 1, status, name: 'review-loop', title: 'Review loop', whenToUse: 'A design needs a draft and a review by another model',
    args: [{ name: 'task', hint: 'the design to draft', required: true }],
    slots: [{ key: 'reviewers', label: 'Reviewers', runtimeId: 'codex', runtimeLabel: 'Codex', modelLabel: 'GPT-6.1 Sol' }],
  });
  const ended = { status: 'completed' as const, actions: [] };
  const draftOutput = JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ status: 'preset_proposed', runId: RUN_ID, draftRevision: 1, next: 'End your turn.' }) }] });
  const { message, requests, errors } = await openChat(page, graphRun(completed(), 4, ended), {
    next: {
      message: () => graphRun(completed({ presetDraft: presetDraft('proposed') }), 5, ended),
      save: () => graphRun(completed({ presetDraft: presetDraft('saved') }), 6, ended),
    },
    reply: [
      { event: 'tool_call', data: { toolCallId: 'toolu_g3', title: PROPOSE, status: 'in_progress', kind: 'tool', inputJson: '{}' } },
      { event: 'tool_call_update', data: { toolCallId: 'toolu_g3', title: PROPOSE, status: 'completed', kind: 'tool', output: draftOutput } },
      { event: 'chunk', data: { text: 'Here is the preset; save it from its card.' } },
      { event: 'done', data: { stopReason: 'end_turn' } },
    ],
  });

  const progress = message.getByTestId('graph-progress-card');
  await expect(progress).toHaveAttribute('data-phase', 'completed');
  await progress.getByRole('button', { name: 'Save as preset' }).click();
  await expect.poll(() => requests.map((entry) => entry.command)).toEqual(['message']);
  expect(JSON.stringify(requests[0].body)).toContain(`presetDraft, from run ${RUN_ID}`);

  const reply = page.locator('[data-msg-id]').filter({ hasText: 'Here is the preset; save it from its card.' });
  const card = reply.getByTestId('preset-save-card');
  await expect(card).toHaveAttribute('data-state', 'proposed');
  await expect(card.locator('.gmeta')).toHaveText('/review-loop');
  await expect(card.getByTestId('preset-slot').locator('.who')).toHaveText('Reviewers · Codex · GPT-6.1 Sol');
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('preset-save-card.png'), animations: 'disabled' });

  await card.getByRole('button', { name: 'Confirm' }).click();
  await expect.poll(() => requests.filter((entry) => entry.command === 'save').map((entry) => [entry.path, entry.body]))
    .toEqual([[`/multi-model-runs/${RUN_ID}/preset-draft/confirm`, { draftRevision: 1 }]]);
  await expect(card).toHaveAttribute('data-state', 'saved');
  await expect(card).toContainText('Saved as /review-loop');
  expect(errors).toEqual([]);
});

test('the Timeline opens from the progress card, and the run\'s workflow pane is its timeline and progress', async ({ page }, info) => {
  const startedAt = Date.now() - 400_000;
  const at = (seconds: number) => startedAt + seconds * 1_000;
  const approvalRoot = 'Reviewer A waits for your approval of gh pr view 482';
  const graph = view({
    phase: 'running', autonomy: 'ask', startedAt,
    lanes: [author({ childNodeId: 'g-c1' }), reviewerA({ childNodeId: 'g-c2' }), reviewerB({ childNodeId: 'g-c3' })],
    steps: [
      draft({ status: 'completed', startedAt: at(0), endedAt: at(120), segments: [{ k: 'active', from: at(0), to: at(120) }] }),
      review('review-a', 'ra', { status: 'waiting', needsYouRank: 1, startedAt: at(120), segments: [{ k: 'active', from: at(120), to: at(200) }, { k: 'approval', from: at(200) }] }),
      review('review-b', 'rb', { status: 'running', startedAt: at(120), segments: [{ k: 'active', from: at(120) }] }),
    ],
    finish: { kind: 'synthesize', from: ['draft', 'review-a', 'review-b'], status: 'pending' },
  });
  const { message, errors } = await openChat(page, graphRun(graph, 5, {
    nodes: [stepNode('review-a', 'running', { needsInput: true, blockedBy: { kind: 'approval', text: 'waits for your approval of gh pr view 482', refs: ['ap-ra'], root: approvalRoot } })],
  }), { branches: true, next: {} });

  // The in-chat card opens the run's timeline as a drawer of its own.
  await message.getByTestId('graph-progress-card').getByRole('button', { name: 'Timeline' }).click();
  const drawer = page.getByRole('dialog', { name: 'Timeline' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByTestId('graph-timeline-lane')).toHaveCount(3);
  await expect(drawer.locator('[data-testid="graph-timeline-step"][data-step="review-a"]')).toHaveAttribute('aria-label', /^Reviewer A: running 1m 20s, waiting for your approval /);
  await expect(drawer.locator('[data-testid="graph-timeline-step"][data-step="review-a"] [data-kind="approval"]')).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('timeline-drawer.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();

  // A workflow pane the window kept for the run (restored on reload; no control opens one) is its timeline, then its progress card.
  await page.addInitScript((runId) => {
    const id = `pane:workflow-run:local:${runId}`;
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'g-ws::g-tree': ['g-caller', id] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'g-ws::g-tree': 'g-caller' }));
    sessionStorage.setItem('michi:panes:items:v1', JSON.stringify({ [id]: {
      id, kind: 'workflow-run', projectId: 'g-ws', treeId: null, title: 'Workflow', createdAt: 1, backendConnectionId: 'local', runId,
    } }));
  }, RUN_ID);
  await page.reload();
  await openThreadFromSidebar(page, TITLE);
  const pane = page.getByTestId('graph-run-pane');
  await expect(pane).toBeVisible();
  await expect(pane.getByTestId('graph-timeline-lane')).toHaveCount(3);
  await expect(pane.locator('[data-testid="graph-timeline-step"][data-step="review-a"] [data-kind="approval"]')).toHaveCount(1);
  await expect(pane.getByTestId('graph-progress-card').getByTestId('graph-live')).toHaveText(approvalRoot);
  // The pane shows the timeline itself: its card has no Timeline link.
  await expect(pane.getByRole('button', { name: 'Timeline' })).toHaveCount(0);
  await pane.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('workflow-pane.png'), animations: 'disabled' });
  expect(errors).toEqual([]);
});
