import { test, expect } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';
import { COLLAB_MAIN, paneCollabWorkspace } from '../fixtures/paneCollabFixtures';

/**
 * People first, before the send (state/personWaitingBeacon.ts): while a
 * message the person sent waits in the composer queue for the running turn,
 * the window keeps its place on the chat (POST /person-waiting) and renews
 * it; taking the message back out of the queue gives the place back.
 */

test('a queued message keeps its place while it waits, and gives it back when taken out of the queue', async ({ page }) => {
  const beacons: Array<{ key: string; waiting: boolean }> = [];
  await installMockApi(page, { workspaces: [paneCollabWorkspace()], custom: async (route) => {
    const request = route.request();
    if (request.method() !== 'POST' || !new URL(request.url()).pathname.endsWith(`/chats/${COLLAB_MAIN}/person-waiting`)) return false;
    beacons.push(request.postDataJSON() as { key: string; waiting: boolean });
    await route.fulfill({ status: 204, body: '' });
    return true;
  } });
  await page.addInitScript(() => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false }));
    // A reply that never ends, so what is sent next queues.
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!/\/chats\/[^/]+\/message$/.test(url)) return original(input, init);
      const encoder = new TextEncoder();
      return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(encoder.encode('event: turn_start\ndata: {"turnId":"held-turn","assistantId":"held-assistant","userText":"Start a turn","seq":0}\n\n'));
        controller.enqueue(encoder.encode('event: chunk\ndata: {"text":"Still working on it."}\n\n'));
      } }), { headers: { 'content-type': 'text/event-stream' } });
    };
  });
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/');
  await page.locator(`.terminal-sidebar [data-sidebar-row="${COLLAB_MAIN}"]`).click();
  const editor = page.locator(COMPOSER_EDITOR).first();
  await editor.click();
  await page.keyboard.type('Start a turn');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect(page.getByText('Still working on it.').first()).toBeVisible();
  expect(beacons).toEqual([]);

  await editor.click();
  await page.keyboard.type('Also check the rollback path');
  await page.getByRole('button', { name: /^Send next/ }).click();
  await expect(page.getByRole('button', { name: 'Edit queued message: Also check the rollback path', exact: true })).toBeAttached();
  await expect.poll(() => beacons.length).toBe(1);
  expect(beacons[0]).toMatchObject({ waiting: true });
  expect(beacons[0].key).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  // Renewed while it waits.
  await expect.poll(() => beacons.length, { timeout: 5_000 }).toBeGreaterThanOrEqual(2);
  expect(beacons.every((beacon) => beacon.waiting && beacon.key === beacons[0].key)).toBe(true);

  // Taken back into the composer: the place goes back, and nothing renews it.
  await page.getByRole('button', { name: 'Edit queued message: Also check the rollback path', exact: true }).click();
  await expect.poll(() => beacons.at(-1)).toEqual({ key: beacons[0].key, waiting: false });
  const after = beacons.length;
  await page.waitForTimeout(2_500);
  expect(beacons.length).toBe(after);
});
