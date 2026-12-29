import { expect, test } from '@playwright/test';
import { bootWithWorkspace, installMockApi, sseBody } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';

for (const width of [390, 1440]) {
  test(`Stop reply remains reachable with an unsent draft (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await installMockApi(page);
    await page.addInitScript((body) => {
      const originalFetch = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url, location.href);
        if (init?.method === 'POST' && /\/chats\/[^/]+\/message$/.test(url.pathname)) {
          return new Response(new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(body));
              init.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true });
            },
          }), { headers: { 'content-type': 'text/event-stream' } });
        }
        return originalFetch(input, init);
      };
    }, sseBody([{ event: 'chunk', data: { text: 'Reviewing the requested change.' } }]));
    await bootWithWorkspace(page);
    const composer = page.locator(COMPOSER_EDITOR).first();
    await composer.fill('Review this change');
    await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
    await expect(page.getByText('Reviewing the requested change.', { exact: true })).toBeVisible();
    await composer.fill('Keep this unsent draft');
    await expect(page.getByRole('button', { name: 'Send next (Enter). Sends after the current response', exact: true })).toBeVisible();

    // Permissions wait for the reply; a model can be picked for the next message meanwhile.
    const permissions = page.getByRole('button', { name: /^Permissions:/ }).first();
    await expect(permissions).toHaveAttribute('aria-disabled', 'true');
    await expect(permissions).not.toHaveAttribute('disabled');
    await expect(page.getByRole('button', { name: /^Model settings:/ }).first()).not.toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('ControlOrMeta+k');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    const thisChat = palette.getByRole('list', { name: 'This chat' });
    await expect(thisChat).toBeVisible();
    await expect(thisChat.getByText('Stop reply', { exact: true })).toBeVisible();
    await page.screenshot({ path: `/tmp/c2-stop-${width}.png` });
    await thisChat.getByText('Stop reply', { exact: true }).click();
    await expect(palette).not.toBeVisible();
    await expect(page.getByRole('button', { name: 'Send (Enter)', exact: true })).toBeVisible();
    await expect(composer).toHaveText('Keep this unsent draft');
    await expect(page.getByText('failed', { exact: true })).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+k');
    await expect(page.getByText('Stop reply', { exact: true })).toHaveCount(0);
  });
}
