import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { blockSubmissionSignature, type BlockSubmissionHost } from 'michi-shared';
import { blockSubmissionCtx, useBlockSubmissions } from './useBlockSubmissions';

afterEach(() => { vi.unstubAllGlobals(); });

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const poll = { id: 'blk-1', type: 'poll', question: 'When?', options: ['Mon', 'Tue'] };
const signature = blockSubmissionSignature(poll);
const stored = { blockId: 'blk-1', signature, value: [1], text: 'Tue', submittedAt: 5 };
// Stable across renders, as a host built with useMemo is.
const PAGE: BlockSubmissionHost = { kind: 'page', pageId: 'remote:host:pg-1' };
const LOCAL_PAGE: BlockSubmissionHost = { kind: 'page', pageId: 'pg-remount' };

describe('useBlockSubmissions', () => {
  it('loads a remote page host by its server ids and finds a block by id and signature', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(200, { submissions: [stored] }));
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useBlockSubmissions('host', 'remote:host:ws-1', PAGE));
    await waitFor(() => expect(result.current.ready).toBe(true));
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain('/backend-connections/host/proxy/workspaces/ws-1/block-submissions?host=page%3Apg-1');
    expect(result.current.byBlock.get('blk-1')).toEqual(stored);
    const ctx = blockSubmissionCtx(result.current, true);
    expect(ctx.submissionFor(poll)).toEqual(stored);
    // A rewritten block (other options) has no submission yet.
    expect(ctx.submissionFor({ ...poll, options: ['Wed'] })).toBeUndefined();
  });

  it('reopens ready and merges a submission stored during the new list read', async () => {
    const more = { ...stored, blockId: 'more' };
    let finish!: (response: Response) => void;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(200, { submissions: [stored] }))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(json(201, { submission: more }))
      .mockImplementation(() => new Promise(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    const mount = () => renderHook(() => useBlockSubmissions('local', 'ws-remount', LOCAL_PAGE));
    const first = mount();
    await waitFor(() => expect(first.result.current.ready).toBe(true));
    first.unmount();
    const second = mount();
    expect(second.result.current.ready).toBe(true);
    expect(second.result.current.find('blk-1', signature)).toEqual(stored);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => { await second.result.current.submit('more', signature, [1], 'Tue'); });
    second.unmount();
    await act(async () => { finish(json(200, { submissions: [] })); });
    const third = mount();
    expect(third.result.current.ready).toBe(true);
    expect(third.result.current.byBlock.size).toBe(1);
    expect(third.result.current.find('more', signature)).toEqual(more);
  });

  it('keeps the submissions read before when a refresh fails', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(200, { submissions: [stored] }))
      .mockResolvedValueOnce(json(500, { error: 'down' }));
    vi.stubGlobal('fetch', fetchMock);
    const host: BlockSubmissionHost = { kind: 'page', pageId: 'pg-refresh-fails' };
    const first = renderHook(() => useBlockSubmissions('local', 'ws-refresh', host));
    await waitFor(() => expect(first.result.current.ready).toBe(true));
    first.unmount();
    const second = renderHook(() => useBlockSubmissions('local', 'ws-refresh', host));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(second.result.current).toMatchObject({ ready: true, unavailable: false });
    expect(second.result.current.find('blk-1', signature)).toEqual(stored);
  });

  it('records a submission, and on 409 holds the stored one and reports nothing recorded', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(200, { submissions: [] }))
      .mockResolvedValueOnce(json(201, { submission: stored }))
      .mockResolvedValueOnce(json(409, { code: 'already_submitted', submission: { ...stored, signature: 'other', value: [0] } }));
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useBlockSubmissions('host', 'remote:host:ws-write', PAGE));
    await waitFor(() => expect(result.current.ready).toBe(true));
    let recorded: boolean | undefined;
    await act(async () => { recorded = await blockSubmissionCtx(result.current, true).recordSubmission!(poll, signature, [1], 'Tue'); });
    expect(recorded).toBe(true);
    const [, init] = fetchMock.mock.calls[1];
    // The value is the person's own: never id-mapped, even with a key that looks like an entity field.
    expect(JSON.parse(init.body as string)).toEqual({ host: { kind: 'page', pageId: 'pg-1' }, blockId: 'blk-1', signature, value: [1], text: 'Tue' });
    expect(result.current.find('blk-1', signature)).toEqual(stored);

    let again: unknown;
    await act(async () => { again = await result.current.submit('blk-1', 'other', { workspaceId: 'remote:host:x' }, 'Mon'); });
    expect(again).toBeNull();
    expect(result.current.find('blk-1', 'other')?.value).toEqual([0]);
  });

  it('leaves recording out where the list could not load or the host may not record', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('Cannot GET', { status: 404 })));
    const { result } = renderHook(() => useBlockSubmissions('local', 'ws-1', { kind: 'page', pageId: 'pg-1' }));
    await waitFor(() => expect(result.current.unavailable).toBe(true));
    expect(blockSubmissionCtx(result.current, true).recordSubmission).toBeUndefined();
    expect(blockSubmissionCtx(result.current, false).recordSubmission).toBeUndefined();
  });

  it('a failed write records nothing, and a block without an id sends unrecorded', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json(200, { submissions: [] })).mockResolvedValueOnce(json(500, { error: { code: 'internal_error', message: 'x' } }));
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useBlockSubmissions('local', 'ws-1', { kind: 'chat', nodeId: 'n1', messageId: 'm1' }));
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(String(fetchMock.mock.calls[0][0])).toContain('host=chat%3An1%3Am1');
    const ctx = blockSubmissionCtx(result.current, true);
    let recorded: boolean | undefined;
    await act(async () => { recorded = await ctx.recordSubmission!(poll, signature, [0], 'Mon'); });
    expect(recorded).toBe(false);
    expect(result.current.byBlock.size).toBe(0);
    await act(async () => { recorded = await ctx.recordSubmission!({ type: 'poll', options: ['a'] }, 's', [0], 'a'); });
    expect(recorded).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('loads nothing without a host', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useBlockSubmissions('local', 'ws-1', null));
    expect(result.current.ready).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
