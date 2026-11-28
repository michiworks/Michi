import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  delegationGrantWithin, effectiveDelegationPolicy, readRunDelegation, validateDelegationPolicyBody, type DelegationPolicyV1,
} from '../src/index';

const BODY = {
  profiles: { 'codex-quick': { runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol', reasoning: 'xhigh', serviceTier: 'ultrafast' } },
  rules: [
    { taskClass: 'simple_research', profile: 'codex-quick', access: 'read', when: ' one question, no design choices ' },
    { taskClass: 'simple_exec', profile: 'codex-quick', access: 'write' },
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

  test('enabled is kept only when false, and must be a boolean', () => {
    const off = validateDelegationPolicyBody({ ...BODY, enabled: false });
    assert.ok(off.ok);
    assert.equal(off.policy.enabled, false);
    assert.deepEqual(validateDelegationPolicyBody(off.policy), off);
    const on = validateDelegationPolicyBody({ ...BODY, enabled: true });
    assert.ok(on.ok);
    assert.equal('enabled' in on.policy, false);
    const rejected = validateDelegationPolicyBody({ ...BODY, enabled: 'no' });
    assert.ok(!rejected.ok);
    assert.equal(rejected.problems[0].path, 'enabled');
  });

  test('a policy that is off applies as none, and still stands in for the scopes above it', () => {
    const at = (scope: DelegationPolicyV1['scope'], enabled?: boolean): DelegationPolicyV1 => ({
      version: 1, scope, scopeId: scope, revision: 1, updatedAt: 0, nativeSubagents: 'prompt', profiles: {}, rules: [],
      ...(enabled === false ? { enabled } : {}),
    });
    assert.equal(effectiveDelegationPolicy({ chat: at('chat', false), workspace: at('workspace'), user: at('user') }), null);
    assert.equal(effectiveDelegationPolicy({ workspace: at('workspace', false), user: at('user') }), null);
    assert.equal(effectiveDelegationPolicy({ chat: null, workspace: null, user: at('user', false) }), null);
    assert.equal(effectiveDelegationPolicy({ chat: at('chat'), user: at('user', false) })?.scope, 'chat');
  });

  test('worktreeBase round-trips on worktree rules and is refused on read-only rules', () => {
    const rule = { ...BODY.rules[1], worktreeBase: 'head' };
    const result = validateDelegationPolicyBody({ ...BODY, rules: [rule] });
    assert.ok(result.ok);
    assert.deepEqual(result.policy.rules, [rule]);
    assert.deepEqual(validateDelegationPolicyBody(result.policy), result);
    for (const invalid of [{ ...rule, access: 'read_only' }, { ...rule, worktreeBase: 'branch' }]) {
      const rejected = validateDelegationPolicyBody({ ...BODY, rules: [invalid] });
      assert.ok(!rejected.ok);
      assert.equal(rejected.problems[0].path, 'rules[0].worktreeBase');
      assert.ok(rejected.problems[0].fix);
    }
  });

  test('every problem is reported with its path and a fix', () => {
    const result = validateDelegationPolicyBody({
      nativeSubagents: 'deny',
      profiles: { 'codex-quick': { runtimeId: 'codex', reasoning: 'huge', serviceTier: 'Ultra Fast' }, 'Bad Name': { runtimeId: 'claude' } },
      rules: [
        { taskClass: 'simple_research', profile: 'codex-quick', access: 'read_only' },
        { taskClass: 'simple_research', profile: 'missing', access: 'admin' },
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

  test('access values from before the three tiers read as read and write, and are written back as those', () => {
    const legacy = validateDelegationPolicyBody({ ...BODY, rules: [
      { taskClass: 'review', profile: 'codex-quick', access: 'read_only' },
      { taskClass: 'exec', profile: 'codex-quick', access: 'git_worktree', worktreeBase: 'head' },
    ] });
    assert.ok(legacy.ok);
    assert.deepEqual(legacy.policy.rules, [
      { taskClass: 'review', profile: 'codex-quick', access: 'read' },
      { taskClass: 'exec', profile: 'codex-quick', access: 'write', worktreeBase: 'head' },
    ]);
  });

  test('a scoped_write rule lists its folders, normalized; no other access takes writable', () => {
    const scoped = { taskClass: 'notes', profile: 'codex-quick', access: 'scoped_write', writable: ['./docs/', 'docs/specs', 'mocks'], worktreeBase: 'head' };
    const result = validateDelegationPolicyBody({ ...BODY, rules: [scoped] });
    assert.ok(result.ok);
    assert.deepEqual(result.policy.rules, [{ ...scoped, writable: ['docs', 'mocks'] }]);
    assert.deepEqual(validateDelegationPolicyBody(result.policy), result);
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ ...scoped, writable: undefined }, 'rules[0].writable'],
      [{ ...scoped, writable: [] }, 'rules[0].writable'],
      [{ ...scoped, writable: ['../elsewhere'] }, 'rules[0].writable'],
      [{ ...scoped, writable: ['.'] }, 'rules[0].writable'],
      [{ ...BODY.rules[1], writable: ['docs'] }, 'rules[0].writable'],
      [{ ...BODY.rules[0], writable: ['docs'] }, 'rules[0].writable'],
    ];
    for (const [rule, path] of cases) {
      const rejected = validateDelegationPolicyBody({ ...BODY, rules: [rule] });
      assert.ok(!rejected.ok, JSON.stringify(rule));
      assert.deepEqual(rejected.problems.map((problem) => problem.path), [path]);
      assert.ok(rejected.problems[0].fix);
    }
  });

  test('a body needs profiles and rules', () => {
    const result = validateDelegationPolicyBody({ profiles: {}, rules: [] });
    assert.deepEqual(result.ok ? [] : result.problems.map((problem) => problem.path), ['profiles', 'rules']);
  });
});

describe('delegation grants', () => {
  const read = { access: 'read' as const };
  const write = { access: 'write' as const };
  const scoped = (...writable: string[]) => ({ access: 'scoped_write' as const, writable });

  test('a spawn may ask for its rule\'s access or less, never more', () => {
    assert.equal(delegationGrantWithin(read, write), true);
    assert.equal(delegationGrantWithin(scoped('docs'), write), true);
    assert.equal(delegationGrantWithin(write, write), true);
    assert.equal(delegationGrantWithin(read, scoped('docs')), true);
    assert.equal(delegationGrantWithin(write, scoped('docs')), false);
    assert.equal(delegationGrantWithin(scoped('docs'), read), false);
    assert.equal(delegationGrantWithin(write, read), false);
  });

  test('under a scoped_write rule, each folder asked is one of the rule\'s or inside one', () => {
    assert.equal(delegationGrantWithin(scoped('docs'), scoped('docs', 'mocks')), true);
    assert.equal(delegationGrantWithin(scoped('docs/specs', 'mocks/a'), scoped('docs', 'mocks')), true);
    assert.equal(delegationGrantWithin(scoped('docs', 'e2e'), scoped('docs', 'mocks')), false);
    assert.equal(delegationGrantWithin(scoped('docsx'), scoped('docs')), false);
  });

  test('a Run\'s recorded delegation reads a legacy access as its tier', () => {
    const recorded = { version: 1, scope: 'user', scopeId: 'u', revision: 2, taskClass: 'exec', profileName: 'astra', profile: { runtimeId: 'codex' } };
    assert.equal(readRunDelegation({ ...recorded, access: 'git_worktree' })?.access, 'write');
    assert.equal(readRunDelegation({ ...recorded, access: 'read_only' })?.access, 'read');
    assert.deepEqual(readRunDelegation({ ...recorded, access: 'scoped_write', writable: ['docs/'] })?.writable, ['docs']);
    assert.equal(readRunDelegation({ ...recorded, access: 'scoped_write' }), null);
    assert.equal(readRunDelegation({ ...recorded, access: 'admin' }), null);
  });
});
