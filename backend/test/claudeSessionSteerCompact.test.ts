/**
 * ClaudeSession steer and compaction, at the SDK boundary.
 *
 * The scripted frames follow what the installed CLI (2.1.312, SDK 0.3.306)
 * sent in the standalone probes: command_lifecycle (msg_lifecycle_v1) for
 * each uuid-stamped user message, a held steer running as the next CLI turn
 * when the running turn makes no further model call, cancel_async_message
 * withdrawing a queued steer, and /compact reporting status + compact_boundary.
 */
import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { NormalizedEvent } from '../src/services/chatEvents';
import type { BackgroundTaskInfo } from 'michi-shared';
import { claudeTestOptions } from './helpers/claudeTestOptions';
import { michiTestHost } from './helpers/michiTestHost';
import {
  newScriptedSession as newSession, restoreClaudeSpawn as restoreSpawn, runningScriptedTurn as runningTurn,
  scriptedChildren, startScriptedTurn as startTurn, stubClaudeSpawn as stubSpawn, until,
} from './helpers/claudeScriptedChild';

describe('ClaudeSession steer', () => {
  beforeEach(() => { stubSpawn(); mock.restoreAll(); });
  afterEach(() => { restoreSpawn(); mock.restoreAll(); });

  test('a steer folded into the running turn ends with that turn', async () => {
    const { session, child, query } = await newSession();
    query.cancelAsyncMessage = async () => true;
    try {
      const turn = await runningTurn(session, child);
      const result = await session.steer('also say BANANA');
      assert.deepEqual(result, { accepted: true, pending: true });
      const steer = child.lines[1];
      assert.equal(steer.type, 'user');
      assert.equal(steer.priority, 'next');
      assert.equal(steer.message.content, 'also say BANANA');
      assert.equal(steer.session_id, 'ext-steer-1');
      child.lifecycle(steer.uuid, 'queued');
      child.lifecycle(steer.uuid, 'started');
      child.chunk('done BANANA');
      child.lifecycle(steer.uuid, 'completed');
      child.result();
      await turn.done;
      assert.deepEqual(turn.events.filter((ev) => ev.kind === 'turn_end'), [{ kind: 'turn_end', stopReason: 'end_turn' }]);
      assert.equal(session.getState(), 'idle');
      assert.deepEqual(session.getHistory().map((m) => [m.role, m.content]),
        [['user', 'first'], ['user', 'also say BANANA'], ['assistant', 'done BANANA']]);
    } finally { await session.dispose(); }
  });

  test('a restricted chat, as a Bot\'s own conversation is, takes a steer', async () => {
    const { session, child, query } = await newSession({ toolProfile: { restricted: true, allowedToolNames: ['open_task'] } });
    query.cancelAsyncMessage = async () => true;
    try {
      const turn = startTurn(session, 'first');
      await until(() => child.lines.length === 1, 'the prompt');
      // A restricted session's init is checked against its tool list.
      child.send({ type: 'system', subtype: 'init', session_id: 'ext-steer-1', capabilities: ['msg_lifecycle_v1'], tools: [], mcp_servers: [], permissionMode: 'default' });
      await until(() => session.nativeSessionId === 'ext-steer-1', 'init');
      assert.deepEqual(await session.steer('also say BANANA'), { accepted: true, pending: true });
      assert.equal(child.lines[1].message.content, 'also say BANANA');
      assert.deepEqual(await session.steer('/compact'), { accepted: false, reason: 'not_queued' });
      child.lifecycle(child.lines[1].uuid, 'started');
      child.result();
      await turn.done;
    } finally { await session.dispose(); }
  });

  test('a steer the turn could not fold runs as the next CLI turn inside the same Michi turn', async () => {
    const { session, child, query } = await newSession();
    query.cancelAsyncMessage = async () => true;
    try {
      const turn = await runningTurn(session, child);
      child.chunk('1 2 3');
      assert.equal((await session.steer('then say END')).accepted, true);
      const steer = child.lines[1];
      child.lifecycle(steer.uuid, 'queued');
      child.result('success', { input_tokens: 100, output_tokens: 10 });
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(turn.events.some((ev) => ev.kind === 'turn_end'), false, 'the first CLI result is held');
      assert.equal(session.getState(), 'in_turn');
      child.lifecycle(steer.uuid, 'started');
      child.send({ type: 'system', subtype: 'init', session_id: 'ext-steer-1', capabilities: ['msg_lifecycle_v1'] });
      child.chunk(' END');
      child.result('success', { input_tokens: 200, output_tokens: 20 });
      await turn.done;
      const ends = turn.events.filter((ev) => ev.kind === 'turn_end');
      assert.deepEqual(ends, [{ kind: 'turn_end', stopReason: 'end_turn' }]);
      const summaries = turn.events.filter((ev): ev is Extract<NormalizedEvent, { kind: 'usage_summary' }> => ev.kind === 'usage_summary');
      assert.equal(summaries.length, 1);
      assert.equal(summaries[0].inputTokens, 300);
      assert.equal(summaries[0].outputTokens, 30);
      assert.equal(session.getHistory().at(-1)?.content, '1 2 3 END');
    } finally { await session.dispose(); }
  });

  test('a steer is refused outside a turn, for slash commands, and without the CLI lifecycle or withdrawal', async () => {
    const { session, child, query } = await newSession();
    try {
      assert.deepEqual(await session.steer('idle'), { accepted: false, reason: 'no_active_turn' });
      query.cancelAsyncMessage = async () => true;
      const turn = await runningTurn(session, child, ['interrupt_receipt_v1']);
      assert.deepEqual(await session.steer('x'), { accepted: false, reason: 'unsupported' }, 'no msg_lifecycle_v1');
      assert.deepEqual(await session.steer('/compact'), { accepted: false, reason: 'not_queued' });
      assert.deepEqual(await session.steer('   '), { accepted: false, reason: 'empty' });
      child.result();
      await turn.done;
      delete query.cancelAsyncMessage;
      const second = startTurn(session, 'second');
      await until(() => child.lines.length === 2, 'the second prompt');
      child.init();
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert.deepEqual(await session.steer('x'), { accepted: false, reason: 'unsupported' }, 'no cancel_async_message');
      child.result();
      await second.done;
      assert.equal(child.lines.length, 2, 'nothing was sent for a refused steer');
    } finally { await session.dispose(); }
  });

  test('Stop withdraws a queued steer before interrupting, and keeps the process', async () => {
    const { session, child, query } = await newSession();
    const calls: string[] = [];
    query.cancelAsyncMessage = async (uuid: string) => { calls.push(`cancel:${uuid}`); child.lifecycle(uuid, 'cancelled'); return true; };
    query.interrupt = async () => {
      calls.push('interrupt');
      setTimeout(() => child.result('error_during_execution'), 5);
      return { still_queued: [] };
    };
    try {
      const turn = await runningTurn(session, child);
      await session.steer('later');
      const steer = child.lines[1];
      child.lifecycle(steer.uuid, 'queued');
      const ack = await session.cancel();
      await turn.done;
      assert.deepEqual(calls, [`cancel:${steer.uuid}`, 'interrupt']);
      assert.equal(ack.source, 'native');
      assert.equal(ack.nativeMethod, 'SDK interrupt + result');
      assert.equal(turn.events.at(-1)?.kind === 'turn_end' && turn.events.at(-1)?.kind, 'turn_end');
      assert.deepEqual(turn.events.filter((ev) => ev.kind === 'turn_end'), [{ kind: 'turn_end', stopReason: 'cancelled' }]);
      assert.equal(child.killed, false);
    } finally { await session.dispose(); }
  });

  test('a failed result ends the turn with its error, and a consumer that stops there leaves nothing behind', async () => {
    const { session, child } = await newSession();
    const selfTurns: unknown[] = [];
    session.onSelfTurn((info: any) => { selfTurns.push(info); void (async () => { for await (const ev of info.events) void ev; })(); });
    try {
      const sent = child.lines.length;
      const events: NormalizedEvent[] = [];
      const first = (async () => {
        for await (const ev of session.send('first')) { events.push(ev); if (ev.kind === 'runtime_error') break; }
      })();
      await until(() => child.lines.length > sent, 'the prompt');
      child.init();
      child.send({ type: 'assistant', error: 'rate_limit', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: 'API Error: 429' }] } });
      child.send({ type: 'result', subtype: 'success', is_error: true, result: 'API Error: 429', usage: { input_tokens: 1, output_tokens: 1 } });
      await first;
      const error = events.find((ev) => ev.kind === 'runtime_error') as Extract<NormalizedEvent, { kind: 'runtime_error' }>;
      assert.equal(error.error, 'API Error: 429');
      assert.equal(error.category, 'capacity');
      assert.equal(session.getState(), 'idle');
      assert.equal(child.killed, false);

      const second = startTurn(session, 'second');
      await until(() => child.lines.length === 2, 'the second prompt');
      child.init();
      child.chunk('fine');
      child.result();
      await second.done;
      assert.deepEqual(second.events.filter((ev) => ev.kind === 'turn_end'), [{ kind: 'turn_end', stopReason: 'end_turn' }]);
      assert.equal(second.events.some((ev) => ev.kind === 'runtime_error'), false);
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(selfTurns.length, 0, 'the first turn\'s terminal frame did not start a self-turn');
    } finally { await session.dispose(); }
  });

  test('a Stop that ends in error_during_execution is a cancellation, not an error', async () => {
    const { session, child, query } = await newSession();
    query.interrupt = async () => {
      setTimeout(() => child.send({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Request was aborted'], usage: {} }), 5);
      return { still_queued: [] };
    };
    try {
      const turn = await runningTurn(session, child);
      await session.cancel();
      await turn.done;
      assert.equal(turn.events.some((ev) => ev.kind === 'runtime_error'), false);
      assert.deepEqual(turn.events.filter((ev) => ev.kind === 'turn_end'), [{ kind: 'turn_end', stopReason: 'cancelled' }]);
    } finally { await session.dispose(); }
  });

  test('Stop between a held result and the steer\'s turn withdraws the steer and ends the turn without an interrupt', async () => {
    const { session, child, query } = await newSession();
    let interrupted = false;
    query.cancelAsyncMessage = async (uuid: string) => { child.lifecycle(uuid, 'cancelled'); return true; };
    query.interrupt = async () => { interrupted = true; return { still_queued: [] }; };
    try {
      const turn = await runningTurn(session, child);
      await session.steer('later');
      child.lifecycle(child.lines[1].uuid, 'queued');
      child.result();
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(turn.events.some((ev) => ev.kind === 'turn_end'), false);
      const ack = await session.cancel();
      await turn.done;
      assert.equal(interrupted, false, 'the CLI was idle');
      assert.equal(ack.nativeMethod, 'SDK cancel_async_message');
      assert.deepEqual(turn.events.filter((ev) => ev.kind === 'turn_end'), [{ kind: 'turn_end', stopReason: 'cancelled' }]);
      assert.equal(session.getState(), 'idle');
      assert.equal(child.killed, false);
    } finally { await session.dispose(); }
  });

  test('Stop retires the process when a steer of the turn survives the interrupt', async () => {
    const { session, child, query } = await newSession();
    let uuid = '';
    query.cancelAsyncMessage = async () => false; // already taken for the next turn
    query.interrupt = async () => {
      setTimeout(() => child.result('error_during_execution'), 5);
      return { still_queued: [uuid] };
    };
    try {
      const turn = await runningTurn(session, child);
      await session.steer('later');
      uuid = child.lines[1].uuid;
      const ack = await session.cancel();
      await turn.done;
      assert.equal(ack.source, 'inferred');
      assert.equal(child.killed, true, 'a Stop must not let the steer run');
    } finally { await session.dispose(); }
  });

  test('the CLI dropping a held steer ends the turn with the held result', async () => {
    const { session, child, query } = await newSession();
    query.cancelAsyncMessage = async () => true;
    try {
      const turn = await runningTurn(session, child);
      await session.steer('later');
      child.result('success', { input_tokens: 7, output_tokens: 3 });
      await new Promise((resolve) => setTimeout(resolve, 20));
      child.lifecycle(child.lines[1].uuid, 'cancelled');
      await turn.done;
      const summary = turn.events.find((ev): ev is Extract<NormalizedEvent, { kind: 'usage_summary' }> => ev.kind === 'usage_summary');
      assert.equal(summary?.totalTokens, 10);
      assert.deepEqual(turn.events.filter((ev) => ev.kind === 'turn_end'), [{ kind: 'turn_end', stopReason: 'end_turn' }]);
    } finally { await session.dispose(); }
  });
});

describe('ClaudeSession compact', () => {
  beforeEach(() => { stubSpawn(); mock.restoreAll(); });
  afterEach(() => { restoreSpawn(); mock.restoreAll(); });

  test('/compact runs between turns and reports the context before and after', async () => {
    const { session, child } = await newSession();
    try {
      assert.deepEqual(await session.compact(), { started: false, detail: 'Claude has no conversation to compact yet.' });
      const turn = await runningTurn(session, child);
      assert.deepEqual(await session.compact(), { started: false, detail: 'Wait for the active turn to finish before compacting.' });
      child.result();
      await turn.done;
      const pending = session.compact('  keep the\n code word ');
      await until(() => child.lines.length === 2, 'the /compact message');
      assert.equal(child.lines[1].message.content, '/compact keep the code word');
      assert.equal(child.lines[1].priority, undefined);
      child.lifecycle(child.lines[1].uuid, 'started');
      child.send({ type: 'system', subtype: 'status', status: 'compacting' });
      child.send({ type: 'system', subtype: 'status', status: null, compact_result: 'success' });
      child.send({ type: 'system', subtype: 'init', session_id: 'ext-steer-1' });
      child.send({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 19_107, post_tokens: 4_174 } });
      child.send({ type: 'user', message: { role: 'user', content: 'This session is being continued…' }, isReplay: true });
      child.result('success', { input_tokens: 0, output_tokens: 0 });
      assert.deepEqual(await pending, { started: true, completed: true, detail: 'Compacted 19k → 4.2k tokens.' });
      assert.equal(session.getState(), 'idle');
      assert.deepEqual(session.getHistory().map((m) => m.content), ['first'], 'compaction adds nothing to the transcript');
    } finally { await session.dispose(); }
  });

  test('a failed /compact is not reported as started', async () => {
    const { session, child } = await newSession();
    try {
      const turn = await runningTurn(session, child);
      child.result();
      await turn.done;
      const pending = session.compact();
      await until(() => child.lines.length === 2, 'the /compact message');
      assert.equal(child.lines[1].message.content, '/compact');
      child.send({ type: 'system', subtype: 'status', status: 'compacting' });
      child.send({ type: 'system', subtype: 'status', status: null, compact_result: 'failed', compact_error: 'Not enough messages to compact.' });
      child.result('success', { input_tokens: 0, output_tokens: 0 });
      assert.deepEqual(await pending, { started: false, detail: 'Compaction failed: Not enough messages to compact.' });
      assert.equal(session.getState(), 'idle');
    } finally { await session.dispose(); }
  });

  test('an automatic compaction during a turn reaches the turn stream', async () => {
    const { session, child } = await newSession();
    try {
      const turn = await runningTurn(session, child);
      child.send({ type: 'system', subtype: 'status', status: 'compacting' });
      child.send({ type: 'system', subtype: 'status', status: null, compact_result: 'success' });
      child.send({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 180_000, post_tokens: 20_000 } });
      child.result();
      await turn.done;
      assert.deepEqual(turn.events.filter((ev) => ev.kind.startsWith('compaction')).map((ev) => ev.kind), ['compaction_start', 'compaction_end']);
    } finally { await session.dispose(); }
  });
});

describe('ClaudeSession warm-up', () => {
  beforeEach(() => { stubSpawn(); mock.restoreAll(); });
  afterEach(() => { restoreSpawn(); mock.restoreAll(); });

  test('MCP servers that failed during warm-up are reported by the first real turn', async () => {
    const { session, child } = await newSession();
    const mcpServers = [{ name: 'jira', status: 'failed', error: 'spawn ENOENT' }, { name: 'gh', status: 'needs-auth' }];
    const init = () => child.send({ type: 'system', subtype: 'init', session_id: 'ext-steer-1', capabilities: [], mcp_servers: mcpServers });
    try {
      const warm = session.warmInit();
      await until(() => child.lines.length === 1, 'the warm envelope');
      init();
      child.result();
      await warm;
      const turn = startTurn(session, 'hello');
      await until(() => child.lines.length === 2, 'the prompt');
      init();
      child.chunk('hi');
      child.result();
      await turn.done;
      const errors = turn.events.filter((ev) => ev.kind === 'mcp_server_error') as Array<Extract<NormalizedEvent, { kind: 'mcp_server_error' }>>;
      assert.deepEqual(errors.map((ev) => ev.serverName), ['jira', 'gh']);

      const again = startTurn(session, 'again');
      await until(() => child.lines.length === 3, 'the next prompt');
      init();
      child.result();
      await again.done;
      assert.equal(again.events.some((ev) => ev.kind === 'mcp_server_error'), false, 'reported once per process after the warm-up');
    } finally { await session.dispose(); }
  });
});

describe('ClaudeSession Stop, retirement and warm rebind', () => {
  beforeEach(() => { stubSpawn(); mock.restoreAll(); });
  afterEach(() => { restoreSpawn(); mock.restoreAll(); });

  test('Stop retires the process when the queued steer cannot be withdrawn, without an interrupt', async () => {
    const { session, child, query } = await newSession();
    const calls: string[] = [];
    query.cancelAsyncMessage = async () => { calls.push('cancel_async_message'); throw new Error('control channel closed'); };
    query.interrupt = async () => { calls.push('interrupt'); return { still_queued: [] }; };
    try {
      const turn = await runningTurn(session, child);
      assert.equal((await session.steer('later')).accepted, true);
      const ack = await session.cancel();
      await turn.done;
      assert.deepEqual(calls, ['cancel_async_message'], 'an interrupt would leave the steer to run after the Stop');
      assert.deepEqual(ack, { acknowledged: true, source: 'inferred', confidence: 'unknown', nativeMethod: 'SIGINT/SIGKILL' });
      assert.equal(child.killed, true);
      assert.deepEqual(turn.events.filter((ev) => ev.kind === 'turn_end'), [{ kind: 'turn_end', stopReason: 'cancelled' }]);
    } finally { await session.dispose(); }
  });

  test('a steer whose write fails is refused and leaves nothing for Stop to withdraw', async () => {
    const { session, child, query } = await newSession();
    const calls: string[] = [];
    query.cancelAsyncMessage = async () => { calls.push('cancel_async_message'); return true; };
    query.interrupt = async () => {
      calls.push('interrupt');
      setTimeout(() => child.result('error_during_execution'), 5);
      return { still_queued: [] };
    };
    try {
      const turn = await runningTurn(session, child);
      const transport = (session as any).transport;
      const send = transport.send;
      transport.send = () => { throw new Error('EPIPE'); };
      assert.deepEqual(await session.steer('later'), { accepted: false, reason: 'EPIPE' });
      transport.send = send;
      const ack = await session.cancel();
      await turn.done;
      assert.deepEqual(calls, ['interrupt']);
      assert.equal(ack.nativeMethod, 'SDK interrupt + result');
      assert.equal(child.killed, false, 'the confirmed interrupt keeps the process');
      assert.equal(session.getHistory().some((m) => m.content === 'later'), false);
    } finally { await session.dispose(); }
  });

  test('Stop with no turn running is unacknowledged and touches nothing', async () => {
    const { session, child, query } = await newSession();
    let interrupted = false;
    query.interrupt = async () => { interrupted = true; return { still_queued: [] }; };
    try {
      assert.deepEqual(await session.cancel(), { acknowledged: false, source: 'inferred', confidence: 'unknown' });
      assert.equal(interrupted, false);
      assert.equal(child.killed, false);
      assert.equal(session.getState(), 'idle');
    } finally { await session.dispose(); }
  });

  test('a consumer that stops reading a running turn retires its process', async () => {
    const { session, child } = await newSession();
    try {
      const events: NormalizedEvent[] = [];
      const sent = child.lines.length;
      const reading = (async () => {
        for await (const ev of session.send('first')) {
          events.push(ev);
          if (ev.kind === 'chunk') break;
        }
      })();
      await until(() => child.lines.length > sent, 'the prompt');
      child.init();
      child.chunk('partial');
      await reading;
      assert.equal(child.killed, true, 'nobody would see the rest of this turn, or answer what it asks');
      assert.notEqual(session.getState(), 'in_turn');
    } finally { await session.dispose(); }
  });

  test('a send while a failed process is still retiring waits for it, then restores the session', async () => {
    let releaseDispose!: () => void;
    const disposeHeld = new Promise<void>((resolve) => { releaseDispose = resolve; });
    let disposals = 0;
    const { session, child } = await newSession({
      mcpRegistry: {
        create: () => ({ slotId: `slot-${disposals}`, workspaceId: null }),
        dispose: async () => { disposals += 1; if (disposals === 1) await disposeHeld; },
        endpoint: (slotId: string) => ({ type: 'http' as const, url: `http://127.0.0.1:3000/api/mcp/${slotId}`, headers: [] }),
      },
    });
    try {
      const first: NormalizedEvent[] = [];
      const reading = (async () => {
        for await (const ev of session.send('first')) {
          first.push(ev);
          if (ev.kind === 'runtime_error') break;
        }
      })();
      await until(() => child.lines.length > 0, 'the prompt');
      child.init();
      await until(() => session.nativeSessionId === 'ext-steer-1', 'init');
      child.emit('error', new Error('stdout closed'));
      await reading;
      assert.ok(first.some((ev) => ev.kind === 'runtime_error'));

      const second = startTurn(session, 'second');
      await until(() => second.events.some((ev) => ev.kind === 'retry_start'), 'the wait notice');
      assert.deepEqual(second.events[0], { kind: 'retry_start', detail: 'Waiting for previous Claude task to stop' });
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(scriptedChildren.length, 1, 'no new process while the old one still holds its slot');
      releaseDispose();
      await until(() => scriptedChildren.length === 2, 'the restoring process');
      const restored = scriptedChildren[1];
      await until(() => restored.lines.length > 0, 'the second prompt');
      restored.init();
      restored.chunk('back');
      restored.result();
      await second.done;
      assert.deepEqual(second.events.filter((ev) => ev.kind === 'turn_end'), [{ kind: 'turn_end', stopReason: 'end_turn' }]);
      assert.equal(child.lines.some((line) => line.message?.content === 'second'), false, 'the old process never got the prompt');
    } finally { releaseDispose(); await session.dispose(); }
  });

  test('a Run host approval: refused with no turn, granted when answered, refused when the turn stops first', async () => {
    let slotOptions: Record<string, any> = {};
    const { session, child, query } = await newSession({
      mcpRegistry: {
        create: (_id: string, _cwd: string, _ownerUserId: string | null, opts: Record<string, any>) => {
          slotOptions = opts;
          return { slotId: 'slot-1', workspaceId: null };
        },
        dispose: async () => {},
        endpoint: (slotId: string) => ({ type: 'http' as const, url: `http://127.0.0.1:3000/api/mcp/${slotId}`, headers: [] }),
      },
    });
    query.interrupt = async () => { setTimeout(() => child.result('error_during_execution'), 5); return { still_queued: [] }; };
    const ask = slotOptions.askRunPermission as (tool: string, input: Record<string, unknown>) => Promise<boolean>;
    try {
      assert.equal(typeof ask, 'function', 'the slot carries the session approval');
      assert.equal(await Promise.race([ask('external_call_tool', { tool: 'x' }), new Promise((r) => setTimeout(() => r('waiting'), 500))]), false,
        'no turn is running, so nobody could answer');

      const turn = await runningTurn(session, child);
      const granted = ask('external_call_tool', { tool: 'search' });
      await until(() => turn.events.some((ev) => ev.kind === 'permission_request'), 'the approval card');
      const request = turn.events.find((ev): ev is Extract<NormalizedEvent, { kind: 'permission_request' }> => ev.kind === 'permission_request')!;
      session.respondToPermission(request.requestId, 'allow_once');
      assert.equal(await granted, true);

      const stopped = ask('external_call_tool', { tool: 'write' });
      await until(() => turn.events.filter((ev) => ev.kind === 'permission_request').length === 2, 'the second card');
      await Promise.race([session.cancel(), new Promise((r) => setTimeout(r, 2_000))]);
      assert.equal(await Promise.race([stopped, new Promise((r) => setTimeout(() => r('still pending'), 2_000))]), false,
        'a request pending at Stop is refused');
      await turn.done;
    } finally { await session.dispose(); }
  });

  test('a warm process takes the chat history it is handed, and refuses a new identity after its first turn', async () => {
    const { session, child } = await newSession({
      mcpRegistry: {
        create: () => ({ slotId: 'slot-1', workspaceId: null }),
        get: () => undefined,
        dispose: async () => {},
        endpoint: (slotId: string) => ({ type: 'http' as const, url: `http://127.0.0.1:3000/api/mcp/${slotId}`, headers: [] }),
      },
    });
    try {
      session.rebindIdentity('node-chat', 'node-chat', {
        replayHistory: [{ role: 'user', content: 'earlier question' }, { role: 'assistant', content: 'earlier answer' }],
      });
      assert.deepEqual(session.getHistory().map((m) => [m.role, m.content]),
        [['user', 'earlier question'], ['assistant', 'earlier answer']]);
      const turn = startTurn(session, 'now');
      await until(() => child.lines.length > 0, 'the prompt');
      child.init();
      child.chunk('ok');
      child.result();
      await turn.done;
      assert.equal(session.getHistory().length, 4);
      assert.throws(() => session.rebindIdentity('node-other', 'node-other'), /after first turn already sent/);
      assert.equal(session.id, 'node-chat');
    } finally { await session.dispose(); }
  });
});

/** The SDK's canUseTool, as the CLI asks it for a tool call. */
function askTool(child: any, toolName: string, input: Record<string, unknown>, toolUseId: string) {
  return child.spawnArgs.authorize(toolName, input, toolUseId, new AbortController().signal) as Promise<{ behavior: string; message?: string; updatedInput?: unknown }>;
}

function permissionRequests(events: NormalizedEvent[]) {
  return events.filter((ev): ev is Extract<NormalizedEvent, { kind: 'permission_request' }> => ev.kind === 'permission_request');
}

/** The promise's value, or a rejection naming what still hangs after `ms`. */
function settledWithin<T>(work: Promise<T>, what: string, ms = 1_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} still pending`)), ms); })])
    .finally(() => clearTimeout(timer));
}

describe('ClaudeSession model switch guards', () => {
  beforeEach(() => { stubSpawn(); mock.restoreAll(); });
  afterEach(() => { restoreSpawn(); mock.restoreAll(); });

  test('refused during a turn and after dispose; the same or an empty model sends no SDK control', async () => {
    const { session, child, query } = await newSession({ model: 'sonnet' });
    const models: string[] = [];
    query.setModel = async (model: string) => { models.push(model); };
    try {
      assert.equal(session.currentModelId, 'sonnet');
      await session.setModel('sonnet');
      await session.setModel('');
      assert.deepEqual(models, []);
      assert.equal(session.currentModelId, 'sonnet');
      const turn = await runningTurn(session, child);
      await assert.rejects(session.setModel('claude-sonnet-4-6'), /Cannot switch model during an active turn — cancel the turn first/);
      child.result();
      await turn.done;
      assert.deepEqual(models, []);
    } finally { await session.dispose(); }
    await assert.rejects(session.setModel('claude-sonnet-4-6'), /Cannot switch model on a disposed session/);
    assert.deepEqual(models, []);
    assert.equal(session.currentModelId, 'sonnet');
  });

  test('a switch the SDK never confirms times out, retires the process and keeps the old model', async (t) => {
    const { session, child, query } = await newSession({ model: 'sonnet' });
    query.setModel = () => new Promise<void>(() => {});
    try {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const switching = session.setModel('claude-sonnet-4-6');
      t.mock.timers.tick(10_000);
      t.mock.timers.reset();
      await assert.rejects(switching, /Claude model change timed out/);
      assert.equal(child.killed, true);
      assert.equal(session.currentModelId, 'sonnet');
      assert.equal(scriptedChildren.length, 1);
    } finally { await session.dispose(); }
  });
});

describe('ClaudeSession approvals at the SDK boundary', () => {
  const policy = require('../src/agents/permissionPolicy');
  const originalMode = policy.chatPermissionMode;
  beforeEach(() => { stubSpawn(); mock.restoreAll(); policy.chatPermissionMode = () => 'ask'; });
  afterEach(() => { restoreSpawn(); mock.restoreAll(); policy.chatPermissionMode = originalMode; });

  test('the host withdrawing a pending request removes it and denies the waiting canUseTool', async () => {
    const { session, child } = await newSession();
    try {
      const turn = await runningTurn(session, child);
      const pending = askTool(child, 'Bash', { command: 'ls' }, 'toolu_bash');
      await until(() => permissionRequests(turn.events).length === 1, 'the permission request');
      const [request] = permissionRequests(turn.events);
      assert.deepEqual([...(session as any).pendingPermissions.keys()], [request.requestId]);
      session.cancelPermission(request.requestId);
      assert.equal((session as any).pendingPermissions.size, 0);
      assert.deepEqual(await settledWithin(pending, 'canUseTool'), { behavior: 'deny', message: 'denied by user' });
      child.result();
      await turn.done;
    } finally { await session.dispose(); }
  });

  test('trusting the session for one request also allows the other pending request', async () => {
    const { session, child } = await newSession();
    try {
      const turn = await runningTurn(session, child);
      const bash = askTool(child, 'Bash', { command: 'ls' }, 'toolu_bash');
      const write = askTool(child, 'Write', { file_path: '/tmp/test-cwd/a.txt', content: 'A' }, 'toolu_write');
      await until(() => permissionRequests(turn.events).length === 2, 'both permission requests');
      const [first] = permissionRequests(turn.events);
      session.respondToPermission(first.requestId, 'allow_session');
      assert.deepEqual(await settledWithin(bash, 'Bash'), { behavior: 'allow', updatedInput: { command: 'ls' } });
      assert.deepEqual(await settledWithin(write, 'Write'), { behavior: 'allow', updatedInput: { file_path: '/tmp/test-cwd/a.txt', content: 'A' } });
      assert.equal((session as any).pendingPermissions.size, 0);
      child.result();
      await turn.done;
    } finally { await session.dispose(); }
  });

  test('the approval refuses a tool the Agent Run profile does not enable before asking the Run broker', async () => {
    const asked: string[] = [];
    const { session } = await newSession({
      toolProfile: { allowedToolNames: ['Read'] },
      permissionBroker: { requestPermission: async (request: { toolName: string }) => { asked.push(request.toolName); return 'allow'; } },
    });
    try {
      // canUseTool checks the profile first (authorizeSdkTool); the approval checks it again for its other callers.
      const approve = (session as any).makeOnApprove();
      assert.deepEqual(await approve({ toolName: 'Bash', input: { command: 'ls' }, toolUseId: 'toolu_bash' }),
        { behavior: 'deny', message: 'tool is not enabled for this Agent Run' });
      assert.deepEqual(asked, []);
      assert.deepEqual(await approve({ toolName: 'Read', input: { file_path: 'a.txt' }, toolUseId: 'toolu_read' }),
        { behavior: 'allow', updatedInput: { file_path: 'a.txt' } });
      assert.deepEqual(asked, ['read']);
    } finally { await session.dispose(); }
  });
});

describe('ClaudeSession background commands for the host', () => {
  beforeEach(() => { stubSpawn(); mock.restoreAll(); });
  afterEach(() => { restoreSpawn(); mock.restoreAll(); });

  /** A session whose background command reports reach a recording backgroundTasks port. */
  async function reportingSession() {
    const reports: Array<{ taskIds: string[]; controls: { output(id: string): Promise<unknown>; stop(id: string): Promise<void> } }> = [];
    const host = { ...michiTestHost(), backgroundTasks: {
      report: (_context: unknown, _source: string, tasks: readonly BackgroundTaskInfo[], controls: any) => {
        reports.push({ taskIds: tasks.map((task) => task.taskId), controls });
      },
      end: () => {},
    } };
    const scripted = await newSession({ options: claudeTestOptions({ host }) });
    scripted.child.send({ type: 'system', subtype: 'task_started', task_id: 'bash-1', tool_use_id: 'toolu_bash', task_type: 'local_bash', is_backgrounded: true, description: 'npm run build' });
    await until(() => reports.length > 0, 'the background command report');
    return { ...scripted, reports };
  }

  test('the host reads a command\'s output and stops it through the SDK controls the report carries', async () => {
    const { session, query, reports } = await reportingSession();
    const reads: string[] = [];
    const stops: string[] = [];
    query.getTaskOutput = async (taskId: string) => { reads.push(taskId); return { output: 'built\n', total_bytes: 4096, truncated: true }; };
    query.stopTask = async (taskId: string) => { stops.push(taskId); };
    try {
      assert.deepEqual(reports.map((report) => report.taskIds), [['bash-1']]);
      const { controls } = reports[0];
      assert.deepEqual(await controls.output('bash-1'), { output: 'built\n', totalBytes: 4096, truncated: true });
      query.getTaskOutput = async () => ({ output: 'abc', total_bytes: 'many' });
      assert.deepEqual(await controls.output('bash-1'), { output: 'abc', totalBytes: 3, truncated: false });
      await controls.stop('bash-1');
      assert.deepEqual(reads, ['bash-1']);
      assert.deepEqual(stops, ['bash-1']);
    } finally { await session.dispose(); }
  });

  test('reading or stopping fails without a running process or the SDK\'s output control', async () => {
    const { session, query, reports } = await reportingSession();
    const { controls } = reports[0];
    delete query.getTaskOutput;
    await assert.rejects(controls.output('bash-1'), /^Error: This Claude version cannot read task output$/);
    let stopped = 0;
    query.getTaskOutput = async () => ({ output: 'late' });
    query.stopTask = async () => { stopped += 1; };
    await session.dispose();
    await assert.rejects(controls.output('bash-1'), /^Error: Claude is not running$/);
    await assert.rejects(controls.stop('bash-1'), /^Error: Claude is not running$/);
    assert.equal(stopped, 0);
  });
});
