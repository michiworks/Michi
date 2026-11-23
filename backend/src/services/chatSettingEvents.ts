import type { AgentWritableSetting } from 'michi-shared';
import { requestAgentOwnerOrNull } from './agentOwner';

/** Invalidate only windows belonging to the settings owner on this backend. */
const listeners = new Set<(owner: string, key: AgentWritableSetting) => void>();

export function subscribeChatSettings(userId: string | undefined, send: (key: AgentWritableSetting) => void): () => void {
  const owner = requestAgentOwnerOrNull(userId);
  const listener = (changedOwner: string, key: AgentWritableSetting) => { if (changedOwner === owner) send(key); };
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyChatSettingChanged(key: AgentWritableSetting, userId?: string): void {
  const owner = requestAgentOwnerOrNull(userId);
  if (owner) for (const listener of listeners) listener(owner, key);
}
