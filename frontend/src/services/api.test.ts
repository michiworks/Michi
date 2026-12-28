import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHAT_STREAM_EVENTS, encodeChatStreamEvent } from 'michi-shared';
import { ensureSession, streamMessage } from './api';

describe('ensureSession', () => {
  it('preserves an explicit cleared reasoning value on the wire', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      chatId: 'n1', currentModeId: null, resumeStrategy: 'fresh',
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await ensureSession({ nodeId: 'n1', reasoning: null });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toMatchObject({ reasoning: null });
  });

  it('sends the pinned manifest with the artifact count, and no count for a workspace without artifacts', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify({
      chatId: 'n1', currentModeId: null, resumeStrategy: 'fresh',
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const contextManifest = [{ name: 'spec', filePath: '.contexts/spec.md' }];
    await ensureSession({ nodeId: 'n1', contextManifest, artifactCount: 120 });
    await ensureSession({ nodeId: 'n1', artifactCount: 0 });
    const [withArtifacts, without] = fetchMock.mock.calls.map((call) => JSON.parse(String(call[1].body)));
    expect(withArtifacts).toMatchObject({ contextManifest, artifactCount: 120 });
    expect('artifactCount' in without).toBe(false);
    expect('contextManifest' in without).toBe(false);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ['RUNTIME_SESSIONS_BUSY', 'codex', 'claude', 'Codex'],
    ['RUNTIME_SESSIONS_BUSY', 'claude', 'codex', 'Claude'],
    ['RUNTIME_SESSIONS_BUSY', 'kiro', undefined, 'Kiro'],
    ['RUNTIME_SESSIONS_BUSY', 'crew', undefined, 'Kiro Crew'],
    ['RUNTIME_SESSIONS_BUSY', undefined, 'antigravity', 'Antigravity'],
    ['CLAUDE_SESSIONS_BUSY', undefined, 'codex', 'Codex'],
    ['CLAUDE_SESSIONS_BUSY', undefined, undefined, 'Agent'],
  ] as const)('labels capacity errors using the runtime: %s %s %s', async (code, runtimeId, requestedRuntime, label) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ code, runtimeId, error: 'concurrency limit reached' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      }),
    ));

    await expect(ensureSession({ nodeId: 'n1', runtimeId: requestedRuntime })).rejects.toThrow(
      `${label} session capacity is full. Wait for an idle session to be released, then retry.`,
    );
  });

  describe('while the previous turn still holds the session', () => {
    const busy = () => new Response(JSON.stringify({ code: 'turn_active', error: 'Cannot replace an active turn' }), {
      status: 409, headers: { 'Content-Type': 'application/json' },
    });
    const ensured = () => new Response(JSON.stringify({ chatId: 'n1', currentModeId: null, resumeStrategy: 'live' }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
    afterEach(() => { vi.useRealTimers(); });

    it('silently retries the same request until the session is free', async () => {
      vi.useFakeTimers();
      const fetchMock = vi.fn().mockResolvedValueOnce(busy()).mockResolvedValueOnce(busy()).mockResolvedValueOnce(ensured());
      vi.stubGlobal('fetch', fetchMock);
      const result = ensureSession({ nodeId: 'n1', workspaceId: 'ws-1', modelId: 'model-a' });
      await vi.advanceTimersByTimeAsync(149);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(300);
      await expect(result).resolves.toMatchObject({ chatId: 'n1', resumeStrategy: 'live' });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      const [first, ...retries] = fetchMock.mock.calls;
      for (const retry of retries) {
        expect(retry[0]).toBe(first[0]);
        expect(retry[1].body).toBe(first[1].body);
      }
    });

    it('gives up after about ten seconds with the server error', async () => {
      vi.useFakeTimers();
      const fetchMock = vi.fn().mockImplementation(async () => busy());
      vi.stubGlobal('fetch', fetchMock);
      const result = ensureSession({ nodeId: 'n1' });
      const settled = expect(result).rejects.toMatchObject({ message: 'Cannot replace an active turn', code: 'turn_active' });
      await vi.advanceTimersByTimeAsync(10_000);
      await settled;
      // 150, 300, 600, 1200, 2400 and 4800 ms waits; a further 9600 ms wait would pass the bound.
      expect(fetchMock).toHaveBeenCalledTimes(7);
    });

    it('stops retrying when the caller aborts', async () => {
      vi.useFakeTimers();
      const fetchMock = vi.fn().mockImplementation(async () => busy());
      vi.stubGlobal('fetch', fetchMock);
      const controller = new AbortController();
      const result = ensureSession({ nodeId: 'n1', signal: controller.signal });
      const settled = expect(result).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(100);
      controller.abort();
      await settled;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('does not retry other conflicts', async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 'BRANCH_ANCHOR_UNAVAILABLE', error: 'anchor gone' }), { status: 409 }));
      vi.stubGlobal('fetch', fetchMock);
      await expect(ensureSession({ nodeId: 'n1' })).rejects.toMatchObject({ message: 'anchor gone', code: 'BRANCH_ANCHOR_UNAVAILABLE' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('while the remote machine reconnects', () => {
    const gateway = (code: string, error = 'Reconnecting to remote Michi…') => new Response(JSON.stringify({ code, error }), {
      status: 502, headers: { 'Content-Type': 'application/json' },
    });
    const ensured = () => new Response(JSON.stringify({ chatId: 'n1', currentModeId: null, resumeStrategy: 'live' }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
    afterEach(() => { vi.useRealTimers(); });

    it.each(['tunnel_reconnecting', 'remote_starting'])('repeats the same request after a %s gateway answer', async (code) => {
      vi.useFakeTimers();
      const fetchMock = vi.fn().mockResolvedValueOnce(gateway(code)).mockResolvedValueOnce(gateway(code)).mockResolvedValueOnce(ensured());
      vi.stubGlobal('fetch', fetchMock);
      const result = ensureSession({ nodeId: 'n1', workspaceId: 'ws-1' });
      await vi.advanceTimersByTimeAsync(499);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(result).resolves.toMatchObject({ chatId: 'n1', resumeStrategy: 'live' });
      const [first, ...retries] = fetchMock.mock.calls;
      for (const retry of retries) {
        expect(retry[0]).toBe(first[0]);
        expect(retry[1].body).toBe(first[1].body);
      }
    });

    it('gives up after about thirty seconds with the gateway error', async () => {
      vi.useFakeTimers();
      const fetchMock = vi.fn().mockImplementation(async () => gateway('tunnel_reconnecting'));
      vi.stubGlobal('fetch', fetchMock);
      const result = ensureSession({ nodeId: 'n1' });
      const settled = expect(result).rejects.toMatchObject({ message: 'Reconnecting to remote Michi…', code: 'tunnel_reconnecting' });
      await vi.advanceTimersByTimeAsync(30_000);
      await settled;
      // 500, 1000, 2000, then 4000 ms waits up to 27.5 s; a further 4000 ms wait would pass the bound.
      expect(fetchMock).toHaveBeenCalledTimes(10);
    });

    it('does not repeat other gateway failures', async () => {
      const fetchMock = vi.fn().mockResolvedValue(gateway('ssh_auth', 'Permission denied (publickey)'));
      vi.stubGlobal('fetch', fetchMock);
      await expect(ensureSession({ nodeId: 'n1' })).rejects.toMatchObject({ code: 'ssh_auth' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  it('carries the durable graph prerequisite in the same request as session creation', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      chatId: 'chat-1', currentModeId: null, resumeStrategy: 'fresh',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const graphPrerequisite = {
      workspace: { id: 'ws-1', name: 'Workspace', createdAt: 1 },
      node: { id: 'n1', treeId: null, parentNodeId: null, kind: 'chat', createdAt: 1 },
      edges: [],
    };
    await ensureSession({ nodeId: 'n1', workspaceId: 'ws-1', graphPrerequisite });
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(init.body)).graphPrerequisite).toEqual(graphPrerequisite);
  });
});

// ── streamMessage terminal-state safety net ──
// A streamed assistant node leaves `status: 'streaming'` ONLY when a terminal
// `done`/`error` event is dispatched. If the SSE connection ends (or silently
// stalls) without one, the node must still be finalized — otherwise it stays
// pinned in "streaming" forever (frozen, no spinner, can't stop). These tests
// lock that safety net.

describe('streamMessage terminal-state safety net', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('writes captured file provenance into the durable POST envelope', async () => {
    const userMetadata = {quotedText:'selected passage',quoteSource:{type:'artifact' as const,filePath:'/doc.txt',snapshot:{
      hashKind:'sha256-text-utf8' as const,contentHash:'a'.repeat(64),backendConnectionId:'local',projectId:'p1',treeId:'t1',resolvedFilePath:'/doc.txt',
    }}};
    const fetchMock = vi.fn().mockResolvedValue(new Response(encodeChatStreamEvent({event:'done',data:{stopReason:'end_turn'}}),{
      status:200,headers:{'Content-Type':'text/event-stream'},
    }));
    vi.stubGlobal('fetch',fetchMock);
    const onDone = vi.fn();
    const stop = streamMessage('provenance-node','review this',{onDone},{turnId:'provenance-turn',userMetadata});
    try {
      await vi.waitFor(() => expect(onDone).toHaveBeenCalledOnce());
      expect(JSON.parse(String(fetchMock.mock.calls[0][1].body)).userMetadata).toEqual(userMetadata);
    } finally {stop();}
  });

  it('finalizes via onError when the stream goes silent past the watchdog timeout', async () => {
    vi.useFakeTimers();
    // First fetch: the message POST stream that stays open with no further
    // bytes. The watchdog abort must reject the in-flight read (like real
    // fetch does), after which the foreground resume replay subscribe gets a
    // 410 (non-retryable) so onError must fire.
    const enc = new TextEncoder();
    let streamCtrl!: ReadableStreamDefaultController<Uint8Array>;
    const stalled = new ReadableStream<Uint8Array>({
      start(controller) {
        streamCtrl = controller;
        controller.enqueue(enc.encode(
          encodeChatStreamEvent({ event: CHAT_STREAM_EVENTS.chunk, data: { text: 'partial' } }),
        ));
        // stays open, no further bytes ever arrive
      },
    });
    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce((_url: string, init?: RequestInit) => {
        init?.signal?.addEventListener('abort', () => {
          streamCtrl.error(new DOMException('aborted', 'AbortError'));
        });
        return Promise.resolve(new Response(stalled, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }));
      })
      .mockResolvedValue(new Response(null, { status: 410 })));

    const onDone = vi.fn<(s?: string) => void>();
    const onError = vi.fn<(m: string) => void>();
    streamMessage('c1', 'hi', { onDone, onError });

    // 30s silence watchdog (3× the 10s backend heartbeat) must finalize the node.
    await vi.advanceTimersByTimeAsync(31_000);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
  });
});


it('keeps the full typed error and finishes replay after the foreground response disconnects', async () => {
  const enc = new TextEncoder();
  const response = (event: Parameters<typeof encodeChatStreamEvent>[0]) => new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(enc.encode(encodeChatStreamEvent(event))); controller.close(); } }), { headers: { 'Content-Type': 'text/event-stream' } });
  const fetchMock = vi.fn().mockResolvedValueOnce(response({ event: 'chunk', data: { text: 'partial', turnId: 'typed-replay', seq: 1 } }))
    .mockResolvedValueOnce(response({ event: 'error', data: { message: 'Persistence failed', code: 'turn_persistence_failed', recoverable: true, completedAt: 100, turnId: 'typed-replay', seq: 2 } }));
  vi.stubGlobal('fetch', fetchMock);
  const onErrorPayload = vi.fn();
  const onError = vi.fn();
  const stop = streamMessage('typed-node', 'hi', { onErrorPayload, onError });
  try {
    await vi.waitFor(() => expect(onErrorPayload).toHaveBeenCalledTimes(1));
    expect(onErrorPayload).toHaveBeenCalledWith(expect.objectContaining({ recoverable: true, completedAt: 100, code: 'turn_persistence_failed' }));
    expect(onError).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  } finally { stop(); vi.unstubAllGlobals(); }
});

it.each([409, 503])('keeps a %i refusal before the turn began without resending', async (status) => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'Message not started: the backend is restarting. Please try again.', code: 'turn_begin_failed' }), { status }));
  vi.stubGlobal('fetch', fetchMock);
  const onErrorPayload = vi.fn();
  streamMessage('refused-chat', 'hi', { onErrorPayload }, { turnId: 'refused-original' });
  try {
    await vi.waitFor(() => expect(onErrorPayload).toHaveBeenCalledOnce());
    expect(onErrorPayload).toHaveBeenCalledWith(expect.objectContaining({ code: 'turn_begin_failed', turnId: 'refused-original' }));
    expect(fetchMock).toHaveBeenCalledOnce();
  } finally { vi.unstubAllGlobals(); }
});

describe('a send whose response is lost', () => {
  const enc = new TextEncoder();
  const id = { turnId: 'lost-original', nodeId: 'lost-chat', assistantId: 'lost-answer' };
  const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const gone = () => json({ error: 'The live reply is no longer available.', code: 'turn_replay_unavailable' }, 410);
  const replayed = () => new Response(new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(enc.encode(encodeChatStreamEvent({ event: 'turn_start', data: { ...id, userText: 'hi', seq: 0 } })));
    controller.enqueue(enc.encode(encodeChatStreamEvent({ event: 'chunk', data: { ...id, text: 'The answer', seq: 1 } })));
    controller.enqueue(enc.encode(encodeChatStreamEvent({ event: 'done', data: { ...id, stopReason: 'end_turn', persisted: true, seq: 2 } })));
    controller.close();
  } }), { headers: { 'Content-Type': 'text/event-stream' } });
  /** The backend as this window reaches it: the POST answered by `post`, the turn's replay and saved row by the others. */
  const backend = (post: () => Promise<Response>, stream: () => Promise<Response>, saved = async () => json({ error: 'not_found' }, 404)) =>
    vi.fn((url: string) => String(url).endsWith('/message') ? post() : String(url).includes('/stream?') ? stream() : saved());
  const lost = async (): Promise<Response> => { throw new TypeError('response lost after side effect'); };
  const send = (fetchMock: ReturnType<typeof backend>) => {
    vi.stubGlobal('fetch', fetchMock);
    const handlers = { onErrorPayload: vi.fn(), onAborted: vi.fn(), onChunk: vi.fn(), onDone: vi.fn(), onRetryStart: vi.fn(), onRetryEnd: vi.fn(), onSavedTurn: vi.fn(() => true) };
    const stop = streamMessage('lost-chat', 'perform side effect', handlers, { turnId: 'lost-original' });
    return { handlers, stop, posts: () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/message')).length };
  };
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it.each<[string, () => Promise<Response>]>([
    ['the network drops it', lost],
    ['the connection changes', async () => { throw new DOMException('connection generation changed', 'AbortError'); }],
    // The desktop proxy answers 502 when the remote's reply is lost; the write may have reached it.
    ['a gateway answers 502', async () => json({ error: 'Remote backend unavailable: socket hang up', code: 'remote_starting' }, 502)],
    ['a gateway answers 504', async () => json({ error: 'timeout' }, 504)],
    ['a repeated request finds the turn began', async () => json({ error: 'This message was already sent.', code: 'turn_already_began' }, 409)],
  ])('follows the turn it began when %s, without an error or a second send', async (_name, post) => {
    const fetchMock = backend(post, async () => replayed());
    const { handlers, stop, posts } = send(fetchMock);
    try {
      await vi.waitFor(() => expect(handlers.onDone).toHaveBeenCalledOnce());
      expect(handlers.onChunk.mock.calls.map(([text]) => text)).toEqual(['The answer']);
      expect(handlers.onErrorPayload).not.toHaveBeenCalled();
      expect(handlers.onRetryStart).toHaveBeenCalledOnce();
      expect(handlers.onRetryEnd).toHaveBeenCalledOnce();
      expect(String(fetchMock.mock.calls[1][0])).toContain('/chats/lost-chat/stream?fromSeq=0&fromTurnId=lost-original');
      expect(posts()).toBe(1);
    } finally { stop(); }
  });

  it('waits for a backend that cannot be reached yet, then follows the turn', async () => {
    vi.useFakeTimers();
    let reachable = false;
    const { handlers, stop, posts } = send(backend(lost, async () => { if (!reachable) return lost(); return replayed(); }));
    try {
      await vi.advanceTimersByTimeAsync(20_000);
      expect(handlers.onErrorPayload).not.toHaveBeenCalled();
      expect(handlers.onDone).not.toHaveBeenCalled();
      reachable = true;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(handlers.onDone).toHaveBeenCalledOnce();
      expect(posts()).toBe(1);
    } finally { stop(); }
  });

  it('takes the saved result of a turn whose replay is gone', async () => {
    const saved = { ...id, status: 'completed', stopReason: 'end_turn', completedAt: 20, lastSeq: 4, message: { id: 'lost-answer', role: 'assistant' } };
    const { handlers, stop } = send(backend(lost, async () => gone(), async () => json(saved, 200)));
    try {
      await vi.waitFor(() => expect(handlers.onSavedTurn).toHaveBeenCalledOnce());
      expect(handlers.onErrorPayload).not.toHaveBeenCalled();
    } finally { stop(); }
  });

  it.each<[string, () => Promise<Response>, string]>([
    ['the network', lost, 'response lost after side effect'],
    ['a gateway', async () => json({ error: 'Remote backend unavailable: socket hang up', code: 'remote_starting' }, 502), 'Remote backend unavailable: socket hang up'],
  ])('keeps the outcome unknown when the backend knows no such turn (%s), and never resends', async (_name, post, message) => {
    const { handlers, stop, posts } = send(backend(post, async () => gone()));
    try {
      await vi.waitFor(() => expect(handlers.onErrorPayload).toHaveBeenCalledOnce());
      expect(handlers.onErrorPayload).toHaveBeenCalledWith({ message, code: 'turn_outcome_unknown', turnId: 'lost-original' });
      expect(handlers.onAborted).not.toHaveBeenCalled();
      expect(posts()).toBe(1);
    } finally { stop(); }
  });

  it('says a restart cut the turn short when one did', async () => {
    const { handlers, stop } = send(backend(lost, async () => json({ error: 'Michi restarted', code: 'backend_restarted' }, 410)));
    try {
      await vi.waitFor(() => expect(handlers.onErrorPayload).toHaveBeenCalledOnce());
      expect(handlers.onErrorPayload).toHaveBeenCalledWith(expect.objectContaining({ code: 'backend_restarted' }));
    } finally { stop(); }
  });

  it('stays aborted when the user stops it, before or after the response is lost', async () => {
    const pending = send(backend(() => new Promise<Response>(() => {}), lost));
    pending.stop();
    expect(pending.handlers.onAborted).toHaveBeenCalledOnce();
    const looking = send(backend(lost, () => new Promise<Response>(() => {})));
    await vi.waitFor(() => expect(looking.handlers.onRetryStart).toHaveBeenCalledOnce());
    looking.stop();
    expect(looking.handlers.onAborted).toHaveBeenCalledOnce();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(pending.handlers.onErrorPayload).not.toHaveBeenCalled();
    expect(looking.handlers.onErrorPayload).not.toHaveBeenCalled();
  });
});

describe('foreground resume after the live replay is gone', () => {
  const enc = new TextEncoder();
  const partial = () => new Response(new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(enc.encode(encodeChatStreamEvent({ event: 'turn_start', data: { turnId: 'gone-turn', assistantId: 'saved-answer', nodeId: 'gone-node', userText: 'hi', seq: 0 } })));
    controller.enqueue(enc.encode(encodeChatStreamEvent({ event: 'chunk', data: { text: 'partial', turnId: 'gone-turn', assistantId: 'saved-answer', seq: 1 } })));
    controller.close();
  } }), { headers: { 'Content-Type': 'text/event-stream' } });
  const gone = (code: string) => new Response(JSON.stringify({ error: 'The live reply is no longer available.', code }), { status: 410, headers: { 'Content-Type': 'application/json' } });
  const saved = (status: string, completedAt: number | null = 20) => new Response(JSON.stringify({
    turnId: 'gone-turn', assistantId: 'saved-answer', status, stopReason: 'end_turn', completedAt, lastSeq: 4,
    message: { id: 'saved-answer', node_id: 'gone-node', role: 'assistant', content: 'Saved reply', seq: 1, created_at: 3 },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  afterEach(() => vi.unstubAllGlobals());

  it('hands a 410 turn_replay_unavailable to the saved-turn read and shows no error when the handler finishes it', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(partial()).mockResolvedValueOnce(gone('turn_replay_unavailable')).mockResolvedValueOnce(saved('completed'));
    vi.stubGlobal('fetch', fetchMock);
    const onSavedTurn = vi.fn(() => true);
    const onErrorPayload = vi.fn();
    const stop = streamMessage('gone-node', 'hi', { onSavedTurn, onErrorPayload }, { turnId: 'gone-turn' });
    try {
      await vi.waitFor(() => expect(onSavedTurn).toHaveBeenCalledOnce());
      expect(onSavedTurn).toHaveBeenCalledWith(expect.objectContaining({ turnId: 'gone-turn', status: 'completed', completedAt: 20, lastSeq: 4 }));
      expect(String(fetchMock.mock.calls[1][0])).toContain('/chats/gone-node/stream?fromSeq=2&fromTurnId=gone-turn');
      expect(String(fetchMock.mock.calls[2][0])).toContain('/chats/gone-node/turns/gone-turn');
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(onErrorPayload).not.toHaveBeenCalled();
    } finally { stop(); }
  });

  it.each([
    ['turn_replay_unavailable', () => saved('active', null), true],
    ['backend_restarted', () => saved('error'), true],
    ['turn_replay_unavailable', () => new Response(JSON.stringify({ error: 'not_found' }), { status: 404 }), false],
  ])('keeps the %s error when the saved turn is not finished', async (code, savedResponse, readable) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(partial()).mockResolvedValueOnce(gone(code)).mockResolvedValueOnce(savedResponse()));
    const onSavedTurn = vi.fn(() => false);
    const onErrorPayload = vi.fn();
    const stop = streamMessage('gone-node', 'hi', { onSavedTurn, onErrorPayload }, { turnId: 'gone-turn' });
    try {
      await vi.waitFor(() => expect(onErrorPayload).toHaveBeenCalledOnce());
      expect(onErrorPayload).toHaveBeenCalledWith(expect.objectContaining({ code, turnId: 'gone-turn' }));
      expect(onSavedTurn).toHaveBeenCalledTimes(readable ? 1 : 0);
    } finally { stop(); }
  });

  it('gives up on a saved-turn read that does not answer and keeps the error', async () => {
    vi.useFakeTimers();
    const hung = (_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(partial()).mockResolvedValueOnce(gone('turn_replay_unavailable')).mockImplementationOnce(hung));
    const onSavedTurn = vi.fn(() => true);
    const onErrorPayload = vi.fn();
    const stop = streamMessage('gone-node', 'hi', { onSavedTurn, onErrorPayload }, { turnId: 'gone-turn' });
    try {
      await vi.advanceTimersByTimeAsync(9_000);
      expect(onErrorPayload).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_500);
      expect(onErrorPayload).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'turn_replay_unavailable' }));
      expect(onSavedTurn).not.toHaveBeenCalled();
    } finally { stop(); vi.useRealTimers(); }
  });

  it('ends a reattach refused because the background feed owns it as an unknown outcome, which Retry inspects', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(partial()).mockResolvedValueOnce(gone('turn_background_owned'));
    vi.stubGlobal('fetch', fetchMock);
    const onErrorPayload = vi.fn();
    const stop = streamMessage('gone-node', 'hi', { onSavedTurn: vi.fn(() => true), onErrorPayload }, { turnId: 'gone-turn' });
    try {
      await vi.waitFor(() => expect(onErrorPayload).toHaveBeenCalledOnce());
      expect(onErrorPayload).toHaveBeenCalledWith(expect.objectContaining({ code: 'turn_outcome_unknown', turnId: 'gone-turn' }));
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally { stop(); }
  });

  it('does not read the saved turn for other replay failures', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(partial()).mockResolvedValueOnce(gone('turn_outcome_unknown'));
    vi.stubGlobal('fetch', fetchMock);
    const onSavedTurn = vi.fn(() => true);
    const onErrorPayload = vi.fn();
    const stop = streamMessage('gone-node', 'hi', { onSavedTurn, onErrorPayload }, { turnId: 'gone-turn' });
    try {
      await vi.waitFor(() => expect(onErrorPayload).toHaveBeenCalledOnce());
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(onSavedTurn).not.toHaveBeenCalled();
    } finally { stop(); }
  });
});
