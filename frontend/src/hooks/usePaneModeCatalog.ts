import { useCallback, useEffect, useState } from 'react';
import { listAgentModes, type SessionMode } from '../services/api';

const NO_MODES: SessionMode[] = [];

/**
 * The agents of a runtime other than the default one, for a pane running on it
 * and without a live session catalog (Codex has no session state). The shell's
 * useAgentModeCatalog stays keyed to the default runtime. Only an answer that
 * names the asked runtime counts: an older gateway ignores the question and
 * would otherwise show the default runtime's agents here.
 */
export function usePaneModeCatalog(workspaceId: string | null, runtimeId: string | undefined, enabled: boolean) {
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([workspaceId, runtimeId]);
  const [result, setResult] = useState<{ key: string; modes: SessionMode[]; loading: boolean; error: string | null } | null>(null);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const active = enabled && !!runtimeId;

  useEffect(() => {
    if (!active) return undefined;
    const controller = new AbortController();
    setResult({ key, modes: NO_MODES, loading: true, error: null });
    listAgentModes(workspaceId ?? undefined, controller.signal, runtimeId).then((catalog) => {
      if (controller.signal.aborted) return;
      const own = catalog.runtimeId === runtimeId;
      setResult({ key, modes: own ? catalog.availableModes : NO_MODES, loading: false, error: null });
    }, (error: unknown) => {
      if (controller.signal.aborted) return;
      setResult({ key, modes: NO_MODES, loading: false, error: error instanceof Error ? error.message : 'Could not load agents. Please retry.' });
    });
    return () => controller.abort();
  }, [active, key, workspaceId, runtimeId, attempt]);

  const current = active && result?.key === key ? result : null;
  return {
    availableModes: current?.modes ?? NO_MODES,
    loading: active && (current?.loading ?? true),
    error: current?.error ?? null,
    retry,
  };
}
