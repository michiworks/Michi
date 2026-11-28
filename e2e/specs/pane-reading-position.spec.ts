import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

// A branch opening beside a pane narrows it: its text loses the single-pane
// cap and rewraps, and the browser can clamp scrollTop while it lays the pane
// out mid-commit. The reader stays where they were.

const PANE = '.terminal-dashboard > [data-node-id="root"]';
const TRANSCRIPT = `${PANE} .terminal-pane__transcript`;
const BRANCH_PANE = '.terminal-dashboard > [data-node-id]:not([data-node-id="root"])';
const ANSWER = 'Each conversation keeps its reading position when the column beside it changes and the text wraps again. '.repeat(14);

async function boot(page: Page, paneWidthMode: 'half' | 'fixed') {
  await installMockApi(page);
  await page.addInitScript(({ ANSWER, paneWidthMode }) => {
    localStorage.clear(); sessionStorage.clear();
    const messages = Array.from({ length: 16 }, (_, i) => [
      { id: `q${i}`, role: 'user', text: `Question ${i}`, toolCalls: [], createdAt: i * 2 + 1 },
      { id: `a${i}`, role: 'assistant', text: `Answer ${i}. ${ANSWER}`, toolCalls: [], createdAt: i * 2 + 2 },
    ]).flat();
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({ version: 6, activeProjectId: 'desk', nodes: {
      root: { nodeId: 'root', title: 'Migration plan', kind: 'chat', chatId: null, projectId: 'desk', status: 'idle', followUps: [], messagesLoaded: true, messages },
    }, projects: [{
      id: 'desk', name: 'Desk', createdAt: 1, chatIds: ['root'], activeTreeId: 'tree',
      trees: [{ id: 'tree', rootNodeId: 'root', name: 'Migration plan', createdAt: 1, lastActiveAt: 2 }], edges: [],
    }] }));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarView: 'structure', sidebarCollapsed: true,
      sidebarExpanded: { workspaces: { desk: true }, threads: {}, branches: {} }, paneWidthMode }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'desk::tree': ['root'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'desk::tree': 'root' }));
  }, { ANSWER, paneWidthMode });
  await page.goto('/');
  await openThreadFromSidebar(page, 'Migration plan');
  await expect(page.locator(TRANSCRIPT)).toBeVisible();
  // The older half mounts in idle batches; wait for all of it.
  await expect(page.locator(`${TRANSCRIPT} [data-msg-id="q0"]`)).toBeAttached();
}

async function branchFromComposer(page: Page) {
  const composer = page.locator(PANE).getByRole('textbox', { name: 'Message' });
  await composer.click();
  await composer.fill('A tangent');
  await page.locator(PANE).getByRole('button', { name: /^Branch(?! from here)/ }).click();
  await expect(page.locator(BRANCH_PANE)).toHaveCount(1);
  // The new pane slides in; let the strip settle.
  await page.waitForTimeout(600);
}

/** The message and character at the top line of the transcript. */
const topLine = (page: Page) => page.locator(TRANSCRIPT).evaluate((el) => {
  const column = el.firstElementChild!.getBoundingClientRect();
  const range = document.caretRangeFromPoint(column.left + column.width / 2, el.getBoundingClientRect().top + 6)!;
  return { message: range.startContainer.parentElement!.closest<HTMLElement>('[data-msg-id]')!.dataset.msgId, offset: range.startOffset };
});

test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: 1480, height: 1000 }); });

test('opening a branch keeps the line the reader was on', async ({ page }) => {
  await boot(page, 'fixed');
  // Halfway through an answer in the middle of the thread.
  await page.locator(TRANSCRIPT).evaluate((el) => {
    const answer = el.querySelector<HTMLElement>('[data-msg-id="a7"]')!.getBoundingClientRect();
    el.scrollTop += answer.top + answer.height / 2 - el.getBoundingClientRect().top;
  });
  await page.waitForTimeout(300);
  const before = await topLine(page);
  expect(before.message).toBe('a7');

  await branchFromComposer(page);

  const after = await topLine(page);
  expect(after.message).toBe('a7');
  // The pane is narrower, so the line holds fewer characters.
  expect(Math.abs(after.offset - before.offset)).toBeLessThan(120);
});

test('a pane read to its end stays at its end when a branch opens', async ({ page }) => {
  await boot(page, 'half');
  const fromEnd = () => page.locator(TRANSCRIPT).evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  await expect.poll(fromEnd).toBeLessThan(2);

  await branchFromComposer(page);

  expect(await fromEnd()).toBeLessThan(2);
});
