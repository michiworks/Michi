import { expect, test, type Locator, type Page } from '@playwright/test';
import type { MichiDbFilter, PageDatabase, PageDto } from 'michi-shared';
import { installMockApi } from '../fixtures/mockApi';
import { createPagesMockController } from '../fixtures/pagesFixtures';
import { openArea } from '../fixtures/shell';

// A database table on a page: everything starts on one line, nothing covers anything, long text stays in its
// column, and a column's edge is dragged for its width.

const LONG = 'The comparison script records a scene it never measured as missing and still exits with success, so a slow scene reads as a passed one. '.repeat(3);
const VERDICTS = [{ value: 'Adopt', color: 'green' as const }, { value: 'Consider', color: 'amber' as const }];

async function openTable(page: Page, filters: MichiDbFilter[] = [{ column: 'verdict', op: 'is', value: 'Consider' }]) {
  const mock = createPagesMockController();
  mock.databases.set('db', {
    id: 'db', workspaceId: 'e2e-ws', title: 'Practices', revision: 1, updatedAt: 1,
    columns: [
      { id: 'name', name: 'Practice', type: 'text' },
      { id: 'verdict', name: 'Verdict', type: 'select', options: VERDICTS },
      { id: 'why', name: 'Why', type: 'text' },
      { id: 'due', name: 'Due', type: 'date' },
    ],
    views: [{ id: 'table', name: 'Table', type: 'table', position: 0, config: { filters, match: 'all', sorts: [] } }],
    rows: ['Reject missing measurements', 'Check findings twice', 'Reuse one sample'].map((name, i) => ({
      id: `r${i}`, position: i, updatedAt: 1, rev: 1, edited: {}, bodyEditedAt: null,
      values: { name, verdict: i === 2 ? 'Adopt' : 'Consider', why: i ? 'Short' : LONG, due: { start: '2026-11-02' } },
    })),
  } as PageDatabase);
  mock.pages.set('page-db', {
    id: 'page-db', workspaceId: 'e2e-ws', parentId: null, position: 0, title: 'Notes', color: null, updatedAt: 1, updatedBy: 'user',
    pendingProposals: 0, helperNodeId: null, revision: 1, viewVersion: 1,
    blocks: [{ id: 'b1', rev: 1, type: 'markdown', text: 'What to borrow.' }, { id: 'b2', rev: 1, type: 'database-ref', databaseId: 'db', viewId: 'table' }],
  } as PageDto);
  await installMockApi(page, { custom: mock.handle, workspaces: [{
    workspace: { id: 'e2e-ws', name: 'Table E2E', created_at: 1, active_tree_id: 'tree' },
    trees: [{ id: 'tree', workspace_id: 'e2e-ws', root_node_id: 'node', name: 'Chat', created_at: 1 }],
    nodes: [{ id: 'node', workspace_id: 'e2e-ws', tree_id: 'tree', kind: 'chat', title: 'Chat', status: 'idle', created_at: 1 }],
    messages: [], edges: [], contexts: [], artifacts: [],
  }] });
  await page.goto('/');
  await openArea(page, 'spaces');
  const side = page.locator('.spaces-side');
  const row = side.getByRole('button', { name: 'Notes', exact: true });
  await side.getByRole('button', { name: 'Expand Table E2E', exact: true }).click();
  await row.click();
  const db = page.locator('[data-native-database][data-database-id="db"]');
  await expect(db.getByText('Check findings twice')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return { db, mock };
}

const box = async (target: Locator) => (await target.boundingBox())!;
/** Where a target's own text starts, past any padding. */
const textLeft = (target: Locator) => target.evaluate((el) => {
  const range = document.createRange();
  range.selectNodeContents(el);
  return range.getBoundingClientRect().left;
});

test('the title, the filters, the header and the first column start on one line, on the page’s own ground', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { db } = await openTable(page);
  const left = (await box(db)).x;
  const starts = {
    title: await textLeft(db.getByRole('heading', { name: 'Practices' })),
    filter: (await box(db.locator('.michi-db-filter'))).x,
    header: await textLeft(db.getByRole('button', { name: 'Practice', exact: true })),
    cell: await textLeft(db.locator('.michi-db-text', { hasText: 'Check findings twice' })),
  };
  for (const [name, x] of Object.entries(starts)) expect(Math.abs(x - left), `${name} starts at ${x}, the database at ${left}`).toBeLessThan(1.5);
  // Its checkbox hangs in the margin beside it and shows with its row.
  const row = db.locator('tbody tr', { hasText: 'Check findings twice' });
  const check = row.locator('.michi-db-check-hit').first();
  expect((await box(check)).x).toBeLessThan(left);
  await page.mouse.move(2, 2);
  await expect(check).toHaveCSS('opacity', '0');
  await row.hover();
  await expect(check).toHaveCSS('opacity', '1');
  for (const part of ['.michi-db__tools', '.michi-db-th', '.michi-db-filters']) await expect(db.locator(part).nth(0)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(db.locator('.michi-db__heading')).toHaveText('Practices2 / 3');
});

test('long text takes two lines of its own column and leaves the others in view', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { db } = await openTable(page);
  const text = db.locator('.michi-db-text', { hasText: 'The comparison script' });
  expect((await box(text)).height).toBeLessThanOrEqual(41);
  const edge = await box(db);
  const due = await box(db.getByRole('button', { name: 'Due', exact: true }));
  expect(due.x + due.width).toBeLessThanOrEqual(edge.x + edge.width + 1);

  await db.getByRole('button', { name: 'Why', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'All' }).click();
  await expect.poll(async () => (await box(text)).height).toBeGreaterThan(60);
});

test('dragging a column’s edge follows the pointer and saves its width', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { db, mock } = await openTable(page);
  const head = db.locator('th[data-column="name"]');
  const from = await box(head);
  await page.mouse.move(from.x + from.width, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width + 70, from.y + from.height / 2, { steps: 5 });
  await expect.poll(async () => Math.round((await box(head)).width)).toBe(Math.round(from.width) + 70);
  await page.mouse.up();
  await expect.poll(() => mock.databases.get('db')!.columns.find((c) => c.id === 'name')!.width).toBe(Math.round(from.width) + 70);
  expect(Math.round((await box(head)).width)).toBe(Math.round(from.width) + 70);
});

test('a filter is made from the keyboard: its menu and its editor take focus', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { db, mock } = await openTable(page);
  await db.getByRole('button', { name: 'Add filter' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Practice' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('textbox', { name: 'Value' })).toBeFocused();
  await page.keyboard.type('twice');
  await page.keyboard.press('Enter');
  const pill = db.getByRole('button', { name: 'Practice contains twice', exact: true });
  await expect(pill).toBeFocused();
  await expect(db.locator('tbody tr')).toHaveCount(1);
  expect(mock.databases.get('db')!.views[0].config.filters).toHaveLength(2);
});

test('an option is picked from the keyboard, and focus is back on its cell', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { db, mock } = await openTable(page, []);
  const cell = db.locator('tbody tr', { hasText: 'Reuse one sample' }).locator('[data-cell]').nth(1);
  await expect(cell).toHaveText('Adopt');
  await cell.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('textbox', { name: 'Find an option for Verdict' })).toBeFocused();
  await page.keyboard.type('Cons');
  await page.keyboard.press('Enter');
  await expect.poll(() => mock.databases.get('db')!.rows.find((r) => r.id === 'r2')!.values.verdict).toBe('Consider');
  await expect(cell).toBeFocused();
});

test.describe('where there is little room', () => {
  const parts = ['.michi-db__heading', '.michi-db__tools', '.michi-db-filters', '.michi-db-table'];
  async function apart(db: Locator) {
    const boxes = await Promise.all(parts.map(async (part) => ({ part, ...(await box(db.locator(part).first())) })));
    for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) {
      const across = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const down = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      expect(across > 0.5 && down > 0.5, `${a.part} and ${b.part} overlap`).toBe(false);
    }
  }

  test('a narrow window keeps the title, the tools, the filters and the table apart', async ({ page }) => {
    await page.setViewportSize({ width: 860, height: 900 });
    const { db } = await openTable(page);
    await db.locator('tbody tr').first().hover();
    await expect(db.locator('.michi-db__tools')).toHaveCSS('opacity', '1');
    await apart(db);
  });

  test.describe('a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    test('shows every control, none over another', async ({ page }) => {
      const { db } = await openTable(page);
      await apart(db);
      await expect(db.locator('tbody .michi-db-check-hit').first()).toHaveCSS('opacity', '1');
      const table = await box(db.locator('.michi-db-table'));
      expect(table.x).toBeGreaterThanOrEqual((await box(db)).x - 0.5);
    });
  });
});
