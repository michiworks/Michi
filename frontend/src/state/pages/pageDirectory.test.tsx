import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageDirectoryEntry } from 'michi-shared';
import { notifyPageChanged } from './pageEvents';

const listPageDirectory = vi.hoisted(() => vi.fn());
vi.mock('../../services/api/pages', () => ({ listPageDirectory }));

import {
  ensurePageDirectory, pageMatchesQuery, pageWhere, readPageDirectory, resetPageDirectoryForTests, usePageDirectory,
} from './pageDirectory';

const entry = (over: Partial<PageDirectoryEntry>): PageDirectoryEntry => ({
  id: 'page-1', workspaceId: 'ws', title: 'Page', kind: 'page', collection: null, aliases: [], notesCount: 0, updatedAt: 1, ...over,
});

afterEach(() => {
  resetPageDirectoryForTests();
  listPageDirectory.mockReset();
  vi.useRealTimers();
});

describe('the page directory cache', () => {
  it('publishes 116 entries after one read', async () => {
    const items = Array.from({ length: 116 }, (_, i) => entry({ id: String(i) }));
    listPageDirectory.mockResolvedValueOnce({ items, nextCursor: null });
    await ensurePageDirectory('local', 'ws-large');
    expect(readPageDirectory('local', 'ws-large')).toEqual(items);
    expect(listPageDirectory).toHaveBeenCalledTimes(1);
  });

  it('reads every 100-row cursor from an older gateway and keeps the list for the next ask', async () => {
    const items = Array.from({ length: 100 }, (_, i) => entry({ id: String(i) }));
    listPageDirectory
      .mockResolvedValueOnce({ items, nextCursor: 'next' })
      .mockResolvedValueOnce({ items: [entry({ id: 'b' })], nextCursor: null });
    await ensurePageDirectory('local', 'ws-cursor');
    expect(readPageDirectory('local', 'ws-cursor')).toEqual([...items, entry({ id: 'b' })]);
    expect(listPageDirectory.mock.calls.map(([, options]) => options.cursor)).toEqual([undefined, 'next']);
    await ensurePageDirectory('local', 'ws-cursor');
    expect(listPageDirectory).toHaveBeenCalledTimes(2);
  });

  it('reads again after a page of its workspace changed, not after another workspace’s', async () => {
    listPageDirectory.mockResolvedValue({ items: [entry({})], nextCursor: null });
    await ensurePageDirectory('local', 'ws-change');
    notifyPageChanged({ backendConnectionId: 'local', workspaceId: 'ws-other', pageId: 'x' });
    await ensurePageDirectory('local', 'ws-change');
    expect(listPageDirectory).toHaveBeenCalledTimes(1);
    notifyPageChanged({ backendConnectionId: 'local', workspaceId: 'ws-change', pageId: 'page-1' });
    await ensurePageDirectory('local', 'ws-change');
    expect(listPageDirectory).toHaveBeenCalledTimes(2);
  });

  it('refreshes an open reader once for a burst of changes', async () => {
    listPageDirectory.mockResolvedValue({ items: [entry({ title: 'Old' })], nextCursor: null });
    const { result } = renderHook(() => usePageDirectory({ backendConnectionId: 'local', workspaceId: 'ws-burst' }));
    await waitFor(() => expect(result.current.entries?.[0]?.title).toBe('Old'));
    vi.useFakeTimers();
    listPageDirectory.mockResolvedValue({ items: [entry({ title: 'New' })], nextCursor: null });
    act(() => {
      notifyPageChanged({ backendConnectionId: 'local', workspaceId: 'ws-burst', pageId: 'page-1' });
      notifyPageChanged({ backendConnectionId: 'local', workspaceId: 'ws-burst', pageId: 'page-2' });
    });
    expect(listPageDirectory).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    vi.useRealTimers();
    await waitFor(() => expect(result.current.entries?.[0]?.title).toBe('New'));
    expect(listPageDirectory).toHaveBeenCalledTimes(2);
  });

  it('says it failed when the first read fails, and keeps a held list when a later one does', async () => {
    listPageDirectory.mockRejectedValueOnce(new Error('offline'));
    const { result } = renderHook(() => usePageDirectory({ backendConnectionId: 'local', workspaceId: 'ws-fail' }));
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.entries).toBeNull();
    listPageDirectory.mockResolvedValueOnce({ items: [entry({})], nextCursor: null });
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.entries).toHaveLength(1));
    listPageDirectory.mockRejectedValueOnce(new Error('offline'));
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.error).toBe('offline'));
    expect(result.current.entries).toHaveLength(1);
  });

  it('reads nothing without a workspace', () => {
    const { result } = renderHook(() => usePageDirectory({ backendConnectionId: 'local', workspaceId: null }));
    expect(result.current.entries).toBeNull();
    expect(listPageDirectory).not.toHaveBeenCalled();
  });
});

describe('finding a page', () => {
  const saved = entry({ title: 'Launch review', kind: 'html', collection: 'saved', path: 'reports/q4-launch.html', aliases: ['launch_v2'] });

  it('matches the title, an old @name, the path or the file name, case-insensitively', () => {
    expect(pageMatchesQuery(saved, 'REVIEW')).toBe(true);
    expect(pageMatchesQuery(saved, '@launch_v2')).toBe(true);
    expect(pageMatchesQuery(saved, 'q4-launch.html')).toBe(true);
    expect(pageMatchesQuery(saved, 'reports/')).toBe(true);
    expect(pageMatchesQuery(saved, 'budget')).toBe(false);
    expect(pageMatchesQuery(saved, '   ')).toBe(true);
  });

  it('names where a page lives by its file name or address', () => {
    expect(pageWhere(saved)).toBe('q4-launch.html');
    expect(pageWhere({ url: 'https://example.com/a' })).toBe('example.com/a');
    expect(pageWhere({})).toBe('');
  });
});
