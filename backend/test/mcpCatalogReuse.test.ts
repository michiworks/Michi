import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { closeDb, initDb } from '../src/services/db';
import { AGENT_RUN_TOOL_NAMES } from '../src/agents/runToolBridge';
import { META_AGENT_MAINTENANCE_TOOL_NAMES } from '../src/agents/maintenancePolicy';
import { customAgentsFeature } from '../src/services/customAgentsFeatureGate';
import { McpSlotRegistry, slotToolDefs, type McpSlotCallbacks } from '../src/services/mcpServer';
import { chatOwner } from './helpers/owners';

const callbacks = (node: string): McpSlotCallbacks => ({
  owner: chatOwner(node),
  onSpawnBranches: async () => [],
  onSaveArtifact: () => { throw new Error('unexpected artifact write'); },
  onUpdateArtifact: () => { throw new Error('unexpected artifact write'); },
  onShowImage: () => ({ error: 'unused' }),
  onAskUser: async () => null,
  agentRunToolNames: [...AGENT_RUN_TOOL_NAMES],
});
const SLOTS = {
  chat: (node: string) => new McpSlotRegistry().create(node, '/tmp', null, callbacks(node)),
  maintenance: (node: string) => new McpSlotRegistry().create(node, '/tmp', 'local-user', {
    ...callbacks(node), maintenance: true, exposedToolNames: new Set(META_AGENT_MAINTENANCE_TOOL_NAMES),
    getActiveMaintenanceExecutionContext: () => null, isServing: () => true,
  }, { workspaceId: 'ws-1' }),
};

before(() => { customAgentsFeature.apply({ enableAgentRuns: true }); initDb(); });
after(() => { closeDb(); customAgentsFeature.apply(null); });

for (const [kind, slot] of Object.entries(SLOTS)) {
  // The host builds the catalog for every request, a tool call's included: converting the definitions
  // again each time held the event loop for 130 ms per maintenance call and 23 ms per chat call.
  test(`a ${kind} slot's requests convert each tool's arguments once, whichever slot asks`, () => {
    const first = slotToolDefs(slot('n-1'));
    const second = new Map(slotToolDefs(slot('n-2')).map((tool) => [tool.name, tool]));
    assert.ok(first.length > 10);
    assert.deepEqual(first.filter((tool) => second.get(tool.name)?.inputSchema !== tool.inputSchema).map((tool) => tool.name), []);
    assert.ok(first.every((tool) => second.get(tool.name)!.handler !== tool.handler), 'each slot keeps its own handlers');
  });
}

test('a tool switched off is gone from the next request', () => {
  const slot = SLOTS.chat('n-3');
  const names = () => slotToolDefs(slot).map((tool) => tool.name);
  assert.ok(names().includes('edit_custom_agent'));
  customAgentsFeature.apply({ enableAgentRuns: false });
  try { assert.ok(!names().includes('edit_custom_agent')); }
  finally { customAgentsFeature.apply({ enableAgentRuns: true }); }
});
