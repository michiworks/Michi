import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/api', () => ({
  listAgentModels: vi.fn(),
}));

import { listAgentModels } from '../services/api';
import { useAgentModelCatalog } from './useAgentModelCatalog';
import { CATALOG_MAX_AGE_MS } from '../services/catalogRequestCache';

describe('useAgentModelCatalog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
});
