import { expect, test } from '@playwright/test';
import { installMockApi, sseBody } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';
import { composerModels, runtimeCapabilities } from '../fixtures/composerModels';

for (const { streaming, width } of [{ streaming: false, width: 1440 }, { streaming: true, width: 1440 }, { streaming: true, width: 390 }]) {
  test(`model selection survives sync and reload (${streaming ? 'streaming' : 'idle'}, ${width}px)`, async ({ page }) => {
    // Two cold app boots (open, then reload) take about 15s alone and twice that beside other specs.
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: 900 });
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const node = { id: 'chat', workspace_id: 'ws', tree_id: 'tree', title: 'Model selection',
      kind: 'chat', status: 'idle', runtime_id: 'codex', model_id: 'gpt-5.4', reasoning: 'medium',
      acp_session_id: 'native-chat', pending_model_change: null as string | null, created_at: 1 };
    const workspace = { workspace: { id: 'ws', name: 'Models', cwd: '/tmp', active_tree_id: 'tree', created_at: 1 },
      trees: [{ id: 'tree', workspace_id: 'ws', root_node_id: 'chat', created_at: 1, last_active_at: 1 }],
      nodes: [node], edges: [], messages: [], contexts: [] };
    let changed!: () => void;
    const change = new Promise<void>(resolve => { changed = resolve; });
    const picks: Array<{ modelId?: string; reasoning?: string; defer?: boolean }> = [];
    await installMockApi(page, {
      workspaces: [workspace],
      backgroundFeed: async connection => {
        if (connection === 1) {
          await change;
          return `event: workspace_structure_changed\ndata: ${JSON.stringify({ epoch: 'models', seq: 1,
            changes: [{ entity: 'node', op: 'updated', workspaceId: 'ws', treeId: 'tree', nodeId: 'chat' }] })}\n\n`;
        }
        return ': keepalive\n\n';
      },
      custom: async route => {
        const url = new URL(route.request().url());
        const path = url.pathname.replace(/^.*\/api/, '');
        let json: unknown;
        if (path === '/chats/chat/message' && streaming) {
          await held;
          await route.fulfill({ contentType: 'text/event-stream', body: sseBody([
            { event: 'chunk', data: { text: 'Finished.' } }, { event: 'done', data: { persisted: true } },
          ]) });
          return true;
        }
        if (path === '/persistence/capabilities') json = { protocolVersion: 2, authoritativeTurnPersistence: true,
          durableNodePrerequisite: true, explicitCommands: true, backgroundWorkspaceSync: true, legacySyncAccepted: true };
        else if (path === '/agent/status') json = { runtime: 'codex', label: 'Codex', model: 'gpt-5.4', reasoning: 'medium',
          hasRequiredKey: true, capabilities: runtimeCapabilities('codex'), availableRuntimes: [{ id: 'codex', label: 'Codex', available: true }] };
        else if (path === '/workspaces/ws') json = workspace;
        else if (path === '/chats/chat/set-model') {
          const pick = route.request().postDataJSON();
          picks.push(pick);
          // As queueChatModelChange does: the running model with no other effort drops the queued change.
          const reasoning = pick.reasoning ?? null;
          node.pending_model_change = pick.modelId === node.model_id && (reasoning === null || reasoning === node.reasoning) ? null
            : JSON.stringify({ runtimeId: 'codex', modelId: pick.modelId ?? 'gpt-5.3-codex', reasoning, source: 'user' });
          json = { ok: true, currentModelId: node.model_id, reasoning: node.reasoning,
            pendingModelChange: node.pending_model_change && JSON.parse(node.pending_model_change) };
        } else return false;
        await route.fulfill({ json });
        return true;
      },
    });
    for (const endpoint of ['models', 'runtime-catalog']) {
      await page.route(`**/api/agent/${endpoint}*`, async route => route.fulfill({ json: {
        models: composerModels.codex, providers: [], capabilities: runtimeCapabilities('codex'), sanitizedModel: null } }));
    }
    try {
      await page.goto('/');
      const openChat = async () => {
        if (width === 390) await page.getByRole('button', { name: 'Open sidebar', exact: true }).click();
        await page.getByTestId('workspace-row-ws').getByText('Model selection', { exact: true }).click();
        // The phone composer shows its toolbar once the field has focus.
        if (width === 390) await page.locator(COMPOSER_EDITOR).first().click();
      };
      await openChat();
      const trigger = page.getByRole('button', { name: /^Model settings:/ }).first();
      await expect(trigger).toHaveAttribute('aria-label', /gpt-5\.4/i);
      if (streaming) {
        await page.locator(COMPOSER_EDITOR).first().fill('Hold this reply');
        await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Stop stream', exact: true })).toBeVisible();
        if (width === 390) await page.locator(COMPOSER_EDITOR).first().click();
      }
      node.pending_model_change = JSON.stringify({ runtimeId: 'codex', modelId: 'gpt-5.3-codex', reasoning: 'high', source: 'agent' });
      changed();
      await expect(trigger).toHaveAttribute('aria-label', /gpt-5\.3[- ]codex/i);
      // The chip shows the next message's model; its name tells it from the reply's.
      await expect(trigger).toHaveAttribute('aria-label', /Next message: .*gpt-5\.3[- ]codex.*This reply: .*gpt-5\.4/i);
      if (streaming) await expect(trigger).not.toHaveAttribute('aria-disabled', 'true');
      await trigger.click();
      await expect(trigger).toHaveAttribute('aria-label', /High effort/);
      // A phone's picker lists its models one tap further.
      if (width === 390) await page.getByRole('button', { name: /Select model:/ }).click();
      await page.getByRole('menuitemradio', { name: /^GPT-5.4/ }).click();
      await expect.poll(() => picks).toEqual([{ modelId: 'gpt-5.4', defer: true }]);
      await expect(trigger).toHaveAttribute('aria-label', /gpt-5\.4/i);
      release();
      if (streaming) await expect(page.getByRole('button', { name: 'Stop stream', exact: true })).toHaveCount(0);
      await page.reload();
      await openChat();
      await expect(trigger).toHaveAttribute('aria-label', /gpt-5\.4/i);
      // Picking the running model again clears the queued change, so it keeps its own effort (05A).
      await expect(trigger).toHaveAttribute('aria-label', /Medium effort/);
    } finally { release(); changed(); }
  });
}
