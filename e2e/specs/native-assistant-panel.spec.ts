import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { companionHead, openArea } from '../fixtures/shell';

/**
 * DESIGN-v2 §1.2: one panel, one conversation, reached the same way in every
 * area. ⌘J opens it on Chat (⇧⌘J on Today) and closes it from inside; ⌘W in
 * it closes it; an Esc on the page leaves a docked panel alone and closes one
 * that covers a narrow window. Pages and Scheduled have no window of their own.
 */

const previousAnswer = 'Start with the desktop acceptance checks, then confirm the release notes.';

async function boot(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  let current = 'old';
  const resets: unknown[] = [];
  const runs = { runtimeId: 'mock', providerId: null, modelId: null, reasoning: null };
  const assistantInfo = () => ({
    nodeId: `assistant-${current}`, treeId: `tree-${current}`, workspaceId: 'ws-assistant',
    settings: runs, conversation: runs, conversationFollowsGlobal: true, supportedRuntimes: ['mock'],
  });
  const messages = [
    { id: 'question-old', node_id: 'assistant-old', role: 'user', seq: 0, content: 'What should I focus on next?' },
    { id: 'answer-old', node_id: 'assistant-old', role: 'assistant', seq: 1, content: previousAnswer },
  ];
  const ids = () => (current === 'old' ? ['old'] : ['old', 'new']);
  const assistantWorkspace = () => ({
    workspace: { id: 'ws-assistant', name: 'Assistant', created_at: 1, settings: JSON.stringify({ system: 'assistant' }), active_tree_id: `tree-${current}` },
    trees: ids().map(id => ({ id: `tree-${id}`, workspace_id: 'ws-assistant', root_node_id: `assistant-${id}`, name: 'Assistant', created_at: 1, archived_at: id === 'old' && current === 'new' ? 2 : null })),
    nodes: ids().map(id => ({ id: `assistant-${id}`, workspace_id: 'ws-assistant', tree_id: `tree-${id}`, kind: 'chat', title: 'Assistant', runtime_id: 'mock', status: 'idle', created_at: 1 })),
    messages, edges: [], contexts: [], artifacts: [],
  });
  await page.addInitScript(() => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1 }));
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:companion:opened', '1');
  });
  await installMockApi(page, {
    workspaces: [{ workspace: { id: 'ws-work', name: 'Work', created_at: 1 }, trees: [], nodes: [], edges: [], messages: [], contexts: [], artifacts: [] }, assistantWorkspace()],
    custom: async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/assistant') { await route.fulfill({ json: assistantInfo() }); return true; }
      if (path === '/api/assistant/reset') {
        resets.push(route.request().postDataJSON());
        current = 'new';
        await route.fulfill({ json: assistantInfo() });
        return true;
      }
      if (path === '/api/workspaces/ws-assistant') { await route.fulfill({ json: assistantWorkspace() }); return true; }
      if (path.includes('/api/workspaces/ws-assistant/trees/') && path.endsWith('/messages')) {
        await route.fulfill({ json: { messages: path.includes('tree-old') ? messages : [] } });
        return true;
      }
      return false;
    },
  });
  await page.goto('/');
  await expect(page.locator('.home-page')).toBeVisible();
  const panel = page.getByRole('complementary', { name: 'Michi', exact: true });
  return { errors, resets, panel, editor: panel.locator('.terminal-composer [contenteditable="true"]') };
}

/** Focus back on the page, outside the panel. */
const focusPage = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

test('⌘J and ⇧⌘J open the one panel in every area; ⌘J, ⌘W and Esc in it close it, and an Esc on the page leaves it docked', async ({ page }) => {
  const { errors, panel, editor } = await boot(page);
  await expect(panel).toHaveCount(0);

  // Closed: ⌘J opens it on Chat, on the one conversation.
  await page.keyboard.press('ControlOrMeta+j');
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute('data-layout', 'docked');
  await expect(companionHead(page).getByRole('tab', { name: /Chat/ })).toHaveAttribute('aria-selected', 'true');
  await expect(panel.getByText(previousAnswer)).toBeVisible();
  // Focus already in it: ⌘J closes it.
  await companionHead(page).getByRole('tab', { name: /Chat/ }).focus();
  await page.keyboard.press('ControlOrMeta+j');
  await expect(panel).toHaveCount(0);

  // ⇧⌘J opens it on Today.
  await page.keyboard.press('ControlOrMeta+Shift+J');
  await expect(companionHead(page).getByRole('tab', { name: /Today/ })).toHaveAttribute('aria-selected', 'true');
  // Open with focus on the page: ⌘J closes it all the same (owner 2026-12-10).
  await focusPage(page);
  await page.keyboard.press('ControlOrMeta+j');
  await expect(panel).toHaveCount(0);
  // Closed: ⌘J opens it on Chat with focus on its tab, not in the composer (owner 2026-12-20).
  await page.keyboard.press('ControlOrMeta+j');
  await expect(companionHead(page).getByRole('tab', { name: /Chat/ })).toHaveAttribute('aria-selected', 'true');
  await expect(companionHead(page).getByRole('tab', { name: /Chat/ })).toBeFocused();
  await expect(editor).not.toBeFocused();

  // ⌘W with focus in the panel closes the panel, not the page under it.
  await page.keyboard.press('ControlOrMeta+w');
  await expect(panel).toHaveCount(0);
  await expect(page.locator('.home-page')).toBeVisible();

  // Docked, an Esc on the page is the page's: the panel stays. An Esc in it closes it.
  await page.keyboard.press('ControlOrMeta+j');
  await expect(panel).toBeVisible();
  await focusPage(page);
  await page.keyboard.press('Escape');
  await expect(panel).toBeVisible();
  await companionHead(page).getByRole('tab', { name: /Chat/ }).focus();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);

  // Pages has no window of its own: ⌘J opens the same panel there, and it stays across areas.
  await openArea(page, 'spaces');
  await expect(page.locator('main.spaces-home')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+j');
  await expect(panel).toBeVisible();
  await expect(panel.getByText(previousAnswer)).toBeVisible();
  await openArea(page, 'scheduled');
  await expect(panel).toBeVisible();
  await companionHead(page).getByRole('button', { name: 'Close Michi', exact: true }).click();
  await expect(panel).toHaveCount(0);

  // Scheduled's one line at the bottom ("What should run, and when?", owner 2026-12-23; it replaced Create with
  // agent) opens the panel too, no window of its own.
  await page.getByRole('textbox', { name: 'Describe a new job' }).fill('Every weekday at 9, summarize my CRs');
  await page.keyboard.press('Enter');
  await expect(panel).toBeVisible();
  await expect(companionHead(page).getByRole('tab', { name: /Chat/ })).toHaveAttribute('aria-selected', 'true');
  await expect(panel.getByText(previousAnswer)).toBeVisible();

  // A narrow window lays the panel over the page: there an Esc on the page closes it first.
  await page.setViewportSize({ width: 600, height: 800 });
  await expect(panel).toHaveAttribute('data-layout', 'overlay');
  await focusPage(page);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('the palette names the agent: Ask <name>, <name>: New conversation starts over', async ({ page }) => {
  const { errors, resets, panel } = await boot(page);

  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByPlaceholder('Find or do anything').fill('Michi');
  for (const label of ['Ask Michi', 'Michi: Today', 'Michi: Check now', 'Michi: New conversation', 'Michi: Settings']) {
    await expect(palette.getByText(label, { exact: true })).toBeVisible();
  }

  // New conversation: the one conversation starts over, the old one goes to History, the panel shows it.
  await palette.getByPlaceholder('Find or do anything').fill('Michi');
  await palette.getByText('Michi: New conversation', { exact: true }).click();
  await expect(panel).toBeVisible();
  await expect.poll(() => resets).toEqual([{ nodeId: 'assistant-old' }]);
  await expect(panel.getByText(previousAnswer)).toHaveCount(0);

  // Ask <name> opens it on Chat.
  await companionHead(page).getByRole('button', { name: 'Close Michi', exact: true }).click();
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await palette.getByPlaceholder('Find or do anything').fill('Ask Michi');
  await palette.getByText('Ask Michi', { exact: true }).click();
  await expect(companionHead(page).getByRole('tab', { name: /Chat/ })).toHaveAttribute('aria-selected', 'true');
  expect(errors).toEqual([]);
});
