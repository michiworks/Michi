import { expect, test } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';

/**
 * The blocks a reply shows and nobody answers, in the conversation's look
 * (displayBlocks.css, owner 2026-12-24): stats without a frame, a chart with
 * its legend on the title's line and its values over the bars while they fit,
 * and every other block on a ground of its own.
 */
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
const series = (label: string, values: number[]) => ({ label, points: values.map((y, i) => ({ x: DAYS[i], y })) });
const BLOCKS = [
  { type: 'stat', id: 's1', label: 'Settings', value: '214', delta: '-12' },
  { type: 'stat', id: 's2', label: 'Tests', value: '14 / 14' },
  { type: 'chart', id: 'ch', kind: 'bar', title: 'Synced per day', series: [series('Laptop', [112, 118, 109, 122, 115]), series('Devbox', [104, 107, 111, 106, 109])] },
  { type: 'keyvalue', id: 'kv', title: 'This sync', items: [{ key: 'From', value: 'Laptop' }, { key: 'To', value: 'Devbox' }] },
  { type: 'leaderboard', id: 'lb', title: 'Changed most', items: [{ name: 'Theme', value: 41 }] },
];

test('display blocks take the conversation’s look, and a chart drops its values where they no longer fit', async ({ page }) => {
  await installMockApi(page, { workspaces: [{
    workspace: { id: 'w', name: 'Sync', active_tree_id: 't', created_at: 1 }, edges: [], contexts: [],
    trees: [{ id: 't', workspace_id: 'w', root_node_id: 'n', name: 'Sync', created_at: 1, last_active_at: 1 }],
    nodes: [{ id: 'n', workspace_id: 'w', tree_id: 't', kind: 'chat', title: 'Sync', runtime_id: 'kiro', status: 'idle', created_at: 1 }],
    messages: [
      { id: 'u', node_id: 'n', role: 'user', seq: 0, content: 'How is the sync going?' },
      { id: 'a', node_id: 'n', role: 'assistant', seq: 1, content: 'Fine.', blocks: JSON.stringify([{ id: 'b', kind: 'blocks', blocks: BLOCKS, title: 'Sync', fallbackText: 'Sync' }]) },
    ],
  }] });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false, terminalPalette: 'black' })));
  await page.goto('/');
  await page.locator('.terminal-sidebar [data-sidebar-row="n"]').click();
  const block = (id: string) => page.locator(`.t-chat-blocks [data-block-id="${id}"]`);
  const box = async (id: string, selector: string) => (await block(id).locator(selector).boundingBox())!;

  await expect(page.locator('.t-cb-stats')).toHaveCSS('border-top-width', '0px');
  await expect(block('s1').locator('.t-cb-stat__value')).toHaveCSS('font-size', '20px');
  const muted = await block('s1').locator('.t-cb-stat__label').evaluate((el) => getComputedStyle(el).color);
  await expect(block('s1').locator('.t-cb-stat__delta')).toHaveCSS('color', muted);
  // The card's ground as a see-through ink (tokens.ts bubbleLiftFor).
  for (const id of ['kv', 'lb']) await expect(block(id)).toHaveCSS('background-color', 'rgba(80, 80, 80, 0.16)');
  await expect(block('kv').locator('dd').first()).toHaveCSS('font-size', '14px');

  // The legend ends the title's line, the drawing is under both, and nothing rules it but its base.
  await expect(block('ch').locator('.recharts-bar')).toHaveCount(2);
  const [title, legend, plot] = [await box('ch', '.desk-block-title'), await box('ch', '.desk-chart-legend'), await box('ch', '.desk-chart-box')];
  expect(Math.abs(title.y - legend.y)).toBeLessThanOrEqual(2);
  expect(legend.x + legend.width).toBeCloseTo(plot.x + plot.width, 0);
  expect(plot.y).toBeGreaterThan(title.y + title.height - 1);
  await expect(block('ch').locator('.recharts-cartesian-grid line')).toHaveCount(0);
  await expect(block('ch').locator('.recharts-label-list text')).toHaveText(['112', '118', '109', '122', '115', '104', '107', '111', '106', '109']);

  await page.setViewportSize({ width: 320, height: 900 });
  await expect(block('ch').locator('.recharts-label-list text')).toHaveCount(0);
  await expect(block('ch').locator('.recharts-yAxis-tick-labels text').first()).toBeVisible();
  expect(await page.locator('.t-chat-blocks').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});
