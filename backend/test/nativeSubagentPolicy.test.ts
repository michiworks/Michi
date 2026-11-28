import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { DelegationPolicyV1 } from 'michi-shared';
import { createNativeSubagentPolicy } from '../src/agents/nativeSubagentPolicy';
import { chatOwner, runOwner } from './helpers/owners';

const POLICY: DelegationPolicyV1 = {
  version: 1, scope: 'workspace', scopeId: 'ws-1', revision: 1, updatedAt: 1, nativeSubagents: 'redirect',
  profiles: { 'codex-quick': { runtimeId: 'codex' } },
  rules: [
    { taskClass: 'simple_research', profile: 'codex-quick', access: 'read', when: 'one question' },
    { taskClass: 'simple_exec', profile: 'codex-quick', access: 'write' },
  ],
};

describe('Claude\'s own subagents under the delegation policy', () => {
  test('a chat whose policy says redirect is pointed to spawn_agent with its task classes', () => {
    const seen: string[] = [];
    const policyFor = createNativeSubagentPolicy({ isEnabled: () => true, policyFor: (owner, nodeId) => { seen.push(`${owner}/${nodeId}`); return POLICY; } });
    assert.deepEqual(policyFor(chatOwner('n-1'), null), {
      mode: 'redirect',
      message: 'Your own subagent tool is off in this chat: its delegation policy (the workspace setting) uses Michi\'s Agent Runs. '
        + 'For long or parallel work, call spawn_agent {"taskClass":"simple_research","task":"<a self-contained task>"} instead, with one of these task classes: '
        + 'simple_research (one question); simple_exec. Handle quick tasks, unclassified work and tasks needing this session’s access yourself.',
    });
    assert.deepEqual(seen, ['local-user/n-1']);
  });

  test('is allowed with prompt, without a policy, while Agent Runs are off, and for an Agent Run', () => {
    const allow = { mode: 'allow' };
    assert.deepEqual(createNativeSubagentPolicy({ isEnabled: () => true, policyFor: () => ({ ...POLICY, nativeSubagents: 'prompt' }) })(chatOwner('n-1')), allow);
    assert.deepEqual(createNativeSubagentPolicy({ isEnabled: () => true, policyFor: () => null })(chatOwner('n-1')), allow);
    assert.deepEqual(createNativeSubagentPolicy({ isEnabled: () => false, policyFor: () => POLICY })(chatOwner('n-1')), allow);
    assert.deepEqual(createNativeSubagentPolicy({ isEnabled: () => true, policyFor: () => POLICY })(runOwner('run-1', 'attempt-1')), allow);
    assert.deepEqual(createNativeSubagentPolicy({ isEnabled: () => true, policyFor: () => { throw new Error('db closed'); } })(chatOwner('n-1')), allow);
  });
});
