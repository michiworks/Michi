import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar, shownPhoneDrawer } from '../fixtures/shell';

// The phone drawer stays mounted when closed, parked just off the left edge.
// Its width is a share of the screen (85vw), so at 390 wide it is 331.5px:
// the half pixel puts the edge of its box on the screen's first column.
// Parked, it must draw nothing there: no border, no fill, no shadow.

async function boot(page: Page, palette: string) {
  await installMockApi(page);
  await page.addInitScript((terminalPalette) => {
    if (sessionStorage.getItem('michi:e2e-booted')) return;
    localStorage.clear(); sessionStorage.clear();
    sessionStorage.setItem('michi:e2e-booted', '1');
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({ version: 6, activeProjectId: 'phone', projects: [{
      id: 'phone', name: 'Mobile workspace', createdAt: 1, chatIds: ['root'], activeTreeId: 'tree',
      trees: [{ id: 'tree', rootNodeId: 'root', name: 'Root note', createdAt: 1, lastActiveAt: 2 }], edges: [],
    }], nodes: { root: {
      nodeId: 'root', title: 'Root note', kind: 'chat', chatId: null, projectId: 'phone', status: 'idle', followUps: [], messagesLoaded: true,
      messages: [{ id: 'q', role: 'user', text: 'Root note', toolCalls: [], createdAt: 1 },
        { id: 'a', role: 'assistant', text: 'A quiet workspace keeps each conversation and its reading position.', toolCalls: [], createdAt: 2 }],
    } } }));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, terminalPalette, reduceMotion: true,
      sidebarCollapsed: true, sidebarExpanded: { workspaces: { phone: true }, threads: {}, branches: {} } }));
  }, palette);
  await page.goto('/');
  await openThreadFromSidebar(page, 'Root note');
  await expect(page.locator('.mobile-pane-title')).toHaveText('Root note');
  await expect(shownPhoneDrawer(page)).toHaveCount(0);
}

/**
 * How many rows of the screen's first column differ from the column beside it.
 * One level of a fade (the composer's, 255 beside 254) is not a line.
 */
async function rowsWithAnEdgeLine(page: Page): Promise<number> {
  const png = (await page.screenshot({ clip: { x: 0, y: 0, width: 2, height: 844 } })).toString('base64');
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width; canvas.height = image.height;
    const g = canvas.getContext('2d')!;
    g.drawImage(image, 0, 0);
    const px = g.getImageData(0, 0, image.width, image.height).data;
    const step = image.width / 2;
    let rows = 0;
    for (let y = 0; y < image.height; y++) {
      const a = (y * image.width) * 4;
      const b = a + step * 4;
      if ([0, 1, 2].some((c) => Math.abs(px[a + c] - px[b + c]) > 2)) rows++;
    }
    return rows;
  }, png);
}

for (const palette of ['bone', 'black']) {
  test(`a closed drawer leaves no line down the screen's left edge (${palette})`, async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    try {
      await boot(page, palette);
      const parked = page.locator('aside.terminal-sidebar[data-parked]');
      await expect(parked).toHaveCount(1);
      // The case that leaks: a width with half a pixel, parked flush with the edge.
      expect(await parked.evaluate((el) => el.getBoundingClientRect().width % 1)).toBe(0.5);
      expect(await rowsWithAnEdgeLine(page)).toBe(0);

      // Open, the drawer keeps its width and its right border.
      await page.getByRole('button', { name: 'Open sidebar', exact: true }).tap();
      const open = shownPhoneDrawer(page);
      await expect(open).toBeVisible();
      await expect.poll(() => open.evaluate((el) => el.getBoundingClientRect().left)).toBe(0);
      expect(await open.evaluate((el) => {
        const style = getComputedStyle(el);
        return { width: el.getBoundingClientRect().width, border: style.borderRightWidth, shown: style.borderRightColor !== 'rgba(0, 0, 0, 0)' };
      })).toEqual({ width: 331.5, border: '1px', shown: true });
    } finally {
      await context.close();
    }
  });
}
