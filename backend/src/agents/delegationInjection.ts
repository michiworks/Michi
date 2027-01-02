import { createHash } from 'node:crypto';
import { defaultDelegationAccess, type DelegationPolicyV1, type DelegationProfileV1 } from 'michi-shared';
import { requestAgentOwnerOrNull } from '../services/agentOwner';
import { customAgentsFeature } from '../services/customAgentsFeatureGate';
import { effectiveDelegationPolicyForChat } from '../services/delegationPolicies';
import { chatWorkspaceIsGit, profileSpawnGrant, requestedDelegationGrant } from '../services/runs/callerContext';
import { log } from '../services/logger';
import { isRunOwner } from './ownerMapping';
import type { AgentSession } from './types';

/**
 * A chat's delegation policy (services/delegationPolicies.ts) in its turns:
 * chatHub's adapter, alongside the workspace instructions
 * (instructionsInjection.ts), whose AgentTurnInput.instructionsContext the
 * block joins. The stable system prompt and the first-turn prefix stay as
 * they are, so a policy confirmed in the middle of a conversation applies
 * from the next turn.
 *
 * A session gets the policy it follows (its chat's, else its workspace's,
 * else the user's; none while that one is off) on its first turn and again
 * whenever that policy changes or the session may have lost it (forget(): a compaction or a runtime
 * command); a policy that no longer applies is withdrawn once. What a
 * session holds is a hash of the block, per live AgentSession object; it
 * counts as delivered only when the turn ends neither cancelled nor failed.
 * Nothing is persisted, so a session resumed after a restart in a chat no
 * policy applies to any more is told nothing (most never had one), as
 * instructionsInjection.ts leaves removed instructions: an old block it
 * still follows ends at spawn_agent, which answers that the chat has no
 * policy.
 *
 * Only while Agent Runs are on (Settings › Agents): without them the
 * session has no spawn_agent to follow it with. Agent Runs bring their own
 * context and get none.
 *
 * The same policy decides whether a chat's spawn_agent call needs its own
 * approval in Ask (coversSpawn): one the policy settles does not.
 */

export interface DelegationTurnRequest {
  session: AgentSession;
  /** The turn's owner as the route or server caller gave it to chatHub. */
  ownerUserId: string | null;
  nodeId: string;
}

export interface PreparedDelegationContext {
  text: string;
  /** The turn ended neither cancelled nor failed: the session now holds this block. */
  delivered(): void;
}

interface SessionDelegationState {
  /** Hash of the block the session holds; null for none; undefined before its first turn here. */
  held: string | null | undefined;
  /** Bumped by forget(): a turn prepared before then delivers nothing. */
  epoch: number;
}

export const DELEGATION_POLICY_REMOVED = 'Delegation policy: none applies to this chat now; the user removed it or turned it off. '
  + 'The delegation policy given earlier in this conversation no longer applies.';

function profileLabel(profile: DelegationProfileV1): string {
  return [profile.runtimeId, profile.modelId, profile.reasoning, profile.serviceTier].filter(Boolean).join(' · ');
}

/** The policy as a turn states it: one line per rule, then the policy's limits and the user's guidance. */
export function delegationBlock(policy: DelegationPolicyV1, options: { workspaceIsGit?: boolean } = {}): string {
  const rules = policy.rules.map((rule) => {
    const access = defaultDelegationAccess(rule.access, options.workspaceIsGit !== false);
    let where = `ceiling ${rule.access}; without access: reading the workspace only`;
    let narrow = '';
    if (rule.access !== 'read') {
      const place = access === 'worktree' ? 'a Git worktree; review and integrate its commit'
        : access === 'folder' ? 'in place in the workspace folder' : 'read only (no Git)';
      where = `ceiling ${rule.access}${rule.writable ? ` in ${rule.writable.join(', ')}` : ''}; without access: ${place}`;
      if (access === 'worktree' && rule.worktreeBase === 'head') where += ', from the last commit';
      narrow = rule.access === 'folder' || rule.access === 'full'
        ? ' Pass "access": "folder" for in-place writes, ignored files too, or "read" for less.'
        : ' Pass "access": "read" for less.';
      if (rule.access === 'full') narrow += ' Pass "access": "full" to write the home and temp folders too.';
    }
    const call = JSON.stringify({ taskClass: rule.taskClass, title: '…', task: '…' });
    return `- ${rule.taskClass}: spawn_agent ${call} runs ${profileLabel(policy.profiles[rule.profile])}, ${where}.${narrow}${rule.when ? ` When: ${rule.when}` : ''}`;
  });
  const limit = policy.limits?.maxConcurrentPerChat;
  return [
    `Delegation policy (the ${policy.scope} setting the user confirmed; it replaces any given earlier in this conversation):`,
    ...rules,
    'To change a route, propose_delegation_policy takes one change: {upsert: {taskClass, profile, access}} or {remove: taskClass}. Other rules stay. The default scope is this policy’s layer. The review taskClass also routes conversations Today opens to review a CR. Built-in subagent mode and limits are Settings-only. Use runtime and model ids from list_ready_models.',
    ...(options.workspaceIsGit === false ? ['This workspace is not a Git repository: Runs that write here work in place in the workspace folder, one at a time per folder, with no worktree to review.'] : []),
    'Runs are for work of these classes that is long, splits into parallel parts, or would crowd this conversation. Do quick work yourself, and work that needs this session’s own access (credentials, tickets, the user’s approvals). When you hand work off, use these Runs'
      + (policy.nativeSubagents === 'redirect' ? '; never use your own subagent tool for it.' : ', not your own subagent tool.')
      + ' Runs can use read-only tools, including external MCP tools and aws reads with the user’s ReadOnly profiles. A Run may ask you to approve local changes. Allow only changes you could make yourself without asking. Outbound or destructive changes go to the user. Don’t explain in your reply why you did or didn’t use a Run. Give each task everything the Run needs: it does not see this conversation. Name files by their path in the workspace, not an absolute one.'
      + ' A Run shows as a subagent line in this chat, named by its title. When the user wants the work in a pane of its own to talk to, use spawn_agent with surface "thread" and the same taskClass instead.',
    ...(limit ? [`At most ${limit} of this chat's Runs at once.`] : []),
    ...(policy.guidance ? [`The user's guidance: ${policy.guidance}`] : []),
  ].join('\n');
}

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function trimmed(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * spawn_agent's arguments for a headless Run (builtinTools.ts), and
 * session_id, the routing argument a shared MCP catalog adds to every Michi
 * tool and strips before the tool runs (mcpServer.ts anchoredTool).
 */
const SPAWN_AGENT_ARGUMENTS: ReadonlySet<string> = new Set([
  'surface', 'taskClass', 'profile', 'access', 'writable', 'title', 'task', 'contextManifest', 'permissionRestriction', 'expectedResult',
  'completionMode', 'runTtlMs', 'agentId', 'ephemeralDefinition', 'environment', 'session_id',
]);

/** Whether a spawn_agent call opens branch chats (surface "thread") rather than starting a headless Run. */
export function isThreadSpawn(input: unknown): boolean {
  return record(input)?.surface === 'thread';
}

/**
 * Whether spawn_agent with these arguments starts a Run the policy already
 * settles, as spawnAgentRequest.ts resolves it: its one target is a
 * taskClass the policy has a rule for, or a profile within what a rule gives it (profileSpawnGrant); and it
 * leaves the environment to the policy. A taskClass may narrow its rule. An agentId, an ephemeralDefinition, a call the spawn would
 * refuse, and input with a key spawn_agent does not take (a relay's wrapper
 * around the arguments that run, say) are outside it. surface "headless"
 * is the default said aloud. surface "thread" opens spawn_branches' branch
 * chats, so it is never covered here: it asks wherever spawn_branches asks.
 */
function spawnFollowsPolicy(policy: DelegationPolicyV1, input: unknown, workspaceIsGit: boolean): boolean {
  const args = record(input);
  if (args?.surface === 'thread') return false;
  if (!args || args.environment !== undefined || (args.surface !== undefined && args.surface !== 'headless')) return false;
  if (Object.keys(args).some((key) => !SPAWN_AGENT_ARGUMENTS.has(key))) return false;
  const targets = ['taskClass', 'profile', 'agentId', 'ephemeralDefinition'].filter((key) => args[key] !== undefined && args[key] !== null);
  if (targets.length !== 1) return false;
  if (targets[0] === 'taskClass') {
    const taskClass = trimmed(args.taskClass);
    const rule = policy.rules.find((rule) => rule.taskClass === taskClass);
    if (!rule) return false;
    return requestedDelegationGrant(args, rule, workspaceIsGit).ok;
  }
  if (targets[0] !== 'profile') return false;
  const profile = trimmed(args.profile);
  if (!profile || !Object.prototype.hasOwnProperty.call(policy.profiles, profile)) return false;
  return profileSpawnGrant(args, policy, profile, workspaceIsGit).ok;
}

export class DelegationInjector {
  private readonly sessions = new WeakMap<AgentSession, SessionDelegationState>();
  private readonly isEnabled: () => boolean;
  private readonly policyFor: (ownerUserId: string, nodeId: string) => DelegationPolicyV1 | null;

  private readonly workspaceIsGit: (ownerUserId: string, nodeId: string) => boolean | null;

  constructor(options: {
    workspaceIsGit?: (ownerUserId: string, nodeId: string) => boolean | null;
    isEnabled?: () => boolean;
    policyFor?: (ownerUserId: string, nodeId: string) => DelegationPolicyV1 | null;
  } = {}) {
    this.workspaceIsGit = options.workspaceIsGit ?? chatWorkspaceIsGit;
    this.isEnabled = options.isEnabled ?? (() => customAgentsFeature.isEnabled());
    this.policyFor = options.policyFor ?? effectiveDelegationPolicyForChat;
  }

  /** What this turn carries, or null. Never throws: a failure only skips the block. */
  prepare(request: DelegationTurnRequest): PreparedDelegationContext | null {
    try {
      return this.prepareTurn(request);
    } catch (error) {
      log.warn('chat', 'Delegation policy block skipped', {
        sessionId: request.session.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * Whether this chat's spawn_agent call follows the delegation policy the
   * user confirmed for it (spawnFollowsPolicy), which Ask then runs without
   * its own card (permissionPolicy.ts). The policy is the stored one
   * spawn_agent resolves through, never what the call says. Never throws: a
   * failure counts as outside it, and the call asks.
   */
  coversSpawn(ownerUserId: string | null | undefined, nodeId: string, input: unknown): boolean {
    if (!record(input)) return false;
    try {
      if (!this.isEnabled()) return false;
      const owner = requestAgentOwnerOrNull(ownerUserId);
      const policy = owner ? this.policyFor(owner, nodeId) : null;
      return policy !== null && owner !== null && spawnFollowsPolicy(policy, input, this.workspaceIsGit(owner, nodeId) !== false);
    } catch (error) {
      log.warn('chat', 'Delegation policy not read for a spawn; it asks', {
        nodeId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /** The session may have lost the block (compaction, /clear): send it again next turn. */
  forget(session: AgentSession): void {
    const state = this.sessions.get(session);
    if (!state) return;
    state.held = undefined;
    state.epoch += 1;
  }

  private prepareTurn({ session, ownerUserId, nodeId }: DelegationTurnRequest): PreparedDelegationContext | null {
    if (isRunOwner(session.owner) || !this.isEnabled()) return null;
    const owner = requestAgentOwnerOrNull(ownerUserId);
    const policy = owner ? this.policyFor(owner, nodeId) : null;
    const block = policy && owner ? delegationBlock(policy, { workspaceIsGit: this.workspaceIsGit(owner, nodeId) ?? undefined }) : null;
    const hash = block === null ? null : digest(block);
    let state = this.sessions.get(session);
    if (!state) {
      state = { held: undefined, epoch: 0 };
      this.sessions.set(session, state);
    }
    if (state.held === hash || (state.held === undefined && hash === null)) return null;
    const text = block ?? DELEGATION_POLICY_REMOVED;
    const prepared = state;
    const epoch = state.epoch;
    return {
      text,
      delivered: () => {
        if (this.sessions.get(session) !== prepared || prepared.epoch !== epoch) return;
        prepared.held = hash;
      },
    };
  }
}

/** The process-wide injector chatHub uses. */
export const delegationInjector = new DelegationInjector();
