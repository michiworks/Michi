import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReviewRead, ReviewReadStatusDto, ReviewSourceRef } from 'michi-shared';

const api = vi.hoisted(() => ({ fetchReviewRead: vi.fn(), startReviewRead: vi.fn() }));
vi.mock('../../../../services/api/reviewReads', () => api);

import { useReviewRead } from './useReviewRead';

const REF: ReviewSourceRef = { kind: 'cr', crId: 'CR-1', pair: { from: 'base', to: 3 } };
const stored = (revision: number) => ({ sourceKey: 'cr:CR-1:base..3', revision, createdAt: 1, findings: [], brief: {} } as unknown as ReviewRead);
const status = (state: ReviewReadStatusDto['state'], read: ReviewRead | null = null): ReviewReadStatusDto => ({ sourceKey: 'cr:CR-1:base..3', state, read });

afterEach(() => { vi.clearAllMocks(); vi.useRealTimers(); });

describe('useReviewRead', () => {
  it('starts a full read when the Review opens on a source without one', async () => {
    api.fetchReviewRead.mockResolvedValue(status('none'));
    api.startReviewRead.mockResolvedValue(status('ready', stored(3)));
    const { result } = renderHook(() => useReviewRead(REF, { latestRevision: 3 }));
    await waitFor(() => expect(result.current.status?.state).toBe('ready'));
    expect(api.startReviewRead).toHaveBeenCalledWith({ ref: REF }, expect.any(AbortSignal));
  });

  it('starts one when the stored read is stale, and not for a current one', async () => {
    api.fetchReviewRead.mockResolvedValue(status('ready', stored(2)));
    api.startReviewRead.mockResolvedValue(status('ready', stored(3)));
    const { result } = renderHook(() => useReviewRead(REF, { latestRevision: 3 }));
    await waitFor(() => expect(result.current.status?.read?.revision).toBe(3));
    expect(api.startReviewRead).toHaveBeenCalledTimes(1);

    api.startReviewRead.mockClear();
    api.fetchReviewRead.mockResolvedValue(status('ready', stored(3)));
    const current = renderHook(() => useReviewRead(REF, { latestRevision: 3 }));
    await waitFor(() => expect(current.result.current.status?.state).toBe('ready'));
    expect(api.startReviewRead).not.toHaveBeenCalled();
  });

  it('never starts again by itself after a failure; reread() does', async () => {
    api.fetchReviewRead.mockResolvedValue(status('failed'));
    api.startReviewRead.mockResolvedValue(status('ready', stored(3)));
    const { result } = renderHook(() => useReviewRead(REF, { latestRevision: 3 }));
    await waitFor(() => expect(result.current.status?.state).toBe('failed'));
    expect(api.startReviewRead).not.toHaveBeenCalled();
    act(() => result.current.reread());
    await waitFor(() => expect(result.current.status?.state).toBe('ready'));
    expect(api.startReviewRead).toHaveBeenCalledTimes(1);
  });

  it('asks again while a read runs', async () => {
    vi.useFakeTimers();
    api.fetchReviewRead.mockResolvedValueOnce(status('reading')).mockResolvedValue(status('ready', stored(3)));
    const { result } = renderHook(() => useReviewRead(REF, { latestRevision: 3 }));
    await act(async () => { await Promise.resolve(); });
    expect(result.current.status?.state).toBe('reading');
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(result.current.status?.state).toBe('ready');
    expect(api.fetchReviewRead).toHaveBeenCalledTimes(2);
  });
});
