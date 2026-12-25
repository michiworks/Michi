import { expect, test } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';
import { createPagesMockController } from '../fixtures/pagesFixtures';
import { createSpacesHomeMock } from '../fixtures/spacesHomeFixtures';
import { openArea } from '../fixtures/shell';

for (const width of [390, 1440]) {
  test(`Pages lead measure and creation switch at ${width}px`, async ({ browser, baseURL }, info) => {
    const context = await browser.newContext({
      baseURL, viewport: { width, height: 900 }, hasTouch: width === 390, isMobile: width === 390,
    });
    const page = await context.newPage();
    const pages = createPagesMockController();
    const homes = createSpacesHomeMock({ homeBlocks: [
      { id: 'lead', rev: 1, type: 'markdown', text: 'Your workspaces are moving forward. Review the latest changes, check the release plan, and continue the work that matters today. '.repeat(3) + '\n\nA second paragraph stays in the document column.' },
      { id: 'rest', rev: 1, type: 'markdown', text: 'The rest of the document keeps its full column width.' },
    ] });
    await installMockApi(page, { custom: async (route) => (await homes.handle(route)) || pages.handle(route) });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await bootWithWorkspace(page, 'Pages layout');
    await openArea(page, 'spaces');
    const home = page.locator('main.spaces-home');
    const lead = home.locator("[data-segment='lead'] [data-michi-block='markdown'] p").first();
    await expect(lead).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    // About 75 characters a line: text length over the number of rendered lines.
    const perLine = await lead.evaluate((el) => {
      const lineHeight = parseFloat(getComputedStyle(el).lineHeight);
      const lines = Math.round(el.getBoundingClientRect().height / lineHeight);
      return (el.textContent ?? '').length / lines;
    });
    expect(perLine).toBeLessThanOrEqual(85);
    const next = home.getByText('A second paragraph stays in the document column.', { exact: true });
    expect(await next.evaluate(el => getComputedStyle(el).maxWidth)).toBe('none');
    if (width === 1440) expect((await next.boundingBox())!.width).toBeGreaterThan((await lead.boundingBox())!.width);
    await page.screenshot({ path: info.outputPath(`pages-lead-${width}.png`), animations: 'disabled' });

    // On a phone the Pages drawer may already be open after switching areas.
    const openSidebar = page.getByRole('button', { name: 'Open sidebar', exact: true });
    if (width === 390 && await openSidebar.isVisible()) await openSidebar.click();
    await page.locator('.spaces-side').getByRole('button', { name: 'New page', exact: true }).click();
    const dialog = page.locator('.spaces-modal');
    const toggle = dialog.getByRole('switch', { name: 'Keep up to date from threads' });
    await expect(toggle).toBeVisible();
    // The dialog grows to its size as it opens: measured once a field has its own height.
    await expect.poll(async () => (await dialog.getByLabel('Name', { exact: true }).boundingBox())!.height).toBe(width === 390 ? 44 : 36);
    // The switch starts where the fields do, its words beside it.
    const knob = (await toggle.boundingBox())!;
    const field = (await dialog.getByLabel('Name', { exact: true }).boundingBox())!;
    const text = (await dialog.getByText('Keep up to date from threads', { exact: true }).boundingBox())!;
    expect(Math.abs(knob.x - field.x)).toBeLessThanOrEqual(1);
    expect(text.x).toBeGreaterThan(knob.x + knob.width);
    expect(Math.abs(text.y + text.height / 2 - knob.y - knob.height / 2)).toBeLessThan(3);
    const on = await toggle.getAttribute('aria-checked');
    await dialog.getByText('Keep up to date from threads', { exact: true }).click();
    await expect(toggle).toHaveAttribute('aria-checked', on === 'true' ? 'false' : 'true');
    await expect(dialog.getByLabel('Name', { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath(`pages-create-${width}.png`), animations: 'disabled' });
    await context.close();
  });
}
