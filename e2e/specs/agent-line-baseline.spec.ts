import { test, expect } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';

/**
 * A failed call's row reads as one sentence: its 13px label and the 12px mono
 * error after it sit on one baseline in every UI face, the row still 28px.
 * Centred line boxes put Inter's two sizes 1px apart; jsdom has no layout.
 */

const NODE = 'baseline-node';
const failed = {
  id: 'm1', title: 'mcp____michi_internal____memory_save', kind: 'other', status: 'failed',
  inputJson: JSON.stringify({ body: 'x', kind: 'fact', userAsked: true }),
  output: 'MEMORY_OFF_HERE: Michi Memory is off in this conversation.',
  startedAt: 1_000, endedAt: 3_000,
};
const workspace = {
  workspace: { id: 'baseline-ws', name: 'Baseline', active_tree_id: 'baseline-tree', created_at: 1 },
  trees: [{ id: 'baseline-tree', workspace_id: 'baseline-ws', root_node_id: NODE, name: 'Baseline', created_at: 1, last_active_at: 1 }],
  nodes: [{ id: NODE, workspace_id: 'baseline-ws', tree_id: 'baseline-tree', kind: 'chat', title: 'Baseline', runtime_id: 'claude', status: 'idle', created_at: 1 }],
  edges: [], contexts: [],
  messages: [
    { id: 'ask', node_id: NODE, role: 'user', seq: 1, content: 'Remember this.' },
    {
      id: 'answer', node_id: NODE, role: 'assistant', seq: 2, content: 'Memory is off here.', tool_calls: JSON.stringify([failed]),
      blocks: JSON.stringify([
        { id: 'b-m1', kind: 'tool', toolCallId: 'm1', section: 'answer', rawOffset: 0 },
        { id: 'a1', kind: 'answer', rawText: 'Memory is off here.' },
      ]),
    },
  ],
};

for (const uiFont of ['Geist', 'Inter', 'IBM Plex Sans']) {
  test(`in ${uiFont}, a failed call's label and error share a baseline`, async ({ page }) => {
    await installMockApi(page, { workspaces: [workspace] });
    await page.addInitScript((uiFont) => localStorage.setItem('michi:v1:prefs', JSON.stringify({
      onboardingCompletedAt: 1, reduceMotion: true, uiFont,
    })), uiFont);
    await page.goto('/');
    await page.locator(`.terminal-sidebar [data-sidebar-row="${NODE}"]`).click();
    const error = page.locator('[data-msg-id="answer"] .agent-line__rest.is-error');
    await expect(error).toContainText('MEMORY_OFF_HERE');
    await page.evaluate(() => document.fonts.ready);
    const m = await error.evaluate((rest) => {
      const row = rest.closest('.agent-line')!;
      // A zero-size inline-block's bottom edge sits on its line's baseline.
      const baseline = (part: Element) => {
        const mark = document.createElement('i');
        mark.style.cssText = 'display:inline-block;width:0;height:0';
        part.querySelector('.agent-line__layer:not([data-leaving])')!.appendChild(mark);
        const y = mark.getBoundingClientRect().bottom;
        mark.remove();
        return y;
      };
      return {
        lead: baseline(row.querySelector('.agent-line__lead')!),
        rest: baseline(rest),
        font: getComputedStyle(row).fontFamily,
        rowHeight: Math.round(row.getBoundingClientRect().height),
      };
    });
    expect(m.font).toMatch(new RegExp(`^"?${uiFont}"?,`));
    expect(m.rest).toBe(m.lead);
    expect(m.rowHeight).toBe(28);
  });
}
