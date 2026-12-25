import { expect, test, type Locator, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { companionItem, createCompanionMock, type CompanionMockController } from '../fixtures/companionFixtures';

const runs = { runtimeId: 'mock', providerId: null, modelId: null, reasoning: null };
const assistant = {
  nodeId: 'companion-node', treeId: 'tree-companion', workspaceId: 'ws-assistant',
  settings: runs, conversation: runs, conversationFollowsGlobal: true, supportedRuntimes: ['mock'],
};
const assistantWorkspace = {
  workspace: { id: 'ws-assistant', name: 'Assistant', created_at: 1, settings: JSON.stringify({ system: 'assistant' }), active_tree_id: 'tree-companion' },
  trees: [{ id: 'tree-companion', workspace_id: 'ws-assistant', root_node_id: 'companion-node', name: 'Companion', created_at: 1, archived_at: null }],
  nodes: [{ id: 'companion-node', workspace_id: 'ws-assistant', tree_id: 'tree-companion', kind: 'chat', title: 'Companion', runtime_id: 'mock', status: 'idle', created_at: 1 }],
  messages: [{ id: 'a-1', node_id: 'companion-node', role: 'assistant', seq: 0, content: 'Hi.' }], edges: [], contexts: [], artifacts: [],
};
const conversations = [
  { id: 'n-pipeline', title: 'Fix deployment', content: 'The deployment log is ready.' },
  { id: 'n-reply', title: 'Answer review comments', content: 'The review comments are ready.' },
  { id: 'n-review', title: 'Review changes', content: 'The proposed changes are ready.' },
];
const work = {
  workspace: { id: 'ws-work', name: 'Work', created_at: 1, active_tree_id: 'tree-n-pipeline' },
  trees: conversations.map(({ id, title }, index) => ({
    id: `tree-${id}`, workspace_id: 'ws-work', root_node_id: id, name: title, created_at: index + 1, archived_at: null,
  })),
  nodes: conversations.map(({ id, title }, index) => ({
    id, workspace_id: 'ws-work', tree_id: `tree-${id}`, kind: 'chat', title, runtime_id: 'mock', status: 'idle', created_at: index + 1,
  })),
  messages: conversations.map(({ id, content }) => ({ id: `message-${id}`, node_id: id, role: 'assistant', seq: 0, content })),
  edges: [], contexts: [], artifacts: [],
};

/** Distinct Today kinds keep all three rows open; every target is a real mock conversation. */
function items() {
  const now = Date.now();
  return [
    companionItem('cmi-pipe', 'Pipeline MyService is blocked', {
      source: 'pipeline', subtype: 'pipeline_blocked', itemKey: 'pipeline:MyService', status: 'seen',
      firstSeenAt: now - 30 * 60_000, changedAt: now - 30 * 60_000,
      facts: { pipeline: 'MyService', failing: true, failingProd: true },
      target: { kind: 'node', workspaceId: 'ws-work', nodeId: 'n-pipeline' },
    }),
    companionItem('cmi-reply', 'CR-123456 needs attention', {
      status: 'seen', firstSeenAt: now - 20 * 60_000, changedAt: now - 20 * 60_000,
      facts: { cr: 'CR-123456', threadsAwaitingYou: 2, title: 'Answer the deployment review comments before the release' },
      target: { kind: 'node', workspaceId: 'ws-work', nodeId: 'n-reply' },
    }),
    companionItem('cmi-review', 'CR-654321 needs review', {
      subtype: 'cr_review_requested', status: 'seen', firstSeenAt: now - 10 * 60_000, changedAt: now - 10 * 60_000,
      facts: { cr: 'CR-654321', title: 'Review the rollout changes' },
      target: { kind: 'node', workspaceId: 'ws-work', nodeId: 'n-review' },
    }),
  ];
}

async function boot(page: Page, companion: CompanionMockController, phone = false) {
  await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await page.addInitScript(() => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1 }));
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:companion:opened', '1');
  });
  await installMockApi(page, {
    workspaces: [work, assistantWorkspace],
    custom: async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/assistant') { await route.fulfill({ json: assistant }); return true; }
      for (const workspace of [work, assistantWorkspace]) {
        const base = `/api/workspaces/${workspace.workspace.id}`;
        if (path === base) { await route.fulfill({ json: workspace }); return true; }
        if (path.startsWith(`${base}/trees/`) && path.endsWith('/messages')) {
          const treeId = path.slice(`${base}/trees/`.length, -'/messages'.length);
          const ids = new Set(workspace.nodes.filter((node) => node.tree_id === treeId).map((node) => node.id));
          await route.fulfill({ json: { messages: workspace.messages.filter((message) => ids.has(message.node_id)) } });
          return true;
        }
      }
      return companion.handle(route);
    },
  });
  await page.goto('/');
  await expect(page.locator('.home-page')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Shift+J');
  const panel = page.getByRole('complementary', { name: 'Michi', exact: true });
  const today = panel.getByRole('tabpanel', { name: 'Today' });
  await expect(today.locator('.companion-row')).toHaveCount(3);
  await expect(today.locator('.companion-row').first()).toHaveAttribute('data-item-id', 'cmi-pipe');
  await today.locator('[data-item-id="cmi-pipe"] .companion-hit').click();
  // On a phone a row shows what it offers first; Open is among it.
  if (phone) await page.getByRole('dialog').getByRole('button', { name: 'Open', exact: true }).click();
  const line = page.locator('[data-companion-today-line]');
  await expect(line).toContainText('1 of 3');
  await expect(pane(page, 'n-pipeline')).toContainText('The deployment log is ready.');
  await page.evaluate(async () => { await document.fonts.ready; });
  return { line, panel };
}

function pane(page: Page, id: string): Locator {
  return page.locator(`.terminal-dashboard .terminal-pane[data-node-id="${id}"]`);
}

async function belowTopbar(page: Page, line: Locator) {
  await expect.poll(async () => {
    const topbar = await page.locator('.terminal-topbar').boundingBox();
    const row = await line.boundingBox();
    return topbar && row ? Math.abs(row.y - topbar.y - topbar.height) : Infinity;
  }).toBeLessThanOrEqual(1);
}

test('Today opens a row below the top bar, beside the docked panel, and Next opens the next conversation', async ({ page }) => {
  const { line, panel } = await boot(page, createCompanionMock({ items: items() }));
  await belowTopbar(page, line);
  await expect(line).toHaveCSS('height', '36px');
  expect(await line.evaluate((element) => element.parentElement?.classList.contains('terminal-content-col'))).toBe(true);
  await expect.poll(async () => {
    const row = await line.boundingBox();
    const dock = await panel.boundingBox();
    return row && dock ? row.x + row.width - dock.x : Infinity;
  }).toBeLessThanOrEqual(1);
  await line.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(line).toContainText('2 of 3');
  await expect(pane(page, 'n-reply')).toBeVisible();
  await expect(pane(page, 'n-reply')).toContainText('The review comments are ready.');
});

test('Reviewed dismisses the item, opens the next conversation and leaves Undo; closing its pane removes the row', async ({ page }) => {
  const companion = createCompanionMock({ items: items() });
  const { line } = await boot(page, companion);
  await line.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(pane(page, 'n-reply')).toBeVisible();
  await line.getByRole('button', { name: 'Reviewed', exact: true }).click();
  await expect.poll(() => companion.actions).toEqual([{ id: 'cmi-reply', body: { action: 'dismiss', version: 'v1' } }]);
  await expect(line).toContainText('2 of 2');
  await expect(pane(page, 'n-review')).toContainText('The proposed changes are ready.');
  await expect(line.locator('.companion-today-line__note')).toHaveText('Reviewed Answer the deployment review comments before the release·Undo');
  await expect(line.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  await page.locator('.terminal-topbar .pane-caption').hover();
  await page.locator('.terminal-topbar').getByRole('button', { name: 'Close Review changes', exact: true }).click();
  await expect(pane(page, 'n-review')).toHaveCount(0);
  await expect(line).toHaveCount(0);
});

test('at 390 × 844 the row takes 44px, says the note\'s title only when it has the room, and leaves the floating composer fully visible', async ({ page }) => {
  const { line, panel } = await boot(page, createCompanionMock({ items: items() }), true);
  await expect(panel).toHaveCount(0);
  await belowTopbar(page, line);
  await expect(line).toHaveCSS('height', '44px');
  await line.getByRole('button', { name: 'Next', exact: true }).click();
  await line.getByRole('button', { name: 'Reviewed', exact: true }).click();
  await expect(line).toContainText('2 of 2');
  const composer = pane(page, 'n-review').locator('.terminal-composer');
  await expect(composer).toBeVisible();
  await expect.poll(async () => {
    const row = await line.boundingBox();
    const strip = await page.locator('[data-pane-strip]').boundingBox();
    const box = await composer.boundingBox();
    return !!row && !!strip && !!box && Math.abs(strip.y - row.y - row.height) <= 1
      && box.x >= 0 && box.x + box.width <= 390 && box.y >= row.y + row.height && box.y + box.height <= 844;
  }).toBe(true);
  expect(await line.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(line.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  // The buttons draw inside the row and take a finger over its whole height.
  for (const name of ['Reviewed', 'Undo']) {
    const button = line.getByRole('button', { name, exact: true });
    const drawn = (await button.boundingBox())!;
    expect(drawn.height).toBeLessThanOrEqual(34);
    expect(await button.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const x = box.x + box.width / 2;
      const middle = box.y + box.height / 2;
      return [-20, 20].every((dy) => el.contains(document.elementFromPoint(x, middle + dy)));
    })).toBe(true);
  }
  // Beside the count there is no room for the title; alone on the row it shows.
  const title = line.locator('.companion-today-line__title');
  expect((await title.boundingBox())!.width).toBeLessThanOrEqual(1);
  await line.getByRole('button', { name: 'Reviewed', exact: true }).click();
  await expect(line).not.toContainText(' of ');
  expect((await title.boundingBox())!.width).toBeGreaterThan(80);
});
