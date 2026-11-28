import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveAgentRunTools } from '../src/core/liveAgentRunTools';
import type { AgentRunToolSessionBinding } from '../src/contract/tools';

test('warm catalogs advertise enabled Run tools before binding and resolve the current owner on each call', async () => {
  let binding: AgentRunToolSessionBinding | null = null;
  let enabled = true;
  const seen: Readonly<AgentRunToolSessionBinding>[] = [];
  const tools = liveAgentRunTools({
    agentRunToolsForSession: current => {
      seen.push(current);
      return { invoke: async () => ({ nodeId: current.nodeId }) };
    },
  }, () => binding, () => enabled)!;
  assert.equal(tools.isAvailable!(), true);
  await assert.rejects(tools.invoke('spawn_agent', {}), /bound workspace/);
  for (const id of ['first', 'second']) {
    binding = { runtimeId: 'kiro', sessionId: id, owner: { mode: 'interactive', key: id },
      ownerUserId: `${id}-owner`, workspaceId: `${id}-workspace`, nodeId: id };
    assert.deepEqual(await tools.invoke('spawn_agent', { task: id }), { nodeId: id });
  }
  assert.deepEqual(seen.map(current => current.nodeId), ['first', 'second']);
  assert.ok(seen.every(current => Object.isFrozen(current) && Object.isFrozen(current.owner)));
  enabled = false;
  assert.equal(tools.isAvailable!(), false);
  await assert.rejects(tools.invoke('spawn_agent', {}), /disabled/);
  assert.equal(seen.length, 2);
});

test('a live binding keeps a disabled session factory authoritative over a legacy bridge', async () => {
  const binding: AgentRunToolSessionBinding = {
    runtimeId: 'kiro', sessionId: 'chat', owner: { mode: 'interactive', key: 'chat' },
    ownerUserId: null, workspaceId: 'workspace', nodeId: 'chat',
  };
  const tools = liveAgentRunTools({
    agentRuns: { invoke: async () => { throw new Error('must not fall back'); } },
    agentRunToolsForSession: () => null,
  }, () => binding)!;
  assert.equal(tools.isAvailable!(), false);
  await assert.rejects(tools.invoke('spawn_agent', {}), /bound workspace/);
  assert.equal(liveAgentRunTools({}, () => binding), undefined);
});
