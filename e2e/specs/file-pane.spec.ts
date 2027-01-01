import { expect, test, type Page } from '@playwright/test';
import { bootWithFiles } from '../fixtures/filePaneFixtures';

/**
 * The File pane (design B, owner 2027-01-01): its caption is its only bar, a
 * file changed on disk is read again under the reader without moving what they
 * read, and a comment being written holds it. Hermetic, as file-pane-hold.spec.ts.
 */

const CODE = Array.from({ length: 2400 }, (_, index) => (index % 7 === 0
  ? `  const value${index} = compute(${index}); // a long remark that runs well past the side of a pane, so that this line takes two rows or three when lines wrap`
  : `  const value${index} = ${index};`)).join('\n') + '\n';
const WRAPPED = { diffWrap: true };

/** Where a source line starts under the top of the view. */
const lineTop = (page: Page, text: string) => page.evaluate((words) => {
  const scroller = document.querySelector('[data-file-body]')!;
  const line = [...scroller.querySelectorAll('.file-line')].find((candidate) => candidate.textContent!.startsWith(words))!;
  return line.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
}, text);

test('the caption is the only bar: it names the file and its folder, and its ⋯ acts on the file', async ({ page }) => {
  const { pane, body, open } = await bootWithFiles(page, { 'src/server/values.ts': { content: CODE }, 'docs/plan.md': { content: '# Plan\n\n## Goal\n\nShip it.\n\n## Risks\n\nNone.' } });
  await open('src/server/values.ts');
  await expect(body.locator('.michi-code-token').first()).toBeVisible();
  const caption = page.locator('.pane-caption').filter({ hasText: 'values.ts' });
  await expect(caption).toContainText('src/server');
  // Nothing between the caption and the text, and nothing under it.
  const [paneBox, bodyBox] = [await pane.boundingBox(), await body.boundingBox()];
  expect(bodyBox).toEqual(paneBox);

  await caption.hover();
  await caption.getByRole('button', { name: 'Actions for values.ts' }).click();
  await expect(page.locator('.michi-menu-foot')).toContainText('src/server');
  await expect(page.locator('.michi-menu-foot')).toContainText('2,401 lines');
  await page.getByRole('menuitem', { name: 'Wrap lines' }).click();
  await expect(body.locator('.file-source')).toHaveAttribute('data-wrap', 'on');

  // Find opens with the keyboard in it, and finds across the pieces the colours split a line into.
  await caption.hover();
  await caption.getByRole('button', { name: 'Actions for values.ts' }).click();
  await page.getByRole('menuitem', { name: 'Find' }).click();
  await expect(pane.getByPlaceholder(/find/i)).toBeFocused();
  await page.keyboard.type('value21 = compute(');
  await expect(pane.getByText('1 / 1')).toBeVisible();
  await page.keyboard.press('Escape');

  // Markdown has Source beside its name, and no wrapping of its own.
  await open('docs/plan.md');
  const markdown = page.locator('.pane-caption').filter({ hasText: 'plan.md' });
  await markdown.getByRole('button', { name: 'Source' }).click();
  await expect(body.last().locator('.file-line').first()).toHaveText('# Plan');
  await expect(markdown.getByRole('button', { name: 'Source' })).toHaveAttribute('aria-pressed', 'true');
});

test('selected source is the file, line for line', async ({ page }) => {
  const content = 'const a = 1;\n\n\tif (a) {\n\t\treturn "x  y";\n\t}\nend\n';
  const { body, open } = await bootWithFiles(page, { 'a.ts': { content } }, { prefs: WRAPPED });
  await open('a.ts');
  await expect(body.locator('.michi-code-token').first()).toBeVisible();
  const selected = await body.locator('.file-source').evaluate((pre) => {
    const range = document.createRange();
    range.selectNodeContents(pre);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return selection.toString();
  });
  expect(selected.trimEnd()).toBe(content.trimEnd());
});

test('a link to a line puts it mid-view in a long file whose lines wrap', async ({ page }) => {
  const { body, open } = await bootWithFiles(page, { 'src/values.ts': { content: CODE }, 'src/values.ts:1801': { content: '' } }, {
    prefs: WRAPPED,
    hold: (path, route) => { if (!path.endsWith(':1801')) return false; void route.fulfill({ status: 404, body: '' }); return true; },
  });
  await open('src/values.ts:1801');
  const line = body.locator('.file-line[data-target]');
  await expect(line).toHaveAttribute('data-line', '1801');
  await page.waitForTimeout(400);
  const [lineBox, bodyBox] = [(await line.boundingBox())!, (await body.boundingBox())!];
  expect(Math.abs(lineBox.y + lineBox.height / 2 - (bodyBox.y + bodyBox.height / 2))).toBeLessThan(24);
});

test('a file changed on disk is read again with what is being read held still, and what changed tinted', async ({ page }) => {
  const { body, open, onDisk, reads } = await bootWithFiles(page, { 'src/values.ts': { content: CODE } }, { prefs: WRAPPED });
  await open('src/values.ts');
  await expect(body.locator('.michi-code-token').first()).toBeVisible();
  await body.evaluate((el) => { el.scrollTop = 30000; });
  await page.waitForTimeout(300);
  const reading = await body.evaluate((el) => {
    const edge = el.getBoundingClientRect().top;
    return [...el.querySelectorAll('.file-line')].find((line) => line.getBoundingClientRect().bottom > edge + 40)!.textContent!.slice(0, 24);
  });
  const before = await lineTop(page, reading);
  // Every frame from here: where that line is, and which lines are tinted.
  await page.evaluate((words) => {
    const w = window as unknown as { __tops: number[]; __tinted: Set<string>; __stop: boolean };
    w.__tops = [];
    w.__tinted = new Set();
    w.__stop = false;
    const tick = () => {
      const scroller = document.querySelector('[data-file-body]')!;
      const line = [...scroller.querySelectorAll('.file-line')].find((candidate) => candidate.textContent!.startsWith(words))!;
      w.__tops.push(line.getBoundingClientRect().top - scroller.getBoundingClientRect().top);
      for (const animation of document.getAnimations()) {
        const target = (animation.effect as KeyframeEffect | null)?.target;
        if (target?.classList.contains('file-line')) w.__tinted.add(target.textContent!.trim());
      }
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, reading);
  const at = CODE.split('\n').findIndex((line) => line.startsWith(reading));
  const next = CODE.split('\n');
  next.splice(at + 3, 1, '  const changedHere = true;');
  next.splice(10, 0, ...Array.from({ length: 40 }, (_, index) => `// new ${index}`));
  await onDisk('src/values.ts', { content: next.join('\n') });
  await expect(page.locator('.pane-caption .file-notice')).toHaveText('Updated');
  await expect(body).toContainText('changedHere');
  await page.waitForTimeout(500);
  const { tops, tinted } = await page.evaluate(() => {
    const w = window as unknown as { __tops: number[]; __tinted: Set<string>; __stop: boolean };
    w.__stop = true;
    return { tops: w.__tops, tinted: [...w.__tinted] };
  });
  expect(tinted).toEqual(['const changedHere = true;']);
  expect(Math.max(...tops.map((top) => Math.abs(top - before)))).toBeLessThan(2);
  expect(reads).toHaveLength(2);
  await expect(page.locator('.pane-caption .file-notice')).toHaveCount(0, { timeout: 5_000 });
});

test('a file opened by its absolute path is watched too', async ({ page }) => {
  const path = '/Users/me/project/notes.md';
  const { body, open, onDisk } = await bootWithFiles(page, { [path]: { content: '# First' } });
  await open(path);
  await expect(body).toContainText('First');
  await onDisk(path, { content: '# Second' });
  await expect(body).toContainText('Second');
});

test('a comment being written holds the file until it is sent or asked for', async ({ page }) => {
  const text = (word: string) => `# Plan\n\n${word} paragraph of the plan.\n`;
  const { body, open, onDisk, reads } = await bootWithFiles(page, { 'plan.md': { content: text('First') } });
  await open('plan.md');
  await body.getByText('First paragraph').selectText();
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await page.keyboard.type('Shorter?');
  await onDisk('plan.md', { content: text('Second') });
  const waiting = page.getByRole('button', { name: 'Updated · Reload' });
  await expect(waiting).toBeVisible();
  await expect(body).toContainText('First paragraph');
  expect(reads).toHaveLength(1);
  await page.keyboard.press('Enter');
  await expect(body).toContainText('Second paragraph');
  await expect(waiting).toHaveCount(0);

  // A draft put aside holds it too; the press shows the new text and keeps the draft.
  await body.getByText('Second paragraph').selectText();
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await page.keyboard.type('Why?');
  await onDisk('plan.md', { content: text('Third') });
  await waiting.click();
  await expect(body).toContainText('Third paragraph');
});

test('a deleted file stays, struck through; one that is not there says so and comes back', async ({ page }) => {
  const files: Record<string, { content: string }> = { 'docs/plan.md': { content: '# Plan\n\nShip it.' } };
  const { body, open, onDisk } = await bootWithFiles(page, files);
  await open('docs/plan.md');
  await expect(body).toContainText('Ship it.');
  await onDisk('docs/plan.md', null);
  const caption = page.locator('.pane-caption').filter({ hasText: 'plan.md' });
  await expect(caption.getByText('Deleted')).toBeVisible();
  await expect(caption.locator('.pane-caption__title')).toHaveCSS('text-decoration-line', 'line-through');
  await expect(body).toContainText('Ship it.');

  await caption.hover();
  await caption.getByRole('button', { name: 'Actions for plan.md' }).click();
  await page.getByRole('menuitem', { name: 'Reload' }).click();
  await expect(body.getByRole('alert')).toContainText('Couldn’t find plan.md');
  await onDisk('docs/plan.md', { content: '# Plan\n\nBack again.' });
  await expect(body).toContainText('Back again.');
});

test('an HTML file read again stays where it was scrolled', async ({ page }) => {
  const html = (word: string) => `<body style="margin:0"><h1>${word}</h1><div style="height:3000px"></div><p>${word} end</p></body>`;
  const { body, open, onDisk } = await bootWithFiles(page, { 'report.html': { content: html('One') } });
  await open('report.html');
  await expect(body.frameLocator('iframe').getByRole('heading', { name: 'One' })).toBeVisible();
  await body.hover();
  await page.mouse.wheel(0, 900);
  await page.waitForTimeout(300);
  await onDisk('report.html', { content: html('Two') });
  // The new version takes the old one's place once it is painted where that one was.
  await expect(body.locator('iframe:not([data-next])')).toHaveAttribute('data-doc', '1');
  await expect(body.locator('iframe')).toHaveCount(1);
  await expect(body.frameLocator('iframe').getByText('Two end')).toBeAttached();
  expect(await body.frameLocator('iframe').locator('body').evaluate(() => window.scrollY)).toBe(900);
});

test('a Markdown file lists its contents, and goes to a heading', async ({ page }) => {
  const sections = Array.from({ length: 12 }, (_, index) => `## Section ${index + 1}\n\n${'Text of the section. '.repeat(60)}\n`).join('\n');
  const { body, open } = await bootWithFiles(page, { 'guide.md': { content: `# Guide\n\n${sections}` } });
  await open('guide.md');
  const contents = page.getByRole('navigation', { name: 'Contents' });
  await expect(contents.getByRole('button')).toHaveCount(12);
  await contents.hover();
  await contents.getByRole('button', { name: 'Section 9' }).click();
  await expect(body.getByRole('heading', { name: 'Section 9' })).toBeInViewport();
  await expect(contents.getByRole('button', { name: 'Section 9' })).toHaveAttribute('aria-current', 'location');
});
