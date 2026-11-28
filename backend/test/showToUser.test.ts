/**
 * show_to_user (agents/showToUser.ts): what the agent shows the user from a
 * turn their view folds. Its text is checked, and the call is refused in a
 * turn whose answer the user reads as it is (services/collaborationTurn.ts):
 * a person's turn, a multi-model plan's step, a Companion follow-up, a
 * scheduled job's run, a turn without a user message. A thread message and a
 * thread reply are folded, and so is an automatic continuation of one. Served the same way over MCP and on Pi.
 */
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { closeDb, getDb, initDb } from '../src/services/db';
import { SHOW_TO_USER_MAX_CHARS, showToUserTool } from '../src/agents/showToUser';
import { McpSlotRegistry, buildMcpServerForSlot } from '../src/services/mcpServer';
import { buildPiTools } from '../src/agents/pi/piTools';
import { loadPiTypebox } from '../src/agents/pi/piAi';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { chatOwner } from './helpers/owners';

let dir: string;
let previousData: string | undefined;
let seq = 0;

beforeEach(() => {
  previousData = process.env.MICHI_DATA_DIR;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-show-to-user-'));
  process.env.MICHI_DATA_DIR = dir;
  closeDb();
  initDb();
  getDb().prepare("INSERT INTO workspaces(id,name,owner_user_id,created_at,updated_at) VALUES ('ws','Work',NULL,1,1)").run();
  chat('n-chat');
  seq = 0;
});

afterEach(() => {
  closeDb();
  if (previousData === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = previousData;
  fs.rmSync(dir, { recursive: true, force: true });
});

function chat(nodeId: string, scheduledOnlyJobId: string | null = null): void {
  const db = getDb();
  db.prepare('INSERT INTO trees(id,workspace_id,root_node_id,name,last_active_at,created_at) VALUES (?,?,?,NULL,1,1)')
    .run(`t-${nodeId}`, 'ws', nodeId);
  db.prepare("INSERT INTO nodes(id,workspace_id,tree_id,kind,status,scheduled_only_job_id,created_at) VALUES (?,?,?,'chat','idle',?,1)")
    .run(nodeId, 'ws', `t-${nodeId}`, scheduledOnlyJobId);
}

/**
 * A turn as chatHub stores it: its user message with this metadata (none: a
 * turn without a user message), the messages steered into it, then its reply.
 */
function turn(turnId: string, metadata: Record<string, unknown> | null | 'no-message',
  opts: { nodeId?: string; status?: string; steers?: Array<Record<string, unknown> | null> } = {}): void {
  const db = getDb();
  const nodeId = opts.nodeId ?? 'n-chat';
  const userId = metadata === 'no-message' ? null : `${turnId}-u`;
  const message = db.prepare('INSERT INTO messages(id,node_id,role,content,seq,created_at,metadata) VALUES (?,?,?,?,?,?,?)');
  if (userId) message.run(userId, nodeId, 'user', 'hi', seq++, seq, metadata ? JSON.stringify(metadata) : null);
  (opts.steers ?? []).forEach((steer, index) =>
    message.run(`${turnId}-s${index}`, nodeId, 'user', 'also this', seq++, seq, steer ? JSON.stringify(steer) : null));
  message.run(`${turnId}-a`, nodeId, 'assistant', '', seq++, seq, null);
  db.prepare(`INSERT INTO turns(turn_id,node_id,user_message_id,assistant_message_id,status,started_at,updated_at)
    VALUES (?,?,?,?,?,?,?)`).run(turnId, nodeId, userId, `${turnId}-a`, opts.status ?? 'active', seq, seq);
}

const text = (result: { content: Array<{ text: string }> }) => result.content.map((part) => part.text).join('');
const show = (turnId: string | undefined, args: unknown = { text: 'The build on your phone needs a retest.' }) =>
  showToUserTool({ nodeId: 'n-chat', turnId }, args);

function assertShown(result: ReturnType<typeof showToUserTool>, label: string): void {
  assert.equal(result.isError, undefined, `${label}: ${text(result)}`);
  assert.equal(text(result), 'Shown to the user.', label);
}

function assertNotFolded(result: ReturnType<typeof showToUserTool>, label: string): void {
  assert.equal(result.isError, true, label);
  assert.match(text(result), /^NOT_FOLDED: the user reads this turn's answer as it is: answer directly instead\./, label);
}

const THREAD = { threadMessage: { fromNodeId: 'n-other', fromTitle: 'Research', hop: 1 } };

describe('the text', () => {
  test('is required, trimmed and not empty', () => {
    turn('t-1', THREAD);
    for (const args of [undefined, null, {}, { text: 7 }, { text: '' }, { text: ' \n\t ' }]) {
      const result = showToUserTool({ nodeId: 'n-chat', turnId: 't-1' }, args);
      assert.equal(result.isError, true, JSON.stringify(args));
      assert.match(text(result), /^INVALID_ARGUMENT: text (is required|is empty)/, JSON.stringify(args));
    }
    assertShown(show('t-1', { text: '  Done: retest on the device.  ' }), 'padded');
  });

  test(`is at most ${SHOW_TO_USER_MAX_CHARS} characters once trimmed`, () => {
    turn('t-1', THREAD);
    assertShown(show('t-1', { text: `  ${'x'.repeat(SHOW_TO_USER_MAX_CHARS)}  ` }), 'at the cap');
    const over = show('t-1', { text: 'x'.repeat(SHOW_TO_USER_MAX_CHARS + 1) });
    assert.equal(over.isError, true);
    assert.match(text(over), new RegExp(`^INVALID_ARGUMENT: text is ${SHOW_TO_USER_MAX_CHARS + 1} characters; at most ${SHOW_TO_USER_MAX_CHARS}\\.`));
  });
});

describe('the turn', () => {
  test('a thread message and a thread reply are folded: the call is shown', () => {
    turn('t-message', THREAD, { status: 'completed' });
    turn('t-reply', { threadMessage: { fromNodeId: 'n-other', kind: 'reply', hop: 2 } }, { status: 'completed' });
    for (const turnId of ['t-message', 't-reply']) assertShown(show(turnId), turnId);
  });

  test('a turn the person started, or one whose answer the user opens or started, is refused', () => {
    chat('n-scheduled-only', 'job-2');
    turn('t-person', null, { status: 'completed' });
    turn('t-typed', { quotedText: 'from a page' }, { status: 'completed' });
    turn('t-plan', { threadMessage: { fromNodeId: 'n-other', plan: { runId: 'mm-1', step: 'answer' } } }, { status: 'completed' });
    turn('t-plan-unread', { threadMessage: { fromNodeId: 'n-other', plan: { step: 'unknown' } } }, { status: 'completed' });
    turn('t-companion', { threadMessage: { fromNodeId: 'n-companion' }, companionSend: { via: 'card' } }, { status: 'completed' });
    turn('t-wake', 'no-message', { status: 'completed' });
    turn('t-scheduled', { scheduledJobId: 'job-1' });
    turn('t-scheduled-only', { scheduledJobId: 'job-2' }, { nodeId: 'n-scheduled-only' });
    for (const turnId of ['t-person', 't-typed', 't-plan', 't-plan-unread', 't-companion', 't-wake', 't-scheduled']) {
      assertNotFolded(show(turnId), turnId);
    }
    assertNotFolded(showToUserTool({ nodeId: 'n-scheduled-only', turnId: 't-scheduled-only' }, { text: 'x' }), 'Scheduled-only run');
    // A refusal shows nothing, whatever the text.
    assertNotFolded(show('t-person', { text: 'x'.repeat(10) }), 'valid text');
  });

  test('a message a person steered into a folded turn makes it theirs; one Michi sent does not', () => {
    turn('t-steered', THREAD, { steers: [{ steered: true }] });
    turn('t-steered-plain', THREAD, { steers: [null], status: 'completed' });
    turn('t-relayed', THREAD, { steers: [{ steered: true, threadMessage: { fromNodeId: 'n-third' } }], status: 'completed' });
    assertNotFolded(show('t-steered'), 'a person steered');
    assertNotFolded(show('t-steered-plain'), 'a steer without metadata is a person\'s');
    assertShown(show('t-relayed'), 'a relayed message steered in');
  });

  test('an automatic continuation counts as the turn it continues', () => {
    turn('t-message', THREAD, { status: 'completed' });
    turn('t-person', null, { status: 'completed' });
    const continuing = (fromTurnId: string, n: number) => ({ autoContinue: { n, of: 3, reason: 'max_tokens', fromTurnId } });
    turn('t-cont-1', continuing('t-message', 1), { status: 'completed' });
    turn('t-cont-2', continuing('t-cont-1', 2));
    turn('t-cont-person', continuing('t-person', 1), { status: 'completed' });
    assertShown(show('t-cont-2'), 'two continuations of a thread message');
    assertNotFolded(show('t-cont-person'), 'a continuation of the person\'s turn');
  });

  test('without a turn id the chat\'s running turn decides', () => {
    turn('t-person', null, { status: 'completed' });
    turn('t-message', THREAD);
    assertShown(show(undefined), 'running thread message');
    getDb().prepare("UPDATE turns SET status = 'completed' WHERE turn_id = 't-message'").run();
    turn('t-person-2', null);
    assertNotFolded(show(undefined), 'running person turn');
  });

  test('a turn Michi cannot read lets the call through', () => {
    assertShown(show(undefined), 'no running turn');
    assertShown(show('t-missing'), 'unknown turn');
    assertShown(showToUserTool({ nodeId: null, turnId: 't-missing' }, { text: 'x' }), 'no chat');
    turn('t-gone', THREAD);
    getDb().prepare("DELETE FROM messages WHERE id = 't-gone-u'").run();
    assertShown(show('t-gone'), 'its message is gone');
    closeDb();
    assertShown(show('t-gone'), 'no database');
  });
});

describe('served to the runtimes', () => {
  const callbacks = { onSpawnBranches: async () => [], onSaveArtifact: () => null, onUpdateArtifact: () => null };

  test('over MCP the slot names the chat and its running turn', async (t) => {
    turn('t-person', null, { status: 'completed' });
    turn('t-message', THREAD);
    let active: string = 't-message';
    const slot = new McpSlotRegistry().create('show-to-user', dir, null, {
      ...callbacks,
      owner: chatOwner('n-chat'),
      getActivePageTurnAttribution: () => ({ turnId: active, assistantId: `${active}-a` }),
    } as never, { nodeId: 'n-chat', workspaceId: 'ws' });
    const server = buildMcpServerForSlot(slot);
    const client = new Client({ name: 'show-to-user', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    t.after(async () => { await client.close(); await server.close(); });
    await server.connect(a);
    await client.connect(b);
    const call = async () => await client.callTool({ name: 'show_to_user', arguments: { text: 'Retest on the device.' } }) as never;
    assertShown(await call(), 'thread message turn');
    active = 't-person';
    assertNotFolded(await call(), 'the person\'s turn');
  });

  test('on Pi, for a chat only', async (t) => {
    turn('t-message', THREAD);
    configureRuntimeDeps({
      historyStore: { getNode: () => null, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null } as never,
      agentConfig: { getAgentConfig: () => ({ runtime: 'pi', provider: 'x', modelByRuntime: {}, reasoningByRuntime: {} }),
        resolveModel: () => '', resolveReasoning: () => undefined } as never,
      dataDir: dir,
    });
    t.after(() => __resetRuntimeDeps());
    const Type = (await loadPiTypebox()).Type;
    const opts = {
      bridge: {} as never, cwd: dir, parentChatId: 'p', workspaceId: 'ws', enableFollowUps: false,
      imageQuota: { usedBytes: 0, limitBytes: 1 } as never, seenPaths: new Set<string>(), Type,
      getActivePageTurnAttribution: () => ({ turnId: 't-message', assistantId: 't-message-a' }),
    };
    const tool = buildPiTools({ ...opts, owner: chatOwner('n-chat') }).find((candidate) => candidate.name === 'show_to_user');
    assert.ok(tool, 'a chat has show_to_user');
    const result = await tool.execute('call-1', { text: 'Retest on the device.', __tool_use_purpose: 'tell the user' });
    assertShown(result, 'Pi');
    assert.equal(buildPiTools(opts).some((candidate) => candidate.name === 'show_to_user'), false, 'no chat, no tool');
  });
});
