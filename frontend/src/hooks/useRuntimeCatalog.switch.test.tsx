import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { RuntimeCatalogResponse } from '../services/api';
import { setActiveBackendConnectionId } from '../config/backendConnections';
import { readCatalogFile } from '../services/runtimeCatalogFiles';
import { useRuntimeCatalog, useWarmRuntimeCatalogs } from './useRuntimeCatalog';

// jsdom has no origin-private files; these stand in for the snapshots an
// earlier session wrote, so a runtime can be on disk but not yet in memory.
vi.mock('../services/runtimeCatalogFiles', () => ({
  supportsCatalogFiles: () => true,
  readCatalogFile: vi.fn(),
  writeCatalogFile: vi.fn(async () => {}),
}));

const catalog = (id: string): RuntimeCatalogResponse => ({ models: [{ id, label: id }], providers: [], capabilities: {
  models: true, modes: false, permissions: false, providerModels: false, reasoning: false,
  apiKeys: false, nativeResume: false, supportedReasoningLevels: [], warmSessions: false, saveContext: false, spawnBranches: false,
} });
const files = new Map<string, RuntimeCatalogResponse>();
type Render = { runtime: string; models: RuntimeCatalogResponse['models']; loading: boolean };

describe('switching runtime catalogs', () => {
  let fetch: MockInstance<typeof globalThis.fetch>;
  const requests = (runtime: string) => fetch.mock.calls
    .map(([input]) => new URL(input instanceof Request ? input.url : String(input), window.location.href))
    .filter((url) => url.pathname.endsWith('/agent/runtime-catalog') && url.searchParams.get('runtime') === runtime);

  beforeEach(() => {
    setActiveBackendConnectionId('local');
    files.clear();
    // The file scope is [user, base, revision, runtime, provider].
    vi.mocked(readCatalogFile).mockImplementation(async (scope) => files.get(JSON.parse(scope)[3]));
    fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
      const runtime = url.searchParams.get('runtime')!;
      if (runtime.endsWith('-broken')) return new Response('{}', { status: 500 });
      return new Response(JSON.stringify(files.get(runtime) ?? catalog(`${runtime}-network`)));
    });
  });
  afterEach(() => { fetch.mockRestore(); vi.mocked(readCatalogFile).mockReset(); });

  function renderPicker(runtime: string, warm: string[]) {
    const renders: Render[] = [];
    const view = renderHook(({ runtime }) => {
      const state = useRuntimeCatalog({ enabled: true, pickerOpen: true, runtime });
      useWarmRuntimeCatalogs({ enabled: true, targets: warm.filter((id) => id !== runtime).map((id) => ({ runtime: id })) });
      renders.push({ runtime, models: state.models, loading: state.loading });
      return state;
    }, { initialProps: { runtime } });
    return { view, renders };
  }

  it('renders a warmed runtime from memory on the first render after a switch, then revalidates it', async () => {
    files.set('switch-from', catalog('from-model'));
    files.set('switch-to', catalog('to-model'));
    const { view, renders } = renderPicker('switch-from', ['switch-to']);
    await waitFor(() => expect(view.result.current.models[0]?.id).toBe('from-model'));
    await act(async () => {});
    expect(requests('switch-to')).toHaveLength(0);
    renders.length = 0;
    view.rerender({ runtime: 'switch-to' });
    expect(renders[0]).toEqual({ runtime: 'switch-to', models: files.get('switch-to')!.models, loading: false });
    await waitFor(() => expect(requests('switch-to').map((url) => url.searchParams.get('refresh'))).toEqual(['1']));
    expect(renders.every((state) => !state.loading && state.models[0]?.id === 'to-model')).toBe(true);
  });

  it('still loads a runtime that was not warmed, as before', async () => {
    files.set('cold-from', catalog('from-model'));
    files.set('cold-to', catalog('to-model'));
    const { view, renders } = renderPicker('cold-from', []);
    await waitFor(() => expect(view.result.current.models[0]?.id).toBe('from-model'));
    renders.length = 0;
    view.rerender({ runtime: 'cold-to' });
    expect(renders[0]).toEqual({ runtime: 'cold-to', models: [], loading: true });
    await waitFor(() => expect(view.result.current.models[0]?.id).toBe('to-model'));
  });

  it('warms from a local file without a request, else with one request for the backend’s cached catalog', async () => {
    files.set('warm-file', catalog('file-model'));
    renderHook(() => useWarmRuntimeCatalogs({ enabled: true, targets: [{ runtime: 'warm-file' }, { runtime: 'warm-network', provider: 'acme' }] }));
    await waitFor(() => expect(requests('warm-network')).toHaveLength(1));
    const [request] = requests('warm-network');
    expect(request.searchParams.get('provider')).toBe('acme');
    expect(request.searchParams.get('refresh')).toBeNull();
    expect(requests('warm-file')).toHaveLength(0);
    // Under the keys a picker reads, without a request of its own.
    expect(renderHook(() => useRuntimeCatalog({ enabled: false, runtime: 'warm-file' })).result.current.models[0]?.id).toBe('file-model');
    expect(renderHook(() => useRuntimeCatalog({ enabled: false, runtime: 'warm-network', provider: 'acme' })).result.current.models[0]?.id)
      .toBe('warm-network-network');
  });

  // Each request makes a backend without the catalog run that runtime's discovery again.
  it('asks again for a sibling that failed once a while has passed, not each time a picker opens', async () => {
    const settle = () => act(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));
    const { rerender } = renderHook(({ open }) => useWarmRuntimeCatalogs({ enabled: open, targets: [{ runtime: 'warm-broken' }] }),
      { initialProps: { open: true } });
    await waitFor(() => expect(requests('warm-broken')).toHaveLength(1));
    await settle();
    rerender({ open: false });
    rerender({ open: true });
    await settle();
    expect(requests('warm-broken')).toHaveLength(1);
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60_000);
    try {
      rerender({ open: false });
      rerender({ open: true });
      await waitFor(() => expect(requests('warm-broken')).toHaveLength(2));
    } finally {
      now.mockRestore();
    }
  });
});
