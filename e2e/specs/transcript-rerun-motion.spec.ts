import { expect, test, type Page } from '@playwright/test';
import { installMockApi, sseBody } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

// A Retry or an Edit-and-resend keeps the user message's row (design-ba/g1
// transcript-retry-blink, approved 2026-11-30): the bubble never leaves and
// fades back in; the old reply fades out over the new reply's placeholder.

declare global {
  interface Window { rerunStream?: ReadableStreamDefaultController<Uint8Array>; rerunSends?: number }
}

interface Frame { t: number; bubble: number | null; leaving: number | null; inertReply: boolean; editor: number | null; edited: number | null; dots: boolean; sameBubble: boolean; sameRow: boolean }

async function boot(page: Page, longHistory = false) {
  await installMockApi(page);
  await page.addInitScript((longHistory) => {
    localStorage.clear();
    sessionStorage.clear();
    const originalFetch = window.fetch.bind(window);
    window.rerunSends = 0;
    // The resend's stream stays open until the test closes it, so the placeholder stays on screen.
    window.fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url, location.href);
      if (/\/chats\/[^/]+\/message$/.test(url.pathname) && init?.method === 'POST') {
        window.rerunSends = (window.rerunSends ?? 0) + 1;
        return new Response(new ReadableStream<Uint8Array>({ start(controller) { window.rerunStream = controller; } }),
          { headers: { 'content-type': 'text/event-stream' } });
      }
      return originalFetch(input, init);
    };
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: true }));
    localStorage.setItem('michi:v1:state', JSON.stringify({
      version: 6, activeProjectId: 'rerun', projects: [{
        id: 'rerun', name: 'Rerun motion', chatIds: ['root'], edges: [], contexts: [], createdAt: 1,
        trees: [{ id: 'tree', rootNodeId: 'root', name: 'Rerun', createdAt: 1, lastActiveAt: 1 }], activeTreeId: 'tree',
      }],
      nodes: { root: {
        nodeId: 'root', chatId: 'mock-root', runtimeId: 'claude', kind: 'chat', projectId: 'rerun', title: 'Rerun',
        messagesLoaded: true, followUps: [],
        messages: [
          ...(longHistory ? [
            { id: 'q0', role: 'user', text: 'Previous question', toolCalls: [], createdAt: 0 },
            { id: 'a0', role: 'assistant', text: Array.from({ length: 80 }, (_, i) => `Paragraph ${i}`).join('\n\n'), toolCalls: [], createdAt: 0 },
          ] : []),
          { id: 'q1', role: 'user', text: 'Make the line swap keep its ink.', toolCalls: [], createdAt: 1 },
          { id: 'a1', role: 'assistant', text: 'The old layer leaves on an eased curve while the new one waits 40 ms, so the slot dips to about a sixth of its ink.', toolCalls: [], createdAt: 2 },
        ],
        status: 'idle',
      } },
    }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'rerun::tree': ['root'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'rerun::tree': 'root' }));
  }, longHistory);
  await page.goto('/');
  await openThreadFromSidebar(page, 'Rerun');
  await expect(page.getByText('Make the line swap keep its ink.', { exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  // The row and bubble under test, marked so a remount would show as a lost mark.
  await page.locator('[data-msg-id="q1"]').evaluate((el) => el.setAttribute('data-e2e-row', ''));
  await page.locator('[data-msg-id="q1"] .terminal-message-user').evaluate((el) => el.setAttribute('data-e2e-bubble', ''));
}

/** The question's own Retry (its hover actions); with no later turn it runs at once. */
async function clickRetry(page: Page) {
  const frame = page.locator('[data-msg-id="q1"]');
  await frame.hover();
  await frame.getByRole('button', { name: /^Retry this turn:/ }).click();
}

/** Records the transcript every frame until `read` is called. */
async function record(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__frames = [];
    w.__stop = false;
    const t0 = performance.now();
    // The ink the reader sees: the element's opacity times its ancestors' up to the transcript.
    const ink = (el: Element | null): number | null => {
      if (!el) return null;
      let value = 1;
      for (let node: Element | null = el; node && !node.classList.contains('terminal-pane'); node = node.parentElement) {
        value *= Number(getComputedStyle(node).opacity);
      }
      return value;
    };
    const tick = () => {
      const bubble = document.querySelector('[data-e2e-bubble]');
      const leaving = document.querySelector('.terminal-message-leaving');
      w.__frames.push({
        t: performance.now() - t0,
        bubble: ink(bubble),
        editor: ink(document.querySelector('[data-e2e-row] [data-leaving] .terminal-message-user-editing')),
        edited: ink(document.querySelector('[data-e2e-row][data-msg-id^="u-"] .terminal-message-user')),
        leaving: ink(leaving),
        inertReply: !!leaving?.matches('[inert][aria-hidden="true"]') && !!leaving.textContent?.includes('The old layer leaves'),
        dots: !!document.querySelector('[data-role="assistant"] .typing-dot'),
        sameBubble: !!bubble?.isConnected,
        sameRow: !!document.querySelector('[data-e2e-row]')?.isConnected,
      });
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return async (): Promise<Frame[]> => page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__stop = true;
    return w.__frames;
  });
}

async function finishStream(page: Page, text: string) {
  await page.evaluate((body) => {
    window.rerunStream!.enqueue(new TextEncoder().encode(body));
    window.rerunStream!.close();
  }, sseBody([{ event: 'chunk', data: { text } }, { event: 'done', data: { stopReason: 'end_turn', persisted: true } }]));
}

test.describe('a rerun keeps the user bubble', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('Retry: the bubble never dims, the old reply fades out over the placeholder', async ({ page }) => {
    await boot(page);
    const read = await record(page);
    await clickRetry(page);
    await expect.poll(() => page.evaluate(() => window.rerunSends)).toBe(1);
    // The old reply leaves out of reach, then is gone; the placeholder is under the kept bubble.
    const leaving = page.locator('.terminal-message-leaving');
    await expect(leaving).toHaveCount(0);
    await expect(page.locator('[data-role="assistant"] .typing-dot').first()).toBeVisible();
    const frames = await read();
    const marked = frames.filter((f) => f.bubble !== null);
    expect(marked.length, 'frames recorded').toBeGreaterThanOrEqual(5);
    expect(frames.every((f) => f.sameBubble && f.sameRow), 'the row and its bubble stay mounted').toBe(true);
    expect(Math.min(...marked.map((f) => f.bubble!)), 'the bubble never drops below full ink').toBe(1);
    const leavingInk = frames.map((f) => f.leaving).filter((v): v is number => v !== null);
    expect(frames.filter(f => f.leaving !== null).every(f => f.inertReply), 'the old reply is inert from its first frame').toBe(true);
    expect(leavingInk.length, 'frames with the old reply leaving').toBeGreaterThanOrEqual(2);
    expect(Math.max(...leavingInk)).toBeGreaterThan(0.5);
    expect(leavingInk.some(v => v > 0.05 && v < 0.95), 'old reply has a partially faded frame').toBe(true);
    leavingInk.slice(1).forEach((v, i) => expect(v, `leaving frame ${i + 1} fades, never back`).toBeLessThanOrEqual(leavingInk[i] + 0.001));
    // The same single row for the question, then the retried answer streams in.
    await expect(page.locator('[data-role="user"]')).toHaveCount(1);
    await finishStream(page, 'Retried answer');
    await expect(page.getByText('Retried answer', { exact: true })).toBeVisible();
    await expect(page.locator('[data-e2e-bubble]')).toHaveCount(1);
  });

  test('Retry preserves the reading position in a scrollable thread', async ({ page }) => {
    await boot(page, true);
    const scroller = page.locator('.terminal-pane__transcript');
    await expect.poll(() => scroller.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(800);
    // The pane's own landing counts as its scrolling for 800 ms
    // (PROGRAMMATIC_SCROLL_WINDOW_MS in usePaneTranscriptScroll.ts); the reader's wheel comes after it.
    await page.waitForTimeout(900);
    await scroller.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await scroller.hover();
    await page.mouse.wheel(0, -600);
    const fromBottom = () => scroller.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
    await expect.poll(fromBottom).toBeGreaterThan(300);
    // Activate without Playwright scrolling the off-screen action into view.
    const before = await scroller.evaluate(el => el.scrollTop);
    await page.locator('[data-msg-id="q1"] button[aria-label^="Retry this turn:"]').evaluate(el => (el as HTMLButtonElement).click());
    await expect.poll(() => page.evaluate(() => window.rerunSends)).toBe(1);
    await finishStream(page, 'Retried answer');
    await expect(page.getByText('Retried answer', { exact: true })).toBeVisible();
    expect(await scroller.evaluate(el => el.scrollTop)).toBe(before);
  });

  test('under reduced motion the old reply leaves at once and the bubble still stays', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await boot(page);
    const read = await record(page);
    await clickRetry(page);
    await expect.poll(() => page.evaluate(() => window.rerunSends)).toBe(1);
    await expect(page.locator('[data-role="assistant"] .typing-dot').first()).toBeVisible();
    const frames = await read();
    expect(frames.every((f) => f.sameBubble && f.sameRow && f.bubble === 1)).toBe(true);
    expect(frames.some((f) => f.leaving !== null), 'no leaving copy under reduced motion').toBe(false);
    await finishStream(page, 'Retried answer');
    await expect(page.getByText('Retried answer', { exact: true })).toBeVisible();
  });

  test('Edit-and-resend: the editor cross-fades into the new bubble in the same row', async ({ page }) => {
    await boot(page);
    const frame = page.locator('[data-msg-id="q1"]');
    await frame.hover();
    await frame.getByRole('button', { name: /^Edit and resend:/ }).click();
    const area = page.getByRole('textbox', { name: 'Edit message' });
    await area.fill('Make the line swap keep its ink, linearly.');
    await expect(frame.locator('[data-leaving]')).toHaveCount(0);
    const read = await record(page);
    await page.getByRole('button', { name: /Resend/ }).click();
    await expect.poll(() => page.evaluate(() => window.rerunSends)).toBe(1);
    const bubble = page.locator('[data-role="user"] .terminal-message-user');
    await expect(bubble).toHaveText(/linearly\./);
    // The editor leaves inert while the bubble arrives in its place; both in the one user row.
    await expect(page.locator('[data-role="user"]')).toHaveCount(1);
    await expect(page.locator('.terminal-message-leaving')).toHaveCount(0);
    const frames = await read();
    // The row itself never remounts; the editor's layer left inert, and the new bubble's layer faded in.
    expect(frames.every((f) => f.sameRow), 'the user row stays mounted').toBe(true);
    expect(frames.some(f => f.editor !== null && f.editor > 0.05 && f.editor < 0.95
      && f.edited !== null && f.edited > 0.05 && f.edited < 0.95), 'the editor and new bubble cross-fade together').toBe(true);
    await expect(page.locator('[data-e2e-row]')).toHaveAttribute('data-msg-id', /^u-/);
    await expect(page.locator('[data-role="user"] [data-leaving]')).toHaveCount(0);
    await finishStream(page, 'Edited answer');
    await expect(page.getByText('Edited answer', { exact: true })).toBeVisible();
  });
});
