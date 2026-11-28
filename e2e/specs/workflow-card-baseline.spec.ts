import { test, expect, type Locator } from '@playwright/test';
import type { WorkflowNodeDto, WorkflowRunDtoV1 } from '../../shared/src';
import { CALLER, LAYOUTS, RUN_WORKFLOW, RUN_ID, WS, openDrawerCard, openScriptChat, reviewRun, toolOutput, useLayout } from '../fixtures/workflowScriptFixtures';

/**
 * In a Background work card, a line of text in two faces reads as one line:
 * a step row's name and mono time and a log entry's mono clock and its text
 * each sit on one baseline. Centred line boxes put a 12px mono count about 1px
 * above a 15px name; jsdom has no layout. A stage's band, like the drawer's
 * other bands, centres its number box and its name on the band. Opening a
 * stage moves no band, and the open stage's figures end under the band's count.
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

    test('opening a stage moves no band; a stage not begun has nothing to open; the open stage\'s figures end under the band\'s count', async ({ page }) => {
      const { message } = await openScriptChat(page, phasedRun(), {
        tool: RUN_WORKFLOW, output: toolOutput({ status: 'workflow_started', runId: RUN_ID, revision: 1 }), ask: 'round 7', reply: 'Started.',
      });
      const { card } = await openDrawerCard(page, message);
      await page.evaluate(() => document.fonts.ready);
      const stage = (name: string) => card.locator(`[data-stage-name="${name}"]`);
      const body = card.getByTestId('background-workflow-agents');
      const top = async (band: Locator) => (await band.boundingBox())!.y;
      // From a closed card, the band clicked stays where it was: the plan above it keeps its lines.
      await card.locator('[data-current]').click();
      await expect(body).toHaveCount(0);
      const closed = await top(stage('Expand'));
      await stage('Expand').click();
      await expect(body).toBeVisible();
      expect(await top(stage('Expand'))).toBe(closed);

      // Hunt has not begun: a line, no chevron; a click leaves Expand open.
      await expect(stage('Hunt')).not.toHaveAttribute('aria-expanded');
      await stage('Hunt').click();
      await expect(stage('Expand')).toHaveAttribute('aria-expanded', 'true');

      // The band's count, the stage's time and a row's time end on one edge.
      await card.getByTestId('workflow-outputs-toggle').click();
      const edges = await card.evaluate((root) => {
        const right = (el: Element) => Math.round(el.getBoundingClientRect().right);
        const band = root.querySelector('[data-current]')!;
        return { count: right(band.children[2]), time: right(root.querySelector('.wf-stage-time')!), row: right(root.querySelector('.wf-row-tail')!) };
      });
      expect(edges.time).toBe(edges.count);
      expect(edges.row).toBe(edges.count);
    });

    test('a stage band centres its number and name; a step row and a log entry keep their faces on one baseline', async ({ page }) => {
      const { message } = await openScriptChat(page, reviewRun(), {
        tool: RUN_WORKFLOW, output: toolOutput({ status: 'workflow_started', runId: RUN_ID, revision: 1 }), ask: '/review-loop 支付重试设计', reply: 'Started.',
      });
      const { card } = await openDrawerCard(page, message);
      await page.evaluate(() => document.fonts.ready);

      // Review's band: its number and name centred on it, its 2/3 at the end, as tall as the drawer's other bands.
      const stage = card.getByTestId('workflow-stage').nth(1);
      await expect(stage).toHaveAttribute('aria-label', '2. Review, running, 2/3');
      await expect(stage).toContainText('2/3');
      expect(Math.round((await stage.boundingBox())!.height)).toBe(layout === 'desktop' ? 36 : 44);
      const centres = await stage.evaluate((band) => {
        const mid = (element: Element) => { const box = element.getBoundingClientRect(); return box.top + box.height / 2; };
        const mark = band.querySelector('.wf-stage-n')!;
        return { band: mid(band), mark: mid(mark), name: mid(mark.nextElementSibling!) };
      });
      expect(Math.abs(centres.mark - centres.band)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(centres.name - centres.band)).toBeLessThanOrEqual(1);

      // A running step: its name and its live time. Review is a loop, so its rows list without Show outputs.
      const row = card.getByTestId('workflow-node').filter({ hasText: 'GPT-6.1 sol' }).locator('.wf-row').first();
      const [name, time] = await baselines(row, ['.wf-row-name', '.wf-row-tail']);
      expect(time).toBe(name);

      // A log entry: its clock and its words.
      await card.getByRole('button', { name: 'Log 3' }).click();
      const entry = card.getByRole('list', { name: 'Workflow messages' }).locator('li').first();
      const [clock, words] = await baselines(entry, ['span:first-child', 'span:last-child']);
      expect(words).toBe(clock);
    });
  });
}
