import { expect, test, type Page } from '@playwright/test';
import { savedPageIdFor } from 'michi-shared';
import { installUnifiedPages, REVIEW_NOTE, UP_NODE } from '../fixtures/unifiedPagesFixtures';
import { COMPOSER_EDITOR } from '../fixtures/shell';

/**
 * Unified pages (docs/features/unified-pages.md): on a backend that keeps
 * Artifacts as pages, a page a reply saved shows as a card of itself, opens as
 * its file (HTML runs in the pane, Markdown reads, both full pane), takes
 * notes, is found by ⇧⌘A's page picker and by @; an older backend keeps the
 * Artifacts drawer.
 */

async function openChat(page: Page) {
  await page.goto('/');
  const row = page.locator(`.terminal-sidebar [data-sidebar-row="${UP_NODE}"]`);
  const openSidebar = page.getByRole('button', { name: 'Open sidebar', exact: true });
  await row.or(openSidebar).first().waitFor();
  if (!(await row.isVisible())) await openSidebar.click();
  await row.click();
  await expect(page.locator(`.terminal-pane[data-node-id="${UP_NODE}"] [data-msg-id="a1"]`)).toBeVisible();
}

const viewer = (page: Page) => page.locator('[data-saved-page]');

test('a reply\'s saved page shows as its card and opens as the HTML itself, with its notes', async ({ page }) => {
  await installUnifiedPages(page);
  await openChat(page);
  const cards = page.locator('.pg-card[data-receipt="page-card"]');
  await expect(cards.first()).toBeVisible();
  await expect(cards.first()).toContainText('Workflows · card prototype');
  await page.locator('.pg-card__open').first().click();

  await expect(viewer(page)).toBeVisible();
  await expect(viewer(page).locator('.pv-kind')).toHaveText(/html/i);
  // The prototype runs in the pane, sandboxed as the Artifacts preview is.
  const frame = viewer(page).locator('iframe');
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
  await expect(page.frameLocator('[data-saved-page] iframe').locator('#proto')).toHaveText('Workflows card prototype');

  // Notes: the review the agent wrote, and one more from the person.
  await viewer(page).getByRole('button', { name: /^Notes/ }).click();
  const notes = page.getByRole('dialog', { name: 'Notes', exact: true });
  await expect(notes).toContainText(REVIEW_NOTE);
  await notes.getByRole('textbox', { name: 'Add a note' }).fill('Make the review step brighter.');
  await notes.getByRole('button', { name: 'Add note', exact: true }).click();
  await expect(notes).toContainText('Make the review step brighter.');
  // The file block is untouched: still the HTML.
  await expect(page.frameLocator('[data-saved-page] iframe').locator('#proto')).toBeVisible();
});

test('an image page\'s card shows its picture filling the shape, cropped about the centre', async ({ page }) => {
  const mock = await installUnifiedPages(page, { overrides: { custom: async (route) => {
    if (!new URL(route.request().url()).pathname.endsWith('/mocks/wide.png')) return false;
    await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="200"><rect width="640" height="200" fill="#3a6"/></svg>' });
    return true;
  } } });
  Object.assign(mock.pages.pages.get(savedPageIdFor('ctx-card'))!.blocks[0]!, { path: 'mocks/wide.png' });
  await openChat(page);
  const picture = page.locator('.pg-card__shot img').first();
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(640);
  expect(await picture.evaluate((img) => {
    const shape = img.closest('.pg-card__shot')!.getBoundingClientRect();
    const box = img.getBoundingClientRect();
    return [shape.width, shape.height, box.x - shape.x, box.y - shape.y, box.width, box.height];
  })).toEqual([64, 40, -32, 0, 128, 40]);
});

test('⇧⌘A finds a page by title or old @name and opens Markdown as the file, with Source', async ({ page }) => {
  await installUnifiedPages(page);
  await openChat(page);
  await page.keyboard.press('ControlOrMeta+Shift+A');
  const picker = page.getByRole('dialog', { name: 'Pages' });
  await expect(picker).toBeVisible();
  await expect(picker.getByRole('option')).toHaveCount(3);
  // Typing goes to the field as the picker opens.
  const search = picker.getByRole('combobox', { name: 'Find a page' });
  await expect(search).toBeFocused();
  await page.keyboard.type('workflows-plan');
  await expect(picker.getByRole('option')).toHaveCount(1);
  await expect(picker.getByRole('option')).toContainText('Workflows plan');
  await search.press('Enter');
  await expect(picker).toBeHidden();

  await expect(viewer(page)).toBeVisible();
  await expect(viewer(page).locator('.pv-kind')).toHaveText(/markdown/i);
  await expect(viewer(page).getByRole('heading', { name: 'Workflows plan' })).toBeVisible();
  await viewer(page).getByRole('button', { name: 'Source' }).click();
  await expect(viewer(page)).toContainText('# Workflows plan');
});

test('Add to chat puts the open notes in the composer beside the page, and they go with the next message once', async ({ page }) => {
  const prompts: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/chats\/[^/]+\/message$/.test(new URL(request.url()).pathname)) prompts.push(request.postDataJSON().text);
  });
  await installUnifiedPages(page);
  await openChat(page);
  await page.keyboard.press('ControlOrMeta+Shift+A');
  await page.getByRole('dialog', { name: 'Pages' }).getByRole('combobox', { name: 'Find a page' }).fill('workflows-plan');
  await page.keyboard.press('Enter');

  // One note on a passage, one on the whole page.
  await viewer(page).getByText('Eleven phases, about 52–64 days.').click({ clickCount: 3 });
  await page.getByRole('toolbar', { name: 'Selection' }).getByRole('button', { name: 'Note' }).click();
  await page.getByRole('textbox', { name: 'Note', exact: true }).fill('Too long: cut it to five.');
  await page.keyboard.press('Enter');
  await viewer(page).getByRole('button', { name: /^Notes 1/ }).click();
  const notes = page.getByRole('dialog', { name: 'Notes', exact: true });
  await notes.getByRole('textbox', { name: 'Add a note' }).fill('Add who owns each phase.');
  await page.keyboard.press('Enter');
  const add = notes.getByRole('button', { name: 'Add 2 to chat: Workflows' });
  await expect(add).toBeVisible();
  await add.click();
  await expect(notes).toBeHidden();
  const pane = page.locator(`.terminal-pane[data-node-id="${UP_NODE}"]`);
  await expect(pane.locator('.t-ctx-chip')).toHaveCount(2);

  await pane.locator(COMPOSER_EDITOR).first().click();
  await page.keyboard.press('Enter');
  await expect.poll(() => prompts.length).toBe(1);
  expect(prompts[0]).toContain('From artifact "Workflows plan" at `docs/plan.md`:\n\n> Eleven phases, about 52–64 days.');
  expect(prompts[0]).toContain('Too long: cut it to five.');
  expect(prompts[0]).toContain('Add who owns each phase.');
  // The conversation has both now: the list keeps them open and offers neither again.
  await viewer(page).getByRole('button', { name: /^Notes 2/ }).click();
  await expect(notes).toContainText('Add who owns each phase.');
  await expect(notes.getByRole('button', { name: /to chat/ })).toHaveCount(0);
});

test('a moved file shows as missing while its notes stay on the page', async ({ page }) => {
  const mock = await installUnifiedPages(page);
  mock.missing.add('mocks/card.html');
  await openChat(page);
  await page.locator('.pg-card__open').first().click();
  await expect(viewer(page)).toContainText('card.html is missing');
  await viewer(page).getByRole('button', { name: /^Notes/ }).click();
  await expect(page.getByRole('dialog', { name: 'Notes', exact: true })).toContainText(REVIEW_NOTE);
});

test('@ lists pages by title', async ({ page }) => {
  await installUnifiedPages(page);
  await openChat(page);
  const editor = page.locator(`.terminal-pane[data-node-id="${UP_NODE}"] ${COMPOSER_EDITOR}`).first();
  await editor.click();
  await editor.pressSequentially('@plan');
  await expect(page.getByRole('option', { name: /Workflows plan/ }).first()).toBeVisible();
});

test('an older backend keeps the Artifacts drawer', async ({ page }) => {
  await installUnifiedPages(page, { supported: false });
  await openChat(page);
  await page.keyboard.press('ControlOrMeta+Shift+A');
  await expect(page.getByRole('dialog', { name: 'Artifacts', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Pages' })).toHaveCount(0);
  await expect(page.locator('.pg-card')).toHaveCount(0);
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('the saved page fills the screen and its notes open over the file, leaving it its room', async ({ page }) => {
    await installUnifiedPages(page);
    await openChat(page);
    await page.locator('.pg-card__open').first().click();
    await expect(viewer(page)).toBeVisible();
    const box = await viewer(page).boundingBox();
    expect(box!.width).toBeGreaterThan(380);
    const before = await viewer(page).locator('.pv-body').boundingBox();
    await viewer(page).getByRole('button', { name: /^Notes/ }).click();
    const notes = await page.getByRole('dialog', { name: 'Notes', exact: true }).boundingBox();
    const after = await viewer(page).locator('.pv-body').boundingBox();
    expect(notes!.width).toBeGreaterThan(360);
    expect(after).toEqual(before);
  });
});
