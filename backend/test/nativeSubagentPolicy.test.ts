import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { DelegationPolicyV1 } from 'michi-shared';
import { agentRunToolDefinition } from '../src/agents/builtinTools';
import { ASSISTANT_SUBAGENT_REDIRECT, createNativeSubagentPolicy } from '../src/agents/nativeSubagentPolicy';
import { chatOwner, runOwner } from './helpers/owners';

const POLICY: DelegationPolicyV1 = {
  version: 1, scope: 'workspace', scopeId: 'ws-1', revision: 1, updatedAt: 1, nativeSubagents: 'redirect',
  profiles: { 'codex-quick': { runtimeId: 'codex' } },
  rules: [
    { taskClass: 'simple_research', profile: 'codex-quick', access: 'read', when: 'one question' },
    { taskClass: 'simple_exec', profile: 'codex-quick', access: 'folder' },
  ],
};

describe('Claude\'s own subagents under the delegation policy', () => {
  test('spawn and policy schemas expose the four tiers and folders narrow only writing tiers', () => {
    for (const canBranch of [true, false]) {
      const fields = agentRunToolDefinition('spawn_agent', canBranch).parameters.object;
      assert.deepEqual(fields.access.enum, ['read', 'worktree', 'folder', 'full']);
      assert.match(fields.access.description!, /ignored files such as mocks/);
      assert.match(fields.writable.description!, /worktree or folder/);
    }
    // A chat proposes one rule change: {upsert: rule} or {remove: taskClass}.
    const change = agentRunToolDefinition('propose_delegation_policy', true).parameters.object.change.type;
    assert.ok(typeof change === 'object' && 'anyOf' in change);
    const upsert = change.anyOf[0];
    assert.ok(typeof upsert === 'object' && 'object' in upsert);
    const rule = upsert.object.upsert.type;
    assert.ok(typeof rule === 'object' && 'object' in rule);
    assert.deepEqual(rule.object.access.enum, ['read', 'worktree', 'folder', 'full']);
    assert.match(rule.object.worktreeBase.description!, /head starts from the last commit/);
  });

  test('the policy tool leaves the built-in subagent mode to Settings', () => {
    const definition = agentRunToolDefinition('propose_delegation_policy', true);
    assert.equal('nativeSubagents' in definition.parameters.object, false);
    assert.match(definition.description, /Built-in subagent mode and limits are set only in Settings › Agents/);
  });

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

  test('Michi\'s own conversation is pointed to start_conversation, whatever the policy or the Agent Runs setting; a check-in or an ordinary chat is not', () => {
    const v = { mode: 'redirect', message: ASSISTANT_SUBAGENT_REDIRECT };
    const isV = (nodeId: string) => nodeId === 'n-v';
    assert.deepEqual(createNativeSubagentPolicy({ isEnabled: () => false, policyFor: () => null, assistantMain: isV })(chatOwner('n-v')), v);
    assert.deepEqual(createNativeSubagentPolicy({ isEnabled: () => true, policyFor: () => POLICY, assistantMain: isV })(chatOwner('n-v')), v);
    assert.match(ASSISTANT_SUBAGENT_REDIRECT, /start_conversation/);
    assert.deepEqual(createNativeSubagentPolicy({ isEnabled: () => true, policyFor: () => null, assistantMain: isV })(chatOwner('n-1')), { mode: 'allow' });
    assert.deepEqual(createNativeSubagentPolicy({ isEnabled: () => false, policyFor: () => null })(chatOwner('n-1')), { mode: 'allow' },
      'the default check reads no database here, and unreadable is not Michi\'s conversation');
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
