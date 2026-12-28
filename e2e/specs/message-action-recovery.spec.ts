import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { installMockApi, sseBody } from '../fixtures/mockApi';
import { COMPOSER_EDITOR, openThreadFromSidebar } from '../fixtures/shell';

const shots = '/tmp/michi-message-actions';
mkdirSync(shots, { recursive: true });

async function boot(page: Page, errorKind?: string) {
  await installMockApi(page);
  await page.addInitScript((errorKind) => {
    localStorage.clear();
    sessionStorage.clear();
    const messages = [
      { id: 'q1', role: 'user', text: 'Original question', toolCalls: [] },
      { id: 'a1', role: 'assistant', text: 'Original answer', toolCalls: [] },
      { id: 'q2', role: 'user', text: 'Latest question', toolCalls: [] },
      { id: 'a2', role: 'assistant', text: 'Latest answer', toolCalls: [] },
    ];
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: true }));
    localStorage.setItem('michi:v1:state', JSON.stringify({
      version: 6, activeProjectId: 'actions', projects: [{
        id: 'actions', name: 'Action review', chatIds: ['root'], edges: [], contexts: [], createdAt: 1,
        trees: [{ id: 'tree', rootNodeId: 'root', name: 'Review', createdAt: 1, lastActiveAt: 1 }], activeTreeId: 'tree',
      }],
      nodes: { root: {
        nodeId: 'root', chatId: 'mock-root', runtimeId: 'claude', kind: 'chat', projectId: 'actions',
        title: 'Review', messages, messagesLoaded: true, followUps: [],
        status: errorKind ? 'error' : 'idle', errorKind,
        error: errorKind ? 'API Error: 529 {"error":{"type":"overloaded_error"}}' : undefined,
      } },
    }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'actions::tree': ['root'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'actions::tree': 'root' }));
  }, errorKind);
  await page.goto('/');
  // The app lands on Home; the thread opens from the sidebar as a person would open it.
  await openThreadFromSidebar(page, 'Review');
  await expect(page.getByText('Original question', { exact: true })).toBeVisible();
}

for (const width of [1440, 390]) {
  test.describe(`message actions at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: width === 390, isMobile: width === 390, reducedMotion: 'reduce' });

    test('provider failure names the runtime and keeps raw details folded', async ({ page }) => {
      await boot(page);
      await page.route('**/api/chats/*/message', async (route) => {
        const { turnId } = route.request().postDataJSON() as { turnId: string };
        await route.fulfill({ contentType: 'text/event-stream', body: sseBody([
          { event: 'turn_start', data: { turnId, seq: 1, userText: 'Try again' } },
          // A failed turn ends on its error event: a done with stopReason 'error' would mean the process died.
          { event: 'error', data: { message: 'API Error: 529 {"error":{"type":"overloaded_error"}}', code: 'provider_overloaded', turnId, seq: 2 } },
        ] as never) });
      });
      await page.locator(COMPOSER_EDITOR).first().fill('Try again');
      await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
      // One line: what failed, where, one action; the raw text waits under Details.
      const tail = page.locator('.error-tail');
      await expect(tail.getByTestId('error-tail-words')).toHaveText('Claude is overloaded · this turn');
      await expect(tail.getByTestId('error-tail-retry')).toHaveText('Retry');
      const details = tail.getByRole('button', { name: 'Details', exact: true });
      await expect(details).toHaveAttribute('aria-expanded', 'false');
      await expect(tail.locator('pre')).toHaveCount(0);
      // Nothing else on screen repeats the action: the answer's meta line has no Retry and the plate stays Send.
      await expect(page.locator('[data-msg-id]').last().getByRole('button', { name: /^Retry this turn/ })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Retry last turn' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Send (Enter)', exact: true })).toBeDisabled();
      // A finger gets ST-21's 40px; a mouse the Button's own height.
      const height = (await tail.getByTestId('error-tail-retry').boundingBox())!.height;
      if (width === 390) expect(height).toBeGreaterThanOrEqual(40);
      else expect(height).toBeLessThan(30);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `${shots}/k01-${width}.png`, fullPage: true });
      await details.click();
      await expect(details).toHaveAttribute('aria-expanded', 'true');
      await expect(tail.locator('pre')).toBeVisible();
      await expect(tail.locator('pre')).toContainText('overloaded_error');
    });

    test('what the failure line opens comes to rest above the composer', async ({ page }) => {
      await boot(page);
      const partial = Array.from({ length: 40 }, (_, i) => `Step ${i + 1} of the partial result.`).join('\n\n');
      await page.route('**/api/chats/*/message', async (route) => {
        const { turnId } = route.request().postDataJSON() as { turnId: string };
        await route.fulfill({ contentType: 'text/event-stream', body: sseBody([
          { event: 'turn_start', data: { turnId, seq: 1, userText: 'Try again' } },
          { event: 'chunk', data: { turnId, seq: 2, text: partial } },
          { event: 'error', data: { message: 'Final save could not be confirmed', code: 'turn_persistence_failed', turnId, seq: 3 } },
        ] as never) });
      });
      await page.locator(COMPOSER_EDITOR).first().fill('Try again');
      await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
      const tail = page.locator('.error-tail');
      await expect(tail.getByTestId('error-tail-words')).toHaveText('Result could not be saved');
      // The line ends the transcript, and the reader is at its end: nothing under the line has room to open.
      const transcript = page.locator('.terminal-pane__transcript');
      await expect.poll(() => transcript.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        return el.scrollHeight - el.clientHeight - el.scrollTop;
      })).toBeLessThan(2);
      // The tail gap is 28px; the composer's measured height rounds up, a pixel at most.
      const aboveComposer = (selector: string) => page.evaluate((selector) => Math.round(
        document.querySelector('.terminal-composer')!.getBoundingClientRect().top
        - document.querySelector(selector)!.getBoundingClientRect().bottom), selector);
      await tail.getByRole('button', { name: 'Details', exact: true }).click();
      await expect(tail.locator('pre')).toHaveText('Final save could not be confirmed');
      await expect.poll(() => aboveComposer('.error-tail__body')).toBeGreaterThanOrEqual(27);
      // Run again asks first, and its two answers are the last thing under the line.
      await tail.getByRole('button', { name: 'More recovery actions', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Run again…', exact: true }).click();
      await expect(tail.getByRole('button', { name: 'Keep current result', exact: true })).toBeVisible();
      await expect.poll(() => aboveComposer('.error-tail__confirm')).toBeGreaterThanOrEqual(27);
      await page.screenshot({ path: `${shots}/k01-confirm-${width}.png` });
    });

    test('older Retry explains truncation, cancels with focus restored, and confirms once', async ({ page }) => {
      // On touch, an older message's actions open from its long-press menu, not a tap; the long-press test covers touch.
      test.skip(width === 390, 'older-message actions are not on screen at rest on touch');
      await boot(page);
      let sends = 0;
      await page.route('**/api/chats/*/message', async (route) => {
        sends++;
        await route.fulfill({ contentType: 'text/event-stream', body: sseBody([
          { event: 'chunk', data: { text: 'Retried answer' } },
          { event: 'done', data: { stopReason: 'end_turn', persisted: true } },
        ]) });
      });
      const frame = page.locator('[data-msg-id="q1"]');
      if (width === 390) await frame.getByText('Original question', { exact: true }).tap();
      else await frame.hover();
      const retry = frame.getByRole('button', { name: /^Retry this turn:/ });
      await retry.click();
      const footer = frame.getByRole('group', { name: 'Retry this turn', exact: true });
      await expect(footer).toBeVisible();
      await expect(footer.getByRole('button', { name: /Cancel/ })).toBeFocused();
      expect(sends).toBe(0);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `${shots}/k08-${width}.png`, fullPage: true });
      await page.keyboard.press('Escape');
      await expect(retry).toBeFocused();
      await retry.click();
      await footer.getByRole('button', { name: /Retry/ }).click();
      await expect.poll(() => sends).toBe(1);
      await expect(page.getByText('Latest question', { exact: true })).toHaveCount(0);
    });
  });
}

test('a lost send keeps its identity and offers inspection without resending', async ({ page }) => {
  await page.addInitScript(() => {
    const fetchOriginal = window.fetch.bind(window);
    let sends = 0;
    Object.defineProperty(window, '__lostSendCount', { get: () => sends });
    window.fetch = (input, init) => {
      const url = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
      if (/\/chats\/[^/]+\/message$/.test(url)) {
        sends++;
        return Promise.reject(new TypeError('Failed to fetch'));
      }
      return fetchOriginal(input, init);
    };
  });
  await boot(page);
  // Michi never got the message: it holds no replay and no saved turn.
  await page.route('**/api/chats/*/stream?*', (route) => route.fulfill({ status: 410, json: { error: 'Turn is no longer active' } }));
  await page.route('**/api/turns/*', (route) => route.fulfill({ status: 404, json: { error: 'Turn not found' } }));
  await page.locator(COMPOSER_EDITOR).first().fill('An uncertain request');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect(page.getByText('Couldn’t reach Michi · the message may not have arrived', { exact: true })).toBeVisible();
  await page.getByTestId('error-tail-retry').click();
  expect(await page.evaluate(() => Reflect.get(window, '__lostSendCount'))).toBe(1);
});

test('a lost send whose turn began shows its reply on its own', async ({ page }) => {
  const posts: Array<{ turnId: string; nodeId: string; text: string }> = [];
  let reachable = false;
  await boot(page);
  await page.route('**/api/chats/*/message', async (route) => {
    posts.push(route.request().postDataJSON());
    await route.abort('connectionreset');
  });
  await page.route('**/api/chats/*/stream?*', async (route) => {
    if (!reachable) return route.abort('connectionrefused');
    const { turnId, nodeId, text } = posts[0];
    await route.fulfill({ contentType: 'text/event-stream', body: sseBody([
      { event: 'turn_start', data: { turnId, nodeId, assistantId: 'server-answer', userText: text, seq: 0 } },
      { event: 'chunk', data: { turnId, seq: 1, text: 'The reply that was already running.' } },
      { event: 'done', data: { turnId, seq: 2, persisted: true, stopReason: 'end_turn' } },
    ]) });
  });
  await page.locator(COMPOSER_EDITOR).first().fill('An uncertain request');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect(page.getByText('Reconnecting', { exact: true })).toBeVisible();
  await expect(page.getByTestId('error-tail-retry')).toHaveCount(0);
  reachable = true;
  await expect(page.getByText('The reply that was already running.', { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('An uncertain request', { exact: true })).toHaveCount(1);
  await expect(page.getByText('Reconnecting', { exact: true })).toHaveCount(0);
  expect(posts).toHaveLength(1);
});

test('touch long press names Retry without activating it; the next tap still works', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await boot(page);
    let sends = 0;
    await page.route('**/api/chats/*/message', async (route) => {
      sends++;
      await route.fulfill({ contentType: 'text/event-stream', body: sseBody([
        { event: 'chunk', data: { text: 'Retried answer' } },
        { event: 'done', data: { stopReason: 'end_turn', persisted: true } },
      ]) });
    });
    // The latest question's actions are on screen at rest on touch; its Retry runs in one tap.
    const frame = page.locator('[data-msg-id="q2"]');
    const retry = frame.getByRole('button', { name: /^Retry this turn:/ });
    const box = await retry.boundingBox();
    expect(box).not.toBeNull();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }] });
    await expect(page.getByRole('tooltip')).toHaveText('Retry this turn');
    await page.screenshot({ path: `${shots}/k13-390.png`, fullPage: true });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(300);
    expect(sends).toBe(0);
    await retry.tap();
    await expect.poll(() => sends).toBe(1);
  } finally {
    await context.close();
  }
});
