import { test, expect } from '@playwright/test';
import { LAYOUTS, RUN_ID, RUN_WORKFLOW, migrateRun, openDrawerCard, openScriptChat, reviewRun, toolOutput, useLayout } from '../fixtures/workflowScriptFixtures';
import { openThreadFromSidebar } from '../fixtures/shell';

/**
 * A script workflow once it ended (mock page 6): what its writing steps
 * changed in their worktrees, counted on the run's one line in the chat and
 * listed in Background work and the run's pane as a box (U12), with a step that
 * conflicted listed by itself. Apply to this checkout sends
 * POST /workflow-scripts/:runId/apply and shows what went in and what was
 * left out; Discard sends .../discard; Review diff opens the Review pane on
 * this checkout. A finished script that is not saved offers Save as /name
 * (U13): This repo or Just me, then Save sends POST /workflows/save with
 * the run, and the card says how to run it next time. Every moment runs on
 * a desk and on a phone; the run's pane on a desk.
 */

const ended = {
  tool: RUN_WORKFLOW, output: toolOutput({ status: 'workflow_started', runId: RUN_ID, revision: 1 }), title: 'Caller migration',
  ask: '/migrate-callers 把 retryPayment 都换成 retryWithKey',
  reply: 'All 14 files are changed and verified. invoice.ts failed its tests the first time, and Opus fixed it. The changes stay in their worktrees until you apply them.',
};

for (const layout of LAYOUTS) {
  test.describe(layout, () => {
    useLayout(layout);

    test('a finished run lists its worktrees\' changes, not applied yet (U12)', async ({ page }, info) => {
      const { message, errors } = await openScriptChat(page, migrateRun(true), ended);
      // Ended, the run is one line under the reply, not a card; the line keeps the changes count.
      const chat = message.getByTestId('workflow-run-line');
      await expect(chat).toHaveAttribute('data-status', 'completed');
      await expect(chat.getByRole('button')).toHaveAccessibleName(/^Done: Migrate callers 14 files, not applied yet/);
      await expect(chat.getByTestId('workflow-changes-line')).toHaveText('14 files, not applied yet');
      await expect(message.getByTestId('workflow-run-card')).toHaveCount(0);
      await chat.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`${layout}-end-chat-card.png`), animations: 'disabled' });

      const { card } = await openDrawerCard(page, message);
      const changes = card.getByTestId('workflow-changes');
      await expect(changes).toHaveAttribute('data-status', 'pending');
      await expect(card.getByRole('heading', { name: 'Changes 14 files' })).toBeVisible();
      await expect(changes.getByRole('list', { name: 'Changed files' }).getByRole('listitem')).toHaveText([
        'src/payments/capture.ts+14−11', 'src/payments/refund.ts+9−9', 'src/orders/checkout.ts+22−18', '11 more+181−160',
      ]);
      await expect(changes).toContainText('A step that conflicts is left out and listed here.');
      await changes.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`${layout}-end-drawer-changes.png`), animations: 'disabled' });
      expect(errors).toEqual([]);
    });

    test('Review diff opens the Review pane on this checkout (U12)', async ({ page }, info) => {
      const { message, errors } = await openScriptChat(page, migrateRun(true), ended);
      const { card } = await openDrawerCard(page, message);
      await card.getByTestId('workflow-changes').getByRole('button', { name: 'Review diff' }).click();
      await expect(page.locator('[data-pane-kind="review"]')).toBeAttached();
      await page.screenshot({ path: info.outputPath(`${layout}-end-review-diff.png`), animations: 'disabled' });
      expect(errors).toEqual([]);
    });

    test('Apply to this checkout puts the worktrees in; one that conflicts is listed and left out (U12)', async ({ page }, info) => {
      const base = migrateRun(true);
      const { message, requests, errors } = await openScriptChat(page, base, {
        ...ended,
        next: { apply: () => migrateRun(true, { revision: 8, changes: { ...base.changes!, status: 'conflict', conflicts: [{ agentRunId: 'ar_4', nodeId: 'f4', files: ['src/billing/invoice.ts'] }] } }) },
      });
      const { card } = await openDrawerCard(page, message);
      const changes = card.getByTestId('workflow-changes');
      await changes.getByRole('button', { name: 'Apply to this checkout' }).click();
      await expect.poll(() => requests.filter((entry) => entry.command === 'apply').map((entry) => entry.path)).toEqual([`/workflow-scripts/${RUN_ID}/apply`]);
      await expect(changes).toHaveAttribute('data-status', 'conflict');
      await expect(card.getByRole('heading', { name: 'Applied, except 1 conflict' })).toBeVisible();
      await expect(changes.getByTestId('workflow-change-conflicts')).toHaveText('invoice.tssrc/billing/invoice.ts');
      await expect(changes.getByRole('button', { name: 'Apply to this checkout' })).toHaveCount(0);
      await expect(message.getByTestId('workflow-changes-line')).toHaveText('applied, 1 step left out with conflicts');
      await changes.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`${layout}-end-applied-conflict.png`), animations: 'disabled' });
      expect(errors).toEqual([]);
    });

    test('Apply with nothing in the way says every file is in this checkout (U12)', async ({ page }, info) => {
      const base = migrateRun(true);
      const applied = await openScriptChat(page, base, { ...ended, next: { apply: () => migrateRun(true, { revision: 8, changes: { ...base.changes!, status: 'applied' } }) } });
      const { card } = await openDrawerCard(page, applied.message);
      await card.getByTestId('workflow-changes').getByRole('button', { name: 'Apply to this checkout' }).click();
      await expect(card.getByRole('heading', { name: 'Applied 14 files' })).toBeVisible();
      await expect(applied.message.getByTestId('workflow-changes-line')).toHaveText('14 files, applied');
      await page.screenshot({ path: info.outputPath(`${layout}-end-applied.png`), animations: 'disabled' });
      expect(applied.errors).toEqual([]);
    });

    test('Discard drops the worktrees\' changes (U12)', async ({ page }, info) => {
      const base = migrateRun(true);
      const { message, requests, errors } = await openScriptChat(page, base, {
        ...ended, next: { discard: () => migrateRun(true, { revision: 8, changes: { ...base.changes!, status: 'discarded' } }) },
      });
      const { card } = await openDrawerCard(page, message);
      const changes = card.getByTestId('workflow-changes');
      await changes.getByRole('button', { name: 'Discard…' }).click();
      const confirmation = page.getByRole('dialog', { name: 'Discard the changes?' });
      await expect(confirmation).toContainText('Deletes the 14 worktrees and their changes. This can’t be undone.');
      expect(requests.filter((entry) => entry.command === 'discard')).toEqual([]);
      const discard = confirmation.getByRole('button', { name: 'Discard 14 files' });
      await expect(discard).not.toBeFocused();
      await discard.click();
      await expect.poll(() => requests.filter((entry) => entry.command === 'discard').map((entry) => entry.path)).toEqual([`/workflow-scripts/${RUN_ID}/discard`]);
      await expect(card.getByRole('heading', { name: 'Discarded 14 files' })).toBeVisible();
      await expect(message.getByTestId('workflow-changes-line')).toHaveText('14 files, discarded');
      await page.screenshot({ path: info.outputPath(`${layout}-end-discarded.png`), animations: 'disabled' });
      expect(errors).toEqual([]);
    });

    test('a step that conflicted is listed by itself; the rest went in (U12)', async ({ page }, info) => {
      const base = migrateRun(true);
      const run = migrateRun(true, { changes: { ...base.changes!, status: 'conflict', conflicts: [{ agentRunId: 'ar_4', nodeId: 'f4', files: ['src/billing/invoice.ts'] }] } });
      const { message, errors } = await openScriptChat(page, run, ended);
      await expect(message.getByTestId('workflow-changes-line')).toHaveText('applied, 1 step left out with conflicts');
      const { card } = await openDrawerCard(page, message);
      const changes = card.getByTestId('workflow-changes');
      await expect(card.getByRole('heading', { name: 'Applied, except 1 conflict' })).toBeVisible();
      await expect(changes.getByTestId('workflow-change-conflicts')).toHaveText('invoice.tssrc/billing/invoice.ts');
      await changes.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`${layout}-end-conflict.png`), animations: 'disabled' });
      expect(errors).toEqual([]);
    });

    test('a finished script offers Save as /name; Save sends the run and the card says how to run it next time (U13)', async ({ page }, info) => {
      const finished = (save: NonNullable<ReturnType<typeof reviewRun>['save']>) => reviewRun({
        status: 'completed', endedAt: Date.now(), actions: [], startedBy: undefined, save, revision: save.saved ? 9 : 8,
        nodes: reviewRun().nodes.map((node) => (node.status === 'running' || node.status === 'queued' ? { ...node, status: 'completed' as const } : node)),
      });
      const { message, requests, errors } = await openScriptChat(page, finished({ name: 'review-loop' }), {
        ...ended, title: 'Payment retry design', reply: 'Done. Written to docs/payments-retry.md.',
        next: { save: () => finished({ name: 'review-loop', saved: { source: 'personal' } }) },
      });
      const { card } = await openDrawerCard(page, message);
      const row = card.getByTestId('workflow-save');
      await expect(row).toHaveAttribute('data-state', 'ask');
      await expect(row).toContainText('Save as/review-loop');
      await expect(row.getByRole('radio', { name: 'This repo' })).toBeChecked();
      await row.getByText('Just me', { exact: true }).click();
      await expect(row.getByRole('radio', { name: 'Just me' })).toBeChecked();
      await row.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`${layout}-end-save-row.png`), animations: 'disabled' });
      await row.getByRole('button', { name: 'Save' }).click();
      await expect.poll(() => requests.filter((entry) => entry.command === 'save').map((entry) => [entry.path, entry.body]))
        .toEqual([['/workflows/save', { workspaceId: 'wf-ws', source: 'personal', name: 'review-loop', runId: RUN_ID, expectedSha256: null }]]);
      await expect(card.getByTestId('workflow-save')).toHaveText('Saved for you. Run it with /review-loop');
      await page.screenshot({ path: info.outputPath(`${layout}-end-save-done.png`), animations: 'disabled' });
      expect(errors).toEqual([]);
    });

    test('a script saved as /name says how to run it next time (U13)', async ({ page }, info) => {
      const run = reviewRun({
        status: 'completed', endedAt: Date.now(), actions: [], startedBy: undefined, save: { name: 'review-loop', saved: { source: 'repo' } },
        result: '**Payment retry design · draft v3**\n\nEvery capture carries an idempotency key; retries honour Retry-After and stop after 2 minutes per order.',
        nodes: reviewRun().nodes.map((node) => (node.status === 'running' || node.status === 'queued' ? { ...node, status: 'completed' as const } : node)),
      });
      const { message, errors } = await openScriptChat(page, run, { ...ended, title: 'Payment retry design', reply: 'Done. Written to docs/payments-retry.md.' });
      const { card } = await openDrawerCard(page, message);
      await expect(card.getByTestId('workflow-save')).toHaveText('Saved in this repo. Run it with /review-loop');
      await expect(card.getByTestId('workflow-result')).toContainText('Payment retry design · draft v3');
      await page.screenshot({ path: info.outputPath(`${layout}-end-saved.png`), animations: 'disabled' });
      expect(errors).toEqual([]);
    });
  });
}

test('the run\'s pane names its runtimes and shows the changes (U1, U12)', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const { errors } = await openScriptChat(page, migrateRun(true), ended);
  // A workflow pane the window kept for the run (restored on reload; Open in the drawer is not wired here).
  await page.addInitScript((runId) => {
    const id = `pane:workflow-run:local:${runId}`;
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'wf-ws::wf-tree': ['wf-caller', id] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'wf-ws::wf-tree': 'wf-caller' }));
    sessionStorage.setItem('michi:panes:items:v1', JSON.stringify({ [id]: {
      id, kind: 'workflow-run', projectId: 'wf-ws', treeId: null, title: 'Workflow', createdAt: 1, backendConnectionId: 'local', runId,
    } }));
  }, RUN_ID);
  await page.reload();
  await openThreadFromSidebar(page, 'Caller migration');
  const pane = page.getByTestId('workflow-run-pane');
  await expect(pane).toBeVisible();
  await expect(pane.getByTestId('workflow-runtimes').first()).toHaveText('CodexClaude');
  await expect(pane.getByTestId('workflow-started-by')).toHaveText('Started from /migrate-callers');
  await expect(pane.getByTestId('workflow-changes')).toContainText('Changes · 14 files in 14 worktrees · not applied');
  await page.screenshot({ path: info.outputPath('end-pane.png'), animations: 'disabled' });
  expect(errors).toEqual([]);
});
