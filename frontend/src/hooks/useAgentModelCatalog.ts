import { useCallback } from 'react';
import { listAgentModels, type AgentModelsResponse } from '../services/api';
import { peekAgentModels, peekRuntimeCatalog } from '../services/api/agentRuntime';
import { useAuthSession } from '../services/auth';
import { useBackendScope } from './useBackendScope';
import { useCatalogRequest } from './useCatalogRequest';

const EMPTY: AgentModelsResponse = { models: [], sanitizedModel: null };
const complete = () => true;
interface UseAgentModelCatalogOptions {
  enabled: boolean;
  connectionId?: string;
  runtime?: string | null;
  provider?: string | null;
}

/** Active-model requests preserve the endpoint's sanitize-and-persist behavior. */
export function useAgentModelCatalog({ enabled, connectionId, runtime, provider }: UseAgentModelCatalogOptions) {
  const scope = useBackendScope(connectionId);
  const userId = useAuthSession()?.user.id;
  const load = useCallback((refresh: boolean) => listAgentModels({ runtime: runtime ?? undefined, provider: provider ?? undefined, refresh, connectionId: scope.connectionId }), [runtime, provider, scope.connectionId]);
  const { value, ...state } = useCatalogRequest({
    enabled: enabled && !!runtime,
    requestKey: JSON.stringify([scope.key, runtime ?? '', provider ?? '']),
    empty: EMPTY,
    load,
    complete,
    errorMessage: 'Unable to load models',
  });
  // After a runtime or provider switch, the list this window last had for
  // it (here, or in a composer's catalog) shows while the request, which
  // also corrects a saved model the list no longer has, runs behind it.
  const cached = state.loading && !state.error && !value.models.length && runtime
    ? peekAgentModels(runtime, provider ?? undefined, scope.connectionId)?.models
      ?? peekRuntimeCatalog(scope.base, runtime, provider ?? undefined, userId)?.models
    : undefined;
  return cached?.length ? { ...state, loading: false, waiting: false, models: cached } : { ...state, models: value.models };
}
