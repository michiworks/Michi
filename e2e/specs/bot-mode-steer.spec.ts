import { expect, test } from '@playwright/test';
import { createBotsMock, openBots } from '../fixtures/botsFixtures';
import { COMPOSER_EDITOR } from '../fixtures/shell';
import { KIRO_HARNESS } from '../../runtime/src/adapters/kiro/kiroDescriptor';

// What is said to a Bot while it replies joins the reply, with no Steer to press (owner 2026-12-24).

test.use({ viewport: { width: 1440, height: 900 } });

for (const accepted of [true, false]) {
  test(`Enter while a Bot replies ${accepted ? 'steers the message into the reply' : 'leaves a refused message queued, with no error'}`, async ({ page }, info) => {
    const steers: Array<{ text: string; queueId: string }> = [];
    await page.addInitScript(() => {
      const original = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (!/\/chats\/[^/]+\/message$/.test(url)) return original(input, init);
        const encoder = new TextEncoder();
        return new Response(new ReadableStream({ start(controller) {
          const send = (frame: string) => controller.enqueue(encoder.encode(frame));
          (window as any).__frame = send;
          send('event: turn_start\ndata: {"turnId":"bot-turn","assistantId":"bot-assistant","userText":"Plan the trip","seq":0}\n\n');
        } }), { headers: { 'content-type': 'text/event-stream' } });
      };
    });
    const mock = createBotsMock();
    await mock.install(page);
    await page.route('**/agent/status*', (route) => route.fulfill({ json: { runtime: 'mock', label: 'Mock', hasRequiredKey: true,
      capabilities: { modes: false, permissions: true, models: false, reasoning: false }, capabilityDescriptor: KIRO_HARNESS,
      availableRuntimes: [{ id: 'mock', label: 'Mock', available: true, harness: KIRO_HARNESS }] } }));
    await page.route('**/chats/*/steer', async (route) => {
      const body = route.request().postDataJSON();
      steers.push(body);
      await route.fulfill({ status: accepted ? 200 : 409, json: accepted
        ? { accepted, pending: true, message: { messageId: 'bot-steer', assistantId: 'bot-assistant', turnId: 'bot-turn', text: body.displayText,
          userMetadata: body.userMetadata, queueId: body.queueId, createdAt: Date.now(), pending: true } }
        : { accepted, reason: 'unsupported' } });
    });
    await page.goto('/');
    await expect(page.locator('.home-page')).toBeVisible();
    await openBots(page);
    const chat = page.getByRole('region', { name: 'Main chat', exact: true });
    const editor = chat.locator(COMPOSER_EDITOR).first();
    await editor.fill('Plan the trip');
    await editor.press('Enter');
    await expect(chat.locator('.terminal-message-user', { hasText: 'Plan the trip' })).toBeVisible();
    await editor.fill('Only by train');
    await editor.press('Enter');
    // The turn takes no input before the reply begins.
    await expect(chat.locator('.t-queue-lines')).toContainText('Only by train');
    expect(steers).toHaveLength(0);
    await page.evaluate(() => (window as any).__frame('event: chunk\ndata: {"text":"Looking at routes."}\n\n'));
    await expect.poll(() => steers.length).toBe(1);
    expect(steers[0].text).toContain('Only by train');
    if (accepted) {
      await expect(chat.locator('.t-queue-lines')).toHaveCount(0);
      await expect(chat.locator('.terminal-message-user', { hasText: 'Only by train' })).toBeVisible();
    } else {
      await expect(chat.locator('.t-queue')).toContainText('sends when the reply ends');
    }
    await expect(page.getByText('Steer was not accepted')).toHaveCount(0);
    expect(steers).toHaveLength(1);
    await page.screenshot({ path: info.outputPath(`bot-steer-${accepted}.png`), animations: 'disabled' });
  });
}
