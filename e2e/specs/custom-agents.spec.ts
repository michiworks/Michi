import { expect, test } from '@playwright/test';
import { bootWithWorkspace, createCustomAgentsMockController, installMockApi } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';

test.describe('Custom Agents release flow', () => {
  test('saved Agent → primary Agent → durable Runs → conversion actions', async ({ page }) => {
    test.setTimeout(60_000);
    const agents = createCustomAgentsMockController();
    await installMockApi(page, {
      custom: (route) => agents.handle(route),
      streamEvents: [
        { event: 'turn_start', data: { turnId: 'turn-e2e', assistantId: 'assistant-e2e', nodeId: 'mock-parent-node', userText: 'Delegate the work', startedAt: 1 } },
        { event: 'chunk', data: { text: 'I delegated two durable Agent Runs.' } },
        { event: 'done', data: { stopReason: 'end_turn', persisted: true, completedAt: 2 } },
      ],
    });
    await bootWithWorkspace(page, 'Custom Agents E2E');

    // The mock backend already has an enabled Agent; Home's composer offers it.
    const switchAgent = page.locator('[title*="Switch agent"]').first();
    await switchAgent.click();
    await page.getByText('E2E Implementer', { exact: true }).click();
    await expect(page.locator('[title="Switch agent — E2E Implementer"]')).toBeVisible();

    const composer = page.locator(COMPOSER_EDITOR).first();
    await composer.fill('Delegate the work');
    await page.getByRole('button', { name: /Send \(Enter\)/ }).click();
    await expect(page.getByText('I delegated two durable Agent Runs.')).toBeVisible({ timeout: 5_000 });
    await expect.poll(() => agents.ensureSessionBodies.some((body) => body.agentDefinitionId === 'agent-e2e')).toBe(true);

    // Each Run the reply went on without has a seat in the card under it: no line, no card of its own, no Run pane.
    const rows = page.getByTestId('at-work-card').getByTestId('at-work-row');
    await expect(rows).toHaveCount(2);
    await expect(page.getByTestId('agent-stack')).toHaveCount(0);
    await expect(page.getByTestId('agent-run-card')).toHaveCount(0);
    const saved = page.locator('[data-testid="at-work-row"][data-mark="done"]');
    await saved.click();
    await expect(page.locator('.at-work__words')).toContainText('Saved Agent completed');
    await expect(page.getByRole('group', { name: 'Permission request' })).toHaveCount(0);
    // On the desktop the pane's caption states its work; the top bar has no button over captions.
    const badge = page.getByTestId('pane-background-work-badge');
    await expect(badge).toHaveAccessibleName('Background work · Running 1');
    await expect(page.getByTestId('topbar-background-work')).toHaveCount(0);
    agents.denyWrite();
    const reason = 'The file is outside this Run’s worktree.';
    await expect(badge).toHaveAccessibleName(`Background work · Running 1 · Restricted 1 · Write · ${reason}`);
    await expect(page.getByText(/Waiting for parent approval|Parent agent · \d+:/)).toHaveCount(0);
    await expect(page.getByTestId('pending-interaction-actions')).toHaveCount(0);
    // A lock and its count; the word Restricted is in the tooltip.
    await expect(badge).toHaveText('1·1');
    await expect(badge.locator('svg')).toHaveCount(2);
    const desktop = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    // A phone has no captions: its top bar keeps the button, one glyph.
    const background = page.getByTestId('topbar-background-work');
    await expect(background).toHaveAccessibleName(`Background work · Running 1 · Restricted 1 · Write · ${reason}`);
    await expect(background.getByText('Restricted')).toBeHidden();
    await expect(background.locator('svg').last()).toBeVisible();
    const target = await background.boundingBox();
    expect(target?.width).toBeGreaterThanOrEqual(40);
    expect(target?.height).toBeGreaterThanOrEqual(40);
    await background.click();
    const drawer = page.getByRole('dialog', { name: 'Background work' });
    await drawer.getByTestId('background-work-row').filter({ hasText: 'Ephemeral fallback Run' }).click();
    await expect(drawer.getByTestId('background-work-restricted')).toContainText(reason);
    await expect(drawer.getByRole('button', { name: 'Stop' })).toBeVisible();
    await expect(drawer.getByRole('button', { name: /^(Allow|Deny)$/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await page.setViewportSize(desktop);
    await page.screenshot({ path: test.info().outputPath('agent-run-lines.png'), animations: 'disabled' });
    agents.complete();
    // With every Run done the card goes, and the reply's own lines stand again: two side by side in one stack.
    await expect(page.getByTestId('at-work-card')).toHaveCount(0);
    const stackLine = page.getByTestId('agent-stack').locator('button.agent-line').first();
    await expect(stackLine).toContainText('2 agents');
    await stackLine.click();
    const done = page.getByTestId('subagent-card').filter({ hasText: 'Ephemeral fallback Run' });
    await expect(done).toBeVisible();
    // Nothing of the pane runs any more: its badge goes; the reply's lines and the drawer keep the Runs.
    await expect(badge).toHaveCount(0);

    // The line opens the Background work drawer on the Run, with what only a Run has.
    await done.locator('button[data-subagent-id]').click();
    const detail = page.getByTestId('background-work-agent');
    await expect(detail).toBeVisible();
    // Where it works is on its quiet last line; what it was refused stands above.
    await expect(detail.getByTestId('background-work-meta')).toContainText('Git worktree');
    const denied = detail.getByTestId('background-work-restricted');
    await expect(denied).toContainText('Write');
    await expect(denied).toContainText(reason);
    await page.screenshot({ path: test.info().outputPath('agent-run-drawer.png'), animations: 'disabled' });
    await expect(page.getByTestId('agent-run-pane')).toHaveCount(0);
    await drawer.getByRole('button', { name: 'Open as chat' }).click();
    await expect.poll(() => agents.openedRunIds).toEqual(['run-ephemeral']);
  });
});
