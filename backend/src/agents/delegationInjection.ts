import { createHash } from 'node:crypto';
import type { DelegationPolicyV1, DelegationProfileV1 } from 'michi-shared';
import { requestAgentOwnerOrNull } from '../services/agentOwner';
import { customAgentsFeature } from '../services/customAgentsFeatureGate';
import { effectiveDelegationPolicyForChat } from '../services/delegationPolicies';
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
 * else the user's) on its first turn and again whenever that policy changes
 * or the session may have lost it (forget(): a compaction or a runtime
 * command); a policy that no longer applies is withdrawn once. What a
 * session holds is a hash of the block, per live AgentSession object; it
 * counts as delivered only when the turn ends neither cancelled nor failed.
 * Nothing is persisted, so a session resumed after a restart in a chat no
 * policy applies to any more is told nothing (most never had one), as
 * instructionsInjection.ts leaves removed instructions: an old block it
 * still follows ends at spawn_agent, which answers that the chat has no
 * policy.
 *
 * Only while Agent Runs are on (Settings › Experimental): without them the
 * session has no spawn_agent to follow it with. Agent Runs bring their own
 * context and get none.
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

export const DELEGATION_POLICY_REMOVED = 'Delegation policy: none applies to this chat now. '
  + 'The delegation policy given earlier in this conversation no longer applies.';

function profileLabel(profile: DelegationProfileV1): string {
  return [profile.runtimeId, profile.modelId, profile.reasoning, profile.serviceTier].filter(Boolean).join(' · ');
}

/** The policy as a turn states it: one line per rule, then the policy's limits and the user's guidance. */
export function delegationBlock(policy: DelegationPolicyV1): string {
  const rules = policy.rules.map((rule) => {
    const where = rule.access === 'git_worktree' ? 'in a git worktree whose changes the user applies' : 'reading the workspace only';
    const call = JSON.stringify({ taskClass: rule.taskClass, task: '…' });
    return `- ${rule.taskClass}: spawn_agent ${call} runs ${profileLabel(policy.profiles[rule.profile])}, ${where}.${rule.when ? ` When: ${rule.when}` : ''}`;
  });
  const limit = policy.limits?.maxConcurrentPerChat;
  return [
    `Delegation policy (the ${policy.scope} setting the user confirmed; it replaces any given earlier in this conversation):`,
    ...rules,
    'Hand work of these classes to such Runs instead of doing it yourself'
      + (policy.nativeSubagents === 'redirect' ? '; never use your own subagent tool for it.' : ' or with your own subagent tool.')
      + ' Give each task everything the Run needs: it does not see this conversation. Name files by their path in the workspace, not an absolute one.',
    ...(limit ? [`At most ${limit} of this chat's Runs at once.`] : []),
    ...(policy.guidance ? [`The user's guidance: ${policy.guidance}`] : []),
  ].join('\n');
}

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export class DelegationInjector {
  private readonly sessions = new WeakMap<AgentSession, SessionDelegationState>();
  private readonly isEnabled: () => boolean;
  private readonly policyFor: (ownerUserId: string, nodeId: string) => DelegationPolicyV1 | null;

  constructor(options: {
    isEnabled?: () => boolean;
    policyFor?: (ownerUserId: string, nodeId: string) => DelegationPolicyV1 | null;
  } = {}) {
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
    const block = policy ? delegationBlock(policy) : null;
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
