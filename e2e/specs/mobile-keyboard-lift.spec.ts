import { expect, test, type Browser, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openArea, openThreadFromSidebar } from '../fixtures/shell';

// Model viewport geometry; native iOS focus-time page panning still needs an
// iPhone check. Chromium and Playwright WebKit do not reproduce it exactly.
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const WIDTH = 440;
const HEIGHT = 900;
// The keyboard with its ^ ∨ ✓ bar: Safari leaves both out of the visual viewport.
const KEYBOARD = 336;
const COMPOSER = '.terminal-dashboard .terminal-composer';
const TRANSCRIPT = '.terminal-dashboard .terminal-pane__transcript';

/** An iPhone page whose visual viewport `keyboard()` drives. */
async function iPhonePage(browser: Browser, baseURL: string | undefined) {
  const context = await browser.newContext({ baseURL, viewport: { width: WIDTH, height: HEIGHT }, hasTouch: true, isMobile: true, userAgent: IPHONE_UA });
  const page = await context.newPage();
  await page.addInitScript(() => {
    const viewport = Object.assign(new EventTarget(), { offsetTop: 0, offsetLeft: 0, pageTop: 0, pageLeft: 0, width: innerWidth, height: innerHeight, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => viewport });
    (window as unknown as { keyboard: (h: number) => void }).keyboard = (h) => {
      viewport.height = innerHeight - h;
      viewport.dispatchEvent(new Event('resize'));
    };
  });
  return { context, page };
}

async function bootIPhone(browser: Browser, baseURL: string | undefined, reduceMotion: boolean) {
  const { context, page } = await iPhonePage(browser, baseURL);
  await installMockApi(page, {});
  await page.addInitScript(({ width, keyboard, reduceMotion }) => {
    localStorage.clear(); sessionStorage.clear();
    // The keyboard came up here before, so a tap can lift for it at once.
    localStorage.setItem('michi:keyboardHeight', JSON.stringify({ width, height: keyboard }));
    const answer = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1}: a quiet workspace keeps each conversation where it was left.`).join('\n\n');
    const nodes = { root: {
      nodeId: 'root', title: 'Root note', kind: 'chat', chatId: null, projectId: 'phone', status: 'idle', followUps: [], messagesLoaded: true,
      messages: [{ id: 'q', role: 'user', text: 'Root note', toolCalls: [], createdAt: 1 },
        { id: 'a', role: 'assistant', text: answer, toolCalls: [], createdAt: 2 }],
    } };
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({ version: 6, activeProjectId: 'phone', nodes, projects: [{
      id: 'phone', name: 'Mobile workspace', createdAt: 1, chatIds: ['root'], activeTreeId: 'tree',
      trees: [{ id: 'tree', rootNodeId: 'root', name: 'Root note', createdAt: 1, lastActiveAt: 2 }], edges: [],
    }] }));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: true, reduceMotion }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'phone::tree': ['root'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'phone::tree': 'root' }));
  }, { width: WIDTH, keyboard: KEYBOARD, reduceMotion });
  await page.goto('/');
  await openThreadFromSidebar(page, 'Root note');
  await expect(page.locator(COMPOSER)).toHaveAttribute('data-collapsed', 'true');
  await page.evaluate(() => document.fonts.ready);
  return { context, page };
}

const keyboard = (page: Page, height: number) => page.evaluate((h) => (window as unknown as { keyboard: (h: number) => void }).keyboard(h), height);
const field = (page: Page) => page.locator(`${COMPOSER} [contenteditable="true"]`);
const composerBottom = async (page: Page) => { const box = (await page.locator(COMPOSER).boundingBox())!; return Math.round(box.y + box.height); };
const scrollTop = (page: Page) => page.locator(TRANSCRIPT).evaluate((el) => el.scrollTop);
/** Scroll as the reader would: the wheel ends the pane's open-time restore, which holds its place. */
const scrollTo = (page: Page, where: 'middle' | 'end') => page.locator(TRANSCRIPT).evaluate((el, where) => {
  el.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 }));
  el.scrollTop = where === 'end' ? el.scrollHeight : (el.scrollHeight - el.clientHeight) / 2;
}, where);

for (const reduceMotion of [false, true]) {
  test(`a transcript read above its end stays put while the composer rides the keyboard (reduce motion: ${reduceMotion})`, async ({ browser, baseURL }) => {
    const { context, page } = await bootIPhone(browser, baseURL, reduceMotion);
    try {
      const rest = await composerBottom(page);
      const topbar = await page.locator('.terminal-topbar').boundingBox();
      const body = await page.locator(TRANSCRIPT).boundingBox();
      await scrollTo(page, 'middle');
      const index = await page.locator(TRANSCRIPT).evaluate((el) => {
        const middle = el.getBoundingClientRect().top + el.clientHeight / 2;
        return [...el.querySelectorAll('p')].findIndex((p) => { const r = p.getBoundingClientRect(); return r.top <= middle && r.bottom >= middle; });
      });
      expect(index).toBeGreaterThan(0);
      const probe = page.locator(`${TRANSCRIPT} p`).nth(index);
      const top = (await probe.boundingBox())!.y;
      const scrolled = await scrollTop(page);

      await field(page).tap();
      await expect(field(page)).toBeFocused();
      // The tap lifts for the keyboard it remembers, before the viewport reports one
      // (which gives up on it after 1.2s).
      await expect.poll(() => composerBottom(page), { timeout: 1000 }).toBe(HEIGHT - KEYBOARD - 12);
      expect(await field(page).evaluate((el) => el.style.transform)).toBe('');
      await keyboard(page, KEYBOARD);
      await expect.poll(() => composerBottom(page)).toBe(HEIGHT - KEYBOARD - 12);
      expect(await page.locator('.terminal-topbar').boundingBox()).toEqual(topbar);
      expect(await page.locator(TRANSCRIPT).boundingBox()).toEqual(body);
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      expect((await probe.boundingBox())!.y).toBe(top);
      expect(await scrollTop(page)).toBe(scrolled);

      await keyboard(page, 0);
      await expect(page.locator(COMPOSER)).toHaveAttribute('data-collapsed', 'true');
      await expect.poll(() => composerBottom(page)).toBe(rest);
      expect((await probe.boundingBox())!.y).toBe(top);
    } finally {
      await context.close();
    }
  });

  test(`a transcript read at its end keeps its last lines above the lifted composer (reduce motion: ${reduceMotion})`, async ({ browser, baseURL }) => {
    const { context, page } = await bootIPhone(browser, baseURL, reduceMotion);
    try {
      await scrollTo(page, 'end');
      await field(page).tap();
      await keyboard(page, KEYBOARD);
      await expect.poll(() => composerBottom(page)).toBe(HEIGHT - KEYBOARD - 12);
      const composerTop = (await page.locator(COMPOSER).boundingBox())!.y;
      const last = (await page.locator(`${TRANSCRIPT} p`).last().boundingBox())!;
      expect(last.y + last.height).toBeLessThanOrEqual(composerTop);
      expect(await page.locator(TRANSCRIPT).evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
    } finally {
      await context.close();
    }
  });
}

test('a send lays the pane out for the lowered keyboard once, and the card and the lines slide down together', async ({ browser, baseURL }) => {
  const { context, page } = await bootIPhone(browser, baseURL, false);
  try {
    await scrollTo(page, 'end');
    await field(page).tap();
    await keyboard(page, KEYBOARD);
    await expect.poll(() => composerBottom(page)).toBe(HEIGHT - KEYBOARD - 12);
    await page.keyboard.type('Go on');
    await page.evaluate(({ composer, transcript }) => {
      const seen = { rooms: new Set<string>(), starts: [] as unknown[][] };
      (window as unknown as { seen: typeof seen }).seen = seen;
      const pane = document.querySelector<HTMLElement>(transcript)!;
      const card = document.querySelector<HTMLElement>(composer)!;
      const slides = (el: Element) => el.getAnimations().filter((a) => (a.effect as KeyframeEffect).getKeyframes().some((k) => 'transform' in k));
      const watch = () => {
        seen.rooms.add(pane.style.paddingBottom);
        const running = [card, pane.firstElementChild!].map((el) => slides(el)[0]?.startTime ?? null);
        if (running.every((start) => start !== null)) seen.starts.push(running);
        requestAnimationFrame(watch);
      };
      watch();
    }, { composer: COMPOSER, transcript: TRANSCRIPT });
    await page.locator(`${COMPOSER} button[aria-label^="Send"]`).tap();
    await keyboard(page, 0);
    await expect(page.locator(COMPOSER)).toHaveAttribute('data-collapsed', 'true');
    await expect.poll(() => composerBottom(page)).toBe(HEIGHT - 12);
    const { rooms, starts } = await page.evaluate(() => {
      const { seen } = window as unknown as { seen: { rooms: Set<string>; starts: number[][] } };
      return { rooms: [...seen.rooms], starts: seen.starts };
    });
    // Lifted, lowered, and lowered with the card back at one row.
    expect(rooms.length).toBeLessThanOrEqual(3);
    expect(starts.length).toBeGreaterThan(0);
    for (const [card, lines] of starts) expect(lines).toBe(card);
  } finally {
    await context.close();
  }
});

/**
 * WebKit's push to the caret: it scrolls the page itself, though a page as
 * tall as its window has nowhere to scroll. Chromium will not, so a spacer
 * after the app gives the page that range; the scroll and its event are then
 * the browser's own. The shell moves up with the page, the layout viewport and
 * the emulated visual viewport do not, as in the owner's screenshot.
 */
const pushPage = (page: Page, by: number) => page.evaluate((by) => {
  const spacer = document.createElement('div');
  spacer.style.height = `${by}px`;
  document.body.append(spacer);
  window.scrollTo(0, by);
  return window.scrollY;
}, by);
const settledScroll = (page: Page) => page.evaluate(() => new Promise<number>((resolve) =>
  requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve(window.scrollY))))));

test('a page WebKit pushes up under the keyboard comes back, and the composer stays on the keyboard', async ({ browser, baseURL }) => {
  const { context, page } = await bootIPhone(browser, baseURL, false);
  try {
    const topbar = await page.locator('.terminal-topbar').boundingBox();
    await scrollTo(page, 'middle');
    const scrolled = await scrollTop(page);
    await field(page).tap();
    await keyboard(page, KEYBOARD);
    await expect.poll(() => composerBottom(page)).toBe(HEIGHT - KEYBOARD - 12);

    expect(await pushPage(page, 207)).toBe(207);
    expect(await settledScroll(page)).toBe(0);
    await expect.poll(() => composerBottom(page)).toBe(HEIGHT - KEYBOARD - 12);
    expect(await page.locator('.terminal-topbar').boundingBox()).toEqual(topbar);
    expect(await scrollTop(page)).toBe(scrolled);
    await expect(field(page)).toBeFocused();
  } finally {
    await context.close();
  }
});

test('a push before the keyboard is reported ends the same way', async ({ browser, baseURL }) => {
  const { context, page } = await bootIPhone(browser, baseURL, false);
  try {
    const topbar = await page.locator('.terminal-topbar').boundingBox();
    await field(page).tap();
    expect(await pushPage(page, 207)).toBe(207);
    await keyboard(page, KEYBOARD);
    expect(await settledScroll(page)).toBe(0);
    await expect.poll(() => composerBottom(page)).toBe(HEIGHT - KEYBOARD - 12);
    expect(await page.locator('.terminal-topbar').boundingBox()).toEqual(topbar);
  } finally {
    await context.close();
  }
});

test('the line at the bottom of a page stays on the keyboard through the same push', async ({ browser, baseURL }) => {
  const { context, page } = await iPhonePage(browser, baseURL);
  try {
    await page.addInitScript(() => {
      localStorage.setItem('michi:migrated', '1');
      localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false, reduceMotion: true }));
    });
    await installMockApi(page, {
      workspaces: [{ workspace: { id: 'ws-1', name: 'Michi', created_at: 1 }, trees: [], nodes: [], edges: [], messages: [], contexts: [], artifacts: [] }],
      custom: async (route) => {
        const path = new URL(route.request().url()).pathname;
        const runs = { runtimeId: 'mock', providerId: null, modelId: null, reasoning: null };
        // The line is there only when the agent that takes it is.
        const json = path === '/api/scheduled-jobs' ? { jobs: [], scheduler: { active: true, serviceMode: true, timezone: 'UTC' } }
          : path === '/api/assistant' ? { nodeId: 'assistant', treeId: 'tree-assistant', workspaceId: 'ws-assistant', settings: runs, conversation: runs, conversationFollowsGlobal: true, supportedRuntimes: ['mock'] }
            : null;
        if (!json) return false;
        await route.fulfill({ json });
        return true;
      },
    });
    await page.goto('/');
    await openArea(page, 'scheduled');
    // A phone reaches Scheduled with its list in the drawer: close it to see the page.
    await page.keyboard.press('Escape');
    await expect(page.locator('.scheduled-side')).toBeHidden();
    const bar = page.locator('.ask-bar');
    const barBottom = async () => { const box = (await bar.boundingBox())!; return Math.round(box.y + box.height); };
    await expect.poll(barBottom).toBe(HEIGHT);
    const topbar = await page.locator('.terminal-topbar').boundingBox();

    await bar.getByRole('textbox').tap();
    await keyboard(page, KEYBOARD);
    await expect.poll(barBottom).toBe(HEIGHT - KEYBOARD);
    expect(await pushPage(page, 207)).toBe(207);
    expect(await settledScroll(page)).toBe(0);
    await expect.poll(barBottom).toBe(HEIGHT - KEYBOARD);
    expect(await page.locator('.terminal-topbar').boundingBox()).toEqual(topbar);
  } finally {
    await context.close();
  }
});
