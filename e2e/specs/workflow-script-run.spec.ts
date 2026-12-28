import { test, expect, type Locator } from '@playwright/test';
import type { WorkflowApprovalDto } from '../../shared/src';
import { AgentRunStatus } from 'michi-shared';
import {
  LAYOUTS, RUN_ID, RUN_WORKFLOW, agentRun, migrateRun, openDrawerCard, openScriptChat, reviewRun, toolOutput, useLayout, watchRun,
} from '../fixtures/workflowScriptFixtures';
import { approvalArmed } from '../fixtures/approvalArm';

/**
 * A script workflow while it runs, in the cards it already had (mock pages
 * 2–5 and 10): the chat card and the Background work card name each step's
 * runtime and model (U1), open a step's own branch or run (U2), number the
 * stages as the plan did (B), ask through Needs you for a gate, a spent
 * budget or a replay that went another way (U3, U4), wait on a CR in grey
 * (U5), fan out (U7), summarize a structured result (U8), count tokens
 * against the limit (U9), say who started which recipe (U10), log a quiet
 * resume (U14) and what this run does differently (U19); a step's Agent Run
 * has no card of its own (U11). A trusted recipe starts with no plan card,
 * so the reply's run_workflow shows the run card. A wait's Check now and
 * Stop waiting send check_wait and stop_wait with the wait's node to the
 * run's actions (U5); a wait paused while Authentication is expired offers the same
 * (Michi cannot sign in to Authentication for the user). Every moment runs on a
 * desk and on a phone.
 */

const started = (run: Parameters<typeof toolOutput>[0] = { status: 'workflow_started', runId: RUN_ID, revision: 1 }) => ({
  tool: RUN_WORKFLOW, output: toolOutput(run), ask: '/review-loop 支付重试设计', reply: 'Started. The draft is done and round 2 of the review is running.',
});

const stages = (card: Locator) => card.locator('.bgw-stage').evaluateAll((items) => items.map((item) => `${item.getAttribute('data-stage-name')}: ${item.getAttribute('data-stage-state')}`));

const ASKS: Record<'tool' | 'question' | 'budget' | 'diverged', { approval: WorkflowApprovalDto; group: string; source: string; asks: string }> = {
  tool: {
    approval: { id: 'ap_tool', nodeId: 'r2k', title: 'Run gh pr view 123', detail: 'gh pr view 123', requestedAt: Date.now(), options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' }] },
    group: 'Permission request', source: 'for Review loop · Sonnet 5', asks: 'Sonnet 5',
  },
  question: {
    approval: { id: 'ap_gate', kind: 'question', title: 'Both reviewers approved draft v3. Take it?', requestedAt: Date.now(), options: [{ optionId: 'take', name: 'Take it' }, { optionId: 'more', name: 'One more round' }] },
    group: 'Answer needed', source: 'for Review loop', asks: 'the script asks',
  },
  budget: {
    approval: { id: 'ap_budget', kind: 'budget', title: 'This run used its 3.0M tokens', detail: 'Paused before Revise · round 3. Nothing new starts until you choose.', requestedAt: Date.now(), options: [{ optionId: 'more', name: '+50% and continue' }, { optionId: 'stop', name: 'Stop', kind: 'reject_once' }] },
    group: 'Answer needed', source: 'for Review loop', asks: 'budget',
  },
  diverged: {
    approval: { id: 'ap_replay', kind: 'diverged', title: 'This run took a different path after Michi updated', detail: 'Step 6 asks Sonnet 5 for a review the log does not have; 2 logged results went unused.', requestedAt: Date.now(), options: [{ optionId: 'new', name: 'Run the new steps' }, { optionId: 'stop', name: 'Stop', kind: 'reject_once' }] },
    group: 'Answer needed', source: 'for Review loop', asks: 'replay',
  },
};

for (const layout of LAYOUTS) {
  test.describe(layout, () => {
    useLayout(layout);

    test('running: runtimes, tokens against the limit, the recipe, numbered stages; a step opens its own branch (U1, U2, U8, U9, U10, U14, B)', async ({ page }, info) => {
      const { message, errors } = await openScriptChat(page, reviewRun(), started());
      const chat = message.getByTestId('workflow-run-card');
      const marks = () => chat.getByTestId('workflow-stage-row').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-mark')));
      expect(await marks()).toEqual(['done', 'running', 'pending', 'pending']);
      await chat.getByRole('button', { name: 'In progress: GPT-6.1 sol' }).click();
      await expect(chat.getByTestId('workflow-now')).toHaveText('Reading src/payments/retry.ts');
      await expect(chat).not.toContainText(/tokens|Started from/);
      await chat.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`${layout}-run-chat-card.png`), animations: 'disabled' });

      const { card, drawer } = await openDrawerCard(page, message);
      expect(await stages(card)).toEqual(['Draft: done', 'Review: running', 'Revise: queued', 'Decide: queued']);
      await expect(card.getByTestId('background-work-head')).toContainText('Stage 2 of 4');
      await expect(card.getByTestId('background-work-meta')).toContainText('Started from /review-loop');
      await expect(card.getByTestId('background-work-meta')).toContainText('Claude, Codex, Kiro');
      const rows = card.getByTestId('workflow-node');
      await expect(rows.filter({ hasText: 'Sonnet 5' })).toHaveAttribute('data-node-status', 'completed');
      await expect(rows.filter({ hasText: 'GPT-6.1 sol' })).toHaveAttribute('data-node-status', 'running');
      await page.screenshot({ path: info.outputPath(`${layout}-run-drawer-card.png`), animations: 'disabled' });

      await drawer.getByRole('button', { name: 'More' }).click();
      await page.getByRole('menuitem', { name: 'Log, 3' }).click();
      await expect(card.getByRole('list', { name: 'Workflow messages' })).toContainText('Resumed after the backend restarted · 7 steps kept, none rerun');

      // An agent's page, and back to the workflow it is in.
      await card.locator('[data-stage-name="Draft"]').getByTestId('workflow-stage').click();
      await card.getByTestId('workflow-node').filter({ hasText: 'Opus 5.5' }).click();
      await expect(drawer.getByTestId('background-work-step').getByTestId('background-work-head')).toContainText('Opus 5.5');
      await drawer.getByRole('button', { name: /^Back to / }).click();
      await expect(card).toBeVisible();
      await card.getByTestId('workflow-node').filter({ hasText: 'Opus 5.5' }).click();
      await drawer.getByRole('button', { name: 'Open chat' }).click();
      await expect(page.locator('.terminal-pane[data-node-id="wf-branch"]')).toBeVisible();
      expect(errors).toEqual([]);
    });

    test('waiting on a CR is grey and says what and when; Check now and Stop waiting reach the run; Authentication expired pauses it (U5)', async ({ page }, info) => {
      const { message, errors, feed, requests } = await openScriptChat(page, watchRun(), {
        ...started(), title: 'DEMO config CR', ask: '/respond-to-review CR-100000001', reply: 'Revision 4 is up. I\'ll answer new comments as they come.',
      });
      const chat = message.getByTestId('workflow-run-card');
      await expect(chat).toHaveAttribute('aria-label', 'Workflow respond-to-review, waiting');
      await expect(chat.getByTestId('workflow-stage-row').nth(1)).toHaveAttribute('data-mark', 'stopped');
      await expect(chat.getByTestId('workflow-now')).toHaveText(/^Waiting: a new reviewer comment on CR-100000001 · next check in [23]m$/);
      await chat.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`${layout}-watch-chat-card.png`), animations: 'disabled' });

      const { card } = await openDrawerCard(page, message);
      await expect(card.locator('.bgw-stage').nth(1)).toHaveAttribute('data-stage-state', 'watch');
      const wait = card.getByTestId('workflow-node').filter({ hasText: 'CR-100000001' });
      await wait.getByRole('button').first().click();
      const detail = card.getByTestId('workflow-node-detail');
      await expect(detail).toContainText(/Checked 2m ago · next in [23]m/);
      await expect(detail.getByRole('link', { name: 'a new reviewer comment on CR-100000001 ↗' })).toHaveAttribute('href', 'https://reviews.example.org/reviews/CR-100000001');
      await expect(detail).toContainText('14 checks · gives up in 22h 4');
      await page.screenshot({ path: info.outputPath(`${layout}-watch-drawer-card.png`), animations: 'disabled' });
      await detail.getByRole('button', { name: 'Check now' }).click();
      await detail.getByRole('button', { name: 'Stop waiting' }).click();
      await expect.poll(() => requests.filter((entry) => entry.command === 'action').map((entry) => [entry.path, entry.body])).toEqual([
        [`/workflow-runs/${RUN_ID}/actions`, { action: 'check_wait', nodeId: 'w2' }],
        [`/workflow-runs/${RUN_ID}/actions`, { action: 'stop_wait', nodeId: 'w2' }],
      ]);

      feed.set(watchRun(true));
      await expect(card.getByTestId('background-work-head')).toContainText('Paused');
      await expect(card).toContainText('Authentication expired · checks paused, 22h 48m left kept');
      // The person has another seat open here: it stays, and the wait's own turns yellow.
      const paused = chat.getByTestId('workflow-stage-seat').filter({ hasText: 'Paused: CR-100000001' });
      await expect(paused).toHaveAttribute('data-mark', 'waiting');
      // Paused, the wait can still be checked once the user signed in again, or given up.
      await expect(detail.getByRole('button', { name: 'Check now' })).toBeVisible();
      await expect(detail.getByRole('button', { name: 'Stop waiting' })).toBeVisible();
      await page.screenshot({ path: info.outputPath(`${layout}-watch-auth.png`), animations: 'disabled' });
      await page.getByRole('dialog', { name: 'Background work' }).getByRole('button', { name: 'Close' }).click();
      await paused.click();
      await expect(chat).toContainText('Paused: Authentication expired · the 22h 48m left resumes after you sign in');
      expect(errors).toEqual([]);
    });

    for (const [kind, ask] of Object.entries(ASKS)) {
      test(`what needs you: ${kind} asks at the bottom of the pane and of its page in Background work (U3, U4)`, async ({ page }, info) => {
        const waiting = reviewRun({ approvals: [ask.approval] });
        const { message, requests, errors } = await openScriptChat(page, waiting, {
          ...started(), next: { answer: () => reviewRun({ approvals: [] }) },
        });
        const chat = message.getByTestId('workflow-run-card');
        await expect(chat.getByTestId('workflow-stage-row').nth(1)).toHaveAttribute('data-mark', 'waiting');
        await expect(chat).toContainText(`Waiting for you: ${ask.approval.title}`);
        await expect(chat.getByRole('button', { name: ask.approval.options[0].name, exact: true })).toHaveCount(0);
        // The pane's bottom slot, where a command's approval is answered too.
        const slot = page.locator('[data-permission-slot]').getByRole('group', { name: ask.group });
        await expect(slot).toContainText(`${ask.approval.title} ${ask.source}`);
        await expect(slot.getByRole('button')).toHaveText(ask.approval.options.map((option) => option.name));
        await page.screenshot({ path: info.outputPath(`${layout}-ask-${kind}-chat.png`), animations: 'disabled' });

        const { drawer } = await openDrawerCard(page, message);
        const bar = drawer.getByTestId('background-work-ask');
        await expect(bar.getByRole('group', { name: ask.approval.title })).toContainText(ask.asks);
        await page.screenshot({ path: info.outputPath(`${layout}-ask-${kind}-drawer.png`), animations: 'disabled' });
        await approvalArmed(page);
        await bar.getByRole('button', { name: ask.approval.options[0].name }).click();
        await expect.poll(() => requests.filter((entry) => entry.command === 'answer').map((entry) => [entry.path, entry.body]))
          .toEqual([[`/workflow-runs/${RUN_ID}/approvals/${ask.approval.id}`, { optionId: ask.approval.options[0].optionId }]]);
        await expect(bar).toHaveCount(0);
        // Answered in the drawer, it is gone from the pane.
        await expect(slot).toHaveCount(0);
        expect(errors).toEqual([]);
      });
    }

    test('a pipeline fans out: each file in its own worktree, the done ones folded, a failure kept to its file (U7)', async ({ page }, info) => {
      const { message, errors } = await openScriptChat(page, migrateRun(), {
        ...started({ status: 'workflow_started', runId: RUN_ID, revision: 1 }), title: 'Caller migration',
        ask: '/migrate-callers 把 retryPayment 都换成 retryWithKey', reply: 'Found 14 callers. Each is being changed in its own worktree.',
      });
      const chat = message.getByTestId('workflow-run-card');
      await expect(chat).toContainText('9 of 14');
      const tile = chat.getByRole('button', { name: 'In progress: Change each, 9 done, 4 running, 1 failed' });
      await expect(tile).toHaveAttribute('aria-expanded', 'true');
      await expect(tile.locator('.wf-face')).toHaveCount(14);
      await expect(chat.getByTestId('workflow-stage-agent').first()).toHaveText(/^invoice\.ts: failed, Tests failed after the edit/);
      await expect(chat).toContainText('9 done');
      const { card, drawer } = await openDrawerCard(page, message);
      expect(await stages(card)).toEqual(['Find callers: done', 'Change each: running', 'Fix failures: queued']);
      // One tick per file, and the done ones folded.
      const change = card.locator('[data-stage-name="Change each"]');
      await expect(change.getByTestId('workflow-stage')).toContainText('9 of 14');
      await expect(change.locator('.bgw-ticks > i')).toHaveCount(14);
      await expect(change.locator('.bgw-ticks > i[data-state="failed"]')).toHaveCount(1);
      await expect(card.getByTestId('workflow-done-fold')).toHaveText(/^9 done/);
      const failed = card.locator('[data-testid="workflow-node"][data-node-status="failed"]');
      await expect(failed).toHaveCount(1);
      await expect(failed).toContainText('invoice.ts');
      await page.screenshot({ path: info.outputPath(`${layout}-fanout-drawer.png`), animations: 'disabled' });
      // Why it failed is inside it.
      await failed.click();
      await expect(drawer.getByTestId('background-work-step')).toContainText('Tests failed after the edit (3 of 41)');
      expect(errors).toEqual([]);
    });

    test('a recipe run this time with other args, or started by an agent, says so on the card without stopping (U10, U19)', async ({ page }, info) => {
      const run = reviewRun({ overrides: ['This run allows up to 5 rounds instead of 3'], startedBy: { by: 'agent', recipe: 'review-loop', model: 'Opus 5.5' } });
      const { message, errors } = await openScriptChat(page, run, { ...started(), ask: '/review-loop 支付重试设计，这次最多 5 轮', reply: 'Running /review-loop with up to 5 rounds this time.' });
      const chat = message.getByTestId('workflow-run-card');
      await expect(chat.getByTestId('workflow-override')).toHaveText('This run allows up to 5 rounds instead of 3');
      await chat.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`${layout}-recipe-overrides-chat.png`), animations: 'disabled' });
      const { card } = await openDrawerCard(page, message);
      await expect(card.getByTestId('workflow-override')).toHaveText('This run allows up to 5 rounds instead of 3');
      await expect(card.getByTestId('background-work-meta')).toContainText('Opus 5.5 started your /review-loop');
      expect(errors).toEqual([]);
    });

    test('a step\'s Agent Run has no line of its own: only the workflow\'s cards show it (U11)', async ({ page }, info) => {
      const step = agentRun('ar_codex', 'Review the payment retry design', { workflowRunId: RUN_ID, parentToolCallId: null });
      const own = agentRun('ar_own', 'Check the retry metrics', {
        status: AgentRunStatus.Completed, activeAttemptId: null, completedAt: Date.now(), parentToolCallId: 'toolu_own', title: 'Check the retry metrics',
      });
      const { message, errors } = await openScriptChat(page, reviewRun(), { ...started(), agentRuns: [step, own] });
      // The control: a Run the reply delegated by itself is a subagent line in the reply.
      await expect(message.getByTestId('subagent-card').filter({ hasText: 'Check the retry metrics' })).toBeVisible();
      await expect(message.getByTestId('subagent-card')).toHaveCount(1);
      await expect(message.getByTestId('agent-run-card')).toHaveCount(0);
      await expect(message.getByTestId('workflow-run-card')).toBeVisible();
      if (layout === 'desktop') {
        // Runs are their conversations' own: the sidebar lists none.
        await page.getByRole('tablist', { name: 'Sidebar view' }).getByRole('tab', { name: /^Recent/ }).click();
        await expect(page.getByRole('region', { name: 'Agent runs activity' })).toHaveCount(0);
      }
      await page.screenshot({ path: info.outputPath(`${layout}-step-run-no-card.png`), animations: 'disabled' });
      // The step is in the workflow's own card, with a way to open its Run (U2).
      const { card } = await openDrawerCard(page, message);
      await expect(card.getByTestId('workflow-node').filter({ hasText: 'GPT-6.1 sol' })).toHaveCount(1);
      expect(errors).toEqual([]);
    });
  });
}
