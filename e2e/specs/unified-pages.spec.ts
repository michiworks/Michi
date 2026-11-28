import { expect, test, type Page } from '@playwright/test';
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

test('⇧⌘A finds a page by title or old @name and opens Markdown as the file, with Source', async ({ page }) => {
  await installUnifiedPages(page);
  await openChat(page);
  await page.keyboard.press('ControlOrMeta+Shift+A');
  const picker = page.getByRole('dialog', { name: 'Pages' });
  await expect(picker).toBeVisible();
  await expect(picker.getByRole('option')).toHaveCount(3);
  const search = picker.getByRole('combobox', { name: 'Find a page' });
  await search.fill('workflows-plan');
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
