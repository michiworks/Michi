import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AcpAgentRuntime } from 'michi-runtime/internal/adapters/kiro/AcpAgentRuntime';
import type { AgentRunToolSessionBinding } from 'michi-runtime/internal/contract/tools';
import { RUNTIME_FACTORIES } from '../src/agents/runtimeFactories';
import { McpSlotRegistry, buildMcpServerForSlot, type McpSlot } from '../src/services/mcpServer';
import { michiTestHost } from './helpers/michiTestHost';
import { runOwner } from './helpers/owners';

function tools(slot: McpSlot): string[] {
  const server = buildMcpServerForSlot(slot);
  const names = Object.keys((server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools);
  void server.close();
  return names;
}

for (const runtimeId of ['kiro', 'crew']) {
  test(`${runtimeId}: enabled tools are discoverable at session creation and invoke only for the bound chat`, async t => {
    const previousEngine = process.env.MICHI_KIRO_ENGINE;
    process.env.MICHI_KIRO_ENGINE = 'v2';
    t.after(() => {
      if (previousEngine === undefined) delete process.env.MICHI_KIRO_ENGINE;
      else process.env.MICHI_KIRO_ENGINE = previousEngine;
    });
    let enabled = true;
    const seen: Readonly<AgentRunToolSessionBinding>[] = [];
    const registry = new McpSlotRegistry();
    const runtime = RUNTIME_FACTORIES.find(factory => factory.id === runtimeId)!.create({
      host: michiTestHost(), mcpRegistry: registry, defaultCwd: '/tmp',
      bridge: { agentRunToolsForSession: binding => {
        seen.push(binding);
        return { invoke: async () => ({ parent: binding.nodeId }) };
      } },
    }) as AcpAgentRuntime;
    const internal = runtime as any;
    t.after(() => runtime.shutdown());
    internal.runtimeOptions.customAgents = () => enabled;
    internal.warmNextSession = () => {};
    let native = 0;
    let loads = 0;
    const client = {
      newSession: async () => {
        const slot = slots.at(-1)!;
        assert.ok(tools(slot).includes('spawn_agent'), 'tools/list before session/new finishes');
        await assert.rejects(slot.agentRuns!.invoke('spawn_agent', {}), /bound workspace/);
        return { sessionId: `native-${++native}` };
      },
      loadSession: async () => { loads += 1; return {}; },
      isAlive: () => true,
      setMode: async () => {},
    };
    const slots: McpSlot[] = [];
    const create = registry.create.bind(registry);
    t.mock.method(registry, 'create', (...args: Parameters<typeof create>) => {
      const slot = create(...args); slots.push(slot); return slot;
    });
    t.mock.method(runtime, 'ensureClient', async () => client as never);
    const session = await runtime.newSession({ sessionId: 'chat-1', cwd: '/tmp',
      workspaceId: 'workspace-1', ownerUserId: 'user-1' });
    const slot = registry.get(runtime.getBinding(session.id)!.slotId!)!;
    assert.deepEqual(await slot.agentRuns!.invoke('spawn_agent', {}), { parent: 'chat-1' });
    assert.deepEqual(seen.at(-1), {
      runtimeId, sessionId: session.nativeSessionId, owner: session.owner,
      workspaceId: 'workspace-1', ownerUserId: 'user-1', nodeId: 'chat-1',
    });
    enabled = false;
    assert.equal(tools(slot).includes('spawn_agent'), false);
    await assert.rejects(slot.agentRuns!.invoke('spawn_agent', {}), /disabled/);
    await runtime.refreshAgentRunTools(session.nativeSessionId!);
    assert.equal(loads, 1);
    enabled = true;
    await runtime.refreshAgentRunTools(session.nativeSessionId!);
    assert.equal(loads, 2);
    assert.ok(tools(slot).includes('spawn_agent'));
    for (const current of slots) await registry.dispose(current.slotId);
  });
}

test('Kiro Run creation and native resume retain allowed delegation tools and the exact Attempt owner', async t => {
  const previousEngine = process.env.MICHI_KIRO_ENGINE;
  process.env.MICHI_KIRO_ENGINE = 'v2';
  t.after(() => {
    if (previousEngine === undefined) delete process.env.MICHI_KIRO_ENGINE;
    else process.env.MICHI_KIRO_ENGINE = previousEngine;
  });
  const registry = new McpSlotRegistry();
  const seen: Readonly<AgentRunToolSessionBinding>[] = [];
  const runtime = RUNTIME_FACTORIES.find(factory => factory.id === 'kiro')!.create({
    host: michiTestHost(), mcpRegistry: registry, defaultCwd: '/tmp',
    bridge: { agentRunToolsForSession: binding => {
      seen.push(binding);
      return { invoke: async () => ({ attempt: binding.owner.key }) };
    } },
  }) as AcpAgentRuntime;
  const internal = runtime as any;
  t.after(() => runtime.shutdown());
  internal.runtimeOptions.customAgents = () => true;
  t.mock.method(runtime, 'ensureClient', async () => ({
    newSession: async () => ({ sessionId: 'native-run' }),
    loadSession: async () => ({}),
  }) as never);
  const owner = runOwner('run-1', 'attempt-1');
  const options = { sessionId: 'attempt-1', owner, cwd: '/tmp', workspaceId: 'workspace-1',
    ownerUserId: 'user-1', toolProfile: { allowedToolNames: ['check_agent'] } };
  const created = await runtime.newSession(options);
  const slot = registry.get(runtime.getBinding(created.id)!.slotId!)!;
  assert.ok(tools(slot).includes('check_agent'));
  assert.ok(!tools(slot).includes('spawn_agent'));
  await slot.agentRuns!.invoke('check_agent', { runId: 'child' });
  assert.deepEqual(seen.at(-1)?.owner, owner);
  assert.equal(seen.at(-1)?.nodeId, null);
  const { slotId: oldSlot } = runtime.getBinding(created.id)!;
  await runtime.rebindRunSession({ ...runtime.getBinding(created.id)!, slotId: undefined });
  const restored = registry.get(runtime.getBinding(created.id)!.slotId!)!;
  assert.notEqual(restored.slotId, oldSlot);
  assert.ok(tools(restored).includes('check_agent'));
  await restored.agentRuns!.invoke('check_agent', { runId: 'child' });
  assert.deepEqual(seen.at(-1)?.owner, owner);
  await registry.dispose(slot.slotId);
  await registry.dispose(restored.slotId);
});

test('Kiro v3 refreshes a shared catalog through the close/load path that preserves session settings', async t => {
  let enabled = false;
  const registry = new McpSlotRegistry();
  const runtime = new AcpAgentRuntime({
    engine: 'v3', host: michiTestHost(), mcpSlots: registry, customAgents: () => enabled,
    bridge: { agentRunToolsForSession: () => ({ invoke: async () => ({ ok: true }) }) },
  });
  t.after(() => runtime.shutdown());
  let reopened = 0;
  const client = {
    newSession: async () => ({ sessionId: 'shared-native' }),
    isAlive: () => true,
    reopenWithPolicyPresets: async (id: string) => { assert.equal(id, 'shared-native'); reopened += 1; },
    loadSession: async () => { throw new Error('must close before reloading a live v3 session'); },
  };
  t.mock.method(runtime, 'ensureClient', async () => client as never);
  t.mock.method(runtime, 'warmNextSession', () => {});
  const session = await runtime.newSession({ sessionId: 'shared-chat', cwd: '/tmp', workspaceId: 'workspace' });
  const slot = registry.get(runtime.getBinding(session.id)!.slotId!)!;
  assert.equal(tools(slot).includes('spawn_agent'), false);
  enabled = true;
  await runtime.refreshAgentRunTools(session.nativeSessionId!);
  assert.equal(reopened, 1);
  assert.equal(tools(slot).includes('spawn_agent'), true);
  await registry.dispose(slot.slotId);
});
