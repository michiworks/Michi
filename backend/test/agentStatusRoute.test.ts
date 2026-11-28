// Must stay first: agentConfig would otherwise persist these fixtures to ~/.michi/config.json.
import './isolatedConfigDir';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';

import { chooseSanitizedModel, setupAgentRoutes } from '../src/routes/agent';
import { registerRuntime } from '../src/agents/registry';
import { RUNTIME_FACTORIES } from '../src/agents/runtimeFactories';
import { PiRuntime } from '../src/agents/pi/PiRuntime';
import { AcpAgentRuntime } from 'michi-runtime/internal/adapters/kiro/AcpAgentRuntime';
import { ClaudeRuntime } from 'michi-runtime/internal/adapters/claude/ClaudeRuntime';
import { CodexRuntime } from 'michi-runtime/internal/adapters/codex/CodexRuntime';
import type { CodexAppServerClient } from 'michi-runtime/internal/adapters/codex/CodexAppServerClient';
import type { AgentRuntime, AgentRuntimeOption, ModelInfo } from '../src/agents/types';
import type { AgentToolBridge } from '../src/agents/toolBridge';
import type { McpSlotRegistry } from '../src/services/mcpServer';
import { claudeTestOptions } from './helpers/claudeTestOptions';
import { codexTestOptions } from './helpers/codexTestOptions';
import { michiTestHost } from './helpers/michiTestHost';

describe('chooseSanitizedModel', () => {
  const models: ModelInfo[] = [
    { id: 'claude-opus-5-5[1m]', isDefault: true },
    { id: 'claude-opus-5[1m]' },
    { id: 'claude-sonnet-5' },
  ];
  const aliases: Record<string, string> = { opus: 'claude-opus-5[1m]', haiku: 'claude-haiku-4-5' };
  const canonicalize = (id: string) => aliases[id] ?? id;

  test('maps a legacy alias onto the same model instead of the default', () => {
    assert.equal(chooseSanitizedModel(models, 'opus', canonicalize), 'claude-opus-5[1m]');
  });

  test('leaves the persisted id alone when the catalog is empty', () => {
    assert.equal(chooseSanitizedModel([], 'opus', canonicalize), null);
  });
});

describe('/agent/status runtime options', () => {
  const bridge: AgentToolBridge = { spawnBranches: async () => [], saveContext: () => null, updateContext: () => null };
  const mcpRegistry = { create: () => ({ slotId: 'slot-status' }), dispose: async () => {}, get: () => undefined } as unknown as McpSlotRegistry;
  const codexClient = {
    onServerRequest: () => {}, onExit: () => {}, ensureStarted: async () => {}, shutdown: async () => {},
  } as unknown as CodexAppServerClient;
  const created: AgentRuntime[] = [];
  let server: ReturnType<typeof express.application.listen>;
  let options: AgentRuntimeOption[] = [];
  let base = '';

  function viaFactory(id: string): AgentRuntime {
    const factory = RUNTIME_FACTORIES.find((candidate) => candidate.id === id);
    assert.ok(factory, `${id} factory registered`);
    return factory.create({ bridge, mcpRegistry, mcpPort: 0, defaultCwd: '/tmp/michi-status-route', host: michiTestHost() });
  }

  before(async () => {
    const pi = new PiRuntime(bridge);
    pi.listProviders = async () => [];
    // Kiro v3 with no connected client: its live compact slot is invisible, which must not hide /compact.
    const kiro = new AcpAgentRuntime({ bridge, defaultCwd: '/tmp/michi-status-route', engine: 'v3', host: michiTestHost() });
    created.push(kiro, pi, viaFactory('crew'), viaFactory('antigravity'),
      new ClaudeRuntime({ ...claudeTestOptions(), bridge, mcpSlots: mcpRegistry }),
      new CodexRuntime({ ...codexTestOptions(), bridge, mcpSlots: mcpRegistry }, { client: codexClient }));
    for (const runtime of created) {
      runtime.checkAvailability = () => ({ available: true });
      registerRuntime(runtime);
    }
    const app = express();
    app.use(express.json());
    app.use('/api', setupAgentRoutes());
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    const response = await fetch(`${base}/agent/status`);
    options = ((await response.json()) as { availableRuntimes: AgentRuntimeOption[] }).availableRuntimes;
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    await Promise.all(created.map((runtime) => runtime.shutdown()));
  });

  test('marks only the runtimes without a compact command', () => {
    const flagged = (id: string) => options.find((option) => option.id === id);
    for (const id of ['antigravity']) assert.equal(flagged(id)?.compactCommand, false, id);
    for (const id of ['kiro', 'claude', 'codex', 'crew', 'pi']) {
      assert.ok(flagged(id), `${id} listed`);
      assert.equal('compactCommand' in flagged(id)!, false, id);
    }
  });

  // A client switching the default runtime shows these before status reloads.
  test('names the provider, model and effort status reports once each runtime is the default', async () => {
    assert.equal(options.find(({ id }) => id === 'codex')?.defaultReasoning, 'xhigh');
    for (const id of ['codex', 'claude', 'pi']) {
      const option = options.find((candidate) => candidate.id === id)!;
      const saved = await fetch(`${base}/agent/options`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ runtime: id }),
      });
      assert.equal(saved.status, 200, id);
      const status = await (await fetch(`${base}/agent/status`)).json() as { runtime: string; provider?: string; model?: string; reasoning?: string };
      assert.equal(status.runtime, id);
      assert.deepEqual(
        { provider: status.provider, model: status.model, reasoning: status.reasoning },
        { provider: option.defaultProvider, model: option.defaultModel, reasoning: option.defaultReasoning }, id);
    }
  });
});
