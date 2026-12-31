import { test, expect, type Locator, type Page, type Route } from '@playwright/test';
import { bootWithWorkspace, installMockApi, type SseEvent } from '../fixtures/mockApi';
import { installControlledChatStream, pushChatStream } from '../fixtures/controlledChatStream';
import { composerEditor } from '../fixtures/shell';

/**
 * A reply whose agent called `steps` (StepsCard.tsx) in a real layout: the
 * card fills in while the reply streams, a step opens in place with bounded
 * work that scrolls independently, and the card folds above the answer.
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
  ...Array.from({ length: 30 }, (_, i) => ({
    ...call(`e${i}`, 'Edit', 'edit', JSON.stringify({ file_path: `src/cart${i}.js`, old_string: 'a', new_string: 'b' })),
    ...(i === 29 && { output: Array.from({ length: 60 }, (_, n) => `line ${n}`).join('\n') }),
  })),
  call('s2', STEPS_TOOL, 'other', list('completed', 'completed', 'in_progress')),
  call('check', 'Bash', 'bash', JSON.stringify({ command: './release-check.sh', description: 'Run the release check' })),
  call('s3', STEPS_TOOL, 'other', list('completed', 'completed', 'completed')),
];
function storedMessages(question: string, report: string) {
  return [
    { id: 'ask', node_id: NODE, role: 'user', seq: 1, content: question },
    {
      id: 'answer', node_id: NODE, role: 'assistant', seq: 2, content: report,
      tool_calls: JSON.stringify(calls),
      blocks: JSON.stringify([
        ...calls.map((tool) => ({ id: `b-${tool.id}`, kind: 'tool', toolCallId: tool.id, section: 'answer', rawOffset: 0 })),
        { id: 'a1', kind: 'answer', rawText: report },
      ]),
    },
  ];
}
const stored = {
  workspace: { id: 'steps-ws', name: 'Cart', active_tree_id: 'steps-tree', created_at: 1 },
  trees: [{ id: 'steps-tree', workspace_id: 'steps-ws', root_node_id: NODE, name: 'Discount', created_at: 1, last_active_at: 1 }],
  nodes: [{ id: NODE, workspace_id: 'steps-ws', tree_id: 'steps-tree', kind: 'chat', title: 'Discount', runtime_id: 'claude', status: 'idle', created_at: 1 }],
  edges: [], contexts: [],
  messages: storedMessages('Add a discount and release it.', REPORT),
};

async function openStored(page: Page, { enableSteps = true, phone = false, reduceMotion = true, density, custom, workspace = stored }: { workspace?: typeof stored; enableSteps?: boolean; phone?: boolean; reduceMotion?: boolean; density?: 'compact' | 'airy'; custom?: (route: Route) => Promise<boolean> } = {}) {
  await installMockApi(page, { workspaces: [workspace], prefs: { enableSteps }, custom });
  await page.addInitScript((prefs) => localStorage.setItem('michi:v1:prefs', JSON.stringify(prefs)), { onboardingCompletedAt: 1, sidebarCollapsed: phone, reduceMotion, enableSteps, ...(density && { sidebarDensity: density }) });
  await page.goto('/');
  if (phone) await page.getByRole('button', { name: 'Open sidebar', exact: true }).click();
  await page.locator(`.terminal-sidebar [data-sidebar-row="${NODE}"]`).click();
  const message = page.locator('[data-msg-id="answer"]');
  await expect(message.getByText(ANSWER)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return message;
}

const viewports = [
  { width: 1200, height: 760, phone: false, name: 'desktop' },
  { width: 390, height: 760, phone: true, name: 'phone' },
  { width: 1200, height: 420, phone: false, name: 'short desktop' },
  { width: 390, height: 500, phone: true, name: 'short phone' },
];

const partOf = (step: Locator) => step.locator('xpath=ancestor::div[contains(@class, "steps-card__part")]');
// The list's viewport, whether the part supplies it or reuses StepList's wrapper.
const workOf = (step: Locator) => partOf(step).locator('.steps-card__work .agent-line-steps').locator('..');
const scrollState = (work: Locator) => work.evaluate((el) => ({ top: el.scrollTop, remaining: el.scrollHeight - el.clientHeight - el.scrollTop }));
const firstLine = '.work-row__text, .work-row__end, .work-row__glyph';
const toolLine = '.agent-line__lead, .agent-line__rest, .agent-line__meta, .agent-line__ico';

// Sample every frame through the 240ms drawer transition, including the final
// layout. A box measured only after the animation would miss a jump and return.
async function toggleInPlace(row: Locator, parts: string) {
  await row.scrollIntoViewIfNeeded();
  const observation = row.evaluate(async (el, selector) => {
    const boxes = () => [...el.querySelectorAll(selector)].map((part) => part.getBoundingClientRect());
    // Measure at the click, after the browser has brought the target into view.
    const origin = await new Promise<DOMRect[]>((resolve) => el.addEventListener('click', () => resolve(boxes()), { once: true, capture: true }));
    if (!origin.length) throw new Error('No first-line content to measure');
    let max = 0;
    const until = performance.now() + 400;
    do {
      boxes().forEach((box, i) => {
        max = Math.max(max, Math.abs(box.left - origin[i].left), Math.abs(box.top - origin[i].top));
      });
      await new Promise(requestAnimationFrame);
    } while (performance.now() < until);
    return max;
  }, parts);
  const [drift] = await Promise.all([observation, row.click({ position: { x: 24, y: 14 } })]);
  expect.soft(drift, 'clicked first-line content stays in place throughout the toggle').toBeLessThanOrEqual(1);
}

async function expectBoundedWork(work: Locator, phone: boolean, height: number) {
  const size = await work.evaluate((el) => {
    const row = el.querySelector('.agent-line--step')!;
    return { height: el.getBoundingClientRect().height, row: row.getBoundingClientRect().height };
  });
  // Both limits matter: a tall display must not silently grow past 5/3 rows.
  const cap = Math.min(size.row * (phone ? 3 : 5) + 12, height * (phone ? 0.23 : 0.26));
  expect.soft(size.height, 'work viewport respects row and dvh limits').toBeLessThanOrEqual(cap + 1);
}

for (const { width, height, phone, name } of viewports) {
  test(`step work scrolls inside its cap and toggles in place (${name})`, async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, viewport: { width, height }, hasTouch: phone, isMobile: phone });
    const page = await context.newPage();
    // Short windows end on the card: little content follows it to absorb a collapse.
    const workspace = height <= 500 ? { ...stored, messages: storedMessages('Release the discount. '.repeat(180), ANSWER) } : stored;
    const message = await openStored(page, { phone, reduceMotion: false, workspace });
    const line = message.getByRole('button', { name: /^Worked for/ });
    await expect(line).toHaveAttribute('aria-expanded', 'false');
    await toggleInPlace(line, '.agent-line__ico, .agent-line__lead');

    const step = message.getByRole('button', { name: /Add the discount/ });
    await step.scrollIntoViewIfNeeded();
    await expect(step.locator('.work-row__end')).not.toBeEmpty();
    await toggleInPlace(step, firstLine);
    await expect(step).toHaveAttribute('aria-expanded', 'true');
    const work = workOf(step);
    const edits = work.getByRole('button', { name: /^Edit cart\d+\.js/ });
    await expect(edits).toHaveCount(30);
    expect(await edits.allTextContents()).toEqual(Array.from({ length: 30 }, (_, i) => expect.stringContaining(`cart${i}.js`)));
    await expect(partOf(step).locator('button:not(.steps-card__step):not(.agent-line--step)')).toHaveCount(0);
    await expect(page.locator('.terminal-pane')).toHaveCount(1);
    await expectBoundedWork(work, phone, height);

    const transcript = page.locator('.terminal-pane__transcript');
    const outerTop = await transcript.evaluate((el) => el.scrollTop);
    const headTop = await step.locator('.work-row__text').evaluate((el) => el.getBoundingClientRect().top);
    await work.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect.poll(async () => (await scrollState(work)).top).toBeGreaterThan(100);
    expect(await transcript.evaluate((el) => el.scrollTop)).toBeCloseTo(outerTop, 0);
    expect(await step.locator('.work-row__text').evaluate((el) => el.getBoundingClientRect().top)).toBeCloseTo(headTop, 0);

    // A large payload on the last row uses the same budget and keeps its
    // clicked row anchored, even against the bottom of a short viewport.
    const last = edits.last();
    await toggleInPlace(last, toolLine);
    await expect(last).toHaveAttribute('aria-expanded', 'true');
    await expect(work.locator('.agent-line-payload')).toContainText('line 59');
    await expectBoundedWork(work, phone, height);
    await toggleInPlace(last, toolLine);
    await expect(last).toHaveAttribute('aria-expanded', 'false');
    await expect(work.locator('.agent-line-payload')).toHaveCount(0);
    if (height <= 500) await transcript.evaluate((el) => el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }));
    await toggleInPlace(step, firstLine);
    await expect(step).toHaveAttribute('aria-expanded', 'false');

    // One command takes its natural height, without a blank reserved viewport.
    const short = message.locator('button.steps-card__step').filter({ hasText: 'Run the release check' });
    await toggleInPlace(short, firstLine);
    const shortWork = workOf(short);
    await expect(shortWork.locator('.agent-line--step')).toHaveCount(1);
    const natural = await shortWork.evaluate((el) => ({ height: el.clientHeight, content: el.scrollHeight, row: el.querySelector('.agent-line--step')!.getBoundingClientRect().height }));
    expect(natural.height).toBeGreaterThanOrEqual(natural.row - 1);
    expect(natural.height).toBeLessThanOrEqual(natural.row + 12);
    expect(natural.content).toBeLessThanOrEqual(natural.height + 1);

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

for (const { width, height, phone, name } of viewports.filter((viewport) => viewport.height <= 500)) {
  test(`live step keeps its first line still and follows work only at the bottom (${name})`, async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, viewport: { width, height }, hasTouch: phone, isMobile: phone });
    const page = await context.newPage();
    await installControlledChatStream(page);
    await openStored(page, { phone, reduceMotion: false });
    await composerEditor(page).fill('Continue checking the discount.');
    await page.getByRole('button', { name: /^Send/ }).click();
    await page.waitForFunction(() => !!(window as unknown as { __michiControlledStream: { controller: unknown } }).__michiControlledStream.controller);
    const edit = (i: number): SseEvent[] => {
      const data = { toolCallId: `live-edit-${i}`, title: 'Edit', kind: 'edit', inputJson: JSON.stringify({ file_path: `src/live${i}.js`, old_string: 'a', new_string: 'b' }) };
      return [
        { event: 'tool_call', data: { ...data, status: 'in_progress' } } as SseEvent,
        { event: 'tool_call_update', data: { ...data, status: 'completed', output: 'ok' } } as SseEvent,
      ];
    };
    const steps = { toolCallId: 'live-steps', title: STEPS_TOOL, kind: 'other', observedAt: Date.now() - 12_000, inputJson: list('in_progress', 'pending', 'pending') };
    await pushChatStream(page, [
      { event: 'tool_call', data: { ...steps, status: 'in_progress' } } as SseEvent,
      { event: 'tool_call_update', data: { ...steps, status: 'completed', output: 'ok' } } as SseEvent,
      ...edit(0),
    ]);
    const card = page.locator('.steps-card').last();
    const step = card.getByRole('button', { name: /Add the discount/ });
    await expect(step.locator('.work-row__second')).toContainText('live0.js');
    await expect(step.locator('.work-row__end')).not.toBeEmpty();
    // Keep the duration's width steady while measuring position; animation
    // clocks and requestAnimationFrame still run normally.
    await page.clock.setFixedTime(new Date());
    await step.scrollIntoViewIfNeeded();
    await step.evaluate((el) => {
      const transcript = el.closest('.terminal-pane__transcript')!;
      transcript.scrollTo({ top: transcript.scrollTop + el.getBoundingClientRect().bottom - transcript.getBoundingClientRect().bottom + 24, behavior: 'instant' });
    });
    await toggleInPlace(step, firstLine);
    await expect(step).toHaveAttribute('aria-expanded', 'true');
    await toggleInPlace(step, firstLine);
    await expect(step.locator('.work-row__second')).toContainText('live0.js');
    await toggleInPlace(step, firstLine);

    const work = workOf(step);
    const rows = work.locator('.agent-line--step');
    await pushChatStream(page, Array.from({ length: 19 }, (_, i) => i + 1).flatMap(edit));
    await expect(rows).toHaveCount(20);
    await expectBoundedWork(work, phone, height);
    await expect.poll(async () => (await scrollState(work)).remaining).toBeLessThanOrEqual(1);
    await expect.poll(async () => (await scrollState(work)).top).toBeGreaterThan(150);

    await work.hover();
    const followed = await scrollState(work);
    await page.mouse.wheel(0, -120);
    await expect.poll(async () => (await scrollState(work)).top).toBeCloseTo(followed.top - 120, 0);
    const reading = await scrollState(work);
    const rowTop = await rows.first().evaluate((el) => el.getBoundingClientRect().top);
    await pushChatStream(page, edit(20));
    await expect(rows).toHaveCount(21);
    // Wait through the arriving row's animation before checking that the
    // reader's position survived both the event and its final layout.
    await rows.last().evaluate(async (el) => {
      await Promise.all(el.closest('li')!.getAnimations({ subtree: true }).map((animation) => animation.finished));
    });
    expect((await scrollState(work)).top).toBeCloseTo(reading.top, 0);
    expect(await rows.first().evaluate((el) => el.getBoundingClientRect().top)).toBeCloseTo(rowTop, 0);
    expect((await scrollState(work)).remaining).toBeGreaterThan(50);
    await expect(partOf(step).locator('button:not(.steps-card__step):not(.agent-line--step)')).toHaveCount(0);

    await work.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect.poll(async () => (await scrollState(work)).remaining).toBeLessThanOrEqual(1);
    await pushChatStream(page, edit(21));
    await expect(rows).toHaveCount(22);
    await expect.poll(async () => (await scrollState(work)).remaining).toBeLessThanOrEqual(1);
    expect(await rows.allTextContents()).toEqual(Array.from({ length: 22 }, (_, i) => expect.stringContaining(`live${i}.js`)));
    await pushChatStream(page, [{ event: 'done', data: { stopReason: 'end_turn', persisted: true } } as SseEvent], true);
    await context.close();
  });
}

for (const [width, density] of [[390, 'compact'], [620, 'airy'], [1200, 'compact'], [1200, 'airy']] as const) {
  test(`the open card is as wide as the card of what runs, their marks in one column (${width}px, ${density})`, async ({ browser, baseURL }) => {
    const phone = width === 390;
    const context = await browser.newContext({ baseURL, viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone });
    const page = await context.newPage();
    const task = { taskId: 'build', kind: 'shell', description: 'Build the cart', status: 'running', startedAt: Date.now() - 60_000, live: true, command: 'npm run build' };
    const feed = { version: 1, event: 'background_tasks', run: null, backgroundTasks: { snapshot: true, nodes: { [NODE]: [task] } }, emittedAt: Date.now() };
    const message = await openStored(page, {
      phone: width < 700,
      density,
      custom: async (route) => {
        if (!new URL(route.request().url()).pathname.endsWith('/workflow-runs/subscribe')) return false;
        await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: `event: background_tasks\ndata: ${JSON.stringify(feed)}\n\n` }).catch(() => {});
        return true;
      },
    });
    await message.getByRole('button', { name: /^Worked for/ }).click();
    const running = page.getByTestId('at-work-card');
    await expect(running).toBeVisible();
    // With motion reduced (index.css) every style lands a frame late, the open card's margin too.
    const cardBox = () => message.locator('.steps-card__run').evaluate((run) => {
      const ground = getComputedStyle(run, '::before');
      const box = run.getBoundingClientRect();
      const marks = [...run.querySelectorAll('.steps-card__step[data-status] .work-row__glyph')].map((mark) => Math.round(mark.getBoundingClientRect().right));
      return { left: Math.round(box.left + parseFloat(ground.left)), right: Math.round(box.right - parseFloat(ground.right)), marks: [...new Set(marks)] };
    });
    const seatBox = () => running.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return { left: Math.round(box.left), right: Math.round(box.right), marks: [Math.round(el.querySelector('.seat__mark')!.getBoundingClientRect().right)] };
    });
    await expect(async () => expect(await cardBox()).toEqual(await seatBox())).toPass({ timeout: 5_000 });
    const words = await message.locator('.steps-card__run').evaluate((run) => [...run.querySelectorAll('.agent-line__txt, .work-row__text')].map((el) => Math.round(el.getBoundingClientRect().left)));
    expect(words, 'the line, what came before the steps, and the three steps').toHaveLength(5);
    expect(new Set(words).size, 'their words start in one column').toBe(1);
    await message.getByRole('button', { name: /Add the discount/ }).click();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: test.info().outputPath('cards.png') });
    await context.close();
  });
}

for (const enableSteps of [true, false]) {
  test(`a Codex thought starts under the calls' names, not under the title above it (${enableSteps ? 'steps card' : 'plain run'})`, async ({ page }) => {
    const [ask, answer] = stored.messages;
    const blocks = JSON.parse(answer.blocks!);
    blocks.splice(blocks.findIndex((block: { id: string }) => block.id === 'b-e1'), 0, { id: 'think', kind: 'thinking', rawText: '**Inspecting the cart**' });
    const message = await openStored(page, {
      enableSteps,
      workspace: { ...stored, nodes: [{ ...stored.nodes[0], runtime_id: 'codex' }], messages: [ask, { ...answer, tool_calls: answer.tool_calls!, blocks: JSON.stringify(blocks) }] },
    });
    await message.locator('button.agent-line').first().click();
    if (enableSteps) await message.getByRole('button', { name: /Add the discount/ }).click();
    const thought = message.locator('.agent-line-steps__thought', { hasText: 'Inspecting the cart' });
    await expect(thought).toBeVisible();
    const drawn = await thought.evaluate((row) => {
      const left = (el: Element | null | undefined) => Math.round(el!.getBoundingClientRect().left);
      const words = row.querySelector('.codex-steps__item')!;
      const call = row.nextElementSibling!;
      return { fromName: left(words) - left(call.querySelector('.agent-line__lead')), fromIcon: left(words) - left(call.querySelector('.agent-line__ico')), weight: getComputedStyle(words).fontWeight };
    });
    expect(drawn).toEqual({ fromName: 0, fromIcon: 24, weight: '400' });
    await page.screenshot({ path: test.info().outputPath('codex-thought.png') });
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

// Owner 2026-12-28: agents the turn waits for have seats too, not lines among the step's work.
test('the agents a step waits for stand in the card under the steps while the reply streams (phone)', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, enableSteps: true, sidebarCollapsed: true })));
  await installControlledChatStream(page);
  await installMockApi(page, { prefs: { enableSteps: true } });
  await bootWithWorkspace(page);
  await composerEditor(page).fill('Find a place to eat, with agents in parallel.');
  await page.getByRole('button', { name: /^Send/ }).click();
  await page.waitForFunction(() => !!(window as unknown as { __michiControlledStream: { controller: unknown } }).__michiControlledStream.controller);
  const agents = ['Tables for tonight', 'Dinner without a queue', 'Seafood and Chinese'].map((description, i) => ({
    sessionId: `agent-${i}`, parentToolCallId: `agent-${i}`, sessionName: description, agentName: 'Explore', description, initialQuery: description,
    status: 'working', group: '', dependsOn: [], source: 'claude', startedAt: Date.now(),
  }));
  const event = (name: string, data: unknown) => ({ event: name, data } as SseEvent);
  const steps = { toolCallId: 's1', title: STEPS_TOOL, kind: 'other', inputJson: list('in_progress', 'pending', 'pending') };
  await pushChatStream(page, [
    event('tool_call', { ...steps, status: 'in_progress' }),
    event('tool_call_update', { ...steps, status: 'completed', output: 'ok' }),
    ...agents.map((agent) => event('tool_call', { toolCallId: agent.sessionId, title: 'Agent', kind: 'tool', status: 'in_progress', inputJson: JSON.stringify({ subagent_type: 'Explore', description: agent.description }) })),
    event('subagent_list_update', { subagents: agents }),
  ]);
  const seats = page.getByTestId('at-work-card').getByTestId('at-work-row');
  await expect(seats).toHaveText(agents.map((agent) => new RegExp(agent.description)));
  const card = page.locator('.steps-card');
  await expect(card.getByRole('button', { name: /^Working/ })).toHaveAttribute('aria-expanded', 'true');
  // The step did nothing else yet, so it has nothing to open on.
  const step = card.getByRole('button', { name: /Add the discount/ });
  await expect(card.getByText('Add the discount')).toBeVisible();
  await expect(step).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: test.info().outputPath('waited-agents.png') });

  // All Done, the card goes and the step has their line.
  await pushChatStream(page, agents.flatMap((agent) => [
    event('tool_call_update', { toolCallId: agent.sessionId, title: 'Agent', kind: 'tool', status: 'completed', output: 'Found one.' }),
    event('subagent_list_update', { subagents: [{ ...agent, status: 'terminated', outcome: 'completed', result: 'Found one.', endedAt: Date.now() }] }),
  ]));
  await expect(page.getByTestId('at-work-card')).toHaveCount(0);
  await step.click();
  await expect(card.getByTestId('agent-stack')).toContainText('3 agents finished');
  await page.screenshot({ path: test.info().outputPath('waited-agents-done.png') });
  await context.close();
});

test('the card\'s ground keeps its edge on what opens and shuts in it', async ({ page }) => {
  const message = await openStored(page, { reduceMotion: false });
  const line = message.getByRole('button', { name: /^Worked for/ });
  const step = message.getByRole('button', { name: /Add the discount/ });
  // The ground's height in every frame of a toggle, and how far the first frame went.
  const heights = (button: Locator) => button.evaluate(async (el: HTMLElement) => {
    const ground = el.closest<HTMLElement>('.steps-card__run')!;
    const all = [ground.getBoundingClientRect().height];
    el.click();
    const until = performance.now() + 450;
    while (performance.now() < until) {
      all.push(ground.getBoundingClientRect().height);
      await new Promise(requestAnimationFrame);
    }
    return { all, paint: getComputedStyle(ground, '::before').opacity };
  });
  for (const [button, paint] of [[line, '1'], [step, '1'], [step, '1'], [line, '0']] as const) {
    const frames = await heights(button);
    const [from, to] = [frames.all[0], frames.all[frames.all.length - 1]];
    expect(Math.abs(to - from), JSON.stringify(frames)).toBeGreaterThan(40);
    // It starts where it was, and passes through the heights between.
    expect(Math.abs(frames.all[1] - from)).toBeLessThanOrEqual(Math.abs(to - from) * 0.1);
    expect(frames.all.filter((h) => h > Math.min(from, to) + 1 && h < Math.max(from, to) - 1).length).toBeGreaterThanOrEqual(3);
    expect(frames.paint).toBe(paint);
  }
});
