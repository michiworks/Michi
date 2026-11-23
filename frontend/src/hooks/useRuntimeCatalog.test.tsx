import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchRuntimeCatalog, type RuntimeCatalogResponse } from '../services/api';
import { setActiveBackendConnectionId } from '../config/backendConnections';
import { useRuntimeCatalog } from './useRuntimeCatalog';
import { CATALOG_MAX_AGE_MS } from '../services/catalogRequestCache';

vi.mock('../services/api', () => ({ fetchRuntimeCatalog: vi.fn() }));
const catalog = (id: string): RuntimeCatalogResponse => ({ models: [{ id }], providers: [], capabilities: {
  models: true, modes: false, permissions: false, providerModels: false, reasoning: false,
  apiKeys: false, nativeResume: false, supportedReasoningLevels: [], warmSessions: false, saveContext: false, spawnBranches: false,
} });

describe('useRuntimeCatalog', () => {
  beforeEach(() => { vi.resetAllMocks(); setActiveBackendConnectionId('local'); });
  afterEach(() => vi.restoreAllMocks());

  it('keeps the displayed catalog while revalidating on menu reopen and supports explicit refresh', async () => {
    vi.mocked(fetchRuntimeCatalog).mockResolvedValue(catalog('opus'));
    const view = renderHook(({ enabled }) => useRuntimeCatalog({ enabled, runtime: 'claude' }),
      { initialProps: { enabled: true } });
    await waitFor(() => expect(view.result.current.models[0]?.id).toBe('opus'));
    view.rerender({ enabled: false });
    view.rerender({ enabled: true });
    await waitFor(() => expect(fetchRuntimeCatalog).toHaveBeenCalledTimes(2));
    expect(fetchRuntimeCatalog).toHaveBeenLastCalledWith('claude', undefined, { refresh: true, connectionId: 'local' });
    view.rerender({ enabled: true });
    expect(fetchRuntimeCatalog).toHaveBeenCalledTimes(2);
    await act(async () => view.result.current.retry());
    expect(fetchRuntimeCatalog).toHaveBeenLastCalledWith('claude', undefined, { refresh: true, connectionId: 'local' });
    view.rerender({ enabled: false });
    view.rerender({ enabled: true });
    await waitFor(() => expect(fetchRuntimeCatalog).toHaveBeenCalledTimes(4));
  });

  it('discovers speed tiers added by backend revalidation without clearing the displayed model', async () => {
    const old = catalog('sol');
    const fresh = { ...old, models: [{ id: 'sol', serviceTiers: [{ id: 'ultrafast', name: 'Ultrafast' }] }] };
    let resolve!: (value: RuntimeCatalogResponse) => void;
    vi.mocked(fetchRuntimeCatalog).mockResolvedValueOnce(old)
      .mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const view = renderHook(({ enabled }) => useRuntimeCatalog({ enabled, runtime: 'codex' }),
      { initialProps: { enabled: true } });
    await waitFor(() => expect(view.result.current.models).toEqual(old.models));
    view.rerender({ enabled: false });
    view.rerender({ enabled: true });
    expect(view.result.current.models).toEqual(old.models);
    expect(view.result.current.loading).toBe(false);
    await waitFor(() => expect(fetchRuntimeCatalog).toHaveBeenCalledTimes(2));
    await act(async () => resolve(fresh));
    expect(view.result.current.models[0].serviceTiers).toEqual(fresh.models[0].serviceTiers);
  });

  it('shows another pane’s snapshot on the first render and silently refreshes on every picker open', async () => {
    const { fetchRuntimeCatalog: realFetch } = await import('../services/api/agentRuntime');
    vi.mocked(fetchRuntimeCatalog).mockImplementation(realFetch);
    const old = catalog('cached-model');
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify(old)))
      .mockResolvedValueOnce(new Response(JSON.stringify(old)))
      .mockRejectedValueOnce(new Error('offline'));
    try {
      const snapshot = await realFetch('preloaded-runtime');
      const renders: Array<{ models: typeof old.models; loading: boolean; error: string | null }> = [];
      const view = renderHook(({ pickerOpen }) => {
        const state = useRuntimeCatalog({ enabled: true, pickerOpen, runtime: 'preloaded-runtime' });
        renders.push(state);
        return state;
      }, { initialProps: { pickerOpen: true } });
      await act(async () => {});
      expect(fetch).toHaveBeenCalledTimes(2);
      view.rerender({ pickerOpen: false });
      expect(fetch).toHaveBeenCalledTimes(2);
      view.rerender({ pickerOpen: true });
      await act(async () => {});
      expect(fetch).toHaveBeenCalledTimes(3);
      for (const state of renders) {
        expect(state.models).toBe(snapshot.models);
        expect(state.loading).toBe(false);
        expect(state.error).toBeNull();
      }
    } finally {
      fetch.mockRestore();
    }
  });

  it('does not let a slow old runtime overwrite the selected backend catalog', async () => {
    let resolve!: (value: RuntimeCatalogResponse) => void;
    vi.mocked(fetchRuntimeCatalog).mockImplementationOnce(() => new Promise((done) => { resolve = done; }))
      .mockResolvedValue(catalog('remote-opus'));
    const view = renderHook(() => useRuntimeCatalog({ enabled: true, runtime: 'claude' }));
    act(() => setActiveBackendConnectionId('remote-catalog-hook'));
    await waitFor(() => expect(view.result.current.models[0]?.id).toBe('remote-opus'));
    await act(async () => resolve(catalog('stale-local')));
    expect(view.result.current.models[0]?.id).toBe('remote-opus');
    expect(fetchRuntimeCatalog).toHaveBeenCalledTimes(2);
    act(() => setActiveBackendConnectionId('local'));
  });

  it('refreshes stale preloaded labels when the picker opens', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(0);
    vi.mocked(fetchRuntimeCatalog).mockResolvedValueOnce(catalog('old')).mockResolvedValue(catalog('new'));
    const view = renderHook(({ open }) => useRuntimeCatalog({ enabled: true, runtime: 'codex', revalidateKey: open }),
      { initialProps: { open: false } });
    await waitFor(() => expect(view.result.current.models[0]?.id).toBe('old'));
    now.mockReturnValue(CATALOG_MAX_AGE_MS);
    expect(fetchRuntimeCatalog).toHaveBeenCalledTimes(1);
    view.rerender({ open: true });
    await waitFor(() => expect(view.result.current.models[0]?.id).toBe('new'));
    expect(fetchRuntimeCatalog).toHaveBeenLastCalledWith('codex', undefined, { refresh: true, connectionId: 'local' });
  });
});
