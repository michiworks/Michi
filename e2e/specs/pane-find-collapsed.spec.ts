import { test, expect } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';

/**
 * ⌘F finds text inside shut blocks (frontend/src/components/terminal/findFolds.ts):
 * a call's output inside a shut step, inside a shut tool group, inside a
 * finished turn's shut work fold, far above the view. It is counted while
 * every block stays shut and nothing of it shows; visiting it opens the
 * three blocks and scrolls to the hit, and they stay open once find closes.
 */

const NODE = 'find-node';
const FILLER = Array(8).fill('Each later answer runs long enough that the folded turn sits far above the view.').join(' ');

const bash = (id: string, output: string, at: number) => ({
  id, title: 'Bash', kind: 'bash', status: 'completed',
  inputJson: JSON.stringify({ command: `ls ${id}` }), output, startedAt: at, endedAt: at + 50,
});

/** Its work (a call, a note, a group of two calls) folds into one "Worked for" row above the answer. */
function foldedTurn() {
  const note = 'Two places could hold it.';
  const tools = [bash('w0', 'README.md', 1_000), bash('w1', 'index.ts', 1_100), bash('w2', 'src/components/HoverBar.tsx', 1_200)];
  const blocks = [
    { id: 'f0', kind: 'tool', toolCallId: 'w0', section: 'answer', rawOffset: 0 },
    { id: 'f1', kind: 'answer', rawText: note },
    { id: 'f2', kind: 'tool', toolCallId: 'w1', section: 'answer', rawOffset: note.length },
    { id: 'f3', kind: 'tool', toolCallId: 'w2', section: 'answer', rawOffset: note.length },
    { id: 'f4', kind: 'answer', rawText: 'Found the component.' },
  ];
  return {
    id: 'folded', node_id: NODE, role: 'assistant', seq: 2, content: `${note}Found the component.`,
    tool_calls: JSON.stringify(tools), blocks: JSON.stringify(blocks),
  };
}

const workspace = {
  workspace: { id: 'find-ws', name: 'Find', active_tree_id: 'find-tree', created_at: 1 },
  trees: [{ id: 'find-tree', workspace_id: 'find-ws', root_node_id: NODE, name: 'Find', created_at: 1, last_active_at: 1 }],
  nodes: [{ id: NODE, workspace_id: 'find-ws', tree_id: 'find-tree', kind: 'chat', title: 'Find', runtime_id: 'claude', status: 'idle', created_at: 1 }],
  edges: [], contexts: [],
  messages: [
    { id: 'q0', node_id: NODE, role: 'user', seq: 1, content: 'Where is the bar?' },
    foldedTurn(),
    ...[1, 2, 3, 4].flatMap((i) => [
      { id: `q${i}`, node_id: NODE, role: 'user', seq: i * 2 + 1, content: `Question ${i}` },
      { id: `a${i}`, node_id: NODE, role: 'assistant', seq: i * 2 + 2, content: FILLER },
    ]),
  ],
};

test('find counts a hit in shut blocks, and visiting it opens them and scrolls to it', async ({ page }) => {
  await installMockApi(page, { workspaces: [workspace] });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false })));
  await page.goto('/');
  await page.locator(`.terminal-sidebar [data-sidebar-row="${NODE}"]`).click();
  const pane = page.locator(`.terminal-pane[data-node-id="${NODE}"]`);
  const transcript = pane.locator('.terminal-pane__transcript');
  const folded = page.locator('[data-msg-id="folded"]');
  const work = folded.getByRole('button', { name: /Worked for/ });
  await expect(work).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(() => transcript.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
  const atEnd = await transcript.evaluate((el) => el.scrollTop);

  await page.evaluate((nodeId) => window.dispatchEvent(new CustomEvent('michi:open-pane-find', { detail: { nodeId } })), NODE);
  const input = pane.locator('.t-pane-find-input');
  await input.fill('hoverbar');
  const counter = pane.locator('.t-pane-find-counter');
  await expect(counter).toHaveText('1 / 1');
  // Counted, not shown: the blocks stay shut and the view stays put.
  const hit = folded.locator('.agent-line-payload__out', { hasText: 'HoverBar' });
  await expect(hit).toBeAttached();
  await expect(hit).toBeHidden();
  await expect(work).toHaveAttribute('aria-expanded', 'false');
  expect(await transcript.evaluate((el) => el.scrollTop)).toBe(atEnd);

  await input.press('Enter');
  await expect(counter).toHaveText('1 / 1');
  await expect(work).toHaveAttribute('aria-expanded', 'true');
  await expect(folded.locator('button[data-toolgroup-header]').last()).toHaveAttribute('aria-expanded', 'true');
  await expect(folded.locator('button.agent-line--step', { hasText: 'ls w2' })).toHaveAttribute('aria-expanded', 'true');
  await expect(hit).toBeVisible();
  await expect.poll(() => hit.evaluate((el) => {
    const view = el.closest('.terminal-pane__transcript')!.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return box.top >= view.top && box.bottom <= view.bottom;
  })).toBe(true);

  // Shut by hand while find still searches, it stays mounted, hidden; the
  // next visit opens it again with nothing of its slide-out left on it.
  await work.click();
  await expect(hit).toBeHidden();
  await expect(hit).toBeAttached();
  await input.press('Enter');
  await expect(work).toHaveAttribute('aria-expanded', 'true');
  await expect(hit).toBeVisible();
  await expect.poll(() => folded.evaluate((el) => [...el.querySelectorAll('.agent-line-body > *')]
    .filter((inner) => inner.getAnimations().length > 0 || getComputedStyle(inner).opacity !== '1').length)).toBe(0);

  await input.press('Escape');
  await expect(input).toHaveCount(0);
  await expect(work).toHaveAttribute('aria-expanded', 'true');
  await expect(hit).toBeVisible();
});
