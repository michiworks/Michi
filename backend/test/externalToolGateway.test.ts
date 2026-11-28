import { test } from 'node:test';
import assert from 'node:assert/strict';
import { externalToolReadOnly, type ExternalGatewayDependencies } from '../src/services/externalToolGateway';
import { invokeRunExternalTool } from '../src/agents/runs/runWorkerTools';
import { runOwner } from './helpers/owners';

const schema = { type: 'object' };
function setup() {
  let calls = 0;
  const deps: ExternalGatewayDependencies = {
    servers: () => [{ serverName: 's', command: 'unused' }],
    overrides: () => new Map([['s/hidden', 'deny'], ['s/plain', 'read-only'], ['s/write', 'read-only']]),
    manager: () => ({
      connect: async () => ({ tools: [
        { name: 'read', inputSchema: schema, annotations: { readOnlyHint: true } },
        { name: 'write', inputSchema: schema, annotations: { readOnlyHint: false } },
        { name: 'plain', inputSchema: schema }, { name: 'hidden', inputSchema: schema },
      ] }),
      callTool: async () => { calls++; return { content: [{ type: 'text', text: 'x'.repeat(100_000) }] }; }, dispose: async () => {},
    }),
  };
  const binding = { owner: runOwner('r', 'a'), workspaceId: 'w', ownerUserId: 'local-user', runPermissionBroker: {
    requestPermission: async ({toolName, input}: {toolName: string; input: unknown}) => {
      if (toolName === 'external_list_tools') return 'allow_once' as const;
      assert.equal(toolName, 'external_call_tool');
      return externalToolReadOnly('s', (input as {tool: string}).tool) ? 'allow_once' as const : 'ask' as const;
    },
  } };
  return { binding, deps, calls: () => calls };
}
test('Run discovery shares maintenance rules and broker sees fresh facts before dispatch', async () => {
  const { binding, deps, calls } = setup();
  const listed = await invokeRunExternalTool('external_list_tools', {}, binding, undefined, deps);
  const item = listed.content[0];
  assert.ok(item.type === 'text');
  assert.deepEqual(JSON.parse(item.text).tools.map((t: {tool: string; readOnly: boolean}) => [t.tool, t.readOnly]), [['read', true], ['write', false], ['plain', true]]);
  const call = (tool: string) => invokeRunExternalTool('external_call_tool', {server: 's', tool}, binding, undefined, deps);
  await assert.rejects(call('hidden'), /unavailable/);
  await assert.rejects(call('write'), /Denied/);
  assert.equal(calls(), 0);
  assert.ok(Buffer.byteLength(JSON.stringify(await call('read'))) < 65_536);
  await invokeRunExternalTool('external_call_tool', {server: 's', tool: 'write'}, { ...binding, askRunPermission: async () => true }, undefined, deps);
  await call('plain');
  assert.equal(calls(), 3);
  await assert.rejects(invokeRunExternalTool('external_list_tools', {}, {...binding, ownerUserId: 'someone-else'}, undefined, deps), /local Run owner/);
});

test('cancellation or a revoked override during approval prevents dispatch', async () => {
  const { binding, deps, calls } = setup();
  const args = { server: 's', tool: 'write' };
  const controller = new AbortController();
  await assert.rejects(invokeRunExternalTool('external_call_tool', args, {
    ...binding, askRunPermission: async () => { controller.abort(); return true; },
  }, controller.signal, deps));
  await assert.rejects(invokeRunExternalTool('external_call_tool', args, {
    ...binding, askRunPermission: async () => { deps.overrides = () => new Map([['s/write', 'deny']]); return true; },
  }, undefined, { ...deps, overrides: () => deps.overrides!() }), /unavailable/);
  assert.equal(calls(), 0);
});

test('a remote HTTP server\'s own readOnlyHint is not enough; only an explicit override makes its tools read-only', async () => {
  const tools = [{ name: 'read', inputSchema: schema, annotations: { readOnlyHint: true } }, { name: 'listed', inputSchema: schema, annotations: { readOnlyHint: true } }];
  const deps: ExternalGatewayDependencies = {
    servers: () => [{ serverName: 'remote', transport: 'http', url: 'https://mcp.example.com/mcp' }],
    overrides: () => new Map([['remote/listed', 'read-only']]),
    manager: () => ({ connect: async () => ({ tools }), callTool: async () => ({ content: [] }), dispose: async () => {} }),
  };
  const binding = { owner: runOwner('r', 'a'), workspaceId: 'w', ownerUserId: 'local-user', runPermissionBroker: { requestPermission: async () => 'allow_once' as const } };
  const listed = await invokeRunExternalTool('external_list_tools', { server: 'remote' }, binding, undefined, deps);
  const item = listed.content[0];
  assert.ok(item.type === 'text');
  assert.deepEqual(JSON.parse(item.text).tools.map((t: { tool: string; readOnly: boolean }) => [t.tool, t.readOnly]), [['read', false], ['listed', true]]);
});
