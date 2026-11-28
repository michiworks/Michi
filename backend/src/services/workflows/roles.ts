import {
  AgentPolicyCategory,
  AgentPolicyDecision,
  DELEGATION_POLICY_LIMITS,
  DELEGATION_PROFILE_NAME,
  REASONING_LEVELS,
  WORKFLOW_ROLE_ACCESS,
  WORKFLOW_ROLE_CONTEXTS,
  WORKFLOW_ROLE_EXECUTORS,
  WORKFLOW_ROLE_ISOLATION,
  delegationAccessWrites,
  isServiceTierId,
  type AgentPermissionPolicyV1,
  type DelegationPolicyV1,
  type DelegationProfileV1,
  type DelegationScope,
  type ExecutionEnvironmentRequestV1,
  type RuntimeReasoning,
  type WorktreeBase,
  type WorkflowRoleAccess,
  type WorkflowRoleContext,
  type WorkflowRoleExecutor,
  type WorkflowRoleIsolation,
  type WorkflowScriptProblem,
} from 'michi-shared';
import { DEFAULT_PLATFORM_POLICY } from '../../agents/runs/effectivePermissionPolicy';
import { resolveExecutorProfile } from '../runs/callerContext';

/**
 * A workflow role (shared/src/workflowScript.ts WorkflowRoleSpecV1) or a
 * spawn_agent taskClass/profile, resolved against the chat's delegation
 * policy: the runtime profile its steps use, its access, the executor, and
 * the environment and permission ceiling of its Agent Runs. Pure: whether the
 * runtime is enabled here, and can be this executor, is the caller's check.
 */
export interface ResolvedRole {
  profile: DelegationProfileV1;
  access: WorkflowRoleAccess;
  executor: WorkflowRoleExecutor;
  /** Thread roles start fresh or as a fork of the chat; run roles always start fresh. */
  context: WorkflowRoleContext;
  /** none for read-only roles and threads: they work in this checkout. */
  isolation: WorkflowRoleIsolation;
  /** An Agent Library definition the role uses. */
  agent?: string;
  /** The policy rule or profile it came from; null when the role wrote its runtime out. */
  source: { scope: DelegationScope; scopeId: string; revision: number; taskClass: string | null; profileName: string } | null;
  /** A run role's Agent Runs: their environment and permission ceiling. */
  environment: ExecutionEnvironmentRequestV1;
  permissionPolicy: AgentPermissionPolicyV1;
}

export type RoleResolution = { ok: true; role: ResolvedRole } | { ok: false; problems: WorkflowScriptProblem[] };

const TARGET_KEYS = ['taskClass', 'profile', 'runtime'] as const;
const PROFILE_KEYS = ['provider', 'model', 'effort', 'tier'] as const;
const ROLE_KEYS: ReadonlySet<string> = new Set([...TARGET_KEYS, ...PROFILE_KEYS, 'access', 'executor', 'context', 'isolation', 'agent']);

const READ_ONLY: ExecutionEnvironmentRequestV1 = { version: 1, kind: 'shared_workspace', access: 'read_only' };

/** The environment a role's Agent Runs get: read-only in the workspace, a worktree, or writing in the workspace. */
export function roleEnvironment(access: WorkflowRoleAccess, isolation: WorkflowRoleIsolation, base?: WorktreeBase, writable?: string[]): ExecutionEnvironmentRequestV1 {
  if (access === 'read-only') return READ_ONLY;
  const folders = writable ? { writable } : {};
  return isolation === 'worktree' ? { version: 1, kind: 'git_worktree', ...folders, ...(base ? { base } : {}) }
    : { version: 1, kind: 'shared_workspace', access: 'read_write', ...folders };
}

/**
 * Why an agent() call may not ask for `asked` isolation with this role; null
 * when it may. A writing role from a taskClass rule writes only in a worktree
 * (resolveRole lets a rule's role write only when the rule is write),
 * so 'none' would write in the checkout against the delegation policy; in a
 * workspace without Git, where it writes in place already, it may say so.
 */
export function stepIsolationRefusal(roleName: string, role: ResolvedRole, asked: unknown): string | null {
  if (asked !== 'none' || role.access !== 'write' || !role.source?.taskClass || role.isolation === 'none') return null;
  return `role "${roleName}" (taskClass "${role.source.taskClass}") writes only in a worktree under the delegation policy: leave isolation out`;
}

/** Where an agent() step of `role` works: the call's isolation within what the role allows, else the role's; a read-only role in the checkout. */
export function stepIsolation(role: ResolvedRole, asked: unknown): WorkflowRoleIsolation {
  if (role.access !== 'write') return 'none';
  if (asked === 'worktree') return 'worktree';
  if (asked === 'none' && stepIsolationRefusal('', role, asked) === null) return 'none';
  return role.isolation;
}

/**
 * The permission ceiling of a delegated Run that names none: build writes;
 * research reads, and keeps its shell, which Codex reads files through (the
 * Run's read-only sandbox and broker keep its commands read-only and
 * offline). It delegates no further.
 */
export function delegatedPermissionPolicy(writes: boolean, limits: DelegationPolicyV1['limits']): AgentPermissionPolicyV1 {
  return {
    version: 1, preset: writes ? 'build' : 'research',
    categories: writes ? {} : { [AgentPolicyCategory.ShellExec]: AgentPolicyDecision.Allow },
    maxDelegationDepth: 0, maxConcurrentRuns: 1,
    maxWallTimeMs: limits?.maxWallTimeMs ?? DEFAULT_PLATFORM_POLICY.maxWallTimeMs,
    maxAttempts: limits?.maxAttempts ?? DEFAULT_PLATFORM_POLICY.maxAttempts,
    maxTokens: limits?.maxTokens ?? null, maxSpendMicros: null,
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

class Problems {
  readonly list: WorkflowScriptProblem[] = [];
  constructor(private readonly path: string) {}

  add(field: string, message: string, fix: string): void {
    this.list.push({ path: field ? `${this.path}.${field}` : this.path, message, fix });
  }

  /** An optional string field; undefined when absent, null when malformed (reported). */
  text(raw: Record<string, unknown>, key: string, max: number, what: string): string | undefined | null {
    const value = raw[key];
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || !value.trim() || value.length > max) {
      this.add(key, `${this.path}.${key} must be a ${what} of 1-${max} characters`, `Write the ${what}, or leave ${key} out`);
      return null;
    }
    return value.trim();
  }

  choice<T extends string>(raw: Record<string, unknown>, key: string, values: readonly T[]): T | undefined | null {
    const value = raw[key];
    if (value === undefined) return undefined;
    if (values.includes(value as T)) return value as T;
    this.add(key, `${this.path}.${key} must be ${values.join(' or ')}`, `Use one of: ${values.join(', ')}, or leave ${key} out`);
    return null;
  }
}

/** The profile a role that writes its runtime out names; null when malformed (reported). */
function writtenProfile(raw: Record<string, unknown>, problems: Problems): DelegationProfileV1 | null {
  const runtimeId = problems.text(raw, 'runtime', DELEGATION_POLICY_LIMITS.name, 'runtime id');
  if (runtimeId && !DELEGATION_PROFILE_NAME.test(runtimeId)) {
    problems.add('runtime', `Runtime id "${runtimeId}" is not valid`, 'Use the runtime\'s id, such as "codex" or "claude"');
  }
  const providerId = problems.text(raw, 'provider', DELEGATION_POLICY_LIMITS.id, 'provider id');
  const modelId = problems.text(raw, 'model', DELEGATION_POLICY_LIMITS.id, 'model id');
  const reasoning = problems.choice(raw, 'effort', REASONING_LEVELS) as RuntimeReasoning | undefined | null;
  const serviceTier = problems.text(raw, 'tier', DELEGATION_POLICY_LIMITS.name, 'speed tier id');
  if (serviceTier && !isServiceTierId(serviceTier)) {
    problems.add('tier', `Speed tier "${serviceTier}" is not valid`, 'Use the tier\'s id, such as "ultrafast", or leave tier out for the standard tier');
  }
  if (!runtimeId || [providerId, modelId, reasoning, serviceTier].includes(null)) return null;
  return {
    runtimeId,
    ...(modelId ? { modelId } : {}),
    ...(providerId ? { providerId } : {}),
    ...(reasoning ? { reasoning } : {}),
    ...(serviceTier ? { serviceTier } : {}),
  };
}

/**
 * A role named by its delegation policy rule (taskClass), a policy profile,
 * or a runtime written out, resolved under `policy` (the chat's effective
 * one; null when it has none). Problems name `path` (e.g.
 * `meta.agents.codexRev`) and say how to fix each. A taskClass rule caps the
 * role's access: a read-only rule makes a read-only role, and a worktree rule
 * lets it write only in a worktree. Defaults: read-only, run, fresh, and a
 * worktree for a run that writes. In a workspace without Git
 * (`workspaceIsGit` false) a run that writes works in the checkout instead,
 * a rule's role too (runWritesInPlace), and asks for no worktree.
 */
export function resolveRole(policy: DelegationPolicyV1 | null, spec: unknown, path = 'role',
  options: { workspaceIsGit?: boolean } = {}): RoleResolution {
  const problems = new Problems(path);
  const raw = record(spec);
  if (!raw) {
    problems.add('', `${path} must be an object`, 'Name a taskClass, a profile, or a runtime (with optional model), such as {"runtime": "codex"}');
    return { ok: false, problems: problems.list };
  }
  for (const key of Object.keys(raw)) {
    if (!ROLE_KEYS.has(key)) problems.add(key, `${path} has an unknown field "${key}"`, `Remove it; a role takes ${[...ROLE_KEYS].join(', ')}`);
  }
  const targets = TARGET_KEYS.filter((key) => raw[key] !== undefined);
  if (targets.length !== 1) {
    problems.add('', targets.length ? `${path} names ${targets.join(' and ')}` : `${path} names no taskClass, profile or runtime`,
      'Name exactly one: a taskClass of the delegation policy, a profile of it, or a runtime');
    return { ok: false, problems: problems.list };
  }
  const target = targets[0];
  const fromPolicy = target !== 'runtime';
  if (fromPolicy) {
    for (const key of PROFILE_KEYS) {
      if (raw[key] !== undefined) problems.add(key, `${key} is set by the delegation policy's profile`, `Leave ${key} out, or write the runtime out instead of a ${target}`);
    }
  }

  const access = problems.choice(raw, 'access', WORKFLOW_ROLE_ACCESS);
  const executor = problems.choice(raw, 'executor', WORKFLOW_ROLE_EXECUTORS) ?? 'run';
  const context = problems.choice(raw, 'context', WORKFLOW_ROLE_CONTEXTS);
  const isolation = problems.choice(raw, 'isolation', WORKFLOW_ROLE_ISOLATION);
  const agent = problems.text(raw, 'agent', DELEGATION_POLICY_LIMITS.id, 'Agent Library definition name');
  if (context && executor === 'run') problems.add('context', 'context applies only to a thread role', 'Leave context out, or set executor to "thread"');

  let resolved: ReturnType<typeof resolveExecutorProfile> | null = null;
  if (!fromPolicy) {
    const explicit = writtenProfile(raw, problems);
    if (explicit) resolved = resolveExecutorProfile(policy, explicit);
  } else {
    const name = typeof raw[target] === 'string' ? (raw[target] as string).trim() : null;
    if (policy && name === null) problems.add(target, `${path}.${target} must be a string`, target === 'taskClass' ? 'Name a taskClass of the delegation policy' : 'Name a profile of the delegation policy');
    else resolved = resolveExecutorProfile(policy, target === 'taskClass' ? { taskClass: name ?? '' } : { profile: name ?? '' });
  }
  if (resolved && !resolved.ok) problems.add(target, resolved.message, resolved.fix);
  const selection = resolved?.ok ? resolved : null;
  const source = selection?.source ?? null;
  const defaultWrites = selection && delegationAccessWrites(selection.access);
  const roleAccess: WorkflowRoleAccess = access ?? (defaultWrites ? 'write' : 'read-only');
  const git = options.workspaceIsGit !== false;
  const roleIsolation: WorkflowRoleIsolation = isolation ?? (git && roleAccess === 'write' && executor === 'run' ? 'worktree' : 'none');
  if (source?.taskClass && !defaultWrites && roleAccess === 'write') {
    problems.add('access', `taskClass "${source?.taskClass}" reads only under the delegation policy`, 'Leave access out, or use a profile or a runtime for a role that writes');
  } else if (!git && roleIsolation === 'worktree') {
    problems.add('isolation', 'This workspace is not a Git repository, so it has no worktree', 'Leave isolation out: a role that writes works in the checkout');
  } else if ((git || executor === 'thread') && defaultWrites && roleAccess === 'write' && roleIsolation !== 'worktree') {
    problems.add(executor === 'thread' ? 'executor' : 'isolation', `taskClass "${source?.taskClass}" writes only in a worktree under the delegation policy`,
      executor === 'thread' ? 'Use executor "run" (a thread works in this checkout), or access "read-only"' : 'Leave isolation out');
  } else if (roleIsolation === 'worktree' && (roleAccess === 'read-only' || executor === 'thread')) {
    problems.add('isolation', roleAccess === 'read-only' ? 'A read-only role needs no worktree' : 'A thread role works in this checkout',
      roleAccess === 'read-only' ? 'Leave isolation out' : 'Leave isolation out, or set executor to "run"');
  }

  if (problems.list.length || !selection) return { ok: false, problems: problems.list };
  const writes = roleAccess === 'write';
  return {
    ok: true,
    role: {
      profile: selection.profile, access: roleAccess, executor, context: context ?? 'fresh', isolation: roleIsolation,
      ...(agent ? { agent } : {}),
      source,
      environment: roleEnvironment(roleAccess, roleIsolation, selection.worktreeBase, selection.writable),
      permissionPolicy: delegatedPermissionPolicy(writes, source ? policy?.limits : undefined),
    },
  };
}
