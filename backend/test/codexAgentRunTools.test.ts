import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { ResultBundleV1 } from 'michi-shared';
import { CodexSession, type CodexSessionDeps } from 'michi-runtime/internal/adapters/codex/CodexSession';
import type { CodexAppServerClient } from 'michi-runtime/internal/adapters/codex/CodexAppServerClient';
import {
  AGENT_RUN_TOOL_NAMES,
  isRunExternalTool,
  type AgentRunToolSessionBinding,
  type AgentToolBridge,
  type RunWorkerToolProfile,
} from 'michi-runtime/internal/contract/tools';
import { McpSlotRegistry, buildMcpServerForSlot } from '../src/services/mcpServer';
import { michiTestHost } from './helpers/michiTestHost';
import { runOwner } from './helpers/owners';

/** A chat's Agent Run tools: the external tools are a Run's own (mcpServer.ts registerAgentRunTools). */
const CHAT_AGENT_RUN_TOOL_NAMES = AGENT_RUN_TOOL_NAMES.filter(name => !isRunExternalTool(name));

function fixture(t: TestContext, bridge: AgentToolBridge, overrides: Partial<CodexSessionDeps> = {}) {
  const registry = new McpSlotRegistry();
  const session = new CodexSession({
    nodeId: 'chat-1',
    threadId: 'native-thread-1',
    cwd: '/tmp',
    workspaceId: 'workspace-1',
    ownerUserId: 'user-1',
    client: { request: async () => ({}) } as unknown as CodexAppServerClient,
    host: michiTestHost(),
    mcpRegistry: registry,
    bridge,
    ...overrides,
  });
  t.after(() => session.dispose());
  const connect = async (slotId = session.createMcpSlot()) => {
    const slot = registry.get(slotId);
    assert.ok(slot);
    const server = buildMcpServerForSlot(slot);
    const client = new Client({ name: 'codex-agent-run-tools-test', version: '1' });
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    t.after(async () => { await client.close(); await server.close(); });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return client;
  };
  return { session, registry, connect };
}

async function runToolNames(client: Client): Promise<string[]> {
  if (!client.getServerCapabilities()?.tools) return [];
  return (await client.listTools()).tools
    .map(tool => tool.name)
    .filter(name => AGENT_RUN_TOOL_NAMES.some(candidate => candidate === name));
}

test('Codex exposes and invokes Agent Run tools with each chat\'s own identity', async t => {
  const bindings: Readonly<AgentRunToolSessionBinding>[] = [];
  const calls: Array<{ binding: Readonly<AgentRunToolSessionBinding>; name: string; args: Record<string, unknown> }> = [];
  const bridge: AgentToolBridge = {
    agentRunToolsForSession: binding => {
      bindings.push(binding);
      return {
        invoke: async (name, args) => {
          calls.push({ binding, name, args });
          return { runId: `run-for-${binding.sessionId}` };
        },
      };
    },
  };
  const first = fixture(t, bridge);
  const second = fixture(t, bridge, {
    nodeId: 'chat-2', threadId: 'native-thread-2', workspaceId: 'workspace-2', ownerUserId: 'user-2',
  });
  const clients = await Promise.all([first.connect(), second.connect()]);
  for (const client of clients) {
    assert.deepEqual(await runToolNames(client), CHAT_AGENT_RUN_TOOL_NAMES);
    const result = await client.callTool({ name: 'spawn_agent', arguments: { taskClass: 'exec', task: 'Fix the failing test' } });
    assert.notEqual(result.isError, true);
  }
  assert.deepEqual(bindings.map(binding => ({
    runtimeId: binding.runtimeId,
    sessionId: binding.sessionId,
    nodeId: binding.nodeId,
    workspaceId: binding.workspaceId,
    ownerUserId: binding.ownerUserId,
  })), [
    { runtimeId: 'codex', sessionId: 'chat-1', nodeId: 'chat-1', workspaceId: 'workspace-1', ownerUserId: 'user-1' },
    { runtimeId: 'codex', sessionId: 'chat-2', nodeId: 'chat-2', workspaceId: 'workspace-2', ownerUserId: 'user-2' },
  ]);
  assert.ok(bindings.every(binding => Object.isFrozen(binding) && Object.isFrozen(binding.owner)));
  assert.deepEqual(calls.map(call => [call.binding.sessionId, call.name, call.args.taskClass, call.args.task]), [
    ['chat-1', 'spawn_agent', 'exec', 'Fix the failing test'],
    ['chat-2', 'spawn_agent', 'exec', 'Fix the failing test'],
  ]);
});

test('a disabled Codex session factory does not expose Agent Run tools or fall back to a shared invoker', async t => {
  let resolved = 0;
  const { connect } = fixture(t, {
    agentRuns: { invoke: async () => { throw new Error('disabled factory must win'); } },
    agentRunToolsForSession: () => { resolved += 1; return null; },
  });
  assert.deepEqual(await runToolNames(await connect()), []);
  assert.equal(resolved, 1);
});

test('Codex native resume resolves the current Agent Run feature state with the same chat identity', async t => {
  let enabled = false;
  const bindings: Readonly<AgentRunToolSessionBinding>[] = [];
  const { session, registry, connect } = fixture(t, {
    agentRunToolsForSession: binding => {
      bindings.push(binding);
      return enabled ? { invoke: async () => ({ runId: 'resumed-run' }) } : null;
    },
  });
  assert.deepEqual(await runToolNames(await connect()), []);
  enabled = true;
  const resumedSlotId = await session.prepareNativeResume();
  assert.equal(registry.get(resumedSlotId)?.nodeId, 'chat-1');
  const resumedClient = await connect(resumedSlotId);
  assert.deepEqual(await runToolNames(resumedClient), CHAT_AGENT_RUN_TOOL_NAMES);
  assert.notEqual((await resumedClient.callTool({
    name: 'spawn_agent', arguments: { taskClass: 'exec', task: 'Continue the fix' },
  })).isError, true);
  enabled = false;
  assert.deepEqual(await runToolNames(await connect(await session.prepareNativeResume())), []);
  assert.equal(bindings.length, 3);
  assert.ok(bindings.every(binding => binding.sessionId === 'chat-1' && binding.nodeId === 'chat-1'));
});

test('Codex Run tools obey the Attempt allow-list and keep the Run owner when invoked', async t => {
  const owner = runOwner('run-1', 'attempt-1');
  const calls: Readonly<AgentRunToolSessionBinding>[] = [];
  const submitted: unknown[] = [];
  const resultBundle: ResultBundleV1 = {
    version: 1, status: 'completed', source: 'submitted',
    handoff: { conclusion: 'Done', artifactsOrChanges: '', unresolvedIssues: '' },
    artifacts: [], resourceMutations: [], externalActions: [],
  };
  const toolProfile: RunWorkerToolProfile = {
    allowedToolNames: ['check_agent', 'propose_delegation_policy', 'submit_agent_result'],
    runWorkerTools: {
      submitAgentResult: (submitter, payload) => {
        assert.deepEqual(submitter, owner);
        submitted.push(payload);
        return resultBundle;
      },
    },
  };
  const { connect } = fixture(t, {
    agentRunToolsForSession: binding => ({
      invoke: async () => { calls.push(binding); return { status: 'running' }; },
    }),
  }, { nodeId: 'attempt-1', owner, toolProfile });
  const client = await connect();
  assert.deepEqual(await runToolNames(client), ['check_agent']);
  assert.notEqual((await client.callTool({ name: 'check_agent', arguments: { runId: 'child-run' } })).isError, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]?.owner, owner);
  assert.equal(calls[0]?.sessionId, 'attempt-1');
  assert.equal(calls[0]?.nodeId, null);
  assert.equal(calls[0]?.workspaceId, 'workspace-1');
  assert.notEqual((await client.callTool({ name: 'submit_agent_result', arguments: { ...resultBundle } })).isError, true);
  assert.deepEqual(submitted, [resultBundle]);
});

test('Codex supports the shared Agent Run bridge without exposing tools to restricted sessions', async t => {
  const bridge: AgentToolBridge = { agentRuns: { invoke: async () => ({ status: 'running' }) } };
  const ordinary = fixture(t, bridge);
  const client = await ordinary.connect();
  assert.deepEqual(await runToolNames(client), CHAT_AGENT_RUN_TOOL_NAMES);
  assert.notEqual((await client.callTool({ name: 'check_agent', arguments: { runId: 'run-1' } })).isError, true);
  const restricted = fixture(t, bridge, {
    nodeId: 'restricted-chat', toolProfile: { restricted: true, allowedToolNames: ['read_node'] },
  });
  assert.deepEqual(await runToolNames(await restricted.connect()), []);
  const limited = fixture(t, bridge, {
    nodeId: 'limited-chat', toolProfile: { allowedToolNames: ['check_agent'] },
  });
  assert.deepEqual(await runToolNames(await limited.connect()), ['check_agent']);
});

test('Codex keeps Agent Run tools absent without a bridge or a Run capability profile', async t => {
  assert.deepEqual(await runToolNames(await fixture(t, {}).connect()), []);
  const headless = fixture(t, {
    agentRuns: { invoke: async () => ({ status: 'running' }) },
  }, { nodeId: 'attempt-no-profile', owner: runOwner('run-no-profile', 'attempt-no-profile') });
  assert.deepEqual(await runToolNames(await headless.connect()), []);
});

test('Codex reloads its native tool catalog before a prompt when Agent Runs switch on or off', async t => {
  let enabled = false;
  const requests: string[] = [];
  let turns = 0;
  let failRefresh = false;
  let notify: ((method: string, params: Record<string, unknown>) => void) | undefined;
  const { session, connect } = fixture(t, {
    agentRunToolsEnabled: () => enabled,
    agentRunToolsForSession: () => enabled ? { invoke: async () => ({ ok: true }) } : null,
  }, { client: {
    request: async (method: string) => {
      requests.push(method);
      if (method === 'config/mcpServer/reload' && failRefresh) throw new Error('refresh failed');
      if (method === 'turn/start') {
        const id = `turn-${++turns}`;
        setImmediate(() => notify?.('turn/completed', { threadId: 'native-thread-1', turn: { id, status: 'completed' } }));
        return { turn: { id } };
      }
      return {};
    },
    onNotification: (_threadId: string, handler: typeof notify) => { notify = handler; return () => {}; },
    onGlobalNotification: () => () => {},
  } as unknown as CodexAppServerClient });
  await connect();
  session.wireNotifications();
  for (const on of [false, true, true, false]) {
    enabled = on;
    for await (const _event of session.send('question')) { /* drain */ }
  }
  assert.deepEqual(requests, [
    'turn/start', 'config/mcpServer/reload', 'turn/start', 'turn/start',
    'config/mcpServer/reload', 'turn/start',
  ]);
  enabled = true;
  failRefresh = true;
  await assert.rejects(async () => {
    for await (const _event of session.send('not submitted')) { /* drain */ }
  }, /refresh failed/);
  assert.equal(turns, 4);
  failRefresh = false;
  for await (const _event of session.send('after refresh recovers')) { /* drain */ }
  assert.equal(turns, 5);
});
