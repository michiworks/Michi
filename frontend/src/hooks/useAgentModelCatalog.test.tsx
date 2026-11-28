import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/api', () => ({
  listAgentModels: vi.fn(),
}));
vi.mock('../services/api/agentRuntime', () => ({
  peekAgentModels: vi.fn(),
  peekRuntimeCatalog: vi.fn(),
}));

import { listAgentModels } from '../services/api';
import { peekAgentModels, peekRuntimeCatalog } from '../services/api/agentRuntime';
import { useAgentModelCatalog } from './useAgentModelCatalog';
import { CATALOG_MAX_AGE_MS } from '../services/catalogRequestCache';

describe('useAgentModelCatalog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listAgentModels).mockReset();
    vi.mocked(peekAgentModels).mockReset();
    vi.mocked(peekRuntimeCatalog).mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('automatically retries a transient failure', async () => {
    vi.useFakeTimers();
    (listAgentModels as any)
      .mockRejectedValueOnce(new Error('catalog unavailable'))
      .mockResolvedValue({ models: [{ id: 'gemini-flash' }], sanitizedModel: null });

    const { result } = renderHook(() => useAgentModelCatalog({
      enabled: true,
      runtime: 'gemini',
      provider: 'google',
    }));

    await act(async () => { await Promise.resolve(); });
    expect(result.current.error).toContain('Retrying');
    expect(result.current.loading).toBe(true);

    await act(async () => {
      vi.advanceTimersByTime(500);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(listAgentModels).toHaveBeenCalledTimes(2);
    expect(result.current.models).toEqual([{ id: 'gemini-flash' }]);
    expect(result.current.error).toBeNull();
  });

  it('ignores a stale response after the runtime changes', async () => {
    let resolveKiro!: (value: { models: Array<{ id: string }>; sanitizedModel: null }) => void;
    (listAgentModels as any)
      .mockImplementationOnce(() => new Promise((r) => { resolveKiro = r; }))
      .mockResolvedValueOnce({ models: [{ id: 'gemini-pro' }], sanitizedModel: null });

    const { result, rerender } = renderHook(
      ({ runtime }) => useAgentModelCatalog({ enabled: true, runtime, provider: 'provider' }),
      { initialProps: { runtime: 'kiro' } },
    );

    rerender({ runtime: 'gemini' });
    await waitFor(() => expect(result.current.models).toEqual([{ id: 'gemini-pro' }]));

    await act(async () => {
      resolveKiro({ models: [{ id: 'stale-kiro' }], sanitizedModel: null });
    });

    expect(result.current.models).toEqual([{ id: 'gemini-pro' }]);
  });

  it('reuses a recent local catalog on reopen and supports an explicit retry', async () => {
    vi.mocked(listAgentModels).mockResolvedValue({ models: [{ id: 'opus' }], sanitizedModel: null });
    const view = renderHook(({ enabled }) => useAgentModelCatalog({ enabled, runtime: 'claude' }),
      { initialProps: { enabled: true } });
    await waitFor(() => expect(view.result.current.models).toEqual([{ id: 'opus' }]));
    view.rerender({ enabled: false });
    view.rerender({ enabled: true });
    expect(listAgentModels).toHaveBeenCalledTimes(1);
    await act(async () => view.result.current.retry());
    expect(listAgentModels).toHaveBeenLastCalledWith({ runtime: 'claude', provider: undefined, refresh: true, connectionId: 'local' });
    view.rerender({ enabled: false });
    view.rerender({ enabled: true });
    expect(listAgentModels).toHaveBeenCalledTimes(2);
  });

  it('refreshes an expired catalog on reopen without polling while closed', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(0);
    vi.mocked(listAgentModels).mockResolvedValueOnce({ models: [{ id: 'old' }], sanitizedModel: null })
      .mockResolvedValue({ models: [{ id: 'new' }], sanitizedModel: null });
    const view = renderHook(({ enabled }) => useAgentModelCatalog({ enabled, runtime: 'codex' }),
      { initialProps: { enabled: true } });
    await waitFor(() => expect(view.result.current.models[0]?.id).toBe('old'));
    view.rerender({ enabled: false });
    now.mockReturnValue(CATALOG_MAX_AGE_MS);
    expect(listAgentModels).toHaveBeenCalledTimes(1);
    view.rerender({ enabled: true });
    await waitFor(() => expect(view.result.current.models[0]?.id).toBe('new'));
    expect(listAgentModels).toHaveBeenLastCalledWith({ runtime: 'codex', provider: undefined, refresh: true, connectionId: 'local' });
  });

  it('shows a switched-to runtime\'s cached list at once while its own request runs', async () => {
    let answer!: (value: { models: Array<{ id: string }>; sanitizedModel: string | null }) => void;
    vi.mocked(listAgentModels).mockResolvedValueOnce({ models: [{ id: 'opus' }], sanitizedModel: null })
      .mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    vi.mocked(peekRuntimeCatalog).mockImplementation((_base, runtime, provider) => runtime === 'codex' && provider === 'openai'
      ? { models: [{ id: 'gpt' }], providers: [], capabilities: { models: true } } as any : undefined);
    const renders: Array<{ loading: boolean; models: string[] }> = [];
    const view = renderHook(({ runtime, provider }) => {
      const catalog = useAgentModelCatalog({ enabled: true, runtime, provider });
      renders.push({ loading: catalog.loading, models: catalog.models.map(({ id }) => id) });
      return catalog;
    }, { initialProps: { runtime: 'claude', provider: 'anthropic' } });
    await waitFor(() => expect(view.result.current.models).toEqual([{ id: 'opus' }]));
    const before = renders.length;
    view.rerender({ runtime: 'codex', provider: 'openai' });
    expect(renders.slice(before).every(({ loading, models }) => !loading && models[0] === 'gpt')).toBe(true);
    // The request still runs: it corrects a saved model the list no longer has.
    await waitFor(() => expect(listAgentModels).toHaveBeenLastCalledWith({ runtime: 'codex', provider: 'openai', refresh: false, connectionId: 'local' }));
    await act(async () => answer({ models: [{ id: 'gpt' }, { id: 'gpt-mini' }], sanitizedModel: 'gpt' }));
    expect(view.result.current.models).toEqual([{ id: 'gpt' }, { id: 'gpt-mini' }]);
  });

  it('prefers the runtime\'s own last answer to a composer catalog of it', () => {
    vi.mocked(listAgentModels).mockImplementation(() => new Promise(() => {}));
    vi.mocked(peekAgentModels).mockReturnValue({ models: [{ id: 'own' }], sanitizedModel: null } as any);
    vi.mocked(peekRuntimeCatalog).mockReturnValue({ models: [{ id: 'composer' }], providers: [], capabilities: {} } as any);
    const { result } = renderHook(() => useAgentModelCatalog({ enabled: true, runtime: 'kiro' }));
    expect(result.current).toMatchObject({ loading: false, models: [{ id: 'own' }] });
    expect(peekAgentModels).toHaveBeenCalledWith('kiro', undefined, 'local');
  });
});
