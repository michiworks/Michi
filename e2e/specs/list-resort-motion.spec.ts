import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';

// A send bumps its thread's lastActiveAt (touch-tree) and sortTrees puts the
// thread first in its workspace (design-ba/g3 #sec-resort, approved
// 2026-11-30): in the sidebar's By-workspace list and in the Workspaces
// list by Last used, the rows between glide to their new places over DUR.move on
// EASE.drawer, land at once when the pointer is over the list (MO-02, TR-28),
// and land at once under reduced motion (MO-15).

const WS = 'resort-ws';
const THREADS = [
  { id: 'newest', title: 'Fix the failing pipeline', at: 3_000 },
  { id: 'middle', title: 'Release notes for 2.4', at: 2_000 },
  { id: 'oldest', title: 'Why does the sidebar jump', at: 1_000 },
];

async function boot(page: Page, reduceMotion = false) {
  await installMockApi(page, { custom: async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/agent-runs') { await route.fulfill({ json: { runs: [] } }); return true; }
    if (path === '/api/agent-runs/subscribe') { await route.fulfill({ contentType: 'text/event-stream', body: ': keepalive\n\n' }); return true; }
    return false;
  } });
  await page.addInitScript(({ ws, threads, reduceMotion }) => {
    const nodes = Object.fromEntries(threads.map(({ id, title }) => [id, {
      nodeId: id, kind: 'chat', chatId: null, projectId: ws, title, status: 'idle', followUps: [],
      messages: [{ id: `${id}-message`, role: 'user', text: `${title} content`, toolCalls: [], createdAt: 1 }],
    }]));
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({
      version: 6, activeProjectId: ws, nodes,
      projects: [{
        id: ws, name: 'Resort workspace', chatIds: threads.map((t) => t.id), edges: [],
        trees: threads.map(({ id, title, at }) => ({ id: `tree-${id}`, rootNodeId: id, name: title, createdAt: at, lastActiveAt: at })),
        activeTreeId: 'tree-newest', artifacts: [], createdAt: 1,
      }],
    }));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({
      reduceMotion, sidebarView: 'structure', sidebarCollapsed: false, onboardingCompletedAt: 1,
      sidebarExpanded: { workspaces: { [ws]: true }, threads: {}, branches: {} },
    }));
  }, { ws: WS, threads: THREADS, reduceMotion });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.locator('.terminal-sidebar [data-sidebar-row]')).toHaveCount(3);
}

interface Frame { t: number; tops: Record<string, number> }

/** Records the top of every matching row each frame until `read` is called. */
async function record(page: Page, selector: string, idAttr: string) {
  await page.evaluate(([selector, idAttr]) => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__frames = [];
    w.__stop = false;
    const t0 = performance.now();
    const tick = () => {
      const tops: Record<string, number> = {};
      for (const el of document.querySelectorAll<HTMLElement>(selector)) tops[el.getAttribute(idAttr)!] = el.getBoundingClientRect().top;
      w.__frames.push({ t: performance.now() - t0, tops });
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, [selector, idAttr] as const);
  return async (): Promise<Frame[]> => page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__stop = true;
    return w.__frames;
  });
}

/** The distinct tops one row passed through, rounded to the pixel. */
const path = (frames: Frame[], id: string) => frames.map((f) => Math.round(f.tops[id])).filter((top, i, all) => i === 0 || top !== all[i - 1]);

const settled = (page: Page, selector: string) => expect.poll(() => page.evaluate((selector) => (
  [...document.querySelectorAll(selector)].flatMap((el) => el.getAnimations({ subtree: true })).filter((a) => a.playState === 'running').length
), selector)).toBe(0);

async function sendIn(page: Page, text: string) {
  const composer = page.locator(COMPOSER_EDITOR).first();
  await composer.fill(text);
  await page.keyboard.press('Enter');
  await expect(page.locator('.terminal-message-assistant').getByText('This is a fake reply.').first()).toBeVisible();
}

test('a send moves its thread to the top of its workspace: the sidebar rows glide, and land at once under the pointer', async ({ page }) => {
  await boot(page);
  const sidebar = page.locator('.terminal-sidebar');
  const rows = '.terminal-sidebar [data-sidebar-row]';
  const order = () => page.locator(rows).evaluateAll((els) => els.map((el) => el.getAttribute('data-sidebar-row')));
  expect(await order()).toEqual(['newest', 'middle', 'oldest']);

  // Away from the pointer: the oldest thread, opened and sent to, glides to the top and the two above it glide down.
  await sidebar.locator('[data-sidebar-row="oldest"]').click();
  await expect(page.locator('.terminal-dashboard > [data-node-id="oldest"]')).toBeVisible();
  await page.locator(COMPOSER_EDITOR).first().click();
  const read = await record(page, rows, 'data-sidebar-row');
  await sendIn(page, 'Bump this thread');
  await expect.poll(order).toEqual(['oldest', 'newest', 'middle']);
  await settled(page, rows);
  await page.waitForTimeout(100);
  const frames = await read();
  const risen = path(frames, 'oldest');
  expect(risen[0], 'starts where it was').toBeGreaterThan(risen.at(-1)!);
  expect(risen.length, 'frames between the two places').toBeGreaterThanOrEqual(4);
  risen.slice(1).forEach((top, i) => expect(top, `frame ${i + 1} moves one way`).toBeLessThanOrEqual(risen[i]));
  const sunk = path(frames, 'newest');
  expect(sunk.length, 'the row above it glides down').toBeGreaterThanOrEqual(4);
  // The glide takes DUR.move (220 ms), give or take the frames around it; a jump would be one frame.
  const moving = frames.filter((f, i) => i > 0 && Math.round(f.tops.oldest) !== Math.round(frames[i - 1].tops.oldest));
  expect(moving.at(-1)!.t - moving[0].t).toBeLessThan(400);

  // Under the pointer: the list re-sorts at once, so nothing slides under the cursor.
  await sidebar.locator('[data-sidebar-row="middle"]').click();
  await expect(page.locator('.terminal-dashboard > [data-node-id="middle"]')).toBeVisible();
  await page.locator(COMPOSER_EDITOR).first().click();
  const over = await sidebar.locator('[data-sidebar-row="newest"]').boundingBox();
  await page.mouse.move(over!.x + over!.width / 2, over!.y + over!.height / 2);
  const readUnder = await record(page, rows, 'data-sidebar-row');
  await sendIn(page, 'Bump under the pointer');
  await expect.poll(order).toEqual(['middle', 'oldest', 'newest']);
  await page.waitForTimeout(300);
  expect(path(await readUnder(), 'middle').length, 'one jump, no frames between').toBeLessThanOrEqual(2);

});

for (const trigger of ['os', 'setting']) test(`under reduced motion (${trigger}) the rows land at once`, async ({ page }) => {
  // Motion reads the OS setting when an element mounts, so it is set before the page loads.
  if (trigger === 'os') await page.emulateMedia({ reducedMotion: 'reduce' });
  await boot(page, trigger === 'setting');
  const sidebar = page.locator('.terminal-sidebar');
  const rows = '.terminal-sidebar [data-sidebar-row]';
  const order = () => page.locator(rows).evaluateAll((els) => els.map((el) => el.getAttribute('data-sidebar-row')));
  await sidebar.locator('[data-sidebar-row="oldest"]').click();
  await expect(page.locator('.terminal-dashboard > [data-node-id="oldest"]')).toBeVisible();
  await page.locator(COMPOSER_EDITOR).first().click();
  const read = await record(page, rows, 'data-sidebar-row');
  await sendIn(page, 'Bump under reduced motion');
  await expect.poll(order).toEqual(['oldest', 'newest', 'middle']);
  await page.waitForTimeout(300);
  const frames = await read();
  expect(path(frames, 'oldest').length, 'one jump, no frames between').toBeLessThanOrEqual(2);
  expect(path(frames, 'newest').length, 'one jump, no frames between').toBeLessThanOrEqual(2);
});

// The Workspaces list by Last used: a reply arriving in a thread (a
// turn_start frame on the background feed, whose messages carry a new
// createdAt) moves its workspace up.
const LIST_ROWS = '.terminal-content-col [data-testid^="workspace-list-row-"]';
const listWorkspace = (id: string, name: string, at: number) => ({
  workspace: { id, name, active_tree_id: `tree-${id}`, created_at: at },
  trees: [{ id: `tree-${id}`, workspace_id: id, root_node_id: `node-${id}`, name: `${name} thread`, created_at: at, last_active_at: at }],
  nodes: [{ id: `node-${id}`, kind: 'chat', workspace_id: id, tree_id: `tree-${id}`, acp_session_id: `node-${id}`, runtime_id: 'mock', title: `${name} thread`, status: 'idle', created_at: at }],
  edges: [],
  messages: [
    { id: `u-${id}`, node_id: `node-${id}`, role: 'user', content: 'Go on', seq: 0, created_at: at },
    { id: `a-${id}`, node_id: `node-${id}`, role: 'assistant', content: 'Working on it.', seq: 1, created_at: at + 1 },
  ],
  artifacts: [],
});

async function bootList(page: Page, thirdName = 'Gamma') {
  let deliver!: (body: string) => void;
  const feed = new Promise<string>((resolve) => { deliver = resolve; });
  await page.addInitScript(() => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false }));
    localStorage.setItem('michi:migrated', '1');
  });
  await installMockApi(page, {
    workspaces: [listWorkspace('first', 'Alpha', 3_000_000), listWorkspace('second', 'Beta', 2_000_000), listWorkspace('third', thirdName, 1_000_000)],
    backgroundFeed: (connection) => (connection === 1 ? feed : ': keepalive\n\n'),
    custom: async (route) => {
      const path = new URL(route.request().url()).pathname.replace(/^.*\/api/, '');
      if (path === '/agent-runs') { await route.fulfill({ json: { runs: [] } }); return true; }
      if (path === '/agent-runs/subscribe') { await route.fulfill({ contentType: 'text/event-stream', body: ': keepalive\n\n' }); return true; }
      return false;
    },
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.locator('.home-page')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+O');
  await expect(page.locator(LIST_ROWS)).toHaveCount(3);
  // A reply from the agent in one thread: its turn starts, says a word and ends.
  return (id: string) => {
    const nodeId = `node-${id}`;
    const frame = (event: string, seq: number, data: Record<string, unknown>) =>
      `event: ${event}\ndata: ${JSON.stringify({ chatId: nodeId, nodeId, turnId: `turn-${id}-2`, assistantId: `a-${id}-2`, seq, ...data })}\n\n`;
    deliver(frame('turn_start', 0, { selfInitiated: true, userText: '' }) + frame('chunk', 1, { text: 'Done.' }) + frame('done', 2, { persisted: true }));
  };
}

const listOrder = (page: Page) => page.locator(LIST_ROWS).evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!.replace('workspace-list-row-', '')));

test('a reply in a thread moves its workspace up the Workspaces list by Last used: the rows glide', async ({ page }) => {
  const deliver = await bootList(page);
  expect(await listOrder(page)).toEqual(['first', 'second', 'third']);
  // The pointer rests on the sidebar.
  await page.mouse.move(120, 600);
  const read = await record(page, LIST_ROWS, 'data-testid');
  deliver('third');
  await expect.poll(() => listOrder(page)).toEqual(['third', 'first', 'second']);
  await settled(page, LIST_ROWS);
  await page.waitForTimeout(100);
  const frames = await read();
  const risen = path(frames, 'workspace-list-row-third');
  expect(risen.length, 'frames between the two places').toBeGreaterThanOrEqual(4);
  risen.slice(1).forEach((top, i) => expect(top, `frame ${i + 1} moves one way`).toBeLessThanOrEqual(risen[i]));
  expect(path(frames, 'workspace-list-row-first').length, 'the row above it glides down').toBeGreaterThanOrEqual(4);
});

test('the Workspaces list re-sorts at once under the pointer', async ({ page }) => {
  const deliver = await bootList(page);
  const over = await page.locator(LIST_ROWS).first().boundingBox();
  await page.mouse.move(over!.x + over!.width / 2, over!.y + over!.height / 2);
  const read = await record(page, LIST_ROWS, 'data-testid');
  deliver('third');
  await expect.poll(() => listOrder(page)).toEqual(['third', 'first', 'second']);
  await page.waitForTimeout(300);
  expect(path(await read(), 'workspace-list-row-third').length, 'one jump, no frames between').toBeLessThanOrEqual(2);
});

test('a sort the user changes re-renders the Workspaces list in one frame', async ({ page }) => {
  await bootList(page, 'Aardvark');
  await page.mouse.move(120, 600);
  const read = await record(page, LIST_ROWS, 'data-testid');
  await page.getByRole('button', { name: 'Last used' }).click();
  await page.getByRole('menuitemradio', { name: 'Name' }).click();
  await expect.poll(() => listOrder(page)).toEqual(['third', 'first', 'second']);
  await page.waitForTimeout(300);
  expect(path(await read(), 'workspace-list-row-third').length, 'one jump, no frames between').toBeLessThanOrEqual(2);
});
