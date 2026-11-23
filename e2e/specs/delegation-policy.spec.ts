import { test, expect, type Route } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openSettings, openThreadFromSidebar, settingsMain } from '../fixtures/shell';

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
const CAPABILITIES = { modes: true, permissions: true, models: true, providerModels: false, reasoning: true, apiKeys: false, warmSessions: false, saveContext: false, spawnBranches: true };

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
    if (method === 'GET' && path === '/delegation-policies/workspace/d-ws') return json({ policy: saved });
    if (method === 'GET' && path === '/delegation-policies/user') return json({ policy: null });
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
  await expect(card.locator('.dp-line')).toHaveText([
    'Simple research → Codex GPT-6.1 Sol · Extra high · Ultrafast · Read-only',
    'Simple exec → Codex GPT-6.1 Sol · Extra high · Ultrafast · Git worktree',
  ]);
  await expect(card.locator('.gmeta')).toHaveText('New policy');
  await card.getByRole('button', { name: 'Confirm' }).click();
  await expect(card).toHaveAttribute('data-state', 'confirmed');
  await expect(card).toHaveText('Delegation policyThis workspaceSaved (version 1)');
  expect(confirms).toEqual(['/delegation-policy-drafts/dp_1/confirm']);

  await openSettings(page);
  const settings = settingsMain(page);
  await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Delegation', exact: true }).click();
  await settings.getByRole('radio', { name: 'This workspace' }).check();
  await expect(settings.getByText('Version 1')).toBeVisible();
  const profile = settings.getByRole('group', { name: 'Profile codex-quick' });
  await expect(profile.getByLabel('Model')).toHaveValue('openai.gpt-6.1-sol');
  await expect(profile.getByLabel('Reasoning')).toHaveValue('xhigh');
  await expect(profile.getByLabel('Speed')).toHaveValue('ultrafast');
  await expect(settings.getByRole('group', { name: 'Rule simple_exec' }).getByLabel('Access')).toHaveValue('git_worktree');
  await expect(settings.getByRole('radio', { name: 'Redirect' })).toBeChecked();
  await expect(settings.getByLabel('Runs at once per chat')).toHaveValue('3');
  expect(errors).toEqual([]);
});
