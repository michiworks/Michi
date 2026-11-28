import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useCachedRead } from './cachedRead';

const later = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
};

describe('useCachedRead', () => {
  it('shows the last answer at once on a remount, reads again behind it, and keeps a read that lands after unmount', async () => {
    const first = later<string[]>();
    const read = vi.fn(() => first.promise);
    const opened = renderHook(() => useCachedRead('cached-read-test|a', read));
    expect(opened.result.current).toMatchObject({ data: null, status: 'loading' });
    // Closed before its answer: the answer is still kept.
    opened.unmount();
    await act(async () => { first.resolve(['skill-a']); });

    const second = later<string[]>();
    read.mockImplementation(() => second.promise);
    const reopened = renderHook(() => useCachedRead('cached-read-test|a', read));
    expect(reopened.result.current).toMatchObject({ data: ['skill-a'], status: 'ready' });
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => { second.resolve(['skill-a', 'skill-b']); });
    expect(reopened.result.current.data).toEqual(['skill-a', 'skill-b']);
  });

  it('shares one read among mounts of the same key, and refresh starts a new one', async () => {
    const answer = later<string>();
    const read = vi.fn(() => answer.promise);
    const a = renderHook(() => useCachedRead('cached-read-test|shared', read));
    renderHook(() => useCachedRead('cached-read-test|shared', read));
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => { answer.resolve('one'); });
    read.mockImplementation(async () => 'two');
    await act(async () => { await a.result.current.refresh(); });
    expect(read).toHaveBeenCalledTimes(2);
    expect(a.result.current.data).toBe('two');
  });

  it('reads nothing without a key, and reads the new scope when the key changes', async () => {
    const read = vi.fn(async () => 'ws-2');
    const hook = renderHook(({ key }: { key: string | null }) => useCachedRead(key, read), { initialProps: { key: null as string | null } });
    expect(read).not.toHaveBeenCalled();
    hook.rerender({ key: 'cached-read-test|ws-2' });
    await waitFor(() => expect(hook.result.current.data).toBe('ws-2'));
    expect(read).toHaveBeenCalledTimes(1);
  });
});
