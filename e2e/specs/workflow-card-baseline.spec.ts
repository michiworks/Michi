import { test, expect, type Locator } from '@playwright/test';
import type { WorkflowNodeDto, WorkflowRunDtoV1 } from '../../shared/src';
import { CALLER, LAYOUTS, RUN_WORKFLOW, RUN_ID, WS, openDrawerCard, openScriptChat, reviewRun, toolOutput, useLayout } from '../fixtures/workflowScriptFixtures';

/**
 * Inside a workflow in Background work, a line of text in two faces reads as
 * one line: an agent's name and its time, a log entry's clock and its words
 * each sit on one baseline (jsdom has no layout). Opening a stage moves no
 * stage above it.
 */

// A zero-size inline-block's bottom edge sits on its line's baseline. It goes
// before the part's first text, inside a span where that text is a flex item.
async function baselines(scope: Locator, selectors: readonly string[]): Promise<number[]> {
  return scope.evaluate((root, selectors) => selectors.map((selector) => {
    const part = root.querySelector(selector);
    if (!part) throw new Error(`no ${selector}`);
    const text = document.createTreeWalker(part, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.nodeValue?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT) }).nextNode();
    if (!text?.parentElement) throw new Error(`no text in ${selector}`);
    const host = text.parentElement;
    const mark = document.createElement('i');
    mark.style.cssText = 'display:inline-block;width:0;height:0';
    const wrap = /flex|grid/.test(getComputedStyle(host).display) ? document.createElement('span') : null;
    if (wrap) {
      host.insertBefore(wrap, text);
      wrap.append(mark, text);
    } else host.insertBefore(mark, text);
    const y = mark.getBoundingClientRect().bottom;
    mark.remove();
    if (wrap) {
      wrap.replaceWith(text);
    }
    return Math.round((y - root.getBoundingClientRect().top) * 4) / 4;
  }), selectors);
}

/** A Claude run in four phases: one done, one at work, two not begun; its plan runs to two lines. */
function phasedRun(): WorkflowRunDtoV1 {
  const now = Date.now();
  const agent = (id: string, parentId: string, title: string, patch: Partial<WorkflowNodeDto>): WorkflowNodeDto => ({ id, parentId, kind: 'agent', title, status: 'queued', ...patch });
  return {
    version: 1, id: RUN_ID, runtime: 'claude', nativeId: 'wcoe1zvfd', workspaceId: WS, nodeId: CALLER, parentToolCallId: 'toolu_wf1',
    name: 'round7-persona-expand',
    description: 'Round 7: expand the shopping persona into adjacent products and brands, filter with a judge panel, hunt and verify deals for survivors, curate a short list into the report',
    definition: "phase('Expand')", status: 'running',
    nodes: [
      { id: 'phase:1', kind: 'phase', title: 'Expand', status: 'completed', startedAt: now - 16 * 60_000, endedAt: now - 60_000 },
      ...['interests', 'fitness', 'home'].map((name, i) => agent(`a${i}`, 'phase:1', `expand:${name}`, { status: 'completed', startedAt: now - 16 * 60_000, endedAt: now - 60_000 - i * 1000, result: `Ideas for ${name}` })),
      { id: 'phase:2', kind: 'phase', title: 'Judge', status: 'running', startedAt: now - 60_000 },
      ...['desire', 'timing'].map((name, i) => agent(`j${i}`, 'phase:2', `judge:${name}`, { status: 'running', startedAt: now - 60_000 })),
      { id: 'phase:3', kind: 'phase', title: 'Hunt', status: 'queued' },
      { id: 'phase:4', kind: 'phase', title: 'Curate', status: 'queued' },
    ],
    log: [], actions: ['stop'], startedAt: now - 16 * 60_000, updatedAt: now, revision: 3,
  };
}

for (const layout of LAYOUTS) {
  test.describe(layout, () => {
    useLayout(layout);

    test('opening a stage moves no stage above it; a stage not begun has nothing to open; times end on one edge', async ({ page }) => {
      const { message } = await openScriptChat(page, phasedRun(), {
        tool: RUN_WORKFLOW, output: toolOutput({ status: 'workflow_started', runId: RUN_ID, revision: 1 }), ask: 'round 7', reply: 'Started.',
      });
      const { card } = await openDrawerCard(page, message);
      await page.evaluate(() => document.fonts.ready);
      const stage = (name: string) => card.locator(`[data-stage-name="${name}"]`);
      const row = (name: string) => stage(name).getByTestId('workflow-stage');
      const top = async (name: string) => (await row(name).boundingBox())!.y;
      // The stage at work stands open; a click on a done one opens it below its own row.
      await expect(row('Judge')).toHaveAttribute('aria-expanded', 'true');
      const closed = await top('Expand');
      await row('Expand').click();
      await expect(stage('Expand').getByTestId('workflow-node').first()).toBeVisible();
      expect(await top('Expand')).toBe(closed);
      // Hunt has not begun: a line, nothing to open.
      await expect(row('Hunt')).not.toHaveAttribute('aria-expanded');
    });

    test('an agent\'s name and time, and a log entry\'s clock and words, keep their faces on one baseline', async ({ page }) => {
      const { message } = await openScriptChat(page, reviewRun(), {
        tool: RUN_WORKFLOW, output: toolOutput({ status: 'workflow_started', runId: RUN_ID, revision: 1 }), ask: '/review-loop 支付重试设计', reply: 'Started.',
      });
      const { card, drawer } = await openDrawerCard(page, message);
      await page.evaluate(() => document.fonts.ready);
      expect(Math.round((await card.getByTestId('workflow-stage').first().boundingBox())!.height)).toBeGreaterThanOrEqual(layout === 'desktop' ? 32 : 44);

      const [name, time] = await baselines(card.getByTestId('workflow-node').filter({ hasText: 'GPT-6.1 sol' }), ['.bgw-cell__title', '.bgw-cell__end']);
      expect(time).toBe(name);

      // A log entry: its clock and its words.
      await drawer.getByRole('button', { name: 'More' }).click();
      await page.getByRole('menuitem', { name: 'Log, 3' }).click();
      const entry = card.getByRole('list', { name: 'Workflow messages' }).locator('li').first();
      const [clock, words] = await baselines(entry, ['span:first-child', 'span:last-child']);
      expect(words).toBe(clock);
    });
  });
}
