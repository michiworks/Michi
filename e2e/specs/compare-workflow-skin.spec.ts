import { test, expect, type Locator, type Page } from '@playwright/test';
import { AgentRunStatus, parseWorkflowRunDto, type RunSummaryV1, type WorkflowNodeDto, type WorkflowRunDtoV1, type WorkflowScriptRoleViewV1 } from '../../shared/src';
import { CALLER, RUN_ID, WS, agentRun, openScriptChat, toolOutput, proposal } from '../fixtures/workflowScriptFixtures';
import {
  COMPARE_NOW, COMPARE_ROLES, compareNode, comparePlan, compareRoles, compareRun, startedCompareRun,
} from '../../frontend/src/components/terminal/multiModel/compareRunTestData';

/**
 * A Compare on the script workflow engine (scriptPlan.card 'compare') drawn
 * as the compare skin: a seat per branch, a Synthesis with its own model,
 * Start / Cancel; before Start a branch's Remove, its context tag, Add model
 * and a model swap (POST compare/edit); after it a branch's Stop (its step's
 * stop route), Replace model (POST compare/replace) and a failed row's
 * Retry, and the permission the branches run under in the footer. The
 * reply's propose_multi_model_plan result names the run; the workspace's
 * /workflow-runs/subscribe feed sends it. Screenshots of each state (plan,
 * the plan's context tags, running, a failed branch, completed, the
 * Background work drawer) in light and dark at 1280 and 390 go to
 * e2e/.artifacts/compare-skin/ for review.
 */

const PROPOSE_COMPARE = 'mcp____michi_internal____propose_multi_model_plan';
const SHOTS = 'e2e/.artifacts/compare-skin';
const TOPIC = 'Memory extraction timing';
const BASE = { id: RUN_ID, workspaceId: WS, nodeId: CALLER } as const;
const NOW = Date.now();
const T0 = NOW - 60_000;

/** Each branch's context, as compare.js writes it into the plan. */
const CONTEXTS = { t1: 'fork', t2: 'fresh', t3: 'fresh' } as const;
const ROLES = compareRoles(CONTEXTS);
/** The plan of a started run: its branches run under the caller's Ask. */
const STARTED_PLAN = comparePlan({ phase: 'started', script: undefined, roles: ROLES, permission: { mode: 'ask' } });

const run = (patch: Partial<WorkflowRunDtoV1> = {}) => compareRun({ ...BASE, startedAt: T0, updatedAt: NOW, scriptPlan: comparePlan({ roles: ROLES }), ...patch });
const started = (patch: Partial<WorkflowRunDtoV1> = {}) => startedCompareRun({ ...BASE, startedAt: T0, updatedAt: NOW, scriptPlan: STARTED_PLAN, ...patch });

/**
 * The card reads a run as the shared parser keeps it (parseWorkflowRunDto,
 * which the page runs on every copy it gets): a branch's context and the
 * plan's permission reach the card once the shared plan view carries them,
 * the backend's half of the contract. Until then each tag says Fresh and the
 * running card names no permission; these say what the card shows either way.
 */
const seen = (value: WorkflowRunDtoV1) => parseWorkflowRunDto(JSON.parse(JSON.stringify(value)))!;
const tagOf = (value: WorkflowRunDtoV1, key: string) => (
  (seen(value).scriptPlan?.roles.find((role) => role.key === key) as { context?: unknown } | undefined)?.context === 'fork' ? 'With context' : 'Fresh'
);
const EXPLAINED = { 'With context': "With context: inherits this conversation's history", Fresh: 'Fresh: only the prompt the agent wrote' } as const;
const permissionOf = (value: WorkflowRunDtoV1) => (seen(value).scriptPlan as { permission?: { mode: string } } | undefined)?.permission;
const CONTEXT_TAG = /^(With context|Fresh)$/;

/** Roles whose models the mock's ready list has, so the picker marks them in the plan. */
const READY_ROLES: WorkflowScriptRoleViewV1[] = compareRoles(CONTEXTS, COMPARE_ROLES.map((role) => {
  if (role.key === 't1') return { ...role, modelId: 'gpt-6.1-sol', modelLabel: 'GPT-6.1 sol' };
  if (role.key === 't2') return { ...role, modelId: 'claude-sonnet-5', modelLabel: 'Sonnet 5' };
  return role;
}));

const planRow = (card: Locator, key: string) => card.locator(`[data-testid="mm-plan-row"][data-key="${key}"]`);
const runRow = (card: Locator, key: string) => card.locator(`[data-testid="mm-row"][data-key="${key}"]`);
/** The end of a seat: the controls and Runs beside its button. */
const footOf = (card: Locator, key: string) => card.locator(`[data-testid="mm-seat-foot"][data-key="${key}"]`);
/** Opens the seat where it is; what it opened to. */
async function openSeat(card: Locator, key: string): Promise<Locator> {
  const seat = card.locator(`button.seat[data-key="${key}"]`);
  await seat.click();
  await expect(seat).toHaveAttribute('aria-expanded', 'true');
  return card.locator(`[id="${await seat.getAttribute('aria-controls')}"]`);
}
/** A picker's option: its runtime's group, then its model's label, exactly. */
const pickerOption = (picker: Locator, runtime: string, label: string) => picker.getByRole('group', { name: runtime, exact: true })
  .locator('button.mm-picker__opt', { has: picker.page().locator('.michi-menu-label', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) });

const answered = (key: string, runtime: string, model: string, text: string): WorkflowNodeDto => compareNode(key, {
  parentId: 'phase:1', status: 'completed', runtime, model, open: { thread: `n-${key}` }, phaseIndex: 1,
  startedAt: T0, endedAt: T0 + 30_000, result: text,
});

const PHASES: WorkflowNodeDto[] = [
  { id: 'phase:1', kind: 'phase', title: 'Answer separately', status: 'running', phaseIndex: 1 },
  { id: 'phase:2', kind: 'phase', title: 'Synthesis', status: 'queued', phaseIndex: 2 },
];

const T1 = answered('t1', 'codex', 'GPT-6.1 Sol', 'Idle batching: dedupe across turns and save tokens.\nThe rest of the answer.');
const T2 = answered('t2', 'kiro', 'Fable 5.1', 'Per turn is simpler, but it writes a cursor on every turn.');
const T3 = answered('t3', 'pi', 'Gemini 4 Argon', 'Batch when idle, with a ceiling of five minutes.');
const T3_RUNNING = compareNode('t3', {
  parentId: 'phase:1', status: 'running', runtime: 'pi', open: { thread: 'n-t3' }, phaseIndex: 1, startedAt: T0, statusMessage: 'Reading the extraction code',
});
const T2_FAILED = compareNode('t2', {
  parentId: 'phase:1', status: 'failed', runtime: 'kiro', open: { thread: 'n-t2' }, phaseIndex: 1, startedAt: T0, endedAt: T0 + 5_000, error: 'Kiro exited (code 1)',
});

/** Plan: nothing started. */
const proposed = () => run();
/** Running: two branches answered, one running, the synthesis has no step yet. */
const running = () => started({ approvals: [], nodes: [...PHASES, T1, T2, T3_RUNNING] });
/** A branch failed, its step can run again; another still runs. */
const failed = () => started({ approvals: [], nodes: [...PHASES, T1, T2_FAILED, T3_RUNNING] });
/** Completed: every branch answered and the Synthesis was written. */
const completed = () => started({
  approvals: [], status: 'completed', actions: [], endedAt: T0 + 52_000, usage: { totalTokens: 48_200 } as WorkflowRunDtoV1['usage'],
  nodes: [
    { ...PHASES[0], status: 'completed' }, { ...PHASES[1], status: 'completed' }, T1, T2, T3,
    compareNode('synth', {
      parentId: 'phase:2', status: 'completed', runtime: 'claude', model: 'Opus 5.5', open: { thread: 'n-synth' }, phaseIndex: 2,
      startedAt: T0 + 31_000, endedAt: T0 + 52_000, result: 'Batch when idle: dedupe across turns, with a five minute ceiling.',
    }),
  ],
});

async function open(page: Page, initial: WorkflowRunDtoV1, opts: { palette?: string; next?: Parameters<typeof openScriptChat>[2] extends infer O ? O extends { next?: infer N } ? N : never : never } = {}) {
  const chat = await openScriptChat(page, initial, {
    title: TOPIC, tool: PROPOSE_COMPARE, output: toolOutput(proposal(initial.scriptPlan?.planRevision ?? 1)),
    ask: 'Per turn or idle batch? Compare three models.', reply: 'Here is a plan: three models answer, then a synthesis.',
    palette: opts.palette, next: opts.next,
  });
  const card = chat.message.getByTestId('multi-model-card');
  await expect(card).toBeVisible();
  return { ...chat, card };
}

/** Fonts loaded, layout and animations settled, then the picture. */
async function settle(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  let last = '';
  await expect.poll(async () => {
    const box = await target.boundingBox();
    const now = JSON.stringify(box);
    const same = now === last;
    last = now;
    return same;
  }, { intervals: [120, 120, 120, 250], timeout: 5_000 }).toBe(true);
}

/** The reply with its card: the element on a desk; on a phone the screen with the reply at its top (the chat scrolls inside the page). */
async function shoot(page: Page, target: Locator, name: string) {
  await settle(page, target);
  if (page.viewportSize()!.width < 500) {
    await target.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await settle(page, target);
    await page.screenshot({ path: `${SHOTS}/${name}.png`, animations: 'disabled' });
    return;
  }
  await target.screenshot({ path: `${SHOTS}/${name}.png`, animations: 'disabled' });
}

test.describe('the compare skin', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('(a) the plan card: three branches, the Synthesis row with its model, Start and Cancel', async ({ page }) => {
    const { card, requests, errors } = await open(page, proposed(), { next: { start: () => running() } });
    await expect(card).toHaveAttribute('data-phase', 'proposed');
    const rows = card.getByTestId('mm-plan-row');
    await expect(rows).toHaveCount(4);
    expect(await rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-key')))).toEqual(['t1', 't2', 't3', 'synth']);
    await expect(rows.nth(0)).toContainText('GPT-6.1 Sol');
    await expect(rows.nth(1)).toContainText('Fable 5.1');
    await expect(rows.nth(2)).toContainText('Gemini 4 Argon');
    const synthesis = planRow(card, 'synth');
    await expect(synthesis).toContainText('Synthesis');
    await expect(synthesis).toContainText('Opus 5.5');
    // Three across, the Synthesis under them from the first one's left edge to the last one's right.
    const [first, last, synth] = await Promise.all([0, 2, 3].map((index) => rows.nth(index).boundingBox()));
    expect(Math.abs(first!.y - last!.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(first!.x - synth!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(last!.x + last!.width - (synth!.x + synth!.width))).toBeLessThanOrEqual(1);
    // Each branch: the seat replaces its model, its context tag and Remove at its end; the Synthesis only the first.
    for (const key of ['t1', 't2', 't3']) {
      await expect(footOf(card, key).getByRole('button', { name: CONTEXT_TAG })).toHaveText(tagOf(proposed(), key));
    }
    await expect(card.getByRole('button', { name: /^Remove / })).toHaveCount(3);
    await expect(card.getByRole('button', { name: /^Replace / })).toHaveCount(4);
    await expect(footOf(card, 'synth').getByRole('button')).toHaveCount(0);
    await expect(card.getByRole('button', { name: '＋ Add model' })).toBeEnabled();
    // No review step: a compare has none.
    await expect(card).not.toContainText('Review');
    await expect(card.getByRole('button', { name: 'Start 3 branches' })).toBeEnabled();
    await expect(card.getByRole('button', { name: 'Cancel' })).toBeEnabled();

    await card.getByRole('button', { name: 'Start 3 branches' }).click();
    await expect.poll(() => requests.map((request) => request.command)).toEqual(['start']);
    expect(requests[0].path).toBe(`/workflow-scripts/${RUN_ID}/start`);
    await expect(card).toHaveAttribute('data-phase', 'running');
    expect(errors).toEqual([]);
  });

  test('Start stays on the plan while the proposing turn is active and Cancel still works', async ({ page }) => {
    const { card, requests } = await open(page, proposed(), { next: {
      start: () => run({ revision: 4, scriptPlan: comparePlan({ roles: ROLES, startRequested: true }) }),
      cancel: () => run({ revision: 5, status: 'cancelled', scriptPlan: comparePlan({ phase: 'cancelled' }) }),
    } });
    await card.getByRole('button', { name: 'Start 3 branches' }).click();
    await expect(card.getByText('Starts when Michi finishes')).toBeVisible();
    await expect(card.getByRole('button', { name: /^Start/ })).toHaveCount(0);
    await card.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => requests.map(request => request.command)).toEqual(['start', 'cancel']);
    await expect(card).toContainText('Plan cancelled');
  });

  test('(b) swapping the Synthesis model before Start sends the Compare\'s plan edit', async ({ page }) => {
    const swapped = (): WorkflowRunDtoV1 => run({
      revision: 4,
      scriptPlan: comparePlan({ planRevision: 2, roles: ROLES.map((role) => (role.key === 'synth' ? { ...role, modelId: 'claude-sonnet-5', modelLabel: 'Sonnet 5' } : role)) }),
    });
    const { card, requests, errors } = await open(page, proposed(), { next: { compareEdit: swapped } });
    const row = planRow(card, 'synth');
    await expect(row).toHaveAttribute('aria-label', /^Replace /);
    await row.click();
    const picker = page.getByRole('dialog', { name: /^Replace .* · ready models only$/ });
    await expect(picker).toBeVisible();
    await pickerOption(picker, 'Claude', 'Sonnet 5').click();
    await expect.poll(() => requests.map((request) => request.command)).toEqual(['compareEdit']);
    expect(requests[0].path).toBe(`/workflow-scripts/${RUN_ID}/compare/edit`);
    expect(requests[0].body).toEqual({ expectedRevision: 1, op: 'replace', key: 'synth', pick: { runtimeId: 'claude', providerId: null, modelId: 'claude-sonnet-5' } });
    // The revised plan comes back on the feed: the row names the new model.
    await expect(row).toContainText('Sonnet 5');
    await expect(card.locator('[data-testid="mm-plan-row"][data-key="t1"]')).toContainText('GPT-6.1 Sol');
    expect(errors).toEqual([]);
  });

  test('(h) Remove takes a branch out of the plan; focus goes on to Add model', async ({ page }) => {
    const without = () => run({ revision: 4, scriptPlan: comparePlan({ planRevision: 2, roles: ROLES.filter((role) => role.key !== 't2') }) });
    const { card, requests, errors } = await open(page, proposed(), { next: { compareEdit: without } });
    const row = planRow(card, 't2');
    await footOf(card, 't2').getByRole('button', { name: 'Remove Kiro · Fable 5.1' }).click();
    await expect.poll(() => requests.map((request) => request.command)).toEqual(['compareEdit']);
    expect(requests[0].path).toBe(`/workflow-scripts/${RUN_ID}/compare/edit`);
    expect(requests[0].body).toEqual({ expectedRevision: 1, op: 'remove', key: 't2' });
    // The branch leaves the plan: no struck row, no Undo.
    await expect(row).toHaveCount(0);
    await expect(card.getByRole('button', { name: /^Undo/ })).toHaveCount(0);
    await expect(card.getByRole('button', { name: 'Start 2 branches' })).toBeEnabled();
    await expect(card.getByRole('button', { name: '＋ Add model' })).toBeFocused();
    expect(errors).toEqual([]);
  });

  test('(i) Add model offers no model another branch uses, and adds the pick to the plan', async ({ page }) => {
    const plan = run({ scriptPlan: comparePlan({ roles: READY_ROLES }) });
    const added = () => run({
      revision: 4,
      scriptPlan: comparePlan({ planRevision: 2, roles: [...READY_ROLES.slice(0, 3), { ...READY_ROLES[0], key: 't4', modelId: 'gpt-6.1', modelLabel: 'GPT-6.1' }, READY_ROLES[3]] }),
    });
    const { card, requests, errors } = await open(page, plan, { next: { compareEdit: added } });
    await card.getByRole('button', { name: '＋ Add model' }).click();
    const picker = page.getByRole('dialog', { name: 'Add a model · ready models only' });
    await expect(picker).toBeVisible();
    for (const [runtime, label] of [['Codex', 'GPT-6.1 sol'], ['Kiro', 'Sonnet 5']]) {
      await expect(pickerOption(picker, runtime, label)).toBeDisabled();
      await expect(pickerOption(picker, runtime, label)).toContainText('In the plan');
    }
    await expect(pickerOption(picker, 'Claude', 'Sonnet 5')).toBeEnabled();
    await pickerOption(picker, 'Codex', 'GPT-6.1').click();
    await expect.poll(() => requests.map((request) => request.command)).toEqual(['compareEdit']);
    expect(requests[0].path).toBe(`/workflow-scripts/${RUN_ID}/compare/edit`);
    expect(requests[0].body).toEqual({ expectedRevision: 1, op: 'add', pick: { runtimeId: 'codex', providerId: null, modelId: 'gpt-6.1' } });
    await expect(planRow(card, 't4')).toContainText('GPT-6.1');
    await expect(card.getByRole('button', { name: 'Start 4 branches' })).toBeEnabled();
    expect(errors).toEqual([]);
  });

  test('(j) a click on a branch\'s context tag switches its context and explains it', async ({ page }) => {
    const forked = () => run({ revision: 4, scriptPlan: comparePlan({ planRevision: 2, roles: compareRoles({ ...CONTEXTS, t2: 'fork' }) }) });
    const { card, requests, errors } = await open(page, proposed(), { next: { compareEdit: forked } });
    const row = footOf(card, 't2');
    const tag = row.getByRole('button', { name: CONTEXT_TAG });
    await expect(tag).toHaveText('Fresh');
    await expect(tag).toHaveAttribute('title', EXPLAINED.Fresh);
    await tag.click();
    await expect.poll(() => requests.map((request) => request.command)).toEqual(['compareEdit']);
    expect(requests[0].path).toBe(`/workflow-scripts/${RUN_ID}/compare/edit`);
    expect(requests[0].body).toEqual({ expectedRevision: 1, op: 'context', key: 't2', context: 'fork' });
    const now = tagOf(forked(), 't2');
    await expect(tag).toHaveText(now);
    await expect(tag).toHaveAttribute('aria-expanded', 'true');
    await expect(row.locator('.mm-explain')).toHaveText(EXPLAINED[now]);
    // The Synthesis row has no context to switch.
    await expect(footOf(card, 'synth').getByRole('button', { name: CONTEXT_TAG })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('(k) Stop on the branch in flight posts its step\'s effect key; it shows Stopped', async ({ page }) => {
    const stopped = () => started({ approvals: [], nodes: [...PHASES, T1, T2, { ...T3_RUNNING, status: 'cancelled', endedAt: NOW - 1_000, statusMessage: undefined }] });
    const { card, requests, errors } = await open(page, running(), { next: { stepStop: stopped } });
    const row = runRow(card, 't3');
    await expect(row).toContainText('Reading the extraction code');
    // Only the running branch has a Stop of its own, where it opens; the head's stops the run.
    await expect(card.getByRole('button', { name: 'Stop all' })).toBeVisible();
    await expect((await openSeat(card, 't1')).getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
    await (await openSeat(card, 't3')).getByRole('button', { name: 'Stop', exact: true }).click();
    await expect.poll(() => requests.map((request) => request.command)).toEqual(['stepStop']);
    const effectKey = (T3_RUNNING as WorkflowNodeDto & { effectKey: string }).effectKey;
    expect(requests[0].path).toBe(`/workflow-scripts/${RUN_ID}/steps/${encodeURIComponent(effectKey)}/stop`);
    expect(requests[0].body).toEqual({});
    await expect(row).toHaveAttribute('data-mark', 'stopped');
    await expect(row.locator('.seat__second')).toHaveText('Stopped');
    await expect(footOf(card, 't3').getByRole('button', { name: 'Replace model' })).toBeVisible();
    // The seat's own name begins with its state ("Stopped: Pi"): the two controls by their whole names.
    await expect(card.getByRole('button', { name: /^Stop( all)?$/ })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('(l) Replace model after Start sends the branch and the pick to the Compare\'s replace', async ({ page }) => {
    const replaced = () => started({
      approvals: [],
      scriptPlan: { ...STARTED_PLAN, roles: ROLES.map((role) => (role.key === 't1' ? { ...role, runtimeId: 'claude', runtimeLabel: 'Claude', modelId: 'claude-sonnet-5', modelLabel: 'Sonnet 5' } : role)) },
      nodes: [...PHASES, compareNode('t1', { parentId: 'phase:1', status: 'running', runtime: 'claude', phaseIndex: 1, startedAt: NOW - 1_000, attempt: 2 }), T2_FAILED, T3_RUNNING],
    });
    const { card, requests, errors } = await open(page, failed(), { next: { compareReplace: replaced } });
    // On the failed branch's seat, in the answered one, neither on nor in the running one.
    await expect(card.getByRole('button', { name: 'Replace model' })).toHaveCount(1);
    await expect(footOf(card, 't2').getByRole('button', { name: 'Replace model' })).toBeVisible();
    await expect((await openSeat(card, 't3')).getByRole('button', { name: 'Replace model' })).toHaveCount(0);
    await (await openSeat(card, 't1')).getByRole('button', { name: 'Replace model' }).click();
    const picker = page.getByRole('dialog', { name: 'Replace Codex · GPT-6.1 Sol · ready models only' });
    await expect(picker).toBeVisible();
    await pickerOption(picker, 'Claude', 'Sonnet 5').click();
    await expect.poll(() => requests.map((request) => request.command)).toEqual(['compareReplace']);
    expect(requests[0].path).toBe(`/workflow-scripts/${RUN_ID}/compare/replace`);
    expect(requests[0].body).toEqual({ key: 't1', pick: { runtimeId: 'claude', providerId: null, modelId: 'claude-sonnet-5' } });
    await expect(runRow(card, 't1')).toContainText('Sonnet 5');
    await expect(runRow(card, 't1')).toHaveAttribute('data-mark', 'running');
    expect(errors).toEqual([]);
  });

  test('(m) the running card\'s footer names the permission the branches run under', async ({ page }) => {
    const trusted = () => started({ approvals: [], scriptPlan: comparePlan({ phase: 'started', script: undefined, roles: ROLES, permission: { mode: 'trust' } }), nodes: [...PHASES, T1, T2, T3_RUNNING] });
    const { card, errors } = await open(page, trusted());
    await expect(card).toHaveAttribute('data-phase', 'running');
    await expect(card.getByTestId('mm-start-time')).toBeVisible();
    const line = card.locator('.mm-made > span[title="Same permissions as this chat"]');
    await expect(line).toHaveText(permissionOf(trusted()) ? ['Trust'] : []);
    expect(errors).toEqual([]);
  });

  test('(c) running: two branches answered, one running, the Synthesis pending', async ({ page }) => {
    const { card, errors } = await open(page, running());
    await expect(card).toHaveAttribute('data-phase', 'running');
    await expect(card.getByTestId('mm-chip')).toContainText('Running');
    const rows = card.getByTestId('mm-row');
    await expect(rows.nth(0)).toContainText('Idle batching: dedupe across turns and save tokens.');
    await expect(rows.nth(1)).toContainText('Per turn is simpler');
    await expect(rows.nth(2)).toContainText('Reading the extraction code');
    await expect(card).toContainText('Synthesis');
    await expect(card.getByRole('button', { name: 'Retry' })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('opens the Agent Run spawned under the running branch', async ({ page }) => {
    const branch: RunSummaryV1 = {
      version: 1, id: `say:${RUN_ID}:${T3_RUNNING.effectKey}`, executor: 'thread', skin: 'compare',
      workspaceId: WS, rootRunId: RUN_ID, parentRunId: RUN_ID, nodeId: 'n-t3',
      caller: { nodeId: CALLER, turnId: null, messageId: null, toolCallId: null }, title: null, runtime: 'pi',
      status: 'running', waitingReason: null, activeAttemptId: null, revision: 1, latestEventSeq: -1,
      createdAt: T0, startedAt: T0, updatedAt: NOW, endedAt: null,
    };
    const title = 'Check the extraction worker';
    const child: RunSummaryV1 = { ...branch, id: 'ar_check', executor: 'headless', skin: 'task', runtime: 'codex',
      caller: { ...branch.caller, nodeId: 'n-t3' }, parentRunId: branch.id, nodeId: null, title };
    const { message, errors } = await openScriptChat(page, running(), {
      title: TOPIC, tool: PROPOSE_COMPARE, output: toolOutput(proposal(1)), runs: [branch, child],
      agentRuns: [agentRun(child.id, 'Trace how the worker resumes after a crash.', { parentNodeId: 'n-t3', title })],
    });
    const card = message.getByTestId('multi-model-card');
    const row = footOf(card, 't3');
    const childButton = row.getByRole('button', { name: `${title}, Running` });
    await expect(childButton).toBeVisible();
    await settle(page, card);
    await page.screenshot({ path: `${SHOTS}/branch-child-1280.png`, animations: 'disabled' });
    await childButton.click();
    await expect(row.getByTestId('subagent-detail')).toContainText('Trace how the worker resumes after a crash.');
    await expect(page.getByRole('dialog', { name: 'Background work' })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('(d) a failed branch shows Retry, which posts its step\'s effect key', async ({ page }) => {
    const { card, errors } = await open(page, failed());
    await expect(card).toHaveAttribute('data-phase', 'running');
    const retry = card.getByRole('button', { name: 'Retry' });
    await expect(retry).toHaveCount(1);
    await expect(card).toContainText('Kiro exited (code 1)');
    const posts: Array<{ url: string; body: string | null }> = [];
    await page.route('**/api/workflow-scripts/*/steps/*/retry', async (route) => {
      posts.push({ url: new URL(route.request().url()).pathname, body: route.request().postData() });
      await route.fulfill({ json: { run: failed() } });
    });
    await retry.click();
    await expect.poll(() => posts.length).toBe(1);
    const effectKey = (T2_FAILED as WorkflowNodeDto & { effectKey: string }).effectKey;
    expect(effectKey).toMatch(/^say\|t2\|/);
    expect(posts[0].url).toBe(`/api/workflow-scripts/${RUN_ID}/steps/${encodeURIComponent(effectKey)}/retry`);
    expect(errors).toEqual([]);
  });

  test('(e) completed: every branch answered and the Synthesis written', async ({ page }) => {
    const { card, message, errors } = await open(page, completed());
    await expect(card).toHaveAttribute('data-phase', 'completed');
    await expect(card.getByTestId('mm-chip')).toContainText('Done');
    // The answers side by side, a seat per branch; the Synthesis under them with what it says.
    const columns = card.getByTestId('mm-col');
    await expect(columns).toHaveCount(3);
    await expect(columns.nth(0)).toContainText('Idle batching');
    await expect(columns.nth(2)).toContainText('Batch when idle, with a ceiling');
    await expect(card.getByTestId('mm-row')).toHaveCount(1);
    await expect(runRow(card, 'synth')).toContainText('Batch when idle: dedupe across turns, with a five minute ceiling.');
    // The three lead down to it on a line, until one is open under its row.
    await expect(card.locator('.mm-join')).toBeVisible();
    const places = () => columns.evaluateAll((els) => els.map((el) => { const box = el.getBoundingClientRect(); return [Math.round(box.left), Math.round(box.width)]; }));
    const before = await places();
    // An answered branch offers Replace model where it opens; a row holds one open at a time, and every seat keeps its place.
    for (const key of ['t2', 't3', 't1']) {
      await expect((await openSeat(card, key)).getByRole('button', { name: 'Replace model' })).toBeVisible();
      await expect(card.locator('button.seat[aria-expanded="true"]')).toHaveCount(1);
      expect(await places()).toEqual(before);
    }
    await expect(card.locator('.mm-join')).toBeHidden();
    await expect(card).toContainText('The rest of the answer.');
    await expect(card.getByRole('button', { name: 'Retry' })).toHaveCount(0);
    await expect(message.getByTestId('workflow-run-card')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('a finished branch\'s seat keeps the Agent Run it spawned, which opens in place', async ({ page }) => {
    const branch: RunSummaryV1 = {
      version: 1, id: `say:${RUN_ID}:${T3.effectKey}`, executor: 'thread', skin: 'compare',
      workspaceId: WS, rootRunId: RUN_ID, parentRunId: RUN_ID, nodeId: 'n-t3',
      caller: { nodeId: CALLER, turnId: null, messageId: null, toolCallId: null }, title: null, runtime: 'pi',
      status: 'completed', waitingReason: null, activeAttemptId: null, revision: 2, latestEventSeq: -1,
      createdAt: T0, startedAt: T0, updatedAt: NOW, endedAt: T0 + 30_000,
    };
    const title = 'Check the extraction worker';
    const child: RunSummaryV1 = { ...branch, id: 'ar_check', executor: 'headless', skin: 'task', runtime: 'codex',
      caller: { ...branch.caller, nodeId: 'n-t3' }, parentRunId: branch.id, nodeId: null, title };
    const { message, errors } = await openScriptChat(page, completed(), {
      title: TOPIC, tool: PROPOSE_COMPARE, output: toolOutput(proposal(1)), runs: [branch, child],
      agentRuns: [agentRun(child.id, 'Trace how the worker resumes after a crash.', { parentNodeId: 'n-t3', title, status: AgentRunStatus.Completed, completedAt: 3 })],
    });
    const card = message.getByTestId('multi-model-card');
    await expect(card).toHaveAttribute('data-phase', 'completed');
    const column = footOf(card, 't3');
    const childButton = column.getByRole('button', { name: `${title}, Done` });
    await expect(childButton).toBeVisible();
    // The Run sits at the end of its branch's seat, the seats still three across.
    const [columnBox, childBox] = await Promise.all([column.boundingBox(), childButton.boundingBox()]);
    expect(childBox!.x).toBeGreaterThanOrEqual(columnBox!.x);
    expect(childBox!.x + childBox!.width).toBeLessThanOrEqual(columnBox!.x + columnBox!.width + 0.5);
    const tops = await card.getByTestId('mm-col').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
    expect(new Set(tops).size).toBe(1);
    await settle(page, card);
    await page.screenshot({ path: `${SHOTS}/branch-child-completed-1280.png`, animations: 'disabled' });
    await childButton.click();
    await expect(column.getByTestId('subagent-detail')).toContainText('Trace how the worker resumes after a crash.');
    await expect(page.getByRole('dialog', { name: 'Background work' })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('(f) the same run in the Background work drawer', async ({ page }) => {
    const { card, errors } = await open(page, failed());
    await (await openSeat(card, 't1')).getByRole('button', { name: 'Open in Background work' }).click();
    const drawer = page.getByRole('dialog', { name: 'Background work' });
    await expect(drawer).toBeVisible();
    const item = drawer.getByTestId('background-work-multi');
    await expect(item).toHaveCount(1);
    await expect(item.getByTestId('multi-model-card')).toBeVisible();
    // Its rows there, as before: no seats.
    await expect(item.locator('.trow[data-testid="mm-row"]')).toHaveCount(4);
    await expect(item.locator('.seat')).toHaveCount(0);
    await expect(item).toContainText('Synthesis');
    await expect(item.getByRole('button', { name: 'Retry' })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('(g) a v1 Compare still renders as the v1 card', async ({ page }) => {
    const row = (key: string, runtimeId: string, runtimeLabel: string, modelId: string, modelLabel: string, providerId: string | null = null) => ({
      key, runtimeId, providerId, modelId, reasoning: null, runtimeLabel, modelLabel, context: key === 't1' ? 'fork' as const : 'fresh' as const,
      promptPreview: 'Per turn or idle batch? List the trade-offs.', childNodeId: null, steps: [],
    });
    const v1: WorkflowRunDtoV1 = {
      version: 1, id: RUN_ID, runtime: 'michi', nativeId: 'mm_e2e', workspaceId: WS, nodeId: CALLER, parentToolCallId: null,
      name: TOPIC, status: 'paused', nodes: [], log: [], actions: ['resume', 'stop'], startedAt: COMPARE_NOW, updatedAt: COMPARE_NOW, revision: 1,
      multiModel: {
        version: 1, phase: 'proposed', title: TOPIC, askPreview: 'Per turn or idle batch?', callerNodeId: CALLER, callerMessageId: 'wf-answer',
        callerRuntimeId: 'claude', callerRuntimeLabel: 'Claude Code', callerModelLabel: 'Opus 5.5', permissionMode: 'ask', reviewRounds: 1,
        threads: [row('t1', 'codex', 'Codex', 'sol', 'GPT-6.1 Sol'), row('t2', 'pi', 'Pi', 'argon', 'Gemini 4 Argon', 'google')],
        synthesis: { status: 'pending' },
      },
    };
    const v1Proposal = { status: 'proposed', runId: RUN_ID, nativeId: 'mm_e2e', threads: [{ key: 't1', label: 'Codex · GPT-6.1 Sol', context: 'fork' }, { key: 't2', label: 'Pi · Gemini 4 Argon', context: 'fresh' }], reviewRounds: 1, next: 'The plan card is shown to the user.' };
    const chat = await openScriptChat(page, v1, { title: TOPIC, tool: PROPOSE_COMPARE, output: toolOutput(v1Proposal) });
    const card = chat.message.getByTestId('multi-model-card');
    await expect(card).toHaveAttribute('data-phase', 'proposed');
    // The v1 card: two branch rows with their context tag and Remove, Add model, a review step, a caller-written Synthesis.
    await expect(card.getByTestId('mm-plan-row')).toHaveCount(2);
    await expect(card.getByRole('button', { name: 'Fresh' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'With context' })).toBeVisible();
    await expect(card.getByRole('button', { name: /^Remove / })).toHaveCount(2);
    await expect(card.getByRole('button', { name: /Add model/ })).toBeVisible();
    // The v1 flow line: a review round, then the Synthesis this chat writes.
    await expect(card).toContainText('Review ×1');
    await expect(card.locator('.mm-flow .sr-only')).toHaveText('Answer, review ×1, then the synthesis, written by Claude Code');
    await expect(card.getByRole('button', { name: 'Start 2 branches' })).toBeEnabled();
    expect(chat.errors).toEqual([]);
  });
});

// Each state, light and dark, desk and phone, for the user to look at.
const WIDTHS = [{ name: '1280', viewport: { width: 1280, height: 900 }, phone: false }, { name: '390', viewport: { width: 390, height: 1100 }, phone: true }] as const;
const THEMES = [{ name: 'light', palette: 'bone' }, { name: 'dark', palette: 'monokai' }] as const;

for (const width of WIDTHS) {
  test.describe(`screenshots at ${width.name}`, () => {
    test.use({ viewport: width.viewport, ...(width.phone ? { hasTouch: true, isMobile: true } : {}) });

    for (const theme of THEMES) {
      test(`${theme.name}: plan, its context tags, running, failed, completed, drawer`, async ({ page }) => {
        test.setTimeout(90_000);
        const { card, message, feed, errors } = await open(page, proposed(), { palette: theme.palette });
        const tag = `${width.name}-${theme.name}`;
        await expect(card).toHaveAttribute('data-phase', 'proposed');
        await shoot(page, message, `a-plan-${tag}`);

        // The context tags, the second branch's explained (a click switches it; this mock keeps the plan).
        const contextTag = footOf(card, 't2').getByRole('button', { name: CONTEXT_TAG });
        await contextTag.click();
        await expect(footOf(card, 't2').locator('.mm-explain')).toBeVisible();
        await expect(contextTag).toBeEnabled();
        if (!width.phone) await page.mouse.move(0, 0);
        await shoot(page, message, `b-plan-context-${tag}`);

        feed.set(running());
        await expect(card).toHaveAttribute('data-phase', 'running', { timeout: 10_000 });
        await expect(card.getByTestId('mm-row')).toHaveCount(4);
        await shoot(page, message, `c-running-${tag}`);

        feed.set(failed());
        await expect(card.getByRole('button', { name: 'Retry' })).toBeVisible({ timeout: 10_000 });
        await shoot(page, message, `d-failed-${tag}`);

        feed.set(completed());
        await expect(card).toHaveAttribute('data-phase', 'completed', { timeout: 10_000 });
        await shoot(page, message, `e-completed-${tag}`);
        // Three across on a desk; stacked on a phone, one left edge, nothing wider than the card.
        const columns = await card.getByTestId('mm-col').evaluateAll((els) => els.map((el) => {
          const box = el.getBoundingClientRect();
          return { left: Math.round(box.left), top: Math.round(box.top) };
        }));
        expect(columns).toHaveLength(3);
        if (width.phone) {
          expect(new Set(columns.map((column) => column.left)).size).toBe(1);
          expect(columns.every((column, index) => index === 0 || column.top > columns[index - 1].top)).toBe(true);
          expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        } else {
          expect(new Set(columns.map((column) => column.top)).size).toBe(1);
        }

        feed.set(failed());
        await expect(card.getByRole('button', { name: 'Retry' })).toBeVisible({ timeout: 10_000 });
        await (await openSeat(card, 't1')).getByRole('button', { name: 'Open in Background work' }).click();
        const drawer = page.getByRole('dialog', { name: 'Background work' });
        await expect(drawer).toBeVisible();
        await expect(drawer.getByTestId('background-work-multi').getByTestId('multi-model-card')).toBeVisible();
        await settle(page, drawer);
        await page.screenshot({ path: `${SHOTS}/f-drawer-${tag}.png`, animations: 'disabled' });
        expect(errors).toEqual([]);
      });
    }
  });
}

test.describe('a large phone', () => {
  test.use({ viewport: { width: 440, height: 956 }, hasTouch: true, isMobile: true });

  test('the finished answers still stack, one column a row', async ({ page }) => {
    const { card, errors } = await open(page, completed());
    await expect(card).toHaveAttribute('data-phase', 'completed');
    const columns = await card.getByTestId('mm-col').evaluateAll((els) => els.map((el) => {
      const box = el.getBoundingClientRect();
      return { left: Math.round(box.left), top: Math.round(box.top) };
    }));
    expect(columns).toHaveLength(3);
    expect(new Set(columns.map((column) => column.left)).size).toBe(1);
    expect(columns.every((column, index) => index === 0 || column.top > columns[index - 1].top)).toBe(true);
    expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(errors).toEqual([]);
  });
});
