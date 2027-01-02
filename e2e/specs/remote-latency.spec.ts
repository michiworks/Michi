import { expect, test, type Locator, type Route } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { openSettings } from '../fixtures/shell';

/**
 * On a remote machine each read answers a tunnel round trip later. The mock
 * holds these reads for LATENCY_MS: a page opened again shows what it read
 * last time well before that, then reads again behind it. The first open
 * waits for the read; that is the one round trip a cold page may take.
 */
const LATENCY_MS = 1500;
/** Well under LATENCY_MS: only a page that kept its answer shows its content this soon. */
const AT_ONCE = { timeout: 700 };

const WORKSPACE = { workspace: { id: 'ws-r', name: 'Remote work', cwd: '/repo', created_at: 1 }, trees: [], nodes: [], edges: [], messages: [], contexts: [], artifacts: [] };
const SKILL = {
  id: 'library:review-pr', name: 'review-pr', description: 'Reviews a pull request.', origin: 'library',
  path: '/home/me/.michi/skills/review-pr/SKILL.md', userInvocable: true, modelInvocable: true, enabled: true,
};
const POLICY = {
  version: 1, scope: 'user', scopeId: 'local', revision: 1, updatedAt: 1, nativeSubagents: 'prompt',
  profiles: { quick: { runtimeId: 'codex' } },
  rules: [{ taskClass: 'simple_research', profile: 'quick', access: 'read_only' }],
};
const CAPABILITIES = { modes: true, permissions: true, models: true, providerModels: false, reasoning: true, apiKeys: false, warmSessions: false, saveContext: false, spawnBranches: true };

async function custom(route: Route): Promise<boolean> {
  const path = new URL(route.request().url()).pathname.replace(/^.*\/api/, '');
  const json = async (body: unknown) => { await route.fulfill({ json: body }); return true; };
  if (path === '/agent/status') return json({ runtime: 'claude', label: 'Claude Code', hasRequiredKey: true, customAgentsEnabled: true, capabilities: CAPABILITIES });
  if (path.startsWith('/delegation-policies-view/')) {
    return json({ version: 1, policy: path.endsWith('/user') ? POLICY : null, usage: { version: 1, days: 7, byTaskClass: {} }, inherited: null });
  }
  return false;
}

test('Settings pages opened again show what they read last time at once', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false, reduceMotion: true }));
    localStorage.setItem('michi:migrated', '1');
  });
  await installMockApi(page, {
    workspaces: [WORKSPACE], skills: [SKILL], prefs: { enableAgentRuns: true }, custom,
    latency: { ms: LATENCY_MS, match: /^\/(skills|delegation-policies-view)(\/|$)/ },
  });
  await page.goto('/');
  const settings = await openSettings(page);
  const open = (name: string) => settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name, exact: true }).click();
  const skill: Locator = settings.getByRole('region', { name: /^Library/ }).getByRole('button', { name: 'review-pr', exact: true });
  const route: Locator = settings.getByRole('button', { name: 'Simple research' });
  const cold = { timeout: LATENCY_MS * 4 };

  await open('Skills');
  await expect(skill).toBeVisible(cold);
  await open('Agents');
  await expect(route).toBeVisible(cold);

  await open('Skills');
  await expect(skill).toBeVisible(AT_ONCE);
  await open('Agents');
  await expect(route).toBeVisible(AT_ONCE);
  await expect(settings.getByRole('status', { name: 'Loading' })).toHaveCount(0);
});
