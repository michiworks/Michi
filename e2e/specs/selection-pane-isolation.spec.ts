import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

/**
 * Selecting in one pane must not sweep its neighbour in, and a click must not
 * mark the panes at all: `user-select` inherits and the typography plugin keys
 * its .prose rules on [class~=not-prose], so a mark on the strip or on the
 * pane around the selection recosts every message under it (measured: 14 s of
 * style recalc for one double click in a 600-message pane at 4x CPU).
 */
const A = 'Pane A answer sentence with words worth double clicking.';
const B = 'Pane B answer sentence a drag must never sweep into the selection.';

async function boot(page: Page) {
  await installMockApi(page);
  await page.addInitScript(({ a, b }) => {
    localStorage.clear(); sessionStorage.clear();
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, reduceMotion: true }));
    const said = (id: string, text: string) => [
      { id: `${id}-q`, role: 'user', text: 'A question.', toolCalls: [], createdAt: 1 },
      { id: `${id}-a`, role: 'assistant', text, toolCalls: [], createdAt: 2 },
    ];
    const nodes = {
      root: { nodeId: 'root', title: 'Root note', kind: 'chat', chatId: null, projectId: 'w', status: 'idle', followUps: [],
        messagesLoaded: true, messages: said('root', a) },
      branch: { nodeId: 'branch', title: 'Branch note', kind: 'chat', chatId: null, projectId: 'w', status: 'idle', followUps: [],
        messagesLoaded: true, messages: said('branch', b) },
    };
    localStorage.setItem('michi:v1:state', JSON.stringify({ version: 6, activeProjectId: 'w', nodes, projects: [{
      id: 'w', name: 'W', createdAt: 1, chatIds: ['root', 'branch'], activeTreeId: 't',
      trees: [{ id: 't', rootNodeId: 'root', name: 'Root note', createdAt: 1, lastActiveAt: 2 }],
      edges: [{ source: 'root', target: 'branch', kind: 'branch' }],
    }] }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'w::t': ['root', 'branch'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'w::t': 'root' }));
  }, { a: A, b: B });
  await page.goto('/');
  await openThreadFromSidebar(page, 'Root note');
  await expect(page.locator('.terminal-dashboard > [data-node-id]')).toHaveCount(2);
}

/** A point inside the answer paragraph a pane shows, found by its words. */
async function pointIn(page: Page, answer: string) {
  return page.evaluate((words) => {
    const paragraph = Array.from(document.querySelectorAll<HTMLElement>('.terminal-dashboard .prose p'))
      .find((el) => el.textContent?.includes(words));
    if (!paragraph) throw new Error(`no paragraph says ${words}`);
    const box = paragraph.getBoundingClientRect();
    return { x: box.left + 24, y: box.top + box.height / 2 };
  }, answer);
}

test('a double click in a pane marks nothing; a drag still keeps the selection in its pane', async ({ page }) => {
  await boot(page);

  // Every attribute write on the strip, a pane wrapper or anything else around messages during the click.
  // The composer's own editor drops its focus class as it loses the caret; no message is under it.
  await page.evaluate(() => {
    const strip = document.querySelector<HTMLElement>('.terminal-dashboard')!;
    const seen: string[] = [];
    (window as unknown as { __marks: string[] }).__marks = seen;
    new MutationObserver((records) => {
      for (const record of records) {
        const el = record.target as HTMLElement;
        if (!el.querySelector('.prose')) continue;
        seen.push(`${el.dataset.nodeId ?? 'strip'}:${record.attributeName}`);
      }
    }).observe(strip, { attributes: true, attributeFilter: ['class', 'data-sel-blocked'], subtree: true });
  });
  const a = await pointIn(page, 'Pane A answer');
  await page.mouse.dblclick(a.x, a.y);
  const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '');
  expect(selected).toMatch(/\w/);
  expect(A).toContain(selected.trim());
  await expect.poll(() => page.evaluate(() => (window as unknown as { __marks: string[] }).__marks)).toEqual([]);
  await expect(page.locator('[data-sel-blocked]')).toHaveCount(0);

  // A drag blocks the other pane while it lasts, and the selection stays in
  // the pane it started in.
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  const b = await pointIn(page, 'Pane B answer');
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 80, a.y, { steps: 4 });
  await expect(page.locator('.terminal-dashboard > [data-node-id="branch"]')).toHaveAttribute('data-sel-blocked', '');
  await expect(page.locator('.terminal-dashboard > [data-node-id="root"]')).not.toHaveAttribute('data-sel-blocked', '');
  await page.mouse.move(b.x + 60, b.y, { steps: 10 });
  await page.mouse.up();
  const dragged = await page.evaluate(() => window.getSelection()?.toString() ?? '');
  expect(dragged).toContain('clicking');
  expect(dragged).not.toContain('Pane B');
  await expect(page.locator('[data-sel-blocked]')).toHaveCount(0);
});
