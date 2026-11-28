import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunSummaryV1 } from 'michi-shared';
import * as streamTransport from './streamTransport';
import { isRunsFeedUnsupported, subscribeRuns, type RunsFeedHandlers } from './runs';
import { SseHttpError } from './sseParser';

function summary(patch: Partial<RunSummaryV1> = {}): RunSummaryV1 {
  return {
    version: 1, id: 'run_1', workspaceId: 'ws', executor: 'headless', skin: 'task', parentRunId: null, rootRunId: 'run_1', nodeId: null,
    caller: { nodeId: 'n1', turnId: null, messageId: null, toolCallId: null }, title: 'Check the fixtures', runtime: 'codex',
    status: 'running', waitingReason: null, activeAttemptId: null, revision: 1, latestEventSeq: -1,
    createdAt: 1, startedAt: 1, updatedAt: 1, endedAt: null, ...patch,
  };
}

function sse(raw: string, init: ResponseInit = { status: 200 }): Response {
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(raw));
      controller.close();
    },
  }), { headers: { 'Content-Type': 'text/event-stream' }, ...init });
}

const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`;

function handlers() {
  return {
    onSnapshot: vi.fn<(runs: RunSummaryV1[]) => void>(), onSummary: vi.fn<(run: RunSummaryV1) => void>(), onRemoved: vi.fn<(id: string) => void>(),
    onMalformed: vi.fn<(error: Error, rawData: string) => void>(), onOpen: vi.fn<() => void>(), onDisconnect: vi.fn<(error?: Error) => void>(),
  } satisfies RunsFeedHandlers;
}

afterEach(() => { vi.restoreAllMocks(); });

describe('subscribeRuns', () => {
  it('hands the snapshot, summaries and removals to their handlers; malformed frames are reported and skipped', async () => {
    const stream = vi.spyOn(streamTransport, 'fetchStream').mockResolvedValueOnce(sse([
      frame('snapshot', { runs: [summary(), { ...summary({ id: 'run_bad' }), status: 'exploded' }] }),
      frame('heartbeat', {}),
      frame('summary', '{not json'),
      frame('summary', summary({ id: 'run_2', parentRunId: 'run_1', rootRunId: 'run_1', revision: 2 })),
      frame('summary', { ...summary(), endedAt: 5 }),
      frame('removed', { id: 'run_1' }),
      frame('removed', {}),
      // A frame a later backend adds: not this client's to apply.
      frame('summary_patch', { id: 'run_2' }),
    ].join('')));
    const feed = handlers();
    subscribeRuns('ws', feed);
    await vi.waitFor(() => expect(feed.onDisconnect).toHaveBeenCalledTimes(1));
    expect(String(stream.mock.calls[0][0])).toMatch(/\/runs\/subscribe\?workspaceId=ws$/);
    expect(feed.onOpen).toHaveBeenCalledTimes(1);
    // The snapshot keeps the run that parses.
    expect(feed.onSnapshot.mock.calls.map(([runs]) => runs.map((run) => run.id))).toEqual([['run_1']]);
    expect(feed.onSummary.mock.calls.map(([run]) => run.id)).toEqual(['run_2']);
    expect(feed.onRemoved.mock.calls).toEqual([['run_1']]);
    // The bad snapshot entry, the unparsable JSON, a summary ending while it runs, a removal without an id.
    expect(feed.onMalformed).toHaveBeenCalledTimes(4);
    // The backend ended the stream: a disconnect without an error.
    expect(feed.onDisconnect).toHaveBeenCalledWith(undefined);
  });

  it("tells the workspace scope's 404 from a backend without the feed", async () => {
    vi.spyOn(streamTransport, 'fetchStream')
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'not_found' }), { status: 404 }))
      .mockResolvedValueOnce(new Response('Cannot GET /api/runs/subscribe', { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 }));
    const errors: Array<Error | undefined> = [];
    for (let index = 0; index < 3; index += 1) {
      await new Promise<void>((resolve) => {
        subscribeRuns('ws', { ...handlers(), onDisconnect: (error) => { errors.push(error); resolve(); } });
      });
    }
    expect(errors.map((error) => [error instanceof SseHttpError && error.status, error instanceof SseHttpError && error.code])).toEqual([
      [404, 'not_found'], [404, undefined], [403, undefined],
    ]);
    expect(errors.map(isRunsFeedUnsupported)).toEqual([false, true, false]);
    // An older multiplexing gateway refuses the path outright.
    expect(isRunsFeedUnsupported(new Error('Unsupported stream request'))).toBe(true);
    expect(isRunsFeedUnsupported(new Error('Stream connection closed'))).toBe(false);
    expect(isRunsFeedUnsupported(undefined)).toBe(false);
  });

  it('unsubscribing aborts only its GET and reports nothing after', async () => {
    let signal: AbortSignal | undefined;
    const stream = vi.spyOn(streamTransport, 'fetchStream').mockImplementationOnce(async (_url, init) => {
      signal = init?.signal ?? undefined;
      return sse(frame('snapshot', { runs: [summary()] }));
    });
    const feed = handlers();
    const unsubscribe = subscribeRuns('ws', feed);
    unsubscribe();
    await vi.waitFor(() => expect(signal?.aborted).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stream).toHaveBeenCalledTimes(1);
    expect(feed.onSnapshot).not.toHaveBeenCalled();
    expect(feed.onDisconnect).not.toHaveBeenCalled();
  });
});
