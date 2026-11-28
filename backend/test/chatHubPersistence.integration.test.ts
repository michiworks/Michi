import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BACKEND_RESTARTED_ERROR, type ChatStreamEvent } from 'michi-shared';
import { ChatHub } from '../src/agents/chatHub';
import type { AgentSession } from '../src/agents/types';
import { chatReplayUnavailable } from '../src/routes/chatReplay';
import type { NormalizedEvent } from '../src/services/chatEvents';
import { closeDb, getDb, initDb } from '../src/services/db';
import {
  getNode, getSavedTurn, listMessages, loadTreeMessagePage, loadWorkspaceMeta, recoverInterruptedTurns,
  saveNode, saveTree, saveWorkspace,
} from '../src/services/dbRepository';
import { listInterruptedTurns } from '../src/services/interruptedTurns';

function iterator(events: NormalizedEvent[]): AsyncIterableIterator<NormalizedEvent> {
  let index = 0;
  return {
    [Symbol.asyncIterator]() { return this; },
    async next() {
      return index < events.length
        ? { done: false, value: events[index++] }
        : { done: true, value: undefined };
    },
  };
}

describe('ChatHub authoritative persistence integration', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-chat-hub-persist-'));
    process.env.MICHI_DATA_DIR = tmpDir;
    closeDb();
    initDb();
    saveWorkspace({ id: 'ws-1', name: 'Workspace', created_at: 1, updated_at: 1, active_tree_id: 'tree-1' });
    saveTree({ id: 'tree-1', workspace_id: 'ws-1', root_node_id: 'node-1', last_active_at: 1, created_at: 1 });
    saveNode({
      id: 'node-1', workspace_id: 'ws-1', tree_id: 'tree-1', parent_node_id: null,
      kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1,
    });
  });

  afterEach(async () => {
    // Let deferred checkpoints finish before closing this test's database.
    await new Promise<void>(resolve => setImmediate(resolve));
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('persists the full projected turn even after the only subscriber disconnects', async () => {
    let wirePrompt = '';
    const session: AgentSession = {
      id: 'chat-1', runtimeId: 'kiro', getHistory: () => [], getPendingAssistant: () => undefined,
      send: (prompt) => {
        wirePrompt = prompt;
        return iterator([
          { kind: 'thought', text: 'thinking' },
          { kind: 'tool_call', toolCallId: 'tool-1', title: 'Read', status: 'running' },
          { kind: 'chunk', text: 'answer' },
          { kind: 'plan', entries: [{ content: 'persist', priority: 'high', status: 'completed' }] },
          { kind: 'tool_call_update', toolCallId: 'tool-1', title: '', status: 'completed', output: 'ok' },
          { kind: 'title', title: 'Durable title' },
          { kind: 'host_event', type: 'follow_ups', payload: { followUps: ['Next?'] } },
          { kind: 'turn_end', stopReason: 'end_turn' },
        ]);
      },
      cancel: () => {},
    };
    const hub = new ChatHub({ retentionMs: 100 });
    const received: ChatStreamEvent[] = [];
    const detach = hub.subscribe('chat-1', { send: (event) => received.push(event), close: () => {} });
    const started = await hub.startTurn({
      chatId: 'chat-1', nodeId: 'node-1', text: 'wire with injected context',
      displayText: 'visible user text', userMetadata: { quotedText: 'quote' }, session,
      turnId: 'turn-1',
    });
    detach();
    await started.done;

    assert.equal(wirePrompt, 'wire with injected context');
    const messages = listMessages('node-1');
    assert.equal(messages.length, 2);
    assert.equal(messages[0]?.content, 'visible user text');
    assert.equal(JSON.parse(messages[0]?.metadata ?? '{}').quotedText, 'quote');
    assert.equal(messages[1]?.content, 'answer');
    assert.equal(JSON.parse(messages[1]?.blocks ?? '[]').some((block: { kind: string }) => block.kind === 'thinking'), true);
    assert.equal(JSON.parse(messages[1]?.tool_calls ?? '[]')[0].output, 'ok');
    assert.deepEqual(JSON.parse(messages[1]?.metadata ?? '{}').plan, [
      { content: 'persist', priority: 'high', status: 'completed' },
    ]);
    assert.equal(getNode('node-1')?.title, 'Durable title');
    assert.deepEqual(JSON.parse(getNode('node-1')?.follow_ups ?? '[]'), ['Next?']);

    // Subscriber disconnected before terminal, so it never saw done; the DB
    // still completed and a late replay can observe the truthful boundary.
    assert.equal(received.some((event) => event.event === 'done'), false);
    const replay: ChatStreamEvent[] = [];
    hub.subscribe('chat-1', { send: (event) => replay.push(event), close: () => {} });
    const terminal = replay.find((event) => event.event === 'done');
    assert.equal(terminal?.data.persisted, true);
    // Once the memory ring expires the live replay is gone; the saved turn
    // stays in SQLite (asserted above).
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(hub.subscribeTurn('chat-1', 'turn-1', { send() {}, close() {} }), null);
  });

  test('finalizes ten branches concurrently without cross-node metadata loss', async () => {
    for (let index = 2; index <= 10; index += 1) {
      saveNode({
        id: `node-${index}`, workspace_id: 'ws-1', tree_id: 'tree-1', parent_node_id: 'node-1',
        kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: index,
      });
    }
    const hub = new ChatHub({ retentionMs: 100 });
    const turns = Array.from({ length: 10 }, (_, offset) => {
      const index = offset + 1;
      const session: AgentSession = {
        id: `chat-${index}`, runtimeId: 'kiro', getHistory: () => [], getPendingAssistant: () => undefined,
        send: () => iterator([
          { kind: 'chunk', text: `answer-${index}` },
          { kind: 'title', title: `Title ${index}` },
          { kind: 'host_event', type: 'follow_ups', payload: { followUps: [`Next ${index}?`] } },
          { kind: 'turn_end', stopReason: 'end_turn' },
        ]),
        cancel: () => {},
      };
      return hub.startTurn({
        chatId: `chat-${index}`, nodeId: `node-${index}`,
        text: `wire-${index}`, displayText: `user-${index}`,
        session, turnId: `turn-${index}`,
      }).then((started) => started.done);
    });
    await Promise.all(turns);

    for (let index = 1; index <= 10; index += 1) {
      const messages = listMessages(`node-${index}`);
      assert.deepEqual(messages.map((message) => message.content), [`user-${index}`, `answer-${index}`]);
      const row = getNode(`node-${index}`);
      assert.equal(row?.title, `Title ${index}`);
      assert.deepEqual(JSON.parse(row?.follow_ups ?? '[]'), [`Next ${index}?`]);
    }
  });
  for (const [ending, shutdown, stop, status] of [
    ['throws', true, false, 'error'],
    ['eof', true, false, 'error'],
    ['cancelled', true, false, 'error'],
    ['bare turn_end', true, false, 'completed'],
    ['error', true, false, 'error'],
    ['end_turn', true, false, 'completed'],
    ['cancelled', true, true, 'cancelled'],
    ['throws', true, true, 'cancelled'],
    ['throws', false, false, 'error'],
    ['eof', false, false, 'completed'],
  ] as const) {
    test(`reopened ${ending} receipt (shutdown ${shutdown}, Stop ${stop}) is ${status}`, async () => {
      let release!: () => void;
      let ready!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const waiting = new Promise<void>(resolve => { ready = resolve; });
      const session: AgentSession = {
        id: 'chat-1', runtimeId: 'kiro', getHistory: () => [], getPendingAssistant: () => undefined,
        send: async function* () {
          yield { kind: 'chunk', text: 'saved partial answer' } as NormalizedEvent;
          ready();
          await gate;
          if (ending === 'throws') throw new Error('ACP process exited mid-prompt');
          if (ending !== 'eof') yield { kind: 'turn_end', stopReason: ending === 'bare turn_end' ? undefined : ending };
        },
        cancel: () => {},
      };
      const hub = new ChatHub({ retentionMs: 10, titleGenerator: null });
      const events: ChatStreamEvent[] = [];
      hub.subscribe('chat-1', { send: event => events.push(event), close: () => {} });
      const started = await hub.startTurn({ chatId: 'chat-1', nodeId: 'node-1', text: 'test', session, turnId: 'turn-1' });
      await waiting;
      assert.equal(listInterruptedTurns('local-user').items.length, 0);
      if (stop) hub.cancel('chat-1', 'turn-1');
      if (shutdown) hub.prepareForShutdown();
      release();
      await started.done;
      // Beginning shutdown must never rewrite an already completed receipt.
      hub.prepareForShutdown();
      closeDb();
      initDb();
      assert.equal(recoverInterruptedTurns(), 0);
      const interrupted = shutdown && status === 'error';
      const error = interrupted ? BACKEND_RESTARTED_ERROR : status === 'error' ? 'ACP process exited mid-prompt' : null;
      const saved = getSavedTurn('node-1', 'turn-1')!;
      assert.equal(saved.turn.status, status);
      assert.equal(saved.turn.error, error);
      const node = loadWorkspaceMeta('ws-1')!.nodes[0];
      assert.equal(node.status, status === 'error' ? 'error' : 'idle');
      if (status === 'error') assert.equal(node.last_turn_error, error);
      const page = loadTreeMessagePage('ws-1', 'tree-1', { limit: 10 });
      assert.deepEqual(page.messages.map(row => [row.id, row.content]), [
        [saved.turn.user_message_id, 'test'], [saved.turn.assistant_message_id, 'saved partial answer'],
      ]);
      assert.deepEqual(page.turns.map(turn => [turn.turn_id, turn.status, turn.error]), [['turn-1', status, error]]);
      assert.deepEqual(listInterruptedTurns('local-user').items.map(item => item.turnId), interrupted ? ['turn-1'] : []);
      const terminal = events.filter(event => event.event === 'error' || event.event === 'done');
      assert.equal(terminal.length, 1);
      assert.equal(terminal[0].event, status === 'error' ? 'error' : 'done');
      if (terminal[0].event === 'error') {
        assert.equal(terminal[0].data.code, interrupted ? BACKEND_RESTARTED_ERROR : undefined);
        assert.equal(chatReplayUnavailable('node-1', 'turn-1').error, terminal[0].data.message);
      }
    });
  }

  test('done carries the node completion facts the receipt committed, live and on replay', async () => {
    const reply = (events: NormalizedEvent[]): AgentSession => ({
      id: 'chat-1', runtimeId: 'kiro', getHistory: () => [], getPendingAssistant: () => undefined,
      send: () => iterator(events), cancel: () => {},
    });
    const hub = new ChatHub({ retentionMs: 1_000, titleGenerator: null });
    const live: ChatStreamEvent[] = [];
    hub.subscribe('chat-1', { send: (event) => live.push(event), close: () => {} });
    const run = async (turnId: string, events: NormalizedEvent[]) => {
      const started = await hub.startTurn({ chatId: 'chat-1', nodeId: 'node-1', text: turnId, session: reply(events), turnId });
      await started.done;
    };
    const facts = () => live.filter((event) => event.event === 'done')
      .map((event) => event.event === 'done' ? [event.data.nodeCompletionSeq, event.data.nodeSeenCompletionSeq] : []);

    await run('turn-a', [{ kind: 'chunk', text: 'An answer' }, { kind: 'turn_end', stopReason: 'end_turn' }]);
    getDb().prepare('UPDATE nodes SET seen_completion_seq = 1 WHERE id = ?').run('node-1');
    // A turn that only thought is not a completion: the count stays, still reported.
    await run('turn-b', [{ kind: 'thought', text: 'hmm' }, { kind: 'turn_end', stopReason: 'end_turn' }]);
    // Nor is one that left only its title.
    await run('turn-t', [{ kind: 'chunk', text: '[TITLE: Foo]' }, { kind: 'turn_end', stopReason: 'end_turn' }]);
    await run('turn-c', [{ kind: 'chunk', text: 'Another' }, { kind: 'turn_end', stopReason: 'end_turn' }]);
    assert.deepEqual(facts(), [[1, 0], [1, 1], [1, 1], [2, 1]]);

    const replay: ChatStreamEvent[] = [];
    assert.ok(hub.subscribeTurn('chat-1', 'turn-c', { send: (event) => replay.push(event), close: () => {} }));
    const replayed = replay.find((event) => event.event === 'done');
    assert.equal(replayed?.event === 'done' ? replayed.data.nodeCompletionSeq : undefined, 2);
  });

  test('done goes out without facts from a store that has none', async () => {
    const finalized: string[] = [];
    const hub = new ChatHub({
      retentionMs: 10,
      titleGenerator: null,
      persistence: { begin() {}, checkpoint() {}, finalize(snapshot) { finalized.push(snapshot.turnId); } },
    });
    const events: ChatStreamEvent[] = [];
    hub.subscribe('chat-1', { send: (event) => events.push(event), close: () => {} });
    const session: AgentSession = {
      id: 'chat-1', runtimeId: 'kiro', getHistory: () => [], getPendingAssistant: () => undefined,
      send: () => iterator([{ kind: 'chunk', text: 'Hi' }, { kind: 'turn_end', stopReason: 'end_turn' }]),
      cancel: () => {},
    };
    const started = await hub.startTurn({ chatId: 'chat-1', nodeId: 'node-1', text: 'x', session, turnId: 'turn-x' });
    await started.done;
    const done = events.find((event) => event.event === 'done');
    assert.deepEqual(finalized, ['turn-x']);
    assert.equal(done?.data.persisted, true);
    assert.equal(done && 'nodeCompletionSeq' in done.data, false);
  });

});
