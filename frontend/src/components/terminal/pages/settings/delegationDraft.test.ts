import { describe, expect, it } from 'vitest';
import type { DelegationPolicyBodyV1 } from '../../../../services/api/delegationPolicies';
import { baseProfileName, compactTokens, draftProblems, limitsLine, newRoute, routeTaskClass, slugTaskClass, toBody, toDraft } from './delegationDraft';

const SOL = { runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol', reasoning: 'high' as const };
const body = (patch: Partial<DelegationPolicyBodyV1> = {}): DelegationPolicyBodyV1 => ({
  nativeSubagents: 'prompt',
  profiles: { 'codex-quick': SOL },
  rules: [{ taskClass: 'simple_research', profile: 'codex-quick', access: 'read' }, { taskClass: 'review', profile: 'codex-quick', access: 'read' }],
  ...patch,
});

describe('delegationDraft', () => {
  it('reads and writes a policy unchanged, unused profiles included', () => {
    const policy = body({ profiles: { 'codex-quick': SOL, spare: { runtimeId: 'kiro' } }, limits: { maxWallTimeMs: 90_000 }, guidance: 'Be brief.' });
    expect(toBody(toDraft(policy))).toEqual(policy);
  });

  it('round trips a scoped route and only saves fields that apply to its access', () => {
    const rule = body().rules[0];
    const scoped = body({ rules: [{ ...rule, access: 'scoped_write', writable: ['docs'], worktreeBase: 'head' }] });
    const draft = toDraft(scoped);
    expect(toBody(draft)).toEqual(scoped);
    draft.routes[0].access = 'write';
    expect(toBody(draft).rules).toEqual([{ ...rule, access: 'write', worktreeBase: 'head' }]);
    draft.routes[0].access = 'read';
    expect(toBody(draft).rules).toEqual([rule]);
    draft.routes[0].access = 'scoped_write';
    draft.routes[0].writable = [];
    expect(draftProblems(draft)).toEqual(['Add at least one folder.']);
  });

  it('keeps a policy that is off off, and writes nothing for one that is on', () => {
    const off = body({ enabled: false });
    expect(toDraft(off).enabled).toBe(false);
    expect(toBody(toDraft(off))).toEqual(off);
    expect('enabled' in toBody(toDraft(body()))).toBe(false);
  });

  it('gives a changed route a profile of its own while the others keep theirs, and lets equal routes share one', () => {
    const draft = toDraft(body());
    draft.routes[1] = { ...draft.routes[1], profile: { ...SOL, reasoning: 'xhigh' } };
    const split = toBody(draft);
    expect(split.rules.map((rule) => rule.profile)).toEqual(['codex-quick', 'codex-gpt-6-1-sol']);
    expect(split.profiles['codex-gpt-6-1-sol']).toEqual({ ...SOL, reasoning: 'xhigh' });

    // Both changed alike: the first takes the name back and the second shares it.
    draft.routes[0] = { ...draft.routes[0], profile: { ...SOL, reasoning: 'xhigh' } };
    const shared = toBody(draft);
    expect(shared.rules.map((rule) => rule.profile)).toEqual(['codex-quick', 'codex-quick']);
    expect(Object.keys(shared.profiles)).toEqual(['codex-quick']);

    // A new route on a profile some route has joins it.
    draft.routes.push({ ...newRoute({ runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol', reasoning: 'xhigh' }), label: 'Small change' });
    expect(toBody(draft).rules[2]).toEqual({ taskClass: 'small_change', profile: 'codex-quick', access: 'read' });
  });

  it('keeps a task class while its name reads the same, and names new ones from what was typed', () => {
    const [route] = toDraft(body()).routes;
    expect(route.label).toBe('Simple research');
    expect(routeTaskClass(route)).toBe('simple_research');
    expect(routeTaskClass({ ...route, label: 'PR review!' })).toBe('pr_review');
    expect(slugTaskClass('2nd opinion')).toBe('task_2nd_opinion');
    expect(baseProfileName({ runtimeId: 'claude', modelId: 'global.anthropic.claude-opus-5-5' })).toBe('claude-claude-opus-5-5');
    expect(baseProfileName({ runtimeId: 'kiro' })).toBe('kiro-default');
  });

  it('says what stops a save', () => {
    const draft = toDraft(body());
    draft.routes[1] = { ...draft.routes[1], label: 'simple research' };
    draft.routes.push(newRoute());
    expect(draftProblems(draft)).toEqual(['Give each route its own name.', 'Name the route.', 'Pick a runtime for the route.']);
    expect(draftProblems(toDraft(body({ rules: [] })))).toEqual(['Add a route.']);
  });

  it('words limits shortly', () => {
    expect(limitsLine({ maxConcurrentPerChat: 4, maxWallTimeMs: 1_200_000, maxTokens: 400_000 })).toBe('4 at once · 20 min · 400k tokens');
    expect(limitsLine({ maxAttempts: 1 })).toBe('1 attempt');
    expect(limitsLine({})).toBe('None');
    expect([compactTokens(2_000_000), compactTokens(1_500_000), compactTokens(123_456)]).toEqual(['2M', '1.5M', '123,456']);
  });
});
