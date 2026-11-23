import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claudeSubagentDefaultsTracker, claudeSubagentEnv } from '../src/agents/claudeSubagentDefaults';

test('Settings › Claude subagent defaults become the CLI variables, and an empty choice adds none', () => {
  assert.deepEqual(claudeSubagentEnv({ claudeSubagentModel: ' claude-sonnet-5-5 ', claudeSubagentEffort: 'xhigh' }),
    { CLAUDE_CODE_SUBAGENT_MODEL: 'claude-sonnet-5-5', CLAUDE_CODE_SUBAGENT_EFFORT: 'xhigh' });
  assert.deepEqual(claudeSubagentEnv({ claudeSubagentModel: 'claude-opus-5-5[1m]' }), { CLAUDE_CODE_SUBAGENT_MODEL: 'claude-opus-5-5[1m]' });
  assert.deepEqual(claudeSubagentEnv({ claudeSubagentModel: '', claudeSubagentEffort: '' }), {});
  assert.deepEqual(claudeSubagentEnv(null), {});
});

test('a value the CLI would not take is left out rather than passed on', () => {
  assert.deepEqual(claudeSubagentEnv({ claudeSubagentModel: 'sonnet\nFOO=1', claudeSubagentEffort: 'minimal' }), {});
  assert.deepEqual(claudeSubagentEnv({ claudeSubagentModel: 42, claudeSubagentEffort: 'MAX' }), {});
});

test('the tracker reports each new value once, so warm processes are replaced once per change', () => {
  const tracker = claudeSubagentDefaultsTracker({ claudeSubagentEffort: 'max' });
  assert.equal(tracker.changed({ claudeSubagentEffort: 'max', enableFollowUps: false }), false);
  assert.equal(tracker.changed({ claudeSubagentEffort: 'xhigh' }), true);
  assert.equal(tracker.changed({ claudeSubagentEffort: 'xhigh' }), false);
  // An invalid value reads as no choice: back to the CLI's default, a change.
  assert.equal(tracker.changed({ claudeSubagentEffort: 'bogus' }), true);
});
