import { expect, test, type Page } from '@playwright/test';
import { longConversationMessages } from '../fixtures/longConversationPerf';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

async function bootSelectionConversation(page: Page) {
  await installMockApi(page);
  await page.addInitScript(({ histories }) => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, reduceMotion: true }));
    const ids = histories.map((_, i) => `n${i}`);
    const nodes = Object.fromEntries(histories.map((messages, i) => [ids[i], {
      nodeId: ids[i], title: `Selection ${i}`, kind: 'chat', chatId: null, projectId: 'w',
      status: 'idle', followUps: [], messagesLoaded: true, messages,
    }]));
    localStorage.setItem('michi:v1:state', JSON.stringify({
      version: 6, activeProjectId: 'w', nodes, projects: [{
        id: 'w', name: 'Selection fixture', createdAt: 1, chatIds: ids, activeTreeId: 't',
        trees: [{ id: 't', rootNodeId: 'n0', name: 'Selection 0', createdAt: 1, lastActiveAt: 2 }],
        edges: ids.slice(1).map(target => ({ source: 'n0', target, kind: 'branch' })),
      }],
    }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'w::t': ids }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'w::t': 'n0' }));
  }, { histories: [longConversationMessages(0, 60)] });
  await page.goto('/');
  await openThreadFromSidebar(page, 'Selection 0');
  await expect(page.locator('.terminal-dashboard > [data-node-id]')).toHaveCount(1);
  // The last answer is what the passage comes from: wait for it, not for the whole history to mount.
  await expect(page.locator('[data-node-id="n0"] [data-msg-id="a-n0-59"]')).toHaveCount(1, { timeout: 20_000 });
  await page.evaluate(async () => { await document.fonts.ready; });
}

async function selectPassage(page: Page) {
  await page.evaluate(() => {
    const passage = document.querySelector<HTMLElement>('[data-node-id="n0"] [data-msg-id="a-n0-59"] .prose p')!;
    passage.scrollIntoView({ block: 'center' });
    const range = document.createRange();
    range.selectNodeContents(passage);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
  await expect(page.locator('.sel-actions-term-bar')).toBeVisible();
  await page.waitForTimeout(350);
}

test('wheel over the selection bar and composer scrolls the conversation, preserving textarea scrolling', async ({ page }) => {
  await bootSelectionConversation(page);
  await selectPassage(page);
  // Earlier answers may still be mounting above, which moves scrollTop but not what is on screen: follow the passage.
  const passageTop = () => page.locator('[data-node-id="n0"] [data-msg-id="a-n0-59"] .prose p').first()
    .evaluate(el => Math.round(el.getBoundingClientRect().top));
  const wheelAt = async (selector: string) => {
    const target = page.locator(selector);
    const box = await target.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.wheel(0, -140);
  };
  const beforeBar = await passageTop();
  await wheelAt('.sel-actions-term-bar');
  await expect.poll(passageTop).toBeGreaterThan(beforeBar);

  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  const textarea = page.locator('.sel-actions-term-composer textarea');
  await textarea.fill(Array.from({ length: 40 }, (_, i) => `Comment line ${i}`).join('\n'));
  await page.waitForTimeout(350);
  const composer = page.locator('.sel-actions-term-composer');
  const box = (await composer.boundingBox())!;
  const beforeComposer = await passageTop();
  await page.mouse.move(box.x + 5, box.y + box.height / 2);
  await page.mouse.wheel(0, -140);
  await expect.poll(passageTop).toBeGreaterThan(beforeComposer);

  await textarea.evaluate(el => { el.scrollTop = 100; });
  const beforeInput = await passageTop();
  await wheelAt('.sel-actions-term-composer textarea');
  await expect.poll(() => textarea.evaluate(el => el.scrollTop)).toBe(0);
  expect(await passageTop()).toBe(beforeInput);
});
