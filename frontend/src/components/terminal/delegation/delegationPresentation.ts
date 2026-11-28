import type {
  DelegationAccess, DelegationLimitsV1, DelegationPolicyBodyV1, DelegationProfileV1, DelegationRuleV1, DelegationScope, NativeSubagentMode,
} from '../../../services/api/delegationPolicies';

/** A delegation policy in words, for its confirmation card and Settings › Delegation. */

export const SCOPE_LABEL: Record<DelegationScope, string> = { user: 'Your defaults', workspace: 'This workspace', chat: 'This chat' };

export const NATIVE_MODES: ReadonlyArray<{ value: NativeSubagentMode; label: string; description: string }> = [
  { value: 'prompt', label: 'Allowed', description: 'Agents are told the routes and may still use their runtime’s own subagents.' },
  { value: 'redirect', label: 'Use routes', description: 'Claude Code’s own subagents are stopped; Codex and Kiro are told to use the routes.' },
];
export const NATIVE_LABEL = Object.fromEntries(NATIVE_MODES.map((mode) => [mode.value, mode.label])) as Record<NativeSubagentMode, string>;

export const ACCESS_LABEL: Record<DelegationAccess, string> = { read: 'Read-only', scoped_write: 'Selected folders', write: 'Whole workspace' };

export const folderCountLabel = (count: number) => `${count} ${count === 1 ? 'folder' : 'folders'}`;

/** simple_research → Simple research. */
export function taskClassLabel(taskClass: string): string {
  const words = taskClass.replace(/[_-]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : taskClass;
}

/**
 * A model id as words, for when no catalog names it: the provider prefix goes,
 * the dashes become spaces, except GPT keeps its version.
 * openai.gpt-6.2-astra → GPT-6.2 Astra.
 */
export function modelIdLabel(modelId: string): string {
  const words = modelId.replace(/^[a-z0-9-]+\./i, '').split(/[-_\s]+/).filter(Boolean);
  if (words.length === 0) return modelId;
  return words.map((word) => (/^(gpt|llm|ai)$/i.test(word) ? word.toUpperCase() : word[0].toUpperCase() + word.slice(1))).join(' ')
    .replace(/^GPT (?=\d)/, 'GPT-');
}

/** ultrafast → Ultrafast. */
export function tierLabel(tier: string): string {
  return tier[0].toUpperCase() + tier.slice(1);
}

/** The limits one by one, for the card's pills: "3 at once per chat", "10 min per run". */
export function limitParts(limits: DelegationLimitsV1 = {}): string[] {
  return limitsSummary(limits).split(' · ').filter(Boolean);
}

/** 600000 → "10", 90000 → "1.5": a wall time in minutes, to a tenth. */
export function minutes(ms: number): string {
  return String(Math.round(ms / 6_000) / 10);
}

/** "3 at once per chat · 10 min per run · 200,000 tokens per run"; empty when there are none. */
export function limitsSummary(limits: DelegationLimitsV1 = {}): string {
  return [
    limits.maxConcurrentPerChat && `${limits.maxConcurrentPerChat} at once per chat`,
    limits.maxWallTimeMs && `${minutes(limits.maxWallTimeMs)} min per run`,
    limits.maxAttempts && `${limits.maxAttempts} ${limits.maxAttempts === 1 ? 'attempt' : 'attempts'} per run`,
    limits.maxTokens && `${limits.maxTokens.toLocaleString('en-US')} tokens per run`,
  ].filter(Boolean).join(' · ');
}

interface ResolvedRule { rule: DelegationRuleV1; profile: DelegationProfileV1 | undefined }

export type DelegationChange =
  | { kind: 'added'; next: ResolvedRule }
  | { kind: 'removed'; was: ResolvedRule }
  | { kind: 'changed'; next: ResolvedRule; was: ResolvedRule }
  | { kind: 'when'; taskClass: string }
  /** A profile no rule uses; `profile` is the one removed, or what it is now. */
  | { kind: 'profile'; name: string; change: 'Added' | 'Removed' | 'Changed'; profile: DelegationProfileV1; was?: DelegationProfileV1 }
  | { kind: 'native'; from: NativeSubagentMode; to: NativeSubagentMode }
  | { kind: 'limits'; from: string; to: string }
  | { kind: 'guidance' }
  /** Confirming turns the policy on or off. */
  | { kind: 'enabled'; on: boolean };

const resolve = (policy: DelegationPolicyBodyV1, rule: DelegationRuleV1): ResolvedRule => ({ rule, profile: policy.profiles[rule.profile] });
const sameProfile = (a: DelegationProfileV1 | undefined, b: DelegationProfileV1 | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const sameTarget = (a: ResolvedRule, b: ResolvedRule) => a.rule.access === b.rule.access && a.rule.worktreeBase === b.rule.worktreeBase
  && (a.rule.writable ?? []).length === (b.rule.writable ?? []).length
  && (a.rule.writable ?? []).every((folder) => b.rule.writable?.includes(folder)) && sameProfile(a.profile, b.profile);

/** The profiles no rule names, which no rule line shows, though spawn_agent can still run them by name. */
export function unusedProfiles(policy: DelegationPolicyBodyV1): string[] {
  const used = new Set(policy.rules.map((rule) => rule.profile));
  return Object.keys(policy.profiles).filter((name) => !used.has(name));
}

/** What saving `next` over `current` changes, rule by rule (a rule is its task class), then the profiles no rule uses. */
export function policyChanges(current: DelegationPolicyBodyV1, next: DelegationPolicyBodyV1): DelegationChange[] {
  const changes: DelegationChange[] = [];
  const on = next.enabled !== false;
  if ((current.enabled !== false) !== on) changes.push({ kind: 'enabled', on });
  const before = new Map(current.rules.map((rule) => [rule.taskClass, resolve(current, rule)]));
  for (const rule of next.rules) {
    const now = resolve(next, rule);
    const was = before.get(rule.taskClass);
    if (!was) changes.push({ kind: 'added', next: now });
    else if (!sameTarget(was, now)) changes.push({ kind: 'changed', next: now, was });
    else if ((was.rule.when ?? '') !== (rule.when ?? '')) changes.push({ kind: 'when', taskClass: rule.taskClass });
    before.delete(rule.taskClass);
  }
  for (const was of before.values()) changes.push({ kind: 'removed', was });
  // A rule's change shows its profile's; the others are compared by name.
  for (const name of unusedProfiles(next)) {
    const profile = next.profiles[name];
    if (!Object.hasOwn(current.profiles, name)) changes.push({ kind: 'profile', name, change: 'Added', profile });
    else if (!sameProfile(current.profiles[name], profile)) changes.push({ kind: 'profile', name, change: 'Changed', profile, was: current.profiles[name] });
  }
  for (const name of unusedProfiles(current)) {
    if (!Object.hasOwn(next.profiles, name)) changes.push({ kind: 'profile', name, change: 'Removed', profile: current.profiles[name] });
  }
  if (current.nativeSubagents !== next.nativeSubagents) changes.push({ kind: 'native', from: current.nativeSubagents, to: next.nativeSubagents });
  const limits = { from: limitsSummary(current.limits) || 'None', to: limitsSummary(next.limits) || 'None' };
  if (limits.from !== limits.to) changes.push({ kind: 'limits', ...limits });
  if ((current.guidance ?? '').trim() !== (next.guidance ?? '').trim()) changes.push({ kind: 'guidance' });
  return changes;
}
