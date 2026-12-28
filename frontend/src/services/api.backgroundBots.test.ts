import { afterEach, describe, expect, it, vi } from 'vitest';
import { BOTS_CHANGED_EVENT } from 'michi-shared';
import { subscribeBackground } from './api';
import { subscribeBotsChanged } from '../state/bots/botsChangedFeed';

function sseResponse(frames: string[]) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      controller.close();
    },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

const frame = (data: unknown) => `event: ${BOTS_CHANGED_EVENT}\ndata: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`;

describe('background SSE: bots_changed', () => {
  afterEach(() => vi.unstubAllGlobals());

  it("hands this backend's Bot invalidations to the Bot stores, once the feed has opened, and skips malformed ones", async () => {
    const work = { change: 'work', botId: 'builder', workspaceId: 'w1', at: 1 };
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => sseResponse([
      frame('not json'),
      frame({ change: 'nope', botId: 'builder', workspaceId: 'w1' }),
      frame(work),
    ])));
    const changed = vi.fn();
    const reopened = vi.fn();
    const off = subscribeBotsChanged({ changed, reopened });
    const done = vi.fn();
    const stop = subscribeBackground(() => ({}), { onDisconnect: done });
    try {
      await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1));
      expect(reopened).toHaveBeenCalledTimes(1);
      expect(changed).toHaveBeenCalledTimes(1);
      expect(changed).toHaveBeenCalledWith(work, 'local');
    } finally {
      stop();
      off();
    }
  });

  it("hands on another machine's as well, saying whose they are and with its ids as this window names them", async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => sseResponse([frame({ change: 'bot', botId: 'b', workspaceId: 'w', at: 1 })])));
    const changed = vi.fn();
    const reopened = vi.fn();
    const off = subscribeBotsChanged({ changed, reopened });
    const done = vi.fn();
    const stop = subscribeBackground(() => ({}), { onDisconnect: done }, 'devdesktop');
    try {
      await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1));
      expect(changed.mock.calls).toEqual([[{ change: 'bot', botId: 'remote:devdesktop:b', workspaceId: 'remote:devdesktop:w', at: 1 }, 'devdesktop']]);
      expect(reopened.mock.calls).toEqual([['devdesktop']]);
    } finally {
      stop();
      off();
    }
  });
});
