import {
  AGENT_RUN_LIMITS,
  AgentPolicyCategory,
  AgentPolicyDecision,
  AgentRunContractError,
  AgentRunInvocationMode,
  parseSpawnAgentRunRequestV1,
  type AgentContextPolicyV1,
  type AgentPermissionPolicyV1,
  type AgentRunDelegationV1,
  type DelegationAccess,
  type DelegationPolicyV1,
  type EffectiveCapabilitySnapshotV1,
  type ExecutionEnvironmentRequestV1,
  type ParentInvocationAnchorV1,
  type SpawnAgentRunRequestV1,
} from 'michi-shared';
import { DEFAULT_PLATFORM_POLICY } from './runs/effectivePermissionPolicy';
import { policyNeedsFilesystemWrite } from './runs/executionEnvironment';

/**
 * spawn_agent's arguments as the request POST /agent-runs takes, read by
 * that route's parser (parseSpawnAgentRunRequestV1), so a bad call fails
 * with its path and a fix. A call names exactly one target: taskClass or
 * profile, which the chat's delegation policy resolves; agentId; or an
 * ephemeralDefinition, which needs only a name and a runtimeProfile.
 */
export interface SpawnAgentRequestContext {
  workspaceId: string;
  anchor: ParentInvocationAnchorV1;
  /** The caller is a chat (not an Agent Run), whose delegation policy taskClass and profile resolve through. */
  chat: boolean;
  /** The chat's effective delegation policy, or null. */
  policy: DelegationPolicyV1 | null;
  /** The capability snapshot a Run of this runtime gets when its definition names none. */
  defaultCapabilities(runtimeId: string, writes: boolean): EffectiveCapabilitySnapshotV1;
}

export interface SpawnAgentRequest {
  request: SpawnAgentRunRequestV1;
  /** What the policy resolved, kept with the Run; null when the call named no taskClass or profile. */
  delegation: AgentRunDelegationV1 | null;
}

const USAGE = 'Call spawn_agent with {taskClass, task} or {profile, task} under the chat\'s delegation policy, or {agentId, task}, '
  + 'or {ephemeralDefinition: {name, runtimeProfile: {runtimeId}}, task}';

const FIXES: Array<[prefix: string, fix: string]> = [
  ['spawn_agent.ephemeralDefinition', 'Give ephemeralDefinition a name and runtimeProfile.runtimeId; leave out what Michi can fill (capabilitySnapshot, permissionPolicy, contextPolicy)'],
  ['spawn_agent.environment', 'Leave environment out, or pass {"version":1,"kind":"auto"}, {"version":1,"kind":"git_worktree"} or {"version":1,"kind":"shared_workspace","access":"read_only"}'],
  ['spawn_agent.contextManifest', 'Leave contextManifest out'],
  ['spawn_agent.permissionRestriction', 'Leave permissionRestriction out, or pass a whole version 1 permission policy'],
  ['spawn_agent.expectedResult', 'Leave expectedResult out, or pass {"version":1,"format":"result_bundle"}'],
];

function refused(message: string, fix = USAGE): Error {
  return new Error(`spawn_agent: ${message}. Fix: ${fix}`);
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

const CONTEXT_POLICY: AgentContextPolicyV1 = {
  version: 1, includeWorkspaceInstructions: true, allowMessageContext: true, allowFileContext: true,
  allowArtifactContext: true, maxEstimatedChars: AGENT_RUN_LIMITS.contextContent,
};

// A worktree Run's task is written in the workspace's paths; its changes belong in the worktree, for the user to apply.
const WORKTREE_INSTRUCTIONS = 'You work in a git worktree of the workspace: your current directory. A path the task names inside '
  + 'the workspace means the same file here. Change files only here, never in the workspace itself.';

/**
 * The permission ceiling of a delegated Run that names none: build writes;
 * research reads, and keeps its shell, which Codex reads files through (the
 * Run's read-only sandbox and broker keep its commands read-only and
 * offline). It delegates no further.
 */
function delegatedPermissionPolicy(writes: boolean, limits: DelegationPolicyV1['limits']): AgentPermissionPolicyV1 {
  return {
    version: 1, preset: writes ? 'build' : 'research',
    categories: writes ? {} : { [AgentPolicyCategory.ShellExec]: AgentPolicyDecision.Allow },
    maxDelegationDepth: 0, maxConcurrentRuns: 1,
    maxWallTimeMs: limits?.maxWallTimeMs ?? DEFAULT_PLATFORM_POLICY.maxWallTimeMs,
    maxAttempts: limits?.maxAttempts ?? DEFAULT_PLATFORM_POLICY.maxAttempts,
    maxTokens: limits?.maxTokens ?? null, maxSpendMicros: null,
  };
}

const READ_ONLY: ExecutionEnvironmentRequestV1 = { version: 1, kind: 'shared_workspace', access: 'read_only' };

function environmentFor(access: DelegationAccess): ExecutionEnvironmentRequestV1 {
  return access === 'git_worktree' ? { version: 1, kind: 'git_worktree' } : READ_ONLY;
}

/** The definition and environment a taskClass or profile resolves to under the chat's policy. */
function delegated(args: Record<string, unknown>, context: SpawnAgentRequestContext) {
  if (!context.chat) throw refused('taskClass and profile resolve through a chat\'s delegation policy', 'Pass agentId or ephemeralDefinition');
  const policy = context.policy;
  if (!policy) throw refused('this chat has no delegation policy', 'Propose one with propose_delegation_policy, or pass agentId or ephemeralDefinition');
  if (args.environment !== undefined) throw refused('environment is set by the delegation policy', 'Leave environment out');
  const scopeName = `the ${policy.scope} delegation policy`;
  const taskClass = text(args.taskClass);
  const rule = taskClass ? policy.rules.find((candidate) => candidate.taskClass === taskClass) : undefined;
  if (taskClass && !rule) {
    throw refused(`${scopeName} has no rule for taskClass "${taskClass}"`, `Use one of: ${policy.rules.map((candidate) => candidate.taskClass).join(', ')}`);
  }
  if (rule && args.access !== undefined) throw refused('access is set by the taskClass rule', 'Leave access out');
  const profileName = rule?.profile ?? text(args.profile) ?? '';
  if (!Object.prototype.hasOwnProperty.call(policy.profiles, profileName)) {
    throw refused(`${scopeName} has no profile "${profileName}"`, `Use one of: ${Object.keys(policy.profiles).join(', ')}`);
  }
  const access = (rule?.access ?? args.access ?? 'read_only') as DelegationAccess;
  if (access !== 'read_only' && access !== 'git_worktree') throw refused('access must be read_only or git_worktree', 'Leave access out to read only');
  const profile = policy.profiles[profileName];
  const writes = access === 'git_worktree';
  const delegation: AgentRunDelegationV1 = {
    version: 1, scope: policy.scope, scopeId: policy.scopeId, revision: policy.revision,
    taskClass, profileName, profile, access,
  };
  const ephemeralDefinition = {
    version: 1,
    name: taskClass ?? profileName,
    description: rule?.when ?? `Delegated under ${scopeName}`,
    instructions: writes ? WORKTREE_INSTRUCTIONS : 'Read only: do not change files.',
    runtimeProfile: { version: 1, ...profile },
    fallbackChain: [],
    capabilitySnapshot: context.defaultCapabilities(profile.runtimeId, writes),
    permissionPolicy: delegatedPermissionPolicy(writes, policy.limits),
    contextPolicy: CONTEXT_POLICY,
  };
  return { ephemeralDefinition, environment: environmentFor(access), delegation };
}

/**
 * An ephemeral definition as given, with what it left out filled for its
 * runtime and environment. A read-only policy Michi fills allows the shell,
 * which an automatic environment would take for writes: that Run reads in
 * the workspace.
 */
function withDefaults(value: unknown, environment: unknown, context: SpawnAgentRequestContext): { definition: unknown; environment: unknown } {
  const raw = record(value);
  if (!raw) return { definition: value, environment };
  const runtimeProfile = record(raw.runtimeProfile);
  const env = record(environment);
  const given = record(raw.permissionPolicy) as AgentPermissionPolicyV1 | null;
  const writes = given ? policyNeedsFilesystemWrite(given)
    : env?.kind === 'git_worktree' || (env?.kind === 'shared_workspace' && env.access === 'read_write');
  const reads = !given && !writes && (environment === undefined || env?.kind === 'auto');
  const name = text(raw.name);
  const definition = {
    version: 1,
    description: name,
    instructions: '',
    fallbackChain: [],
    contextPolicy: CONTEXT_POLICY,
    ...raw,
    runtimeProfile: runtimeProfile ? { version: 1, ...runtimeProfile } : raw.runtimeProfile,
    capabilitySnapshot: raw.capabilitySnapshot ?? (runtimeProfile ? context.defaultCapabilities(String(runtimeProfile.runtimeId ?? ''), writes) : undefined),
    permissionPolicy: raw.permissionPolicy ?? delegatedPermissionPolicy(writes, undefined),
  };
  return { definition, environment: reads ? READ_ONLY : environment };
}

export function spawnAgentRequest(args: Record<string, unknown>, context: SpawnAgentRequestContext): SpawnAgentRequest {
  const targets = ['taskClass', 'profile', 'agentId', 'ephemeralDefinition'].filter((key) => args[key] !== undefined && args[key] !== null);
  if (targets.length !== 1) throw refused(targets.length ? `${targets.join(' and ')} name more than one target` : 'no target named');
  const resolved = targets[0] === 'taskClass' || targets[0] === 'profile' ? delegated(args, context) : null;
  const ephemeral = targets[0] === 'ephemeralDefinition' ? withDefaults(args.ephemeralDefinition, args.environment, context) : null;
  const environment = resolved?.environment ?? ephemeral?.environment ?? args.environment ?? { version: 1, kind: 'auto' };
  const raw = {
    version: 1,
    workspaceId: context.workspaceId,
    agentId: args.agentId ?? null,
    ephemeralDefinition: resolved?.ephemeralDefinition ?? ephemeral?.definition ?? null,
    task: args.task,
    // The coordinator snapshots this manifest at spawn. Keep the tool payload
    // deterministic so a runtime retry without a native tool-call id reuses the
    // same operation receipt.
    contextManifest: args.contextManifest ?? { version: 1, entries: [], assembledAt: 0, estimatedChars: 0 },
    permissionRestriction: args.permissionRestriction ?? null,
    environment,
    expectedResult: args.expectedResult ?? null,
    completionMode: args.completionMode,
    invocationMode: AgentRunInvocationMode.Delegated,
    runTtlMs: args.runTtlMs ?? null,
    ...context.anchor,
  };
  try {
    return { request: parseSpawnAgentRunRequestV1(raw, 'spawn_agent'), delegation: resolved?.delegation ?? null };
  } catch (error) {
    if (!(error instanceof AgentRunContractError)) throw error;
    const fix = FIXES.find(([prefix]) => error.path.startsWith(prefix))?.[1] ?? USAGE;
    throw new Error(`${error.message}. Fix: ${fix}`);
  }
}
