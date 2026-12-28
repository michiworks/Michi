import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';

/**
 * On the desktop every label in the conversation list starts on one spine,
 * 12px into the sidebar: a workspace's name, its threads, "Show more", and in
 * Recent the day labels and the titles under them. A branch steps 14px
 * further per level. A row's fill starts 4px in and ends 10px before the
 * sidebar's right side. With no folder glyph a folded workspace keeps its ›,
 * and with no gutter a pin star stands at the title line's end and gives way
 * to the hover ⋯ (owner 2026-12-23). The phone drawer's rows are the same, but
 * for a finger's height, and it lists no branches.
 */
async function boot(page: Page) {
  await installMockApi(page);
  await page.addInitScript(() => {
    if (sessionStorage.getItem('spine-seeded')) return;
    sessionStorage.setItem('spine-seeded', '1');
    const now = Date.now();
    const chat = (nodeId: string, projectId: string, title: string) => ({
      nodeId, kind: 'chat', chatId: null, projectId, title, status: 'idle', followUps: [],
      messages: [{ id: `${nodeId}-m`, role: 'user', text: title, toolCalls: [], createdAt: now }],
    });
    const tree = (id: string, name: string, pinned = false) =>
      ({ id: `t-${id}`, rootNodeId: id, name, createdAt: now, lastActiveAt: now, ...(pinned ? { pinnedAt: now } : {}) });
    const nodes = Object.fromEntries([
      chat('plain', 'ws-a', 'Plain thread'), chat('pinned', 'ws-a', 'Pinned thread'),
      chat('parent', 'ws-a', 'Parent thread'), chat('branch', 'ws-a', 'First branch'), chat('grand', 'ws-a', 'Branch of a branch'),
      chat('other', 'ws-b', 'Folded away'),
    ].map(node => [node.nodeId, node]));
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({
      version: 6, activeProjectId: 'ws-a', nodes,
      projects: [
        { id: 'ws-a', name: 'Open workspace', chatIds: ['plain', 'pinned', 'parent', 'branch', 'grand'],
          edges: [{ source: 'parent', target: 'branch', kind: 'branch' }, { source: 'branch', target: 'grand', kind: 'branch' }],
          trees: [tree('plain', 'Plain thread'), tree('pinned', 'Pinned thread', true), tree('parent', 'Parent thread')],
          activeTreeId: 't-plain', artifacts: [], createdAt: now },
        { id: 'ws-b', name: 'Folded workspace', chatIds: ['other'], edges: [],
          trees: [tree('other', 'Folded away')], activeTreeId: 't-other', artifacts: [], createdAt: now },
      ],
    }));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({
      sidebarView: 'structure', sidebarCollapsed: false, onboardingCompletedAt: 1,
      sidebarExpanded: { workspaces: { 'ws-a': true, 'ws-b': false }, threads: { 't-parent': true }, branches: { branch: true } },
    }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({}));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({}));
  });
  await page.goto('/');
}

/** Where each named label's first letter starts and where its row's box starts and ends, from the sidebar's own sides. */
function spine(page: Page, labels: string[]) {
  return page.evaluate((labels) => {
    const side = document.querySelector('aside.terminal-sidebar:not([data-parked])')!;
    const box = side.getBoundingClientRect();
    return Object.fromEntries(labels.map((label) => {
      const walker = document.createTreeWalker(side, NodeFilter.SHOW_TEXT);
      let found: Text | null = null;
      while (!found && walker.nextNode()) {
        const text = walker.currentNode as Text;
        if (text.data.trim() === label && text.parentElement!.getClientRects().length) found = text;
      }
      if (!found) return [label, null];
      const range = document.createRange();
      range.setStart(found, found.data.indexOf(label));
      range.setEnd(found, found.data.indexOf(label) + 1);
      const row = found.parentElement!.closest('.t-row-hover')?.getBoundingClientRect();
      return [label, {
        text: Math.round(range.getBoundingClientRect().left - box.left),
        row: row ? [Math.round(row.left - box.left), Math.round(box.right - row.right)] : null,
      }];
    }));
  }, labels);
}

test('every label of the desktop list starts on one spine, a branch 14px further per level, and a row fills from 4px in', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await boot(page);
  const side = page.locator('.terminal-sidebar');
  await expect(side.getByText('Branch of a branch', { exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(900, 500);

  const row = { row: [4, 10] };
  expect(await spine(page, ['Open workspace', 'Plain thread', 'Pinned thread', 'Parent thread', 'First branch', 'Branch of a branch', 'Folded workspace'])).toEqual({
    'Open workspace': { text: 12, ...row },
    'Plain thread': { text: 12, ...row },
    'Pinned thread': { text: 12, ...row },
    'Parent thread': { text: 12, ...row },
    'First branch': { text: 26, ...row },
    'Branch of a branch': { text: 40, ...row },
    'Folded workspace': { text: 12, ...row },
  });

  // No folder glyph: the name is the quieter of the two, and a folded workspace keeps its › while an open one's waits for the pointer.
  await expect(side.getByTestId('workspace-folder-icon')).toHaveCount(0);
  const head = (id: string) => page.getByTestId(`workspace-row-${id}`).locator('.ws-head');
  await expect(head('ws-a')).toHaveCSS('font-size', '13px');
  await expect(head('ws-a').locator('.ws-hover-chevron')).toHaveCSS('opacity', '0');
  await expect(head('ws-b').locator('.ws-hover-chevron')).toHaveCSS('opacity', '1');
  const [name, title] = await Promise.all([head('ws-a'), side.locator('[data-sidebar-row="plain"]')]
    .map(el => el.evaluate(node => getComputedStyle(node).color)));
  expect(name).not.toBe(title);

  // No gutter: the pin star stands after the title, at the row's end, and gives way to the ⋯ the pointer brings.
  const pinned = side.locator('[data-sidebar-row="pinned"]');
  const star = pinned.locator('svg[aria-label="Pinned"]');
  const at = await pinned.evaluate((el) => {
    const mark = el.querySelector('svg[aria-label="Pinned"]')!.getBoundingClientRect();
    const text = el.querySelector('.sb-row-title')!.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return { afterTitle: mark.left >= text.right, fromEnd: Math.round(box.right - mark.right), kebab: getComputedStyle(el.querySelector('.row-kebab')!).opacity };
  });
  expect(at).toEqual({ afterTitle: true, fromEnd: 10, kebab: '0' });
  await expect(star).toBeVisible();
  await pinned.hover();
  await expect(star).toBeHidden();
  await expect(pinned.locator('.row-kebab')).toHaveCSS('opacity', '1');
  await page.mouse.move(900, 500);
  await expect(star).toBeVisible();

  // Recent: the day label and the titles under it share the spine too.
  await side.getByText('Recent', { exact: true }).click();
  await expect(side.getByText('Today', { exact: true })).toBeVisible();
  expect(await spine(page, ['Today', 'Plain thread', 'Pinned thread', 'First branch'])).toEqual({
    Today: { text: 12, row: null },
    'Plain thread': { text: 12, ...row },
    'Pinned thread': { text: 12, ...row },
    'First branch': { text: 26, ...row },
  });
});

test('the phone drawer\'s rows start and fill where the desktop\'s do, with the pin star after the title', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await boot(page);
  await page.getByRole('button', { name: 'Open sidebar', exact: true }).click();
  const side = page.locator('aside.terminal-sidebar:not([data-parked])');
  await expect(side.getByText('Pinned thread', { exact: true })).toBeVisible();
  await expect.poll(async () => (await side.boundingBox())?.x).toBe(0);
  await page.evaluate(() => document.fonts.ready);

  // Where each label starts, and where its row's fill does.
  const starts = async (labels: string[]) => Object.fromEntries(Object.entries(await spine(page, labels))
    .map(([label, where]) => [label, [where?.text, where?.row?.[0]]]));
  expect(await starts(['Workspaces', 'Open workspace', 'Plain thread', 'Pinned thread'])).toEqual({
    Workspaces: [12, undefined],
    'Open workspace': [12, 4],
    'Plain thread': [12, 4],
    'Pinned thread': [12, 4],
  });
  const pinned = side.locator('[data-sidebar-row="pinned"]');
  expect(await pinned.evaluate((el) => {
    const mark = el.querySelector('svg[aria-label="Pinned"]')!.getBoundingClientRect();
    return mark.left >= el.querySelector('.sb-row-title')!.getBoundingClientRect().right;
  })).toBe(true);
  expect((await pinned.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await context.close();
});
