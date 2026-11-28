import { useEffect, useState } from 'react';
import { backendFetch } from '../../services/api/backendRequest';

interface CrewStatus { approvals: boolean; mcpDeclared: boolean; mcpRouted: boolean; unavailable?: boolean;
  updateRequired?: boolean; installedVersion?: string; expectedVersion?: string; reconnectRequired?: boolean }

/** Every Crew status reader refreshes on this, as on window focus. */
const CREW_STATUS_CHANGED = 'michi:crew-status-changed';

export function useCrewIntegration(apiBase: string, enabled: boolean) {
  const [status, setStatus] = useState<{ apiBase: string; value: CrewStatus } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const refresh = () => {
      void fetch(`${apiBase}/crew/status`, { signal: controller.signal }).then(async (res) => {
        if (!res.ok) throw new Error('Crew status unavailable');
        const body = await res.json();
        if (!controller.signal.aborted) setStatus({ apiBase, value: {
          approvals: body.approvals === true, mcpDeclared: body.mcpDeclared === true, mcpRouted: body.mcpRouted === true,
          updateRequired: body.updateRequired === true, reconnectRequired: body.reconnectRequired === true,
          installedVersion: typeof body.installedVersion === 'string' ? body.installedVersion : undefined,
          expectedVersion: typeof body.expectedVersion === 'string' ? body.expectedVersion : undefined,
        } });
      }).catch(() => { if (!controller.signal.aborted) setStatus({ apiBase, value: {
        approvals: false, mcpDeclared: false, mcpRouted: false, unavailable: true,
      } }); });
    };
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener(CREW_STATUS_CHANGED, refresh);
    return () => { controller.abort(); window.removeEventListener('focus', refresh); window.removeEventListener(CREW_STATUS_CHANGED, refresh); };
  }, [apiBase, enabled]);
  return status?.apiBase === apiBase ? status.value : null;
}

/**
 * Kiro Crew 0.13 lets Michi's Crew App sign in only after its owner enables it
 * again; this asks the Gateway for that enable on the user's click.
 */
export function CrewReconnectChip({ apiBase }: { apiBase: string }) {
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const reconnect = async () => {
    setState({ busy: true });
    try {
      const res = await backendFetch(`${apiBase}/crew/reconnect`, { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error : `HTTP ${res.status}`);
      setState({ busy: false });
      window.dispatchEvent(new Event(CREW_STATUS_CHANGED));
    } catch (error) {
      setState({ busy: false, error: (error as Error).message });
    }
  };
  return <button type="button" className="t-toolbar-chip" disabled={state.busy} onClick={() => { void reconnect(); }}
    title={state.error ?? 'Kiro Crew needs your OK once before Michi can sign in.'}>
    {state.busy ? 'Reconnecting…' : state.error ? 'Reconnect failed' : 'Reconnect Crew'}
  </button>;
}
