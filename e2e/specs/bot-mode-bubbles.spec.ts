import { expect, test, type Locator, type Page } from '@playwright/test';
import { bootBots, createBotsMock, openBots } from '../fixtures/botsFixtures';

// Bot mode's conversations read as a messenger (owner 2026-12-18): the reply's
// text in bubbles, the user's message in an accent tint without its side
// rule, the rest on the pane. Ordinary panes keep flat answers.

const CLEAR = 'rgba(0, 0, 0, 0)';

async function look(target: Locator) {
  return target.evaluate((el) => {
    const s = getComputedStyle(el);
    return { bg: s.backgroundColor, radius: s.borderTopLeftRadius, radiusEnd: s.borderBottomRightRadius, rule: s.borderRightWidth };
  });
}

async function mainChat(page: Page) {
  const chat = page.getByRole('region', { name: 'Main chat', exact: true });
  await expect(chat.locator('.terminal-message-assistant > .prose')).toContainText('Travel main chat history stays here.');
  return chat;
}

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a Bot’s reply sits in a bubble and the user’s message in an accent tint; the meta line and an ordinary pane stay flat', async ({ page }) => {
    await bootBots(page, createBotsMock());
    await openBots(page);
    const chat = await mainChat(page);

    const reply = await look(chat.locator('.terminal-message-assistant > .prose').first());
    expect(reply.bg).not.toBe(CLEAR);
    expect(reply.radius).toBe('12px');
    const mine = await look(chat.locator('.terminal-message-user').first());
    expect(mine.rule).toBe('0px');
    expect(mine.radius).toBe('12px');
    expect(mine.radiusEnd).toBe('12px');
    expect(mine.bg).not.toBe(CLEAR);
    expect(mine.bg).not.toBe(reply.bg);
    // What the Bot did and the message's actions stay on the pane.
    expect((await look(chat.locator('.terminal-message-assistant').first())).bg).toBe(CLEAR);
    expect((await look(chat.locator('.t-answer-meta').first())).bg).toBe(CLEAR);
    // A bubble is as wide as its text, not the column.
    const [bubble, column] = await Promise.all([
      chat.locator('.terminal-message-assistant > .prose').first().boundingBox(),
      chat.locator('.terminal-message-assistant').first().boundingBox(),
    ]);
    expect(bubble!.width).toBeLessThan(column!.width);

    await page.getByRole('navigation', { name: 'Areas' }).locator('[data-area="conversations"]').click();
    await page.locator('aside.terminal-sidebar').getByText('Ordinary conversation', { exact: true }).first().click();
    const pane = page.locator('.terminal-pane[data-node-id="ordinary"]');
    await expect(pane.locator('.terminal-message-assistant > .prose')).toContainText('Ordinary conversation history stays here.');
    expect((await look(pane.locator('.terminal-message-assistant > .prose').first())).bg).toBe(CLEAR);
    // An ordinary pane's message keeps Michi's 4px corner (its rule went in 5c921af65).
    expect((await look(pane.locator('.terminal-message-user').first())).radius).toBe('4px');
  });
});

// On every palette the user's tint parts from the reply's fill, as painted
// over the pane: at least 12 in one RGB channel. At 12% accent, Gruvbox
// gave 8.
for (const palette of ['bone', 'slate', 'white', 'monokai', 'gruvbox', 'black']) {
  test(`on ${palette} the user's bubble parts from the reply's`, async ({ page }) => {
    const mock = createBotsMock();
    await mock.install(page);
    await page.addInitScript((value) => {
      const key = 'michi:v1:prefs';
      localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? '{}'), terminalPalette: value }));
    }, palette);
    await page.goto('/');
    await expect(page.locator('.home-page')).toBeVisible();
    await openBots(page);
    const chat = await mainChat(page);
    const apart = await chat.evaluate((root) => {
      const under = [root, root.querySelector('.terminal-pane')!].map((el) => getComputedStyle(el).backgroundColor);
      const painted = (el: Element) => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const g = canvas.getContext('2d')!;
        for (const fill of [...under, getComputedStyle(el).backgroundColor]) { g.fillStyle = fill; g.fillRect(0, 0, 1, 1); }
        return [...g.getImageData(0, 0, 1, 1).data.slice(0, 3)];
      };
      const reply = painted(root.querySelector('.terminal-message-assistant > .prose')!);
      const mine = painted(root.querySelector('.terminal-message-user')!);
      return Math.max(...reply.map((value, i) => Math.abs(value - mine[i])));
    });
    expect(apart).toBeGreaterThanOrEqual(12);
  });
}

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the phone rounds both bubbles by 12px, as the desktop does (owner 2026-12-20)', async ({ page }) => {
    await bootBots(page, createBotsMock());
    await openBots(page);
    const chat = page.locator('[data-bot-page="chat"]');
    await expect(chat.locator('.terminal-message-assistant > .prose')).toContainText('Travel main chat history stays here.');
    expect((await look(chat.locator('.terminal-message-assistant > .prose').first())).radius).toBe('12px');
    expect((await look(chat.locator('.terminal-message-user').first())).radius).toBe('12px');
  });
});
