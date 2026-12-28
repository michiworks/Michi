import { knownConnectionName } from '../../config/backendConnections';
import { entityConnectionId, isLocalConnectionId } from '../../config/backendIdentity';
import { IS_MAC } from '../../lib/platform';
import { useOfflineConnections } from '../metaAgent/remoteSpaces';
import { retryRemoteConnection, useRemoteRecoveryIssues } from '../remoteRecovery';
import { useBackendConnections } from '../useBackendConnections';
import { useBotProfiles } from './workHooks';

/** The machine a Bot lives on, as Bot mode shows it. */
export interface BotMachine {
  connectionId: string;
  name: string;
  remote: boolean;
  offline: boolean;
  /** Michi is trying to reach it now. */
  connecting: boolean;
  reconnect: () => void;
}

/**
 * Names machines and says which are offline. As in Pages, a short drop shows
 * nothing; one with no Bots read yet has nothing else to show, so it says so
 * at once.
 */
export function useBotMachines(): (connectionId: string) => BotMachine {
  useBackendConnections();
  const bots = useBotProfiles();
  const issues = useRemoteRecoveryIssues();
  const offline = useOfflineConnections();
  return (connectionId) => {
    const remote = !isLocalConnectionId(connectionId);
    const issue = remote ? issues.find((one) => one.connectionId === connectionId) : undefined;
    return {
      connectionId, remote,
      name: remote ? knownConnectionName(connectionId) || 'Remote machine' : IS_MAC ? 'Mac' : 'This computer',
      offline: !!issue && (offline.has(connectionId) || !bots.some((bot) => entityConnectionId(bot.id) === connectionId)),
      connecting: !!issue?.retrying,
      reconnect: () => { void retryRemoteConnection(connectionId); },
    };
  };
}

/** The machine that has `id`: a Bot, a task or a conversation. */
export const useBotMachineOf = (id: string): BotMachine => useBotMachines()(entityConnectionId(id));
