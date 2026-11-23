import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CustomAgentsFeatureGate } from '../src/services/customAgentsFeatureGate';

test('Agent Runs stay off until Settings › Experimental sets enableAgentRuns, and the gate reports each change', () => {
  const gate = new CustomAgentsFeatureGate();
  assert.equal(gate.isEnabled(), false);
  assert.equal(gate.apply(null), false);
  assert.equal(gate.apply({ enableAgentRuns: 'true', customAgents: { enabled: true } }), false, 'only a boolean true turns it on');
  assert.equal(gate.isEnabled(), false);
  assert.equal(gate.apply({ enableAgentRuns: true }), true);
  assert.equal(gate.isEnabled(), true);
  assert.equal(gate.apply({ enableAgentRuns: true }), false);
  assert.equal(gate.apply({}), true);
  assert.equal(gate.isEnabled(), false);
});
