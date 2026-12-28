import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { CHAT_BLOCK_TYPES, CHAT_INTERACTIVE_BLOCK_TYPES, CHAT_SENT_BY_MICHI_KEYS } from 'michi-shared';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, getDb, initDb } from '../src/services/db';
import { subscribeChatBlockSubmitted, type ChatBlockSubmitted } from '../src/services/attentionSignals';
import { BlockSubmissionExistsError, recordBlockSubmission } from '../src/services/pages/blockSubmissions';
import { chatBlockAsk, chatBlockWaitSummary, conversationShowsCardSql, replyShowsCardSql } from '../src/services/pages/chatBlockWait';
import { createPage } from '../src/services/pages/repository';
import { seedConversation, type SeedTurn } from './helpers/homeConversations';

// Whether a conversation waits on the user's answer to a chat block
// (services/pages/chatBlockWait.ts): its latest reply's form, poll, choice or
// buttons with no submission and no user message after the reply. Cloud
// mode, so owners are compared exactly; one test reads a desktop workspace.

let dir: string;
let previousData: string | undefined;
let previousCloud: string | undefined;

beforeEach(() => {
  previousData = process.env.MICHI_DATA_DIR;
  previousCloud = process.env.MICHI_CLOUD;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-chat-block-wait-'));
  process.env.MICHI_DATA_DIR = dir;
  process.env.MICHI_CLOUD = '1';
  closeDb();
  initDb();
  const insert = getDb().prepare('INSERT INTO workspaces(id,name,owner_user_id,created_at,updated_at) VALUES (?,?,?,1,1)');
  insert.run('ws', 'Trips', 'alice');
  insert.run('ws-2', 'Other', 'alice');
  insert.run('ws-bob', 'Bob', 'bob');
});

afterEach(() => {
  closeDb();
  if (previousData === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = previousData;
  if (previousCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = previousCloud;
  fs.rmSync(dir, { recursive: true, force: true });
});

const FORM = { id: 'cb-form', type: 'form', title: 'Trip', prompt: 'Plan it', fields: [{ key: 'city', label: 'City', type: 'text' }] };
const POLL = { id: 'cb-poll', type: 'poll', question: 'When?', options: ['Mon', 'Tue'] };
const ACTIONS = { id: 'cb-actions', type: 'actions', buttons: [{ label: 'Book it', prompt: 'Book the hotel' }] };
const STAT = { id: 'cb-stat', type: 'stat', label: 'Nights', value: '3' };

/** A reply's stored blocks: a lead-in, then one show_blocks set. */
const shows = (blocks: unknown[], title?: string) => [
  { id: 'b0', kind: 'answer', rawText: 'Before I plan:' },
  { id: 'b1', kind: 'blocks', blocks, ...(title ? { title } : {}), fallbackText: 'Trip details' },
];

function chat(nodeId: string, turns: Array<Partial<SeedTurn>>, extra: { workspaceId?: string; userMessageAt?: number } = {}): void {
  seedConversation({
    nodeId, workspaceId: extra.workspaceId ?? 'ws', userMessageAt: extra.userMessageAt,
    turns: turns.map((turn, index) => ({ status: 'completed' as const, startedAt: 1_000 * (index + 1), ...turn })),
  });
}

/** The reply of a seeded conversation's turn (seedConversation's ids). */
const reply = (nodeId: string, turn = 0) => `${nodeId}-t${turn}-a`;

function submit(nodeId: string, blockId: string, options: { owner?: string; workspaceId?: string; signature?: string; value?: unknown; text?: string } = {}) {
  return recordBlockSubmission({
    workspaceId: options.workspaceId ?? 'ws', ownerUserId: options.owner ?? 'alice', host: { kind: 'chat', nodeId, messageId: reply(nodeId) },
    blockId, signature: options.signature ?? 'sig-1', value: options.value ?? { city: 'Kyoto' }, text: options.text ?? 'Plan it: Kyoto',
  });
}

/** A submission row written past the API's host checks, as a stale or foreign row would sit in the table. */
function storedRow(nodeId: string, blockId: string, owner: string, workspaceId: string): void {
  getDb().prepare(`INSERT INTO block_submissions(owner_user_id,workspace_id,host_key,node_id,message_id,block_id,signature,value,text,submitted_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(owner, workspaceId, `chat:${nodeId}:${reply(nodeId)}`, nodeId, reply(nodeId), blockId, 'sig-x', '{}', '', 9);
}

const waitingOn = (nodeId: string, owner = 'alice') => chatBlockAsk(owner, nodeId)?.waiting?.blockId ?? null;

test('a reply whose form waits on the user names it; an answer or a skip of any signature ends the wait', () => {
  chat('answered', [{ replyBlocks: shows([FORM]) }]);
  chat('skipped', [{ replyBlocks: shows([FORM]) }]);
  const { at, ...ask } = chatBlockAsk('alice', 'answered')!;
  assert.deepEqual(ask, { messageId: reply('answered'), turnId: 'answered-t0', waiting: { blockId: 'cb-form', type: 'form', title: 'Trip' } });
  assert.equal(at, (getDb().prepare("SELECT completed_at AS at FROM turns WHERE turn_id = 'answered-t0'").get() as { at: number }).at);

  // An answer stored for another signature of the block (it was rewritten since) is still its answer,
  // though no message carried it yet: a failed send is the card's to show (see the module header).
  submit('answered', 'cb-form', { signature: 'form-other-12' });
  assert.deepEqual([chatBlockAsk('alice', 'answered')?.messageId, waitingOn('answered')], [reply('answered'), null]);

  // Skip stores a submission and sends nothing: no message follows the reply, and still nothing waits.
  submit('skipped', 'cb-form', { value: { skipped: true }, text: '' });
  assert.deepEqual([chatBlockAsk('alice', 'skipped')?.messageId, waitingOn('skipped')], [reply('skipped'), null]);
});

test('a message the user writes after the reply answers it in the chat; a reply after it does not', () => {
  chat('in-chat', [{ replyBlocks: shows([POLL]) }], { userMessageAt: 9_000 });
  assert.equal(chatBlockAsk('alice', 'in-chat'), null);

  chat('moved-on', [{ replyBlocks: shows([FORM]) }, { reply: 'Here is the plan.', userMetadata: { companionSend: { runId: 'bg', via: 'checkin' } } }]);
  assert.equal(waitingOn('moved-on'), 'cb-form');
});

test('a user message Michi sent after the reply answers nothing; the next one the person writes does', () => {
  // One of each kind CHAT_SENT_BY_MICHI_KEYS names, as a window's test reads them too (chatBlockFollowUps.test.ts).
  const sent: Record<(typeof CHAT_SENT_BY_MICHI_KEYS)[number], unknown> = {
    autoContinue: { n: 1, of: 3, reason: 'max_turn_requests', fromTurnId: 'michi-t0' },
    companionSend: { runId: 'run-1', via: 'checkin' },
    threadMessage: { fromNodeId: 'n-other', fromTitle: 'Other', kind: 'reply', hop: 1 },
    scheduledJobId: 'job-1',
    agentRunWake: { kind: 'end', runIds: ['run-1'] },
    crWake: { cr: 'CR-123456', events: ['comment'] },
  };
  chat('michi', [{ replyBlocks: shows([FORM]) }]);
  const message = getDb().prepare("INSERT INTO messages(id,node_id,role,content,seq,created_at,metadata) VALUES (?,'michi','user','From Michi',?,?,?)");
  CHAT_SENT_BY_MICHI_KEYS.forEach((key, index) => message.run(`michi-${key}`, 10 + index, 5_000 + index, JSON.stringify({ [key]: sent[key] })));
  assert.equal(waitingOn('michi'), 'cb-form');
  message.run('michi-person', 20, 6_000, JSON.stringify({ quotedText: 'Plan it' }));
  assert.equal(waitingOn('michi'), null);
});

test('with two interactive blocks the reply waits until each has its answer', () => {
  chat('two', [{ replyBlocks: [...shows([FORM]), { id: 'b2', kind: 'blocks', blocks: [POLL], fallbackText: 'When?' }] }]);
  assert.equal(waitingOn('two'), 'cb-form');
  submit('two', 'cb-form');
  assert.deepEqual(chatBlockAsk('alice', 'two')?.waiting, { blockId: 'cb-poll', type: 'poll', title: 'When?' });
  submit('two', 'cb-poll', { value: [0], text: 'For “When?” I pick: Mon' });
  assert.equal(waitingOn('two'), null);
});

test('display blocks, an interactive block without an id and unreadable JSON ask nothing', () => {
  chat('display', [{ replyBlocks: shows([STAT]) }]);
  chat('no-id', [{ replyBlocks: shows([{ ...FORM, id: undefined }]) }]);
  chat('plain', [{ reply: 'Ship it?' }]);
  chat('broken', [{ replyBlocks: shows([FORM]) }]);
  getDb().prepare('UPDATE messages SET blocks=? WHERE id=?').run('[{"kind":"blocks",', reply('broken'));
  for (const nodeId of ['display', 'no-id', 'plain', 'broken']) assert.equal(chatBlockAsk('alice', nodeId), null, nodeId);
});

test('the SQL pre-filter admits every reply that shows a card, and none that shows other blocks alone or no set', () => {
  const CHOICE = { id: 'cb-choice', type: 'choice', question: 'Which plan?', options: [{ label: 'A' }] };
  const admits = (blocks: unknown[] | null) => (getDb().prepare(`SELECT ${replyShowsCardSql('a')} AS hit FROM (SELECT ? AS blocks) a`)
    .get(blocks === null ? null : JSON.stringify(blocks)) as { hit: number }).hit;
  const cards = [FORM, POLL, CHOICE, ACTIONS];
  assert.deepEqual(cards.map((card) => card.type), CHAT_INTERACTIVE_BLOCK_TYPES, 'the shared list the card types are read from');
  for (const card of cards) assert.equal(admits(shows([STAT, card])), 1, card.type);
  for (const type of CHAT_BLOCK_TYPES.filter((type) => !cards.some((card) => card.type === type))) {
    assert.equal(admits(shows([{ id: `cb-${type}`, type }])), 0, `the Home and Today would parse every reply that shows a ${type}`);
  }
  assert.equal(admits([{ id: 'b0', kind: 'answer', rawText: 'Pick a form' }]), 0, 'no set');
  assert.equal(admits(null), 0, 'no blocks');
});

test('next-step buttons are an offer: the thread waits on nobody, and only a reader that asks for offers holds for them', () => {
  chat('actions', [{ replyBlocks: shows([ACTIONS], 'Next step') }]);
  assert.equal(chatBlockAsk('alice', 'actions')!.waiting, null);
  assert.deepEqual(chatBlockAsk('alice', 'actions', { offers: true })!.waiting, { blockId: 'cb-actions', type: 'actions', title: 'Next step' });
  submit('actions', 'cb-actions');
  assert.equal(chatBlockAsk('alice', 'actions', { offers: true })!.waiting, null, 'pressed');
});

test('a poll or choice reads as the question it asks', () => {
  assert.equal(chatBlockWaitSummary({ blockId: 'f', type: 'form', title: '出差信息' }), 'Waiting for your answer: 出差信息');
  assert.equal(chatBlockWaitSummary({ blockId: 'p', type: 'poll', title: 'When?' }), 'Asked: When?');
  assert.equal(chatBlockWaitSummary({ blockId: 'c', type: 'choice', title: '选哪个方案？' }), 'Asked: 选哪个方案？');
  assert.equal(chatBlockWaitSummary({ blockId: 'a', type: 'form', title: '' }), 'Waiting for your answer');
});

test('every read is the owner\'s: another owner\'s conversation, and submissions of another owner or workspace, count for nothing', () => {
  chat('bobs', [{ replyBlocks: shows([FORM]) }], { workspaceId: 'ws-bob' });
  assert.equal(chatBlockAsk('alice', 'bobs'), null, 'not alice\'s conversation');
  assert.equal(waitingOn('bobs', 'bob'), 'cb-form');

  chat('mine', [{ replyBlocks: shows([FORM]) }]);
  storedRow('mine', 'cb-form', 'bob', 'ws');
  storedRow('mine', 'cb-form', 'alice', 'ws-2');
  assert.equal(waitingOn('mine'), 'cb-form', 'neither bob\'s row nor one in another workspace answers alice\'s card');
  submit('mine', 'cb-form');
  assert.equal(waitingOn('mine'), null);

  // On the desktop every workspace is the local user's, a NULL-owner one included.
  delete process.env.MICHI_CLOUD;
  getDb().prepare("INSERT INTO workspaces(id,name,owner_user_id,created_at,updated_at) VALUES ('ws-local','Desk',NULL,1,1)").run();
  chat('desk', [{ replyBlocks: shows([POLL]) }], { workspaceId: 'ws-local' });
  assert.equal(waitingOn('desk', 'local-user'), 'cb-poll');
});

test('a chat block\'s first submission is announced to the attention service; a page block\'s or a repeat is not', (t) => {
  const heard: ChatBlockSubmitted[] = [];
  t.after(subscribeChatBlockSubmitted((event) => heard.push(event)));
  chat('told', [{ replyBlocks: shows([FORM]) }]);
  submit('told', 'cb-form');
  assert.deepEqual(heard, [{ workspaceId: 'ws', nodeId: 'told', messageId: reply('told'), blockId: 'cb-form' }]);
  assert.throws(() => submit('told', 'cb-form'), BlockSubmissionExistsError);
  const pageId = createPage({ workspaceId: 'ws', ownerUserId: 'alice', title: 'Plans', now: 1 }).id;
  getDb().prepare('UPDATE pages SET blocks=? WHERE id=?').run(JSON.stringify([FORM]), pageId);
  recordBlockSubmission({ workspaceId: 'ws', ownerUserId: 'alice', host: { kind: 'page', pageId }, blockId: 'cb-form', signature: 'sig-1', value: {}, text: 'x' });
  assert.equal(heard.length, 1);
});

test('the newest unanswered card waits; a skipped one leaves an older card waiting until the user writes', () => {
  chat('many', [{ replyBlocks: shows([FORM]) }, { replyBlocks: shows([POLL]), userMetadata: { autoContinue: { n: 1 } } }]);
  assert.equal(waitingOn('many'), 'cb-poll');
  chat('newest', [{ replyBlocks: shows([FORM]) }, { replyBlocks: shows([POLL]), userMetadata: { autoContinue: { n: 1 } } }]);
  submit('newest', 'cb-form', { value: { skipped: true }, text: '' });
  assert.equal(waitingOn('newest'), 'cb-poll');
  recordBlockSubmission({ workspaceId: 'ws', ownerUserId: 'alice', host: { kind: 'chat', nodeId: 'many', messageId: reply('many', 1) },
    blockId: 'cb-poll', signature: 's', value: { skipped: true }, text: '' });
  assert.equal(waitingOn('many'), 'cb-form');
  getDb().prepare("INSERT INTO messages(id,node_id,role,content,seq,created_at) VALUES ('words','many','user','Use Monday',10,9000)").run();
  assert.equal(waitingOn('many'), null);
});

test('a card of a turn that failed or was cancelled asks nothing once a later reply follows', () => {
  const background = { reply: 'Background result.', userMetadata: { autoContinue: { n: 1 } } };
  for (const status of ['error', 'cancelled'] as const) {
    chat(`${status}-last`, [{ status, replyBlocks: shows([FORM]) }]);
    assert.equal(waitingOn(`${status}-last`), 'cb-form', 'still the newest reply: its readers know the turn did not complete');
    chat(`${status}-then`, [{ status, replyBlocks: shows([FORM]) }, background]);
    assert.equal(waitingOn(`${status}-then`), null);
    chat(`${status}-between`, [{ replyBlocks: shows([POLL]) }, { status, replyBlocks: shows([FORM]), userMetadata: { autoContinue: { n: 1 } } }, background]);
    assert.equal(waitingOn(`${status}-between`), 'cb-poll', 'the card before it still waits');
  }
});

test('the list test finds the same conversations by the messages\' own index', () => {
  chat('later', [{ replyBlocks: shows([FORM]) }, { replyBlocks: shows([POLL]) }]);
  assert.equal(waitingOn('later'), 'cb-poll');
  chat('withdrawn', [{ replyBlocks: shows([FORM]) }]);
  getDb().prepare('UPDATE messages SET blocks=? WHERE id=?').run(JSON.stringify(shows([])), reply('withdrawn'));
  assert.equal(waitingOn('withdrawn'), null);
  const query = `SELECT n.id FROM nodes n WHERE ${conversationShowsCardSql('n')}`;
  const ids = (getDb().prepare(query).all() as Array<{id: string}>).map(r => r.id);
  assert.ok(ids.includes('later'));
  assert.ok(!ids.includes('withdrawn'));
  const plan = getDb().prepare(`EXPLAIN QUERY PLAN ${query}`).all() as Array<{ detail: string }>;
  assert.ok(plan.some(row => /idx_messages_node_seq_id.*seq>/.test(row.detail)), JSON.stringify(plan));
  assert.ok(!plan.some(row => /SCAN [c]|TEMP B-TREE/.test(row.detail)), JSON.stringify(plan));
});
