import { test, expect, type Route } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { COMPOSER_EDITOR, composerEditor, openSettings, openThreadFromSidebar, settingsMain } from '../fixtures/shell';

/**
 * A delegation policy the agent proposed, browser-side: its card under the
 * reply says what each rule sends where, Confirm saves it, and Settings ›
 * Delegation shows it for this workspace. The backend is mocked: the draft
 * and the policies live in this spec.
 */

const PROPOSE = 'mcp____michi_internal____propose_delegation_policy';
const POLICY = {
  nativeSubagents: 'redirect',
  profiles: { 'codex-quick': { runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol', reasoning: 'xhigh', serviceTier: 'ultrafast' } },
  rules: [
    { taskClass: 'simple_research', profile: 'codex-quick', access: 'read_only', when: 'One clear question, nothing to change' },
    { taskClass: 'simple_exec', profile: 'codex-quick', access: 'git_worktree' },
  ],
  limits: { maxConcurrentPerChat: 3 },
};
const draft = (status: string) => ({
  version: 1, id: 'dp_1', nodeId: 'd-chat', scope: 'workspace', scopeId: 'd-ws', policy: POLICY, baseRevision: null, status, createdAt: 1, resolvedAt: null,
});
const proposeOutput = JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({
  version: 1, status: 'delegation_policy_proposed', draftId: 'dp_1', scope: 'workspace', scopeId: 'd-ws', policy: POLICY, current: null,
}) }] });

const node = (id: string, title: string) => ({ id, workspace_id: 'd-ws', tree_id: 'd-tree', kind: 'chat', title, runtime_id: 'claude', status: 'idle', created_at: 1 });
const WORKSPACE = {
  workspace: { id: 'd-ws', name: 'Delegation', active_tree_id: 'd-tree', created_at: 1 },
  trees: [{ id: 'd-tree', workspace_id: 'd-ws', root_node_id: 'd-chat', name: 'Sub-agents', created_at: 1, last_active_at: 1 }],
  nodes: [node('d-chat', 'Sub-agents')],
  edges: [],
  contexts: [],
  messages: [
    { id: 'd-ask', node_id: 'd-chat', role: 'user', seq: 1, content: 'Send simple research and execution to Codex sol 6.1, xhigh, ultrafast.' },
    {
      id: 'd-answer', node_id: 'd-chat', role: 'assistant', seq: 2, content: 'Here is the policy for this workspace.',
      tool_calls: JSON.stringify([{ id: 'toolu_d1', title: PROPOSE, status: 'completed', kind: 'tool', inputJson: '{}', output: proposeOutput }]),
      blocks: JSON.stringify([
        { id: 'b0', kind: 'tool', toolCallId: 'toolu_d1', section: 'answer', rawOffset: 0 },
        { id: 'b1', kind: 'answer', rawText: 'Here is the policy for this workspace.' },
      ]),
    },
  ],
};

const SOL = {
  id: 'openai.gpt-6.1-sol', label: 'GPT-6.1 Sol', supportsReasoning: true, supportedReasoningLevels: ['low', 'medium', 'high', 'xhigh'],
  serviceTiers: [{ id: 'ultrafast', name: 'Ultrafast' }],
};
/** What GET /delegation-policies-view answers for a scope with this policy (or none) and no Runs. */
const view = (policy: unknown) => ({ version: 1, policy, usage: { version: 1, days: 7, byTaskClass: {} }, inherited: null });
const CAPABILITIES = { modes: true, permissions: true, models: true, providerModels: false, reasoning: true, apiKeys: false, warmSessions: false, saveContext: false, spawnBranches: true };

test('long notes leave the policy row label readable on a phone', async ({ page }) => {
  const guidance = '调研时只查资料和代码，回报结论与依据。'.repeat(8);
  await page.setViewportSize({ width: 390, height: 844 });
  await installMockApi(page, { workspaces: [WORKSPACE], custom: async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/agent/status') {
      await route.fulfill({ json: { runtime: 'claude', label: 'Claude Code', hasRequiredKey: true, customAgentsEnabled: true, capabilities: CAPABILITIES } });
      return true;
    }
    if (path !== '/api/delegation-policies-view/user') return false;
    await route.fulfill({ json: view({ version: 1, scope: 'user', revision: 1, ...POLICY, guidance }) });
    return true;
  } });
  await page.goto('/');
  const settings = await openSettings(page);
  await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Delegation', exact: true }).click();
  await settings.getByRole('radio', { name: 'Your defaults' }).check();
  const label = settings.getByRole('button', { name: 'Notes for the agent', exact: true });
  const preview = settings.getByText(guidance, { exact: true });
  await expect(preview).toBeVisible();
  expect(await label.evaluate(button => {
    const text = document.createRange();
    text.selectNodeContents(button);
    return text.getClientRects().length;
  })).toBe(1);
  expect(await preview.evaluate(element => element.clientWidth < element.scrollWidth)).toBe(true);
  await label.click();
  await expect(settings.getByRole('textbox', { name: 'Notes for the agent' })).toHaveValue(guidance);
});

test('a proposed delegation policy is confirmed from its card and shows in Settings › Delegation', async ({ page }) => {
  let status = 'pending';
  let saved: Record<string, unknown> | null = null;
  const confirms: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const custom = async (route: Route): Promise<boolean> => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^.*\/api/, '');
    const method = route.request().method();
    const json = async (body: unknown) => { await route.fulfill({ json: body }); return true; };
    if (path === '/agent/status') {
      return json({
        runtime: 'claude', label: 'Claude Code', hasRequiredKey: true, customAgentsEnabled: true, capabilities: CAPABILITIES,
        availableRuntimes: [{ id: 'claude', label: 'Claude Code', available: true }, { id: 'codex', label: 'Codex', available: true }],
      });
    }
    if (path === '/agent/runtime-catalog') {
      const codex = url.searchParams.get('runtime') === 'codex';
      return json({ models: codex ? [SOL] : [], providers: [], capabilities: CAPABILITIES });
    }
    if (method === 'GET' && path === '/delegation-policy-drafts/dp_1') return json({ draft: draft(status), current: null });
    if (method === 'POST' && path === '/delegation-policy-drafts/dp_1/confirm') {
      confirms.push(path);
      status = 'confirmed';
      saved = { version: 1, scope: 'workspace', scopeId: 'd-ws', revision: 1, updatedAt: 2, ...POLICY };
      return json({ draft: draft(status), policy: saved });
    }
    if (method === 'GET' && path === '/delegation-policies-view/workspace/d-ws') return json(view(saved));
    if (method === 'GET' && path === '/delegation-policies-view/user') return json(view(null));
    if (path === '/agents') return json({ definitions: [] });
    if (path === '/agent-runs') return json({ runs: [] });
    if (path === '/agent-runs/subscribe') { await route.fulfill({ contentType: 'text/event-stream', body: ': keepalive\n\n' }); return true; }
    return false;
  };
  await installMockApi(page, { workspaces: [WORKSPACE], custom });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false })));
  await page.goto('/');
  await openThreadFromSidebar(page, 'Sub-agents');

  const card = page.locator('[data-msg-id="d-answer"]').getByTestId('delegation-policy-card');
  await expect(card).toHaveAttribute('data-state', 'pending');
  await expect(card.getByTestId('delegation-rule')).toHaveCount(2);
  await expect(card.locator('.dp-tag')).toHaveText(['Simple research', 'Simple exec']);
  await expect(card.locator('.dp-model')).toHaveText(['GPT-6.1 Sol', 'GPT-6.1 Sol']);
  await expect(card.locator('.dp-line').first().locator('.mm-pill')).toHaveText(['Extra high', 'Ultrafast', 'Read-only']);
  await expect(card.locator('.dp-line').last().locator('.mm-pill')).toHaveText(['Extra high', 'Ultrafast', 'worktree']);
  await expect(card.locator('.gmeta')).toHaveCount(0);
  await card.getByRole('button', { name: 'Save rules' }).click();
  await expect(card).toHaveAttribute('data-state', 'confirmed');
  await expect(card.locator('.title')).toHaveText('Delegation saved · Simple research → Codex GPT-6.1 Sol +1');
  await expect(card.locator('.gone')).toHaveText('v1');
  expect(confirms).toEqual(['/delegation-policy-drafts/dp_1/confirm']);

  await openSettings(page);
  const settings = settingsMain(page);
  await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Delegation', exact: true }).click();
  await settings.getByRole('radio', { name: 'This workspace' }).check();
  await expect(settings.getByRole('button', { name: 'Simple research' })).toBeVisible();
  await expect(settings.getByRole('radio', { name: 'Use routes' })).toBeChecked();
  await expect(settings.getByText('3 at once', { exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Simple exec' }).click();
  await expect(settings.getByRole('heading', { level: 1, name: 'Simple exec' })).toBeVisible();
  await expect(settings.getByLabel('Model')).toHaveValue('openai.gpt-6.1-sol');
  await expect(settings.getByRole('radio', { name: 'Extra high' })).toBeChecked();
  await expect(settings.getByRole('switch', { name: 'Ultrafast' })).toHaveAttribute('aria-checked', 'true');
  await expect(settings.getByRole('radio', { name: 'Whole workspace' })).toBeChecked();
  await settings.locator('.settings-history__back').click();
  await expect(settings.getByRole('button', { name: 'Simple exec' })).toBeFocused();
  expect(errors).toEqual([]);
});

test('with agent leaves the scope’s words in a chat’s composer, focused, and closes Settings', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const chatPolicy = { version: 1, scope: 'chat', scopeId: 'd-chat', revision: 4, updatedAt: 2, ...POLICY };
  const custom = async (route: Route): Promise<boolean> => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^.*\/api/, '');
    const json = async (body: unknown) => { await route.fulfill({ json: body }); return true; };
    if (path === '/agent/status') {
      return json({
        runtime: 'claude', label: 'Claude Code', hasRequiredKey: true, customAgentsEnabled: true, capabilities: CAPABILITIES,
        availableRuntimes: [{ id: 'claude', label: 'Claude Code', available: true }, { id: 'codex', label: 'Codex', available: true }],
      });
    }
    if (path === '/agent/runtime-catalog') {
      const codex = url.searchParams.get('runtime') === 'codex';
      return json({ models: codex ? [SOL] : [], providers: [], capabilities: CAPABILITIES });
    }
    if (path === '/delegation-policies-view/chat/d-chat') return json(view(chatPolicy));
    if (path === '/delegation-policies-view/workspace/d-ws' || path === '/delegation-policies-view/user') return json(view(null));
    if (path === '/agents') return json({ definitions: [] });
    if (path === '/agent-runs') return json({ runs: [] });
    if (path === '/agent-runs/subscribe') { await route.fulfill({ contentType: 'text/event-stream', body: ': keepalive\n\n' }); return true; }
    return false;
  };
  await installMockApi(page, { workspaces: [WORKSPACE], custom });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false })));
  await page.goto('/');
  await openThreadFromSidebar(page, 'Sub-agents');
  const own = composerEditor(page.locator('[data-node-id="d-chat"]'));
  await own.click();
  await page.keyboard.type('Keep this');

  const delegation = async () => {
    const settings = await openSettings(page);
    await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Delegation', exact: true }).click();
    return settings;
  };
  // This chat's policy: its own composer, under what it held.
  let settings = await delegation();
  await settings.getByRole('radio', { name: 'This chat' }).check();
  await settings.getByRole('button', { name: 'Change with agent' }).click();
  await expect(settingsMain(page)).toBeHidden();
  await expect(own).toBeFocused();
  await expect(own).toHaveText(/^Keep this\s*Change delegation for this chat:$/);

  // This workspace has none: a new chat in it.
  settings = await delegation();
  await settings.getByRole('radio', { name: 'This workspace' }).check();
  await settings.getByRole('button', { name: 'Create with agent' }).click();
  await expect(settingsMain(page)).toBeHidden();
  const typing = page.locator(`${COMPOSER_EDITOR}:focus`);
  await expect(typing).toHaveText(/^Set up delegation for this workspace:\s*$/);
  await expect(page.locator('[data-node-id="d-chat"]').locator(`${COMPOSER_EDITOR}:focus`)).toHaveCount(0);
  expect(errors).toEqual([]);
});
