import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CustomAgentsFeatureGate } from '../src/services/customAgentsFeatureGate';
import { ScriptWorkflowsFeatureGate } from '../src/services/workflows/featureGate';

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

test('Workflows stay off until Settings › Experimental sets enableScriptWorkflows, and only while Agent Runs are on', () => {
  const gate = new ScriptWorkflowsFeatureGate();
  assert.equal(gate.isEnabled(), false);
  assert.equal(gate.apply({ enableScriptWorkflows: true }), true);
  assert.equal(gate.isEnabled(), false);
  assert.equal(gate.apply({ enableScriptWorkflows: 'true', enableAgentRuns: true }), true);
  assert.equal(gate.isEnabled(), false, 'only a boolean true turns it on');
  assert.equal(gate.apply({ enableScriptWorkflows: true, enableAgentRuns: true }), true);
  assert.equal(gate.isEnabled(), true);
  assert.equal(gate.apply({ enableScriptWorkflows: true, enableAgentRuns: false }), true, 'Agent Runs off turns it off');
  assert.equal(gate.isEnabled(), false);
});

test('run eligibility follows template provenance and executor for each preference combination', () => {
  const gate = new ScriptWorkflowsFeatureGate();
  for (const enableAgentRuns of [false, true]) {
    for (const enableScriptWorkflows of [false, true]) {
      gate.apply({ enableAgentRuns, enableScriptWorkflows });
      assert.equal(gate.isEnabled(), enableScriptWorkflows && enableAgentRuns);
      assert.equal(gate.allowsRun({ source: 'builtin', usesAgentSteps: false }), true);
      assert.equal(gate.allowsRun({ source: 'builtin', usesAgentSteps: true }), enableAgentRuns);
      for (const source of [null, 'repo', 'personal'] as const) {
        assert.equal(gate.allowsRun({ source, usesAgentSteps: false }), enableScriptWorkflows);
        assert.equal(gate.allowsRun({ source, usesAgentSteps: true }), enableScriptWorkflows && enableAgentRuns);
      }
    }
  }
});
