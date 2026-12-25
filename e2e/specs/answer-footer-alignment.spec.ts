import { expect, test, type Page } from '@playwright/test';
import { formatThreadMessage } from 'michi-shared';
import type { SubagentInfo } from '../../shared/src/subagents';
import { installMockApi } from '../fixtures/mockApi';
import { openThreadFromSidebar } from '../fixtures/shell';

// The answer's footer reads as one column: the meta line and the Explore
// further rows share one icon centre and one text start
// on the left, and one edge on the right. The send button keeps its own corner,
// as far from the composer's right as from its bottom (composer-alignment). Before
// the fix the icon centres were 7/8/13px, the text 24/28px and the right edges
// 11/2/21px in from the row (dev a6db017b2).

// Failed: a roster that is all Done has no card (owner 2026-12-15).
const subagent: SubagentInfo = {
  sessionId: 'agent-1', parentToolCallId: 'agent-1', sessionName: 'Review the diff', agentName: 'Explore',
  initialQuery: 'Review the diff', description: 'Review the diff', status: 'terminated', outcome: 'failed', error: 'Tool crashed', background: true,
  group: '', dependsOn: [], prompt: 'Review the diff.', source: 'claude', startedAt: Date.now() - 10 * 60_000,
};
const done: SubagentInfo = { ...subagent, outcome: 'completed', error: undefined, result: 'Two findings.' };

async function boot(page: Page, density: 'compact' | 'airy', agent: SubagentInfo = subagent, folded = false,
  { background = false, viewport = { width: 1440, height: 900 } } = {}) {
  const prefs = { onboardingCompletedAt: 1, enableFollowUps: true, sidebarCollapsed: true, defaultPaneWidth: 1100,
    paneWidthMode: 'fixed', messageFontSize: 16, sidebarDensity: density };
  const workspace = {
    workspace: { id: 'align-ws', name: 'Alignment', active_tree_id: 'tree', created_at: 1 },
    trees: [{ id: 'tree', workspace_id: 'align-ws', root_node_id: 'root', name: 'Footer', created_at: 1, last_active_at: 1 }],
    nodes: [{
      id: 'root', kind: 'chat', acp_session_id: 'root', runtime_id: 'claude', workspace_id: 'align-ws', tree_id: 'tree',
      title: 'Footer', status: 'idle', created_at: 1,
      follow_ups: JSON.stringify(['How do the reviews disagree?', 'Can the review add a side-by-side?']),
      follow_ups_source_message_id: folded ? 'peer-answer' : 'answer',
    }],
    edges: [], contexts: [],
    messages: [
      { id: 'ask', node_id: 'root', role: 'user', seq: 0, content: 'Review it.', created_at: 2 },
      {
        id: 'answer', node_id: 'root', role: 'assistant', seq: 1, content: 'Started the review.', created_at: 3,
        metadata: JSON.stringify({ subagents: [agent] }),
      },
      ...(folded ? [
        {
          id: 'peer', node_id: 'root', role: 'user', seq: 2, created_at: 4,
          content: formatThreadMessage({ fromNodeId: 'other', fromTitle: 'Mock review', text: 'The mock is ready.' }),
          metadata: JSON.stringify({ threadMessage: { fromNodeId: 'other', fromTitle: 'Mock review', hop: 1 } }),
        },
        { id: 'peer-answer', node_id: 'root', role: 'assistant', seq: 3, content: 'Noted.', created_at: 5 },
      ] : []),
    ],
  };
  await installMockApi(page, { workspaces: [workspace], custom: async route => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/api/, '');
    if (path === '/prefs' && route.request().method() === 'GET') {
      await route.fulfill({ json: { prefs } });
      return true;
    }
    if (background && path === '/workflow-runs/subscribe') {
      const tasks = [{ taskId: 'build', kind: 'shell', description: 'Build the branch', status: 'running', startedAt: Date.now() - 60_000, live: true, command: 'npm run build' }];
      const envelope = { version: 1, event: 'background_tasks', run: null, backgroundTasks: { snapshot: true, nodes: { root: tasks } }, emittedAt: Date.now() };
      await route.fulfill({ contentType: 'text/event-stream', body: `event: background_tasks\ndata: ${JSON.stringify(envelope)}\n\n` });
      return true;
    }
    return false;
  } });
  await page.addInitScript(prefs => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:prefs', JSON.stringify(prefs));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'align-ws::tree': ['root'] }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'align-ws::tree': 'root' }));
  }, prefs);
  await page.setViewportSize(viewport);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await openThreadFromSidebar(page, 'Footer');
  const pane = page.locator('.terminal-pane[data-node-id="root"]');
  await expect(pane.locator('.t-followup-row')).toHaveCount(2);
  if (agent === subagent) await expect(pane.getByTestId('at-work-card')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return pane;
}

// Settings › Density: compact gives the dense transcript, airy the comfortable one, where run lines hang their icon.
for (const density of ['compact', 'airy'] as const) {
  test(`footer icons, text and right edges line up (${density})`, async ({ page }) => {
    const pane = await boot(page, density);
    const m = await pane.evaluate((root) => {
      // Glyph ink, not the svg box: icons carry different amounts of padding.
      const ink = (sel: string) => {
        const host = root.querySelector(sel);
        const svg = host instanceof SVGSVGElement ? host : host?.querySelector('svg');
        if (!svg) return null;
        const b = svg.getBBox(), m = svg.getScreenCTM()!;
        // All four corners: some glyphs are rotated (BranchIcon is Split turned 90°).
        const xs = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]]
          .map(([x, y]) => new DOMPoint(x, y).matrixTransform(m).x);
        const left = Math.min(...xs), right = Math.max(...xs);
        return { left, right, cx: (left + right) / 2 };
      };
      const r = (sel: string) => root.querySelector(sel)?.getBoundingClientRect() ?? null;
      const textStart = (sel: string) => {
        const el = root.querySelector(sel) as HTMLElement | null;
        if (!el) return NaN;
        return el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft);
      };
      const row = r('.t-followup-row');
      const edge = row ? row.left : NaN;
      const right = row ? row.right : NaN;
      return {
        icon: {
          copy: (ink('.t-answer-meta [data-message-action="copy"]')?.cx ?? NaN) - edge,
          lead: (ink('.t-followup-row .t-followup-lead')?.cx ?? NaN) - edge,
        },
        text: {
          follow: textStart('.t-followup-row .t-followup-text') - edge,
        },
        right: {
          toggle: right - (ink('.t-followups-meta-toggle')?.right ?? NaN),
          branch: right - (ink('.t-followup-row .t-followup-branch-glyph')?.right ?? NaN),
        },
      };
    });
    console.log(density, JSON.stringify(m));
    const spread = (o: Record<string, number>) => Math.max(...Object.values(o)) - Math.min(...Object.values(o));
    expect(spread(m.icon), JSON.stringify(m.icon)).toBeLessThanOrEqual(1.5);
    expect(spread(m.text), JSON.stringify(m.text)).toBeLessThanOrEqual(1);
    expect(spread(m.right), JSON.stringify(m.right)).toBeLessThanOrEqual(2);
  });
}

// A turn another thread started folds into a line between the answer's footer
// and the suggestions, so it keeps their column and their rhythm. Before, its
// bubble sat ~3px left of the other icons, its chevron ~5px right of the other
// glyphs, and the lines around it were half again as far apart as the rest. It
// hides the last turn's meta line, so the Explore further toggle is a line of
// its own under it.
for (const density of ['compact', 'airy'] as const) {
  test(`a collaboration fold keeps the footer's column and rhythm (${density})`, async ({ page }) => {
    const pane = await boot(page, density, subagent, true);
    await expect(pane.locator('.agent-line-collabfold')).toBeVisible();
    if (process.env.MICHI_ALIGN_SHOTS) {
      await page.mouse.move(0, 0);
      await page.screenshot({ path: `${process.env.MICHI_ALIGN_SHOTS}/${density}.png`, animations: 'disabled' });
    }
    const m = await pane.evaluate((root) => {
      const ink = (sel: string) => {
        const host = root.querySelector(sel)!;
        const svg = (host instanceof SVGSVGElement ? host : host.querySelector('svg')) as SVGSVGElement;
        const b = svg.getBBox(), t = svg.getScreenCTM()!;
        const at = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]]
          .map(([x, y]) => new DOMPoint(x, y).matrixTransform(t));
        const xs = at.map(p => p.x), ys = at.map(p => p.y);
        return { cx: (Math.min(...xs) + Math.max(...xs)) / 2, width: Math.max(...xs) - Math.min(...xs), right: Math.max(...xs), cy: (Math.min(...ys) + Math.max(...ys)) / 2 };
      };
      const rows = root.querySelectorAll('.t-followup-row');
      const edge = rows[0].getBoundingClientRect();
      const text = (sel: string) => {
        const el = root.querySelector(sel)!;
        return el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft) - edge.left;
      };
      const copy = ink('.t-answer-meta [data-message-action="copy"]');
      const fold = ink('.agent-line-collabfold .agent-line__ico');
      const lead = ink('.t-followup-row .t-followup-lead');
      const toggle = ink('.t-followups-toggle .t-followups-chevron');
      const secondLead = rows[1].getBoundingClientRect().top - edge.top;
      return {
        icon: { copy: copy.cx - edge.left, fold: fold.cx - edge.left, lead: lead.cx - edge.left },
        text: { fold: text('.agent-line-collabfold .agent-line__txt'), toggle: text('.t-followups-toggle'), follow: text('.t-followup-text') },
        width: { copy: copy.width, fold: fold.width },
        right: {
          chevron: edge.right - ink('.agent-line-collabfold .agent-line__chev').right,
          toggle: edge.right - toggle.right,
          branch: edge.right - ink('.t-followup-branch-glyph').right,
        },
        step: { fold: fold.cy - copy.cy, toggle: toggle.cy - fold.cy, follow: lead.cy - toggle.cy, next: secondLead },
      };
    });
    console.log(density, JSON.stringify(m));
    const spread = (o: Record<string, number>) => Math.max(...Object.values(o)) - Math.min(...Object.values(o));
    expect.soft(spread(m.icon), JSON.stringify(m.icon)).toBeLessThanOrEqual(1.5);
    expect.soft(spread(m.text), JSON.stringify(m.text)).toBeLessThanOrEqual(1);
    expect.soft(spread(m.right), JSON.stringify(m.right)).toBeLessThanOrEqual(2);
    expect.soft(spread(m.step), JSON.stringify(m.step)).toBeLessThanOrEqual(6);
    // The bubble is the size of the copy glyph above it, not of a run's icons.
    expect.soft(spread(m.width), JSON.stringify(m.width)).toBeLessThanOrEqual(1.5);
    const toggle = pane.getByRole('button', { name: 'Explore further, 2' });
    await expect(toggle).toHaveCount(1);
    await toggle.click();
    await expect(pane.locator('.t-followup-row').first()).toBeHidden();
    if (process.env.MICHI_ALIGN_SHOTS) await page.screenshot({ path: `${process.env.MICHI_ALIGN_SHOTS}/${density}-closed.png`, animations: 'disabled' });
    await toggle.click();
    await expect(pane.locator('.t-followup-row').first()).toBeVisible();
  });
}

// A touch screen, which draws the meta line's glyphs at 16px, draws the fold's so too.
for (const touch of [false, true]) {
  test.describe(touch ? 'touch' : 'pointer', () => {
    test.use({ hasTouch: touch, isMobile: touch });
    test('the fold keeps the meta line\'s column and glyph size, and the commands at work join the agents\' card', async ({ page }) => {
      const pane = await boot(page, 'compact', subagent, true, { background: true, ...(touch && { viewport: { width: 390, height: 844 } }) });
      await expect(pane.getByTestId('at-work-card')).toHaveCount(1);
      await expect(pane.getByTestId('at-work-row')).toHaveText([/Review the diff/, /Build the branch/]);
      if (touch) await pane.getByRole('button', { name: 'Explore further, 2' }).click();
      await expect(pane.locator('.t-followup-row').first()).toBeVisible();
      if (process.env.MICHI_ALIGN_SHOTS) await page.screenshot({ path: `${process.env.MICHI_ALIGN_SHOTS}/lines-${touch ? 'touch' : 'pointer'}.png`, animations: 'disabled' });
      const m = await pane.evaluate((root) => {
        const edge = root.querySelector('.t-followup-row')!.getBoundingClientRect();
        // Laid-out boxes: the spinner's own turns with it.
        const at = (sel: string) => {
          const b = root.querySelector(sel)!.getBoundingClientRect();
          return { cx: b.left + b.width / 2 - edge.left, right: edge.right - b.right };
        };
        const width = (sel: string) => parseFloat(getComputedStyle(root.querySelector(sel)!).width);
        const copy = '.t-answer-meta [data-message-action="copy"]', fold = '.agent-line-collabfold .agent-line__ico';
        return {
          icon: { copy: at(copy).cx, fold: at(fold).cx, lead: at('.t-followup-lead').cx },
          width: { copy: width(`${copy} svg`), fold: width(`${fold} svg`) },
        };
      });
      console.log(touch, JSON.stringify(m));
      const spread = (o: Record<string, number>) => Math.max(...Object.values(o)) - Math.min(...Object.values(o));
      expect.soft(spread(m.icon), JSON.stringify(m.icon)).toBeLessThanOrEqual(1.5);
      expect.soft(m.width).toEqual(touch ? { copy: 16, fold: 16 } : { copy: 14, fold: 14 });
    });
  });
}

// A phone starts the suggestions folded: with the toggle inside the closed
// fold, nothing said there were any.
test('on a phone the folded suggestions keep a toggle under a collaboration fold', async ({ page }) => {
  const pane = await boot(page, 'compact', subagent, true);
  await page.setViewportSize({ width: 390, height: 844 });
  const toggle = pane.getByRole('button', { name: 'Explore further, 2' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeVisible();
  await expect(pane.locator('.t-followup-row').first()).toBeHidden();
  if (process.env.MICHI_ALIGN_SHOTS) await page.screenshot({ path: `${process.env.MICHI_ALIGN_SHOTS}/phone-closed.png`, animations: 'disabled' });
  await toggle.click();
  await expect(pane.locator('.t-followup-row').first()).toBeVisible();
  if (process.env.MICHI_ALIGN_SHOTS) await page.screenshot({ path: `${process.env.MICHI_ALIGN_SHOTS}/phone-open.png`, animations: 'disabled' });
});

// Owner 2026-12-15 (mocks/subagents-done-recede, B): all Done, the meta line counts them.
test('a roster that is all Done is a part of the meta line, its diamond on the text', async ({ page }) => {
  const pane = await boot(page, 'airy', done);
  await expect(pane.getByTestId('at-work-card')).toHaveCount(0);
  const count = pane.locator('.t-answer-meta [data-testid="message-subagents-meta"]');
  await expect(count).toHaveText('1 agent');
  const m = await count.evaluate((button) => {
    const svg = button.querySelector('svg')!.getBoundingClientRect();
    const text = button.querySelector('span')!.getBoundingClientRect();
    const time = button.closest('.t-answer-meta__text')!.querySelector('.t-answer-meta__part')!.getBoundingClientRect();
    return { diamond: svg.top + svg.height / 2, text: text.top + text.height / 2, time: time.top + time.height / 2 };
  });
  expect(Math.abs(m.diamond - m.text), JSON.stringify(m)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(m.text - m.time), JSON.stringify(m)).toBeLessThanOrEqual(1);
  // The latest answer's line stays shown with a mouse while it counts the roster (2026-12-15).
  await page.mouse.move(5, 5);
  await expect.poll(() => count.evaluate((el) => Number(getComputedStyle(el.closest('.t-msg-actions')!).opacity))).toBe(1);
  await count.click();
  await expect(page.getByRole('dialog', { name: 'Background work' })).toBeVisible();
});
