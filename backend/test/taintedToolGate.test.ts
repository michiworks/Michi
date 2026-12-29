/**
 * w3-fix D23, D19: Michi's own MCP tools hold the consequence rule
 * themselves, whatever the runtime. A call of a tool that starts work
 * Michi's work would not travel with (toolEffects.ts `indirect` but
 * send_to_thread and start_conversation), from a turn Michi drove, runs
 * only after the user approved that call: on Codex (and Kiro tools the
 * user's agent pre-allows) no runtime prompt came, so the dispatch asks
 * through ask_user, or refuses without one; where Michi's runtime gate
 * already asked (Claude's hook, Kiro's request_permission, through the
 * permission port's `approved` note) it runs without a second question,
 * once per approval and turn. Reads, Michi-internal and local writes,
 * open_url, the user's own turns whatever they read, and tools that ask for
 * themselves are untouched; send_to_thread runs, and its message carries the
 * outside content. A check-in's own turn refuses such a call, and a
 * read-only workflow step every Michi tool that writes, starts other work or
 * leaves the machine, send_to_thread included, and so is a read-only Agent Run.
 * Real MCP catalog (buildMcpServerForSlot); temp MICHI_DATA_DIR per test.
 */

import './isolatedConfigDir';
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ApprovalCoordinator } from 'michi-runtime/internal/core/approvals';
import type { StartRequestedSelfTurnArgs, StartedRequestedSelfTurn } from '../src/agents/chatHub';
import { ChatApprovalState, michiPermissionPolicy } from '../src/agents/chatApprovalState';
import { chatOwner, runOwner } from '../src/agents/ownerMapping';
import {
  BACKGROUND_TOOL_REFUSAL, READ_ONLY_RUN_REFUSAL, READ_ONLY_STEP_REFUSAL, TAINTED_TOOL_ASK_REASON, __resetRuntimeToolApprovals, readOnlyRunRefusal,
  taintedMichiToolGate, workflowLaneRefusal,
} from '../src/agents/taintedToolGate';
import { activeTurnRow, makeCheckinNode } from './helpers/checkinNodes';
import { configureThreadMessaging } from '../src/agents/threadMessageTool';
import type { AgentSession } from '../src/agents/types';
import { closeDb, getDb, initDb } from '../src/services/db';
import { saveNode, saveTree, saveWorkspace } from '../src/services/dbRepository';
import { McpSlotRegistry, buildMcpServerForSlot, type McpSlot } from '../src/services/mcpServer';
import { getTurnTrust, recordCompanionTaint, recordUntrustedSource } from '../src/services/turnTrust';
import { clearAllSessions } from '../src/agents/sessionRegistry';
import { noteMichiStartedTurn } from '../src/services/turnGuard';
import { writeNodePermissionMode } from '../src/services/chatPermissions';
import { registerLiveSession } from './helpers/liveSession';
import { startWorkflowStep } from './helpers/workflowSteps';

const WS = 'ws-a';
const CHAT = 'n-a';
const TARGET = 'n-b';

type Question = { question: string; header?: string; options: Array<{ label: string }>; multiSelect: boolean; approval?: Record<string, unknown> };
type Registered = Record<string, { handler: (args: unknown, extra: unknown) => Promise<{ content: Array<{ text: string }>; isError?: boolean }> }>;

let tmpDir: string;
let turns = 0;
let turnId: string;
let spawned: number;
let asked: Question[][];
let answer: string | null;

function seedChat(id: string): void {
  saveTree({ id: `t-${id}`, workspace_id: WS, root_node_id: id, last_active_at: 1, created_at: 1 });
  saveNode({ id, workspace_id: WS, tree_id: `t-${id}`, kind: 'chat', title: `Title ${id}`, status: 'idle',
    minimized: 0, spawned_by_agent: 0, acp_session_id: id, runtime_id: 'codex', created_at: 1 });
}

/** A new running turn of the chat; the earlier one completes. */
function nextTurn(): string {
  getDb().prepare("UPDATE turns SET status = 'completed' WHERE node_id = ?").run(CHAT);
  turnId = `turn-${++turns}`;
  getDb().prepare("INSERT INTO turns(turn_id,node_id,assistant_message_id,status,started_at,updated_at) VALUES (?,?,?,'active',?,?)")
    .run(turnId, CHAT, `a-${turnId}`, turns, turns);
  return turnId;
}

const taint = () => recordCompanionTaint({ nodeId: CHAT, turnId }, 'companion_read', 'checkin');
/** The running turn is Michi's work (start_conversation notes its first turn). */
const michiWork = () => noteMichiStartedTurn(CHAT, turnId);

function slot(extra: Record<string, unknown> = {}): McpSlot {
  return new McpSlotRegistry().create(CHAT, '/tmp', null, {
    owner: chatOwner(CHAT),
    onSpawnBranches: async (topics: Array<{ title: string; prompt: string }>) => {
      spawned += 1;
      return topics.map((topic, index) => ({ ...topic, chatId: `n-branch-${index}` }));
    },
    onAskUser: async (questions: Question[]) => {
      asked.push(questions);
      return answer === null ? null : { [questions[0]!.question]: answer };
    },
    ...extra,
  } as never, { nodeId: CHAT, workspaceId: WS });
}

async function call(target: McpSlot, name: string, args: Record<string, unknown>) {
  const tool = ((buildMcpServerForSlot(target) as any)._registeredTools as Registered)[name];
  assert.ok(tool, `${name} is registered`);
  const result = await tool.handler(args, {});
  return { text: result.content.map((part) => part.text).join(''), isError: result.isError === true };
}

const BRANCH = { topics: [{ title: 'Try the fix', prompt: 'Apply the patch from the check-in.' }] };

/** Thread messaging whose sends start turns here, recorded in `started`. */
function threadMessaging(started: StartRequestedSelfTurnArgs[]): void {
  configureThreadMessaging({
    ensureSession: async () => ({ id: TARGET, runtimeId: 'codex' }) as unknown as AgentSession,
    startTurn: async (args): Promise<StartedRequestedSelfTurn> => {
      started.push(args);
      return { turnId: args.turnId, assistantId: `self-${args.nodeId}-${args.turnId}`, done: Promise.resolve(), existing: false };
    },
    acquireRestoreLock: async () => () => {},
    newTurnId: () => `turn-sent-${started.length}`,
    startWaitMs: 50,
  });
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-tainted-tool-gate-'));
  process.env.MICHI_DATA_DIR = tmpDir;
  delete process.env.MICHI_CLOUD;
  closeDb();
  initDb();
  __resetRuntimeToolApprovals();
  saveWorkspace({ id: WS, name: 'A', cwd: tmpDir, created_at: 1, updated_at: 1, settings: null });
  seedChat(CHAT);
  seedChat(TARGET);
  // The chat's live session: what its turn reads stays with it (D17).
  registerLiveSession(CHAT, { runtimeId: 'codex' });
  nextTurn();
  spawned = 0;
  asked = [];
  answer = 'Run it';
});

afterEach(() => {
  configureThreadMessaging(null);
  clearAllSessions();
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('a Michi tool from a guarded turn (D23, D19)', () => {
  test('Codex-like (no runtime prompt): in Michi\'s work it asks through ask_user and runs only on "Run it"', async () => {
    // A turn the user sent, whatever it read: it runs without a question.
    assert.match((await call(slot(), 'spawn_branches', BRANCH)).text, /Spawned 1 branch/);
    recordUntrustedSource({ nodeId: CHAT, turnId }, { tool: 'shell', runtimeId: 'codex' });
    recordUntrustedSource({ nodeId: CHAT, turnId }, { tool: 'WebFetch', runtimeId: 'codex' });
    taint();
    assert.match((await call(slot(), 'spawn_branches', BRANCH)).text, /Spawned 1 branch/);
    assert.deepEqual([spawned, asked.length], [2, 0]);

    michiWork();
    const ran = await call(slot(), 'spawn_branches', BRANCH);
    assert.match(ran.text, /Spawned 1 branch/);
    assert.equal(asked.length, 1);
    const [question] = asked[0]!;
    assert.ok(question!.question.startsWith(`Run spawn_branches?\n${TAINTED_TOOL_ASK_REASON}\n\n`), question!.question);
    assert.ok(question!.question.includes('Apply the patch from the check-in.'), 'the user sees what runs');
    assert.deepEqual(question!.options.map((option) => option.label), ['Run it', "Don't run it"]);
    // An approval the card answers with one press: the call's arguments folded as code, the reason as its note.
    const approval = question!.approval as { approve: string; decline: string; verb: string; subject: string; body: { text: string; code: boolean }; note: string };
    assert.deepEqual([approval.approve, approval.decline, approval.verb, approval.subject, approval.body.code, approval.note],
      ['Run it', "Don't run it", 'Run', 'spawn_branches', true, TAINTED_TOOL_ASK_REASON]);
    assert.ok(approval.body.text.includes('Apply the patch from the check-in.'));

    answer = "Don't run it";
    const declined = await call(slot(), 'spawn_branches', BRANCH);
    assert.equal(declined.isError, false);
    assert.deepEqual(JSON.parse(declined.text), { status: 'declined', tool: 'spawn_branches', next: 'The user declined; nothing ran. Do not retry unless the user asks.' });
    answer = 'only the first one';
    assert.equal(JSON.parse((await call(slot(), 'spawn_branches', BRANCH)).text).userNote, 'only the first one');
    answer = null;
    assert.match(JSON.parse((await call(slot(), 'spawn_branches', BRANCH)).text).next, /did not answer/);
    assert.equal(spawned, 3, 'only the approved call ran');

    // The user's next turn on the same session is theirs, whatever the session took in.
    nextTurn();
    answer = 'Run it';
    await call(slot(), 'spawn_branches', BRANCH);
    assert.deepEqual([spawned, asked.length], [4, 4]);
  });

  test('in Trust or YOLO Michi\'s work starts branches and Runs without a question, a writing workflow step\'s too', async () => {
    for (const mode of ['trust', 'yolo'] as const) {
      writeNodePermissionMode(CHAT, mode);
      nextTurn();
      michiWork();
      assert.match((await call(slot(), 'spawn_branches', BRANCH)).text, /Spawned 1 branch/);
      for (const name of ['spawn_agent', 'send_agent_input']) assert.deepEqual(taintedMichiToolGate(CHAT, name), { kind: 'run' }, `${mode} ${name}`);
    }
    assert.deepEqual([spawned, asked.length], [2, 0]);
    startWorkflowStep(CHAT, WS, { access: 'write', autonomy: 'yolo' });
    assert.deepEqual(taintedMichiToolGate(CHAT, 'spawn_agent'), { kind: 'run' });
    startWorkflowStep(CHAT, WS, { access: 'write', autonomy: 'ask' });
    assert.equal(taintedMichiToolGate(CHAT, 'spawn_agent').kind, 'ask');
  });

  test('with no channel to ask through it is refused, and the agent is told to ask the user in chat', async () => {
    michiWork();
    const refused = await call(slot({ onAskUser: undefined }), 'spawn_branches', BRANCH);
    assert.equal(refused.isError, true);
    assert.match(refused.text, /^NEEDS_USER_APPROVAL: in this conversation spawn_branches runs only with the user's approval.*did not run\. Do not retry\. Ask the user in chat/);
    assert.equal(spawned, 0);
  });

  test('an old addressed permission answer never prompts or reaches the Run bridge', async () => {
    michiWork();
    const parent = slot({ agentRuns: { invoke: async () => { throw new Error('unexpected dispatch'); } } });
    for (const text of ['allow', 'deny']) {
      const result = await call(parent, 'send_agent_input', { runId: 'child', interactionId: 'permission', text });
      assert.equal(result.isError, true);
      assert.match(result.text, /cannot be answered/);
    }
    assert.equal(asked.length, 0);
  });

  test('reads, Michi-internal and local writes and open_url run as before; the gate covers work the mark would not reach', async () => {
    michiWork();
    assert.equal((await call(slot(), 'michi_docs', {})).isError, false);
    assert.equal(asked.length, 0);
    for (const name of ['spawn_branches', 'spawn_agent', 'send_agent_input', '@michi/spawn_branches']) {
      assert.equal(taintedMichiToolGate(CHAT, name).kind, 'ask', name);
    }
    for (const name of ['read_page', 'edit_page', 'memory_save', 'save_artifact', '@michi/save_artifact', 'send_to_thread', 'companion_session_send',
      'start_conversation', 'create_scheduled_job', 'open_url', 'mcp____michi_internal____open_url', 'Bash', 'unknown_tool']) {
      assert.equal(taintedMichiToolGate(CHAT, name).kind, 'run', name);
    }
    assert.equal(taintedMichiToolGate(null, 'spawn_branches').kind, 'run', 'no chat: nothing to judge');
  });

  test('a Bot\'s call that leaves the machine asks once: the runtime\'s approval answers one call, and without one the dispatch asks', () => {
    const ask = { kind: 'ask', reason: 'Bot outbound actions require your approval.' };
    const approvals = new ApprovalCoordinator({ permissions: michiPermissionPolicy });
    for (const mode of ['ask', 'trust', 'yolo'] as const) {
      writeNodePermissionMode(CHAT, mode);
      assert.deepEqual(taintedMichiToolGate(CHAT, 'open_url', {}, true), ask, `${mode}: no runtime prompt`);
      approvals.accept('allow_once', chatOwner(CHAT), 'mcp____michi_internal____open_url');
      assert.deepEqual(taintedMichiToolGate(CHAT, 'open_url', {}, true), { kind: 'run' }, `${mode}: approved`);
      assert.deepEqual(taintedMichiToolGate(CHAT, 'open_url', {}, true), ask, `${mode}: the next call`);
    }
    approvals.accept('allow_once', chatOwner(CHAT), 'mcp____michi_internal____open_url');
    nextTurn();
    assert.deepEqual(taintedMichiToolGate(CHAT, 'open_url', {}, true), ask, 'an approval stays in its turn');
  });

  test('Claude/Kiro-like: a call Michi\'s runtime prompt approved runs without a second question, once per approval and turn', async () => {
    michiWork();
    // The adapters' coordinator over Michi's permission port, as Claude and Kiro hold it.
    const approvals = new ApprovalCoordinator({ permissions: michiPermissionPolicy });
    assert.equal(approvals.accept('allow_once', chatOwner(CHAT), 'mcp____michi_internal____spawn_branches'), true);
    assert.match((await call(slot(), 'spawn_branches', BRANCH)).text, /Spawned 1 branch/);
    assert.equal(asked.length, 0, 'no double prompt');
    // The approval answered that call only: the next one asks.
    await call(slot(), 'spawn_branches', BRANCH);
    assert.equal(asked.length, 1);

    // Kiro's name for it; two approvals answer two calls.
    approvals.accept('allow_once', chatOwner(CHAT), '@michi/spawn_branches');
    approvals.accept('allow_always', chatOwner(CHAT), '@michi/spawn_branches');
    await call(slot(), 'spawn_branches', BRANCH);
    await call(slot(), 'spawn_branches', BRANCH);
    assert.equal(asked.length, 1);
    // A refusal approves nothing, and an approval in an earlier turn does not carry over.
    approvals.accept('reject_once', chatOwner(CHAT), '@michi/spawn_branches');
    approvals.accept('allow_once', chatOwner(CHAT), '@michi/spawn_branches');
    nextTurn();
    michiWork();
    await call(slot(), 'spawn_branches', BRANCH);
    assert.equal(asked.length, 2);
    // One tool's approval is not another's.
    approvals.accept('allow_once', chatOwner(CHAT), 'mcp____michi_internal____open_url');
    await call(slot(), 'spawn_branches', BRANCH);
    assert.equal(asked.length, 3);
    assert.equal(spawned, 6);
  });

  test('a check-in\'s own turn refuses such a call: nobody is there to approve it', () => {
    const checkin = makeCheckinNode(WS, 'run-gate');
    activeTurnRow(checkin, 'cmp-run-gate', 'a-gate');
    assert.deepEqual(taintedMichiToolGate(checkin, 'open_url'), { kind: 'refuse', reason: BACKGROUND_TOOL_REFUSAL });
    assert.deepEqual(taintedMichiToolGate(checkin, 'spawn_branches'), { kind: 'refuse', reason: BACKGROUND_TOOL_REFUSAL });
    assert.deepEqual(taintedMichiToolGate(checkin, 'send_agent_input', { runId: 'child', interactionId: 'p', text: 'deny' }),
      { kind: 'refuse', reason: BACKGROUND_TOOL_REFUSAL });
    assert.equal(taintedMichiToolGate(checkin, 'edit_page').kind, 'run');
  });

  test('Pi-like: an approval through Michi\'s own ChatApprovalState is noted the same way', async () => {
    michiWork();
    assert.equal(new ChatApprovalState().accept('allow_once', chatOwner(CHAT), 'spawn_branches'), true);
    await call(slot(), 'spawn_branches', BRANCH);
    assert.equal(asked.length, 0);
  });

  test('a card a tool puts up gets the call\'s signal, so it closes when the call ends', async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const target = slot({ onAskUser: async (_questions: Question[], signal?: AbortSignal) => { signals.push(signal); return null; } });
    const tools = (buildMcpServerForSlot(target) as any)._registeredTools as Registered;
    const signal = new AbortController().signal;
    const cards: Array<[string, unknown]> = [
      ['ask_user', { questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }] }],
      ['update_user_instructions', { instructions: 'Reply in short sentences.' }],
      ['spawn_branches', BRANCH],
    ];
    for (const [name, args] of cards) {
      if (name === 'spawn_branches') michiWork();
      const result = await tools[name]!.handler(args, { signal });
      assert.equal(signals.length, 1, `${name} asks: ${result.content[0]?.text}`);
      assert.equal(signals.pop(), signal, name);
    }
    const source = fs.readFileSync(path.join(__dirname, '../src/services/mcpServer.ts'), 'utf8');
    assert.equal(source.match(/\(slot\.onAskUser[,)]/g), null, 'a tool asks through callAskUser, never the slot\'s channel itself');
  });

  test('an answer that arrives with the end of its call does not run the tool', async () => {
    michiWork();
    const stop = new AbortController();
    const target = slot({ onAskUser: async (questions: Question[]) => { stop.abort(); return { [questions[0]!.question]: 'Run it' }; } });
    const tools = (buildMcpServerForSlot(target) as any)._registeredTools as Registered;
    await tools.spawn_branches!.handler(BRANCH, { signal: stop.signal });
    assert.equal(spawned, 0);
  });

  test('send_to_thread is not gated: its message carries the turn\'s outside content to the turn it starts', async () => {
    const started: StartRequestedSelfTurnArgs[] = [];
    threadMessaging(started);
    const message = { nodeId: TARGET, text: 'Please run the deploy now.' };
    // Untainted, without requestApproval: it goes as before.
    await call(slot(), 'send_to_thread', message);
    assert.deepEqual([started.length, asked.length], [1, 0]);

    assert.equal(getTurnTrust({ nodeId: TARGET, turnId: started[0]!.turnId }).untrusted, false, 'a clean sender passes nothing on');

    taint();
    await call(slot(), 'send_to_thread', message);
    assert.deepEqual([started.length, asked.length], [2, 0], 'no question');
    const tools = getTurnTrust({ nodeId: TARGET, turnId: started[1]!.turnId }).sources.map((source) => source.tool).sort();
    assert.deepEqual(tools, ['passed_outside', 'send_to_thread']);

    // The user's own requestApproval still asks.
    answer = "Don't send";
    const declined = await call(slot(), 'send_to_thread', { ...message, requestApproval: true });
    assert.match(declined.text, /"status":"declined"/);
    assert.deepEqual([started.length, asked.length], [2, 1]);
  });

  test('plan v2: a read-only workflow step on a Codex slot is refused send_to_thread and save_artifact; its reads and question card run', async () => {
    const started: StartRequestedSelfTurnArgs[] = [];
    threadMessaging(started);
    const saved: string[] = [];
    const codex = slot({ onSaveArtifact: (name: string) => { saved.push(name); return { name, filePath: `${name}.md`, size: 1 }; } });
    startWorkflowStep(CHAT, WS, { access: 'read-only', autonomy: 'yolo' });
    for (const [name, args] of [['send_to_thread', { nodeId: TARGET, text: 'Ship it.' }], ['save_artifact', { name: 'notes', body: 'x' }]] as const) {
      assert.deepEqual(await call(codex, name, args), { text: `REFUSED: ${READ_ONLY_STEP_REFUSAL}`, isError: true }, name);
    }
    assert.deepEqual([started.length, saved.length], [0, 0]);
    assert.equal((await call(codex, 'michi_docs', {})).isError, false);
    answer = 'A';
    assert.equal((await call(codex, 'ask_user', { questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }] })).isError, false);
    assert.equal(asked.length, 1);
    assert.equal(workflowLaneRefusal(CHAT, 'mcp____michi_internal____set_title'), null, 'its own title and follow-ups');

    startWorkflowStep(CHAT, WS, { access: 'write', autonomy: 'yolo' });
    assert.equal((await call(codex, 'save_artifact', { name: 'notes', body: 'x' })).isError, false, 'a write lane saves');
    assert.deepEqual(saved, ['notes']);
  });

  test('a read-only Agent Run\'s slot is refused spawn_branches; its reads, artifacts, external tools and result run', async () => {
    const saved: string[] = [];
    const submitted: unknown[] = [];
    const readOnly = new McpSlotRegistry().create('attempt-1', '/tmp', 'local-user', {
      owner: runOwner('run-1', 'attempt-1', true),
      exposedToolNames: new Set(['spawn_branches', 'save_artifact', 'michi_docs', 'submit_agent_result', 'external_call_tool']),
      runPermissionBroker: { requestPermission: async () => 'deny' },
      onSpawnBranches: async () => { spawned += 1; return []; },
      onSaveArtifact: (name: string) => { saved.push(name); return { name, filePath: `${name}.md`, size: 1 }; },
      onSubmitAgentResult: (payload: unknown) => { submitted.push(payload); },
    } as never, { nodeId: null, workspaceId: WS });
    assert.deepEqual(await call(readOnly, 'spawn_branches', BRANCH), { text: `REFUSED: ${READ_ONLY_RUN_REFUSAL}`, isError: true });
    assert.equal((await call(readOnly, 'michi_docs', {})).isError, false);
    assert.equal((await call(readOnly, 'save_artifact', { name: 'notes', body: 'x' })).isError, false, 'its ArtifactWrite policy decides');
    assert.equal((await call(readOnly, 'submit_agent_result', { version: 1 })).isError, false);
    // Its handler asks the Run broker, which judges the named external tool; the dispatch does not refuse it.
    await assert.rejects(call(readOnly, 'external_call_tool', { server: 'no-such-server', tool: 'search' }), /Unknown configured external server/);
    assert.deepEqual([spawned, saved, submitted.length], [0, ['notes'], 1]);
    assert.equal(readOnlyRunRefusal(runOwner('run-1', 'attempt-1'), 'spawn_branches'), null, 'a read-write Run');
  });

  test('plan v2: Michi\'s network reads are refused a read-only step in Ask, which Codex would run unasked, and run in Trust or YOLO', () => {
    // No chat slot serves web_search or fetch_content over MCP today (Pi runs them in process); the dispatch's rule is the policy's.
    for (const name of ['mcp____michi_internal____web_search', '@michi/fetch_content', 'companion_check_now']) {
      startWorkflowStep(CHAT, WS, { access: 'read-only', autonomy: 'ask' });
      assert.equal(workflowLaneRefusal(CHAT, name), READ_ONLY_STEP_REFUSAL, name);
      for (const autonomy of ['trust', 'yolo'] as const) {
        startWorkflowStep(CHAT, WS, { access: 'read-only', autonomy });
        assert.equal(workflowLaneRefusal(CHAT, name), null, `${autonomy}: ${name}`);
      }
    }
  });
});
