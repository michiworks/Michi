import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { validateDelegationPolicyBody } from '../src/index';

const BODY = {
  profiles: { 'codex-quick': { runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol', reasoning: 'xhigh', serviceTier: 'ultrafast' } },
  rules: [
    { taskClass: 'simple_research', profile: 'codex-quick', access: 'read_only', when: ' one question, no design choices ' },
    { taskClass: 'simple_exec', profile: 'codex-quick', access: 'git_worktree' },
  ],
};

describe('delegation policy bodies', () => {
  test('a valid body is normalized: nativeSubagents defaults to prompt, text is trimmed, empty options drop', () => {
    const result = validateDelegationPolicyBody({ ...BODY, limits: {}, guidance: '  ' });
    assert.deepEqual(result, {
      ok: true,
      policy: {
        nativeSubagents: 'prompt',
        profiles: BODY.profiles,
        rules: [{ ...BODY.rules[0], when: 'one question, no design choices' }, BODY.rules[1]],
      },
    });
  });

  test('every problem is reported with its path and a fix', () => {
    const result = validateDelegationPolicyBody({
      nativeSubagents: 'deny',
      profiles: { 'codex-quick': { runtimeId: 'codex', reasoning: 'huge', serviceTier: 'Ultra Fast' }, 'Bad Name': { runtimeId: 'claude' } },
      rules: [
        { taskClass: 'simple_research', profile: 'codex-quick', access: 'read_only' },
        { taskClass: 'simple_research', profile: 'missing', access: 'write' },
      ],
      limits: { maxConcurrentPerChat: 0 },
    });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.deepEqual(result.problems.map((problem) => problem.path), [
      'nativeSubagents', 'profiles.codex-quick.reasoning', 'profiles.codex-quick.serviceTier', 'profiles.Bad Name',
      'rules[1].taskClass', 'rules[1].profile', 'rules[1].access', 'limits.maxConcurrentPerChat',
    ]);
    assert.ok(result.problems.every((problem) => problem.message && problem.fix));
    assert.match(result.problems.find((problem) => problem.path === 'rules[1].profile')!.fix, /codex-quick/);
  });

  test('a body needs profiles and rules', () => {
    const result = validateDelegationPolicyBody({ profiles: {}, rules: [] });
    assert.deepEqual(result.ok ? [] : result.problems.map((problem) => problem.path), ['profiles', 'rules']);
  });
});
