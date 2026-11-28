/**
 * D1 over a real ChatHub and SQLite: an Agent Run wake turn keeps its prompt
 * as its user message (DurableMessageMetadata.agentRunWake), and that message
 * is Michi's, never the person's:
 * - the row is stored with its metadata at begin, and a restart that marks the
 *   turn interrupted keeps it, so Resume can carry the turn on;
 * - a followed work conversation stays Michi's: the turn guard still reads it
 *   as Michi-driven, and the Companion does not see the user take it over;
 * - typed-text and memory extraction read none of it as the person's words;
 * - the turn takes no completion_seq (conversation feed) and, as while it
 *   stored no message, sends no page manifest.
 */
import './isolatedConfigDir';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DurableMessageMetadata } from 'michi-shared';
import { ChatHub } from '../src/agents/chatHub';
import type { AgentSession } from '../src/agents/types';
import type { NormalizedEvent } from '../src/services/chatEvents';
import { michiWorkerState } from '../src/services/companion/sources/michi';
import { closeDb, getDb, initDb } from '../src/services/db';
import { recoverInterruptedTurns } from '../src/services/dbRepository';
import { readExtractionTurn } from '../src/services/memory/extractionRun';
import { relayedInput } from '../src/services/memory/typedText';
import { isMichiWorkConversation, turnGuard, type TurnGuard } from '../src/services/turnGuard';
import { chatOwner } from './helpers/owners';

const PROMPT = 'Background Agent work reached its Watch condition.\n\nRun IDs: run-1';
const WAKE: DurableMessageMetadata = { agentRunWake: { kind: 'end', runIds: ['run-1'] } };

let tmpDir: string;
let hub: ChatHub;
let manifests: string[];
const guards = new Map<string, TurnGuard>();

function session(nodeId: string, wait?: Promise<void>): AgentSession {
  return {
    id: nodeId, nativeSessionId: `native-${nodeId}`, runtimeId: 'codex', currentModelId: 'test-model', owner: chatOwner(nodeId),
    getHistory: () => [], getPendingAssistant: () => undefined, cancel() {},
    async *send(text: string): AsyncIterableIterator<NormalizedEvent> {
      guards.set(text, turnGuard(nodeId));
      yield { kind: 'chunk', text: 'The Run finished.' };
      if (wait) await wait;
      yield { kind: 'turn_end', stopReason: 'end_turn' };
    },
  } as unknown as AgentSession;
}

function seedChat(nodeId: string): void {
  getDb().prepare("INSERT INTO nodes (id,workspace_id,kind,status,created_at) VALUES (?, 'ws', 'chat', 'idle', 1)").run(nodeId);
}

/** A conversation Michi started (start_conversation) and follows. */
function makeWorkConversation(nodeId: string): void {
  getDb().prepare(`INSERT INTO companion_delegations (id, workspace_id, node_id, title, created_at, state, origin)
    VALUES (?, 'ws', ?, 'Work', 1, 'following', 'start_conversation')`).run(`d-${nodeId}`, nodeId);
}

const userRow = (nodeId: string, content: string) => getDb().prepare("SELECT id, metadata FROM messages WHERE node_id = ? AND role = 'user' AND content = ?")
  .get(nodeId, content) as { id: string; metadata: string | null } | undefined;
const turnRow = (turnId: string) => getDb().prepare('SELECT * FROM turns WHERE turn_id = ?').get(turnId) as Record<string, unknown>;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-run-wake-message-'));
  process.env.MICHI_DATA_DIR = tmpDir;
  closeDb();
  initDb();
  getDb().prepare("INSERT INTO workspaces (id,name,cwd,created_at,updated_at) VALUES ('ws','Workspace',?,1,1)").run(tmpDir);
  manifests = [];
  guards.clear();
  hub = new ChatHub({
    retentionMs: 10, titleGenerator: null, memoryInjector: null,
    pageManifestBuilder: ({ turnId }) => { manifests.push(String(turnId)); return ''; },
  });
});

afterEach(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('an Agent Run wake turn\'s message', () => {
  test('is stored as Michi\'s: the work conversation stays Michi\'s, memory reads none of it, no feed seq, no page manifest', async () => {
    seedChat('w1');
    makeWorkConversation('w1');
    const first = await hub.startTurn({ chatId: 'w1', nodeId: 'w1', turnId: 'user-1', text: 'Do the task', session: session('w1'), humanOrigin: true });
    await first.done;
    manifests.length = 0;

    const wake = await hub.startRequestedSelfTurn({
      chatId: 'w1', nodeId: 'w1', turnId: 'agent-watch-1', text: PROMPT, displayText: PROMPT, userMetadata: WAKE, session: session('w1'),
    });
    await wake.done;

    const row = userRow('w1', PROMPT);
    assert.ok(row, 'the prompt is the turn\'s user message');
    assert.deepEqual(JSON.parse(row.metadata ?? '{}').agentRunWake, WAKE.agentRunWake);
    const turn = turnRow('agent-watch-1');
    assert.equal(turn.user_message_id, row.id);
    assert.equal(turn.status, 'completed');
    assert.equal(turn.completion_seq, null, 'not conversation input');
    assert.deepEqual(manifests, [], 'a wake turn sends no page manifest');

    assert.equal(guards.get(PROMPT)?.michiDriven, true, 'the wake turn keeps the work conversation\'s rules');
    assert.equal(isMichiWorkConversation('w1'), true);
    assert.equal(michiWorkerState('w1')?.userTookOver, false, 'the Companion does not see the user take it over');

    assert.equal(relayedInput(row.metadata), true);
    assert.equal(readExtractionTurn({
      turnId: 'agent-watch-1', nodeId: 'w1', userMessageId: row.id, assistantMessageId: String(turn.assistant_message_id), completedAt: Number(turn.completed_at),
    }, 'local'), null, 'memory reads no words of the person in it');

    // The person's own message there still takes the conversation over.
    for (let i = 0; i < 50 && hub.isBusy('w1'); i++) await new Promise((resolve) => setImmediate(resolve));
    const second = await hub.startTurn({ chatId: 'w1', nodeId: 'w1', turnId: 'user-2', text: 'Let me take over', session: session('w1'), humanOrigin: true });
    await second.done;
    assert.equal(isMichiWorkConversation('w1'), false);
  });

  test('a requested turn that keeps another kind of message still gets the page manifest', async () => {
    seedChat('c1');
    const started = await hub.startRequestedSelfTurn({
      chatId: 'c1', nodeId: 'c1', turnId: 'self-scheduled', text: 'Run the report', displayText: 'Run the report',
      userMetadata: { scheduledJobId: 'job-1' }, session: session('c1'),
    });
    await started.done;
    assert.deepEqual(manifests, ['self-scheduled']);
  });

  test('a restart that interrupts the wake turn keeps its prompt for Resume', async () => {
    seedChat('p1');
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const wake = await hub.startRequestedSelfTurn({
      chatId: 'p1', nodeId: 'p1', turnId: 'agent-watch-2', text: PROMPT, displayText: PROMPT, userMetadata: WAKE, session: session('p1', held),
    });
    for (let i = 0; i < 50 && !guards.has(PROMPT); i++) await new Promise((resolve) => setImmediate(resolve));
    assert.ok(guards.has(PROMPT), 'the prompt was sent');
    assert.equal(turnRow('agent-watch-2').status, 'active');

    // What boot does to every active turn.
    assert.equal(recoverInterruptedTurns(), 1);
    assert.equal(turnRow('agent-watch-2').status, 'error');
    const row = userRow('p1', PROMPT);
    assert.ok(row, 'the prompt is still there');
    assert.equal(turnRow('agent-watch-2').user_message_id, row.id);
    assert.deepEqual(JSON.parse(row.metadata ?? '{}').agentRunWake, WAKE.agentRunWake);

    release();
    await wake.done.catch(() => {});
  });
});
