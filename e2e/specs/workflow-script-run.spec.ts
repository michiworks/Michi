import { test, expect, type Locator } from '@playwright/test';
import type { WorkflowApprovalDto } from '../../shared/src';
import { AgentRunStatus } from 'michi-shared';
import {
  LAYOUTS, RUN_ID, RUN_WORKFLOW, agentRun, migrateRun, openDrawerCard, openScriptChat, reviewRun, toolOutput, useLayout, watchRun,
} from '../fixtures/workflowScriptFixtures';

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

const stageLabels = (card: Locator) => card.getByTestId('workflow-stage').evaluateAll((items) => items.map((item) => item.getAttribute('aria-label')));

const ASKS: Record<'tool' | 'question' | 'budget' | 'diverged', { approval: WorkflowApprovalDto; heading: string; group: string; source: string }> = {
  tool: {
    approval: { id: 'ap_tool', nodeId: 'r2k', title: 'Run gh pr view 123', detail: 'gh pr view 123', requestedAt: Date.now(), options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' }] },
    heading: 'Needs your approval', group: 'Approval needed: Run gh pr view 123', source: 'Sonnet 5',
  },
  question: {
    approval: { id: 'ap_gate', kind: 'question', title: 'Both reviewers approved draft v3. Take it?', requestedAt: Date.now(), options: [{ optionId: 'take', name: 'Take it' }, { optionId: 'more', name: 'One more round' }] },
    heading: 'Needs your answer', group: 'Answer needed: Both reviewers approved draft v3. Take it?', source: 'the script asks',
  },
  budget: {
    approval: { id: 'ap_budget', kind: 'budget', title: 'This run used its 3.0M tokens', detail: 'Paused before Revise · round 3. Nothing new starts until you choose.', requestedAt: Date.now(), options: [{ optionId: 'more', name: '+50% and continue' }, { optionId: 'stop', name: 'Stop', kind: 'reject_once' }] },
    heading: 'Needs you', group: 'Decision needed: This run used its 3.0M tokens', source: 'budget',
  },
  diverged: {
    approval: { id: 'ap_replay', kind: 'diverged', title: 'This run took a different path after Michi updated', detail: 'Step 6 asks Sonnet 5 for a review the log does not have; 2 logged results went unused.', requestedAt: Date.now(), options: [{ optionId: 'new', name: 'Run the new steps' }, { optionId: 'stop', name: 'Stop', kind: 'reject_once' }] },
    heading: 'Needs you', group: 'Decision needed: This run took a different path after Michi updated', source: 'replay',
  },
};

for (const layout of LAYOUTS) {
  test.describe(layout, () => {
    useLayout(layout);

    test('running: runtimes, tokens against the limit, the recipe, numbered stages; a step opens its own branch (U1, U2, U8, U9, U10, U14, B)', async ({ page }, info) => {
      const { message, errors } = await openScriptChat(page, reviewRun(), started());
      const chat = message.getByTestId('workflow-run-card');
      await expect(chat.getByTestId('workflow-runtimes')).toHaveText('ClaudeCodexKiro');
      await expect(chat).toContainText('1.12M / 3M tokens');
      await expect(chat.getByTestId('workflow-started-by')).toHaveText('Started from /review-loop');
      await expect(chat.getByTestId('workflow-now')).toHaveText('❯GPT-6.1 solReading src/payments/retry.ts');
      await expect(chat.getByTestId('workflow-now-step').locator('.wf-rt-dot')).toHaveCount(1);
      await chat.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`${layout}-run-chat-card.png`), animations: 'disabled' });

      const { card } = await openDrawerCard(page, message);
      expect(await stageLabels(card)).toEqual(['1. Draft, done', '2. Review, running, 2/3', '3. Revise, queued', '4. Decide, queued']);
      await expect(card.getByTestId('workflow-runtimes')).toHaveText('ClaudeCodexKiro');
      await expect(card.getByTestId('workflow-started-by')).toHaveText('Started from /review-loop · Settings › Workflows');
      const rows = card.getByTestId('workflow-node');
      await expect(rows.filter({ hasText: 'Sonnet 5' })).toContainText('APPROVED');
      await rows.filter({ hasText: 'GPT-6.1 sol' }).getByRole('button').first().click();
      const detail = card.getByTestId('workflow-node-detail');
      await expect(detail).toContainText('Agent Run');
      await expect(detail.getByRole('button', { name: 'Open run ›' })).toBeVisible();
      await page.screenshot({ path: info.outputPath(`${layout}-run-drawer-card.png`), animations: 'disabled' });

      await card.getByRole('button', { name: 'Log 3' }).click();
      await expect(card.getByRole('list', { name: 'Workflow messages' })).toContainText('Resumed after the backend restarted · 7 steps kept, none rerun');

      await card.getByRole('button', { name: /^1\. Draft/ }).click();
      await card.getByTestId('workflow-node').filter({ hasText: 'Opus 5.5' }).getByRole('button').first().click();
      await card.getByRole('button', { name: 'Open branch ›' }).click();
      await expect(page.locator('.terminal-pane[data-node-id="wf-branch"]')).toBeVisible();
      expect(errors).toEqual([]);
    });

    test('waiting on a CR is grey and says what and when; Check now and Stop waiting reach the run; Authentication expired pauses it (U5)', async ({ page }, info) => {
      const { message, errors, feed, requests } = await openScriptChat(page, watchRun(), {
        ...started(), title: 'DEMO config CR', ask: '/respond-to-review CR-100000001', reply: 'Revision 4 is up. I\'ll answer new comments as they come.',
      });
      const chat = message.getByTestId('workflow-run-card');
      await expect(chat).toHaveAttribute('aria-label', 'Workflow respond-to-review, waiting');
      await expect(chat.locator('.run-chip')).toContainText('Waiting');
      await expect(chat.locator('.term-dot-i--run')).toHaveCount(0);
      await expect(chat.getByTestId('workflow-now')).toHaveText(/^◷Waitinga new reviewer comment on CR-100000001 · next check in [23]m$/);
      await chat.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`${layout}-watch-chat-card.png`), animations: 'disabled' });

      const { card } = await openDrawerCard(page, message);
      await expect(card.getByTestId('background-workflow-status')).toHaveAttribute('data-chip', 'waiting');
      await expect(card.getByTestId('workflow-stage').nth(1)).toHaveAttribute('data-stage-state', 'watch');
      const wait = card.getByTestId('workflow-node').filter({ hasText: 'CR-100000001' });
      await expect(wait).toContainText(/Checked 2m ago · next in [23]m/);
      await wait.getByRole('button').first().click();
      const detail = card.getByTestId('workflow-node-detail');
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
      await expect(card.getByTestId('background-workflow-status')).toHaveAttribute('data-chip', 'paused');
      await expect(card).toContainText('Authentication expired · checks paused, 22h 48m left kept');
      await expect(chat.getByTestId('workflow-now')).toHaveText('◷PausedAuthentication expired · the 22h 48m left resumes after you sign in');
      // Paused, the wait can still be checked once the user signed in again, or given up.
      await expect(detail.getByRole('button', { name: 'Check now' })).toBeVisible();
      await expect(detail.getByRole('button', { name: 'Stop waiting' })).toBeVisible();
      await page.screenshot({ path: info.outputPath(`${layout}-watch-auth.png`), animations: 'disabled' });
      expect(errors).toEqual([]);
    });

    for (const [kind, ask] of Object.entries(ASKS)) {
      test(`what needs you: ${kind} asks on the chat card and under "${ask.heading}" in Background work (U3, U4)`, async ({ page }, info) => {
        const waiting = reviewRun({ approvals: [ask.approval] });
        const { message, requests, errors } = await openScriptChat(page, waiting, {
          ...started(), next: { answer: () => reviewRun({ approvals: [] }) },
        });
        const chat = message.getByTestId('workflow-run-card');
        await expect(chat.locator('.run-chip')).toContainText('Needs you');
        const group = chat.getByRole('group', { name: ask.group });
        await expect(group).toContainText(ask.source);
        await chat.scrollIntoViewIfNeeded();
        await page.screenshot({ path: info.outputPath(`${layout}-ask-${kind}-chat.png`), animations: 'disabled' });

        const { card, drawer } = await openDrawerCard(page, message);
        await expect(card.getByTestId('workflow-approvals')).toContainText(ask.heading);
        await page.screenshot({ path: info.outputPath(`${layout}-ask-${kind}-drawer.png`), animations: 'disabled' });
        await card.getByTestId('workflow-approvals').getByRole('button', { name: ask.approval.options[0].name }).click();
        await expect.poll(() => requests.filter((entry) => entry.command === 'answer').map((entry) => [entry.path, entry.body]))
          .toEqual([[`/workflow-runs/${RUN_ID}/approvals/${ask.approval.id}`, { optionId: ask.approval.options[0].optionId }]]);
        await expect(drawer.getByTestId('workflow-approvals')).toHaveCount(0);
        expect(errors).toEqual([]);
      });
    }

    test('a pipeline fans out: each file in its own worktree, the done ones folded, a failure kept to its file (U7)', async ({ page }, info) => {
      const { message, errors } = await openScriptChat(page, migrateRun(), {
        ...started({ status: 'workflow_started', runId: RUN_ID, revision: 1 }), title: 'Caller migration',
        ask: '/migrate-callers 把 retryPayment 都换成 retryWithKey', reply: 'Found 14 callers. Each is being changed in its own worktree.',
      });
      const chat = message.getByTestId('workflow-run-card');
      await expect(chat).toContainText('1 failed');
      await expect(chat.getByTestId('workflow-now')).toContainText('agents:');
      const { card } = await openDrawerCard(page, message);
      expect(await stageLabels(card)).toEqual(['1. Find callers, done', '2. Change each, running, 9/14, 1 failed', '3. Fix failures, queued']);
      // Its band draws one segment per file; its outputs open on Show outputs, the done ones folded.
      await expect(card.getByTestId('workflow-stage-counts')).toContainText('1 failed');
      await card.getByTestId('workflow-outputs-toggle').click();
      await expect(card.getByTestId('workflow-done-fold')).toHaveText(/^9 done/);
      const failed = card.locator('[data-testid="workflow-node"][data-node-status="failed"]');
      await expect(failed).toHaveCount(1);
      await expect(failed).toContainText('invoice.ts');
      await expect(failed).toContainText('Tests failed after the edit (3 of 41)');
      await page.screenshot({ path: info.outputPath(`${layout}-fanout-drawer.png`), animations: 'disabled' });
      expect(errors).toEqual([]);
    });

    test('a recipe run this time with other args, or started by an agent, says so on the card without stopping (U10, U19)', async ({ page }, info) => {
      const run = reviewRun({ overrides: ['This run allows up to 5 rounds instead of 3'], startedBy: { by: 'agent', recipe: 'review-loop', model: 'Opus 5.5' } });
      const { message, errors } = await openScriptChat(page, run, { ...started(), ask: '/review-loop 支付重试设计，这次最多 5 轮', reply: 'Running /review-loop with up to 5 rounds this time.' });
      const chat = message.getByTestId('workflow-run-card');
      await expect(chat.getByTestId('workflow-override')).toHaveText('This run allows up to 5 rounds instead of 3');
      await expect(chat.getByTestId('workflow-started-by')).toHaveText('Opus 5.5 started your /review-loop');
      await chat.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`${layout}-recipe-overrides-chat.png`), animations: 'disabled' });
      const { card } = await openDrawerCard(page, message);
      await expect(card.getByTestId('workflow-override')).toHaveText('This run allows up to 5 rounds instead of 3');
      await expect(card.getByTestId('workflow-started-by')).toHaveText('Opus 5.5 started your /review-loop · Settings › Workflows');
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
