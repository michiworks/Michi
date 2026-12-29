import { expect, test, type Browser, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

const COMPOSER = '.terminal-dashboard .terminal-composer';
// A screenshot-like picture for the thumbnail.
const PICTURE = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><defs><linearGradient id="g" x2="1" y2="1">
<stop offset="0" stop-color="#7aa2f7"/><stop offset="1" stop-color="#e0af68"/></linearGradient></defs>
<rect width="128" height="128" fill="url(#g)"/><rect x="14" y="18" width="100" height="10" fill="#fff" opacity=".8"/>
<rect x="14" y="38" width="70" height="8" fill="#fff" opacity=".6"/><rect x="14" y="54" width="86" height="8" fill="#fff" opacity=".6"/></svg>`;
// Codex's model/list: this model reads text only (inputModalities without image).
const MODELS = [
  { id: 'gpt-5-codex', label: 'GPT-5 Codex', isDefault: true, imageInput: false },
  { id: 'gpt-5', label: 'GPT-5' },
];

async function boot(browser: Browser, baseURL: string | undefined, phone: boolean): Promise<Page> {
  const context = await browser.newContext(phone
    ? { baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
    : { baseURL, viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const sent: unknown[] = [];
  await installMockApi(page, { custom: async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^.*\/api/, '');
    if (path === '/agent/status') {
      await route.fulfill({ json: { runtime: 'codex', label: 'Codex', hasRequiredKey: true,
        capabilities: { modes: false, permissions: true, models: true, reasoning: false },
        availableRuntimes: [{ id: 'codex', label: 'Codex', available: true }] } });
      return true;
    }
    if (path === '/agent/runtime-catalog') {
      await route.fulfill({ json: { providers: [], models: MODELS, capabilities: { modes: false, permissions: true, models: true, reasoning: false } } });
      return true;
    }
    if (path === '/agent/models') { await route.fulfill({ json: { models: MODELS, sanitizedModel: null } }); return true; }
    if (path === '/uploads/web-cwd') { await route.fulfill({ json: { cwd: '/mock' } }); return true; }
    if (path === '/workspaces/import-file') {
      const body = request.postDataJSON();
      await route.fulfill({ json: { name: body.originalName, displayName: body.originalName, filePath: `.attachments/${body.originalName}`, size: 1 } });
      return true;
    }
    if (path.startsWith('/files/')) { await route.fulfill({ contentType: 'image/svg+xml', body: PICTURE }); return true; }
    if (/\/chats\/[^/]+\/message$/.test(path) && request.method() === 'POST') sent.push(request.postDataJSON());
    return false;
  } });
  await page.addInitScript(() => {
    localStorage.clear(); sessionStorage.clear();
    const nodes = { root: {
      nodeId: 'root', title: 'Release notes', kind: 'chat', chatId: null, projectId: 'ws', status: 'idle', followUps: [], messagesLoaded: true,
      messages: [{ id: 'q', role: 'user', text: 'Draft the release notes', toolCalls: [], createdAt: 1 },
        { id: 'a', role: 'assistant', text: 'Here is a first draft of the release notes.', toolCalls: [], createdAt: 2 }],
    } };
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({ version: 6, activeProjectId: 'ws', nodes, projects: [{
      id: 'ws', name: 'Michi', createdAt: 1, chatIds: ['root'], activeTreeId: 'tree',
      trees: [{ id: 'tree', rootNodeId: 'root', name: 'Release notes', createdAt: 1, lastActiveAt: 2 }], edges: [],
    }] }));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: true, reduceMotion: true }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'ws::tree': ['root'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'ws::tree': 'root' }));
  });
  await page.goto('/');
  await openThreadFromSidebar(page, 'Release notes');
  const editor = page.locator(`${COMPOSER} [contenteditable="true"]`).first();
  await editor.waitFor();
  await editor.evaluate((el) => {
    (el as HTMLElement).focus();
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'screenshot.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await editor.pressSequentially('What changed here?');
  await expect(page.locator(`${COMPOSER} .t-att-pending-item[data-blocked] img`)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  (page as Page & { sent?: unknown[] }).sent = sent;
  return page;
}

for (const phone of [false, true]) {
  test(`${phone ? 'a phone' : 'a desktop'} holds an image the model can’t read before the send and says why`, async ({ browser, baseURL }) => {
    const page = await boot(browser, baseURL, phone);
    const line = page.locator(`${COMPOSER} .t-att-pending-block`);
    await expect(line).toBeVisible();
    await expect(line).toContainText('GPT-5 Codex can’t read images');
    await expect(line.getByRole('button', { name: 'Switch model' })).toBeVisible();
    await expect(line.getByRole('button', { name: 'Remove image' })).toBeVisible();
    if (phone) {
      const buttons = await line.locator('button').evaluateAll((els) => els.map((el) => {
        const rect = el.getBoundingClientRect(); return { height: rect.height, top: rect.top };
      }));
      expect(buttons.every((button) => button.height >= 40)).toBe(true);
      expect(buttons[0].top).toBe(buttons[1].top);
      const reason = (await line.locator('.t-att-pending-block-reason').boundingBox())!;
      expect(buttons[0].top).toBeGreaterThanOrEqual(reason.y + reason.height);
    }
    const send = page.getByRole('button', { name: /^Send\. Remove the image or switch model/ });
    await expect(send).toHaveAttribute('aria-disabled', 'true');
    await page.locator(`${COMPOSER} [contenteditable="true"]`).first().press('Enter');
    await expect(page.locator(`${COMPOSER} [contenteditable="true"]`).first()).toHaveText('What changed here?');
    expect((page as Page & { sent?: unknown[] }).sent).toEqual([]);
    if (!phone) {
      await send.hover();
      await expect(page.getByRole('tooltip')).toHaveText('Remove the image or switch model');
    }
    if (process.env.E2E_SHOTS_DIR) await page.screenshot({ path: `${process.env.E2E_SHOTS_DIR}/composer-${phone ? 390 : 1440}.png` });
    await page.mouse.move(0, 0);
    // Switch model opens the composer's model picker.
    await line.getByRole('button', { name: 'Switch model' }).click();
    const picker = page.getByRole('dialog', { name: 'Model settings', exact: true });
    await expect(picker).toBeVisible();
    if (phone) {
      // A phone's own picker opens on the runtime and the model; its models are one tap further, and say it in words.
      await picker.getByRole('button', { name: /Select model:/ }).tap();
      await expect(picker.getByRole('menuitemradio', { name: 'GPT-5 Codex No images', exact: true })).toBeVisible();
      await expect(picker.getByRole('menuitemradio', { name: /No images/ })).toHaveCount(1);
    } else {
      await expect(picker.getByRole('menuitemradio', { name: 'GPT-5 Codex', exact: true })).toHaveAccessibleDescription('No images');
      // The row marks it with an icon; the words are its tooltip and description.
      await expect(picker.locator('.composer-picker-no-images')).toHaveCount(1);
    }
    await page.evaluate(() => document.fonts.ready);
    if (process.env.E2E_SHOTS_DIR) await page.screenshot({ path: `${process.env.E2E_SHOTS_DIR}/composer-${phone ? 390 : 1440}-switch-model.png` });
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
    // Removing the image lets the message go.
    await line.getByRole('button', { name: 'Remove image' }).click();
    await expect(line).toBeHidden();
    await expect(page.getByRole('button', { name: 'Send (Enter)', exact: true })).not.toHaveAttribute('aria-disabled', 'true');
    await page.context().close();
  });
}
