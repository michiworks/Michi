import { expect, test, type Locator, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';

/**
 * A transcript row that folds opens from anywhere on it, not only from its
 * chevron or a Show (UX-PD-02): a scheduled job's receipt, a sent message's
 * quote and comment, an Answered line and a source line. The chevron's ::after covers the row; jsdom has no layout,
 * so only a browser can say what a click on the row's words lands on. A receipt with no details opens what it names
 * from anywhere on it: View's ::after covers the row (ST-20).
 */

const NODE = 'rows-node';
const long = (words: string) => Array.from({ length: 12 }, () => words).join(' ');
const created = {
  status: 'created',
  job: {
    jobId: 'job-1', name: 'Morning digest', state: 'active',
    schedule: { kind: 'every', everySeconds: 86_400 }, scheduleText: 'Every 1 day',
    nextRun: { at: '2026-11-06T09:00:00.000Z' }, lastRun: null,
    permissionMode: 'trust', sessionMode: 'fresh', notify: true, timeoutSeconds: 2400,
    promptPreview: 'Summarize what changed overnight.',
  },
};
const scheduled = {
  id: 't1', title: 'mcp__michi__create_scheduled_job', kind: 'other', status: 'completed',
  inputJson: JSON.stringify({ name: 'Morning digest' }),
  output: JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(created) }] }),
  startedAt: 1_000, endedAt: 2_000,
};
const createdPage = {
  id: 't2', title: 'mcp__michi__create_page', kind: 'other', status: 'completed', inputJson: '{}',
  output: JSON.stringify({
    result: { resource: { kind: 'page', id: 'pg-plan' }, applied: [], proposed: [], rejected: [] },
    michiPageWrite: {
      kind: 'michiPageWrite', resourceKind: 'page', resourceId: 'pg-plan', workspaceId: 'rows-ws', title: 'Handoff plan',
      created: true, appliedCount: 0, proposedCount: 0, affectedTargetIds: [],
    },
  }),
  startedAt: 2_000, endedAt: 3_000,
};
const workspace = {
  workspace: { id: 'rows-ws', name: 'Rows', active_tree_id: 'rows-tree', created_at: 1 },
  trees: [{ id: 'rows-tree', workspace_id: 'rows-ws', root_node_id: NODE, name: 'Rows', created_at: 1, last_active_at: 1 }],
  nodes: [{ id: NODE, workspace_id: 'rows-ws', tree_id: 'rows-tree', kind: 'chat', title: 'Rows', runtime_id: 'claude', status: 'idle', created_at: 1 }],
  edges: [], contexts: [],
  messages: [
    {
      id: 'ask', node_id: NODE, role: 'user', seq: 1, content: 'Schedule it.',
      metadata: JSON.stringify({
        quotedText: long('the passage this message replies to'),
        comments: [{ id: 'c1', quotedText: long('a passage the comment marks'), body: long('my note on it'), createdAt: 1 }],
      }),
    },
    {
      id: 'answer', node_id: NODE, role: 'assistant', seq: 2, content: 'Scheduled.', tool_calls: JSON.stringify([scheduled, createdPage]),
      blocks: JSON.stringify([
        { id: 'b-t1', kind: 'tool', toolCallId: 't1', section: 'answer', rawOffset: 0 },
        { id: 'b-t2', kind: 'tool', toolCallId: 't2', section: 'answer', rawOffset: 0 },
        { id: 'a1', kind: 'answer', rawText: 'Scheduled.' },
      ]),
    },
    {
      id: 'pick', node_id: NODE, role: 'user', seq: 3, content: 'For “Trip details” I pick: Lisbon',
      metadata: JSON.stringify({ blockAnswer: { messageId: 'answer', blockId: 'cb-form', title: 'Trip details' } }),
    },
    { id: 'noted', node_id: NODE, role: 'assistant', seq: 4, content: 'Noted.' },
    {
      id: 'u-self-rows-t1', node_id: NODE, role: 'user', seq: 5, content: 'Review CR-1.',
      metadata: JSON.stringify({ startedFrom: { kind: 'today', itemId: 'cmi-1', auto: true } }),
    },
    { id: 'reviewed', node_id: NODE, role: 'assistant', seq: 6, content: 'One blocking comment.' },
  ],
};

async function boot(page: Page) {
  await installMockApi(page, { workspaces: [workspace] });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, reduceMotion: true })));
  await page.goto('/');
  await page.locator(`.terminal-sidebar [data-sidebar-row="${NODE}"]`).click();
}

/** A pointer's click on the middle of `part`, whatever is on top there (locator.click would refuse a covered target). */
async function clickOn(page: Page, part: Locator) {
  await part.scrollIntoViewIfNeeded();
  const box = (await part.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

/** What a pointer at the middle of `part` lands on: the closest element matching `selector`, as its text. */
async function hitAt(part: Locator, selector: string) {
  await part.scrollIntoViewIfNeeded();
  return part.evaluate((el, sel) => {
    const r = el.getBoundingClientRect();
    return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest(sel)?.textContent ?? null;
  }, selector);
}

test('a scheduled job receipt opens and closes from its words; View and the open details keep their own clicks', async ({ page }) => {
  await boot(page);
  const row = page.locator('[data-msg-id="answer"] .receipt-row[data-receipt="scheduled-job"]');
  const toggle = row.getByRole('button', { name: /job details/ });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');

  await clickOn(page, row.locator('.receipt-row__verb'));
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const prompt = row.locator('.receipt-row__facts dd', { hasText: 'Summarize what changed overnight.' });
  await expect(prompt).toBeVisible();
  // The details' text is above the row's button: a press there selects it.
  expect(await hitAt(prompt, 'dd')).toBe('“Summarize what changed overnight.”');
  expect(await hitAt(row.getByRole('button', { name: 'View' }), 'button')).toBe('View');

  await clickOn(page, row.locator('.receipt-row__object'));
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
});

test('a created page receipt opens the page from its words, not only from View', async ({ page }) => {
  await boot(page);
  const row = page.locator('[data-msg-id="answer"] .receipt-row[data-receipt="page"]');
  await expect(row).toContainText('Handoff plan');
  for (const part of ['.receipt-row__verb', '.receipt-row__object', '.receipt-row__meta']) {
    expect(await hitAt(row.locator(part), 'button')).toBe('View');
  }
  await expect(page.getByRole('button', { name: 'Close Handoff plan' })).toHaveCount(0);
  await clickOn(page, row.locator('.receipt-row__object'));
  await expect(page.getByRole('button', { name: 'Close Handoff plan' })).toBeVisible();
});

test('a sent quote and comment unfold from their text', async ({ page }) => {
  await boot(page);
  const ask = page.locator('[data-msg-id="ask"]');
  const quote = ask.getByRole('button', { name: 'Show full quote' });
  const comment = ask.getByRole('button', { name: 'Show full comment' });
  await expect(quote).toHaveAttribute('aria-expanded', 'false');
  await expect(comment).toHaveAttribute('aria-expanded', 'false');

  await clickOn(page, ask.getByTestId('quote-preview'));
  await expect(quote).toHaveAttribute('aria-expanded', 'true');
  // One › that turns 90° to point down, as Tools and Explore further do.
  await expect.poll(() => quote.locator('svg').evaluate((svg) => getComputedStyle(svg).transform)).toBe('matrix(0, 1, -1, 0, 0, 0)');
  await clickOn(page, ask.getByTestId('comment-body'));
  await expect(comment).toHaveAttribute('aria-expanded', 'true');
  await clickOn(page, ask.getByTestId('quote-preview'));
  await expect(quote).toHaveAttribute('aria-expanded', 'false');
});

test('an Answered line and a source line fold from their words; a link in the line keeps its own click', async ({ page }) => {
  await boot(page);
  const answered = page.locator('[data-msg-id="pick"]');
  const answerToggle = answered.getByRole('button', { name: 'Answered “Trip details”' });
  await expect(answerToggle).toHaveAttribute('aria-expanded', 'false');
  await clickOn(page, answered.getByText('Answered “Trip details”', { exact: true }));
  await expect(answerToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(answered.getByText('For “Trip details” I pick: Lisbon')).toBeVisible();
  await clickOn(page, answered.getByText('Answered “Trip details”', { exact: true }));
  await expect(answerToggle).toHaveAttribute('aria-expanded', 'false');

  const source = page.locator('[data-msg-id="u-self-rows-t1"]');
  const sourceToggle = source.getByRole('button', { name: 'From Today · Automatic' });
  // A Today step opens shown: its text is what Michi was asked to do.
  await expect(sourceToggle).toHaveAttribute('aria-expanded', 'true');
  expect(await hitAt(source.getByRole('button', { name: 'Today', exact: true }), 'button')).toBe('Today');
  await clickOn(page, source.getByText('· Automatic'));
  await expect(sourceToggle).toHaveAttribute('aria-expanded', 'false');
});

test.describe('on a touch screen', () => {
  test.use({ viewport: { width: 1100, height: 800 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });

  test('a one-line sent quote keeps a 40px target, 4px past its 32px row on each side', async ({ page }) => {
    await boot(page);
    expect(await page.evaluate(() => matchMedia('(hover: none) and (pointer: coarse)').matches)).toBe(true);
    const ask = page.locator('[data-msg-id="ask"]');
    const row = ask.locator('.t-ctx.is-quote');
    await row.scrollIntoViewIfNeeded();
    const box = (await row.boundingBox())!;
    expect(Math.round(box.height)).toBe(32);
    const hit = (y: number) => page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label') ?? null, [box.x + 40, y]);
    expect(await hit(box.y - 3)).toBe('Show full quote');
    expect(await hit(box.y + box.height + 3)).toBe('Show full quote');
  });

  test('an Answered line is a 40px target', async ({ page }) => {
    await boot(page);
    const line = page.locator('[data-msg-id="pick"] .t-fold-line');
    expect(Math.round((await line.boundingBox())!.height)).toBe(40);
  });
});
