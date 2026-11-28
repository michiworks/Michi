import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../services/api', () => ({
  __esModule: true,
  streamMessage: vi.fn(() => () => {}),
}));

import * as api from '../services/api';
import { CHAT_STREAM_EVENTS, dispatchChatStreamEvent, parseChatStreamEvent } from '../services/chatStreamEvents';
import { runChatStream } from './chatStreamRunner';
import { createBackgroundTurnBinding } from './observeChatStream';
import { reduceNodes } from './chatReducers';
import { assistantAnswerRawText } from './assistantBlocks';
import { mapMessageRow } from './chatHydration';
import type { ChatAction, ChatNodeState } from './chatTypes';
import { indexBackendProjects, setKnownBackendConnections } from '../config/backendConnections';
import { closeRemoteAuthentication, completeRemoteAuthentication, getPendingRemoteAuthentications, reportRemoteCredentialError } from './remoteAuthentication';
import { resetTurnPageReceiptInvalidationForTests } from '../lib/turnPageReceipt';
import { subscribePageChanges } from './pages/pageEvents';
vi.mock('../../../shared/src/remoteCredentials', () => ({ REMOTE_CREDENTIALS: {
  name: 'Example SSO', localAction: 'Refresh Example SSO on this computer', localCommand: ['example-login'],
  remoteCommand: ['example-login', '--remote'], remoteCookie: null,
  remoteCredentialError: /example-login|example sso.*expired/i, localCredentialError: null,
} }));

const mockStream = api.streamMessage as ReturnType<typeof vi.fn>;

it('carries file version provenance into the durable message request', () => {
  mockStream.mockClear();
  const quoteSource = { type: 'artifact' as const, filePath: '/doc.txt', snapshot: {
    hashKind: 'sha256-text-utf8' as const, contentHash: 'a'.repeat(64), backendConnectionId: 'local', projectId: 'p1', treeId: 't1', resolvedFilePath: '/doc.txt',
  } };
  runChatStream({ prompt: 'review', nodeId: 'n1', assistantId: 'a1', dispatch: vi.fn(),
    assistantTextBufs: {current:{}}, cancelFns: {current:{}}, userMetadata: {quotedText:'selected',quoteSource} });
  expect(mockStream.mock.calls[0][3].userMetadata).toEqual({quotedText:'selected',quoteSource});
});

it('clears an old remote sign-in incident only after a successful turn without credential errors', () => {
  setKnownBackendConnections([{ id: 'sso-remote', name: 'Remote', transport: 'ssh', sshHost: 'box', hasToken: true, createdAt: 1, updatedAt: 1 }]);
  indexBackendProjects([{ id: 'p1', backendConnectionId: 'sso-remote', chatIds: ['n1'] }]);
  const start = () => {
    mockStream.mockClear();
    runChatStream({ prompt: 'hi', nodeId: 'n1', assistantId: 'a1', dispatch: vi.fn(), assistantTextBufs: { current: {} }, cancelFns: { current: {} } });
    return mockStream.mock.calls[0][2];
  };
  try {
    // A turn's credential error asks from the notice corner, until a clean turn clears it.
    const asked = () => getPendingRemoteAuthentications().map((request) => request.key);
    reportRemoteCredentialError('n1', 'Run example-login --remote'); closeRemoteAuthentication();
    const failed = start();
    failed.onMcpServerError({ serverName: 'aws', error: 'Run example-login --remote' }); failed.onDone('end_turn');
    expect(asked()).toEqual(['runtime:sso-remote']);
    start().onDone('cancel');
    expect(asked()).toEqual(['runtime:sso-remote']);
    start().onDone('end_turn');
    expect(asked()).toEqual([]);
  } finally {
    closeRemoteAuthentication(); completeRemoteAuthentication('runtime:sso-remote');
    setKnownBackendConnections([]); indexBackendProjects([]); mockStream.mockClear();
  }
});

function makeNode(): ChatNodeState {
  return {
    nodeId: 'n1',
    kind: 'chat',
    chatId: 'n1',
    projectId: 'p1',
    parentNodeId: undefined,
    mergeSources: [],
    messages: [
      { id: 'a1', role: 'assistant', text: '', toolCalls: [], streaming: true },
    ],
    followUps: [],
    status: 'streaming',
  };
}

describe('chatStreamRunner — chunk/tool-call ordering', () => {
  it('publishes split page receipts before the turn ends and scopes reused tool IDs to their turn', () => {
    mockStream.mockClear();
    resetTurnPageReceiptInvalidationForTests();
    const changed = vi.fn();
    const dispatch = vi.fn();
    const stop = subscribePageChanges({ backendConnectionId: 'local', workspaceId: 'ws-page' }, changed);
    runChatStream({ prompt: 'edit', nodeId: 'n1', assistantId: 'a1', workspaceId: 'p1', dispatch,
      assistantTextBufs: { current: {} }, cancelFns: { current: {} } });
    const handlers = mockStream.mock.calls[0][2];
    const output = JSON.stringify({ michiPageWrite: {
      kind: 'michiPageWrite', resourceKind: 'page', resourceId: 'page-live', workspaceId: 'ws-page',
      appliedCount: 1, proposedCount: 0, revision: 2, viewVersion: 5, commitStatus: 'committed',
    } });
    try {
      handlers.onTurnStart({ turnId: 'turn-a', assistantId: 'a1' });
      handlers.onToolCall({ toolCallId: 'same-tool', title: 'edit_page', status: 'in_progress' });
      handlers.onToolCallUpdate({ toolCallId: 'same-tool', title: '', output });
      expect(changed).not.toHaveBeenCalled();
      handlers.onToolCallUpdate({ toolCallId: 'same-tool', title: '', status: 'completed' });
      expect(changed).toHaveBeenCalledTimes(1);
      expect(changed).toHaveBeenLastCalledWith({ backendConnectionId: 'local', workspaceId: 'ws-page', pageId: 'page-live', viewVersion: 5 });
      expect(dispatch.mock.calls.some(([action]) => action.type === 'done')).toBe(false);
      handlers.onToolCallUpdate({ toolCallId: 'same-tool', status: 'completed', output });
      expect(changed).toHaveBeenCalledTimes(1);
      handlers.onTurnStart({ turnId: 'turn-b', assistantId: 'a2' });
      handlers.onToolCallUpdate({ toolCallId: 'same-tool', title: 'edit_page', status: 'completed', output });
      expect(changed).toHaveBeenCalledTimes(2);
      handlers.onToolCallUpdate({ toolCallId: 'failed', title: 'edit_page', status: 'failed', output });
      handlers.onToolCallUpdate({ toolCallId: 'cancelled', title: 'edit_page', status: 'interrupted', output });
      expect(changed).toHaveBeenCalledTimes(2);
    } finally { stop(); }
  });

  it('retains backfilled tool input through dispatch, later output, replay and snapshot hydration', () => {
    mockStream.mockClear();
    let nodes: Record<string, ChatNodeState> = { n1: makeNode() };
    runChatStream({ prompt: 'write it', nodeId: 'n1', assistantId: 'a1',
      dispatch: (action) => { nodes = reduceNodes(nodes, action); },
      assistantTextBufs: { current: {} }, cancelFns: { current: {} },
    });
    const handlers = mockStream.mock.calls[0][2];
    const deliver = (name: string, data: Record<string, unknown>) => {
      const parsed = parseChatStreamEvent(name, JSON.stringify({ assistantId: 'a1', turnId: 'turn-input', ...data }));
      expect(parsed).not.toBeNull();
      dispatchChatStreamEvent(parsed!, handlers);
    };
    const inputJson = JSON.stringify({ file_path: '/tmp/app.ts', content: 'first line\nsecond line' });
    deliver('tool_call', { toolCallId: 'write-1', title: 'Write', status: 'in_progress', seq: 1 });
    const backfill = { toolCallId: 'write-1', title: 'Write', status: 'in_progress', inputJson, seq: 2 };
    deliver('tool_call_update', backfill);
    expect(nodes.n1.messages[0].toolCalls[0].inputJson).toBe(inputJson);
    deliver('tool_call_update', { toolCallId: 'write-1', title: '', status: 'completed', output: 'saved', seq: 3 });
    deliver('tool_call_update', backfill);
    deliver('done', { stopReason: 'end_turn', persisted: true, completedAt: 10, seq: 4 });

    const message = nodes.n1.messages[0];
    expect(message.toolCalls).toHaveLength(1);
    expect(message.toolCalls[0]).toMatchObject({ inputJson, output: 'saved', status: 'completed' });
    const hydrated = mapMessageRow({
      id: message.id, node_id: 'n1', role: 'assistant', content: '', seq: 1, created_at: 1,
      blocks: JSON.stringify(message.blocks), tool_calls: JSON.stringify(message.toolCalls),
    });
    expect(hydrated.toolCalls).toEqual(message.toolCalls);
    expect(hydrated.blocks).toEqual(message.blocks);
  });
  it('invalidates only a successfully completed native page write from the tool result', () => {
    resetTurnPageReceiptInvalidationForTests();
    const changed = vi.fn();
    const unsubscribe = subscribePageChanges({ backendConnectionId: 'local', workspaceId: 'p1', databaseId: 'db-1' }, changed);
    runChatStream({ prompt: 'hi', nodeId: 'n1', assistantId: 'a1', workspaceId: 'p1',
      dispatch: vi.fn(), assistantTextBufs: { current: {} }, cancelFns: { current: {} },
    });
    const handlers = mockStream.mock.calls.at(-1)?.[2];
    const output = JSON.stringify({ michiPageWrite: {
      kind: 'michiPageWrite', resourceKind: 'database', resourceId: 'db-1', title: 'Roadmap',
      appliedCount: 1, proposedCount: 0, affectedTargetIds: ['row-1'],
    } });
    handlers.onToolCallUpdate({ toolCallId: 'write-1', title: 'mcp__michi-tools__edit_database', status: 'failed', output });
    expect(changed).not.toHaveBeenCalled();
    handlers.onToolCallUpdate({ toolCallId: 'write-1', title: 'mcp__michi-tools__edit_database', status: 'completed', output });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed.mock.calls[0][0]).toEqual({
      backendConnectionId: 'local', workspaceId: 'p1', databaseId: 'db-1',
    });
    unsubscribe();
  });

  it("refreshes the page Crew's michi_call_tool wrote, named by the call's earlier input", () => {
    mockStream.mockClear();
    resetTurnPageReceiptInvalidationForTests();
    const changed = vi.fn();
    const unsubscribe = subscribePageChanges({ backendConnectionId: 'local', workspaceId: 'p1' }, changed);
    runChatStream({ prompt: 'edit', nodeId: 'n1', assistantId: 'a1', workspaceId: 'p1',
      dispatch: vi.fn(), assistantTextBufs: { current: {} }, cancelFns: { current: {} },
    });
    const handlers = mockStream.mock.calls[0][2];
    const output = JSON.stringify({ michiPageWrite: {
      kind: 'michiPageWrite', resourceKind: 'page', resourceId: 'page-crew', appliedCount: 1, proposedCount: 0,
    } });
    try {
      handlers.onToolCall({ toolCallId: 'crew-1', title: 'michi_call_tool', status: 'in_progress',
        inputJson: JSON.stringify({ tool: 'edit_page', arguments: { pageId: 'page-crew' } }) });
      handlers.onToolCallUpdate({ toolCallId: 'crew-1', title: '', status: 'completed', output });
      expect(changed).toHaveBeenCalledTimes(1);
      expect(changed.mock.calls[0][0]).toMatchObject({ backendConnectionId: 'local', workspaceId: 'p1', pageId: 'page-crew' });
    } finally { unsubscribe(); }
  });

  it('adds accepted steering as one user message while keeping the current reply streaming', () => {
    mockStream.mockClear();
    let nodes: Record<string, ChatNodeState> = { n1: makeNode() };
    runChatStream({ prompt: 'hi', nodeId: 'n1', assistantId: 'a1',
      dispatch: (action) => { nodes = reduceNodes(nodes, action); },
      assistantTextBufs: { current: {} }, cancelFns: { current: {} },
    });
    const handlers = mockStream.mock.calls[0][2];
    const event = { event: 'steer_accepted' as const, data: { text: 'Focus on tests', messageId: 's1', assistantId: 'a1', turnId: 't1', seq: 2 } };
    dispatchChatStreamEvent(event, handlers);
    dispatchChatStreamEvent(event, handlers);
    expect(nodes.n1.messages).toHaveLength(2);
    expect(nodes.n1.messages[0]).toMatchObject({ id: 's1', role: 'user', text: 'Focus on tests', steered: true });
    expect(nodes.n1.messages[1].streaming).toBe(true);
    expect(nodes.n1.lastAppliedSeq).toBe(2);
  });
  it('restores literal input and mentions when another window wins a send race', () => {
    let nodes: Record<string, ChatNodeState> = { n1: makeNode() };
    const rejectedDraft = { value: 'ask Guide', mentions: [{ kind: 'context' as const, refId: 'guide', label: 'Guide', start: 4, end: 9 }], quotedText: 'quoted passage' };
    runChatStream({ prompt: 'ask @Guide', nodeId: 'n1', assistantId: 'a1', rejectedDraft,
      dispatch: (action) => { nodes = reduceNodes(nodes, action); },
      assistantTextBufs: { current: {} }, cancelFns: { current: {} },
    });
    const handlers = mockStream.mock.calls[0][2];
    handlers.onError('A task is already running', undefined, undefined, 'turn_active');
    expect(nodes.n1.composerDraft).toEqual(rejectedDraft);
    expect(nodes.n1.error).toBe('A task is already running');
  });
  it('keeps newly typed text and adjusts mention positions when restoring rejected input', () => {
    let nodes: Record<string, ChatNodeState> = { n1: { ...makeNode(), composerDraft: {
      value: 'new Guide', mentions: [{ kind: 'context', refId: 'guide', label: 'Guide', start: 4, end: 9 }],
    } } };
    const onRejected = vi.fn();
    runChatStream({ prompt: 'old text', nodeId: 'n1', assistantId: 'a1', rejectedDraft: { value: 'old text', mentions: [] }, onRejected,
      dispatch: (action) => { nodes = reduceNodes(nodes, action); },
      assistantTextBufs: { current: {} }, cancelFns: { current: {} },
    });
    mockStream.mock.calls[0][2].onError('A task is already running', undefined, undefined, 'turn_active');
    expect(nodes.n1.composerDraft).toMatchObject({ value: 'old text\n\nnew Guide', mentions: [{ start: 14, end: 19 }] });
    expect(onRejected).toHaveBeenCalledOnce();
  });
  it('projects a model steering report through the foreground stream without appending it to the answer', () => {
    mockStream.mockClear();
    let nodes: Record<string, ChatNodeState> = { n1: makeNode() };
    runChatStream({ prompt: 'hi', nodeId: 'n1', assistantId: 'a1',
      dispatch: (action) => { nodes = reduceNodes(nodes, action); },
      assistantTextBufs: { current: {} }, cancelFns: { current: {} },
    });
    const reports = [{ messageId: 'steer-c3999cf6ce9f462cb72019fcc3fb5368', text: 'Used cobalt.', complete: true }];
    const handlers = mockStream.mock.calls[0][2];
    dispatchChatStreamEvent({ event: 'steering_report', data: { reports } }, handlers);
    expect(nodes.n1.messages[0].steeringReports).toEqual(reports);
    expect(assistantAnswerRawText(nodes.n1.messages[0])).toBe('');
  });
  it('projects recovery status from the existing retry events and clears it on failure', () => {
    mockStream.mockClear();
    let nodes: Record<string, ChatNodeState> = { n1: makeNode() };
    runChatStream({ prompt: 'hi', nodeId: 'n1', assistantId: 'a1',
      dispatch: (action) => { nodes = reduceNodes(nodes, action); },
      assistantTextBufs: { current: {} }, cancelFns: { current: {} },
    });
    const handlers = mockStream.mock.calls[0][2];
    dispatchChatStreamEvent({ event: 'retry_start', data: { detail: 'Restoring original Kiro session' } }, handlers);
    expect((nodes.n1 as any).runtimeActivity).toBe('Restoring original Kiro session');
    dispatchChatStreamEvent({ event: 'retry_end', data: {} }, handlers);
    expect((nodes.n1 as any).runtimeActivity).toBeUndefined();
    dispatchChatStreamEvent({ event: 'retry_start', data: { detail: 'Restoring original Kiro session' } }, handlers);
    handlers.onError('Original session retained. Retry later.');
    expect(nodes.n1.status).toBe('error');
    expect((nodes.n1 as any).runtimeActivity).toBeUndefined();
  });
  it('does not let an old connection status overwrite the current assistant turn', () => {
    const current = { ...makeNode(), runtimeActivity: 'Restoring original Kiro session' };
    const nodes = { n1: current };
    expect(reduceNodes(nodes, { type: 'runtime-activity', nodeId: 'n1', assistantId: 'old-turn' })).toBe(nodes);
    expect(reduceNodes(nodes, { type: 'runtime-activity', nodeId: 'n1', assistantId: 'old-turn', detail: 'Waiting' })).toBe(nodes);
  });
  it('shows post-cancel cleanup without locking the composer or ending the turn twice', () => {
    let nodes = { n1: makeNode() };
    const onTurnEnd = vi.fn();
    runChatStream({ prompt: 'hi', nodeId: 'n1', assistantId: 'a1',
      dispatch: (action) => { nodes = reduceNodes(nodes, action) as typeof nodes; },
      assistantTextBufs: { current: {} }, cancelFns: { current: {} }, onTurnEnd,
    });
    const handlers = mockStream.mock.calls[0][2];
    handlers.onAborted();
    handlers.onCancelRecovery({ state: 'pending', detail: 'Waiting for cancellation to finish' });
    expect(nodes.n1.status).toBe('idle');
    expect(nodes.n1.runtimeActivity).toBe('Waiting for cancellation to finish');
    handlers.onCancelRecovery({ state: 'error', detail: 'Pi cleanup timed out. Original history retained.' });
    expect(nodes.n1.status).toBe('error');
    expect(nodes.n1.error).toBe('Pi cleanup timed out. Original history retained.');
    expect(nodes.n1.runtimeActivity).toBeUndefined();
    expect(onTurnEnd).toHaveBeenCalledExactlyOnceWith('cancel', 'n1');
  });
  it('clears cancellation activity on settlement and fences a replaced assistant', () => {
    let nodes = { n1: { ...makeNode(), status: 'idle' as const } };
    const pending = { type: 'cancel-recovery', nodeId: 'n1', assistantId: 'a1', state: 'pending', detail: 'Waiting' } as const;
    let result = reduceNodes(nodes, pending);
    result = reduceNodes(result, { ...pending, state: 'settled' });
    expect(result.n1.runtimeActivity).toBeUndefined();
    nodes = { n1: { ...nodes.n1, messages: [{ id: 'new-a', role: 'assistant', text: '', toolCalls: [] }] } };
    for (const state of ['pending', 'settled', 'error'] as const) {
      expect(reduceNodes(nodes, { ...pending, state })).toBe(nodes);
      const streaming = { n1: makeNode() };
      expect(reduceNodes(streaming, { ...pending, state })).toBe(streaming);
    }
  });
  beforeEach(() => {
    mockStream.mockClear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('flushes pending chunks before tool-call dispatch so textOffset includes buffered text', () => {
    const dispatched: ChatAction[] = [];
    const bufs = { current: {} as Record<string, string> };
    const cancels = { current: {} as Record<string, () => void> };

    runChatStream({
      prompt: 'hi',
      nodeId: 'n1',
      assistantId: 'a1',
      dispatch: (a) => dispatched.push(a),
      assistantTextBufs: bufs,
      cancelFns: cancels,
    });

    const handlers = mockStream.mock.calls[0][2];

    // Simulate kiro emitting two chunks then a tool_call before RAF flush.
    handlers.onChunk('elsewh');
    handlers.onChunk('ere.');
    handlers.onToolCall({
      toolCallId: 't1',
      title: 'Running: python3',
      status: 'running',
    });
    handlers.onChunk(' Let me inspect.');

    // Drive RAF.
    vi.runAllTimers();

    // Replay actions through reducer to inspect final textOffset.
    let nodes: Record<string, ChatNodeState> = { n1: makeNode() };
    for (const a of dispatched) {
      nodes = reduceNodes(nodes, a);
    }

    const msg = nodes.n1.messages[0];
    expect(assistantAnswerRawText(msg)).toBe('elsewhere. Let me inspect.');
    expect(msg.toolCalls).toHaveLength(1);
    // textOffset is in raw m.text coordinates and recorded at tool-call
    // dispatch time — i.e. after the two chunks landed in m.text.
    expect(msg.toolCalls[0].textOffset).toBe(10);
  });

  it('realigns the optimistic assistant id before dispatching a server-stamped chunk', () => {
    const dispatched: ChatAction[] = [];
    runChatStream({
      prompt: 'hi',
      nodeId: 'n1',
      assistantId: 'a-local',
      dispatch: (action) => dispatched.push(action),
      assistantTextBufs: { current: {} },
      cancelFns: { current: {} },
    });

    const handlers = mockStream.mock.calls[0][2];
    dispatchChatStreamEvent({
      event: CHAT_STREAM_EVENTS.turnStart,
      data: {
        turnId: 'turn-server',
        seq: 0,
        assistantId: 'a-server',
        nodeId: 'n1',
        userText: 'hi',
      },
    }, handlers);
    dispatchChatStreamEvent({
      event: CHAT_STREAM_EVENTS.chunk,
      data: {
        turnId: 'turn-server',
        seq: 1,
        assistantId: 'a-server',
        text: 'server reply',
      },
    }, handlers);

    let nodes: Record<string, ChatNodeState> = {
      n1: {
        ...makeNode(),
        messages: [
          { id: 'u-a-local', role: 'user', text: 'hi', toolCalls: [] },
          { id: 'a-local', role: 'assistant', text: '', toolCalls: [], streaming: true },
        ],
      },
    };
    for (const action of dispatched) nodes = reduceNodes(nodes, action);

    expect(assistantAnswerRawText(nodes.n1.messages.find((message) => message.id === 'a-server')!))
      .toBe('server reply');
  });

  it('flushes pending chunks before tool-call-update dispatch', () => {
    const dispatched: ChatAction[] = [];
    const bufs = { current: {} as Record<string, string> };
    const cancels = { current: {} as Record<string, () => void> };

    runChatStream({
      prompt: 'hi',
      nodeId: 'n1',
      assistantId: 'a1',
      dispatch: (a) => dispatched.push(a),
      assistantTextBufs: bufs,
      cancelFns: cancels,
    });

    const handlers = mockStream.mock.calls[0][2];

    handlers.onChunk('first ');
    handlers.onToolCall({ toolCallId: 't1', title: 'A', status: 'running' });
    handlers.onChunk('second ');
    handlers.onToolCallUpdate({ toolCallId: 't2', title: 'B', status: 'running' });
    vi.runAllTimers();

    let nodes: Record<string, ChatNodeState> = { n1: makeNode() };
    for (const a of dispatched) nodes = reduceNodes(nodes, a);

    const tcs = nodes.n1.messages[0].toolCalls;
    expect(tcs).toHaveLength(2);
    expect(tcs[0].textOffset).toBe(6); // after 'first '
    expect(tcs[1].textOffset).toBe(13); // after 'first second ' (raw, no \n\n)
  });

  it('an older hidden tail cannot clear the cancel handle for a newer turn', () => {
    const firstCancel = vi.fn();
    const secondCancel = vi.fn();
    mockStream
      .mockImplementationOnce(() => firstCancel)
      .mockImplementationOnce(() => secondCancel);
    const cancels = { current: {} as Record<string, () => void> };
    const common = {
      chatId: 'c1',
      prompt: 'hi',
      nodeId: 'n1',
      dispatch: vi.fn(),
      assistantTextBufs: { current: {} as Record<string, string> },
      cancelFns: cancels,
    };

    const returnedFirst = runChatStream({ ...common, assistantId: 'a1' });
    cancels.current.n1 = returnedFirst;
    const firstHandlers = mockStream.mock.calls[0][2];

    const returnedSecond = runChatStream({ ...common, assistantId: 'a2' });
    cancels.current.n1 = returnedSecond;

    firstHandlers.onDone('end_turn');
    expect(cancels.current.n1).toBe(returnedSecond);
    cancels.current.n1();
    expect(secondCancel).toHaveBeenCalledOnce();
    expect(firstCancel).not.toHaveBeenCalled();
  });
});

describe('chatStreamRunner — incremental follow-up sentinels', () => {
  beforeEach(() => {
    mockStream.mockClear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('dispatches follow-ups incrementally and completes visible output only after the third sentinel', () => {
    const dispatched: ChatAction[] = [];
    const bufs = { current: {} as Record<string, string> };
    const cancels = { current: {} as Record<string, () => void> };

    runChatStream({
      prompt: 'hi',
      nodeId: 'n1',
      assistantId: 'a1',
      dispatch: (a) => dispatched.push(a),
      assistantTextBufs: bufs,
      cancelFns: cancels,
    });

    const handlers = mockStream.mock.calls[0][2];
    handlers.onChunk('Answer.\n\n[FOLLOW-UP 1');
    handlers.onChunk('/3: Why this path?]\n[FOLLOW-UP 2/3: What could go wrong?]');
    expect(dispatched.some((a) => a.type === 'visible-response-complete')).toBe(false);
    handlers.onChunk('\n[FOLLOW-UP 3/3: What is the contrarian view?]');
    vi.runAllTimers();

    const followUpActions = dispatched.filter((a) => a.type === 'set-follow-ups');
    expect(followUpActions).toEqual([
      { type: 'set-follow-ups', nodeId: 'n1', followUps: ['Why this path?'] },
      {
        type: 'set-follow-ups',
        nodeId: 'n1',
        followUps: ['Why this path?', 'What could go wrong?'],
      },
      {
        type: 'set-follow-ups',
        nodeId: 'n1',
        followUps: ['Why this path?', 'What could go wrong?', 'What is the contrarian view?'],
      },
    ]);
    expect(dispatched.filter((a) => a.type === 'visible-response-complete')).toEqual([
      { type: 'visible-response-complete', nodeId: 'n1', assistantId: 'a1' },
    ]);

    let nodes: Record<string, ChatNodeState> = { n1: makeNode() };
    for (const a of dispatched) nodes = reduceNodes(nodes, a);
    expect(nodes.n1.followUps).toEqual([
      'Why this path?',
      'What could go wrong?',
      'What is the contrarian view?',
    ]);
    expect(nodes.n1.visibleResponseComplete).toBe(true);
    expect(nodes.n1.status).toBe('idle');
    expect(nodes.n1.backgroundTurnAssistantId).toBe('a1');
    expect(nodes.n1.messages[0].streaming).toBe(false);
    expect(assistantAnswerRawText(nodes.n1.messages[0])).toBe(
      'Answer.\n\n[FOLLOW-UP 1/3: Why this path?]\n[FOLLOW-UP 2/3: What could go wrong?]\n[FOLLOW-UP 3/3: What is the contrarian view?]',
    );
  });

  it('reads a follow-up to the last ] of its line, so brackets inside the question stay in it', () => {
    const dispatched: ChatAction[] = [];
    runChatStream({
      prompt: 'hi', nodeId: 'n1', assistantId: 'a1', dispatch: (a) => dispatched.push(a),
      assistantTextBufs: { current: {} }, cancelFns: { current: {} },
    });
    const handlers = mockStream.mock.calls[0][2];
    handlers.onChunk('Answer.\n\n[FOLLOW-UP 1/3: 会不会误杀 app/[slug]');
    handlers.onChunk('/page.tsx？]\n[FOLLOW-UP 2/3: b?] [FOLLOW-UP 3/3: 用 [TITLE:] 吗？]');
    expect(dispatched.filter((a) => a.type === 'set-follow-ups').at(-1)).toEqual({
      type: 'set-follow-ups', nodeId: 'n1', followUps: ['会不会误杀 app/[slug]/page.tsx？', 'b?', '用 [TITLE:] 吗？'],
    });
    expect(dispatched.filter((a) => a.type === 'visible-response-complete')).toHaveLength(1);
    expect(dispatched.filter((a) => a.type === 'set-title')).toEqual([]);
  });

  it.each(['[TITLE:', '[BRANCH-OVERVIEW:', '[FOLLOW-UP'])('holds %s so a follow-up quoted inside it is not dispatched', (prefix) => {
    const dispatched: ChatAction[] = [];
    runChatStream({
      prompt: 'hi', nodeId: 'n1', assistantId: 'a1', dispatch: (a) => dispatched.push(a),
      assistantTextBufs: { current: {} }, cancelFns: { current: {} },
    });
    const handlers = mockStream.mock.calls[0][2];
    handlers.onChunk(`Answer.\n${prefix.slice(0, 4)}`);
    handlers.onChunk(`${prefix.slice(4)} quotes [FOLLOW-UP 1/3: q?] inline]`);
    expect(dispatched.filter((a) => a.type === 'set-follow-ups')).toEqual([]);
  });

  it('abandons a quoted prefix at the newline instead of reading later text as a title', () => {
    const dispatched: ChatAction[] = [];
    runChatStream({
      prompt: 'hi', nodeId: 'n1', assistantId: 'a1', dispatch: (a) => dispatched.push(a),
      assistantTextBufs: { current: {} }, cancelFns: { current: {} },
    });
    const handlers = mockStream.mock.calls[0][2];
    handlers.onChunk('Use [TITLE: for\n');
    handlers.onChunk('titles [see docs].\n\n[FOLLOW-UP 1/3: q?]');
    expect(dispatched.filter((a) => a.type === 'set-title')).toEqual([]);
    expect(dispatched).toContainEqual({ type: 'set-follow-ups', nodeId: 'n1', followUps: ['q?'] });
  });

  it('ignores sentinels quoted in inline code, as the visible text does', () => {
    const dispatched: ChatAction[] = [];
    runChatStream({
      prompt: 'hi', nodeId: 'n1', assistantId: 'a1', dispatch: (a) => dispatched.push(a),
      assistantTextBufs: { current: {} }, cancelFns: { current: {} },
    });
    const handlers = mockStream.mock.calls[0][2];
    handlers.onChunk('quote `[TITLE:` and `');
    handlers.onChunk(']`, or `');
    handlers.onChunk('`[FOLLOW-UP 1/3: q?]`` here\n[TITLE: real]\n');
    expect(dispatched.filter((a) => a.type === 'set-title')).toEqual([{ type: 'set-title', nodeId: 'n1', title: 'real' }]);
    expect(dispatched.filter((a) => a.type === 'set-follow-ups')).toEqual([]);
  });

  it('still dispatches legacy compact follow-ups when the bracket closes', () => {
    const dispatched: ChatAction[] = [];
    const bufs = { current: {} as Record<string, string> };
    const cancels = { current: {} as Record<string, () => void> };

    runChatStream({
      prompt: 'hi',
      nodeId: 'n1',
      assistantId: 'a1',
      dispatch: (a) => dispatched.push(a),
      assistantTextBufs: bufs,
      cancelFns: cancels,
    });

    const handlers = mockStream.mock.calls[0][2];
    handlers.onChunk('Answer.\n\n[FOLLOW-UPS: a? | b? | c?]');

    expect(dispatched).toContainEqual({
      type: 'set-follow-ups',
      nodeId: 'n1',
      followUps: ['a?', 'b?', 'c?'],
    });
    expect(dispatched).toContainEqual({
      type: 'visible-response-complete',
      nodeId: 'n1',
      assistantId: 'a1',
    });
  });

  it.each([
    ['the counts on the done frame', { nodeCompletionSeq: 5, nodeSeenCompletionSeq: 4 }],
    ['its own count, once per turn', {}],
  ])('counts the completion of a reply the follow-ups completed, from %s', (_label, facts) => {
    const dispatched: ChatAction[] = [];
    runChatStream({
      prompt: 'hi', nodeId: 'n1', assistantId: 'a1', dispatch: (a) => dispatched.push(a),
      assistantTextBufs: { current: {} }, cancelFns: { current: {} },
    });
    const handlers = mockStream.mock.calls[0][2];
    const envelope = { chatId: 'n1', nodeId: 'n1', turnId: 'turn-5', assistantId: 'a1' };
    const frame = (event: string, seq: number, data: Record<string, unknown>) =>
      dispatchChatStreamEvent(parseChatStreamEvent(event, JSON.stringify({ ...envelope, seq, ...data }))!, handlers);
    frame(CHAT_STREAM_EVENTS.chunk, 1, { text: 'Answer. [FOLLOW-UP 1/3: a] [FOLLOW-UP 2/3: b] [FOLLOW-UP 3/3: c]' });
    frame(CHAT_STREAM_EVENTS.done, 2, { stopReason: 'end_turn', persisted: true, completedAt: 500, ...facts });

    let nodes: Record<string, ChatNodeState> = { n1: { ...makeNode(), completionSeq: 4, seenCompletionSeq: 4 } };
    for (const action of dispatched) nodes = reduceNodes(nodes, action);
    expect(dispatched.map((action) => action.type)).toContain('visible-response-complete');
    expect(dispatched.find((action) => action.type === 'done')).toMatchObject({ turnId: 'turn-5' });
    expect([nodes.n1.completionSeq, nodes.n1.seenCompletionSeq, nodes.n1.lastCompletedTurnId]).toEqual([5, 4, 'turn-5']);
  });
});

describe("reduceNodes 'done' — finalize stuck tool call statuses", () => {
  function nodeWithToolCalls(statuses: string[]): Record<string, ChatNodeState> {
    return {
      n1: {
        nodeId: 'n1',
        kind: 'chat',
        chatId: 'n1',
        projectId: 'p1',
        parentNodeId: undefined,
        mergeSources: [],
        messages: [
          {
            id: 'a1',
            role: 'assistant',
            text: 'hello',
            toolCalls: statuses.map((s, i) => ({
              id: `t${i}`,
              title: `tool ${i}`,
              status: s,
            })),
            streaming: true,
          },
        ],
        followUps: [],
        status: 'streaming',
      },
    };
  }

  it("normalizes 'running' tool calls to 'completed' on done", () => {
    const next = reduceNodes(nodeWithToolCalls(['running']), {
      type: 'done',
      nodeId: 'n1',
      assistantId: 'a1',
    });
    expect(next.n1.messages[0].toolCalls[0].status).toBe('completed');
  });

  it('normalizes empty/in_progress/pending to completed', () => {
    const next = reduceNodes(nodeWithToolCalls(['', 'in_progress', 'pending']), {
      type: 'done',
      nodeId: 'n1',
      assistantId: 'a1',
    });
    expect(next.n1.messages[0].toolCalls.map((t) => t.status)).toEqual([
      'completed',
      'completed',
      'completed',
    ]);
  });

  it("preserves terminal statuses ('completed', 'failed')", () => {
    const next = reduceNodes(nodeWithToolCalls(['completed', 'failed']), {
      type: 'done',
      nodeId: 'n1',
      assistantId: 'a1',
    });
    expect(next.n1.messages[0].toolCalls.map((t) => t.status)).toEqual([
      'completed',
      'failed',
    ]);
  });
});


describe('onTurnEnd', () => {
  beforeEach(() => {
    mockStream.mockClear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('fires with reason "done" after onDone', () => {
    const onTurnEnd = vi.fn();
    const bufs = { current: {} as Record<string, string> };
    const cancels = { current: {} as Record<string, () => void> };

    runChatStream({
      prompt: 'hi',
      nodeId: 'n1',
      assistantId: 'a1',
      dispatch: () => {},
      assistantTextBufs: bufs,
      cancelFns: cancels,
      onTurnEnd,
    });

    const handlers = mockStream.mock.calls[0][2];
    handlers.onDone();

    expect(onTurnEnd).toHaveBeenCalledTimes(1);
    expect(onTurnEnd).toHaveBeenCalledWith('done', 'n1');
  });

  it('treats done(stopReason=error) as an error terminal path', () => {
    const onTurnEnd = vi.fn();
    const dispatched: ChatAction[] = [];
    const bufs = { current: {} as Record<string, string> };
    const cancels = { current: {} as Record<string, () => void> };

    runChatStream({
      prompt: 'hi',
      nodeId: 'n1',
      assistantId: 'a1',
      dispatch: (action) => dispatched.push(action),
      assistantTextBufs: bufs,
      cancelFns: cancels,
      onTurnEnd,
    });

    const handlers = mockStream.mock.calls[0][2];
    handlers.onDone('error');

    let nodes: Record<string, ChatNodeState> = { n1: makeNode() };
    for (const a of dispatched) nodes = reduceNodes(nodes, a);
    expect(nodes.n1).toMatchObject({
      status: 'error',
      error: 'Agent process exited before completing the turn.',
      errorKind: 'turn_outcome_unknown',
    });
    expect(onTurnEnd).toHaveBeenCalledTimes(1);
    expect(onTurnEnd).toHaveBeenCalledWith('error', 'n1');
  });

  it('fires with reason "cancel" after onAborted', () => {
    const onTurnEnd = vi.fn();
    const bufs = { current: {} as Record<string, string> };
    const cancels = { current: {} as Record<string, () => void> };

    runChatStream({
      prompt: 'hi',
      nodeId: 'n1',
      assistantId: 'a1',
      dispatch: () => {},
      assistantTextBufs: bufs,
      cancelFns: cancels,
      onTurnEnd,
    });

    const handlers = mockStream.mock.calls[0][2];
    handlers.onAborted();

    expect(onTurnEnd).toHaveBeenCalledTimes(1);
    expect(onTurnEnd).toHaveBeenCalledWith('cancel', 'n1');
  });

  it('fires with reason "error" after onError', () => {
    const onTurnEnd = vi.fn();
    const bufs = { current: {} as Record<string, string> };
    const cancels = { current: {} as Record<string, () => void> };

    runChatStream({
      prompt: 'hi',
      nodeId: 'n1',
      assistantId: 'a1',
      dispatch: () => {},
      assistantTextBufs: bufs,
      cancelFns: cancels,
      onTurnEnd,
    });

    const handlers = mockStream.mock.calls[0][2];
    handlers.onError('boom');

    expect(onTurnEnd).toHaveBeenCalledTimes(1);
    expect(onTurnEnd).toHaveBeenCalledWith('error', 'n1');
  });
});

describe('chatStreamRunner — onImage targets the retargeted assistant id', () => {
  beforeEach(() => mockStream.mockClear());

  // Regression: onImage used to live in chatStore's extraHandlers and dispatched
  // with the outer (stale) assistantId. onTurnStart can retarget the assistant
  // message id mid-stream, so the image-block landed on a non-existent id and
  // never rendered. It now lives here and must use currentAssistantId.
  it('dispatches image-block with the post-retarget id, not the stale one', () => {
    const dispatched: ChatAction[] = [];
    runChatStream({
      prompt: 'show the image',
      nodeId: 'n1',
      assistantId: 'STALE',
      dispatch: (a) => dispatched.push(a),
      assistantTextBufs: { current: {} },
      cancelFns: { current: {} },
    });

    const handlers = mockStream.mock.calls[0][2];
    // Backend reports the real assistant id for this turn.
    handlers.onTurnStart({ assistantId: 'FRESH', turnId: 't1', nodeId: 'n1', userText: '' });
    handlers.onImage({ path: '.artifacts/x.png', mimeType: 'image/png', size: 10 });

    const img = dispatched.find((a) => a.type === 'image-block') as
      | Extract<ChatAction, { type: 'image-block' }>
      | undefined;
    expect(img).toBeTruthy();
    expect(img!.assistantId).toBe('FRESH'); // NOT 'STALE'
    expect(img!.path).toBe('.artifacts/x.png');
    expect(img!.size).toBe(10);
  });

  it('hands the picture size on to the image block, so its frame is reserved before it loads', () => {
    const dispatched: ChatAction[] = [];
    runChatStream({
      prompt: 'show the image',
      nodeId: 'n1',
      assistantId: 'a1',
      dispatch: (a) => dispatched.push(a),
      assistantTextBufs: { current: {} },
      cancelFns: { current: {} },
    });
    mockStream.mock.calls[0][2].onImage({ path: 'wide.png', mimeType: 'image/png', size: 10, width: 1392, height: 186 });
    const img = dispatched.find((a) => a.type === 'image-block') as Extract<ChatAction, { type: 'image-block' }>;
    expect([img.width, img.height]).toEqual([1392, 186]);
  });
});


it('retains the complete typed persistence error without resending a recoverable turn', () => {
  mockStream.mockClear();
  let nodes: Record<string, ChatNodeState> = { n1: makeNode() };
  runChatStream({ prompt: 'hi', nodeId: 'n1', assistantId: 'a1',
    dispatch: action => { nodes = reduceNodes(nodes, action); }, assistantTextBufs: { current: {} }, cancelFns: { current: {} } });
  dispatchChatStreamEvent({ event: 'error', data: { message: 'Could not persist', code: 'turn_persistence_failed', recoverable: true, completedAt: 12345, turnId: 't', seq: 1 } }, mockStream.mock.calls[0][2]);
  expect(nodes.n1.errorKind).toBe('turn_persistence_failed');
  expect(nodes.n1.errorRecoverable).toBe(true);
  expect(nodes.n1.errorCompletedAt).toBe(12345);
  expect(mockStream).toHaveBeenCalledTimes(1);
});

describe('chatStreamRunner — saved turn after the live replay is gone', () => {
  const saved = (overrides: Partial<api.SavedTurn> = {}): api.SavedTurn => ({
    turnId: 'turn-1', assistantId: 'server-a1', status: 'completed', stopReason: 'end_turn', completedAt: 20, lastSeq: 4,
    message: { id: 'server-a1', node_id: 'n1', role: 'assistant', content: 'Saved reply', seq: 1, created_at: 3 },
    ...overrides,
  });
  const start = () => {
    mockStream.mockClear();
    const actions: ChatAction[] = [];
    const onTurnEnd = vi.fn();
    const onStreamComplete = vi.fn();
    runChatStream({ prompt: 'hi', nodeId: 'n1', assistantId: 'a1', dispatch: (action) => actions.push(action),
      assistantTextBufs: { current: {} }, cancelFns: { current: {} }, onTurnEnd, onStreamComplete });
    return { handlers: mockStream.mock.calls[0][2] as api.StreamHandlers, actions, onTurnEnd, onStreamComplete };
  };
  const reduceAll = (actions: ChatAction[]) => actions.reduce((nodes, action) => reduceNodes(nodes, action), {
    n1: { ...makeNode(), messages: [{ id: 'u-a1', role: 'user' as const, text: 'hi', toolCalls: [] }, ...makeNode().messages] },
  } as Record<string, ChatNodeState>).n1;

  it.each([false, true])('shows the saved reply and finishes normally (turn_start seen: %s)', (sawTurnStart) => {
    const { handlers, actions, onTurnEnd, onStreamComplete } = start();
    if (sawTurnStart) {
      handlers.onEnvelope?.({ turnId: 'turn-1', seq: 0 });
      handlers.onTurnStart?.({ turnId: 'turn-1', assistantId: 'server-a1', nodeId: 'n1', userText: 'hi' });
    }
    handlers.onChunk?.('partial');
    expect(handlers.onSavedTurn?.(saved())).toBe(true);
    const node = reduceAll(actions);
    expect(node.status).toBe('idle');
    expect(node.error).toBeUndefined();
    expect(node.errorKind).toBeUndefined();
    expect(node.messages.map((message) => message.id)).toEqual(['u-server-a1', 'server-a1']);
    expect(node.messages[1].streaming).toBe(false);
    expect(assistantAnswerRawText(node.messages[1])).toBe('Saved reply');
    expect(node.lastAppliedTurnId).toBe('turn-1');
    expect(node.lastAppliedSeq).toBe(4);
    expect(actions.some((action) => action.type === 'error')).toBe(false);
    expect(onTurnEnd).toHaveBeenCalledExactlyOnceWith('done', 'n1');
    expect(onStreamComplete).toHaveBeenCalledOnce();
  });

  it('finishes a saved cancelled turn as cancelled', () => {
    const { handlers, actions, onTurnEnd, onStreamComplete } = start();
    expect(handlers.onSavedTurn?.(saved({ status: 'cancelled', stopReason: null }))).toBe(true);
    expect(actions.find((action) => action.type === 'done')).toMatchObject({ aborted: true, completedAt: 20 });
    expect(onTurnEnd).toHaveBeenCalledExactlyOnceWith('cancel', 'n1');
    expect(onStreamComplete).not.toHaveBeenCalled();
  });

  it.each(['cancel', 'cancelled'])('does not announce a turn cancelled elsewhere as finished (stopReason %s)', (stopReason) => {
    const { handlers, actions, onStreamComplete } = start();
    handlers.onDone?.(stopReason, 'a1', 'turn-1', true);
    expect(actions.find((action) => action.type === 'done')).toMatchObject({ aborted: true });
    expect(onStreamComplete).not.toHaveBeenCalled();
  });

  it('refuses an unfinished saved turn so the replay error stands', () => {
    const { handlers, actions, onTurnEnd } = start();
    expect(handlers.onSavedTurn?.(saved({ status: 'active', completedAt: null }))).toBe(false);
    expect(actions).toEqual([]);
    expect(onTurnEnd).not.toHaveBeenCalled();
  });
});

describe('a done frame ends a turn alike in the runner and the background binding', () => {
  it.each([
    ['unpersisted', 'end_turn', false],
    ['an error stop', 'error', true],
    ['cancel', 'cancel', true],
    ['cancelled', 'cancelled', true],
    ['a completed turn', 'end_turn', true],
  ] as const)('%s', (_name, stopReason, persisted) => {
    const terminal = (action: ChatAction) => action.type === 'error' || action.type === 'done';
    const foreground: ChatAction[] = [];
    const foregroundEnd = vi.fn();
    mockStream.mockClear();
    runChatStream({ prompt: 'hi', nodeId: 'n1', assistantId: 'a1', dispatch: (action) => foreground.push(action),
      assistantTextBufs: { current: {} }, cancelFns: { current: {} }, onTurnEnd: foregroundEnd });
    const runner = mockStream.mock.calls[0][2];
    runner.onTurnStart({ turnId: 'turn-1', assistantId: 'a1' });
    runner.onDone(stopReason, 'a1', 'turn-1', persisted, 10);

    const background: ChatAction[] = [];
    const backgroundEnd = vi.fn();
    const binding = createBackgroundTurnBinding({ chatId: 'n1', nodeId: 'n1', dispatch: (action) => background.push(action),
      lastTurnRef: { current: '' }, lastSeqRef: { current: -1 }, onTurnEnd: backgroundEnd }).createHandlers();
    binding.onTurnStart?.({ turnId: 'turn-1', assistantId: 'a1', nodeId: 'n1', userText: '' });
    binding.onDone?.(stopReason, 'a1', 'turn-1', persisted, 10);

    expect(background.filter(terminal)).toEqual(foreground.filter(terminal));
    expect(background.filter(terminal)).toHaveLength(1);
    // A failed ending carries the done frame's time, so the sidebar can mark it Failed.
    if (stopReason === 'error' || !persisted) expect(foreground.find(terminal)).toMatchObject({ type: 'error', completedAt: 10 });
    expect(backgroundEnd.mock.calls).toEqual(foregroundEnd.mock.calls);
  });
});
