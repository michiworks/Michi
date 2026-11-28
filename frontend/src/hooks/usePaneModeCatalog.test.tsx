import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentModesResult } from '../services/api';

vi.mock('../services/api', () => ({ listAgentModes: vi.fn() }));
import { listAgentModes } from '../services/api';
import { usePaneModeCatalog } from './usePaneModeCatalog';

const plan = [{ id: 'plan', name: 'Plan' }];
const answer = (extra: Partial<AgentModesResult>): AgentModesResult => ({ availableModes: plan, defaultModeId: null, ...extra });
const flush = () => act(async () => { await Promise.resolve(); });

describe('usePaneModeCatalog', () => {
  beforeEach(() => { vi.mocked(listAgentModes).mockReset(); });

  it('asks for the pane runtime and lists what a response naming it carries', async () => {
    vi.mocked(listAgentModes).mockResolvedValue(answer({ runtimeId: 'claude' }));
    const { result } = renderHook(() => usePaneModeCatalog('ws', 'claude', true));
    await flush();
    expect(vi.mocked(listAgentModes).mock.calls[0][0]).toBe('ws');
    expect(vi.mocked(listAgentModes).mock.calls[0][2]).toBe('claude');
    expect(result.current.availableModes).toEqual(plan);
    expect(result.current.loading).toBe(false);
  });

  it('discards a response with no runtime or another one (an older gateway answers for its default)', async () => {
    for (const extra of [{}, { runtimeId: 'kiro' }]) {
      vi.mocked(listAgentModes).mockResolvedValue(answer(extra));
      const { result } = renderHook(() => usePaneModeCatalog('ws', 'claude', true));
      await flush();
      expect(result.current.availableModes).toEqual([]);
      expect(result.current.loading).toBe(false);
    }
  });

  it('asks nothing while disabled, and drops the previous runtime\'s answer on a switch', async () => {
    vi.mocked(listAgentModes).mockResolvedValue(answer({ runtimeId: 'claude' }));
    const { result, rerender } = renderHook(({ runtime, enabled }) => usePaneModeCatalog('ws', runtime, enabled),
      { initialProps: { runtime: 'claude', enabled: false } });
    await flush();
    expect(listAgentModes).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(false);
    rerender({ runtime: 'claude', enabled: true });
    await flush();
    expect(result.current.availableModes).toEqual(plan);
    vi.mocked(listAgentModes).mockReturnValue(new Promise(() => {}));
    rerender({ runtime: 'codex', enabled: true });
    expect(result.current.availableModes).toEqual([]);
  });

  it('reports a failed request and retries it', async () => {
    vi.mocked(listAgentModes).mockRejectedValueOnce(new Error('boom')).mockResolvedValue(answer({ runtimeId: 'claude' }));
    const { result } = renderHook(() => usePaneModeCatalog('ws', 'claude', true));
    await flush();
    expect(result.current.error).toBe('boom');
    await act(async () => { result.current.retry(); });
    expect(result.current.error).toBeNull();
    expect(result.current.availableModes).toEqual(plan);
  });
});
