import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import type { PageBlock } from 'michi-shared';
import { installMockApi } from '../fixtures/mockApi';
import { openArea, openSettings, openThreadFromSidebar, settingsMain } from '../fixtures/shell';
import { createSpacesLiveUpdatesMock, liveAssistant, liveWorkspace, LIVE_PAGE_ID } from '../fixtures/spacesLiveUpdatesFixtures';

// A move of the pointer restyles what its hover changes, not the surface it
// is on: the same sweep restyles as many elements on a page or a thread five
// times as long. Chromium keys :hover invalidation by the pseudo-class, not by
// the element, so one `:hover ~ … ~ *` anywhere in the app makes every hover
// restyle all that follows it; an attribute on the document that changes as
// the pointer crosses its blocks restyles every block's chrome. The counts
// come from the trace, so the check does not depend on the machine's speed.
// A :has() on a container costs as much in Electron, not in the Chromium
// these tests run: designScans PF-01 and PF-02 hold those rules.

const SHORT = 16;
const LONG = 5 * SHORT;
/** How many more elements the sweep may restyle on the long surface than on the short one. */
const GROWTH = 1.3;

type Surface = 'page' | 'thread';
type Setup = { size: number; css?: string };

function docBlocks(count: number): PageBlock[] {
  return Array.from({ length: count }, (_, i): PageBlock => i % 4 === 0
    ? { id: `section-${i}`, rev: 1, type: 'heading', text: `Part ${i / 4 + 1}` }
    : { id: `section-${i}`, rev: 1, type: 'markdown', text: `The review compares **adoption**, feedback and readiness.\n\n- First point ${i}\n- Second point ${i}` });
}

/** A thread that ends on a run of three replies, with follow-ups under the last. */
function thread(count: number) {
  const id = liveWorkspace.workspace.id;
  return {
    ...liveWorkspace,
    workspace: { ...liveWorkspace.workspace, active_tree_id: 'tree-hover' },
    trees: [{ id: 'tree-hover', workspace_id: id, root_node_id: 'hover-root', name: 'Hover thread', created_at: 1, last_active_at: 1 }],
    nodes: [{ id: 'hover-root', kind: 'chat', acp_session_id: 'hover-root', runtime_id: 'mock', workspace_id: id, tree_id: 'tree-hover', title: 'Hover thread', status: 'idle', created_at: 1,
      follow_ups: JSON.stringify(['What changed?', 'What is next?']), follow_ups_source_message_id: `m${count - 1}` }],
    messages: Array.from({ length: count }, (_, i) => ({ i, reply: i % 2 === 1 || i === count - 2 })).map(({ i, reply }) => ({
      id: `m${i}`, node_id: 'hover-root', role: reply ? 'assistant' : 'user', seq: i, created_at: 2 + i,
      content: reply ? `#### Answer ${i}\n\nThe change keeps **state** where code knows it.\n\n- One\n- Two\n\n\`\`\`ts\nconst x = ${i};\n\`\`\`` : `Question ${i}?`,
    })),
  };
}

/** Boots Michi and opens every area once, as in a day's use, so each :has() rule has been matched; ends on the surface. */
async function open(page: Page, surface: Surface, { size, css }: Setup): Promise<Locator> {
  await page.setViewportSize({ width: 1512, height: 982 });
  await page.addInitScript(() => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1 }));
    localStorage.setItem('michi:migrated', '1');
  });
  const mock = createSpacesLiveUpdatesMock();
  const blocks = surface === 'page' ? size : SHORT;
  mock.pages.set(LIVE_PAGE_ID, { ...mock.pages.get(LIVE_PAGE_ID)!, blocks: docBlocks(blocks) });
  const messages = surface === 'thread' ? size : SHORT;
  await installMockApi(page, { workspaces: [thread(messages), liveAssistant], custom: mock.handle });
  await page.goto('/');
  await expect(page.locator('.home-page')).toBeVisible();
  if (css) await page.addStyleTag({ content: css });
  const pane = page.locator('.terminal-pane[data-node-id="hover-root"]');
  const toThread = async () => {
    await openArea(page, 'conversations');
    await openThreadFromSidebar(page, 'Hover thread');
    await expect(pane.locator('[data-msg-id]')).toHaveCount(messages);
  };
  await toThread();
  await openArea(page, 'scheduled');
  await openArea(page, 'settings');
  await expect(settingsMain(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await openArea(page, 'spaces');
  await page.locator('.spaces-side').getByRole('button', { name: 'Release work', exact: true }).click();
  await page.locator('.spaces-home-space-card').filter({ hasText: 'Live release' }).click();
  const doc = page.getByRole('main', { name: 'Live release', exact: true });
  await expect(doc.locator('.michi-doc-block')).toHaveCount(blocks);
  await expect(doc).not.toHaveAttribute('data-arriving');
  if (surface === 'page') return doc;
  await toThread();
  return pane;
}

async function nextFrame(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

/** The elements each style recalc restyled while `act` ran, sorted. */
async function restyledBy(page: Page, act: () => Promise<void>): Promise<number[]> {
  const cdp = await page.context().newCDPSession(page);
  const events: Array<{ name: string; ph: string; args?: { elementCount?: number } }> = [];
  cdp.on('Tracing.dataCollected', ({ value }) => events.push(...(value as unknown as typeof events)));
  await nextFrame(page);
  await cdp.send('Tracing.start', { categories: 'devtools.timeline', transferMode: 'ReportEvents' });
  await act();
  const done = new Promise<void>(resolve => cdp.once('Tracing.tracingComplete', () => resolve()));
  await cdp.send('Tracing.end');
  await done;
  await cdp.detach();
  return events
    .filter(event => event.name === 'UpdateLayoutTree' && event.ph === 'X' && (event.args?.elementCount ?? 0) > 0)
    .map(event => event.args!.elementCount!)
    .sort((a, b) => a - b);
}

/** Sweeps the pointer down and up the visible part of the region. */
async function sweep(page: Page, region: Locator): Promise<number[]> {
  const box = (await region.boundingBox())!;
  const x = box.x + box.width * 0.4;
  const top = Math.max(box.y + 8, 8), bottom = Math.min(box.y + box.height, page.viewportSize()!.height) - 8;
  await page.mouse.move(box.x + 4, top);
  return restyledBy(page, async () => {
    for (let y = top; y <= bottom; y += 12) { await page.mouse.move(x, y); await nextFrame(page); }
    for (let y = bottom; y >= top; y -= 12) { await page.mouse.move(x, y); await nextFrame(page); }
  });
}

const p90 = (counts: number[]) => counts[Math.floor(counts.length * 0.9)] ?? 0;

async function cost(browser: Browser, surface: Surface, setup: Setup) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const counts = await sweep(page, await open(page, surface, setup));
    const result = { surface, size: setup.size, dom: await page.evaluate(() => document.getElementsByTagName('*').length), recalcs: counts.length,
      restyled: counts.reduce((sum, count) => sum + count, 0), p90: p90(counts), max: counts.at(-1) ?? 0 };
    console.log(`[hover-restyle] ${JSON.stringify(result)}`);
    return result;
  } finally {
    await context.close();
  }
}

/** The elements the sweep restyled on the long surface over the short one. */
async function growth(browser: Browser, surface: Surface, css?: string) {
  const short = await cost(browser, surface, { size: SHORT, css });
  const long = await cost(browser, surface, { size: LONG, css });
  expect(short.recalcs, `${surface}: the sweep changed no hover`).toBeGreaterThan(20);
  expect(long.dom, `${surface}: the long surface is not larger`).toBeGreaterThan(short.dom * 1.5);
  return { short, long, ratio: long.restyled / Math.max(short.restyled, 1) };
}

test.describe('hover restyle cost', () => {
  test.describe.configure({ timeout: 180_000 });

  for (const surface of ['page', 'thread'] as const) {
    test(`a hover on a ${surface} costs the same on a longer one`, async ({ browser }) => {
      const { short, long, ratio } = await growth(browser, surface);
      expect(ratio, `elements restyled by the sweep: ${short.restyled} with ${SHORT}, ${long.restyled} with ${LONG}`).toBeLessThanOrEqual(GROWTH);
    });
  }

  // The check stays sensitive: the rule index.css had until this spec, put back, makes a page's sweep grow with the page.
  test('it catches a hover followed by `~ *`', async ({ browser }) => {
    const { ratio } = await growth(browser, 'page',
      '.terminal-message-frame[data-run-part]:hover ~ .terminal-message-frame[data-run-end]:not(.terminal-message-frame[data-run-part]:hover ~ [data-run-end] ~ *) .t-msg-actions { opacity: 1; }');
    expect(ratio).toBeGreaterThan(GROWTH);
  });
});

/** The elements restyled by one message put above a thread of `size`, as an older batch is, and how many it holds. */
async function addAbove(browser: Browser, size: number, css?: string): Promise<{ restyled: number; held: number }> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const pane = await open(page, 'thread', { size, css });
    await expect(pane.locator('.t-followups[data-heading="meta"]')).toBeVisible();
    await expect(pane.locator('[data-run-end]')).toHaveCount(1);
    const row = pane.locator('[data-msg-id="m1"]');
    const held = await row.evaluate((element) => 1 + element.getElementsByTagName('*').length);
    const counts = await restyledBy(page, async () => {
      await row.evaluate((element) => { element.parentElement!.prepend(element.cloneNode(true)); });
      await nextFrame(page);
    });
    const restyled = counts.reduce((sum, count) => sum + count, 0);
    console.log(`[message-restyle] ${JSON.stringify({ size, restyled, held })}`);
    return { restyled, held };
  } finally {
    await context.close();
  }
}

// A thread mounts in batches and grows as it is used. A rule that goes from
// one message to a sibling (`.message:hover ~ .message`, `.message + .rows`)
// marks the list, and Chromium then restyles all of it for each row added.
test.describe('added message restyle cost', () => {
  test.describe.configure({ timeout: 180_000 });

  test('a message added to a thread costs the same in a longer one', async ({ browser }) => {
    const { restyled: short } = await addAbove(browser, SHORT);
    const { restyled: long } = await addAbove(browser, LONG);
    expect(short, 'the added message restyled nothing').toBeGreaterThan(5);
    expect(long, `elements restyled: ${short} with ${SHORT}, ${long} with ${LONG}`).toBeLessThanOrEqual(short * GROWTH);
  });

  // The selection colour is the shell's and inherited. Chromium counts each ::selection and ::highlight() style it
  // works out as one more restyle, so a rule for every element in the shell costs four more for each.
  test('a message added takes its selection colour from the shell', async ({ browser }) => {
    const { restyled, held } = await addAbove(browser, SHORT);
    expect(restyled, `elements restyled for a message of ${held}`).toBeLessThan(held * 2);
    const page = await browser.newPage();
    const pane = await open(page, 'thread', { size: SHORT });
    const colour = (target: Locator) => target.evaluate((element) => getComputedStyle(element, '::selection').backgroundColor);
    const shell = await colour(page.locator('.terminal-shell'));
    expect(shell).toMatch(/ \/ 0\.26\)$/);
    for (const target of [pane.locator('[data-msg-id="m1"] strong').first(), pane.locator('[data-msg-id="m1"] code').first(), pane.getByRole('textbox').first()]) {
      expect(await colour(target)).toBe(shell);
    }
    await page.close();
  });
});

/** The colours a reader sees: the shell's ground and ink, the last message and its code, and buttons that carry a hover fade. */
const seenColours = (page: Page) => page.evaluate((last) => Object.fromEntries(
  ['html', '.terminal-shell', `[data-msg-id="${last}"] strong`, `[data-msg-id="${last}"] .michi-code-token`, '.topbar-icon-btn', '.area-rail__btn']
    .map((selector) => {
      const style = getComputedStyle(document.querySelector(selector)!);
      return [selector, [style.color, style.backgroundColor, style.borderTopColor]];
    })), `m${SHORT - 1}`);

// A palette change is a one-frame cut (designScans TR-38). Every element takes new colours, so one restyle of the
// page is its price; it was paid three times over, and each hover fade in the thread ran and sent its events.
test.describe('palette switch', () => {
  test.describe.configure({ timeout: 180_000 });

  test('it restyles the page once and starts no colour fade', async ({ page }) => {
    await open(page, 'thread', { size: SHORT });
    await openSettings(page, 'Appearance');
    const palette = (name: string) => page.getByRole('group', { name: 'Palette' }).getByRole('button', { name, exact: true });
    await palette('Bone').click();
    await expect(palette('Bone')).toHaveAttribute('aria-pressed', 'true');
    await page.evaluate(() => {
      const seen = window as unknown as { fades: string[] };
      seen.fades = [];
      document.addEventListener('transitionrun', (event) => { if (/color|shadow|fill|stroke/.test(event.propertyName)) seen.fades.push(event.propertyName); }, true);
    });
    // Light to dark, then dark to dark. A scripted click: the pointer crossing the page would start hover fades of its own.
    for (const name of ['Monokai', 'Gruvbox']) {
      const dom = await page.evaluate(() => document.getElementsByTagName('*').length);
      const counts = await restyledBy(page, async () => {
        await palette(name).evaluate((button: HTMLButtonElement) => button.click());
        for (let frame = 0; frame < 6; frame += 1) await nextFrame(page);
      });
      console.log(`[palette-restyle] ${JSON.stringify({ name, dom, counts })}`);
      expect(counts.filter((count) => count > dom * 0.8), `${name}: restyles of the whole page`).toHaveLength(1);
    }
    expect(await page.evaluate(() => (window as unknown as { fades: string[] }).fades)).toEqual([]);

    // The cut lands on the palette's own colours: the same as a page that opened in it.
    await page.keyboard.press('Escape');
    await expect(settingsMain(page)).toBeHidden();
    await page.mouse.move(0, 0);
    const switched = await seenColours(page);
    await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, terminalPalette: 'gruvbox' })));
    await page.goto('/');
    await openArea(page, 'conversations');
    await openThreadFromSidebar(page, 'Hover thread');
    await expect(page.locator(`[data-msg-id="m${SHORT - 1}"] .michi-code-token`).first()).toBeVisible();
    await page.mouse.move(0, 0);
    await expect.poll(() => seenColours(page)).toEqual(switched);
  });

  test('a phone paints its root the top bar’s colour, and a wide window does not keep it', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const page = await context.newPage();
    await page.addInitScript(() => {
      localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, terminalPalette: 'monokai' }));
      localStorage.setItem('michi:migrated', '1');
    });
    await installMockApi(page, { workspaces: [thread(SHORT), liveAssistant], custom: createSpacesLiveUpdatesMock().handle });
    await page.goto('/');
    await expect(page.locator('.home-page')).toBeVisible();
    const colours = () => page.evaluate(() => {
      const ground = (element: Element) => getComputedStyle(element).backgroundColor;
      return { html: ground(document.documentElement), body: ground(document.body), band: document.querySelector('meta[name="theme-color"]')!.getAttribute('content') };
    });
    await expect.poll(async () => { const { html, body, band } = await colours(); return html === band && body === band; }).toBe(true);
    await page.setViewportSize({ width: 1200, height: 844 });
    await expect.poll(() => page.evaluate(() => [document.documentElement, document.body].map((root) => root.style.backgroundColor))).toEqual(['', '']);
    await context.close();
  });
});
