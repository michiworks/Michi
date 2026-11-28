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

    // Each Run is a subagent line in the reply that started it: no card, no Run pane.
    const lines = page.getByTestId('subagent-card');
    await expect(lines).toHaveCount(2);
    await expect(page.getByTestId('agent-run-card')).toHaveCount(0);
    const saved = lines.filter({ hasText: 'Saved Agent completed' });
    await expect(saved).toBeVisible();
    await expect(page.getByRole('group', { name: 'Permission request' })).toHaveCount(0);
    const background = page.getByTestId('topbar-background-work');
    await expect(background).toHaveAccessibleName('Background work · Running 1');
    agents.denyWrite();
    const reason = 'The file is outside this Run’s worktree.';
    await expect(background).toHaveAccessibleName(`Background work · Running 1 · Restricted 1 · Write · ${reason}`);
    await expect(page.getByText(/Waiting for parent approval|Parent agent · \d+:/)).toHaveCount(0);
    await expect(page.getByTestId('pending-interaction-actions')).toHaveCount(0);
    await expect(background.getByText('Restricted')).toBeVisible();
    const desktop = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(background.getByText('Restricted')).toBeHidden();
    await expect(background.locator('svg').last()).toBeVisible();
    const target = await background.boundingBox();
    expect(target?.width).toBeGreaterThanOrEqual(40);
    expect(target?.height).toBeGreaterThanOrEqual(40);
    await background.click();
    const drawer = page.getByRole('dialog', { name: 'Background work' });
    await drawer.getByRole('button', { name: 'Ephemeral fallback Run, Running · Restricted' }).click();
    await expect(drawer.getByRole('group', { name: 'Restricted' })).toContainText(reason);
    await expect(drawer.getByRole('button', { name: 'Stop' })).toBeVisible();
    await expect(drawer.getByRole('button', { name: /^(Allow|Deny)$/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await page.setViewportSize(desktop);
    await page.screenshot({ path: test.info().outputPath('agent-run-lines.png'), animations: 'disabled' });
    agents.complete();
    const done = lines.filter({ hasText: 'Ephemeral Agent completed using the existing test results' });
    await expect(done).toBeVisible();
    await expect(background).toHaveAccessibleName(`Background work · Done 2 · Restricted 1 · Write · ${reason}`);
    await expect(background.getByText('Done')).toBeVisible();

    // The line opens the Background work drawer on the Run, with what only a Run has.
    await done.locator('button[data-subagent-id]').click();
    const detail = page.getByTestId('subagent-detail').filter({ has: page.getByTestId('agent-run-detail-head') });
    await expect(detail).toBeVisible();
    await expect(detail.getByTestId('agent-run-detail-head')).toContainText('Git worktree');
    const denied = detail.getByRole('group', { name: 'Restricted' });
    await expect(denied).toContainText('Write');
    await expect(denied).toContainText(reason);
    await page.screenshot({ path: test.info().outputPath('agent-run-drawer.png'), animations: 'disabled' });
    await expect(page.getByTestId('agent-run-pane')).toHaveCount(0);
    await detail.getByRole('button', { name: 'Continue as branch' }).click();
    await expect.poll(() => agents.continuedRunIds).toEqual(['run-ephemeral']);
  });
});
