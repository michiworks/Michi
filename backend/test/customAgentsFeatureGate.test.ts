import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CustomAgentsFeatureGate } from '../src/services/customAgentsFeatureGate';
import { ScriptWorkflowsFeatureGate } from '../src/services/workflows/featureGate';

test('Agent Runs stay off until Settings › Agents sets enableAgentRuns, and the gate reports each change', () => {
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

test('Workflows are on with Agent Runs: one switch, and the gate reports each change', () => {
  const gate = new ScriptWorkflowsFeatureGate();
  assert.equal(gate.isEnabled(), false);
  assert.equal(gate.apply({ enableAgentRuns: 'true' }), false, 'only a boolean true turns it on');
  assert.equal(gate.apply({ enableScriptWorkflows: true }), false, 'the switch Workflows had is not read');
  assert.equal(gate.isEnabled(), false);
  assert.equal(gate.apply({ enableAgentRuns: true, enableScriptWorkflows: false }), true);
  assert.equal(gate.isEnabled(), true);
  assert.equal(gate.apply({ enableAgentRuns: true }), false);
  assert.equal(gate.apply({ enableAgentRuns: false }), true);
  assert.equal(gate.isEnabled(), false);
});

test('a built-in script without Agent Runs is allowed with agents off; every other one needs them', () => {
  const gate = new ScriptWorkflowsFeatureGate();
  for (const enableAgentRuns of [false, true]) {
    gate.apply({ enableAgentRuns });
    for (const source of [null, 'builtin', 'repo', 'personal'] as const) {
      for (const usesAgentSteps of [false, true]) {
        assert.equal(gate.allowsRun({ source, usesAgentSteps }), enableAgentRuns || (source === 'builtin' && !usesAgentSteps), `${source} ${usesAgentSteps}`);
      }
    }
  }
});
