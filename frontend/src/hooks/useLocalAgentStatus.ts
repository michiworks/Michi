import { useEffect, useState } from 'react';
import { LOCAL_BACKEND_CONNECTION_ID } from '../config/backendConnections';
import { fetchAgentStatus, type AgentStatus } from '../services/api/agentRuntime';
import { useBackendScope } from './useBackendScope';

/** One backend's agent status: what its global runtime settings are now. Null until it is read, and when it cannot be. */
export function useAgentStatusOf(connectionId: string, enabled = true): AgentStatus | null {
  const { key } = useBackendScope(connectionId);
  // Kept with the backend it is of, so another one's is never shown for it.
  const [read, setRead] = useState<{ key: string; status: AgentStatus | null } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let live = true;
    fetchAgentStatus(connectionId, controller.signal).then(
      (status) => { if (live) setRead({ key, status }); },
      () => { if (live) setRead({ key, status: null }); },
    );
    return () => { live = false; controller.abort(); };
  }, [enabled, connectionId, key]);
  return read?.key === key ? read.status : null;
}

/** The local backend's agent status: what the global runtime settings are now. */
export const useLocalAgentStatus = (enabled = true): AgentStatus | null => useAgentStatusOf(LOCAL_BACKEND_CONNECTION_ID, enabled);
