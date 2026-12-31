import { test, expect, type Locator, type Page } from '@playwright/test';
import { RUN_ID, migrateRun, openScriptChat, toolOutput, RUN_WORKFLOW, useLayout } from '../fixtures/workflowScriptFixtures';

/**
 * A drawer inside a raised ground (.chat-ground, the steps card): the ground's
 * bottom edge travels with the panel's, both ways, instead of standing at its
 * new height from the click's first frame while the panel still slides.
 */

interface Frame { t: number; ground: number; panel: number; top: number; hidden: boolean }

/** Every frame from the click on until the drawer rests: the ground's bottom edge, the panel's, and the card's top. */
function framesOf(button: Locator, reverseAt?: number): Promise<Frame[]> {
  return button.evaluate((el, reverse) => new Promise<Frame[]>((resolve) => {
    const ground = el.closest('.chat-ground, .steps-card__run')!;
    const body = document.getElementById(el.getAttribute('aria-controls')!)!;
    const frames: Frame[] = [];
    let start = 0;
    let reversed = false;
    const sample = () => {
      const box = ground.getBoundingClientRect();
      frames.push({
        t: Math.round(performance.now() - start), ground: box.bottom, top: box.top,
        panel: body.firstElementChild?.getBoundingClientRect().bottom ?? NaN, hidden: body.hidden,
      });
    };
    sample();
    start = performance.now();
    (el as HTMLElement).click();
    const step = () => {
      sample();
      if (reverse !== undefined && !reversed && performance.now() - start >= reverse) {
        reversed = true;
        (el as HTMLElement).click();
      }
      if (performance.now() - start > 700) resolve(frames);
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }), reverseAt);
}

async function openRun(page: Page) {
  const { message } = await openScriptChat(page, migrateRun(), {
    tool: RUN_WORKFLOW, output: toolOutput({ status: 'workflow_started', runId: RUN_ID, revision: 1 }),
    title: 'Caller migration', ask: '把 retryPayment 都换成 retryWithKey',
    reply: Array.from({ length: 30 }, (_, i) => `Caller ${i + 1} is being changed.`).join('\n\n'),
  });
  const card = message.getByTestId('workflow-run-card');
  const tile = card.getByRole('button', { name: /^In progress: Change each/ });
  await expect(tile).toHaveAttribute('aria-expanded', 'true');
  const transcript = page.locator('.terminal-pane__transcript').first();
  await transcript.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(500);
  return { card, tile, transcript };
}

/** How far the ground's edge strays from where it rests around the panel while the panel shows. */
function stray(frames: Frame[], gap: number): number {
  return Math.max(...frames.filter((frame) => !frame.hidden && Number.isFinite(frame.panel)).map((frame) => Math.abs(frame.ground - frame.panel - gap)));
}
const between = (frames: Frame[]) => {
  const heights = frames.map((frame) => frame.ground - frame.top);
  const [low, high] = [Math.min(...heights), Math.max(...heights)];
  return heights.filter((height) => height > low + 1 && height < high - 1).length;
};

for (const layout of ['phone', 'desktop'] as const) {
  test.describe(layout, () => {
    useLayout(layout);

    test('a workflow card keeps its edge on the panel that closes and opens in it', async ({ page }) => {
      const { tile, transcript } = await openRun(page);
      const close = await framesOf(tile);
      const gap = close[0].ground - close[0].panel;
      expect(stray(close, gap)).toBeLessThanOrEqual(1.5);
      expect(between(close)).toBeGreaterThanOrEqual(3);
      // At the end of the chat the card's bottom comes to rest without going past it and back.
      const last = close[close.length - 1].ground;
      expect(Math.min(...close.map((frame) => frame.ground))).toBeGreaterThanOrEqual(last - 1.5);
      expect(await transcript.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);

      const open = await framesOf(tile);
      expect(stray(open.slice(1), gap)).toBeLessThanOrEqual(1.5);
      expect(between(open)).toBeGreaterThanOrEqual(3);

      // Tapped again while it closes, it goes back from where it is drawn.
      const turned = await framesOf(tile, 60);
      await expect(tile).toHaveAttribute('aria-expanded', 'true');
      expect(stray(turned, gap)).toBeLessThanOrEqual(1.5);
      expect(await page.locator('.chat-ground').evaluateAll((els) => els.flatMap((el) => el.getAnimations()).length)).toBe(0);
    });

    test('at the very end of a message, as while its reply streams, the view rides down with the card', async ({ page }) => {
      const { card, tile } = await openRun(page);
      // What a finished reply has under the card is not there yet while it streams.
      await card.evaluate((el) => {
        for (let n: Element = el; !n.matches('.terminal-message-frame'); n = n.parentElement!) {
          for (let s = n.nextElementSibling; s; s = s.nextElementSibling) (s as HTMLElement).style.display = 'none';
        }
      });
      const transcript = page.locator('.terminal-pane__transcript').first();
      await transcript.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      const close = await framesOf(tile);
      expect(stray(close, close[0].ground - close[0].panel)).toBeLessThanOrEqual(1.5);
      const tops = close.map((frame) => frame.top);
      const [from, to] = [tops[0], tops[tops.length - 1]];
      expect(to - from).toBeGreaterThan(40);
      expect(tops.filter((top) => top > from + 1 && top < to - 1).length).toBeGreaterThanOrEqual(3);
    });
  });
}
