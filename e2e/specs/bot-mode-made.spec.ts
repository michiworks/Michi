import { expect, test, type Page } from '@playwright/test';
import { bootBots, BOTS_WORKSPACE, createBotsMock, openBots, type BotsMock, openFromArtifacts } from '../fixtures/botsFixtures';

/**
 * Comments on a page a Bot made (docs/features/bots.md, E1–E6): what is
 * written at a place goes to the Bot by itself, the place then carries `1/3`,
 * and its versions are tried on the page and picked, without the page going
 * blank or losing its place.
 */

const filler = Array.from({ length: 30 }, (_, i) => `<p>Line ${i + 1} of the page.</p>`).join('');
const HOME = `<!doctype html><html><head><style>body{margin:0;padding:40px;background:#f4ecdc;color:#1d2a20;font-family:Georgia,serif}h1{font-size:44px;font-weight:400;max-width:520px;margin:260px 0 24px}</style></head><body><h1 id="title">Tea, reimagined for the modern ritual</h1><p>Kettle knows your tea.</p>${filler}</body></html>`;
const VERSIONS = ['A tea timer that rings once', 'Times your tea, then rings', 'Water and time for forty teas'];
const BEFORE = 'Tea, reimagined for the modern ritual';
const COMMENT = 'Too clever. Say what it does, in six words or fewer.';

const viewer = (page: Page) => page.locator('[data-saved-page]');
const title = (page: Page) => page.frameLocator('[data-saved-page] iframe:not([data-next])').locator('#title');
const scrolled = (page: Page) => title(page).evaluate(() => window.scrollY);
const works = (mock: BotsMock, page: Page) => mock.pushChanged(page, { change: 'work', botId: 'travel', workspaceId: BOTS_WORKSPACE, at: Date.now() });

const made = () => createBotsMock({ made: [{ id: 'pg-home', botId: 'travel', title: 'Kettle home', path: 'home.html', text: HOME }] });

async function openMade(page: Page, mock: BotsMock) {
  await bootBots(page, mock);
  await openBots(page);
  await openFromArtifacts(page, 'Kettle home');
  await expect(title(page)).toHaveText(BEFORE);
}

async function comment(page: Page) {
  await viewer(page).getByRole('button', { name: 'Pin', exact: true }).click();
  await title(page).click();
  const draft = page.getByRole('dialog', { name: 'Pin a note' });
  const field = draft.getByRole('textbox', { name: 'Note' });
  await expect(field).toHaveAttribute('placeholder', 'Tell Travel what to change');
  await field.fill(COMMENT);
  await draft.getByRole('button', { name: 'Send' }).click();
  await expect(draft).toBeHidden();
}

test('a comment goes to the Bot, its place takes 1/3, and versions are tried and picked in place', async ({ page }) => {
  const mock = made();
  await openMade(page, mock);
  await title(page).evaluate(() => window.scrollTo(0, 180));
  await comment(page);
  await expect.poll(() => mock.sent('comment').map((request) => request.path)).toEqual(['/bots/made/pg-home/comments']);
  await expect(viewer(page).locator('.pv-pin')).toHaveAccessibleName(`1 note on “${BEFORE}”, Travel: Working`);

  mock.answerComment('pg-home', BEFORE, VERSIONS);
  // No picture in between shows the page blank or at its top.
  await page.evaluate(() => {
    const seen: boolean[] = [];
    (window as unknown as { __covered: boolean[] }).__covered = seen;
    const look = () => { seen.push(!!document.querySelector('[data-saved-page] iframe:not([data-next])')); requestAnimationFrame(look); };
    look();
  });
  await works(mock, page);
  const mark = viewer(page).locator('.pv-pin');
  await expect(mark).toHaveText('1/3');
  await expect(title(page)).toHaveText(VERSIONS[0]);
  expect(await scrolled(page)).toBe(180);

  await mark.click();
  const versions = page.getByRole('dialog', { name: `Versions of “${BEFORE}”` });
  await expect(versions).toContainText(COMMENT);
  await versions.getByRole('radio', { name: VERSIONS[2] }).hover();
  await expect(title(page)).toHaveText(VERSIONS[2]);
  expect(await scrolled(page)).toBe(180);
  await versions.locator('.pv-bubble__where').hover();
  await expect(title(page)).toHaveText(VERSIONS[0]);
  expect(mock.sent('pick')).toHaveLength(0);

  await versions.getByRole('radio', { name: VERSIONS[1] }).click();
  await expect(mark).toHaveText('2/3');
  await expect.poll(() => mock.files.get('home.html')!.text).toContain(VERSIONS[1]);

  // The arrows try, Enter picks: back to how it was, to the letter.
  await page.keyboard.press('ArrowDown');
  await expect(title(page)).toHaveText(VERSIONS[2]);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(mark).toHaveText('Before');
  await expect.poll(() => mock.files.get('home.html')!.text).toBe(HOME);
  await page.keyboard.press('Escape');
  await expect(versions).toBeHidden();
  await expect(mark).toBeFocused();
  await expect(title(page)).toHaveText(BEFORE);
  expect(await scrolled(page)).toBe(180);
  expect(await page.evaluate(() => (window as unknown as { __covered: boolean[] }).__covered.every(Boolean))).toBe(true);
});

test('one that did not go out is kept, and goes out again from its place', async ({ page }) => {
  const mock = made();
  mock.refusals.push('Travel could not be reached.');
  await openMade(page, mock);
  await comment(page);
  const thread = page.getByRole('dialog', { name: `Notes on “${BEFORE}”` });
  await expect(thread.getByRole('alert')).toHaveText('Travel could not be reached.');
  await expect(thread).toContainText(COMMENT);
  await thread.getByRole('button', { name: 'Send again' }).click();
  await expect(viewer(page).locator('.pv-pin')).toHaveAccessibleName(/Travel: Working/);
  expect(mock.sent('comment')).toHaveLength(2);
});

test('a Markdown page keeps its place while versions are tried and picked', async ({ page }) => {
  const line = 'Kettle ships soon, for people who forget their tea.';
  const text = `# Brief\n\n${'Before it.\n\n'.repeat(30)}${line}\n\n${'After it.\n\n'.repeat(30)}`;
  const mock = createBotsMock({ made: [{ id: 'pg-brief', botId: 'travel', title: 'Kettle brief', path: 'brief.md', text }] });
  mock.pages.pages.get('pg-brief')!.blocks.push({ id: 'n1', rev: 1, type: 'markdown', text: 'When?', anchor: { kind: 'text', exact: 'soon', prefix: 'Kettle ships ', suffix: ', for people' } } as never);
  mock.answerComment('pg-brief', 'soon', ['on **March 3**', 'this spring']);
  await bootBots(page, mock);
  await openBots(page);
  await openFromArtifacts(page, 'Kettle brief');
  const doc = viewer(page).locator('.pv-doc');
  await expect(doc).toContainText('Kettle ships on March 3');
  await doc.evaluate((element) => { element.scrollTop = 700; });
  const mark = viewer(page).locator('.pv-pin');
  await expect(mark).toHaveText('1/2');
  await mark.click();
  const top = () => doc.evaluate((element) => element.scrollTop);
  const versions = page.getByRole('dialog', { name: 'Versions of “soon”' });
  await versions.getByRole('radio', { name: 'this spring' }).hover();
  await expect(doc).toContainText('Kettle ships this spring');
  expect(await top()).toBe(700);
  await versions.getByRole('radio', { name: 'this spring' }).click();
  await expect(mark).toHaveText('2/2');
  await expect.poll(() => mock.files.get('brief.md')!.text).toContain('this spring');
  expect(await top()).toBe(700);
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('the versions rise in a bottom sheet, and a tap picks', async ({ page }) => {
    const mock = made();
    await openMade(page, mock);
    await comment(page);
    await expect.poll(() => mock.sent('comment')).toHaveLength(1);
    mock.answerComment('pg-home', BEFORE, VERSIONS);
    await works(mock, page);
    const mark = viewer(page).locator('.pv-pin');
    await expect(mark).toHaveText('1/3');
    await mark.tap();
    const versions = page.getByRole('dialog', { name: `Versions of “${BEFORE}”` });
    await expect(versions).toHaveClass(/ui-sheet/);
    await versions.getByRole('radio', { name: VERSIONS[1] }).tap();
    await expect(title(page)).toHaveText(VERSIONS[1]);
    await expect(mark).toHaveText('2/3');
    await versions.getByRole('radio', { name: 'Before' }).tap();
    await expect(mark).toHaveText('Before');
    await expect.poll(() => mock.files.get('home.html')!.text).toBe(HOME);
  });
});
