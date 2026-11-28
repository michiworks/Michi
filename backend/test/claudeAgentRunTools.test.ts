import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { ClaudeSession } from 'michi-runtime/internal/adapters/claude/ClaudeSession';
import * as sdkTransport from 'michi-runtime/internal/adapters/claude/claudeSdkTransport';
import type { ClaudeSdkTransportOptions } from 'michi-runtime/internal/adapters/claude/claudeSdkTransport';
import * as processTree from 'michi-runtime/internal/core/processTree';
import { McpSlotRegistry, buildMcpServerForSlot } from '../src/services/mcpServer';
import { claudeTestOptions } from './helpers/claudeTestOptions';
import { chatOwner } from './helpers/owners';

test('Claude refreshes a warm chat\'s catalog after handoff and when Agent Runs switch', async t => {
  let enabled = true;
  let failRefresh = false;
  const registry = new McpSlotRegistry();
  let slotId = '';
  const create = registry.create.bind(registry);
  t.mock.method(registry, 'create', (...args: Parameters<typeof create>) => {
    const slot = create(...args); slotId = slot.slotId; return slot;
  });
  const catalog = () => {
    const server = buildMcpServerForSlot(registry.get(slotId)!);
    const names = Object.keys((server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools);
    void server.close();
    return names;
  };
  const refreshes: boolean[] = [];
  const prompts: string[] = [];
  const child = Object.assign(new EventEmitter(), {
    pid: 123456789, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    kill: () => { queueMicrotask(() => child.emit('exit', 0, null)); return true; },
  });
  t.mock.method(processTree, 'killProcessTree', () => { child.kill(); });
  t.mock.method(sdkTransport, 'createClaudeSdkTransport', async (args: ClaudeSdkTransportOptions) => {
    setImmediate(() => args.onMessage({ type: 'system', subtype: 'init', session_id: 'native-claude' }));
    return {
      child,
      initialized: Promise.resolve({}),
      query: {
        reconnectMcpServer: async (name: string) => {
          assert.equal(name, '__michi_internal__');
          if (failRefresh) throw new Error('refresh failed');
          refreshes.push(catalog().includes('spawn_agent'));
        },
        setPermissionMode: async () => {},
        interrupt: async () => {},
      },
      send: (message: { message: { content: unknown } }) => {
        prompts.push(String(message.message.content));
        setImmediate(() => args.onMessage({ type: 'result', subtype: 'success', session_id: 'native-claude',
          usage: { input_tokens: 1, output_tokens: 1 } }));
      },
      close: () => {},
    } as unknown as sdkTransport.ClaudeSdkTransport;
  });
  const session = new ClaudeSession('warm', {
    nodeId: 'warm', cwd: '/tmp', workspaceId: null, persistNativeIdentity: false,
    options: claudeTestOptions(), mcpRegistry: registry,
    bridge: { agentRunToolsEnabled: () => enabled, agentRunToolsForSession: binding => enabled && binding.workspaceId
      ? { invoke: async () => ({ parent: binding.nodeId, owner: binding.ownerUserId }) } : null },
  });
  t.after(() => session.dispose());
  await session.spawnFresh();
  await session.warmInit();
  assert.equal(catalog().includes('spawn_agent'), false);
  session.rebindIdentity('chat', 'chat', {
    workspaceId: 'workspace', ownerUserId: 'user', owner: chatOwner('chat'),
  });
  for await (const _event of session.send('first question')) { /* drain */ }
  assert.deepEqual(await registry.get(slotId)!.agentRuns!.invoke('spawn_agent', {}), { parent: 'chat', owner: 'user' });
  for await (const _event of session.send('second question')) { /* no extra refresh */ }
  enabled = false;
  for await (const _event of session.send('off')) { /* drain */ }
  enabled = true;
  for await (const _event of session.send('on')) { /* drain */ }
  assert.deepEqual(refreshes, [true, false, true]);
  assert.equal(prompts.length, 5, 'one warm prompt plus exactly one send for each user question');
  enabled = false;
  failRefresh = true;
  await assert.rejects(async () => {
    for await (const _event of session.send('not submitted')) { /* drain */ }
  }, /refresh failed/);
  assert.equal(prompts.length, 5);
  failRefresh = false;
  for await (const _event of session.send('after refresh recovers')) { /* drain */ }
  assert.equal(prompts.length, 6);
});
