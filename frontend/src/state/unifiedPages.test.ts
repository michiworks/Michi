import { afterEach, describe, expect, it, vi } from 'vitest';

const fetchPersistenceCapabilities = vi.hoisted(() => vi.fn());
vi.mock('../services/api/persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('../services/api/persistence')>(),
  fetchPersistenceCapabilities,
}));

import { backendHasUnifiedPages, invalidateUnifiedPages, resetUnifiedPagesForTests, unifiedPagesSupported } from './unifiedPages';

afterEach(() => { resetUnifiedPagesForTests(); fetchPersistenceCapabilities.mockReset(); });

describe('invalidateUnifiedPages', () => {
  it('asks a connection that said no again at once, so a switch turned on shows without a reload', async () => {
    fetchPersistenceCapabilities.mockResolvedValueOnce({});
    expect(await backendHasUnifiedPages('local')).toBe(false);
    fetchPersistenceCapabilities.mockResolvedValueOnce({ unifiedPages: 'v1' });
    invalidateUnifiedPages();
    await vi.waitFor(() => expect(unifiedPagesSupported('local')).toBe(true));
    expect(fetchPersistenceCapabilities).toHaveBeenCalledTimes(2);
  });

  it('asks only the connection named', async () => {
    fetchPersistenceCapabilities.mockResolvedValue({ unifiedPages: 'v1' });
    await backendHasUnifiedPages('a');
    await backendHasUnifiedPages('b');
    invalidateUnifiedPages('b');
    expect(unifiedPagesSupported('a')).toBe(true);
    await vi.waitFor(() => expect(fetchPersistenceCapabilities).toHaveBeenCalledTimes(3));
    expect(fetchPersistenceCapabilities.mock.calls.map(([id]) => id)).toEqual(['a', 'b', 'b']);
  });
});
