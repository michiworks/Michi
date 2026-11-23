import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workflowPlansEnabled } from '../src/services/multiModel/graph/flags';

test('workflow plans are off unless MICHI_WORKFLOW_PLANS turns them on, and the multi-model kill switch wins', () => {
  const cases: Array<[NodeJS.ProcessEnv, boolean]> = [
    [{}, false],
    [{ MICHI_WORKFLOW_PLANS: 'on' }, true],
    [{ MICHI_WORKFLOW_PLANS: ' ON ' }, true],
    [{ MICHI_WORKFLOW_PLANS: '1' }, true],
    [{ MICHI_WORKFLOW_PLANS: 'off' }, false],
    [{ MICHI_WORKFLOW_PLANS: '0' }, false],
    [{ MICHI_WORKFLOW_PLANS: 'yes' }, false],
    [{ MICHI_WORKFLOW_PLANS: 'on', MICHI_DISABLE_MULTI_MODEL: '1' }, false],
    [{ MICHI_WORKFLOW_PLANS: 'on', MICHI_DISABLE_MULTI_MODEL: '0' }, true],
  ];
  for (const [env, expected] of cases) assert.equal(workflowPlansEnabled(env), expected, JSON.stringify(env));
});
