import { useMemo } from 'react';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../config/backendConnections';
import { useVisibleRemoteRecoveryIssues } from '../remoteRecovery';

/**
 * Pages reads and writes a remote connection's pages, homes and task
 * databases through that connection. The Companion (⌘J) and its Pages tools
 * run on this computer's backend only, so they cannot read a remote
 * connection's pages yet: the panel names those workspaces to the agent so
 * it can say so.
 */
export function companionReadsConnection(connectionId: string): boolean {
  return connectionId === LOCAL_BACKEND_CONNECTION_ID;
}

/**
 * Remote connections that have stayed unreachable past the recovery grace
 * (useVisibleRemoteRecoveryIssues), so a short drop shows nothing. Pages lists
 * their workspaces dimmed and shows none of their last-read pages, databases
 * or tasks.
 */
export function useOfflineConnections(): ReadonlySet<string> {
  const issues = useVisibleRemoteRecoveryIssues();
  const key = [...new Set(issues.map((issue) => issue.connectionId))].sort().join('\n');
  return useMemo(() => new Set(key ? key.split('\n') : []), [key]);
}
