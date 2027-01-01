import { expect, test, type Page, type Route } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';
import { bootWithFiles, readAnswer } from '../fixtures/filePaneFixtures';
import { COMPOSER_EDITOR } from '../fixtures/shell';

/**
 * The File pane's waits (design-ba/g2, owner 2026-11-30): a read that lands
 * within SPINNER_DELAY_MS paints no "Loading…" frame, a slow one says so only
 * once the delay has passed, and a Reload keeps the content on screen (aria-busy)
 * until the new read lands. What happened to the file on disk fades in beside
 * its name, and stands still under reduced motion.
 *
 * Hermetic: mockApi intercepts /api/**; a slow read is a route held open.
 */

interface Frame { t: number; loading: string | null; delayedBox: boolean; content: string | null; busy: boolean; name: string | null }

/** Records the File pane every frame until `read` is called. */
async function record(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__frames = [];
    w.__stop = false;
    const t0 = performance.now();
    const tick = () => {
      const pane = document.querySelector<HTMLElement>('[data-pane-kind="file"]');
      if (pane) {
        const note = pane.querySelector<HTMLElement>('.ui-loading-note');
        const status = note?.querySelector<HTMLElement>('[role="status"]');
        const body = pane.querySelector<HTMLElement>('[data-file-body]');
        w.__frames.push({
          t: performance.now() - t0,
          loading: status ? status.textContent : null,
          delayedBox: !!note?.hasAttribute('data-delayed'),
          content: pane.querySelector<HTMLElement>('[data-file-body] .prose, [data-file-body] .file-source')?.textContent ?? null,
          busy: body?.getAttribute('aria-busy') === 'true',
          name: [...document.querySelectorAll('.pane-caption__title')].map((title) => title.textContent).find((title) => title === 'notes.md') ?? null,
        });
      }
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return async (): Promise<Frame[]> => page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__stop = true;
    return w.__frames;
  });
}


test('a read that lands at once paints no Loading frame; a Reload keeps the content, busy, until the new one lands', async ({ page }) => {
  let held: Route | null = null;
  const { pane, open, reads } = await bootWithFiles(page, { 'notes.md': { content: '# Version ONE' } }, {
    hold: (_, route) => { if (reads.length > 1) held = route; return reads.length > 1; },
  });
  const read = await record(page);
  await open('notes.md');
  await expect(pane.getByText('Version ONE')).toBeVisible({ timeout: 5_000 });
  await page.waitForTimeout(50);
  const fast = await read();
  expect(fast.length, 'frames recorded').toBeGreaterThan(0);
  expect(fast.filter((f) => f.loading), 'frames saying Loading on a fast read').toEqual([]);

  // Reload with the answer held: the old content and its name stay, the body busy, and nothing says Loading;
  // the new content replaces them in one frame.
  const readSlow = await record(page);
  const caption = page.locator('.pane-caption').filter({ hasText: 'notes.md' });
  await caption.hover();
  await caption.getByRole('button', { name: 'Actions for notes.md' }).click();
  await page.getByRole('menuitem', { name: 'Reload' }).click();
  await expect.poll(() => held !== null, { timeout: 5_000 }).not.toBeNull();
  await page.waitForTimeout(450);
  await held!.fulfill({ json: readAnswer('notes.md', { content: '# Version TWO' }) });
  await expect(pane.getByText('Version TWO')).toBeVisible({ timeout: 5_000 });
  await page.waitForTimeout(50);
  const slow = await readSlow();
  const during = slow.filter((f) => f.busy);
  expect(during.length, 'frames holding Version ONE').toBeGreaterThan(10);
  for (const f of during) {
    expect(f.content, `content at ${f.t}ms`).toContain('Version ONE');
    expect(f.name, `name at ${f.t}ms`).toBe('notes.md');
  }
  expect(slow.filter((f) => f.loading || f.delayedBox), 'Loading frames on a reload').toEqual([]);
  expect(slow.filter((f) => !f.content), 'frames with no content').toEqual([]);
  const landed = slow.findIndex((f) => f.content?.includes('Version TWO'));
  expect(landed).toBeGreaterThan(0);
  expect(slow[landed].busy, 'busy once the new content is there').toBe(false);
  expect(slow[landed - 1].content, 'the frame before').toContain('Version ONE');
});

test('the Files pane keeps the last preview, busy, while another file is read, and a fast first read paints no Loading frame', async ({ page }) => {
  const preview = (file: string) => {
    const content = `# ${file} content\n\n` + 'Text paragraph.\n\n'.repeat(100);
    return { content, path: file, basename: file, extension: 'md', size: content.length, modifiedAt: 1 };
  };
  const holds = new Map<string, Route>();
  let hold: string | null = null;
  await installMockApi(page, {
    streamEvents: [
      { event: 'artifact_saved', data: { name: 'notes', filePath: 'notes.md', size: 13, contextId: 'ctx-notes' } },
      { event: 'artifact_saved', data: { name: 'plan', filePath: 'plan.md', size: 12, contextId: 'ctx-plan' } },
      { event: 'chunk', data: { text: 'Saved both files.' } },
      { event: 'done', data: { stopReason: 'end_turn' } },
    ],
    custom: async (route: Route) => {
      const url = new URL(route.request().url());
      if (route.request().method() !== 'GET' || !/^\/artifacts\/[^/]+\/read$/.test(url.pathname.replace(/^.*\/api/, ''))) return false;
      const file = url.searchParams.get('path')!.split('/').pop()!;
      if (file === hold) { holds.set(file, route); return true; }
      await route.fulfill({ json: preview(file) });
      return true;
    },
  });
  await bootWithWorkspace(page);
  await page.locator(COMPOSER_EDITOR).first().fill('Save my files');
  await page.getByRole('button', { name: /Send \(Enter\)/ }).click();
  await expect(page.getByText('Saved both files.')).toBeVisible();
  await page.getByRole('button', { name: 'New pane', exact: true }).click();
  await page.locator('[data-pane-kind="launcher"]').getByRole('button', { name: 'Files' }).click();
  const files = page.locator('[data-pane-kind="files"]');
  const body = files.locator('[data-files-preview]');
  await expect(files.getByRole('button', { name: 'notes' })).toBeVisible();

  const sample = () => body.evaluate((el) => ({
    busy: el.getAttribute('aria-busy') === 'true',
    loading: el.querySelector('.ui-loading-note [role="status"]')?.textContent || null,
    content: el.querySelector('.prose, pre')?.textContent ?? null,
  }));
  // Frames: a loop in the page, read at the end, as the File pane's recorder does.
  await page.evaluate(() => {
    const w = window as unknown as { __pf: Array<{ t: number; busy: boolean; loading: string | null; content: string | null }>; __pstop: boolean };
    w.__pf = [];
    w.__pstop = false;
    const t0 = performance.now();
    const tick = () => {
      const el = document.querySelector<HTMLElement>('[data-files-preview]');
      if (el) w.__pf.push({ t: performance.now() - t0, busy: el.getAttribute('aria-busy') === 'true', loading: el.querySelector('.ui-loading-note [role="status"]')?.textContent || null, content: el.querySelector('.prose, pre')?.textContent ?? null });
      if (!w.__pstop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await files.getByRole('button', { name: 'notes' }).click();
  await expect(body).toContainText('notes.md content');
  const path = files.locator('.files-preview__name');
  await body.evaluate(el => { el.scrollTop = 250; });
  expect(await body.evaluate(el => el.scrollTop)).toBe(250);
  hold = 'plan.md';
  await files.getByRole('button', { name: 'plan' }).click();
  await expect.poll(() => holds.has('plan.md')).toBe(true);
  await page.waitForTimeout(450);
  expect(await sample()).toEqual({ busy: true, loading: null, content: expect.stringContaining('notes.md content') });
  await expect(files.getByRole('button', { name: 'plan' })).toHaveClass(/is-active/);
  await expect(path).toHaveText('notes');
  expect(await body.evaluate(el => el.scrollTop)).toBe(250);
  await holds.get('plan.md')!.fulfill({ json: preview('plan.md') });
  await expect(body).toContainText('plan.md content');
  await expect(path).toHaveText('plan');
  expect(await body.evaluate(el => el.scrollTop)).toBe(0);
  await page.waitForTimeout(50);
  const frames = await page.evaluate(() => {
    const w = window as unknown as { __pf: Array<{ t: number; busy: boolean; loading: string | null; content: string | null }>; __pstop: boolean };
    w.__pstop = true;
    return w.__pf;
  });
  expect(frames.filter((f) => f.loading), 'Loading frames').toEqual([]);
  const first = frames.findIndex((f) => f.content?.includes('notes.md content'));
  expect(first).toBeGreaterThanOrEqual(0);
  const landed = frames.findIndex((f) => f.content?.includes('plan.md content'));
  expect(landed).toBeGreaterThan(first);
  for (const f of frames.slice(first, landed)) expect(f.content, `content at ${f.t}ms`).toContain('notes.md content');
  expect(frames.slice(first, landed).filter((f) => f.busy).length, 'busy frames while plan.md is read').toBeGreaterThan(10);
  expect(frames[landed].busy).toBe(false);
});

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`what happened to the file fades in beside its name, and with ${reducedMotion} motion ${reducedMotion === 'reduce' ? 'stands still' : 'takes a moment'}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion });
    const { pane, open, onDisk } = await bootWithFiles(page, { 'notes.md': { content: '# Version ONE' } });
    await open('notes.md');
    await expect(pane.getByText('Version ONE')).toBeVisible();
    await page.evaluate(() => {
      const w = window as unknown as { __opacity: number[] };
      w.__opacity = [];
      const tick = () => {
        const notice = document.querySelector('.pane-caption [data-notice]');
        if (notice) w.__opacity.push(Number(getComputedStyle(notice).opacity));
        if (w.__opacity.length < 40) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await onDisk('notes.md', null);
    await expect.poll(() => page.evaluate(() => (window as unknown as { __opacity: number[] }).__opacity.length)).toBe(40);
    const opacity = await page.evaluate(() => (window as unknown as { __opacity: number[] }).__opacity);
    expect(opacity.at(-1)).toBe(1);
    // The frame it arrives in can still be the one before the cut animation ends.
    expect(opacity.slice(2).some((value) => value < 1)).toBe(reducedMotion !== 'reduce');
  });
}
