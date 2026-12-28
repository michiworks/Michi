import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STEPS_RULE, stepsFeature, stepsOffered, stepsTool } from '../src/agents/stepsTool';
import { listEnabledBuiltinTools } from '../src/agents/builtinTools';
import { buildPreamble, buildStableSystemPrompt } from '../src/agents/preamble';

const listed = () => listEnabledBuiltinTools().some((tool) => tool.name === 'steps');

test('Steps stay off until Settings › Experimental sets enableSteps, and the gate reports each change', (t) => {
  t.after(() => stepsFeature.apply(null));
  assert.equal(stepsFeature.apply({ enableSteps: 'true' }), false, 'only a boolean true turns it on');
  assert.deepEqual([listed(), stepsOffered()], [false, false]);
  assert.equal(stepsFeature.apply({ enableSteps: true }), true);
  assert.equal(stepsFeature.apply({ enableSteps: true }), false);
  assert.deepEqual([listed(), stepsOffered()], [true, true]);
  assert.equal(stepsFeature.apply({}), true);
  assert.deepEqual([listed(), stepsOffered()], [false, false]);
});

test('the prompt names the tool only for a session that has it', (t) => {
  stepsFeature.apply({ enableSteps: true });
  t.after(() => stepsFeature.apply(null));
  assert.equal(stepsOffered({ allowedToolNames: ['read_node'] }), false);
  assert.equal(stepsOffered({ allowedToolNames: ['steps'] }), true);
  assert.equal(stepsOffered({ assistant: true }), false);

  const stable = (steps?: boolean) => buildStableSystemPrompt('sentinel', true, true, 'michi', undefined, true, steps);
  assert.equal(stable(false), stable(), 'off is the default');
  assert.equal(stable(true), `${stable(false)}\n\n${STEPS_RULE}`, 'on adds the rule, last, and nothing else');
  const input = { cwd: '/tmp', contextManifest: null, ancestors: [], enableFollowUps: true } as unknown as Parameters<typeof buildPreamble>[0];
  const tail = '\nThe user will now speak.\n';
  assert.equal(buildPreamble({ ...input, steps: true }), `${buildPreamble(input).slice(0, -tail.length)}\n\n${STEPS_RULE}${tail}`);
  assert.equal(buildPreamble({ ...input, steps: true, toolCapabilities: 'crew' }), buildPreamble({ ...input, toolCapabilities: 'crew' }), 'Crew has no card');
});

test('a list without steps, with too many, or with an empty one is refused', () => {
  const step = { text: 'Fix it', status: 'pending' };
  assert.equal(stepsTool({ steps: [step] }).isError, undefined);
  for (const steps of [undefined, [], '[]', [{ ...step, text: ' ' }], [null], Array(21).fill(step)]) assert.equal(stepsTool({ steps }).isError, true, JSON.stringify(steps));
});
