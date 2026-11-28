import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { fetchRuntimeCatalog, warmRuntimeCatalog, type RuntimeCatalogResponse } from '../services/api';
import { subscribeBackendConnections } from '../config/backendConnections';
import { useAuthSession } from '../services/auth';
import { supportsCatalogFiles } from '../services/runtimeCatalogFiles';
import { peekRuntimeCatalog, restoreRuntimeCatalog, runtimeCatalogFileScope } from '../services/api/agentRuntime';
import { useBackendScope } from './useBackendScope';
import { useCatalogRequest } from './useCatalogRequest';

export const RUNTIME_CATALOG_WAIT_HINT_MS = 8_000;
const EMPTY: RuntimeCatalogResponse = { models: [], providers: [], capabilities: null };
const complete = (catalog: RuntimeCatalogResponse) => catalog.capabilities !== null;
interface UseRuntimeCatalogOptions {
  enabled: boolean;
  pickerOpen?: boolean;
  connectionId?: string;
  runtime?: string | null;
  provider?: string | null;
  /** Check freshness when a picker opens even if its labels already keep the catalog enabled. */
  revalidateKey?: unknown;
}

/** Arbitrary runtime catalogs are read-only; null capabilities remain retryable. */
export function useRuntimeCatalog({ enabled, pickerOpen, connectionId, runtime, provider, revalidateKey }: UseRuntimeCatalogOptions) {
  const scope = useBackendScope(connectionId);
  const userId = useAuthSession()?.user.id;
  const fileScope = useSyncExternalStore(subscribeBackendConnections,
    () => runtimeCatalogFileScope(scope.base, runtime ?? '', provider ?? undefined, userId));
  const requestKey = JSON.stringify([scope.key, fileScope, runtime, provider, userId]);
  const [restoredKey, setRestoredKey] = useState<string>();
  const readCached = useCallback(() => peekRuntimeCatalog(scope.base, runtime ?? '', provider ?? undefined, userId), [scope.base, runtime, provider, userId]);
  const restoring = !!fileScope && supportsCatalogFiles() && !readCached() && restoredKey !== requestKey;
  // Start the local read when the composer learns its binding, before the menu opens.
  useEffect(() => {
    if (!restoring) return;
    let active = true;
    void restoreRuntimeCatalog(scope.base, runtime ?? '', provider ?? undefined, userId).then(() => {
      if (active) setRestoredKey(requestKey);
    });
    return () => { active = false; };
  }, [restoring, requestKey, scope.base, runtime, provider, userId]);
  const load = useCallback((refresh: boolean) => fetchRuntimeCatalog(runtime ?? '', provider ?? undefined, { refresh, connectionId: scope.connectionId, ...(userId && { userId }) }), [runtime, provider, scope.connectionId, userId]);
  const { value, ...state } = useCatalogRequest({
    enabled: enabled && !!runtime && !restoring,
    requestKey,
    empty: EMPTY,
    load,
    complete,
    errorMessage: 'Unable to load runtime catalog',
    waitHintMs: RUNTIME_CATALOG_WAIT_HINT_MS,
    revalidateKey,
    readCached,
    revalidateOnEnable: pickerOpen ?? true,
  });
  return { ...state, loading: state.loading || (enabled && restoring), ...value };
}

/**
 * Read the catalogs of the runtimes a picker can switch to while it is open,
 * keyed as useRuntimeCatalog keys them, so a switch renders the new runtime
 * from memory instead of an empty, loading picker.
 */
export function useWarmRuntimeCatalogs({ enabled, connectionId, targets }: {
  enabled: boolean;
  connectionId?: string;
  targets: readonly { runtime: string; provider?: string | null }[];
}) {
  const scope = useBackendScope(connectionId);
  const userId = useAuthSession()?.user.id;
  const wanted = enabled ? JSON.stringify(targets.map(({ runtime, provider }) => [runtime, provider ?? ''])) : '[]';
  useEffect(() => {
    for (const [runtime, provider] of JSON.parse(wanted) as [string, string][]) {
      void warmRuntimeCatalog(runtime, provider || undefined, { connectionId: scope.connectionId, ...(userId && { userId }) });
    }
    // scope.key: a reconnect starts a new generation, whose memory is empty.
  }, [wanted, scope.key, scope.connectionId, userId]);
}
