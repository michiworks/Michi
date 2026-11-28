import type { DelegationPolicyV1 } from 'michi-shared';
import type { NativeSubagentPolicy, RuntimeSessionOwner } from 'michi-runtime';
import { requestAgentOwnerOrNull } from '../services/agentOwner';
import { customAgentsFeature } from '../services/customAgentsFeatureGate';
import { effectiveDelegationPolicyForChat } from '../services/delegationPolicies';
import { log } from '../services/logger';
import { chatNodeOf } from './ownerMapping';

const ALLOW: NativeSubagentPolicy = { mode: 'allow' };

/** Why the runtime's own subagent tool was refused, and the spawn_agent calls to make instead. */
function redirectMessage(policy: DelegationPolicyV1): string {
  const classes = policy.rules.map((rule) => `${rule.taskClass}${rule.when ? ` (${rule.when})` : ''}`).join('; ');
  const example = JSON.stringify({ taskClass: policy.rules[0]?.taskClass, task: '<a self-contained task>' });
  return `Your own subagent tool is off in this chat: its delegation policy (the ${policy.scope} setting) uses Michi's Agent Runs. `
    + `For long or parallel work, call spawn_agent ${example} instead, with one of these task classes: ${classes}. Handle quick tasks, unclassified work and tasks needing this session’s access yourself.`;
}

/**
 * The host port PermissionPolicyPort.nativeSubagentPolicy: a chat whose
 * delegation policy says redirect has Claude's Agent/Task refused with the
 * spawn_agent calls to make; every other call is allowed. Only while Agent
 * Runs are on, since without them there is no spawn_agent to point to.
 */
export function createNativeSubagentPolicy(deps: {
  isEnabled?: () => boolean;
  policyFor?: (ownerUserId: string, nodeId: string) => DelegationPolicyV1 | null;
} = {}): (owner: RuntimeSessionOwner, ownerUserId?: string | null) => NativeSubagentPolicy {
  const isEnabled = deps.isEnabled ?? (() => customAgentsFeature.isEnabled());
  const policyFor = deps.policyFor ?? effectiveDelegationPolicyForChat;
  return (owner, ownerUserId) => {
    const nodeId = chatNodeOf(owner);
    const user = requestAgentOwnerOrNull(ownerUserId);
    if (nodeId === undefined || !user || !isEnabled()) return ALLOW;
    try {
      const policy = policyFor(user, nodeId);
      return policy?.nativeSubagents === 'redirect' && policy.rules.length ? { mode: 'redirect', message: redirectMessage(policy) } : ALLOW;
    } catch (error) {
      log.warn('chat', 'delegation policy unreadable; native subagent allowed', { nodeId, error: error instanceof Error ? error.message : String(error) });
      return ALLOW;
    }
  };
}

export const nativeSubagentPolicy = createNativeSubagentPolicy();
