import { expect, test } from '@playwright/test';
import type { SseEvent } from '../fixtures/mockApi';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';
import { controlledStreamState, installControlledChatStream, pushChatStream } from '../fixtures/controlledChatStream';

const LAST = 'Checks: the test file plus a before and after screenshot of a Page with forced classic scrollbars.';

test('the last paragraph of a running turn offers selection actions on a triple click', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 950 });
  await installControlledChatStream(page);
  await installMockApi(page);
  await bootWithWorkspace(page);
  await page.locator(COMPOSER_EDITOR).first().fill('Fix the scrollbar');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect.poll(async () => (await controlledStreamState(page)).requests.length).toBe(1);
  const turnId = String((await controlledStreamState(page)).requests[0].body.turnId);
  let seq = 0;
  const frame = (event: SseEvent['event'], data: Record<string, unknown>): SseEvent => ({ event, data: { turnId, assistantId: 'a1', seq: ++seq, ...data } }) as SseEvent;
  await pushChatStream(page, [
    frame('turn_start', { userText: 'Fix the scrollbar' }),
    frame('chunk', { text: `The fix goes in the shared shell.\n\n${LAST}` }),
    // A running tool line follows, so nothing after the paragraph is selectable inside the transcript.
    frame('tool_call', { toolCallId: 't1', title: 'Read a file', status: 'in_progress' }),
  ]);
  const paragraph = page.locator('.terminal-message-assistant p').filter({ hasText: 'Checks:' });
  await expect(paragraph).toBeVisible();
  await expect(page.getByText('Read a file').last()).toBeVisible();

  const box = (await paragraph.boundingBox())!;
  await page.mouse.click(box.x + 40, box.y + 8, { clickCount: 3 });
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString().trim())).toBe(LAST);
  const bar = page.getByRole('group', { name: 'Selection actions' });
  await expect(bar).toBeVisible();

  // The source highlight covers the paragraph only, not the running tool line below it.
  await bar.getByRole('button', { name: 'Branch', exact: true }).click();
  const marks = page.locator('.sel-actions-term-highlight-mark');
  await expect(marks.first()).toBeVisible();
  const bottoms = await marks.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().bottom));
  expect(Math.max(...bottoms)).toBeLessThanOrEqual(box.y + box.height + 1);
  await expect(page.getByRole('button', { name: /Stop/ })).toBeVisible();
});
