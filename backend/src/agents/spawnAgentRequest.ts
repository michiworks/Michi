import {
  AGENT_RUN_LIMITS,
  AgentRunContractError,
  AgentRunInvocationMode,
  parseSpawnAgentRunRequestV1,
  type AgentContextPolicyV1,
  type AgentPermissionPolicyV1,
  type AgentRunDelegationV1,
  type DelegationPolicyV1,
  type DelegationProfileV1,
  type EffectiveAgentDefinitionV1,
  type EffectiveCapabilitySnapshotV1,
  type ExecutionEnvironmentRequestV1,
  type ParentInvocationAnchorV1,
  type SpawnAgentRunRequestV1,
  delegationAccessWrites,
  delegationGrantWithin,
} from 'michi-shared';
import { policyNeedsFilesystemWrite } from './runs/executionEnvironment';
import { requestedDelegationGrant, resolveExecutorProfile } from '../services/runs/callerContext';
import { delegatedPermissionPolicy, roleEnvironment } from '../services/workflows/roles';

/**
 * spawn_agent's arguments as the request POST /agent-runs takes, read by
 * that route's parser (parseSpawnAgentRunRequestV1), so a bad call fails
 * with its path and a fix. A call names exactly one target: taskClass or
 * profile, which the chat's delegation policy resolves; agentId; or an
 * ephemeralDefinition, which needs only a name and a runtimeProfile.
 */
export interface SpawnAgentRequestContext {
  workspaceId: string;
  workspaceIsGit: boolean;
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
  ['spawn_agent.environment', 'Leave environment out, or pass {"version":1,"kind":"auto"}, {"version":1,"kind":"git_worktree"} (optional base: "checkout" or "head", or baseRef for a branch, tag or commit with base omitted or "head") or {"version":1,"kind":"shared_workspace","access":"read_only"}'],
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

// Task paths are relative to the workspace. The worker makes its changes in its own checkout.
const WORKTREE_INSTRUCTIONS = 'You work in a git worktree of the workspace: your current directory. A path the task names inside '
  + 'the workspace means the same file here. Change files only here, never in the workspace itself. Do not stage or commit: '
  + 'when you finish, Michi collects your changes into a commit.';

const READ_ONLY: ExecutionEnvironmentRequestV1 = roleEnvironment('read-only', 'none');

/**
 * The ephemeral definition of a Run a role resolved to (a delegated spawn, a
 * workflow step's agent()): its runtime profile and permission ceiling,
 * instructions for where it may write, and the capabilities its runtime gets
 * by default.
 */
export function roleRunDefinition(input: {
  name: string; description: string; profile: DelegationProfileV1; permissionPolicy: AgentPermissionPolicyV1;
  writes: boolean; capabilitySnapshot: EffectiveCapabilitySnapshotV1; inWorktree?: boolean; writable?: string[];
}): EffectiveAgentDefinitionV1 {
  const location = input.inWorktree === false ? 'You work in the workspace: your current directory. Change only what the task asks for.' : WORKTREE_INSTRUCTIONS;
  const scope = input.writable ? ` Write only in these folders: ${input.writable.join(', ')}. Everything else is read-only.` : '';
  return {
    version: 1,
    name: input.name,
    description: input.description,
    instructions: input.writes ? location + scope : 'Read only: do not change files.',
    runtimeProfile: { version: 1, ...input.profile },
    fallbackChain: [],
    capabilitySnapshot: input.capabilitySnapshot,
    permissionPolicy: input.permissionPolicy,
    contextPolicy: CONTEXT_POLICY,
  };
}

/** The definition and environment a taskClass or profile resolves to under the chat's policy. */
function delegated(args: Record<string, unknown>, context: SpawnAgentRequestContext) {
  if (!context.chat) throw refused('taskClass and profile resolve through a chat\'s delegation policy', 'Pass agentId or ephemeralDefinition');
  const policy = context.policy;
  if (!policy) throw refused('this chat has no delegation policy', 'Propose one with propose_delegation_policy, or pass agentId or ephemeralDefinition; if the user turned delegation off in Settings, do the work yourself');
  if (args.environment !== undefined) throw refused('environment is set by the delegation policy', 'Leave environment out');
  const scopeName = `the ${policy.scope} delegation policy`;
  const taskClass = text(args.taskClass);
  const resolved = resolveExecutorProfile(policy, taskClass ? { taskClass } : { profile: text(args.profile) ?? '' });
  if (!resolved.ok) throw refused(resolved.message, resolved.fix);
  const asked = requestedDelegationGrant(args, resolved);
  if (!asked.ok) throw refused(asked.message, asked.fix);
  if (taskClass && !delegationGrantWithin(asked, resolved)) {
    const ceiling = resolved.access + (resolved.writable ? ` in ${resolved.writable.join(', ')}` : '');
    throw refused(`taskClass "${taskClass}" allows at most ${ceiling}`, `Pass access at most ${ceiling}`);
  }
  const { access, writable } = asked;
  const writes = delegationAccessWrites(access);
  // Without Git a Run that writes works in the workspace folder (runWritesInPlace).
  const inWorktree = writes && context.workspaceIsGit;
  const { profile, source } = resolved;
  const delegation: AgentRunDelegationV1 = {
    version: 1, ...source!, profile, access, ...(writable ? { writable } : {}),
  };
  const ephemeralDefinition = roleRunDefinition({
    name: taskClass ?? delegation.profileName,
    description: resolved.when ?? `Delegated under ${scopeName}`,
    profile,
    permissionPolicy: delegatedPermissionPolicy(writes, policy.limits),
    writes, inWorktree, writable,
    capabilitySnapshot: context.defaultCapabilities(profile.runtimeId, writes),
  });
  const environment = writes ? roleEnvironment('write', inWorktree ? 'worktree' : 'none', resolved.worktreeBase, writable) : READ_ONLY;
  return { ephemeralDefinition, environment, delegation };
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
  let environment = resolved?.environment ?? ephemeral?.environment ?? args.environment ?? { version: 1, kind: 'auto' };
  if (args.baseRef !== undefined) {
    const env = record(environment);
    if (!context.workspaceIsGit) throw refused('baseRef requires a Git workspace', 'Leave baseRef out or use a Git workspace');
    if (env?.kind !== 'git_worktree') throw refused('baseRef requires git_worktree access', resolved
      ? 'Leave baseRef out or pass scoped_write or write access under a rule that allows it'
      : 'Pass a git_worktree environment or leave baseRef out');
    if (!resolved && env.base === 'checkout') throw refused('baseRef cannot be used with base "checkout"', 'Leave base out or set it to "head"');
    environment = { ...env, base: resolved || env.base === undefined ? 'head' : env.base, baseRef: args.baseRef };
  }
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
    // A title past the limit is cut, not refused: it only names the Run.
    title: typeof args.title === 'string' ? args.title.replace(/\s+/g, ' ').trim().slice(0, AGENT_RUN_LIMITS.title) : null,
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
