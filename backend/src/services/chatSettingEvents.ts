import type { AgentWritableSetting, ChatSettingsChangedKey } from 'michi-shared';
import { requestAgentOwnerOrNull } from './agentOwner';

/** Invalidate only windows belonging to the settings owner on this backend; null reaches every window. */
const listeners = new Set<(owner: string | null, key: ChatSettingsChangedKey) => void>();

export function subscribeChatSettings(userId: string | undefined, send: (key: ChatSettingsChangedKey) => void): () => void {
  const owner = requestAgentOwnerOrNull(userId);
  const listener = (changedOwner: string | null, key: ChatSettingsChangedKey) => { if (changedOwner === null || changedOwner === owner) send(key); };
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyChatSettingChanged(key: AgentWritableSetting, userId?: string): void {
  const owner = requestAgentOwnerOrNull(userId);
  if (owner) for (const listener of listeners) listener(owner, key);
}

/** Server prefs changed outside PUT /prefs (prefsApply.ts). They are this installation's, so every open window reads them again, whoever it belongs to. */
export function notifyServerPrefsChanged(): void {
  for (const listener of listeners) listener(null, 'prefs');
}
