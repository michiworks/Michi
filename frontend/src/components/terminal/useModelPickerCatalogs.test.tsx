import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useModelPickerCatalogs } from './useModelPickerCatalogs';
import { fetchRuntimeCatalog, peekRuntimeCatalog } from '../../services/api/agentRuntime';
import type { ComposerModelPickerProps } from './ComposerModelPicker';

vi.mock('../../services/api/agentRuntime', () => ({ fetchRuntimeCatalog: vi.fn(), peekRuntimeCatalog: vi.fn() }));
vi.mock('../../services/auth', () => ({ useAuthSession: () => ({ user: { id: 'alice' } }) }));
vi.mock('../../hooks/useBackendScope', () => ({ useBackendScope: () => ({ base: '/remote/api', key: 'remote', connectionId: 'remote' }) }));
const caps = { modes: false, permissions: true, models: true, providerModels: true, reasoning: true,
  supportedReasoningLevels: ['low', 'high'] as ('low' | 'high')[], apiKeys: true, nativeResume: false, warmSessions: true, saveContext: true, spawnBranches: true };
const provider = (id: string, hasKey: boolean) => ({ id, label: id, hasKey, keyLabel: 'Key', envVars: [], defaultModel: 'm', supportsReasoning: true });
const props = (): ComposerModelPickerProps => ({ connectionId: undefined, anchor: { x: 1, y: 1 },
  agentStatus: { runtime: 'pi', label: 'Pi', hasRequiredKey: true, capabilities: caps, availableRuntimes: [
    { id: 'pi', label: 'Pi', available: true }, { id: 'codex', label: 'Codex', available: true }, { id: 'missing', label: 'Missing', available: false }] },
  resolvedBinding: { runtime: 'pi', provider: 'google', model: 'm', reasoning: 'high', source: 'node' },
  providers: [provider('google', true), provider('deepseek', true), provider('openrouter', false)], catalogCapabilities: caps,
  providerModels: [{ id: 'm', label: 'Current model' }], modelsLoading: false, modelsError: null,
  onClose: vi.fn(), onSwitchRuntime: vi.fn(), onSaveProvider: vi.fn(), onSaveModel: vi.fn(), onSaveReasoning: vi.fn(), onRetryModels: vi.fn(),
});
beforeEach(() => { vi.mocked(peekRuntimeCatalog).mockReset(); vi.mocked(fetchRuntimeCatalog).mockReset().mockImplementation(async () => ({ capabilities: caps, providers: [], models: [{ id: 'b' }, { id: 'a' }] })); });
it('loads only configured Pi providers, through the owner/backend catalog scope', async () => {
  const { result } = renderHook(() => useModelPickerCatalogs(props()));
  await waitFor(() => expect(result.current.groups.every(g => !g.loading)).toBe(true));
  expect(result.current.groups.map(g => g.label)).toEqual(['Codex', 'google · Pi', 'deepseek · Pi']);
  expect(fetchRuntimeCatalog).toHaveBeenCalledWith('pi', 'deepseek', { connectionId: 'remote', userId: 'alice', refresh: false });
  expect(vi.mocked(fetchRuntimeCatalog).mock.calls.some(([, p]) => p === 'openrouter')).toBe(false);
  expect(vi.mocked(fetchRuntimeCatalog).mock.calls.some(([r]) => r === 'missing')).toBe(false);
});
it('retains per-group failure and retries without dropping the other groups', async () => {
  vi.mocked(fetchRuntimeCatalog).mockRejectedValueOnce(new Error('Codex unavailable'));
  const { result } = renderHook(() => useModelPickerCatalogs(props()));
  await waitFor(() => expect(result.current.groups[0].error).toBe('Codex unavailable'));
  result.current.groups[0].retry();
  await waitFor(() => expect(result.current.groups[0].error).toBeNull());
  expect(result.current.groups.some(g => g.label === 'google · Pi')).toBe(true);
});
it('keeps model order when refreshed catalogs arrive in a different order', async () => {
  const { result } = renderHook(() => useModelPickerCatalogs(props()));
  await waitFor(() => expect(result.current.groups[0].models.length).toBe(2));
  vi.mocked(fetchRuntimeCatalog).mockResolvedValueOnce({ capabilities: caps, providers: [], models: [{ id: 'a' }, { id: 'b' }] });
  result.current.groups[0].retry();
  await waitFor(() => expect(result.current.groups[0].loading).toBe(false));
  expect(result.current.groups[0].models.map(m => m.id)).toEqual(['b', 'a']);
});
it('reopens on the catalogs this window holds while their refresh is still running', async () => {
  const onCodex = (): ComposerModelPickerProps => ({ ...props(), providers: [], resolvedBinding: { runtime: 'codex', provider: undefined, model: 'm', reasoning: 'high', source: 'node' },
    agentStatus: { ...props().agentStatus!, runtime: 'codex', availableRuntimes: ['codex', 'claude', 'pi'].map(id => ({ id, label: id, available: true })) } });
  vi.mocked(fetchRuntimeCatalog).mockImplementation(async (runtime, id) => ({ capabilities: caps,
    providers: runtime === 'pi' && !id ? [provider('deepseek', true)] : [], models: [{ id: `${id ?? runtime}-model` }] }));
  const first = renderHook(() => useModelPickerCatalogs(onCodex()));
  await waitFor(() => expect(first.result.current.groups.map(g => [g.label, g.loading])).toEqual([['claude', false], ['codex', false], ['deepseek · Pi', false]]));
  first.unmount();

  // The shared cache keeps every answer but Pi's provider list.
  vi.mocked(peekRuntimeCatalog).mockImplementation((_base, runtime, id) => runtime === 'pi' && !id ? undefined
    : { capabilities: caps, providers: [], models: [{ id: `${id ?? runtime}-model` }] });
  let finish!: () => void;
  vi.mocked(fetchRuntimeCatalog).mockReset().mockImplementation((runtime) => runtime === 'claude'
    ? new Promise(resolve => { finish = () => resolve({ capabilities: caps, providers: [], models: [{ id: 'claude-new' }] }); })
    : new Promise(() => {}));
  const { result } = renderHook(() => useModelPickerCatalogs(onCodex()));
  expect(result.current.groups.map(g => [g.label, g.loading, g.models.map(m => m.id)])).toEqual([
    ['claude', false, ['claude-model']], ['codex', false, ['m']], ['deepseek · Pi', false, ['deepseek-model']]]);
  expect(peekRuntimeCatalog).toHaveBeenCalledWith('/remote/api', 'claude', undefined, 'alice');
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  finish();
  await waitFor(() => expect(result.current.groups[0].models.map(m => m.id)).toEqual(['claude-new']));
});
