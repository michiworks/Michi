import { expectDecisionSize } from '../fixtures/decisionSize';
import fs from 'node:fs';
import { test, expect, type Locator, type Page, type Route } from '@playwright/test';
import { installMockApi, bootWithWorkspace, sseBody } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';

/**
 * A reply that shows rich blocks (show_blocks): the backend's `blocks` frame
 * draws each block to answer (form, poll, choice, buttons) as a card of its
 * own and the stats in the reply's flow; answering one sends a single
 * message in the same thread, and the card turns into what was sent, after
 * a reload too. Skip stores a skip and sends nothing; a card whose reply the
 * person wrote after is answered in the chat, and one another thread wrote
 * after leaves it open. The mock API stands
 * in for the backend: block submissions (routes/blockSubmissions.ts: first
 * write wins, 409 after), and the messages a send stores.
 */

const SHOTS = process.env.MICHI_CHAT_BLOCKS_SHOTS ?? '/tmp/iblocks-c';

const FORM = { type: 'form', id: 'cb-form', title: 'Trip details', prompt: 'Plan the trip with these details', fields: [
  { key: 'city', label: 'City', type: 'text', required: true },
  { key: 'nights', label: 'Nights', type: 'number' },
] };
const POLL = { type: 'poll', id: 'cb-poll', question: 'Which day should we leave?', options: ['Friday', 'Saturday'] };
const STATS = [
  { type: 'stat', id: 'cb-stat', label: 'Budget left', value: '$420', delta: '-$80', deltaTone: 'down' },
  { type: 'stat', id: 'cb-stat-2', label: 'Booked', value: '2 / 3' },
];
/** A reply asks one thing at a time: the poll, with its figures. */
const BLOCKS = [POLL, ...STATS];
const FALLBACK = 'Trip\n\nWhich day should we leave?\n- Friday\n- Saturday\n\nBudget left: $420 (-$80)\n\nBooked: 2 / 3';

interface Sent { path: string; displayText: string; blockAnswer?: unknown }
interface Mock { sent: Sent[]; submissions: Array<{ host: string; blockId: string; signature: string; value: unknown }> }
type Workspace = { messages: Array<Record<string, unknown>>; [key: string]: unknown };

/**
 * The thread's turns (the first shows the blocks, the rest answer) and an
 * in-memory block_submissions table. With a seeded workspace, a send is
 * stored in it with its reply, as the backend stores them, so a reload reads
 * them back. `replyDelayMs` holds each reply back, as an agent takes a while.
 */
async function installBlocksBackend(page: Page, workspaces?: Workspace[], replyDelayMs = 0): Promise<Mock> {
  const mock: Mock = { sent: [], submissions: [] };
  const stored = new Map<string, { host: string; submission: Record<string, unknown> }>();
  const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await installMockApi(page, { ...(workspaces ? { workspaces } : {}), custom: async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (/\/workspaces\/[^/]+\/block-submissions$/.test(path)) {
      if (request.method() === 'GET') {
        const host = url.searchParams.get('host');
        return json(route, 200, { submissions: [...stored.values()].filter((row) => row.host === host).map((row) => row.submission) }).then(() => true);
      }
      const body = request.postDataJSON() as { host: { kind: string; nodeId: string; messageId: string }; blockId: string; signature: string; value: unknown; text: string };
      const host = `chat:${body.host.nodeId}:${body.host.messageId}`;
      const key = `${host}\0${body.blockId}\0${body.signature}`;
      const existing = stored.get(key);
      if (existing) return json(route, 409, { code: 'already_submitted', submission: existing.submission }).then(() => true);
      const submission = { blockId: body.blockId, signature: body.signature, value: body.value, text: body.text, submittedAt: Date.now() };
      stored.set(key, { host, submission });
      mock.submissions.push({ host, blockId: body.blockId, signature: body.signature, value: body.value });
      return json(route, 201, { submission }).then(() => true);
    }
    if (request.method() !== 'POST' || !/\/chats\/[^/]+\/message$/.test(path)) return false;
    const payload = request.postDataJSON() as { displayText?: string; text?: string; userMetadata?: { blockAnswer?: unknown } };
    const displayText = payload.displayText ?? payload.text ?? '';
    mock.sent.push({ path, displayText, ...(payload.userMetadata?.blockAnswer ? { blockAnswer: payload.userMetadata.blockAnswer } : {}) });
    const first = !workspaces && mock.sent.length === 1;
    const seeded = workspaces?.[0];
    if (seeded) {
      const nodeId = decodeURIComponent(path.split('/').at(-2) ?? '');
      const seq = seeded.messages.length;
      seeded.messages.push(
        { id: `u-sent-${seq}`, node_id: nodeId, role: 'user', seq, content: displayText,
          ...(payload.userMetadata?.blockAnswer ? { metadata: JSON.stringify({ blockAnswer: payload.userMetadata.blockAnswer }) } : {}) },
        { id: `a-sent-${seq}`, node_id: nodeId, role: 'assistant', seq: seq + 1, content: 'Noted, thanks.' },
      );
    }
    if (replyDelayMs) await new Promise((resolve) => setTimeout(resolve, replyDelayMs));
    await route.fulfill({ contentType: 'text/event-stream', body: sseBody(first ? [
      { event: 'turn_start', data: { turnId: 'turn-1', assistantId: 'a-blocks-1', nodeId: '', userText: displayText } },
      { event: 'chunk', data: { text: 'A few details first.' } },
      { event: 'tool_call', data: { toolCallId: 'tc-blocks', title: 'show_blocks', status: 'completed', kind: 'other', inputJson: JSON.stringify({ title: 'Trip', blocks: BLOCKS.map(({ id: _id, ...block }) => block) }) } },
      { event: 'blocks', data: { blocks: BLOCKS, title: 'Trip', fallbackText: FALLBACK } },
      { event: 'done', data: { stopReason: 'end_turn', persisted: true } },
    ] : [
      { event: 'chunk', data: { text: 'Noted, thanks.' } },
      { event: 'done', data: { stopReason: 'end_turn', persisted: true } },
    ]) });
    return true;
  } });
  return mock;
}

async function expectFits(page: Page, width: number) {
  const set = page.locator('.t-chat-blocks').first();
  await expect(set).toBeVisible();
  for (const box of [set, ...await set.locator('.t-cb-card').all()]) {
    await expect.poll(async () => {
      const rect = await box.boundingBox();
      return rect ? rect.x + rect.width : Infinity;
    }).toBeLessThanOrEqual(width + 1);
    expect(await box.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
}

/** What was sent, with when at the row's end. */
const expectSubmitted = (card: Locator) => expect(card.getByText(/^\d{2}:\d{2}$/)).toBeVisible();
const blockCard = (page: Page, id: string) => page.locator(`.t-chat-blocks [data-block-id="${id}"]`);
const pollCard = (page: Page, id = 'cb-poll') => blockCard(page, id);
const formCard = (page: Page, id = 'cb-form') => blockCard(page, id);

/** One seeded thread: a user message, then a reply that showed `blocks`, then `after`. */
function seededThread(id: string, title: string, blocks: unknown[], after: Array<Record<string, unknown>> = []) {
  return {
    trees: [{ id: `${id}-tree`, workspace_id: 'blocks-ws', root_node_id: id, name: title, created_at: 1, last_active_at: 1 }],
    nodes: [{ id, workspace_id: 'blocks-ws', tree_id: `${id}-tree`, kind: 'chat', title, runtime_id: 'kiro', status: 'idle', created_at: 1 }],
    messages: [
      { id: `${id}-u`, node_id: id, role: 'user', seq: 0, content: 'Help me plan a trip' },
      { id: `${id}-a`, node_id: id, role: 'assistant', seq: 1, content: `A few details first.\n\n${title}`,
        blocks: JSON.stringify([
          { id: `${id}-a-b-0`, kind: 'answer', rawText: 'A few details first.' },
          { id: `${id}-a-b-1`, kind: 'blocks', blocks, title, fallbackText: title },
        ]) },
      ...after.map((message, i) => ({ node_id: id, seq: 2 + i, ...message })),
    ],
  };
}

function seededWorkspace(threads: Array<ReturnType<typeof seededThread>>): Workspace {
  return {
    workspace: { id: 'blocks-ws', name: 'Blocks history', active_tree_id: threads[0].trees[0].id, created_at: 1 },
    trees: threads.flatMap((t) => t.trees), nodes: threads.flatMap((t) => t.nodes), edges: [], contexts: [],
    messages: threads.flatMap((t) => t.messages),
  };
}

async function openThread(page: Page, id: string) {
  const row = page.locator(`.terminal-sidebar [data-sidebar-row="${id}"]`);
  const more = page.locator('.terminal-sidebar').getByRole('button', { name: /^Show \d+ more$/ });
  if (!(await row.count()) && (await more.count())) await more.first().click();
  await row.click();
  await expect(page.locator(`.terminal-pane[data-node-id="${id}"] .t-chat-blocks`)).toHaveCount(1);
}

async function bootSeeded(page: Page, workspace: Workspace, replyDelayMs = 0): Promise<Mock> {
  const mock = await installBlocksBackend(page, [workspace], replyDelayMs);
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false })));
  await page.goto('/');
  return mock;
}

test.describe('chat blocks', () => {
  test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }));

  test('a reply draws its card and its stats; a vote sends one message in the same thread and turns the card into what was sent', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const mock = await installBlocksBackend(page);
    await bootWithWorkspace(page, 'Chat blocks');
    await page.locator(COMPOSER_EDITOR).first().fill('Help me plan a trip');
    await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();

    const set = page.locator('.t-chat-blocks');
    await expect(set).toHaveCount(1);
    // One title per card; the set's title names its region, and the agent's lead-in heads it.
    await expect(page.getByRole('region', { name: 'Trip' })).toBeVisible();
    await expect(set.getByRole('heading')).toHaveCount(0);
    await expect(set.locator('.t-cb-card')).toHaveCount(1);
    const poll = set.getByRole('group', { name: 'Which day should we leave?' });
    await expect(poll).toBeVisible();
    // Waiting on the person: the title alone, read as Needs you; what the card holds starts at the same edge.
    await expect(poll.locator('.t-cb-ask')).toHaveText('Needs you: Which day should we leave?');
    await expect(poll.locator('[data-mark="waiting"]')).toHaveCount(0);
    const left = (selector: string) => poll.locator(selector).first().evaluate((el) => el.getBoundingClientRect().left);
    expect(await left('.t-cb-opt')).toBe(await left('.t-cb-title'));
    // The stats sit in one row in the reply's flow, with no frame of their own.
    await expect(set.locator('.t-cb-stats .t-cb-stat')).toHaveCount(2);
    await expect(set.getByText('$420')).toBeVisible();
    await expect(set.locator('.michi-doc-metric')).toHaveCount(0);
    // The finished show_blocks call has no row of its own once its card is drawn.
    await expect(page.locator('.terminal-message-assistant .agent-line-group')).toHaveCount(0);
    // Nothing in the blocks took focus from where the user was.
    expect(await page.evaluate(() => !!document.activeElement?.closest('.t-chat-blocks'))).toBe(false);
    await page.setViewportSize({ width: 1280, height: 900 });
    await expectFits(page, 1280);
    await page.screenshot({ path: `${SHOTS}/chat-blocks-desktop.png`, animations: 'disabled' });

    // Nothing to send until something is picked (ST-11); Skip is beside it.
    await expect(pollCard(page).getByRole('button', { name: 'Vote' })).toBeDisabled();
    await expect(pollCard(page).getByRole('button', { name: 'Skip' })).toBeEnabled();
    // The whole row is the radio's: Tab, the arrow keys and a tap anywhere on it pick.
    await pollCard(page).locator('.t-cb-opt', { hasText: 'Saturday' }).click();
    await expect(pollCard(page).getByRole('radio', { name: 'Saturday' })).toBeChecked();
    // Record the actual height tween in the answering commit; a delayed poll can miss it.
    const collapse = await pollCard(page).evaluateHandle(el => {
      const heights: number[] = [];
      const observer = new MutationObserver(() => {
        for (const animation of el.getAnimations({ subtree: true })) {
          if (!(animation.effect instanceof KeyframeEffect)) continue;
          const frames = animation.effect.getKeyframes();
          if (!frames.every(frame => typeof frame.height === 'string') || !frames.length) continue;
          heights.push(...frames.map(frame => parseFloat(String(frame.height))));
          observer.disconnect();
          return;
        }
      });
      observer.observe(el, { attributes: true, subtree: true, childList: true });
      return heights;
    });
    await pollCard(page).getByRole('button', { name: 'Vote' }).click();
    await expect.poll(() => collapse.evaluate(heights => heights.length === 2 && heights[0] > heights[1])).toBe(true);
    await collapse.dispose();
    await expect.poll(() => mock.sent.length).toBe(2);
    expect(mock.sent[1]).toEqual({ path: mock.sent[0].path, displayText: 'For “Which day should we leave?” I pick: Saturday',
      blockAnswer: { messageId: 'a-blocks-1', blockId: 'cb-poll', title: 'Which day should we leave?' } });
    // Stored under this reply (its assistant message id from turn_start) before it was sent.
    expect(mock.submissions.map((row) => row.blockId)).toEqual(['cb-poll']);
    expect(mock.submissions[0].host).toMatch(/^chat:[^:]+:a-blocks-1$/);
    // The answer is one line under the reply, not a bubble; its sent text opens on demand.
    const answerLine = page.locator('.t-block-answer');
    await expect(answerLine.getByText('Answered “Which day should we leave?”', { exact: true })).toBeVisible();
    await expect(page.locator('.terminal-message-user').getByText('For “Which day should we leave?” I pick: Saturday', { exact: true })).toHaveCount(0);
    const answerToggle = answerLine.getByRole('button', { name: 'Answered “Which day should we leave?”' });
    await answerToggle.click();
    await expect(answerLine.locator('.terminal-message-user').getByText('For “Which day should we leave?” I pick: Saturday', { exact: true })).toBeVisible();
    await answerToggle.click();
    await expect(page.getByText('Noted, thanks.', { exact: true })).toBeVisible();
    // Answered: the pick as text, at full contrast, with no control to send it again.
    await expectSubmitted(pollCard(page));
    await expect(pollCard(page).locator('.t-cb-row__a')).toHaveText('Saturday');
    await expect(pollCard(page).getByRole('radio')).toHaveCount(0);
    await expect(pollCard(page).getByRole('button')).toHaveCount(0);
    await expect(pollCard(page).locator('[data-mark="waiting"]')).toHaveCount(0);
    expect(mock.sent).toHaveLength(2);

    await page.setViewportSize({ width: 390, height: 844 });
    await expectFits(page, 390);
    await set.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/chat-blocks-phone.png`, animations: 'disabled' });
    expect(errors).toEqual([]);
  });

  test('a stored reply draws its form card; the answers send once, take the focus and stay a receipt after a reload', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const mock = await bootSeeded(page, seededWorkspace([seededThread('blocks-node', 'Trip', [FORM, STATS[0]])]), 1_500);
    await openThread(page, 'blocks-node');
    const set = page.locator('.t-chat-blocks');
    expect(await set.locator('[data-block-id]').evaluateAll((els) => els.map((el) => el.getAttribute('data-block-id')))).toEqual(['cb-form', 'cb-stat']);
    await expect(page.getByText('A few details first.', { exact: true })).toBeVisible();
    // Nothing is marked required: a chat form sends what is filled in.
    await expect(formCard(page).getByText('*', { exact: true })).toHaveCount(0);
    await expectDecisionSize(formCard(page).locator('.t-cb-foot').getByRole('button'));

    await formCard(page).getByRole('textbox', { name: 'City' }).fill('Lisbon');
    await formCard(page).getByRole('textbox', { name: 'Nights' }).fill('3');
    await formCard(page).getByRole('button', { name: 'Send', exact: true }).click();
    // The receipt takes the place of the control that sent it, and the focus with it, while the reply is on its way.
    const receipt = formCard(page).getByRole('group', { name: 'Trip details' });
    await expect(receipt).toBeFocused();
    // Every field's answer is listed under the title, label → value.
    await expect(receipt.locator('.t-cb-kv dt')).toHaveText(['City', 'Nights']);
    await expect(receipt.locator('.t-cb-kv dd')).toHaveText(['Lisbon', '3']);
    await expect.poll(() => mock.sent.length).toBe(1);
    expect(mock.sent[0]).toEqual({ path: expect.stringContaining('/chats/blocks-node/message'), displayText: 'Plan the trip with these details\n\n{"city":"Lisbon","nights":3}',
      blockAnswer: { messageId: 'blocks-node-a', blockId: 'cb-form', title: 'Trip details' } });
    expect(mock.submissions.map((row) => [row.host, row.blockId])).toEqual([['chat:blocks-node:blocks-node-a', 'cb-form']]);
    await expect(page.getByText('Noted, thanks.', { exact: true })).toBeVisible();

    await page.reload();
    await openThread(page, 'blocks-node');
    await expectSubmitted(formCard(page));
    await expect(formCard(page).locator('.t-cb-kv dd')).toHaveText(['Lisbon', '3']);
    await expect(formCard(page).getByRole('textbox')).toHaveCount(0);
    await expect(formCard(page).getByRole('button')).toHaveCount(0);
    expect(mock.sent).toHaveLength(1);
    await page.screenshot({ path: `${SHOTS}/chat-blocks-reloaded.png`, animations: 'disabled' });
    expect(errors).toEqual([]);
  });

  test('a pick whose option is longer than its column stays in its column', async ({ page }) => {
    const long = 'Add one probe in the shared service that every owner reports through, then split the metric by owner';
    const picks = { type: 'form', id: 'cb-picks', title: 'Decisions', prompt: 'Plan with these', fields: [
      { key: 'a', label: 'Timeout', type: 'select', options: ['Use the owner latency'] },
      { key: 'b', label: 'Metric', type: 'select', options: [long, 'Each owner'] },
      { key: 'c', label: 'Alarm', type: 'select', options: ['Split in two steps'] },
    ] };
    await bootSeeded(page, seededWorkspace([seededThread('picks-node', 'Picks', [picks])]));
    await openThread(page, 'picks-node');
    await formCard(page, 'cb-picks').getByRole('combobox', { name: 'Metric' }).selectOption({ label: long });
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expectFits(page, width);
      for (const field of await formCard(page, 'cb-picks').locator('.t-cb-field').all()) {
        const [box, select] = [await field.boundingBox(), await field.locator('select').boundingBox()];
        expect(select!.x).toBeGreaterThanOrEqual(box!.x - 1);
        expect(select!.x + select!.width).toBeLessThanOrEqual(box!.x + box!.width + 1);
      }
      await page.screenshot({ path: `${SHOTS}/chat-blocks-long-pick-${width}.png`, animations: 'disabled' });
    }
  });

  test('a pick whose longest option does not fit its half-width box takes the whole row; short ones share a row', async ({ page }) => {
    const picks = { type: 'form', id: 'cb-rows', title: 'Decisions', prompt: 'Plan with these', fields: [
      { key: 'a', label: 'Timeout', type: 'select', options: ['Use the owner latency', 'Keep it'] },
      { key: 'b', label: 'Alarm', type: 'select', options: ['Split in two steps'] },
      { key: 'c', label: 'Metric', type: 'select', options: ['Add one probe that every owner reports through', 'Each owner'] },
      { key: 'd', label: '指标', type: 'select', options: ['在共享服务里加一个探针，每个负责人都通过它上报', '分两步'] },
      { key: 'e', label: '告警', type: 'select', options: ['分两步拆开'] },
    ] };
    await bootSeeded(page, seededWorkspace([seededThread('rows-node', 'Rows', [picks])]));
    await page.setViewportSize({ width: 1280, height: 900 });
    await openThread(page, 'rows-node');
    const card = formCard(page, 'cb-rows');
    const form = (await card.locator('.t-cb-form').boundingBox())!;
    const field = async (name: string) => {
      const select = card.getByRole('combobox', { name });
      const row = select.locator('xpath=ancestor::div[contains(@class, "t-cb-field")][1]');
      return { place: await row.getAttribute('data-place'), box: (await row.boundingBox())!, select: (await select.boundingBox())! };
    };
    const [timeout, alarm, metric, zh, zhShort] = [await field('Timeout'), await field('Alarm'), await field('Metric'), await field('指标'), await field('告警')];
    for (const wide of [metric, zh]) {
      expect(wide.place).toBe('row');
      expect(wide.select.width).toBeGreaterThan(form.width - 2);
    }
    for (const short of [timeout, alarm]) {
      expect(short.place).toBe('half');
      expect(short.select.width).toBeLessThanOrEqual(form.width / 2);
    }
    // One left alone in its row takes all of it.
    expect(zhShort.place).toBe('row');
    // Two that fit sit side by side.
    expect(Math.abs(timeout.box.y - alarm.box.y)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: `${SHOTS}/chat-blocks-long-pick-row.png`, animations: 'disabled' });
  });

  test('Skip sends nothing and the card says so, after a reload too; a message the person writes after a reply answers its open cards in the chat', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const poll = { type: 'poll', id: 'zh-poll', question: '哪天出发？', options: ['周日晚上', '周一一早'] };
    const actions = { type: 'actions', id: 'next-steps', buttons: [{ label: 'Book it', prompt: 'Book the trip as planned' }, { label: 'Not yet', prompt: 'Not yet' }] };
    const mock = await bootSeeded(page, seededWorkspace([
      seededThread('skip-node', 'Skip', [poll]),
      seededThread('past-node', 'Past', [{ ...poll, id: 'old-poll' }], [
        { id: 'past-u2', role: 'user', content: '算了，我直接说：周一早上走' },
        { id: 'past-a2', role: 'assistant', content: '好的，周一早上出发。' },
      ]),
      // Another thread's reply after it is not the person's message: the card still takes their answer.
      seededThread('relay-node', 'Relay', [{ ...poll, id: 'relay-poll' }], [
        { id: 'relay-u2', role: 'user', content: '[Thread reply] 行程表排好了。',
          metadata: JSON.stringify({ threadMessage: { fromNodeId: 'planner-node', fromTitle: 'Planner', kind: 'reply', hop: 1 } }) },
        { id: 'relay-a2', role: 'assistant', content: '行程表到了，出发时间等你定。' },
      ]),
      // A reply from before a reply was held to one card: answering one answers the rest in the chat.
      seededThread('pair-node', 'Pair', [FORM, POLL]),
      seededThread('next-node', 'Next', [actions]),
    ]));

    await openThread(page, 'skip-node');
    // A card the agent wrote in Chinese still words its own buttons and lines in English.
    // What the Vote sends is its description (and its tip), not a line on the card.
    await expect(pollCard(page, 'zh-poll').getByRole('button', { name: 'Vote' })).toHaveAccessibleDescription('Sends your pick');
    expect((await pollCard(page, 'zh-poll').getByText('Sends your pick').boundingBox())!.width).toBeLessThanOrEqual(1);
    await expect(pollCard(page, 'zh-poll').getByRole('button', { name: 'Vote' })).toBeDisabled();
    await pollCard(page, 'zh-poll').getByRole('button', { name: 'Skip' }).click();
    await expect(pollCard(page, 'zh-poll').getByText('Skipped', { exact: true })).toBeVisible();
    await expect(pollCard(page, 'zh-poll').getByRole('radio')).toHaveCount(0);
    await expect(pollCard(page, 'zh-poll').getByRole('button')).toHaveCount(0);
    expect(mock.submissions.map((row) => [row.blockId, row.value])).toEqual([['zh-poll', null]]);
    expect(mock.sent).toHaveLength(0);

    await openThread(page, 'past-node');
    // The message that answered is known, so the card links to it.
    await expect(pollCard(page, 'old-poll').getByRole('button', { name: 'Answered in chat ↓' })).toBeVisible();
    await expect(pollCard(page, 'old-poll').getByRole('radio')).toHaveCount(0);
    await expect(pollCard(page, 'old-poll').getByRole('button')).toHaveCount(1);

    await openThread(page, 'relay-node');
    await expect(pollCard(page, 'relay-poll').getByRole('radio')).toHaveCount(2);
    await expect(pollCard(page, 'relay-poll').getByRole('button', { name: 'Skip' })).toBeVisible();
    await expect(pollCard(page, 'relay-poll').getByText('Answered in chat', { exact: true })).toHaveCount(0);

    await openThread(page, 'pair-node');
    await pollCard(page).locator('.t-cb-opt', { hasText: 'Friday' }).click();
    await pollCard(page).getByRole('button', { name: 'Vote' }).click();
    await expect.poll(() => mock.sent.length).toBe(1);
    await expectSubmitted(pollCard(page));
    await expect(formCard(page).getByText('Answered in chat ↓', { exact: true })).toBeVisible();
    await expect(formCard(page).getByRole('textbox')).toHaveCount(0);

    // Buttons: no card and no Skip; the press is the answer.
    await openThread(page, 'next-node');
    const next = blockCard(page, 'next-steps');
    await expect(next.getByRole('button')).toHaveCount(2);
    await expect(next.getByRole('button', { name: 'Skip' })).toHaveCount(0);
    await next.getByRole('button', { name: /^Book it/ }).click();
    await expect.poll(() => mock.sent.length).toBe(2);
    expect(mock.sent[1]).toMatchObject({ displayText: 'Book the trip as planned', blockAnswer: { messageId: 'next-node-a', blockId: 'next-steps', title: 'Book it' } });
    await expectSubmitted(next);
    // Only the button pressed, not the one it was offered with.
    await expect(next.getByText('Book it', { exact: true })).toBeVisible();
    await expect(next.getByText('Not yet')).toHaveCount(0);
    await expect(next.getByRole('button')).toHaveCount(0);

    await page.reload();
    await openThread(page, 'skip-node');
    await expect(pollCard(page, 'zh-poll').getByText('Skipped', { exact: true })).toBeVisible();
    await openThread(page, 'pair-node');
    await expectSubmitted(pollCard(page));
    await expect(formCard(page).getByText('Answered in chat ↓', { exact: true })).toBeVisible();
    expect(mock.sent).toHaveLength(2);
    expect(errors).toEqual([]);
  });
});
