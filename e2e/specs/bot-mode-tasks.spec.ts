import { expect, test, type Locator, type Page } from '@playwright/test';
import { bootBots, botRow, createBotsMock, openBots, openFromTasks } from '../fixtures/botsFixtures';
import { controlledStreamState, installControlledChatStream, pushChatStream } from '../fixtures/controlledChatStream';
import { composerEditor } from '../fixtures/shell';

test.use({ viewport: { width: 1440, height: 900 } });

const mainOf = (page: Page) => page.getByRole('region', { name: 'Main chat', exact: true });
const sideOf = (page: Page) => page.getByRole('complementary', { name: 'Details' });

/** What the composer covers of the talk is not in view; neither is what its top fade does. */
const inView = (locator: Locator) => locator.evaluate((element) => {
  const scroller = element.closest('.terminal-pane__transcript')!, style = getComputedStyle(scroller);
  const box = element.getBoundingClientRect(), view = scroller.getBoundingClientRect();
  return box.top >= view.top + parseFloat(style.scrollPaddingTop) - 1 && box.bottom <= view.top + scroller.clientHeight - parseFloat(style.scrollPaddingBottom) + 1;
});

test('from Needs you a question opens in its card; answered there, the next opens by itself, then its row says how it goes', async ({ page }) => {
  const mock = createBotsMock({ cards: ['home'] });
  await bootBots(page, mock);
  await openBots(page, 'Builder');
  await botRow(page, /^Which flight home\?/).click();
  // The task belongs to Travel, so the main column turns to Travel.
  const main = mainOf(page);
  const card = main.getByRole('region', { name: 'Which flight home?', exact: true });
  await expect(card).toContainText('Travel would pick this');
  await expect(sideOf(page)).toHaveCount(0);
  await expect.poll(() => inView(card)).toBe(true);
  await card.getByRole('radio', { name: /^07:15/ }).check();
  const book = card.getByRole('button', { name: 'Book it', exact: true });
  // It keeps a primary button's look inside the card, whose own rows have none.
  await expect(book).toHaveCSS('font-weight', '600');
  await book.click();
  await expect.poll(() => mock.sent('answer').map((req) => [req.path, req.body])).toEqual([['/bots/decisions/d-flight/answer', { option: 1 }]]);
  await expect(card).toHaveCount(0);
  const next = main.getByRole('region', { name: 'Pay Yuki a ¥8,000 deposit?', exact: true });
  await expect(next).toBeVisible();
  await expect(next).toBeFocused();
  await expect(botRow(page, /^Which flight home\?/)).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Needs you, 2' })).toBeVisible();
  await next.getByRole('radio', { name: /^Look for someone else/ }).check();
  await next.getByRole('button', { name: 'Pay it', exact: true }).click();
  // Nothing of this conversation waits any more: the keyboard is on the step it answered.
  await expect(next).toHaveCount(0);
  await expect(main.getByRole('button', { name: /Cat sitter/ })).toBeFocused();
  await expect(main.locator('.ask-line')).toHaveCount(0);
});

test('a row that asks opens in place beside what is on the right; its words go to the task, and the Bot’s draft comes back', async ({ page }) => {
  const mock = createBotsMock({ cards: ['home'] });
  await bootBots(page, mock);
  await openBots(page);
  await openFromTasks(page, 'Norway, next summer');
  const main = mainOf(page), side = sideOf(page);
  await expect(side.getByRole('heading', { name: 'Norway, next summer', exact: true })).toBeVisible();
  await composerEditor(main).fill('For the Bot');
  const row = main.getByRole('button', { name: /^Needs you: Flights/ });
  await expect(row).toContainText('Which flight home?');
  await row.click();
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  await expect(side.getByRole('heading', { name: 'Norway, next summer', exact: true })).toBeVisible();
  await expect(composerEditor(main)).toHaveText('');
  await composerEditor(main).fill('The later one, if it is direct.');
  await main.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect.poll(() => mock.sent('say').map((req) => [req.path, req.body])).toEqual([['/bots/work/flights/say', { text: 'The later one, if it is direct.', decisionId: 'd-flight' }]]);
  await expect(main.getByRole('list', { name: 'What you said' })).toContainText('The later one, if it is direct.');
  await side.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(side).toHaveCount(0);
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  await row.click();
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  await expect(composerEditor(main)).toHaveText('For the Bot');
});

test('with the question scrolled away a line over the composer brings it back, and nothing moves when the line comes', async ({ page }) => {
  await bootBots(page, createBotsMock({ cards: ['home'], since: 12 }));
  await openBots(page);
  const main = mainOf(page), line = main.locator('.ask-line');
  await expect(main).toContainText('Later question 12');
  await expect(line).toHaveAttribute('data-shown', '');
  await expect(line).toContainText('Which flight home?2');
  // At the end of the talk it lies over the room kept for it, not over the last words.
  const transcript = main.locator('.terminal-pane__transcript');
  await transcript.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect.poll(() => transcript.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(2);
  const last = await main.locator('.terminal-message-assistant').last().boundingBox();
  expect((await line.boundingBox())!.y).toBeGreaterThanOrEqual(last!.y + last!.height);
  await line.click();
  const card = main.getByRole('region', { name: 'Which flight home?', exact: true });
  await expect.poll(() => inView(card)).toBe(true);
  await expect(card).toBeFocused();
  await expect(line).not.toHaveAttribute('data-shown', '');
  const height = await transcript.evaluate((element) => element.scrollHeight);
  const box = await main.locator('.bot-composer > *').first().boundingBox();
  await transcript.hover();
  await page.mouse.wheel(0, 3000);
  await expect(line).toHaveAttribute('data-shown', '');
  await expect(line).toHaveText('Needs you: Which flight home?');
  expect(await transcript.evaluate((element) => element.scrollHeight)).toBe(height);
  expect(await main.locator('.bot-composer > *').first().boundingBox()).toEqual(box);
  // Opened from Needs you while it is far off.
  await botRow(page, /^Which flight home\?/).click();
  await expect.poll(() => inView(card)).toBe(true);
});

test('a question of a task with no card here opens the task at the step that asks', async ({ page }) => {
  await bootBots(page, createBotsMock());
  await openBots(page, 'Builder');
  await botRow(page, /^Which flight home\?/).click();
  await expect(mainOf(page)).toContainText('Travel main chat history stays here.');
  const side = sideOf(page);
  await expect(side.getByRole('heading', { name: 'Home for New Year', exact: true })).toBeVisible();
  await expect(side.getByRole('region', { name: 'Which flight home?', exact: true })).toBeVisible();
});

test('an option keeps its name on one line beside facts that are words', async ({ page }) => {
  await bootBots(page, createBotsMock({ change: (data) => {
    data.decisions.find((decision) => decision.id === 'd-flight')!.options = [
      { label: 'Throw an error', facts: ['divide(1, 0) throws RangeError', 'The mistake shows at once'] },
      { label: 'Plain JavaScript result', facts: ['1/0 = Infinity, 0/0 = NaN', 'No check, like sum and multiply'] },
    ];
  } }));
  await openBots(page);
  await botRow(page, /^Which flight home\?/).click();
  const label = sideOf(page).getByText('Plain JavaScript result', { exact: true });
  await expect(label).toBeVisible();
  expect((await label.boundingBox())!.height).toBeLessThan(24);
});

test('words on a task’s page show at once, go to the task, and answer the open question; Stop and Go on hold it and let it go', async ({ page }) => {
  const mock = createBotsMock();
  await bootBots(page, mock);
  await openBots(page);
  await openFromTasks(page, 'Norway, next summer');
  const side = sideOf(page);
  await composerEditor(side).fill('Only huts with a sauna.');
  await side.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect(side.getByRole('list', { name: 'What you said' })).toContainText('Only huts with a sauna.');
  await expect.poll(() => mock.sent('say').map((req) => [req.path, req.body])).toEqual([['/bots/work/norway/say', { text: 'Only huts with a sauna.' }]]);
  await expect(composerEditor(side)).toHaveText('');

  await side.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(side.getByRole('button', { name: 'Go on', exact: true })).toBeVisible();
  await expect.poll(() => mock.sent('halt').map((req) => req.path)).toEqual(['/bots/work/norway/halt']);
  await side.getByRole('button', { name: 'Go on', exact: true }).click();
  await expect(side.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();

  await botRow(page, /^Which flight home\?/).click();
  await composerEditor(side).fill('The later one, if it is direct.');
  await side.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect.poll(() => mock.sent('say').at(-1)?.body).toEqual({ text: 'The later one, if it is direct.', decisionId: 'd-flight' });
});

test('a task that several Bots share shows who does what, and closing it leaves the main chat and its draft as they were', async ({ page }) => {
  await bootBots(page, createBotsMock());
  await openBots(page, 'Builder');
  const main = mainOf(page);
  await composerEditor(main).fill('Keep this draft');
  // A DOM identity marker proves the main conversation is never remounted.
  await main.evaluate((node) => { node.setAttribute('data-e2e-main', 'original'); });
  await openFromTasks(page, 'Comment drafts survive a restart');
  const side = sideOf(page);
  await expect(side.locator('.task-room__names')).toContainText('Frontend');
  await expect(side.getByRole('list', { name: 'Steps' }).getByText('Test on Mac and Linux', { exact: true })).toBeVisible();
  await side.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(side).toHaveCount(0);
  await expect(main).toHaveAttribute('data-e2e-main', 'original');
  await expect(composerEditor(main)).toHaveText('Keep this draft');
});

test('a reply that hands work over shows its words and one card, not the calls; the card opens the task', async ({ page }) => {
  await installControlledChatStream(page);
  await bootBots(page, createBotsMock());
  await openBots(page);
  const main = mainOf(page);
  await composerEditor(main).fill('Plan Norway');
  await main.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect.poll(async () => (await controlledStreamState(page)).requests.length).toBe(1);
  const call = (id: string, title: string, output: string) => [
    { event: 'tool_call', data: { toolCallId: id, title, kind: 'other', status: 'in_progress', inputJson: '{}' } },
    { event: 'tool_call_update', data: { toolCallId: id, title, status: 'completed', output } },
  ];
  const card = JSON.stringify({ taskId: 'norway', title: 'Norway, next summer' });
  await pushChatStream(page, [
    { event: 'thought', data: { text: 'Which huts are open in June?' } },
    ...call('t1', 'mcp__michi_internal__open_task', card),
    ...call('t2', 'mcp__michi_internal__say_to_task', card),
    { event: 'chunk', data: { text: 'I started on it.' } },
    { event: 'done', data: { stopReason: 'end_turn' } },
  ], true);
  const reply = main.locator('.terminal-message-frame').last();
  await expect(main).toContainText('I started on it.');
  const cards = main.locator('.work-card').filter({ hasText: 'Norway, next summer' });
  await expect(cards).toHaveCount(1);
  await expect(main).not.toContainText('Which huts are open in June?');
  await expect(main).not.toContainText(/open_task|say_to_task/);
  await expect(reply.locator('.t-tool-row, [data-tool-group]')).toHaveCount(0);
  await expect(sideOf(page)).toHaveCount(0);
  await cards.getByRole('button').first().click();
  await expect(sideOf(page).getByRole('heading', { name: 'Norway, next summer', exact: true })).toBeVisible();
  await expect(main).toContainText('I started on it.');
});

test('a branch of the main chat opens beside it from its row and from a selection, and never joins the Dashboard or the sidebar', async ({ page }) => {
  await installControlledChatStream(page);
  await bootBots(page, createBotsMock());
  await openBots(page);
  const main = mainOf(page), side = sideOf(page);
  await main.evaluate((node) => { node.setAttribute('data-e2e-main', 'original'); });
  await main.getByRole('button', { name: 'Open branch: Main chat branch', exact: true }).click();
  await expect(side.getByRole('heading', { name: 'Main chat branch', exact: true })).toBeVisible();
  await expect(side).toContainText('Main chat branch history stays here.');
  await side.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(side).toHaveCount(0);

  const paragraph = main.locator('.terminal-message-assistant p').filter({ hasText: 'Travel main chat history stays here.' });
  const box = (await paragraph.boundingBox())!;
  await page.mouse.click(box.x + 40, box.y + box.height / 2, { clickCount: 3 });
  await page.getByRole('group', { name: 'Selection actions' }).getByRole('button', { name: 'Branch', exact: true }).click();
  await page.getByRole('textbox', { name: 'Branch from selection' }).fill('Which files change?');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await controlledStreamState(page)).requests.length).toBe(1);
  await expect(side).toContainText('Which files change?');
  await expect(main).toHaveAttribute('data-e2e-main', 'original');

  await page.getByRole('navigation', { name: 'Areas' }).locator('[data-area="conversations"]').click();
  await expect(page.locator('.bot-mode')).toHaveCount(0);
  const sidebar = page.locator('aside.terminal-sidebar');
  await expect(sidebar.getByText('Ordinary conversation', { exact: true }).first()).toBeVisible();
  await expect(sidebar).not.toContainText('Which files change?');
  await expect(page.locator('.terminal-pane').filter({ hasText: 'Which files change?' })).toHaveCount(0);
});

test('a change of a task reaches the window on the connection it has, without a reload', async ({ page }) => {
  const mock = createBotsMock();
  await bootBots(page, mock);
  await openBots(page);
  await openFromTasks(page, 'Norway, next summer');
  const steps = sideOf(page).getByRole('list', { name: 'Steps' });
  await expect(steps).toContainText('Budget');
  await page.evaluate(() => { document.body.dataset.e2eDocument = 'original'; });
  const connections = await mock.feedConnections(page);
  mock.task('budget').title = 'Budget for two';
  await mock.pushChanged(page, { change: 'work', botId: 'travel', workspaceId: 'w-michi', at: Date.now() });
  await expect(steps).toContainText('Budget for two');
  await expect(page.locator('body')).toHaveAttribute('data-e2e-document', 'original');
  expect(await mock.feedConnections(page)).toBe(connections);
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`a finished task's card says all of what it came to, under its name, at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const result = 'Seventeen of the thirty-eight can go, about 2.3 GiB. Twelve hold work that was never committed, so leave those until you have looked. The other nine are not merged yet or are in use today.';
    await bootBots(page, createBotsMock({
      change: (data) => {
        Object.assign(data.tasks.find((task) => task.id === 'home')!, { outcome: 'done', closedAt: Date.now(), state: 'done', wait: null, result });
        data.decisions = [];
      },
      cards: ['home'],
    }));
    await openBots(page, 'Travel');
    const card = page.locator('.work-card').filter({ hasText: 'Home for New Year' });
    const said = card.getByText(result);
    await expect(said).toBeVisible();
    const name = (await card.getByText('Home for New Year', { exact: true }).boundingBox())!, box = (await said.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(name.y + name.height);
    expect(box.height).toBeGreaterThan(30);
    expect(await said.evaluate((node) => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight)).toBe(true);
  });
}

test('a finished task opens with its answer and what it made; a page opens over it and Back returns', async ({ page }) => {
  const mock = createBotsMock({
    made: [{ id: 'pg-plan', botId: 'travel', title: 'New Year plan', path: 'plan.html', text: '<!doctype html><h1>New Year plan</h1>' }],
    change: (data) => {
      const home = data.tasks.find((task) => task.id === 'home')!;
      Object.assign(home, {
        outcome: 'done', closedAt: Date.now(), state: 'done', wait: null, result: 'Everything is booked.',
        answer: '**All booked.** You fly at 10:20 on the 27th.\n\n| What | When |\n|---|---|\n| Pay Yuki | Dec 26 |\n| Check in | Dec 26, 10:20 |\n\n### Bring\n\n- Both passports\n- The gifts',
      });
      for (const step of data.tasks.filter((task) => task.parentId === 'home')) Object.assign(step, { outcome: 'done', closedAt: Date.now(), state: 'done', wait: null, result: step.result ?? 'Done' });
      data.decisions = data.decisions.filter((one) => one.taskId !== 'flights' && one.taskId !== 'sitter');
      data.made[0]!.nodeId = home.nodeId!;
    },
    cards: ['home'],
  });
  await bootBots(page, mock);
  await openBots(page, 'Travel');
  await mainOf(page).getByRole('button', { name: /Home for New Year Everything/ }).click();
  const side = sideOf(page);
  await expect(side.getByRole('table')).toBeVisible();
  await expect(side.getByRole('list', { name: 'Steps' })).toHaveCount(0);
  // Read from the top: the answer, then what it made, then the way there.
  const tops = await Promise.all([side.getByText('All booked.'), side.getByRole('button', { name: /New Year plan/ }), side.getByRole('button', { name: /5 steps/ })]
    .map(async (one) => (await one.boundingBox())!.y));
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  await side.getByRole('button', { name: /5 steps/ }).click();
  await expect(side.getByRole('list', { name: 'Steps' })).toBeVisible();
  await side.getByRole('button', { name: /New Year plan/ }).click();
  await expect(page.frameLocator('[data-saved-page] iframe:not([data-next])').locator('h1')).toHaveText('New Year plan');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(side.getByText('All booked.')).toBeVisible();
});
