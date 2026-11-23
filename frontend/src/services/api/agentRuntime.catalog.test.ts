import { afterEach, expect, it, vi } from 'vitest';
import { normalizeAgentStatus } from 'michi-shared';
import { CATALOG_MAX_AGE_MS } from '../catalogRequestCache';
import { fetchRuntimeCatalog, listAgentModels } from './agentRuntime';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const capabilities = normalizeAgentStatus({ runtime: 'codex', label: 'Codex', capabilities: { models: true } }).capabilities;

it.each(['models', 'runtime-catalog'] as const)('sends explicit and expired %s refreshes to the backend', async (endpoint) => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(0);
  const fetch = vi.fn(async (_url: RequestInfo | URL) => new Response(JSON.stringify({
    models: [{ id: 'new-model' }], providers: [], capabilities, sanitizedModel: null,
  })));
  vi.stubGlobal('fetch', fetch);
  const load = (refresh = false) => endpoint === 'models'
    ? listAgentModels({ runtime: 'catalog-refresh-test', connectionId: 'local', refresh })
    : fetchRuntimeCatalog('catalog-refresh-test', undefined, { connectionId: 'local', refresh });
  const lastUrl = () => new URL(String(fetch.mock.calls.at(-1)?.[0]));
  await load();
  expect(lastUrl().searchParams.has('refresh')).toBe(false);
  await load();
  expect(fetch).toHaveBeenCalledTimes(1);
  now.mockReturnValue(CATALOG_MAX_AGE_MS);
  await load();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(lastUrl().searchParams.get('refresh')).toBe('1');
  await load(true);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(lastUrl().searchParams.get('refresh')).toBe('1');
});
