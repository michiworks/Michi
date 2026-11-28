import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calls: Array<[string, boolean]> = [];
let status = 204;
vi.mock('../services/api', () => ({
  notePersonWaiting: vi.fn(async (chatId: string, _key: string, waiting: boolean) => {
    calls.push([chatId, waiting]);
    return new Response(null, { status });
  }),
}));

import { PERSON_WAITING_BEAT_MS, usePersonWaitingBeacon } from './personWaitingBeacon';

type Node = Parameters<typeof usePersonWaitingBeacon>[0][string];
const queued = [{ id: 'q1' }] as unknown as Node['pendingQueued'];
const node = (patch: Partial<Node> = {}): Node => ({ nodeId: 'n1', status: 'streaming', pendingQueued: queued, ...patch });
const flush = () => vi.advanceTimersByTimeAsync(0);

describe('usePersonWaitingBeacon', () => {
  beforeEach(() => { vi.useFakeTimers(); calls.length = 0; status = 204; });
  afterEach(() => { vi.useRealTimers(); });

  it('keeps a place while queued messages wait for the running turn, renewing it', async () => {
    const nodes = { n1: node() };
    renderHook(({ value }) => usePersonWaitingBeacon(value), { initialProps: { value: nodes } });
    await flush();
    expect(calls).toEqual([['n1', true]]);
    await vi.advanceTimersByTimeAsync(PERSON_WAITING_BEAT_MS * 2);
    expect(calls).toEqual([['n1', true], ['n1', true], ['n1', true]]);
  });

  it('gives the place back when the person removes what they queued', async () => {
    const { rerender } = renderHook(({ value }) => usePersonWaitingBeacon(value), { initialProps: { value: { n1: node() } } });
    await flush();
    rerender({ value: { n1: node({ pendingQueued: [] }) } });
    await flush();
    expect(calls).toEqual([['n1', true], ['n1', false]]);
  });

  it('gives the place back when the queue pauses after an error or a Stop', async () => {
    const { rerender } = renderHook(({ value }) => usePersonWaitingBeacon(value), { initialProps: { value: { n1: node() } } });
    await flush();
    rerender({ value: { n1: node({ status: 'error', queueErrored: true }) } });
    await flush();
    expect(calls).toEqual([['n1', true], ['n1', false]]);
  });

  it('keeps it when the turn ends, drained or not: the send that follows serves it', async () => {
    const { rerender } = renderHook(({ value }) => usePersonWaitingBeacon(value), { initialProps: { value: { n1: node() } } });
    await flush();
    rerender({ value: { n1: node({ status: 'idle' }) } });
    await flush();
    rerender({ value: { n1: node({ status: 'idle', pendingQueued: [] }) } });
    await vi.advanceTimersByTimeAsync(PERSON_WAITING_BEAT_MS * 2);
    expect(calls).toEqual([['n1', true]]);
  });

  it('asks nothing of an idle node, and stops asking a backend without the route', async () => {
    status = 404;
    const { rerender } = renderHook(({ value }) => usePersonWaitingBeacon(value), { initialProps: { value: { n1: node({ status: 'idle' }) } } });
    await vi.advanceTimersByTimeAsync(PERSON_WAITING_BEAT_MS);
    expect(calls).toEqual([]);
    rerender({ value: { n1: node() } });
    await vi.advanceTimersByTimeAsync(PERSON_WAITING_BEAT_MS * 3);
    expect(calls).toEqual([['n1', true]]);
  });
});
