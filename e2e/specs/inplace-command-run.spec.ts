import { expect, test, type Page } from '@playwright/test';
import { installMockApi, openNewWorkspaceDialog } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';
import { installTerminalFixture, terminalInputs } from '../fixtures/terminalFixtures';

async function openCommand(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showDirectoryPicker', { value: async () => ({ name: 'workspace' }), configurable: true });
    const original = window.fetch.bind(window);
    let run: Record<string, unknown> | undefined;
    const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
    const frame = (event: Record<string, unknown>) => new TextEncoder().encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
    window.fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
      if (!url.pathname.includes('/command-runs')) return original(input, init);
      if (url.pathname.endsWith('/stream')) {
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            streams.add(controller);
            controller.enqueue(frame({ type: 'reset', seq: 6, data: 'hello\n', run }));
            init?.signal?.addEventListener('abort', () => { streams.delete(controller); controller.close(); }, { once: true });
          },
          cancel() { streams.clear(); },
        }), { headers: { 'Content-Type': 'text/event-stream' } });
      }
      if (url.pathname.endsWith('/stop')) {
        run = { ...run, state: 'stopped', endedAt: Date.now() };
        for (const stream of streams) stream.enqueue(frame({ type: 'end', seq: 6, run }));
        return json({ ok: true });
      }
      if (init?.method === 'POST') {
        run = { ...JSON.parse(String(init.body)), instance: 'fixture', state: 'running', startedAt: Date.now(), droppedChars: 0 };
        return json(run);
      }
      return json({ available: true, runs: run ? [run] : [] });
    };
  });
  await installTerminalFixture(page, { allowed: true });
  await installMockApi(page, { streamEvents: [
    { event: 'chunk', data: { text: '```sh\necho hello\n```' } },
    { event: 'done', data: { stopReason: 'end_turn' } },
  ] });
  await page.goto('/');
  const dialog = await openNewWorkspaceDialog(page);
  await dialog.getByRole('textbox').first().fill('Command workspace');
  await dialog.getByRole('button', { name: 'Add folder', exact: true }).click();
  await expect(dialog.locator('.new-workspace-folder')).toBeVisible();
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await page.locator(COMPOSER_EDITOR).first().fill('Show a shell command');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  const block = page.locator('.terminal-message-assistant .has-command-run');
  await expect(block).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return block;
}

for (const phone of [false, true]) {
  test.describe(phone ? 'phone command block' : 'desktop command block', () => {
    test.use({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: phone });
    test('runs in the block, stops neutrally, quotes its output and pastes without executing', async ({ page }, info) => {
      const block = await openCommand(page);
      if (!phone) await block.hover();
      await block.getByRole('button', { name: 'Run', exact: true }).click();
      await expect(block).toHaveAttribute('data-running', 'true');
      await expect(block.locator('.code-run-output__text')).toHaveText('hello\n');
      await block.getByRole('button', { name: 'Stop', exact: true }).click();
      await expect(block.locator('.code-run-footer')).toContainText('Stopped');
      await block.getByRole('button', { name: 'Add to message' }).click();
      await expect(page.locator('.terminal-composer')).toContainText('hello');
      await expect(page.locator(COMPOSER_EDITOR).first()).toBeFocused();
      await page.screenshot({ path: info.outputPath(phone ? 'command-phone.png' : 'command-desktop.png'), animations: 'disabled' });
      await block.getByRole('button', { name: 'Open in Terminal' }).click();
      await expect.poll(() => terminalInputs(page)).toEqual(['\x1b[200~echo hello\x1b[201~']);
    });
  });
}
