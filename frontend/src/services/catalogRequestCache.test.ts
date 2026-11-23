import { afterEach, expect, it, vi } from 'vitest';
import { CATALOG_MAX_AGE_MS, createCatalogRequestCache } from './catalogRequestCache';

afterEach(() => vi.restoreAllMocks());

it('reuses recent catalogs but refreshes expired snapshots and shares the request', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(0);
  const cache = createCatalogRequestCache<string[]>();
  const load = vi.fn().mockResolvedValueOnce(['old']).mockResolvedValueOnce(['old', 'new']);
  expect(await cache.load('local:codex', load)).toEqual(['old']);
  expect(load).toHaveBeenLastCalledWith(false);
  now.mockReturnValue(CATALOG_MAX_AGE_MS - 1);
  expect(await cache.load('local:codex', load)).toEqual(['old']);
  expect(load).toHaveBeenCalledTimes(1);
  now.mockReturnValue(CATALOG_MAX_AGE_MS);
  const first = cache.load('local:codex', load);
  const second = cache.load('local:codex', load);
  expect(second).toBe(first);
  expect(await first).toEqual(['old', 'new']);
  expect(load).toHaveBeenLastCalledWith(true);
  expect(load).toHaveBeenCalledTimes(2);
});

it('does not mark a failed refresh as fresh or reuse it for another backend', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(0);
  const cache = createCatalogRequestCache<string[]>();
  const load = vi.fn().mockResolvedValueOnce(['old']).mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue(['new']);
  await cache.load('local:codex', load);
  now.mockReturnValue(CATALOG_MAX_AGE_MS);
  await expect(cache.load('local:codex', load)).rejects.toThrow('offline');
  expect(await cache.load('local:codex', load)).toEqual(['new']);
  expect(load).toHaveBeenLastCalledWith(true);
  await cache.load('remote:codex', load);
  expect(load).toHaveBeenLastCalledWith(false);
});
