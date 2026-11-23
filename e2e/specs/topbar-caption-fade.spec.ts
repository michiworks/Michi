import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { liveBackdropFilters } from '../fixtures/shell';

// Caption cells run on beneath the top bar's right cluster. Their titles must
// not show through its icons, and the cell keeps its own colour there (its
// focus dim, or nothing at all on a see-through bar). Each caption is a fill
// and, in a layer above, a title; only the titles' layer is masked, and
// nothing in the bar is filtered or reads the page behind it. On macOS a
// backdrop or reference filter anywhere on the window puts the whole window
// into one surface, which flickered under window glass
// (docs/validation/2026-11-18-caption-title-layer.md).

const STILL = '*, *::before, *::after { animation-play-state: paused !important; transition: none !important; caret-color: transparent !important; }';
const NO_TITLES = '.pane-caption { visibility: hidden !important; }';
const NO_FILLS = '[data-pane-caption-fills] { visibility: hidden !important; }';
const NO_FADE = '[data-caption-titles] { -webkit-mask-image: none !important; mask-image: none !important; }';
const FADE = 16;
type Clip = { x: number; y: number; width: number; height: number };

/** Filters anywhere on the page that would cost the window its layers, and any filter in the top bar. */
function liveFilters(page: Page): Promise<string[]> {
  return page.evaluate(() => Array.from(document.querySelectorAll('*')).flatMap(element => {
    const { filter } = getComputedStyle(element);
    if (filter === 'none' || !element.checkVisibility()) return [];
    if (!filter.includes('url(') && !element.closest('.terminal-topbar')) return [];
    return [`${element.tagName.toLowerCase()}.${element.getAttribute('class') ?? ''} ${filter}`];
  }));
}

/** How far each title cell lies from its fill, in px. */
function fillOffsets(page: Page): Promise<number[]> {
  return page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('[data-pane-caption-id]')).map(title => {
    const fill = document.querySelector(`[data-pane-caption-fill="${title.dataset.paneCaptionId}"]`)!.getBoundingClientRect();
    const box = title.getBoundingClientRect();
    return Math.max(Math.abs(box.left - fill.left), Math.abs(box.width - fill.width));
  }));
}

async function seedThreePanes(page: Page, palette = 'slate') {
  await installMockApi(page, {
    custom: async route => {
      const pathname = new URL(route.request().url()).pathname;
      if (route.request().method() === 'GET' && pathname === '/api/agent-runs') {
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ runs: [] }) });
        return true;
      }
      if (pathname === '/api/agent-runs/subscribe') {
        await route.fulfill({ contentType: 'text/event-stream', body: ': keepalive\n\n' });
        return true;
      }
      return false;
    },
  });
  await page.addInitScript(terminalPalette => {
    if (sessionStorage.getItem('erase-seeded')) return;
    sessionStorage.setItem('erase-seeded', '1');
    localStorage.clear();
    const ids = ['root', 'second', 'third'];
    const nodes = Object.fromEntries(ids.map(id => [id, {
      nodeId: id, kind: 'chat', chatId: null, projectId: 'erase-ws',
      title: `${id} conversation with a title long enough to run on beneath the icons at the end of the top bar`,
      status: 'idle', followUps: [],
      messages: [
        { id: `${id}-question`, role: 'user', text: `Review the ${id} part.`, toolCalls: [], createdAt: 1 },
        { id: `${id}-answer`, role: 'assistant', text: '', toolCalls: [], createdAt: 2,
          blocks: [{ id: `${id}-block`, kind: 'answer', rawText: `The ${id} layout is ready for review.` }] },
      ],
    }]));
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({
      version: 6, activeProjectId: 'erase-ws', nodes,
      projects: [{ id: 'erase-ws', name: 'Caption erase', chatIds: ids,
        edges: [{ source: 'root', target: 'second', kind: 'branch' }, { source: 'root', target: 'third', kind: 'branch' }],
        trees: [{ id: 'tree', rootNodeId: 'root', name: 'Erase tree', createdAt: 1, lastActiveAt: 1 }],
        activeTreeId: 'tree', contexts: [], createdAt: 1,
      }],
    }));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ paneWidthMode: 'fixed', defaultPaneWidth: 560, terminalPalette }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'erase-ws::tree': ids }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'erase-ws::tree': 'root' }));
  }, palette);
  await page.goto('/');
  await page.getByText('Erase tree', { exact: true }).first().click();
  await expect(page.locator('.terminal-dashboard > [data-node-id]')).toHaveCount(3);
}

async function settlePanes(page: Page) {
  await page.locator('.terminal-dashboard').evaluate(async el => {
    let previous = el.scrollLeft;
    let stableFrames = 0;
    for (let frame = 0; frame < 240; frame++) {
      await new Promise(requestAnimationFrame);
      const moving = Array.from(el.children).some(child => child.getAnimations().length > 0);
      stableFrames = el.scrollLeft === previous && !moving ? stableFrames + 1 : 0;
      previous = el.scrollLeft;
      if (stableFrames >= 10) return;
    }
    throw new Error('Pane layout and automatic reveal did not settle');
  });
}

/** Scrolls the panes so the third caption starts 40px before the cluster and its title runs on beneath the icons. */
async function runTitleBeneathCluster(page: Page) {
  await settlePanes(page);
  await page.evaluate(() => {
    const panes = document.querySelector<HTMLElement>('.terminal-dashboard')!;
    const cell = document.querySelector<HTMLElement>('[data-pane-caption-id="third"]')!;
    const cluster = document.querySelector<HTMLElement>('.terminal-topbar-right')!;
    panes.scrollTo({ left: panes.scrollLeft + cell.getBoundingClientRect().left - (cluster.getBoundingClientRect().left - 40), behavior: 'instant' });
  });
  await settlePanes(page);
  await page.mouse.move(700, 600);
  await expect.poll(() => page.evaluate(() => {
    const cell = document.querySelector('[data-pane-caption-id="third"]')!;
    const cluster = document.querySelector('.terminal-topbar-right')!.getBoundingClientRect();
    return [
      Math.round(cluster.left - cell.getBoundingClientRect().left),
      cell.querySelector('.pane-caption')!.getBoundingClientRect().right > cluster.left + 80,
    ];
  })).toEqual([40, true]);
}

async function clips(page: Page): Promise<{ strip: Clip; cluster: Clip }> {
  return page.evaluate(() => {
    const clip = (selector: string) => {
      const box = document.querySelector(selector)!.getBoundingClientRect();
      return { x: box.left, y: box.top, width: box.width, height: box.height };
    };
    return { strip: clip('[data-pane-caption-viewport]'), cluster: clip('.terminal-topbar-right') };
  });
}

async function shot(page: Page, clip: Clip, css = '', omitBackground = false) {
  const style = css ? await page.addStyleTag({ content: css }) : null;
  const image = await page.screenshot({ clip, omitBackground });
  await style?.evaluate(element => element.remove());
  return image;
}

// slate is a light palette, monokai a dark one.
for (const [scale, palette] of [[1, 'slate'], [2, 'slate'], [1, 'monokai']] as const) {
  test.describe(`${scale}x display, ${palette}`, () => {
    test.use({ deviceScaleFactor: scale });

    test('titles fade out before the right cluster, their fills run on beneath it, and nothing is filtered', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await seedThreePanes(page, palette);
      await page.addStyleTag({ content: STILL });

      // A see-through bar is what the desktop app's window glass gives it.
      for (const glass of [false, true]) {
        // The cell beneath the cluster once sunk (another pane has the focus), once not.
        for (const focused of ['root', 'third']) {
          await page.evaluate(() => document.documentElement.removeAttribute('data-vibrancy'));
          await page.locator(`[data-pane-caption-id="${focused}"]`).click({ position: { x: focused === 'root' ? 200 : 20, y: 22 } });
          await runTitleBeneathCluster(page);
          const fill = page.locator('[data-pane-caption-fill="third"]');
          if (focused === 'third') await expect(fill).toHaveCSS('--caption-recede', '0');
          else await expect(fill).not.toHaveCSS('--caption-recede', '0');
          if (glass) await page.evaluate(() => document.documentElement.setAttribute('data-vibrancy', 'on'));
          const where = `${glass ? 'see-through' : 'opaque'} bar, ${focused} focused`;

          expect(await liveBackdropFilters(page), where).toEqual([]);
          expect(await liveFilters(page), where).toEqual([]);
          expect(await fillOffsets(page), where).toEqual([0, 0, 0]);
          const { strip, cluster } = await clips(page);
          const beneath = await shot(page, cluster, '', glass);
          expect(beneath.equals(await shot(page, cluster, NO_TITLES, glass)), `${where}: the cluster looks as it does over empty cells`).toBe(true);
          expect(beneath.equals(await shot(page, cluster, NO_FADE, glass)), `${where}: a title does lie beneath the cluster`).toBe(false);
          // The sunk cell's colour reaches under the icons; an unsunk cell
          // has none of its own on the docked bar.
          if (focused === 'root') {
            expect(beneath.equals(await shot(page, cluster, NO_FILLS, glass)), `${where}: the sunk fill runs on beneath the cluster`).toBe(false);
          }
          const before = { ...strip, width: cluster.x - FADE - strip.x };
          expect((await shot(page, before, '', glass)).equals(await shot(page, before, NO_FADE, glass)), `${where}: captions before the fade are as drawn`).toBe(true);
        }
      }
    });
  });
}

test('the fade stays at the cluster while the titles scroll beneath it, with nothing measured', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedThreePanes(page);
  await page.addStyleTag({ content: STILL });
  await runTitleBeneathCluster(page);
  const layer = page.locator('[data-caption-titles]');
  await expect(layer).toHaveAttribute('data-caption-fade', '');
  const placed = await layer.getAttribute('style');
  const { cluster } = await clips(page);
  for (const by of [-24, 60, 140]) {
    await page.locator('.terminal-dashboard').evaluate((el, left) => el.scrollBy({ left, behavior: 'instant' }), by);
    await settlePanes(page);
    expect(await layer.getAttribute('style'), `scrolled ${by}px: the mask did not move`).toBe(placed);
    expect(await fillOffsets(page), `scrolled ${by}px`).toEqual([0, 0, 0]);
    const beneath = await shot(page, cluster);
    expect(beneath.equals(await shot(page, cluster, NO_TITLES)), `scrolled ${by}px: no title beneath the cluster`).toBe(true);
  }
});

test('captions stay whole when a docked panel puts the cluster beyond them', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The Browser button exists only in the desktop app, so stand in for its native surface.
  await page.addInitScript(() => {
    (window as any).electron = {
      browserCreate: async (surfaceId: string, _project: string, url: string) => ({ surfaceId, url, title: 'Browser', loading: false, canGoBack: false, canGoForward: false }),
      browserSetBounds: () => {}, browserDestroy: () => {},
    };
  });
  await seedThreePanes(page);
  await page.getByRole('button', { name: 'Browser', exact: true }).click();
  await expect(page.locator('[data-browser-dock] [data-pane-kind="browser"]')).toBeVisible();
  await expect.poll(async () => {
    const { strip, cluster } = await clips(page);
    return strip.x + strip.width <= cluster.x;
  }).toBe(true);
  await settlePanes(page);
  await page.mouse.move(700, 600);
  await page.addStyleTag({ content: STILL });

  await expect(page.locator('[data-caption-titles]')).not.toHaveAttribute('data-caption-fade');
  expect(await liveBackdropFilters(page)).toEqual([]);
  expect(await liveFilters(page)).toEqual([]);
  const { strip } = await clips(page);
  const captions = await shot(page, strip);
  expect(captions.equals(await shot(page, strip, NO_FADE)), 'the strip is drawn as it is without the mask').toBe(true);
  expect(captions.equals(await shot(page, strip, NO_TITLES)), 'and its titles are there').toBe(false);
});
