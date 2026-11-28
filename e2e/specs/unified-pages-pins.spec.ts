import { expect, test, type Page } from '@playwright/test';
import { noteAnchorKey, savedPageIdFor, type PageBlock } from 'michi-shared';
import { installUnifiedPages, UP_FILES, UP_NODE } from '../fixtures/unifiedPagesFixtures';

/**
 * Pinned notes (docs/features/unified-pages.md): a note pins to an element of
 * a running HTML page through the notes bridge in its sandboxed frame, or to a
 * Markdown selection; its pin sits on the file and opens its thread; after the
 * file changes, a spot the file no longer has folds into "Spot not found".
 */

const viewer = (page: Page) => page.locator('[data-saved-page]');
const proto = (page: Page) => page.frameLocator('[data-saved-page] iframe').locator('#proto');

async function openCard(page: Page) {
  await page.goto('/');
  const row = page.locator(`.terminal-sidebar [data-sidebar-row="${UP_NODE}"]`);
  const openSidebar = page.getByRole('button', { name: 'Open sidebar', exact: true });
  await row.or(openSidebar).first().waitFor();
  if (!(await row.isVisible())) await openSidebar.click();
  await row.click();
  await page.locator('.pg-card__open').first().click();
  await expect(proto(page)).toBeVisible();
}

test('pins a note to an element of a running HTML page, and its pin opens the thread', async ({ page }) => {
  await installUnifiedPages(page);
  await openCard(page);
  await viewer(page).getByRole('button', { name: 'Pin', exact: true }).click();
  await expect(viewer(page).getByRole('status')).toContainText('Click where the note goes');
  // The click goes to the bridge, not to the prototype.
  await proto(page).click();
  const draft = page.getByRole('dialog', { name: 'Pin a note' });
  await expect(draft).toContainText('“Workflows card prototype”');
  await draft.getByRole('textbox', { name: 'Note' }).fill('Make the title smaller');
  await draft.getByRole('textbox', { name: 'Note' }).press('Enter');
  await expect(draft).toBeHidden();

  const pin = viewer(page).locator('.pv-pin');
  await expect(pin).toHaveAccessibleName('1 note on “Workflows card prototype”');
  const thread = page.getByRole('dialog', { name: 'Notes on “Workflows card prototype”' });
  await expect(thread).toContainText('Make the title smaller');
  await thread.getByRole('textbox', { name: 'Reply' }).fill('And bolder');
  await thread.getByRole('textbox', { name: 'Reply' }).press('Enter');
  await expect(pin).toHaveText('2');
  await page.keyboard.press('Escape');
  await expect(thread).toBeHidden();

  // The list names the spot; its name brings the thread back.
  await viewer(page).getByRole('button', { name: /^Notes/ }).click();
  const list = page.getByRole('dialog', { name: 'Notes', exact: true });
  await expect(list).toContainText('And bolder');
  await list.getByRole('button', { name: '“Workflows card prototype”' }).first().click();
  await expect(list).toBeHidden();
  await expect(thread).toBeVisible();
});

test('a spot that moved is kept where it is now; one the file lost folds into Spot not found and is pinned again', async ({ page }) => {
  const mock = await installUnifiedPages(page);
  const saved = mock.pages.pages.get(savedPageIdFor('ctx-card'))!;
  const moved = { kind: 'element', selector: 'body > h1', tag: 'h1', text: 'Workflows card prototype', x: 0.5, y: 0.5 } as const;
  const gone = { kind: 'element', selector: 'body > p', tag: 'p', text: 'Plan → Review → Confirm', x: 0.5, y: 0.5 } as const;
  saved.blocks.push(
    { id: 'pin-moved', rev: 1, type: 'markdown', text: 'Title note', anchor: moved } as unknown as PageBlock,
    { id: 'pin-gone', rev: 1, type: 'markdown', text: 'Steps note', anchor: gone } as unknown as PageBlock,
  );
  // The prototype changed since: the title moved into a section, the steps line is gone.
  UP_FILES['mocks/card.html'] = { type: 'text/html', text: '<!doctype html><html><body><section><h1 id="proto">Workflows card prototype</h1></section><footer>v2</footer></body></html>' };
  await openCard(page);
  await expect(viewer(page).getByRole('button', { name: '1 note on “Workflows card prototype”' })).toBeVisible();
  // The title's note now names where the title is.
  await expect.poll(() => (saved.blocks.find((block) => block.id === 'pin-moved') as unknown as { anchor: { selector: string } }).anchor.selector).toBe('#proto');

  await viewer(page).getByRole('button', { name: /^Notes/ }).click();
  const list = page.getByRole('dialog', { name: 'Notes', exact: true });
  await list.getByRole('button', { name: 'Spot not found · 1' }).click();
  await expect(list.locator('[data-lost]')).toHaveText('“Plan → Review → Confirm”');
  await list.getByRole('button', { name: 'Pin again' }).click();
  await expect(viewer(page).getByRole('status')).toContainText('Click the note’s new spot');
  await page.frameLocator('[data-saved-page] iframe').locator('footer').click();
  await expect(viewer(page).getByRole('button', { name: '1 note on “v2”' })).toBeVisible();
  expect(noteAnchorKey(moved)).not.toBe(noteAnchorKey(gone));
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('a pin\'s thread and a new pin\'s note rise in bottom sheets', async ({ page }) => {
    await installUnifiedPages(page);
    await openCard(page);
    await viewer(page).getByRole('button', { name: 'Pin', exact: true }).click();
    await proto(page).tap();
    const draft = page.getByRole('dialog', { name: 'Pin a note' });
    await expect(draft).toHaveClass(/ui-sheet/);
    await draft.getByRole('textbox', { name: 'Note' }).fill('Smaller on a phone');
    await draft.getByRole('button', { name: 'Add note' }).click();
    const thread = page.getByRole('dialog', { name: 'Notes on “Workflows card prototype”' });
    await expect(thread).toHaveClass(/ui-sheet/);
    await expect(thread).toContainText('Smaller on a phone');
  });
});

test('pins a note to a Markdown selection and highlights the passage', async ({ page }) => {
  await installUnifiedPages(page);
  await page.goto('/');
  const row = page.locator(`.terminal-sidebar [data-sidebar-row="${UP_NODE}"]`);
  const openSidebar = page.getByRole('button', { name: 'Open sidebar', exact: true });
  await row.or(openSidebar).first().waitFor();
  if (!(await row.isVisible())) await openSidebar.click();
  await row.click();
  await page.keyboard.press('ControlOrMeta+Shift+A');
  await page.getByRole('combobox', { name: 'Find a page' }).fill('workflows-plan');
  await page.getByRole('combobox', { name: 'Find a page' }).press('Enter');
  const passage = viewer(page).getByText('Eleven phases, about 52–64 days.');
  await expect(passage).toBeVisible();
  await passage.selectText();
  await passage.dispatchEvent('mouseup');
  await page.getByRole('button', { name: 'Note', exact: true }).click();
  const draft = page.getByRole('dialog', { name: 'Pin a note' });
  await expect(draft).toContainText('“Eleven phases, about 52–64 days.”');
  await draft.getByRole('textbox', { name: 'Note' }).fill('Check the estimate');
  await draft.getByRole('textbox', { name: 'Note' }).press('Enter');
  await expect(viewer(page).getByRole('button', { name: '1 note on “Eleven phases, about 52–64 days.”' })).toBeVisible();
  // Its thread opened when it was added, and the passage shows as the one it is about.
  await expect(page.getByRole('dialog', { name: 'Notes on “Eleven phases, about 52–64 days.”' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (CSS as unknown as { highlights?: Map<string, unknown> }).highlights?.has('michi-note-active') ?? null)).not.toBe(false);
});
