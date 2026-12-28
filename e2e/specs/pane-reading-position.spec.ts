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

/** Every sentence starts with its own number, so a line can be found again. */
const NUMBERED = Array.from({ length: 14 }, (_, i) => `[${i}] keeps its reading position when the column beside it changes and the text wraps again. `);

async function boot(page: Page, paneWidthMode: 'half' | 'fixed', { full = false, numbered = false } = {}) {
  await installMockApi(page);
  await page.addInitScript(({ ANSWER, NUMBERED, paneWidthMode, full, numbered }) => {
    localStorage.clear(); sessionStorage.clear();
    const messages = Array.from({ length: 16 }, (_, i) => [
      { id: `q${i}`, role: 'user', text: `Question ${i}`, toolCalls: [], createdAt: i * 2 + 1 },
      { id: `a${i}`, role: 'assistant', text: numbered ? NUMBERED.map((s) => s.replace('[', `[${i}.`)).join('') : `Answer ${i}. ${ANSWER}`, toolCalls: [], createdAt: i * 2 + 2 },
    ]).flat();
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({ version: 6, activeProjectId: 'desk', nodes: {
      root: { nodeId: 'root', title: 'Migration plan', kind: 'chat', chatId: null, projectId: 'desk', status: 'idle', followUps: [], messagesLoaded: true, messages },
    }, projects: [{
      id: 'desk', name: 'Desk', createdAt: 1, chatIds: ['root'], activeTreeId: 'tree',
      trees: [{ id: 'tree', rootNodeId: 'root', name: 'Migration plan', createdAt: 1, lastActiveAt: 2 }], edges: [],
    }] }));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarView: 'structure', sidebarCollapsed: true,
      sidebarExpanded: { workspaces: { desk: true }, threads: {}, branches: {} }, paneWidthMode, ...(full ? { singlePaneContentWidth: null } : {}) }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'desk::tree': ['root'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'desk::tree': 'root' }));
  }, { ANSWER, NUMBERED, paneWidthMode, full, numbered });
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

/** How far below the transcript's top the text starting with `words` is. */
const textTop = (page: Page, words: string) => page.locator(TRANSCRIPT).evaluate((el, words) => {
  const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const at = (node as Text).data.indexOf(words);
    if (at < 0) continue;
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + 1);
    return range.getBoundingClientRect().top - el.getBoundingClientRect().top;
  }
  throw new Error(`no text ${words}`);
}, words);
const fromEnd = (page: Page) => page.locator(TRANSCRIPT).evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
const scrollToFromEnd = async (page: Page, px: number) => {
  await page.locator(TRANSCRIPT).evaluate((el, px) => { el.scrollTop = el.scrollHeight - el.clientHeight - px; }, px);
  await page.waitForTimeout(300);
};
/** Puts a line in the middle of an answer at the top. */
const scrollIntoAnswer = async (page: Page, id: string) => {
  await page.locator(TRANSCRIPT).evaluate((el, id) => {
    const answer = el.querySelector<HTMLElement>(`[data-msg-id="${id}"]`)!.getBoundingClientRect();
    el.scrollTop += answer.top + answer.height / 2 - el.getBoundingClientRect().top;
  }, id);
  await page.waitForTimeout(300);
};
/** The first characters of the first line under the top fade, and where it is. */
const firstLine = (page: Page) => page.locator(TRANSCRIPT).evaluate((el) => {
  const range = document.caretRangeFromPoint(el.firstElementChild!.getBoundingClientRect().left + 1, el.getBoundingClientRect().top + 31)!;
  const node = range.startContainer as Text;
  range.setEnd(node, range.startOffset + 1);
  return { words: node.data.slice(range.startOffset, range.startOffset + 110), top: range.getBoundingClientRect().top - el.getBoundingClientRect().top };
});
const zoom = async (page: Page) => {
  await page.locator('[data-pane-caption-id="root"]').getByText('Migration plan').dblclick();
  await expect(page.locator('.terminal-dashboard')).toHaveAttribute('data-pane-zoomed', 'root');
  await page.waitForTimeout(300);
};
const unzoom = async (page: Page) => {
  await page.getByTestId('pane-zoom-exit').click();
  await expect(page.locator('.terminal-dashboard')).not.toHaveAttribute('data-pane-zoomed');
  await page.waitForTimeout(300);
};

for (const width of ['default', 'full'] as const) {
  test(`at its end, one pane becoming two keeps the top line and pushes the rest down (${width} width)`, async ({ page }) => {
    await boot(page, 'half', { full: width === 'full', numbered: true });
    await expect.poll(() => fromEnd(page)).toBeLessThan(2);
    const before = await firstLine(page);

    await branchFromComposer(page);

    expect(Math.abs(await textTop(page, before.words) - before.top)).toBeLessThan(2);
    if (width === 'full') expect(await fromEnd(page)).toBeGreaterThan(100);
  });
}

for (const [where, px] of [['at the end', 0], ['near the end', 150], ['mid-thread', 4000]] as const) {
  test(`every time one pane becomes two its top line stays, ${where}`, async ({ page }) => {
    await boot(page, 'half', { full: true, numbered: true });
    await branchFromComposer(page);
    await scrollToFromEnd(page, px);
    await zoom(page);
    // Wider text is shorter: at the end there is more above it now, and that is what is read.
    const before = await firstLine(page);
    for (let round = 0; round < 3; round++) {
      await unzoom(page);
      expect(Math.abs(await textTop(page, before.words) - before.top)).toBeLessThan(2);
      await zoom(page);
      expect(Math.abs(await textTop(page, before.words) - before.top)).toBeLessThan(2);
    }
  });
}

test('selected text stays where it is, for its own Branch and for the zoom button', async ({ page }) => {
  await boot(page, 'half', { full: true, numbered: true });
  await scrollIntoAnswer(page, 'a7');
  const words = await page.locator(TRANSCRIPT).evaluate((el) => {
    // A sentence in the lower half of the view.
    const view = el.getBoundingClientRect();
    const range = document.caretRangeFromPoint(el.firstElementChild!.getBoundingClientRect().left + 200, view.top + view.height * 0.6)!;
    const node = range.startContainer as Text;
    const start = node.data.indexOf('[', range.startOffset);
    range.setStart(node, start);
    range.setEnd(node, start + 40);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    return node.data.slice(start, start + 12);
  });
  const before = await textTop(page, words);
  expect(before).toBeGreaterThan(300);

  await page.getByRole('group', { name: 'Selection actions' }).getByRole('button', { name: 'Branch', exact: true }).click();
  await page.keyboard.type('A tangent');
  await page.keyboard.press('Enter');
  await expect(page.locator(BRANCH_PANE)).toHaveCount(1);
  await page.waitForTimeout(600);
  expect(Math.abs(await textTop(page, words) - before)).toBeLessThan(2);

  await zoom(page);
  expect(Math.abs(await textTop(page, words) - before)).toBeLessThan(2);
});

test('text let go of no longer counts: the top line stays', async ({ page }) => {
  await boot(page, 'half', { full: true, numbered: true });
  await scrollIntoAnswer(page, 'a7');
  const box = (await page.locator(TRANSCRIPT).boundingBox())!;
  const y = box.y + await textTop(page, '[8.0]') + 10;
  await page.mouse.move(box.x + 60, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 400, y, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => getSelection()!.toString().length)).toBeGreaterThan(5);
  await page.locator(PANE).getByRole('textbox', { name: 'Message' }).click();
  await expect.poll(() => page.evaluate(() => getSelection()!.toString().length)).toBe(0);
  const before = await firstLine(page);

  await branchFromComposer(page);

  expect(Math.abs(await textTop(page, before.words) - before.top)).toBeLessThan(2);
});

test('resizing the window back and forth does not creep up the passage', async ({ page }) => {
  await boot(page, 'half', { full: true, numbered: true });
  await scrollIntoAnswer(page, 'a7');
  const before = await firstLine(page);
  for (let round = 0; round < 3; round++) {
    for (const width of [1400, 1310, 1220, 1130, 1220, 1310, 1400, 1480]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.waitForTimeout(60);
    }
  }
  expect(Math.abs(await textTop(page, before.words) - before.top)).toBeLessThan(2);
});
