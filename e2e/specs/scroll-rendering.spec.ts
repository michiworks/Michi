import { expect, test } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';

test('loaded transcript text stays painted during fast scrolling in either direction', async ({ page }) => {
  const messages = Array.from({ length: 80 }, (_, seq) => ({
    id: `scroll-${seq}`, node_id: 'scroll-node', role: seq % 2 ? 'assistant' : 'user',
    content: seq % 2
      ? [
          `### Answer ${seq}`,
          ...Array.from({ length: 8 }, () => 'This paragraph is already loaded and should stay visible while scrolling. '.repeat(5)),
          '```text\n' + 'Already loaded code also stays visible.\n'.repeat(12) + '```',
        ].join('\n\n')
      : `Question ${seq}`,
    seq, created_at: seq + 1,
  }));
  const workspace = {
    workspace: { id: 'scroll-ws', name: 'Scroll rendering', active_tree_id: 'scroll-tree', created_at: 1 },
    trees: [{ id: 'scroll-tree', workspace_id: 'scroll-ws', root_node_id: 'scroll-node', created_at: 1, last_active_at: 1 }],
    nodes: [{ id: 'scroll-node', workspace_id: 'scroll-ws', tree_id: 'scroll-tree', title: 'Scrolling fixture',
      runtime_id: 'mock', acp_session_id: 'scroll-node', status: 'idle', message_count: messages.length, created_at: 1 }],
    edges: [], messages: [], contexts: [],
  };
  let reads = 0;
  await installMockApi(page, { workspaces: [workspace], custom: async route => {
    if (new URL(route.request().url()).pathname !== '/api/workspaces/scroll-ws/trees/scroll-tree/messages') return false;
    reads++;
    await route.fulfill({ json: { messages, turns: [] } });
    return true;
  } });
  await page.goto('/');
  await page.locator('.terminal-sidebar').getByText('Scrolling fixture', { exact: true }).click();
  const transcript = page.locator('[data-node-id="scroll-node"] .terminal-pane__transcript');
  await expect(transcript.locator('[data-msg-id]')).toHaveCount(messages.length);
  const readsBeforeScroll = reads;

  const { checked, missing } = await transcript.evaluate(async el => {
    let checked = 0;
    const missing: Array<{ direction: number; text: string }> = [];
    for (const direction of [-1, 1]) {
      for (let step = 0; step < 24; step++) {
        el.scrollTop += direction * el.clientHeight * 4;
        await new Promise(requestAnimationFrame);
        const viewport = el.getBoundingClientRect();
        for (const text of el.querySelectorAll<HTMLElement>('.prose p, .michi-code-pre')) {
          const rect = text.getBoundingClientRect();
          if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) continue;
          checked++;
          if (!text.checkVisibility({ contentVisibilityAuto: true })) {
            missing.push({ direction, text: text.textContent!.slice(0, 80) });
          }
        }
      }
    }
    return { checked, missing };
  });

  expect(checked).toBeGreaterThan(0);
  expect(missing.slice(0, 5), 'loaded text must be painted in the first frame after scrolling').toEqual([]);
  expect(reads).toBe(readsBeforeScroll);
});
