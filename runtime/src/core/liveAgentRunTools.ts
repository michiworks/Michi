import {
  resolveAgentRunToolsForSession,
  type AgentRunToolInvoker,
  type AgentRunToolSessionBinding,
  type AgentToolBridge,
} from '../contract/tools';

/**
 * Warm ACP sessions advertise the enabled catalog before they have a chat.
 * Resolve the caller only when a tool runs, after the slot has been claimed.
 */
export function liveAgentRunTools(
  bridge: AgentToolBridge,
  binding: () => AgentRunToolSessionBinding | null,
  enabled?: () => boolean,
): AgentRunToolInvoker | undefined {
  if (!bridge.agentRuns && !bridge.agentRunToolsForSession) return undefined;
  const resolve = () => {
    const current = binding();
    return current ? resolveAgentRunToolsForSession(bridge, current) : null;
  };
  const isAvailable = () => {
    if (enabled) return enabled();
    if (!bridge.agentRunToolsForSession) return bridge.agentRuns?.isAvailable?.() !== false;
    const current = resolve();
    return current !== null && current.isAvailable?.() !== false;
  };
  return {
    isAvailable,
    async invoke(name, args, meta) {
      if (enabled?.() === false) throw new Error('Agent Runs are disabled for this session');
      const invoker = resolve();
      if (!invoker) throw new Error('Agent Run tools require a bound workspace and session');
      if (invoker.isAvailable?.() === false) throw new Error('Agent Runs are disabled for this session');
      return invoker.invoke(name, args, meta);
    },
  };
}
