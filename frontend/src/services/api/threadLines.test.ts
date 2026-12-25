import { afterEach, describe, expect, it, vi } from 'vitest';
import { backendEntityId } from '../../config/backendIdentity';
import { fetchThreadLines, ThreadLinesMissing } from './threadLines';

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);
afterEach(() => { fetchMock.mockReset(); });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('fetchThreadLines', () => {
  it('asks a remote workspace’s own machine by its ids, and answers by this window’s', async () => {
    const id = (name: string) => backendEntityId('box', name);
    fetchMock.mockResolvedValue(json({ lines: { a: 'Fixed the build', stray: 'not asked for' } }));
    const lines = await fetchThreadLines(id('ws'), [id('a'), id('b')]);
    const url = new URL(String(fetchMock.mock.calls[0][0]), 'http://localhost');
    expect(url.pathname).toMatch(/\/backend-connections\/box\/proxy\/.*workspaces\/ws\/thread-lines$/);
    expect(url.searchParams.get('nodes')).toBe('a,b');
    expect([...lines]).toEqual([[id('a'), 'Fixed the build']]);
  });

  it('tells a backend without the endpoint from one that failed', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: 'not found' }, 404));
    await expect(fetchThreadLines('ws', ['a'])).rejects.toBeInstanceOf(ThreadLinesMissing);
    fetchMock.mockResolvedValueOnce(json({ error: 'broken' }, 500));
    await expect(fetchThreadLines('ws', ['a'])).rejects.not.toBeInstanceOf(ThreadLinesMissing);
  });
});
