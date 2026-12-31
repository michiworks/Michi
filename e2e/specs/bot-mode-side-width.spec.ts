import type { PageBlock } from 'michi-shared';
import { expect, test, type Page } from '@playwright/test';
import { bootBots, createBotsMock, openBots, openFromArtifacts, openFromTasks } from '../fixtures/botsFixtures';

/** The right column of Bot mode: half until its edge is dragged, one width for every page, filling the area on demand or for want of room. */

test.use({ viewport: { width: 1800, height: 955 } });

const LONG = 'You do not need this any more. Your own adjustment is another matter: hand it in by January 7, and leave your parents out of it.';
const blocks = [
  { id: 'b1', rev: 1, type: 'table', title: 'Ways', columns: ['Way', 'Open now', 'Until', 'What to do'],
    rows: [['Company redo', 'Not open now', 'Already past', LONG], ['Tax return', 'Yes, first', 'March 15, 2027', LONG]] },
  ...Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, rev: 1, type: 'markdown', text: `Paragraph ${i + 1}. ${LONG}` })),
] as unknown as PageBlock[];
const mockMade = () => createBotsMock({ made: [
  { id: 'pg-tax', botId: 'travel', title: 'Parents left out', path: '', text: '', blocks },
  { id: 'pg-home', botId: 'travel', title: 'Kettle home', path: 'home.html', text: '<!doctype html><body><h1>Tea</h1></body>' },
] });

const side = (page: Page) => page.getByRole('complementary', { name: 'Details' });
const main = (page: Page) => page.locator('[data-bot-pane="main"]');
const edge = (page: Page) => page.getByRole('separator', { name: 'Resize details' });
const width = async (page: Page) => Math.round((await side(page).boundingBox())!.width);
const room = async (page: Page) => Math.round((await page.locator('.bot-mode').boundingBox())!.width);

async function drag(page: Page, dx: number) {
  const box = (await edge(page).boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + 300];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 6 });
  await page.mouse.up();
}

test('the edge drags between its limits, also over a file, and the width stays for the next page', async ({ page }) => {
  await bootBots(page, mockMade());
  await openBots(page);
  await openFromArtifacts(page, 'Kettle home');
  const all = await room(page);
  expect(Math.abs(await width(page) - all / 2)).toBeLessThanOrEqual(1);
  const half = await width(page);
  // Rightward the pointer runs over the file's own frame.
  await drag(page, 160);
  await expect.poll(() => width(page)).toBe(half - 160);
  await openFromTasks(page, 'Home for New Year');
  expect(await width(page)).toBe(half - 160);
  // Kept with this window's other panel widths (state/prefs.panelWidth.test.tsx reads them back).
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('michi:v1:prefs')!).panelWidths)).toEqual({ 'bot-side': half - 160 });
  await drag(page, 900);
  await expect.poll(() => width(page)).toBe(360);
  await drag(page, -1400);
  await expect.poll(() => width(page)).toBe(all - 400);
  await expect(main(page)).toBeVisible();
  await edge(page).dblclick();
  await expect.poll(() => width(page)).toBe(half);
});

test('a page has one row over it, its table keeps its columns, and Zoom fills Bots until Esc', async ({ page }) => {
  await bootBots(page, mockMade());
  await openBots(page);
  await openFromArtifacts(page, 'Parents left out');
  const title = side(page).getByRole('heading', { name: 'Parents left out' });
  await expect(title).toHaveCount(1);
  await expect(side(page).locator('.page-pane-header')).toHaveCount(0);
  await expect(side(page).locator('.bot-mode__under')).toHaveText('Michi');
  for (const w of [undefined, 1200]) {
    if (w) await drag(page, w);
    const last = side(page).locator('.michi-doc-table tbody tr').first().locator('td').last();
    expect((await last.boundingBox())!.width).toBeGreaterThanOrEqual(150);
  }
  await edge(page).dblclick();
  const before = await width(page);
  await side(page).locator('main.michi-doc').evaluate((el) => { el.scrollTop = 400; });
  await expect(side(page).locator('[data-bot-panel="made"] .bot-mode__name')).toHaveText('Parents left out');

  await side(page).getByRole('button', { name: 'Zoom', exact: true }).click();
  expect(await width(page)).toBe(await room(page));
  await expect(main(page)).toBeHidden();
  // The text keeps a column to read, in the middle.
  const column = (await side(page).locator('.branches-layout').boundingBox())!;
  expect(column.width).toBeLessThanOrEqual(948);
  await page.keyboard.press('Escape');
  await expect(main(page)).toBeVisible();
  expect(await width(page)).toBe(before);
  await page.keyboard.press('ControlOrMeta+Shift+Enter');
  await expect(main(page)).toBeHidden();
  await page.keyboard.press('ControlOrMeta+Shift+Enter');
  await expect(main(page)).toBeVisible();

  await side(page).getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Open in Pages' }).click();
  await expect(page.locator('.bot-mode')).toHaveCount(0);
});

test('with no room for two the page takes the area, and Close brings the conversation back', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await bootBots(page, mockMade());
  await openBots(page);
  await openFromArtifacts(page, 'Parents left out');
  expect(await width(page)).toBe(await room(page));
  await expect(main(page)).toBeHidden();
  await expect(side(page).getByRole('button', { name: 'Zoom', exact: true })).toBeHidden();
  await side(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(main(page)).toBeVisible();
});
