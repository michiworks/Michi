import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encodePaneId, type AttentionLevel, type PaneTarget } from 'michi-shared';
import { closeDb, getDb, initDb } from '../src/services/db';
import { AttentionFeed } from '../src/services/attention/attentionFeed';
import { ATTENTION_MAX_AGE_MS, AttentionService } from '../src/services/attention/attentionService';
import { subscribeChatBlockSubmitted } from '../src/services/attentionSignals';
import { recordBlockSubmission } from '../src/services/pages/blockSubmissions';
import { CHAT_BLOCK_WAIT_MAX_AGE_MS } from '../src/services/pages/chatBlockWait';
import { collect, completeTurn, completeTurnShowingBlocks, done, ev, manualClock, records, turnStart } from './helpers/attentionHarness';

// A turn that ends with a form, poll, choice or buttons waiting on the user
// (pages/chatBlockWait.ts) raises the "needs your input" question an
// ask_user request raises, instead of a completion; the card's answer or
// skip and a new turn end it, and it outlives a restart and the day other
// records expire after while the card still waits.

const LOCAL = 'local-user';
let dir: string;
let previousData: string | undefined;
let previousCloud: string | undefined;
let detach: Array<() => void> = [];

const FORM = { id: 'cb-form', type: 'form', title: 'Trip', prompt: 'Plan it', fields: [{ key: 'city', label: 'City', type: 'text' }] };
const POLL = { id: 'cb-poll', type: 'poll', question: 'When?', options: ['Mon', 'Tue'] };
const STAT = { id: 'cb-stat', type: 'stat', label: 'Nights', value: '3' };

function setup(options: { level?: () => AttentionLevel; sweepIntervalMs?: number } = {}) {
  const clock = manualClock();
  const feed = new AttentionFeed(() => clock.now());
  const shown = new Set<string>();
  const errors: unknown[] = [];
  const service = new AttentionService({
    presence: { isTargetVisibleInFocusedWindow: (owner: string, target: PaneTarget) => shown.has(`${owner}|${encodePaneId(target)}`) },
    feed, clock, level: options.level, sweepIntervalMs: options.sweepIntervalMs, onError: (_message, error) => errors.push(error),
  });
  service.start();
  // As server.ts subscribes it.
  const unsubscribe = subscribeChatBlockSubmitted((event) => service.chatBlockSubmitted(event));
  detach.push(() => {
    unsubscribe();
    service.stop();
    assert.deepEqual(errors, [], 'the service reported no failure');
  });
  const show = (owner: string, nodeId: string) => shown.add(`${owner}|${encodePaneId({ kind: 'node', nodeId })}`);
  return { clock, feed, service, show };
}

/** A turn on `nodeId` whose reply shows `blocks`, observed from its start to its end; returns the reply's id. */
function cardTurn(service: AttentionService, nodeId: string, workspaceId: string, turnId: string, blocks: unknown[]): string {
  service.observeChatEvent(turnStart(nodeId, turnId));
  const replyId = completeTurnShowingBlocks(nodeId, workspaceId, turnId, blocks);
  service.observeChatEvent(done(nodeId, turnId));
  return replyId;
}

function answer(nodeId: string, messageId: string, blockId: string, options: { owner?: string; workspaceId?: string; skip?: boolean } = {}) {
  recordBlockSubmission({
    workspaceId: options.workspaceId ?? 'ws-a', ownerUserId: options.owner ?? LOCAL, host: { kind: 'chat', nodeId, messageId }, blockId,
    signature: 'sig-1', value: options.skip ? { skipped: true } : { city: 'Kyoto' }, text: options.skip ? '' : 'Plan it: Kyoto',
  });
}

const rows = () => records().map((row) => [row.key, row.fact, row.kind, row.reason, row.status, row.resolve_reason]);

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** A skip stored where no event reached this process (another process wrote it). */
function storedSkip(nodeId: string, messageId: string, blockId: string): void {
  getDb().prepare(`INSERT INTO block_submissions(owner_user_id,workspace_id,host_key,node_id,message_id,block_id,signature,value,text,submitted_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(LOCAL, 'ws-a', `chat:${nodeId}:${messageId}`, nodeId, messageId, blockId, 'sig-1', '{"skipped":true}', '', 9);
}

beforeEach(() => {
  previousData = process.env.MICHI_DATA_DIR;
  previousCloud = process.env.MICHI_CLOUD;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-attention-chat-blocks-'));
  process.env.MICHI_DATA_DIR = dir;
  delete process.env.MICHI_CLOUD;
  closeDb();
  initDb();
  const workspace = getDb().prepare('INSERT INTO workspaces(id,name,owner_user_id,created_at,updated_at) VALUES (?,?,?,1,1)');
  workspace.run('ws-a', 'Alice', 'alice');
  workspace.run('ws-b', 'Bob', 'bob');
  const node = getDb().prepare("INSERT INTO nodes(id,workspace_id,kind,status,title,created_at) VALUES (?,?,'chat','idle',?,1)");
  node.run('n-1', 'ws-a', 'Plan the trip');
  node.run('n-2', 'ws-a', 'Pick a day');
  node.run('n-b', 'ws-b', 'Bob thread');
});

afterEach(() => {
  for (const fn of detach.reverse()) fn();
  detach = [];
  closeDb();
  if (previousData === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = previousData;
  if (previousCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = previousCloud;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('a turn that ends with a card waiting on the user', () => {
  test('raises a question, not a completion, also with its pane on screen, and "Only when something needs me" lets it through', () => {
    const { clock, feed, service, show } = setup({ level: () => 'approval-only' });
    const window = collect(feed, LOCAL);
    show(LOCAL, 'n-1');
    const replyId = cardTurn(service, 'n-1', 'ws-a', 't1', [FORM]);
    clock.advance(1_000);
    assert.deepEqual(rows(), [['node:n-1', `blocks:${encodeURIComponent(replyId)}`, 'needs_input', 'question', 'active', null]],
      'the card can be scrolled out of a visible pane: windows decide whether to show it');
    const [notification] = window.of('attention_notification');
    assert.deepEqual([notification.title, notification.body, service.desktopAccepts(notification)], ['Agent needs your input', 'Trip', true]);
    service.observeChatEvent(done('n-1', 't1'));
    clock.advance(1_000);
    assert.equal(records().length, 1, 'the same fact twice is one record');
    service.presenceChanged(LOCAL);
    assert.equal(records()[0].status, 'active', 'showing it does not answer it');
  });

  test('a reply that only shows figures is a completion as before', () => {
    const { clock, service } = setup({ level: () => 'approval-only' });
    cardTurn(service, 'n-1', 'ws-a', 't1', [STAT]);
    clock.advance(1_000);
    assert.deepEqual(rows(), [['node:n-1', 'completion:1', 'finished', 'completed', 'active', null]]);
    assert.equal(service.desktopAccepts(service.snapshot(LOCAL)[0]), false);
  });
});

describe('ending the wait', () => {
  test('skipping the card answers it, though it sends nothing; answering one block of two leaves the question', () => {
    const { clock, service } = setup();
    const skipped = cardTurn(service, 'n-1', 'ws-a', 't1', [FORM]);
    const both = cardTurn(service, 'n-2', 'ws-a', 't2', [FORM, POLL]);
    clock.advance(1_000);
    answer('n-1', skipped, 'cb-form', { skip: true });
    answer('n-2', both, 'cb-form');
    assert.deepEqual(records().map((row) => [row.key, row.status, row.resolve_reason]),
      [['node:n-1', 'resolved', 'answered'], ['node:n-2', 'active', null]]);
    answer('n-2', both, 'cb-poll');
    assert.deepEqual(records().map((row) => [row.key, row.status, row.resolve_reason]),
      [['node:n-1', 'resolved', 'answered'], ['node:n-2', 'resolved', 'answered']]);
  });

  test('a message written in the chat starts a turn that makes it stale; a card answered within the delay raises nothing', () => {
    const { clock, service } = setup();
    cardTurn(service, 'n-1', 'ws-a', 't1', [FORM]);
    clock.advance(1_000);
    service.observeChatEvent(turnStart('n-1', 't2'));
    assert.deepEqual(rows(), [['node:n-1', records()[0].fact, 'needs_input', 'question', 'resolved', 'stale']]);

    // The card stores its answer, then sends it: the answer's turn starts within the delay.
    const quick = cardTurn(service, 'n-2', 'ws-a', 't3', [POLL]);
    answer('n-2', quick, 'cb-poll');
    service.observeChatEvent(turnStart('n-2', 't4'));
    clock.advance(1_000);
    assert.equal(records().length, 1, 'nothing for n-2');
  });

  test('it outlives a restart while the card waits, and resolves at one once it no longer does', () => {
    const first = setup();
    const replyId = cardTurn(first.service, 'n-1', 'ws-a', 't1', [FORM]);
    first.service.observeChatEvent(ev('user_input_request', { nodeId: 'n-2', chatId: 'n-2', turnId: 't2', requestId: 1, questions: [{ id: 'q', question: 'Which branch?', options: [] }] }));
    first.clock.advance(1_000);
    for (const fn of detach.splice(0)) fn();
    setup();
    assert.deepEqual(records().map((row) => [row.key, row.reason, row.status, row.resolve_reason]),
      [['node:n-1', 'question', 'active', null], ['node:n-2', 'question', 'resolved', 'stale']],
      'an ask_user question died with its turn; the card is stored with its reply');
    for (const fn of detach.splice(0)) fn();
    // Skipped while no backend listened: the next start finds nothing waiting.
    storedSkip('n-1', replyId, 'cb-form');
    setup();
    assert.deepEqual(records().map((row) => [row.key, row.status, row.resolve_reason]),
      [['node:n-1', 'resolved', 'stale'], ['node:n-2', 'resolved', 'stale']]);
  });
});

describe('a day and a month on', () => {
  test('it outlives the day other records expire after, while its card waits; the sweep checks it against the card', () => {
    const { clock, feed, service } = setup();
    const window = collect(feed, LOCAL);
    const replyId = cardTurn(service, 'n-1', 'ws-a', 't1', [FORM]);
    service.observeChatEvent(turnStart('n-2', 't2'));
    completeTurn('n-2', 'ws-a', 't2');
    service.observeChatEvent(done('n-2', 't2'));
    clock.advance(1_000);
    clock.advance(ATTENTION_MAX_AGE_MS + HOUR);
    assert.deepEqual(records().map((row) => [row.key, row.kind, row.status, row.resolve_reason]),
      [['node:n-1', 'needs_input', 'active', null], ['node:n-2', 'finished', 'expired', 'expired']]);
    assert.deepEqual(window.of('attention_resolved').map((frame) => frame.target.nodeId), ['n-2']);
    // The next morning the card is still there to answer; skipped where no event reached this process, the next sweep ends it.
    storedSkip('n-1', replyId, 'cb-form');
    clock.advance(10 * 60_000);
    assert.deepEqual(records().map((row) => [row.key, row.status, row.resolve_reason])[0], ['node:n-1', 'resolved', 'stale']);
  });

  test('an unanswered card\'s question expires once the card is abandoned, when Today lets it go', () => {
    const { clock, feed, service } = setup({ sweepIntervalMs: HOUR });
    const window = collect(feed, LOCAL);
    cardTurn(service, 'n-1', 'ws-a', 't1', [FORM]);
    clock.advance(1_000);
    clock.advance(CHAT_BLOCK_WAIT_MAX_AGE_MS - DAY);
    assert.equal(records()[0].status, 'active');
    clock.advance(2 * DAY);
    assert.deepEqual(records().map((row) => [row.status, row.resolve_reason]), [['expired', 'expired']]);
    assert.deepEqual(window.of('attention_resolved').map((frame) => frame.reason), ['expired']);
  });
});

describe('a send_to_thread exchange', () => {
  test('a card in a turn that hands its task on still asks the user, where a plain reply there calls no one', () => {
    const { clock, service } = setup();
    getDb().prepare("INSERT INTO nodes(id,workspace_id,kind,status,title,created_at) VALUES ('n-3','ws-a','chat','idle','Peer',1)").run();
    // As attentionWakeChains.test.ts sets one up: the sender's turn asked n-3 with wake, and that wake is still open.
    const handOff = (nodeId: string, turnId: string, blocks?: unknown[]) => {
      service.observeChatEvent(turnStart(nodeId, turnId));
      getDb().prepare(`INSERT INTO thread_message_wakes (target_turn_id, requested_turn_id, owner_user_id, workspace_id,
          caller_node_id, caller_turn_id, target_node_id, hop, state, created_at, updated_at)
        VALUES (?, ?, NULL, 'ws-a', ?, ?, 'n-3', 1, 'pending', 1, 1)`).run(`peer-${turnId}`, `reply-${turnId}`, nodeId, turnId);
      const replyId = blocks ? completeTurnShowingBlocks(nodeId, 'ws-a', turnId, blocks) : null;
      if (!blocks) completeTurn(nodeId, 'ws-a', turnId);
      service.observeChatEvent(done(nodeId, turnId));
      return replyId;
    };
    const replyId = handOff('n-1', 't1', [FORM]);
    handOff('n-2', 't2');
    clock.advance(1_000);
    assert.deepEqual(rows(), [['node:n-1', `blocks:${encodeURIComponent(replyId!)}`, 'needs_input', 'question', 'active', null]]);
    assert.equal(service.desktopAccepts(service.snapshot(LOCAL)[0]), true, 'it may call the user from a quit app too');
  });

  test('a card in a thread message turn that showed nothing else still asks the user, though the turn counts no completion', () => {
    const { clock, service } = setup();
    const message = { threadMessage: { fromNodeId: 'n-2', fromTitle: 'Peer', hop: 1 } };
    service.observeChatEvent(turnStart('n-1', 't1', message));
    const replyId = completeTurnShowingBlocks('n-1', 'ws-a', 't1', [POLL], message);
    service.observeChatEvent(done('n-1', 't1'));
    clock.advance(1_000);
    assert.deepEqual(rows(), [['node:n-1', `blocks:${encodeURIComponent(replyId)}`, 'needs_input', 'question', 'active', null]]);
    const facts = getDb().prepare("SELECT completion_seq FROM nodes WHERE id = 'n-1'").get() as { completion_seq: number };
    assert.equal(facts.completion_seq, 0, 'a silent collaboration turn: not unread');
    // A later silent turn's done does not raise the earlier reply's card again.
    service.observeChatEvent(turnStart('n-1', 't2', message));
    completeTurn('n-1', 'ws-a', 't2', message);
    service.observeChatEvent(done('n-1', 't2'));
    clock.advance(1_000);
    assert.deepEqual(rows().map((row) => [row[1], row[4], row[5]]), [[`blocks:${encodeURIComponent(replyId)}`, 'resolved', 'stale']]);
  });
});

describe('owners', () => {
  test('in the cloud the record is the workspace owner\'s, and only their answer ends it', () => {
    process.env.MICHI_CLOUD = '1';
    const { clock, feed, service } = setup();
    const alice = collect(feed, 'alice');
    const bob = collect(feed, 'bob');
    const replyId = cardTurn(service, 'n-b', 'ws-b', 't1', [FORM]);
    clock.advance(1_000);
    assert.equal(alice.of('attention_notification').length, 0);
    assert.deepEqual(bob.of('attention_notification').map((item) => [item.reason, item.target.nodeId]), [['question', 'n-b']]);
    // A row of another owner for the same reply (the API refuses to write one) is not bob's answer.
    getDb().prepare(`INSERT INTO block_submissions(owner_user_id,workspace_id,host_key,node_id,message_id,block_id,signature,value,text,submitted_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run('alice', 'ws-b', `chat:n-b:${replyId}`, 'n-b', replyId, 'cb-form', 'sig-a', '{}', '', 9);
    service.chatBlockSubmitted({ workspaceId: 'ws-b', nodeId: 'n-b', messageId: replyId, blockId: 'cb-form' });
    assert.equal(records()[0].status, 'active');
    answer('n-b', replyId, 'cb-form', { owner: 'bob', workspaceId: 'ws-b' });
    assert.deepEqual(records().map((row) => [row.owner_user_id, row.status, row.resolve_reason]), [['bob', 'resolved', 'answered']]);
  });

  test('an answer to another reply\'s card leaves this one waiting', () => {
    const { clock, service } = setup();
    completeTurn('n-2', 'ws-a', 't0');
    const replyId = cardTurn(service, 'n-1', 'ws-a', 't1', [FORM]);
    clock.advance(1_000);
    service.chatBlockSubmitted({ workspaceId: 'ws-a', nodeId: 'n-1', messageId: `${replyId}-other`, blockId: 'cb-form' });
    service.chatBlockSubmitted({ workspaceId: 'ws-a', nodeId: 'n-2', messageId: replyId, blockId: 'cb-form' });
    assert.deepEqual(records().map((row) => [row.key, row.status]), [['node:n-1', 'active']]);
  });
});
