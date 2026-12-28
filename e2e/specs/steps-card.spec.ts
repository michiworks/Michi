import { test, expect, type Page } from '@playwright/test';
import { bootWithWorkspace, installMockApi, type SseEvent } from '../fixtures/mockApi';
import { installControlledChatStream, pushChatStream } from '../fixtures/controlledChatStream';
import { composerEditor } from '../fixtures/shell';

/**
 * A reply whose agent called `steps` (StepsCard.tsx) in a real layout: the
 * card fills in while the reply streams, a step opens in place, its row stays
 * at the top while its work is read, and the card folds above the answer.
 */

const NODE = 'steps-node';
const ANSWER = 'The discount works and every test passes.';
/** Long enough that the pane still scrolls with the card shut. */
const REPORT = [ANSWER, ...Array.from({ length: 24 }, (_, i) => `Part ${i + 1} of the report.`)].join('\n\n');
const STEPS_TOOL = 'mcp____michi_internal____steps';
const TEXTS = ['Add the discount', 'Update the README', 'Run the release check'];
type Status = 'pending' | 'in_progress' | 'completed' | 'blocked';
const list = (...statuses: Status[]) => JSON.stringify({ steps: TEXTS.map((text, i) => ({ text, status: statuses[i] })) });

const T0 = 1_800_000_000_000;
let clock = T0;
const call = (id: string, title: string, kind: string, input: string) => ({ id, title, kind, status: 'completed', inputJson: input, startedAt: (clock += 1_000), endedAt: clock + 400 });
const calls = [
  call('look', 'Bash', 'bash', JSON.stringify({ command: 'ls', description: 'List the files' })),
  call('s1', STEPS_TOOL, 'other', list('in_progress', 'pending', 'pending')),
  ...Array.from({ length: 30 }, (_, i) => call(`e${i}`, 'Edit', 'edit', JSON.stringify({ file_path: `src/cart${i}.js`, old_string: 'a', new_string: 'b' }))),
  call('s2', STEPS_TOOL, 'other', list('completed', 'completed', 'in_progress')),
  call('check', 'Bash', 'bash', JSON.stringify({ command: './release-check.sh', description: 'Run the release check' })),
  call('s3', STEPS_TOOL, 'other', list('completed', 'completed', 'completed')),
];
const stored = {
  workspace: { id: 'steps-ws', name: 'Cart', active_tree_id: 'steps-tree', created_at: 1 },
  trees: [{ id: 'steps-tree', workspace_id: 'steps-ws', root_node_id: NODE, name: 'Discount', created_at: 1, last_active_at: 1 }],
  nodes: [{ id: NODE, workspace_id: 'steps-ws', tree_id: 'steps-tree', kind: 'chat', title: 'Discount', runtime_id: 'claude', status: 'idle', created_at: 1 }],
  edges: [], contexts: [],
  messages: [
    { id: 'ask', node_id: NODE, role: 'user', seq: 1, content: 'Add a discount and release it.' },
    {
      id: 'answer', node_id: NODE, role: 'assistant', seq: 2, content: REPORT,
      tool_calls: JSON.stringify(calls),
      blocks: JSON.stringify([
        ...calls.map((tool) => ({ id: `b-${tool.id}`, kind: 'tool', toolCallId: tool.id, section: 'answer', rawOffset: 0 })),
        { id: 'a1', kind: 'answer', rawText: REPORT },
      ]),
    },
  ],
};

async function openStored(page: Page, { enableSteps = true, phone = false } = {}) {
  await installMockApi(page, { workspaces: [stored], prefs: { enableSteps } });
  await page.addInitScript((prefs) => localStorage.setItem('michi:v1:prefs', JSON.stringify(prefs)), { onboardingCompletedAt: 1, sidebarCollapsed: phone, reduceMotion: true, enableSteps });
  await page.goto('/');
  if (phone) await page.getByRole('button', { name: 'Open sidebar', exact: true }).click();
  await page.locator(`.terminal-sidebar [data-sidebar-row="${NODE}"]`).click();
  const message = page.locator('[data-msg-id="answer"]');
  await expect(message.getByText(ANSWER)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return message;
}

for (const phone of [false, true]) {
  test(`a step opens in place and its row stays in view, then shuts where it stood${phone ? ' (phone)' : ''}`, async ({ browser, baseURL }) => {
    const context = await browser.newContext(phone
      ? { baseURL, viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true }
      : { baseURL, viewport: { width: 1200, height: 760 } });
    const page = await context.newPage();
    const message = await openStored(page, { phone });
    const line = message.getByRole('button', { name: /^Worked for/ });
    await expect(line).toHaveAttribute('aria-expanded', 'false');
    await line.click();

    const step = message.getByRole('button', { name: /Add the discount/ });
    await step.click();
    await expect(step).toHaveAttribute('aria-expanded', 'true');
    await expect(message.getByRole('button', { name: /^Edit cart0\.js/ })).toHaveCount(1);
    await expect(page.locator('.terminal-pane')).toHaveCount(1);

    // Read down the thirty edits: the step's row waits under the pane's top fade, over its own work.
    const scroller = page.locator('.terminal-pane__transcript');
    const place = () => step.evaluate((row) => {
      const pane = row.closest('.terminal-pane__transcript')!.getBoundingClientRect();
      const box = row.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return { y: Math.round(box.top - pane.top), onTop: row.contains(top) };
    });
    // Its own work, seen in the see-through fade over that row.
    const workAbove = () => step.evaluate((row) => {
      const box = row.getBoundingClientRect();
      const pane = row.closest('.terminal-pane__transcript')!.getBoundingClientRect();
      const seen: number[] = [];
      for (let y = pane.top + 1; y < box.top - 4; y += 2) {
        if (document.elementFromPoint(box.left + box.width / 2, y)?.closest('.steps-card__work')) seen.push(Math.round(y - pane.top));
      }
      return seen;
    });
    await scroller.evaluate((el) => {
      const row = el.querySelector('.steps-card__step[aria-expanded="true"]')!;
      el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top + 300;
    });
    await expect.poll(place).toEqual({ y: 30, onTop: true });
    expect(await workAbove()).toEqual([]);

    // Shut from there, the row that was clicked does not move.
    await step.click();
    await expect(step).toHaveAttribute('aria-expanded', 'false');
    await expect.poll(place).toEqual({ y: 30, onTop: true });

    // The ground around the open card is whole: nothing cuts its right edge.
    const cut = await message.evaluate((frame) => {
      const run = frame.querySelector('.steps-card__run')!;
      const ground = getComputedStyle(run, '::before');
      return run.getBoundingClientRect().right - parseFloat(ground.right) - (frame.closest('.terminal-message-frame') ?? frame).getBoundingClientRect().right;
    });
    expect(cut).toBeLessThanOrEqual(0.5);
    await context.close();
  });
}

test('with the setting off, the reply looks as any other', async ({ page }) => {
  const message = await openStored(page, { enableSteps: false });
  await expect(message.getByRole('button', { name: /Updated the steps 3 times and edited 30 files/ })).toBeVisible();
  await expect(message.locator('.steps-card')).toHaveCount(0);
});

test('the card fills in while the reply streams and folds over the answer', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, enableSteps: true })));
  await installControlledChatStream(page);
  await installMockApi(page, { prefs: { enableSteps: true } });
  await bootWithWorkspace(page);
  await composerEditor(page).fill('Add a discount and release it.');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !!(window as unknown as { __michiControlledStream: { controller: unknown } }).__michiControlledStream.controller);
  const tool = (id: string, title: string, kind: string, inputJson: string, done = true): SseEvent[] => [
    { event: 'tool_call', data: { toolCallId: id, title, kind, status: 'in_progress', inputJson } } as SseEvent,
    ...(done ? [{ event: 'tool_call_update', data: { toolCallId: id, title, kind, status: 'completed', inputJson, output: 'ok' } } as SseEvent] : []),
  ];

  await pushChatStream(page, [
    ...tool('look', 'Bash', 'bash', JSON.stringify({ command: 'ls', description: 'List the files' })),
    ...tool('s1', STEPS_TOOL, 'other', list('in_progress', 'pending', 'pending')),
    ...tool('e1', 'Edit', 'edit', JSON.stringify({ file_path: 'src/cart.js', old_string: 'a', new_string: 'b' }), false),
  ]);
  const card = page.locator('.steps-card');
  await expect(card.getByRole('button', { name: /^Working/ })).toHaveAttribute('aria-expanded', 'true');
  await expect(card.locator('.steps-card__step')).toHaveText([/Ran 1 command/, /Add the discount.*Edit cart\.js/, /Update the README/, /Run the release check/]);
  await expect(card.getByRole('button', { name: /Update the README/ })).toHaveCount(0);
  // Every mark stands in one column at the end of its step's first line; the step under way alone is filled.
  const drawn = () => card.locator('.steps-card__step[data-status]').evaluateAll((rows) => rows.map((row) => {
    const [mark, words] = ['.work-row__glyph', '.work-row__text'].map((part) => row.querySelector(part)!.getBoundingClientRect());
    return { right: Math.round(row.getBoundingClientRect().right - mark.right), top: Math.round(mark.top - words.top), filled: getComputedStyle(row).backgroundColor !== 'rgba(0, 0, 0, 0)' };
  }));
  await expect.poll(drawn).toEqual([{ right: 12, top: 0, filled: true }, { right: 12, top: 0, filled: false }, { right: 12, top: 0, filled: false }]);
  // The chevron shows under the pointer, in room it always had.
  const step = card.getByRole('button', { name: /Add the discount/ });
  const chevron = step.locator('.work-row__chev');
  await page.mouse.move(0, 0);
  await expect(chevron).toHaveCSS('opacity', '0');
  const words = await step.locator('.work-row__text').boundingBox();
  await step.hover();
  await expect(chevron).toHaveCSS('opacity', '1');
  expect(await step.locator('.work-row__text').boundingBox()).toEqual(words);

  await pushChatStream(page, [
    ...tool('e1', 'Edit', 'edit', JSON.stringify({ file_path: 'src/cart.js', old_string: 'a', new_string: 'b' })).slice(1),
    ...tool('s3', STEPS_TOOL, 'other', list('completed', 'completed', 'completed')),
    { event: 'chunk', data: { text: ANSWER } } as SseEvent,
  ]);
  await expect(page.getByText(ANSWER)).toBeVisible();
  await expect(card.getByText(ANSWER)).toHaveCount(0);
  await pushChatStream(page, [{ event: 'done', data: { stopReason: 'end_turn', persisted: true } } as SseEvent], true);
  await expect(card.getByRole('button', { name: /^Worked/ })).toHaveAttribute('aria-expanded', 'false');
  await expect(card.locator('.steps-card__step')).toHaveCount(0);
  await expect(page.getByText(ANSWER)).toBeVisible();
});
