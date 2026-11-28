import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_STREAM_EVENTS, encodeChatStreamEvent, encodeRunningWorkFrame } from 'michi-shared';
import { subscribeBackground } from './api';
import { resetRunningWorkStore, runningWorkEntries, serverRunningWorkNodeIds } from '../state/runningWorkStore';

function sseResponse(frames: string[], hold?: Promise<void>) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    async start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      await hold;
      controller.close();
    },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

const entry = { nodeId: 'n1', workspaceId: 'ws-1', subagents: 1, workflows: 0 };
const chunk = encodeChatStreamEvent({ event: CHAT_STREAM_EVENTS.chunk, data: { chatId: 'n1', nodeId: 'n1', turnId: 't1', seq: 1, text: 'hi' } });

describe('running-work frames on the background feed', () => {
  beforeEach(() => resetRunningWorkStore());
  afterEach(() => {
    vi.unstubAllGlobals();
    resetRunningWorkStore();
  });

  it('reach the running-work store without disturbing the chat frames after them, and outlast the feed', async () => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sseResponse([
      encodeRunningWorkFrame({ protocol: 'v1', epoch: 'e1', seq: 0, type: 'snapshot', entries: [entry] }),
      chunk,
      encodeRunningWorkFrame({ protocol: 'v1', epoch: 'e1', seq: 1, type: 'upsert', entry: { ...entry, nodeId: 'n2' } }),
    ], hold)));
    const onChunk = vi.fn();
    const onDisconnect = vi.fn();
    subscribeBackground(() => ({ onChunk }), { onDisconnect });
    await vi.waitFor(() => expect(onChunk).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect([...(serverRunningWorkNodeIds() ?? [])].sort()).toEqual(['n1', 'n2']));
    release();
    await vi.waitFor(() => expect(onDisconnect).toHaveBeenCalledTimes(1));
    expect(runningWorkEntries('local')?.map((item) => item.nodeId), 'the last word while the feed reconnects').toEqual(['n1', 'n2']);
  });

  it('a feed whose first frame is something else keeps no list (an older backend)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sseResponse([chunk])));
    const onDisconnect = vi.fn();
    subscribeBackground(() => ({}), { onDisconnect });
    await vi.waitFor(() => expect(onDisconnect).toHaveBeenCalledTimes(1));
    expect(serverRunningWorkNodeIds()).toBeNull();
  });

  it('keeps a remote connection\'s list with renderer-scoped ids', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sseResponse([
      encodeRunningWorkFrame({ protocol: 'v1', epoch: 'e1', seq: 0, type: 'snapshot', entries: [entry] }),
    ])));
    const onDisconnect = vi.fn();
    subscribeBackground(() => ({}), { onDisconnect }, 'conn-r');
    await vi.waitFor(() => expect(onDisconnect).toHaveBeenCalledTimes(1));
    expect([...(serverRunningWorkNodeIds() ?? [])]).toEqual(['remote:conn-r:n1']);
  });

  it('an attempt that is refused or fails leaves no list, rather than the last one', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(sseResponse([encodeRunningWorkFrame({ protocol: 'v1', epoch: 'e1', seq: 0, type: 'snapshot', entries: [entry] })]))
      .mockResolvedValueOnce(new Response('{"error":"unauthorized"}', { status: 401 }))
      .mockResolvedValueOnce(sseResponse([encodeRunningWorkFrame({ protocol: 'v1', epoch: 'e1', seq: 0, type: 'snapshot', entries: [entry] })]))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchMock);
    for (const expected of [['n1'], null, ['n1'], null]) {
      const onDisconnect = vi.fn();
      subscribeBackground(() => ({}), { onDisconnect });
      await vi.waitFor(() => expect(onDisconnect).toHaveBeenCalledTimes(1));
      expect(serverRunningWorkNodeIds() && [...serverRunningWorkNodeIds()!]).toEqual(expected);
    }
  });
});
