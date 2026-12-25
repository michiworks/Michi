import { expect, test, type Page } from '@playwright/test';
import { bootBots, createBotsMock, openBots, openFromTasks } from '../fixtures/botsFixtures';

test.use({ viewport: { width: 1440, height: 900 }, timezoneId: 'UTC' });

declare global {
  interface Window { __botLoads: string[] }
}

/** Every loading state Bot mode can show: the area's code, the Bot list, a task and a conversation's skeleton. */
const LOADING = '.ui-loading-note, .bot-mode [aria-busy="true"], aside.terminal-sidebar [aria-busy="true"], [data-testid="messages-loading"]';
/** What loading the app reads: its modules, and conversation and Bot reads. Polls and feeds are left out: they never settle. */
const LOADS = /^\/(src|node_modules|@fs|@id|@vite)\/|^\/api\/(bots|workspaces\/[^/]+\/trees)\//;
/** Longer than the read-ahead's start delay (1.5 s), so a quiet window means it has run. */
const QUIET_MS = 2_000;

/** Resolves once nothing has loaded for QUIET_MS: the window is as a person finds it after a while. */
function settled(page: Page) {
  let inFlight = 0;
  let changedAt = Date.now();
  const counted = (url: string) => LOADS.test(new URL(url).pathname);
  page.on('request', (request) => { if (counted(request.url())) { inFlight++; changedAt = Date.now(); } });
  const done = (request: { url: () => string }) => { if (counted(request.url())) { inFlight--; changedAt = Date.now(); } };
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  return () => expect.poll(() => inFlight <= 0 && Date.now() - changedAt >= QUIET_MS, { timeout: 30_000 }).toBe(true);
}

test('once the workspace has loaded, the Bots area opens on its Bots, their conversations and tasks with nothing left to load', async ({ page }) => {
  const mock = createBotsMock({ lazyBodies: true });
  const quiet = settled(page);
  await bootBots(page, mock);
  await quiet();
  await page.evaluate((selector) => {
    window.__botLoads = [];
    const note = () => {
      for (const element of document.querySelectorAll(selector)) window.__botLoads.push(element.outerHTML.slice(0, 160));
    };
    new MutationObserver(note).observe(document.body, { subtree: true, childList: true, attributes: true });
  }, LOADING);

  await openBots(page, 'Michi');
  const main = page.getByRole('region', { name: 'Main chat', exact: true });
  await expect(main).toContainText('Michi main chat history stays here.');
  await openBots(page, 'Builder');
  await expect(main).toContainText('Builder main chat history stays here.');
  await openFromTasks(page, 'Comment drafts survive a restart');
  await expect(page.locator('[data-bot-panel="task"]').getByRole('list', { name: 'Steps' })).toBeVisible();
  expect(await page.evaluate(() => window.__botLoads)).toEqual([]);
});
