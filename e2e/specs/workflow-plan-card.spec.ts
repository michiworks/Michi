import { test, expect, type Page, type Route } from '@playwright/test';
import type { WorkflowTemplateSummaryV1 } from '../../shared/src';
import { CONVERSATION_COMPOSER, openSettings, settingsMain } from '../fixtures/shell';
import { installMockApi } from '../fixtures/mockApi';
import {
  LAYOUTS, PROPOSE, REVIEW_ROLES, RUN_ID, RUN_WORKFLOW, openScriptChat, planView, proposal, reviewRun, reviewScript, role, scriptRun, template, toolOutput, useLayout,
} from '../fixtures/workflowScriptFixtures';

/**
 * A script workflow's B plan card (mock page 1 and the recipe that still
 * waits for Start, page 10), browser-side against the mock API: the reply's
 * propose_workflow answer places it; the steps are meta.phases, numbered; a
 * model button rewrites that role in meta and sends the whole script to
 * POST /workflow-scripts/:runId/edit over the same version, and View script
 * marks the changed line (U15); Cancel sends .../cancel; a change in words
 * makes the agent propose again, the earlier reply folds to one line; Start
 * sends .../start with the revision the card shows and the run card takes
 * the plan's place, while the earlier reply keeps its one line. Settings ›
 * Workflows (mock page 11) lists GET /workflows with each source, a
 * shadowed entry and the trust states; Review changes shows the script and
 * Trust this version sends POST /workflows/trust, Revoke DELETE
 * /workflows/trust/:id. Every moment runs on a desk and on a phone. The
 * page is there only with the toggle on, and not on a backend from before
 * workflows.
 */

const swapped = REVIEW_ROLES.map((item) => (item.key === 'kiroRev' ? role('kiroRev', 'pi', 'Pi', 'gemini-3.1-pro', 'Gemini 3.1 Pro') : item));

for (const layout of LAYOUTS) {
  test.describe(layout, () => {
    useLayout(layout);

    test('the plan card is a row per meta.phases; a model button edits meta and View script marks the line', async ({ page }, info) => {
      const { message, requests, errors } = await openScriptChat(page, scriptRun(), {
        next: {
          edit: () => scriptRun({ revision: 2, scriptPlan: planView({ roles: swapped, script: reviewScript({ runtime: 'pi', model: 'gemini-3.1-pro' }), proposedScript: reviewScript() }) }),
          cancel: () => scriptRun({ revision: 3, status: 'cancelled', endedAt: Date.now(), scriptPlan: planView({ phase: 'cancelled', script: undefined }) }),
        },
      });
      const card = message.getByTestId('workflow-plan-card');
      await expect(card).toHaveAttribute('data-revision', '1');
      await expect(card.getByTestId('workflow-plan-step')).toHaveText([
        'Drafts the designOpus 5.5', 'Review itGPT-6.1 sol,Sonnet 5',
        'If either wants changes, revises and goes back to 2, up to 3 timesOpus 5.5', 'You decide whether to take it',
      ]);
      await card.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`${layout}-plan-card.png`), animations: 'disabled' });

      await card.getByRole('button', { name: /^kiroRev: Kiro · Sonnet 5/ }).click();
      const picker = page.getByRole('dialog', { name: 'Replace Kiro · Sonnet 5 · ready models only' });
      await expect(picker).toBeVisible();
      await page.screenshot({ path: info.outputPath(`${layout}-plan-picker.png`), animations: 'disabled' });
      await picker.getByRole('button', { name: /Gemini 3\.1 Pro/ }).click();
      // Only kiroRev's entries change; the version stays 1.
      await expect.poll(() => requests.filter((entry) => entry.command === 'edit').map((entry) => [entry.path, entry.body]))
        .toEqual([[`/workflow-scripts/${RUN_ID}/edit`, { script: reviewScript({ runtime: 'pi', model: 'gemini-3.1-pro' }), expectedRevision: 1 }]]);
      await expect(card).toHaveAttribute('data-revision', '1');
      await expect(card.getByTestId('workflow-plan-step').nth(1)).toHaveText('Review itGPT-6.1 sol,Gemini 3.1 Pro');

      await card.getByRole('button', { name: 'View script' }).click();
      await expect(card.getByTestId('workflow-plan-script-changes')).toHaveText('Edited before Start +1 −1');
      await expect(card.getByTestId('workflow-plan-script').locator('mark')).toHaveText(["    kiroRev:  { runtime: 'pi', model: 'gemini-3.1-pro', access: 'read-only' },"]);
      await card.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`${layout}-plan-script.png`), animations: 'disabled' });
      if (layout === 'phone') {
        // Touch targets: Start is 40px; a model button shows 20 and its ::after grows the hit area to 40 (ST-21).
        const start = await card.getByRole('button', { name: 'Start' }).boundingBox();
        expect(start?.height).toBeGreaterThanOrEqual(40);
        const chip = card.getByRole('button', { name: /^codexRev: Codex · GPT-6\.1 sol/ });
        const hit = await chip.evaluate((element) => {
          const after = getComputedStyle(element, '::after');
          return element.getBoundingClientRect().height - parseFloat(after.top) - parseFloat(after.bottom);
        });
        expect(hit).toBeGreaterThanOrEqual(40);
      }
      await card.getByRole('button', { name: 'Cancel' }).click();
      await expect.poll(() => requests.filter((entry) => entry.command === 'cancel').map((entry) => entry.path)).toEqual([`/workflow-scripts/${RUN_ID}/cancel`]);
      await expect(message.getByTestId('workflow-plan-card')).toHaveAttribute('data-phase', 'cancelled');
      await expect(message.getByTestId('workflow-plan-card')).toContainText('cancelled');
      expect(errors).toEqual([]);
    });

    test('a change in words revises the plan in place: the earlier reply folds, and Start sends the revision its card shows', async ({ page }, info) => {
      const revised = () => scriptRun({ revision: 3, scriptPlan: planView({ planRevision: 2, roles: swapped }) });
      const started = () => reviewRun({ revision: 4, startedBy: undefined, scriptPlan: planView({ phase: 'started', planRevision: 2, roles: swapped, script: undefined }) });
      const { message, requests, errors } = await openScriptChat(page, scriptRun(), {
        next: { message: revised, start: started },
        replyEvents: [
          { event: 'tool_call', data: { toolCallId: 'toolu_wf2', title: PROPOSE, status: 'in_progress', kind: 'tool', inputJson: '{}' } },
          { event: 'tool_call_update', data: { toolCallId: 'toolu_wf2', title: PROPOSE, status: 'completed', kind: 'tool', output: toolOutput(proposal(2)) } },
          { event: 'chunk', data: { text: 'Changed: Gemini 3.1 Pro reviews instead of Kiro.' } },
          { event: 'done', data: { stopReason: 'end_turn' } },
        ],
      });
      await expect(message.getByTestId('workflow-plan-card')).toHaveAttribute('data-revision', '1');
      const composer = page.locator(CONVERSATION_COMPOSER).first();
      await composer.locator('[contenteditable="true"]').fill('把 Kiro 换成 Gemini');
      await composer.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
      await expect.poll(() => requests.map((entry) => entry.command)).toEqual(['message']);

      const reply = page.locator('[data-msg-id]').filter({ hasText: 'Changed: Gemini 3.1 Pro reviews instead of Kiro.' });
      const card = reply.getByTestId('workflow-plan-card');
      await expect(card).toHaveAttribute('data-revision', '2');
      await expect(message.getByTestId('workflow-plan-revised')).toContainText('revised below, version 2');
      await expect(page.getByTestId('workflow-plan-card')).toHaveCount(1);
      await page.screenshot({ path: info.outputPath(`${layout}-revised-plan.png`), animations: 'disabled' });

      await card.getByRole('button', { name: 'Start' }).click();
      await expect.poll(() => requests.filter((entry) => entry.command === 'start').map((entry) => [entry.path, entry.body]))
        .toEqual([[`/workflow-scripts/${RUN_ID}/start`, { expectedRevision: 2 }]]);
      // The run card takes the plan's place under the same reply; the earlier reply keeps its one line: one card for the run.
      await expect(reply.getByTestId('workflow-run-card')).toBeVisible();
      await expect(reply.getByTestId('workflow-plan-card')).toHaveCount(0);
      await expect(message.getByTestId('workflow-plan-revised')).toContainText('revised below, version 2');
      await expect(message.getByTestId('workflow-run-card')).toHaveCount(0);
      await expect(page.getByTestId('workflow-run-card')).toHaveCount(1);
      await page.screenshot({ path: info.outputPath(`${layout}-revised-started.png`), animations: 'disabled' });
      expect(errors).toEqual([]);
    });

    test('typing / lists the library\'s templates by the name each runs; picking one sends it as a preset entry does', async ({ page }, info) => {
      const { requests, errors } = await openScriptChat(page, reviewRun(), {
        templates: [
          template('review-loop', 'repo', { whenToUse: 'designs or changes that several models should check' }),
          template('review-loop', 'personal', { shadowedBy: 'repo' }),
          template('migrate-callers', 'personal', { description: 'Find callers, change each in a worktree, verify' }),
        ],
      });
      const composer = page.locator(CONVERSATION_COMPOSER).first();
      const editor = composer.locator('[contenteditable="true"]');
      await editor.fill('/re');
      const options = page.getByRole('listbox', { name: 'Slash commands' }).getByRole('option');
      await expect(options.filter({ hasText: '/review-loop' })).toHaveCount(1);
      await expect(options.filter({ hasText: '/migrate-callers' })).toHaveCount(0);
      await editor.fill('/');
      await expect(options.filter({ hasText: '/migrate-callers' })).toHaveCount(1);
      await editor.fill('/re');
      await page.screenshot({ path: info.outputPath(`${layout}-slash-templates.png`), animations: 'disabled' });
      await options.filter({ hasText: '/review-loop' }).click();
      await expect(editor).toHaveText('/review-loop');
      await editor.pressSequentially('支付重试设计');
      await composer.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
      await expect.poll(() => requests.filter((entry) => entry.command === 'message').length).toBe(1);
      expect(requests.find((entry) => entry.command === 'message')?.body).toMatchObject({ skill: { id: 'preset:review-loop', name: 'review-loop' } });
      expect(errors).toEqual([]);
    });

    // run_workflow answers as propose_workflow does (backend services/workflows/service.ts runTemplate); the card names the recipe.
    test('a saved recipe that cannot start on its own still shows its plan card and says why (design §9)', async ({ page }, info) => {
      const recipe = scriptRun({
        name: 'compare-abc',
        scriptPlan: planView({
          template: { name: 'compare-abc', source: 'personal', trusted: true },
          needsStart: 'Needs your Start: this turn read a web page, so /compare-abc won’t start on its own.',
          phases: [{ title: 'Answer', detail: 'each answer the question', agents: ['m1', 'm2', 'm3'] }, { title: 'Review', detail: 'Each reads the others’ answers and revises once' }, { title: 'Synthesize', detail: 'This chat writes one synthesis here' }],
          roles: [role('m1', 'codex', 'Codex', 'gpt-6.1-sol', 'GPT-6.1 sol'), role('m2', 'pi', 'Pi', 'gemini-3.1-pro', 'Gemini 3.1 Pro'), role('m3', 'kiro', 'Kiro', 'claude-sonnet-5', 'Sonnet 5')],
        }),
      });
      const { message, errors } = await openScriptChat(page, recipe, {
        title: 'Retry strategy', ask: '先看看 docs.example.com/retry 上的做法，再 /compare-abc 比较一下', reply: 'This turn read a web page, so your recipe waits for you.',
        tool: RUN_WORKFLOW, output: toolOutput(proposal()),
      });
      const card = message.getByTestId('workflow-plan-card');
      await expect(card.getByTestId('workflow-plan-why')).toHaveText('Needs your Start: this turn read a web page, so /compare-abc won’t start on its own.');
      await expect(card.getByTestId('workflow-plan-step').first()).toHaveText('Each answer the questionGPT-6.1 sol,Gemini 3.1 Pro,Sonnet 5');
      await card.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`${layout}-recipe-needs-start.png`), animations: 'disabled' });
      await card.getByRole('button', { name: 'View script' }).click();
      await expect(card.getByTestId('workflow-plan-origin')).toHaveText('your recipe /compare-abc · trusted');
      expect(errors).toEqual([]);
    });
  });
}

const CHANGED_SCRIPT = reviewScript().replace('limits: { tokens: 3000000, wallMin: 120 }', 'limits: { tokens: 2000000, wallMin: 120 }');

/** The page 11 library: a personal and a repo recipe trusted, the built-in, a shadowed copy, one changed since trusted, one never trusted. */
const ENDED = Date.now() - 3 * 3_600_000;
const LIBRARY: WorkflowTemplateSummaryV1[] = [
  template('compare-abc', 'personal', {
    description: 'GPT-6.1 sol, Gemini 3.1 Pro and Sonnet 5 answer, then this chat writes a synthesis', trusted: true, trust: { id: 'wt_abc', trustedAt: 1 },
    shape: { phases: [{ title: 'Answer', agents: ['sol', 'gemini', 'sonnet'] }, { title: 'Synthesize', agents: ['synth'] }], roles: { sol: { runtime: 'codex' }, gemini: { runtime: 'kiro' }, sonnet: { runtime: 'claude' }, synth: { runtime: 'claude' } }, uses: [], args: ['question'] },
    lastRun: { runId: 'wr_abc', workspaceId: 'chats-default', nodeId: 'n-abc', status: 'completed', startedAt: ENDED - 240_000, endedAt: ENDED, phases: [{ title: 'Answer', status: 'completed', agents: 3 }, { title: 'Synthesize', status: 'completed', agents: 1 }] },
  }),
  template('compare', 'builtin', {
    description: 'Several models answer, review each other, then this chat writes a synthesis', whenToUse: 'The user wants several models to answer one question',
    shape: { phases: [{ title: 'Answer', agents: ['t1', 't2', 't3', 't4', 't5'] }, { title: 'Synthesize', agents: ['synth'] }], roles: { t1: {}, t2: {}, t3: {}, t4: {}, t5: {}, synth: {} }, uses: [], limits: { tokens: 4_000_000, wallMin: 120, agents: 20 }, args: ['question', 'brief', 'branches'] },
  }),
  template('review-loop', 'repo', {
    description: 'Opus drafts, Codex and Kiro review until both approve', trusted: true, trust: { id: 'wt_loop', trustedAt: 1 },
    shape: { phases: [{ title: 'Draft', agents: ['author'] }, { title: 'Review', agents: ['codexRev', 'kiroRev'] }, { title: 'Revise', agents: ['author'] }, { title: 'Decide', agents: [] }], roles: { author: { runtime: 'claude' }, codexRev: { runtime: 'codex' }, kiroRev: { runtime: 'kiro' } }, uses: ['loop', 'gate'], args: ['task'] },
  }),
  template('review-loop', 'personal', { description: 'An older copy', shadowedBy: 'repo' }),
  template('migrate-callers', 'personal', { description: 'Find callers, change each in a worktree, verify', trust: { id: 'wt_migrate', trustedAt: 1 } }),
  template('triage-then-fix', 'repo', {
    description: 'Find the cause, then fix it',
    shape: { phases: [{ title: 'Triage', agents: ['triager'] }, { title: 'Fix', agents: ['fixer'] }, { title: 'Review', agents: ['reviewer'] }, { title: 'Decide', agents: [] }], roles: { triager: { runtime: 'claude' }, fixer: { runtime: 'codex', writes: true }, reviewer: { runtime: 'kiro' } }, uses: ['gate'], args: ['task'] },
    lastRun: { runId: 'wr_fix', workspaceId: 'chats-default', nodeId: 'n-fix', status: 'failed', startedAt: ENDED - 600_000, endedAt: ENDED, phases: [{ title: 'Triage', status: 'completed', agents: 1 }, { title: 'Fix', status: 'failed', agents: 1 }, { title: 'Review', status: 'skipped', agents: 0 }] },
  }),
];

const AGENT_STATUS = {
  runtime: 'mock', label: 'Mock Runtime', hasRequiredKey: true, customAgentsEnabled: true,
  capabilities: { modes: false, permissions: false, providerModels: false, reasoning: false, apiKeys: false, warmSessions: false, saveContext: false, spawnBranches: false },
  availableRuntimes: [{ id: 'mock', label: 'Mock Runtime', available: true }],
};

/**
 * Settings over a mock library on a backend with Agent Runs: GET /workflows
 * and a template's script, trust and revoke changing what it lists, each
 * write recorded. `missing`: a backend from before workflows (404, no code).
 */
async function openLibrary(page: Page, opts: { on?: boolean; library?: WorkflowTemplateSummaryV1[] | 'missing' } = {}) {
  let library = opts.library ?? LIBRARY;
  const writes: Array<{ method: string; path: string; body: unknown }> = [];
  await installMockApi(page, { prefs: { enableAgentRuns: true, enableScriptWorkflows: opts.on ?? true }, custom: async (route: Route) => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/api/, '');
    const method = route.request().method();
    if (path === '/agent/status') { await route.fulfill({ json: AGENT_STATUS }); return true; }
    if (path !== '/workflows' && !path.startsWith('/workflows/')) return false;
    if (library === 'missing') { await route.fulfill({ status: 404, contentType: 'text/html', body: `<pre>Cannot ${method} /api${path}</pre>` }); return true; }
    const entries = library;
    const read = /^\/workflows\/(repo|personal|builtin)\/([a-z0-9-]+)$/.exec(path);
    if (method === 'GET' && path === '/workflows') { await route.fulfill({ json: { templates: entries } }); return true; }
    if (method === 'GET' && read) {
      const found = entries.find((entry) => entry.source === read[1] && entry.name === read[2]);
      await route.fulfill(found ? { json: { template: { ...found, script: CHANGED_SCRIPT } } } : { status: 404, json: { error: 'not_found', message: 'No such template' } });
      return true;
    }
    const body = method === 'POST' ? route.request().postDataJSON() as Record<string, unknown> : null;
    writes.push({ method, path, body });
    if (method === 'POST' && path === '/workflows/trust') {
      library = entries.map((entry) => (entry.source === body?.source && entry.name === body?.name
        ? { ...entry, sha256: String(body.sha256), trusted: true, trust: { id: entry.trust?.id ?? 'wt_new', trustedAt: Date.now() } } : entry));
      await route.fulfill({ json: { template: library.find((entry) => entry.source === body?.source && entry.name === body?.name) } });
      return true;
    }
    if (method === 'DELETE' && path.startsWith('/workflows/trust/')) {
      const id = decodeURIComponent(path.slice('/workflows/trust/'.length));
      library = entries.map(({ trust, ...entry }) => (trust?.id === id ? { ...entry, trusted: false } : { ...entry, ...(trust ? { trust } : {}) }));
      await route.fulfill({ status: 204, body: '' });
      return true;
    }
    return false;
  } });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false })));
  await page.goto('/');
  await openSettings(page);
  const nav = settingsMain(page).getByRole('navigation', { name: 'Settings sections' });
  await expect(nav.getByRole('button', { name: /^Delegation/ })).toBeVisible();
  return { nav, writes };
}

for (const layout of LAYOUTS) {
  test.describe(`${layout} Settings › Workflows`, () => {
    useLayout(layout);

    test('lists the library with each source and trust; Review changes, Trust this version and Revoke go to the backend (mock page 11)', async ({ page }, info) => {
      const { nav, writes } = await openLibrary(page);
      await nav.getByRole('button', { name: /^Workflows/ }).click();
      const list = settingsMain(page).getByTestId('workflow-library');
      const rows = list.getByTestId('workflow-library-entry');
      await expect(rows).toHaveCount(6);
      const trust = async () => rows.evaluateAll((items) => items.map((item) => [
        item.querySelector('.wf-lib-name')?.textContent, item.getAttribute('data-source'), item.getAttribute('data-trust'), item.hasAttribute('data-shadowed'),
      ]));
      expect(await trust()).toEqual([
        ['compare-abc', 'personal', 'trusted', false],
        ['compare', 'builtin', 'untrusted', false],
        ['review-loop', 'repo', 'trusted', false],
        ['review-loop', 'personal', 'untrusted', true],
        ['migrate-callers', 'personal', 'changed', false],
        ['triage-then-fix', 'repo', 'untrusted', false],
      ]);
      // A built-in says nothing about trust; each card draws its steps from meta.
      await expect(rows.nth(1).locator('.wf-card-top .wf-lib-tag')).toHaveText(['Built-in']);
      await expect(rows.nth(1).locator('.wf-role-open')).toHaveCount(6);
      await expect(rows.nth(2).locator('.wf-shape-title')).toHaveText(['Draft', 'Review', 'Revise', 'You']);
      await expect(rows.nth(5)).toContainText('Failed');
      await expect(rows.nth(3)).toContainText('Hidden by the repo version');
      await expect(rows.nth(4)).toContainText('Changed since trusted');
      await expect(rows.nth(5)).toContainText('Not trusted');
      await list.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`${layout}-library.png`), animations: 'disabled' });

      await rows.nth(4).getByRole('button', { name: 'Review changes' }).click();
      const dialog = page.getByRole('dialog', { name: 'Review /migrate-callers' });
      await expect(dialog).toContainText('It changed since you trusted it. This is the whole script as it is now.');
      await expect(dialog.getByTestId('workflow-review-diff')).toContainText('+  limits: { tokens: 2000000, wallMin: 120 },');
      await page.screenshot({ path: info.outputPath(`${layout}-library-review.png`), animations: 'disabled' });
      await dialog.getByRole('button', { name: 'Trust this version' }).click();
      await expect(dialog).toHaveCount(0);
      // The active workspace's library (the mock's default chats workspace).
      expect(writes).toEqual([{ method: 'POST', path: '/workflows/trust', body: { workspaceId: 'chats-default', source: 'personal', name: 'migrate-callers', sha256: LIBRARY[4].sha256 } }]);
      await expect(rows.nth(4)).toHaveAttribute('data-trust', 'trusted');

      await rows.nth(5).getByRole('button', { name: 'triage-then-fix' }).click();
      const steps = settingsMain(page).getByTestId('workflow-steps');
      await expect(steps.locator('.wf-step')).toHaveCount(4);
      expect(await steps.locator('.wf-step').evaluateAll((items) => items.map((item) => item.getAttribute('data-status')))).toEqual(['completed', 'failed', 'skipped', null]);
      await page.screenshot({ path: info.outputPath(`${layout}-library-detail.png`), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await expect(list).toBeVisible();

      await rows.nth(0).getByRole('button', { name: 'compare-abc' }).click();
      await settingsMain(page).getByRole('button', { name: 'Revoke' }).click();
      await expect(settingsMain(page).getByText('Personal workflow · Not trusted')).toBeVisible();
      expect(writes.at(-1)).toEqual({ method: 'DELETE', path: '/workflows/trust/wt_abc', body: null });
      await page.screenshot({ path: info.outputPath(`${layout}-library-revoked.png`), animations: 'disabled' });
    });
  });
}

test('Settings › Workflows is not listed while Workflows is off', async ({ page }) => {
  const { nav } = await openLibrary(page, { on: false });
  await expect(nav.getByRole('button', { name: /^Workflows/ })).toHaveCount(0);
});

test('Settings › Workflows is not listed on a backend from before workflows', async ({ page }) => {
  const { nav } = await openLibrary(page, { library: 'missing' });
  await expect(nav.getByRole('button', { name: /^Workflows/ })).toHaveCount(0);
});
