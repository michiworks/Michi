import { expect, test, type Page } from '@playwright/test';
import { installMockApi, chooseOption } from '../fixtures/mockApi';
import { createPagesMockController } from '../fixtures/pagesFixtures';
import { openArea, openThreadFromSidebar } from '../fixtures/shell';

// A page link in a chat opens the page beside that chat (UX-IA-11); a phone, with nothing beside, opens the page itself.

async function seed(page: Page) {
  const mock = createPagesMockController();
  await installMockApi(page, { custom: mock.handle });
  await page.addInitScript(() => {
    if (sessionStorage.getItem('page-link-seeded')) return;
    sessionStorage.setItem('page-link-seeded', '1');
    localStorage.clear();
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({
      version: 6, activeProjectId: 'link-ws',
      nodes: { root: {
        nodeId: 'root', kind: 'chat', chatId: null, projectId: 'link-ws', title: 'Release chat', status: 'idle', followUps: [],
        messages: [
          { id: 'u1', role: 'user', text: 'Where is the plan?', toolCalls: [], createdAt: 1 },
          { id: 'a1', role: 'assistant', text: '', toolCalls: [], createdAt: 2,
            blocks: [{ id: 'a1-block', kind: 'answer', rawText: 'It is in [Launch plan](michi://page/page-1).' }] },
        ],
      } },
      projects: [{ id: 'link-ws', name: 'Launch', chatIds: ['root'], edges: [],
        trees: [{ id: 'tree', rootNodeId: 'root', name: 'Release chat', createdAt: 1, lastActiveAt: 1 }],
        activeTreeId: 'tree', contexts: [], createdAt: 1 }],
    }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'link-ws::tree': ['root'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'link-ws::tree': 'root' }));
  });
  await page.goto('/');
  await openArea(page, 'spaces');
  await page.locator('.spaces-side').getByRole('button', { name: 'New page', exact: true }).click();
  const create = page.locator('.spaces-modal');
  await create.getByLabel('Name').fill('Launch plan');
  await chooseOption(page, create, 'Start from', 'Release');
  await create.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.locator('main.space-doc').getByRole('heading', { name: 'Launch plan', exact: true }).first()).toBeVisible();
}

test.use({ viewport: { width: 1440, height: 900 } });

test('a page link in a reply opens the page to the right of the chat, once', async ({ page }, testInfo) => {
  await seed(page);
  await openArea(page, 'conversations');
  await openThreadFromSidebar(page, 'Release chat');
  const link = page.locator('[data-msg-id="a1"] [data-assistant-link="page"]');
  await link.click();

  const pagePane = page.locator('[data-native-page-pane][data-page-id="page-1"]');
  await expect(pagePane.getByText('Release checklist', { exact: true }).first()).toBeVisible();
  await expect(page.locator('main.space-doc')).toHaveCount(0);
  const chat = (await page.locator('[data-pane-strip] > [data-node-id="root"]').boundingBox())!;
  await expect.poll(async () => (await pagePane.boundingBox())!.x).toBeGreaterThanOrEqual(chat.x + 300);
  await expect(link).toBeInViewport();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: testInfo.outputPath('beside.png'), animations: 'disabled' });

  await link.click();
  await expect(page.locator('[data-pane-strip] > [data-node-id]')).toHaveCount(2);
});

test('on a phone the link opens the page as its own view', async ({ page }) => {
  await seed(page);
  await openArea(page, 'conversations');
  await openThreadFromSidebar(page, 'Release chat');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-msg-id="a1"] [data-assistant-link="page"]').click();
  await expect(page.locator('main.space-doc')).toBeVisible();
  await expect(page.locator('[data-native-page-pane]')).toHaveCount(0);
});
