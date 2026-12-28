import { test, expect, type Locator, type Page } from '@playwright/test';
import type { WorkflowApprovalDto, WorkflowRunDtoV1 } from '../../shared/src';
import {
  CALLER, LAYOUTS, RUN_ID, WS, openScriptChat, proposal, scriptRun, toolOutput, useLayout,
} from '../fixtures/workflowScriptFixtures';
import { comparePlan, compareRoles, compareRun, startedCompareRun } from '../../frontend/src/components/terminal/multiModel/compareRunTestData';

/**
 * The chat's run cards (a workflow's plan, a Compare's plan and run)
 * size their buttons as one: 32px with a mouse and 40 on touch for a
 * decision, 28 and 32 for a small one. No label runs past
 * its button and no button past its card, even an ask's long answer on a
 * phone: the label wraps inside its button instead. A press anywhere in a
 * button's box lands on it: no neighbor covers it and no clipping ancestor
 * cuts the area a finger's padding added. Screenshots of each go to
 * e2e/.artifacts/card-buttons/.
 */

const SHOTS = 'e2e/.artifacts/card-buttons';
const LONG = 'Run the new steps and keep the two logged results for the next round';
/** A script's own ask whose first answer is longer than a phone's card. */
const longAsk = (nodeId?: string): WorkflowApprovalDto => ({
  id: 'ap_long', kind: 'diverged', ...(nodeId ? { nodeId } : {}), title: 'This run took a different path after Michi updated', requestedAt: Date.now(),
  options: [{ optionId: 'new', name: LONG }, { optionId: 'stop', name: 'Stop', kind: 'reject_once' }],
} as WorkflowApprovalDto);

const BASE = { id: RUN_ID, workspaceId: WS, nodeId: CALLER } as const;
const compareProposed = (): WorkflowRunDtoV1 => compareRun({ ...BASE, scriptPlan: comparePlan({ roles: compareRoles({ t1: 'fork', t2: 'fresh', t3: 'fresh' }) }) });
const compareAsking = (): WorkflowRunDtoV1 => startedCompareRun({ ...BASE, approvals: [longAsk()] });

type Fit = { label: string; height: number; textPast: boolean; cardPast: boolean; small: boolean };

/** Every button in the card: its box, whether its text overflows it, whether it passes the card's edges. */
async function fits(card: Locator): Promise<Fit[]> {
  return card.evaluate((root) => {
    const edge = root.getBoundingClientRect();
    return [...root.querySelectorAll<HTMLElement>('button, .ui-btn')].filter((el) => el.getClientRects().length > 0).map((el) => {
      const box = el.getBoundingClientRect();
      // Its name as read: an aria-label, else its text without the hidden half of a busy label.
      const shown = el.cloneNode(true) as HTMLElement;
      shown.querySelectorAll('[aria-hidden="true"]').forEach((part) => part.remove());
      return {
        label: (el.getAttribute('aria-label') ?? shown.textContent ?? '').trim(),
        height: Math.round(box.height),
        // The text's own box against the button's, so a ::after that grows the tap area does not count.
        textPast: (() => {
          const range = document.createRange();
          range.selectNodeContents(el);
          const text = range.getBoundingClientRect();
          return text.width > 0 && (text.left < box.left - 0.5 || text.right > box.right + 0.5 || text.top < box.top - 0.5 || text.bottom > box.bottom + 0.5);
        })(),
        cardPast: box.left < edge.left - 0.5 || box.right > edge.right + 0.5,
        small: el.classList.contains('ui-btn--sm'),
      };
    });
  });
}

/**
 * Buttons whose own box a press misses somewhere: at the center or 3px inside
 * an edge, the point lands on something else (a neighbor drawn over it, or
 * an ancestor's overflow clipping the padding that grew it for a finger).
 */
async function missed(card: Locator): Promise<string[]> {
  return card.evaluate((root) => {
    const name = (el: Element) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim();
    const misses: string[] = [];
    for (const el of root.querySelectorAll<HTMLElement>('button, .ui-btn')) {
      const box = el.getBoundingClientRect();
      // Hidden until hover (.t-reveal): not pressable at rest.
      const style = getComputedStyle(el);
      if (style.pointerEvents === 'none' || style.visibility !== 'visible') continue;
      if (box.width < 8 || box.height < 8 || box.top < 0 || box.bottom > innerHeight) continue;
      const cx = box.left + box.width / 2;
      const cy = box.top + box.height / 2;
      const points: Array<[string, number, number]> = [
        ['center', cx, cy], ['top', cx, box.top + 3], ['bottom', cx, box.bottom - 3], ['left', box.left + 3, cy], ['right', box.right - 3, cy],
      ];
      for (const [where, x, y] of points) {
        const hit = document.elementFromPoint(x, y);
        if (!hit || !el.contains(hit)) misses.push(`${name(el)} @${where} → ${hit ? name(hit.closest('button') ?? hit).slice(0, 30) || hit.className : 'nothing'}`);
      }
    }
    return misses;
  });
}

/**
 * Each control that grows its tap area with an ::after (a tag or chip that
 * keeps its drawn size): how tall that area is through its center, found
 * by pressing every half pixel. An ::after's inset counts from inside the
 * border, so a bordered control's area is 2px shorter than the inset says.
 */
async function grown(card: Locator): Promise<Array<{ label: string; reach: number }>> {
  return card.evaluate((root) => [...root.querySelectorAll<HTMLElement>('button')].filter((el) => {
    const after = getComputedStyle(el, '::after');
    return el.getClientRects().length > 0 && after.content !== 'none' && after.position === 'absolute';
  }).map((el) => {
    const box = el.getBoundingClientRect();
    const x = box.left + box.width / 2;
    let hits = 0;
    for (let y = box.top - 20; y <= box.bottom + 20; y += 0.5) if (el.contains(document.elementFromPoint(x, y))) hits += 1;
    return { label: (el.getAttribute('aria-label') ?? el.textContent ?? '').trim(), reach: hits / 2 };
  }));
}

async function shoot(page: Page, card: Locator, name: string) {
  await card.scrollIntoViewIfNeeded();
  await page.evaluate(() => document.fonts.ready);
  await card.screenshot({ path: `${SHOTS}/${name}.png`, animations: 'disabled' });
}

for (const layout of LAYOUTS) {
  test.describe(layout, () => {
    useLayout(layout);
    const touch = layout === 'phone';

    const cards: Array<[string, (page: Page) => Promise<Locator>, string[]]> = [
      ['workflow-plan', async (page) => (await openScriptChat(page, scriptRun())).message.getByTestId('workflow-plan-card'), ['Cancel', 'Start']],
      ['compare-plan', async (page) => (await openScriptChat(page, compareProposed(), {
        tool: 'mcp____michi_internal____propose_multi_model_plan', output: toolOutput(proposal(1)), ask: 'Compare three models.', reply: 'Here is a plan.',
      })).message.getByTestId('multi-model-card'), ['Cancel', 'Start 3 branches']],
      ['compare-ask', async (page) => (await openScriptChat(page, compareAsking(), {
        tool: 'mcp____michi_internal____propose_multi_model_plan', output: toolOutput(proposal(1)), ask: 'Compare three models.', reply: 'Here is a plan.',
      })).message.getByTestId('multi-model-card'), [LONG]],
    ];

    for (const [name, open, decisions] of cards) {
      test(`${name}: no label past its button, no button past the card; decisions are ${touch ? 40 : 32}px`, async ({ page }) => {
        const card = await open(page);
        for (const label of decisions) await expect(card.getByRole('button', { name: label, exact: true }).first()).toBeVisible();
        await shoot(page, card, `${name}-${layout}`);
        const all = await fits(card);
        expect(all.filter((fit) => fit.textPast || fit.cardPast)).toEqual([]);
        // Every button takes a press anywhere in its box: none is drawn over or clipped.
        expect(await missed(card)).toEqual([]);
        // On touch, a tag or chip whose ::after grows its tap area reaches 40px (ST-21).
        if (touch) for (const { label, reach } of await grown(card)) expect(reach, label).toBeGreaterThanOrEqual(40);
        // On touch, a seat's own links (Retry, Replace model, a plan's context tag, an approval's Stop) are 40px too.
        if (touch) for (const { label, height } of await card.locator('.mm-seat-foot :is(.linkbtn, .seat-link)').evaluateAll((links) => links.map((el) => ({ label: (el.textContent ?? '').trim(), height: el.getBoundingClientRect().height })))) {
          expect(height, label).toBeGreaterThanOrEqual(40);
        }
        const decided = all.filter((fit) => decisions.includes(fit.label));
        expect(decided.map((fit) => fit.label).sort()).toEqual([...decisions].sort());
        for (const fit of decided) expect(fit.height, fit.label).toBeGreaterThanOrEqual(touch ? 40 : 32);
        // A Compare plan's model names are whole on a phone too: nothing cut with an ellipsis.
        const cut = await card.locator('[data-testid="mm-plan-row"] :is(.seat__title, .seat__sub)').evaluateAll((names) => names.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent));
        expect(cut).toEqual([]);
      });
    }
  });
}
