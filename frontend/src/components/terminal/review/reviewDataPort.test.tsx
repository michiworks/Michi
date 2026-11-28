import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewSourceRef } from 'michi-shared';

const api = vi.hoisted(() => ({ fetchReviewSource: vi.fn(), fetchReviewFile: vi.fn() }));
vi.mock('../../../services/api/review', async (importOriginal) => ({ ...(await importOriginal<object>()), ...api }));

import { invalidateReviewData, REVIEW_DATA_TTL_MS, useReviewDataPort } from './reviewDataPort';

const CR: ReviewSourceRef = { kind: 'cr', crId: 'CR-1', pair: { from: 'base', to: 2 } };
const OTHER: ReviewSourceRef = { kind: 'cr', crId: 'CR-2', pair: { from: 'base', to: 1 } };
const TREE: ReviewSourceRef = { kind: 'worktree', workspaceId: 'w', against: 'HEAD' };
const port = () => renderHook(() => useReviewDataPort()).result.current;
const signal = () => new AbortController().signal;

beforeEach(() => {
  invalidateReviewData();
  api.fetchReviewSource.mockImplementation(async (ref: ReviewSourceRef) => ({ ref, files: [], threads: [] }));
  api.fetchReviewFile.mockImplementation(async (_ref: ReviewSourceRef, path: string) => ({ path, lines: [], fullContext: true }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('the review data port', () => {
  it("a CR's source and files are read once for every mount; Send's invalidate drops that CR's only", async () => {
    const p = port();
    await Promise.all([p.loadSource(CR, signal()), p.loadSource(CR, signal()), p.loadSource(OTHER, signal())]);
    await p.loadFileDiff(CR, 'Pkg/a.ts', signal());
    await p.loadFileDiff(CR, 'Pkg/a.ts', signal());
    expect(api.fetchReviewSource).toHaveBeenCalledTimes(2);
    expect(api.fetchReviewFile).toHaveBeenCalledTimes(1);
    invalidateReviewData('CR-1');
    await p.loadSource(CR, signal());
    await p.loadSource(OTHER, signal());
    await p.loadFileDiff(CR, 'Pkg/a.ts', signal());
    expect(api.fetchReviewSource).toHaveBeenCalledTimes(3);
    expect(api.fetchReviewFile).toHaveBeenCalledTimes(2);
  });

  it('an answer lapses after the TTL, and a failed read is not kept', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const p = port();
    await p.loadSource(CR, signal());
    vi.setSystemTime(Date.now() + REVIEW_DATA_TTL_MS + 1);
    await p.loadSource(CR, signal());
    expect(api.fetchReviewSource).toHaveBeenCalledTimes(2);
    api.fetchReviewSource.mockRejectedValueOnce(new Error('down'));
    await expect(p.loadSource(OTHER, signal())).rejects.toThrow('down');
    await expect(p.loadSource(OTHER, signal())).resolves.toMatchObject({ ref: OTHER });
  });

  it('a caller that stops is rejected alone; the shared read goes on for the other', async () => {
    let finish!: () => void;
    api.fetchReviewSource.mockImplementationOnce((ref: ReviewSourceRef) => new Promise((resolve) => { finish = () => resolve({ ref, files: [], threads: [] }); }));
    const p = port();
    const stop = new AbortController();
    const first = p.loadSource(CR, stop.signal);
    const second = p.loadSource(CR, signal());
    stop.abort(new DOMException('stopped', 'AbortError'));
    await expect(first).rejects.toThrow('stopped');
    finish();
    await expect(second).resolves.toMatchObject({ ref: CR });
    expect(api.fetchReviewSource).toHaveBeenCalledTimes(1);
  });

  it('a local source is read each time, with the caller\'s signal', async () => {
    const p = port();
    const s = signal();
    await p.loadSource(TREE, s);
    await p.loadSource(TREE, s);
    await p.loadFileDiff(TREE, 'a.ts', s);
    expect(api.fetchReviewSource).toHaveBeenCalledTimes(2);
    expect(api.fetchReviewSource).toHaveBeenLastCalledWith(TREE, s);
    expect(api.fetchReviewFile).toHaveBeenCalledWith(TREE, 'a.ts', s);
  });
});
