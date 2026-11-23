import { REASONING_LEVELS, type RuntimeReasoning } from './reasoning';
import { isServiceTierId } from './runtimeContracts';

/**
 * Delegation policies: which work a chat agent hands to an Agent Run, on
 * which runtime and model, with what access. Behind the Agent Runs gate
 * (Settings › Experimental › Agent Runs); every route answers 404 custom_agents_disabled
 * while it is off.
 *
 * A policy belongs to one owner and one scope: the user (every workspace),
 * a workspace, or one chat. A chat follows the most specific policy that
 * exists, whole: its own, else its workspace's, else the user's. Profiles
 * and rules are not merged across scopes.
 *
 * Routes (under /api; bodies and answers are JSON):
 *   GET    /delegation-policies/effective?nodeId=   -> { policy: DelegationPolicyV1 | null }
 *   GET    /delegation-policies/user                -> { policy: DelegationPolicyV1 | null }
 *   GET    /delegation-policies/workspace/:workspaceId
 *   GET    /delegation-policies/chat/:nodeId
 *   PUT    same three paths, body PutDelegationPolicyRequestV1
 *          -> 200 { policy } | 400 { error: 'invalid_policy', problems } | 409 { error: 'policy_changed', current }
 *   DELETE same three paths, ?expectedRevision= optional -> 204 | 404 | 409 { error: 'policy_changed', current }
 *
 * The agent never writes a policy. Its tool propose_delegation_policy
 * stores a pending draft and returns DelegationPolicyProposalResultV1 (the
 * chat renders it as a card from the tool result); only the user's confirm
 * applies it:
 *   GET    /delegation-policy-drafts/:draftId          -> { draft: DelegationPolicyDraftV1, current: DelegationPolicyV1 | null }
 *   POST   /delegation-policy-drafts/:draftId/confirm  -> 200 { draft, policy }
 *          | 409 { error: 'policy_changed', current } (the scope changed since the proposal)
 *          | 409 { error: 'draft_not_pending', draft }
 *   POST   /delegation-policy-drafts/:draftId/discard  -> 200 { draft } | 409 { error: 'draft_not_pending', draft }
 * A newer proposal from the same chat supersedes its pending ones.
 *
 * spawn_agent then takes { taskClass, task } or { profile, task }: the
 * chat's effective policy picks the profile and access, and the Run keeps
 * what it resolved (AgentRunDelegationV1) whatever the policy says later.
 */

export const DELEGATION_SCOPES = ['user', 'workspace', 'chat'] as const;
export type DelegationScope = typeof DELEGATION_SCOPES[number];

/** read_only: the workspace itself, read only. git_worktree: a worktree of it, whose changes the user applies. */
export const DELEGATION_ACCESS = ['read_only', 'git_worktree'] as const;
export type DelegationAccess = typeof DELEGATION_ACCESS[number];

/** prompt: the agent is only told the policy. redirect: Michi also refuses the runtime's own subagent tool (Claude's Agent/Task) and points to spawn_agent. */
export const NATIVE_SUBAGENT_MODES = ['prompt', 'redirect'] as const;
export type NativeSubagentMode = typeof NATIVE_SUBAGENT_MODES[number];

export const DELEGATION_POLICY_LIMITS = {
  profiles: 8, rules: 16, name: 32, taskClass: 48, id: 256, when: 500, guidance: 2_000,
  maxConcurrentPerChat: 16, minWallTimeMs: 60_000, maxWallTimeMs: 24 * 60 * 60 * 1_000, maxAttempts: 8,
  minTokens: 1_000, maxTokens: 100_000_000,
} as const;

/** The runtime, model, reasoning and speed tier a profile's Runs use; omitted fields take the runtime's defaults. */
export interface DelegationProfileV1 {
  runtimeId: string;
  modelId?: string;
  providerId?: string;
  reasoning?: RuntimeReasoning;
  serviceTier?: string;
}

export interface DelegationRuleV1 {
  /** What spawn_agent names: lowercase snake_case, one rule each. */
  taskClass: string;
  /** A key of the policy's profiles. */
  profile: string;
  access: DelegationAccess;
  /** When the work counts as this class, in the user's words, for the agent. */
  when?: string;
}

export interface DelegationLimitsV1 {
  maxConcurrentPerChat?: number;
  maxWallTimeMs?: number;
  maxAttempts?: number;
  maxTokens?: number;
}

/** What a user or agent writes. */
export interface DelegationPolicyBodyV1 {
  nativeSubagents: NativeSubagentMode;
  profiles: Record<string, DelegationProfileV1>;
  rules: DelegationRuleV1[];
  limits?: DelegationLimitsV1;
  guidance?: string;
}

export interface DelegationPolicyV1 extends DelegationPolicyBodyV1 {
  version: 1;
  scope: DelegationScope;
  /** The owner's user id, the workspace id or the chat's node id. */
  scopeId: string;
  /** 1, and one more each time the policy is overwritten. */
  revision: number;
  updatedAt: number;
}

export interface PutDelegationPolicyRequestV1 {
  policy: DelegationPolicyBodyV1;
  /** The revision being overwritten; null creates the scope's policy. */
  expectedRevision: number | null;
}

export type DelegationPolicyDraftStatus = 'pending' | 'confirmed' | 'discarded' | 'superseded';

export interface DelegationPolicyDraftV1 {
  version: 1;
  id: string;
  /** The chat whose agent proposed it, where its card is. */
  nodeId: string;
  scope: DelegationScope;
  scopeId: string;
  policy: DelegationPolicyBodyV1;
  /** The scope's policy revision when proposed; null when it had none. Confirm refuses once it differs. */
  baseRevision: number | null;
  status: DelegationPolicyDraftStatus;
  createdAt: number;
  resolvedAt: number | null;
}

/** propose_delegation_policy's result, which the chat renders as the confirmation card. */
export interface DelegationPolicyProposalResultV1 {
  version: 1;
  status: 'delegation_policy_proposed';
  draftId: string;
  scope: DelegationScope;
  scopeId: string;
  policy: DelegationPolicyBodyV1;
  /** What the scope holds now, for the card's comparison. */
  current: DelegationPolicyV1 | null;
  /** For the agent: what happens next. */
  note: string;
}

/** What a Run resolved from a policy at spawn. */
export interface AgentRunDelegationV1 {
  version: 1;
  scope: DelegationScope;
  scopeId: string;
  revision: number;
  /** The matched rule, or null when spawn_agent named a profile. */
  taskClass: string | null;
  profileName: string;
  profile: DelegationProfileV1;
  access: DelegationAccess;
}

/** A field of a policy that is wrong, and how to fix it. */
export interface DelegationPolicyProblem {
  path: string;
  message: string;
  fix: string;
}

export type ValidatedDelegationPolicyBody =
  | { ok: true; policy: DelegationPolicyBodyV1 }
  | { ok: false; problems: DelegationPolicyProblem[] };

/** A profile name (also what a runtime id looks like), and a rule's task class. */
export const DELEGATION_PROFILE_NAME = /^[a-z][a-z0-9_-]*$/;
export const DELEGATION_TASK_CLASS = /^[a-z][a-z0-9_]*$/;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

class Reader {
  readonly problems: DelegationPolicyProblem[] = [];

  problem(path: string, message: string, fix: string): void {
    this.problems.push({ path, message, fix });
  }

  /** An optional string field, trimmed; undefined when absent or empty. */
  text(raw: Record<string, unknown>, key: string, path: string, max: number, what: string): string | undefined {
    const value = raw[key];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'string') {
      this.problem(path, `${path} must be a string`, `Write the ${what}, or leave it out`);
      return undefined;
    }
    const out = value.trim();
    if (out.length > max) this.problem(path, `${path} is ${out.length} characters long`, `Shorten the ${what} to at most ${max} characters`);
    return out || undefined;
  }

  integer(raw: Record<string, unknown>, key: string, path: string, min: number, max: number): number | undefined {
    const value = raw[key];
    if (value === undefined || value === null) return undefined;
    if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) {
      this.problem(path, `${path} must be a whole number from ${min} to ${max}`, `Give a number from ${min} to ${max}, or leave it out`);
      return undefined;
    }
    return value as number;
  }
}

function readProfile(read: Reader, value: unknown, path: string): DelegationProfileV1 | null {
  const raw = record(value);
  if (!raw) {
    read.problem(path, `${path} must be an object`, 'Give the profile a runtimeId, and optionally modelId, providerId, reasoning and serviceTier');
    return null;
  }
  const runtimeId = read.text(raw, 'runtimeId', `${path}.runtimeId`, DELEGATION_POLICY_LIMITS.name, 'runtime id');
  if (!runtimeId && (raw.runtimeId == null || typeof raw.runtimeId === 'string')) {
    read.problem(`${path}.runtimeId`, `${path}.runtimeId is missing`, 'Name the runtime the Runs use, such as "codex" or "claude"');
  } else if (runtimeId && !DELEGATION_PROFILE_NAME.test(runtimeId)) {
    read.problem(`${path}.runtimeId`, `Runtime id "${runtimeId}" is not valid`, 'Use the runtime\'s id, such as "codex" or "claude"');
  }
  const profile: DelegationProfileV1 = { runtimeId: runtimeId ?? '' };
  const modelId = read.text(raw, 'modelId', `${path}.modelId`, DELEGATION_POLICY_LIMITS.id, 'model id');
  if (modelId) profile.modelId = modelId;
  const providerId = read.text(raw, 'providerId', `${path}.providerId`, DELEGATION_POLICY_LIMITS.id, 'provider id');
  if (providerId) profile.providerId = providerId;
  if (raw.reasoning !== undefined && raw.reasoning !== null) {
    if (REASONING_LEVELS.includes(raw.reasoning as RuntimeReasoning)) profile.reasoning = raw.reasoning as RuntimeReasoning;
    else read.problem(`${path}.reasoning`, `${path}.reasoning is not a reasoning level`, `Use one of: ${REASONING_LEVELS.join(', ')}`);
  }
  const serviceTier = read.text(raw, 'serviceTier', `${path}.serviceTier`, DELEGATION_POLICY_LIMITS.name, 'speed tier');
  if (serviceTier && !isServiceTierId(serviceTier)) read.problem(`${path}.serviceTier`, `Speed tier "${serviceTier}" is not valid`, 'Use the tier\'s id, such as "ultrafast", or leave it out for the standard tier');
  else if (serviceTier) profile.serviceTier = serviceTier;
  return profile;
}

function readProfiles(read: Reader, value: unknown): Record<string, DelegationProfileV1> {
  const raw = record(value);
  const count = raw ? Object.keys(raw).length : 0;
  if (!raw || count === 0 || count > DELEGATION_POLICY_LIMITS.profiles) {
    read.problem('profiles', raw ? `profiles has ${count} entries` : 'profiles must be an object', `Name 1-${DELEGATION_POLICY_LIMITS.profiles} profiles, such as {"codex-quick": {"runtimeId": "codex"}}`);
  }
  const profiles: Record<string, DelegationProfileV1> = {};
  for (const [name, item] of Object.entries(raw ?? {})) {
    if (!DELEGATION_PROFILE_NAME.test(name) || name.length > DELEGATION_POLICY_LIMITS.name) {
      read.problem(`profiles.${name}`, `Profile name "${name}" is not valid`, `Use up to ${DELEGATION_POLICY_LIMITS.name} lowercase letters, digits, "-" and "_", starting with a letter`);
      continue;
    }
    const profile = readProfile(read, item, `profiles.${name}`);
    if (profile) profiles[name] = profile;
  }
  return profiles;
}

function readRules(read: Reader, value: unknown, profileNames: readonly string[]): DelegationRuleV1[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > DELEGATION_POLICY_LIMITS.rules) {
    read.problem('rules', Array.isArray(value) ? `rules has ${value.length} entries` : 'rules must be a list', `List 1-${DELEGATION_POLICY_LIMITS.rules} rules, each {taskClass, profile, access}`);
  }
  const taskClasses = new Set<string>();
  return (Array.isArray(value) ? value : []).flatMap((item, index): DelegationRuleV1[] => {
    const path = `rules[${index}]`;
    const raw = record(item);
    if (!raw) {
      read.problem(path, `${path} must be an object`, 'Give each rule a taskClass, profile and access');
      return [];
    }
    const taskClass = read.text(raw, 'taskClass', `${path}.taskClass`, DELEGATION_POLICY_LIMITS.taskClass, 'task class') ?? '';
    if (!DELEGATION_TASK_CLASS.test(taskClass)) {
      read.problem(`${path}.taskClass`, taskClass ? `Task class "${taskClass}" is not valid` : `${path}.taskClass is missing`, 'Use lowercase snake_case starting with a letter, such as "simple_research"');
    } else if (taskClasses.has(taskClass)) {
      read.problem(`${path}.taskClass`, `Task class "${taskClass}" has two rules`, 'Keep one rule per task class');
    }
    taskClasses.add(taskClass);
    const profile = typeof raw.profile === 'string' ? raw.profile.trim() : '';
    if (!profileNames.includes(profile)) {
      read.problem(`${path}.profile`, profile ? `Profile "${profile}" is not in profiles` : `${path}.profile is missing`, profileNames.length ? `Use one of: ${profileNames.join(', ')}` : 'Name a profile defined in profiles');
    }
    if (!DELEGATION_ACCESS.includes(raw.access as DelegationAccess)) {
      read.problem(`${path}.access`, `${path}.access must be ${DELEGATION_ACCESS.join(' or ')}`, 'Use read_only for research, git_worktree for work that changes files');
    }
    const when = read.text(raw, 'when', `${path}.when`, DELEGATION_POLICY_LIMITS.when, 'condition');
    return [{ taskClass, profile, access: raw.access as DelegationAccess, ...(when ? { when } : {}) }];
  });
}

function readLimits(read: Reader, value: unknown): DelegationLimitsV1 | undefined {
  if (value === undefined || value === null) return undefined;
  const raw = record(value);
  if (!raw) {
    read.problem('limits', 'limits must be an object', 'Give maxConcurrentPerChat, maxWallTimeMs, maxAttempts or maxTokens, or leave limits out');
    return undefined;
  }
  const L = DELEGATION_POLICY_LIMITS;
  const limits: DelegationLimitsV1 = {};
  const maxConcurrentPerChat = read.integer(raw, 'maxConcurrentPerChat', 'limits.maxConcurrentPerChat', 1, L.maxConcurrentPerChat);
  if (maxConcurrentPerChat !== undefined) limits.maxConcurrentPerChat = maxConcurrentPerChat;
  const maxWallTimeMs = read.integer(raw, 'maxWallTimeMs', 'limits.maxWallTimeMs', L.minWallTimeMs, L.maxWallTimeMs);
  if (maxWallTimeMs !== undefined) limits.maxWallTimeMs = maxWallTimeMs;
  const maxAttempts = read.integer(raw, 'maxAttempts', 'limits.maxAttempts', 1, L.maxAttempts);
  if (maxAttempts !== undefined) limits.maxAttempts = maxAttempts;
  const maxTokens = read.integer(raw, 'maxTokens', 'limits.maxTokens', L.minTokens, L.maxTokens);
  if (maxTokens !== undefined) limits.maxTokens = maxTokens;
  return Object.keys(limits).length ? limits : undefined;
}

/** A policy body as a user or agent wrote it, with every problem found and how to fix it. nativeSubagents defaults to prompt. */
export function validateDelegationPolicyBody(value: unknown): ValidatedDelegationPolicyBody {
  const raw = record(value);
  if (!raw) return { ok: false, problems: [{ path: '', message: 'The policy must be an object', fix: 'Pass profiles and rules, and optionally nativeSubagents, limits and guidance' }] };
  const read = new Reader();
  const nativeSubagents = raw.nativeSubagents ?? 'prompt';
  if (!NATIVE_SUBAGENT_MODES.includes(nativeSubagents as NativeSubagentMode)) {
    read.problem('nativeSubagents', 'nativeSubagents must be prompt or redirect', 'Use redirect to refuse the runtime\'s own subagent tool and point the agent to spawn_agent, else prompt');
  }
  const profileNames = record(raw.profiles) ? Object.keys(raw.profiles as object) : [];
  const profiles = readProfiles(read, raw.profiles);
  const rules = readRules(read, raw.rules, profileNames);
  const limits = readLimits(read, raw.limits);
  const guidance = read.text(raw, 'guidance', 'guidance', DELEGATION_POLICY_LIMITS.guidance, 'guidance');
  if (read.problems.length) return { ok: false, problems: read.problems };
  return {
    ok: true,
    policy: {
      nativeSubagents: nativeSubagents as NativeSubagentMode, profiles, rules,
      ...(limits ? { limits } : {}), ...(guidance ? { guidance } : {}),
    },
  };
}

/** The policy that applies to a chat: its own, else its workspace's, else the user's. */
export function effectiveDelegationPolicy(policies: {
  chat?: DelegationPolicyV1 | null;
  workspace?: DelegationPolicyV1 | null;
  user?: DelegationPolicyV1 | null;
}): DelegationPolicyV1 | null {
  return policies.chat ?? policies.workspace ?? policies.user ?? null;
}
