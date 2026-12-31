import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentCapabilities, AgentModelInfo, AgentProviderInfo, RuntimeCatalogResponse } from '../../services/api';
import { fetchRuntimeCatalog, peekRuntimeCatalog } from '../../services/api/agentRuntime';
import { useBackendScope } from '../../hooks/useBackendScope';
import { useAuthSession } from '../../services/auth';
import { filterAvailableRuntimes } from '../../lib/runtimeVisibility';
import type { ComposerModelPickerProps } from './ComposerModelPicker';

export interface PickerGroup {
  id: string; runtime: string; provider?: string; label: string;
  models: readonly AgentModelInfo[]; capabilities: AgentCapabilities | null; providerInfo?: AgentProviderInfo;
  loading: boolean; error: string | null; waiting?: boolean; retry: () => void;
}
type Loaded = { catalog?: RuntimeCatalogResponse; loading: boolean; error: string | null };
const groupKey = (runtime: string, provider?: string) => JSON.stringify([runtime, provider ?? '']);
const configured = (p: AgentProviderInfo) => p.hasChatModels !== false
  && (p.hasKey === true || (p.hasKey === undefined && (p.requiresUserKey === false || !!p.customEndpoint?.baseUrl)));

/** Pi's provider list as last read, per owner and backend: the shared catalog cache keeps Pi's answers by provider only. */
const lastPiProviders = new Map<string, RuntimeCatalogResponse>();

/** Reuse the owner/backend-scoped read-only catalog API; never changes runtime defaults. */
export function useModelPickerCatalogs(props: ComposerModelPickerProps) {
  const scope = useBackendScope(props.connectionId);
  const userId = useAuthSession()?.user.id;
  const [stored, setStored] = useState<{ generation: string; entries: Record<string, Loaded> }>({ generation: '', entries: {} });
  const requested = useRef(new Set<string>());
  const generation = `${scope.key}:${userId ?? ''}`;
  const loaded = stored.generation === generation ? stored.entries : {};
  const liveGeneration = useRef(generation);
  liveGeneration.current = generation;
  useEffect(() => {
    liveGeneration.current = generation;
    return () => { if (liveGeneration.current === generation) liveGeneration.current = ''; };
  }, [generation]);
  const request = useCallback((runtime: string, provider?: string, refresh = false) => {
    const setLoaded = (update: (previous: Record<string, Loaded>) => Record<string, Loaded>) => setStored(previous => ({ generation, entries: update(previous.generation === generation ? previous.entries : {}) }));
    const key = groupKey(runtime, provider);
    const ticket = `${generation}:${key}`;
    if (!refresh && requested.current.has(ticket)) return;
    requested.current.add(ticket);
    setLoaded(prev => ({ ...prev, [key]: { ...prev[key], loading: true, error: null } }));
    void fetchRuntimeCatalog(runtime, provider, { connectionId: scope.connectionId, userId, refresh }).then(catalog => {
      if (runtime === 'pi' && !provider && catalog.capabilities) lastPiProviders.set(generation, catalog);
      if (liveGeneration.current === generation) setLoaded(prev => ({ ...prev, [key]: { catalog, loading: false, error: catalog.capabilities ? null : 'Catalog unavailable' } }));
    }, error => {
      if (liveGeneration.current === generation) setLoaded(prev => ({ ...prev, [key]: { ...prev[key], loading: false, error: error instanceof Error ? error.message : 'Couldn’t load models' } }));
    });
  }, [generation, scope.connectionId, userId]);
  const runtimes = [...filterAvailableRuntimes(props.agentStatus?.availableRuntimes ?? [])];
  if (!runtimes.some(r => r.id === props.resolvedBinding.runtime)) runtimes.push({ id: props.resolvedBinding.runtime, label: props.resolvedBinding.runtime, available: true });
  const runtimeIds = JSON.stringify(runtimes.map(r => r.id));
  useEffect(() => {
    for (const runtime of JSON.parse(runtimeIds) as string[]) {
      if (runtime !== props.resolvedBinding.runtime) request(runtime);
    }
  }, [runtimeIds, props.resolvedBinding.runtime, request]);

  // A catalog this window already holds shows at once; the request, which can
  // wait for a CLI to start, updates it from behind.
  const entryOf = (runtime: string, provider?: string): Loaded | undefined => {
    const entry = loaded[groupKey(runtime, provider)];
    const catalog = entry?.catalog?.capabilities ? entry.catalog
      : peekRuntimeCatalog(scope.base, runtime, provider, userId) ?? (runtime === 'pi' && !provider ? lastPiProviders.get(generation) : undefined);
    return catalog ? { catalog, loading: false, error: entry?.error ?? null } : entry;
  };
  const groups: PickerGroup[] = [];
  const piProviders = new Map<string, AgentProviderInfo>();
  for (const runtime of runtimes) {
    const isCurrent = runtime.id === props.resolvedBinding.runtime;
    const base = entryOf(runtime.id);
    const caps = isCurrent ? props.catalogCapabilities ?? (props.agentStatus?.runtime === runtime.id ? props.agentStatus.capabilities : null) : base?.catalog?.capabilities ?? null;
    const providers = isCurrent ? props.providers?.length ? props.providers : props.agentStatus?.runtime === runtime.id ? props.agentStatus.providers ?? [] : [] : base?.catalog?.providers ?? [];
    if (runtime.id === 'pi' && caps?.providerModels !== false) {
      for (const p of providers) if (configured(p) || (isCurrent && p.id === props.resolvedBinding.provider)) piProviders.set(p.id, p);
      if (isCurrent && props.resolvedBinding.provider && !piProviders.has(props.resolvedBinding.provider)) {
        const id = props.resolvedBinding.provider;
        piProviders.set(id, { id, label: id, keyLabel: '', envVars: [], defaultModel: props.resolvedBinding.model ?? '', supportsReasoning: true });
      }
      if (!piProviders.size && (isCurrent ? props.modelsLoading : base?.loading ?? true)) groups.push({ id: groupKey('pi'), runtime: 'pi', label: runtime.label,
        models: [], capabilities: caps, loading: true, error: null, retry: () => request('pi', undefined, true) });
      if (!piProviders.size && base?.error) groups.push({ id: groupKey('pi'), runtime: 'pi', label: runtime.label,
        models: [], capabilities: caps, loading: false, error: base.error, retry: () => request('pi', undefined, true) });
      for (const provider of piProviders.values()) {
        const current = isCurrent && provider.id === props.resolvedBinding.provider;
        const data = entryOf('pi', provider.id);
        groups.push({ id: groupKey('pi', provider.id), runtime: 'pi', provider: provider.id, label: `${provider.label} · Pi`, providerInfo: provider,
          models: current ? props.providerModels.length || !props.modelsLoading ? props.providerModels : data?.catalog?.models ?? [] : data?.catalog?.models ?? [], capabilities: caps ?? data?.catalog?.capabilities ?? null,
          loading: current ? props.modelsLoading : data?.loading ?? true, waiting: current && props.modelsWaiting,
          error: current ? props.modelsError : data?.error ?? null, retry: current ? props.onRetryModels : () => request('pi', provider.id, true) });
      }
    } else groups.push({ id: groupKey(runtime.id), runtime: runtime.id, label: runtime.label,
      provider: caps?.providerModels ? isCurrent ? props.resolvedBinding.provider : runtime.defaultProvider : undefined,
      models: isCurrent ? props.providerModels.length || !props.modelsLoading ? props.providerModels : base?.catalog?.models ?? [] : base?.catalog?.models ?? [], capabilities: caps,
      loading: isCurrent ? props.modelsLoading || !props.agentStatus : base?.loading ?? true,
      waiting: isCurrent && props.modelsWaiting, error: isCurrent ? props.modelsError : base?.error ?? null,
      retry: isCurrent ? props.onRetryModels : () => request(runtime.id, undefined, true) });
  }
  const wantedProviders = JSON.stringify([...piProviders.keys()]);
  useEffect(() => {
    for (const provider of JSON.parse(wantedProviders) as string[]) {
      if (props.resolvedBinding.runtime !== 'pi' || props.resolvedBinding.provider !== provider) request('pi', provider);
    }
  }, [wantedProviders, props.resolvedBinding.runtime, props.resolvedBinding.provider, request]);

  // Catalog refreshes may add entries, but cannot reshuffle a menu under the pointer.
  const order = useRef<string[]>([]);
  const modelOrder = useRef(new Map<string, string[]>());
  const snapshots = useRef({ generation, groups: new Map<string, Pick<PickerGroup, 'models' | 'capabilities'>>() });
  if (snapshots.current.generation !== generation) {
    snapshots.current = { generation, groups: new Map() };
    order.current = []; modelOrder.current = new Map();
  }
  for (const group of groups) {
    const cached = snapshots.current.groups.get(group.id);
    if (!group.models.length && (group.loading || group.error) && cached) {
      group.models = cached.models; group.capabilities ??= cached.capabilities;
    }
    if (group.models.length) snapshots.current.groups.set(group.id, { models: group.models, capabilities: group.capabilities });
    if (!order.current.includes(group.id)) order.current.push(group.id);
    if (!group.models.length && group.capabilities?.models === false && group.capabilities.providerModels === false) group.models = [{ id: '', label: group.label }];
    const ids = modelOrder.current.get(group.id) ?? [];
    const seen = new Set(ids);
    for (const m of group.models) if (!seen.has(m.id)) { ids.push(m.id); seen.add(m.id); }
    modelOrder.current.set(group.id, ids);
    const position = new Map(ids.map((id, i) => [id, i]));
    group.models = [...group.models].sort((a, b) => position.get(a.id)! - position.get(b.id)!);
  }
  return { ownerScope: generation, groups: groups.sort((a, b) => order.current.indexOf(a.id) - order.current.indexOf(b.id)), scope };
}
