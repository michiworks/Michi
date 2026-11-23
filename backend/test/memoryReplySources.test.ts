// Must stay first: agentConfig would otherwise persist settings to ~/.michi/config.json.
import './isolatedConfigDir';
// Reply sources (services/memory/replySources.ts, spec round 10 §T): the
// ledger of what a session was given, the "used" rule at turn end (recall's
// own gate, then the reply adds what matched) and the guards.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import type { MemoryRecord } from 'michi-shared';
import { memoryTool } from '../src/agents/memoryTools';
import { LOCAL_AGENT_OWNER_ID } from '../src/services/agentOwner';
import { closeDb, getDb, initDb } from '../src/services/db';
import type { MemoryPack, MemoryPackItem } from '../src/services/memory/contextBuilder';
import { installMemoryExtractionHooks } from '../src/services/memory/extractionService';
import { conversationRef, memoryRef } from '../src/services/memory/memoryRefs';
import { createMemory, setConversationMemoryMode, setMemorySettings, type CreateMemoryInput } from '../src/services/memory/memoryService';
import { hideConversationTurns, indexTurn, recallTurnMatch, recallTurnsMatching } from '../src/services/memory/recallIndex';
import {
  attributeTurn, attributeTurnInBackground, noteDelivered, noteSearched, replySourceGateCalls, resetReplySources, type AttributionTurn,
} from '../src/services/memory/replySources';

const ME = LOCAL_AGENT_OWNER_ID;
const saved = { data: process.env.MICHI_DATA_DIR, cloud: process.env.MICHI_CLOUD };
let dataDir: string;
let uninstall: (() => void) | null = null;
let serial = 0;
let now = Date.now();

function chat(nodeId: string, workspaceId = 'ws'): void {
  getDb().prepare("INSERT OR IGNORE INTO nodes (id, workspace_id, kind, status, created_at, title) VALUES (?, ?, 'chat', 'idle', ?, ?)")
    .run(nodeId, workspaceId, now, `Chat ${nodeId}`);
}

/** A finished turn of the conversation: its durable row and its recall document. */
function past(nodeId: string, user: string, reply: string, turnId = `p-${++serial}`): string {
  chat(nodeId);
  now += 1_000;
  getDb().prepare(`INSERT OR REPLACE INTO turns (turn_id, node_id, user_message_id, assistant_message_id, status, last_seq, started_at, updated_at)
    VALUES (?, ?, ?, ?, 'completed', 0, ?, ?)`).run(turnId, nodeId, `u-${turnId}`, `a-${turnId}`, now, now);
  indexTurn({ ownerUserId: null, nodeId, turnId, humanOrigin: true, userText: user, assistantText: reply, completedAt: now, userMessageAt: now });
  return turnId;
}

function docOf(turnId: string): number {
  return (getDb().prepare("SELECT id FROM memory_recall_docs WHERE doc_kind = 'turn' AND ref_id = ?").get(turnId) as { id: number }).id;
}

function memory(body: string, extra: Partial<CreateMemoryInput> = {}): MemoryRecord {
  return createMemory({ ownerUserId: ME }, { scope: { kind: 'user' }, kind: 'fact', body, status: 'active', origin: 'extracted', ...extra });
}

function rowOf(record: { id: string }): { row: number; version: number } {
  const row = getDb().prepare('SELECT row_id, version FROM memories WHERE id = ?').get(record.id) as { row_id: number; version: number };
  return { row: row.row_id, version: row.version };
}

function memoryItem(record: MemoryRecord, section: MemoryPackItem['section']): MemoryPackItem {
  const { row, version } = rowOf(record);
  return { ref: memoryRef(row, version), section, kind: 'memory', id: record.id, nodeId: record.source?.nodeId ?? null, turnId: record.source?.turnId ?? null, at: 0 };
}

function excerptItem(turnId: string, section: MemoryPackItem['section'] = 'related'): MemoryPackItem {
  return { ref: conversationRef(docOf(turnId)), section, kind: 'conversation', id: turnId, nodeId: null, turnId, at: 0 };
}

function deliver(nodeId: string, turnId: string, items: MemoryPackItem[], options: { framed?: boolean; pinned?: boolean } = {}): void {
  const pack: Pick<MemoryPack, 'off' | 'framed' | 'signature' | 'items'> = {
    off: false, framed: options.framed ?? false, signature: options.pinned === false ? null : `sig-${++serial}`, items,
  };
  noteDelivered({ ownerUserId: ME, nodeId, turnId, pack });
}

/** The turn as ChatHub finalizes it: indexed for recall, then attributed. */
function finish(nodeId: string, turnId: string, user: string, reply: string, extra: Partial<AttributionTurn> = {}) {
  past(nodeId, user, reply, turnId);
  return attributeTurn({ ownerUserId: null, nodeId, turnId, humanOrigin: true, userText: user, assistantText: reply, outcome: 'completed',
    status: 'ended', persisted: true, ...extra });
}

function lastUsedAt(id: string): number | null {
  return (getDb().prepare('SELECT last_used_at FROM memories WHERE id = ?').get(id) as { last_used_at: number | null }).last_used_at;
}

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-reply-sources-'));
  process.env.MICHI_DATA_DIR = dataDir;
  delete process.env.MICHI_CLOUD;
  closeDb();
  initDb();
  resetReplySources();
  serial = 0;
  now = Date.now() - 86_400_000;
  getDb().prepare("INSERT INTO workspaces (id, name, created_at, updated_at) VALUES ('ws', 'Home', 1, 1), ('ws2', 'Work', 1, 1)").run();
  uninstall = installMemoryExtractionHooks();
});

afterEach(() => {
  uninstall?.();
  uninstall = null;
  closeDb();
  if (saved.cloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = saved.cloud;
  if (saved.data === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = saved.data;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('recall\'s gate', () => {
  test('recallTurnMatch agrees with recallTurnsMatching: Chinese, English, mixed, identifiers, common and weak words', () => {
    const turns = [
      past('n-1', '我家的狗叫 Biscuit', '好的，记住了 Biscuit。'),
      past('n-1', 'Deploy to us-east-1 with node v22', 'Done: us-east-1, node v22.'),
      past('n-2', 'I like good food', 'Good choice.'),
      past('n-2', '周末去爬山', '天气不错，适合爬山。'),
      past('n-3', 'The kestrel-9 build failed', 'Rebuilding kestrel-9.'),
    ];
    const queries = ['Biscuit', '狗', 'us-east-1 v22', 'good', 'like good', '爬山 hiking', 'kestrel-9', 'the', '用户的狗叫 Biscuit\ndog\n狗'];
    const docs = turns.map(docOf);
    for (const query of queries) {
      const all = new Set(recallTurnsMatching({ ownerUserId: ME, workspaceId: 'ws', query, docIds: docs }));
      for (const docId of docs) {
        const one = recallTurnMatch({ ownerUserId: ME, workspaceId: 'ws', query, docId });
        assert.equal(one !== null, all.has(docId), `${query} on doc ${docId}`);
      }
    }
    assert.ok(recallTurnMatch({ ownerUserId: ME, workspaceId: 'ws', query: 'kestrel-9', docId: docs[4]! })!.length > 0, 'the matched parts');
  });
});

test('background attribution yields, preserves the next pack and rechecks visibility', async () => {
  const flight = memory('The user flies to Osaka on JL123 from Narita at 09:40.', { keywords: ['flight', 'JL123'] });
  const userText = 'Which flight again?', assistantText = 'Your flight is JL123 from Narita at 09:40.';
  const turn = { ownerUserId: null, nodeId: 'n-chat', turnId: 'bg-1', humanOrigin: true, userText, assistantText, outcome: 'completed', persisted: true };
  deliver('n-chat', turn.turnId, [memoryItem(flight, 'related')], { framed: true });
  let indexed = false;
  const work = attributeTurnInBackground(turn, () => { past('n-chat', userText, assistantText, turn.turnId); indexed = true; });
  assert.equal(indexed, false);
  deliver('n-chat', 'bg-2', [memoryItem(flight, 'related')], { framed: true });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(indexed, true);
  hideConversationTurns(ME, 'n-chat');
  await work;
  assert.equal(getDb().prepare('SELECT last_used_at FROM memories WHERE id=?').get(flight.id)?.last_used_at, null);
  const next = finish('n-chat', 'bg-2', userText, assistantText);
  assert.ok(next?.candidates.some(source => source.id === flight.id));
});

describe('the ledger', () => {
  test('pinned sections are replaced when a pack carries them; a new session clears the carry; the carry is this turn and the two before', () => {
    const dog = memory('The user\'s dog is called Biscuit.', { keywords: ['dog', 'Biscuit'] });
    const cat = memory('The user\'s cat is called Mochi.', { keywords: ['cat', 'Mochi'] });
    deliver('n-chat', 't-1', [memoryItem(dog, 'preferences')], { framed: true });
    assert.deepEqual(finish('n-chat', 't-1', 'What is my dog called?', 'Your dog is Biscuit.')!.used.map((entry) => entry.id), [dog.id]);
    // The pinned sections changed: the dog is no longer pinned, the cat is.
    deliver('n-chat', 't-2', [memoryItem(cat, 'preferences')]);
    assert.deepEqual(finish('n-chat', 't-2', 'And the dog?', 'The dog is Biscuit.')!.used, []);
    // A related item carries over two more turns, then drops out.
    const owl = memory('The user is a night owl and sleeps after 2 a.m.', { keywords: ['night owl'] });
    deliver('n-chat', 't-3', [memoryItem(owl, 'related')], { pinned: false });
    finish('n-chat', 't-3', 'Plan my evening', 'Start late.');
    deliver('n-chat', 't-4', [], { pinned: false });
    assert.deepEqual(finish('n-chat', 't-4', 'When do I sleep?', 'As a night owl, after 2 a.m.')!.used.map((entry) => entry.id), [owl.id]);
    deliver('n-chat', 't-5', [], { pinned: false });
    finish('n-chat', 't-5', 'Thanks', 'Anytime.');
    deliver('n-chat', 't-6', [], { pinned: false });
    assert.deepEqual(finish('n-chat', 't-6', 'When do I sleep again?', 'Night owl: after 2 a.m.')!.used, [], 'three turns later it is no longer carried');
    // A new session starts over.
    deliver('n-chat', 't-7', [memoryItem(owl, 'related')], { pinned: false });
    deliver('n-chat', 't-7', [], { framed: true, pinned: false });
    assert.deepEqual(finish('n-chat', 't-7', 'Sleep?', 'Night owl, after 2 a.m.')!.used, []);
  });

  test('memory_search hits and ref lookups of memories are recorded for the running turn, its excerpts never; an Off conversation drops the ledger', () => {
    chat('n-chat');
    getDb().prepare(`INSERT INTO turns (turn_id, node_id, user_message_id, assistant_message_id, status, last_seq, started_at, updated_at)
      VALUES ('t-live', 'n-chat', NULL, 'a-t-live', 'active', 0, ?, ?)`).run(now, now);
    past('n-old', 'The Falcon launch is on March 3', 'Noted: Falcon launches March 3.');
    const plant = memory('The user\'s fern needs water every Thursday.', { keywords: ['fern', 'Thursday'] });
    const caller = { ownerUserId: null, workspaceId: 'ws', nodeId: 'n-chat', isAgentRun: false };
    assert.notEqual(memoryTool('memory_search', caller, { query: 'Falcon launch' }).isError, true);
    assert.notEqual(memoryTool('memory_search', caller, { query: 'fern' }).isError, true);
    getDb().prepare("UPDATE turns SET status = 'completed' WHERE turn_id = 't-live'").run();
    const result = finish('n-chat', 't-live', 'when is the launch, and when do I water the plant?', 'Falcon launches March 3; water the fern on Thursday.')!;
    assert.deepEqual(result.used, [{ id: plant.id, section: 'search' }]);
    // Off: the retraction drops what the conversation held.
    noteDelivered({ ownerUserId: ME, nodeId: 'n-chat', turnId: null, pack: { off: true, framed: false, signature: null, items: [] } });
    assert.deepEqual(finish('n-chat', 't-after', 'water day?', 'Thursday, for the fern.')!.used, []);
  });

  test('the bounds hold: 30 items a turn', () => {
    noteSearched({ ownerUserId: ME, nodeId: 'n-chat', turnId: 't-1', memoryIds: Array.from({ length: 40 }, (_, i) => `mem-${i}`) });
    const result = finish('n-chat', 't-1', 'hello', 'hi');
    assert.ok(result, 'attributed (nothing used)');
    assert.ok(result.candidates.length <= 30);
  });
});

describe('the "used" rule', () => {
  test('what the user stated this turn is not used; a question and its answer is; cross-language through keywords', () => {
    const dog = memory('用户的狗叫 Biscuit', { keywords: ['dog', 'Biscuit', '狗'] });
    deliver('n-chat', 't-1', [memoryItem(dog, 'preferences')], { framed: true });
    assert.deepEqual(finish('n-chat', 't-1', 'My dog Biscuit is sick', 'Sorry to hear Biscuit is unwell.')!.used, [], 'the user said it');
    deliver('n-chat', 't-2', [], { pinned: false });
    assert.deepEqual(finish('n-chat', 't-2', 'What is my dog called?', 'Your dog is called Biscuit.')!.used.map((entry) => entry.id), [dog.id]);
  });

  test('a used memory\'s last_used_at moves to the turn\'s end, with no new version or updated_at; an unused one stays unset', () => {
    const dog = memory('用户的狗叫 Biscuit', { keywords: ['dog', 'Biscuit', '狗'] });
    const cat = memory('The user\'s cat is called Miso.', { keywords: ['cat', 'Miso'] });
    const before = getDb().prepare('SELECT version, updated_at FROM memories WHERE id = ?').get(dog.id) as { version: number; updated_at: number };
    deliver('n-chat', 't-1', [memoryItem(dog, 'preferences'), memoryItem(cat, 'preferences')], { framed: true });
    const started = Date.now();
    assert.deepEqual(finish('n-chat', 't-1', 'What is my dog called?', 'Your dog is called Biscuit.')!.used.map((entry) => entry.id), [dog.id]);
    const row = (id: string) => getDb().prepare('SELECT last_used_at, version, updated_at FROM memories WHERE id = ?').get(id) as
      { last_used_at: number | null; version: number; updated_at: number };
    assert.ok((row(dog.id).last_used_at ?? 0) >= started);
    assert.deepEqual({ version: row(dog.id).version, updated_at: row(dog.id).updated_at }, { ...before });
    assert.equal(row(cat.id).last_used_at, null);
  });

  test('a past-conversation excerpt is never a source, even one the reply repeats; a memory from that turn is', () => {
    const tPast = past('n-old', 'My flight to Osaka is JL123, leaving Narita at 09:40.', 'Noted.');
    deliver('n-chat', 't-1', [excerptItem(tPast), excerptItem(tPast, 'recent')], { framed: true });
    const excerptOnly = finish('n-chat', 't-1', 'which flight again?', 'Your flight is JL123 from Narita at 09:40.')!;
    assert.deepEqual([excerptOnly.candidates, excerptOnly.used], [[], []]);
    const flight = memory('The user flies to Osaka on JL123 from Narita at 09:40.', { keywords: ['flight', 'JL123'], source: { nodeId: 'n-old', turnId: tPast } });
    deliver('n-chat', 't-2', [memoryItem(flight, 'related'), excerptItem(tPast)]);
    assert.deepEqual(finish('n-chat', 't-2', 'remind me of the flight', 'JL123 from Narita.')!.used.map((entry) => entry.id), [flight.id]);
  });

  test('the digit clause: a number in the item and the reply that the user did not write', () => {
    const room = memory('Room A-1207 is booked for the offsite.', { keywords: ['offsite', 'room'] });
    deliver('n-chat', 't-1', [memoryItem(room, 'related')], { framed: true });
    assert.deepEqual(finish('n-chat', 't-1', 'Which room did I book for the offsite?', 'It is room 1207.')!.used.map((entry) => entry.id), [room.id]);
  });

  test('words below the gate are not used; the prefilter asks no search; at most 12 checks and 6 sources', () => {
    const vague = memory('Likes good things.');
    const unrelated = memory('The user\'s passport expires in 2031.', { keywords: ['passport'] });
    deliver('n-chat', 't-1', [memoryItem(vague, 'related'), memoryItem(unrelated, 'related')], { framed: true });
    const before = replySourceGateCalls();
    const result = finish('n-chat', 't-1', 'how was it?', 'That was a good one, I like it.')!;
    assert.deepEqual(result.used, []);
    assert.equal(replySourceGateCalls() - before, 1, 'the vague note is searched; the passport note holds no term of the turn, so it is not');
    const many = Array.from({ length: 16 }, (_, i) => memory(`Zephyrine note ${i}: the zephyrine valve ${i} is calibrated.`, { keywords: ['zephyrine'] }));
    deliver('n-chat', 't-2', many.map((record) => memoryItem(record, 'related')), { pinned: false });
    const busy = finish('n-chat', 't-2', 'status?', `All zephyrine valves are calibrated: ${many.map((_, i) => `valve ${i}`).join(', ')}.`)!;
    assert.ok(busy.evaluated <= 12, `${busy.evaluated} checks`);
    assert.equal(busy.used.length, 6);
  });

  test('the reply\'s own turn does not make what it repeats look common (ported from round 10\'s attribution)', () => {
    const cat = memory('The user\'s cat is called Mochi.', { keywords: ['cat', 'Mochi'] });
    past('n-old', 'My cat Mochi turned five today', 'Happy birthday, Mochi!');
    past('n-old', 'Mochi knocked a glass off the table', 'Classic.');
    deliver('n-chat', 't-1', [memoryItem(cat, 'preferences')], { framed: true });
    // Mochi is in the two past turns and this reply: rare among the other documents.
    assert.deepEqual(finish('n-chat', 't-1', 'What should I buy for dinner?', 'Grab some fish, and a treat for Mochi.')!.used.map((entry) => entry.id), [cat.id]);
  });

  test('one word alone is used only as one of the item\'s keywords; a short number never alone; three digits or a decimal are', () => {
    const move = memory('The user plans to move abroad next spring.', { keywords: ['abroad', 'relocation'] });
    deliver('n-chat', 't-1', [memoryItem(move, 'related')], { framed: true });
    assert.deepEqual(finish('n-chat', 't-1', 'Any chess opening tips?', 'Make your first move toward the centre.')!.used, [], 'move is no keyword of it');
    deliver('n-chat', 't-2', [memoryItem(move, 'related')], { pinned: false });
    assert.deepEqual(finish('n-chat', 't-2', 'Any tips for next year?', 'Since you are going abroad, start the paperwork early.')!.used.map((entry) => entry.id),
      [move.id], 'abroad is');
    const years = memory('用户已做护理 14 年', { keywords: ['14', '护理'] });
    deliver('n-chat', 't-3', [memoryItem(years, 'related')], { pinned: false });
    assert.deepEqual(finish('n-chat', 't-3', '今天几号？', '今天是 14 号。')!.used, [], 'a two-digit number alone, even a keyword');
    const spot = memory('The user\'s parking spot is 1650.', { keywords: ['parking'] });
    deliver('n-chat', 't-4', [memoryItem(spot, 'related')], { pinned: false });
    assert.deepEqual(finish('n-chat', 't-4', 'Where did I leave the car?', 'In spot 1650.')!.used.map((entry) => entry.id), [spot.id]);
    const weight = memory('The user\'s target weight is 62.5 kg.', { keywords: ['weight'] });
    deliver('n-chat', 't-5', [memoryItem(weight, 'related')], { pinned: false });
    assert.deepEqual(finish('n-chat', 't-5', 'What is my goal?', 'Your goal is 62.5.')!.used.map((entry) => entry.id), [weight.id]);
    // Two words of it the user did not write are enough, keywords or not.
    const hikes = memory('用户周末常去爬山和游泳');
    deliver('n-chat', 't-6', [memoryItem(hikes, 'related')], { pinned: false });
    assert.deepEqual(finish('n-chat', 't-6', '帮我写个周末计划', '周六上午爬山，下午游泳。')!.used.map((entry) => entry.id), [hikes.id]);
    deliver('n-chat', 't-7', [memoryItem(hikes, 'related')], { pinned: false });
    assert.deepEqual(finish('n-chat', 't-7', '帮我写个周末计划', '周六上午可以去爬山。')!.used, [], 'one of them alone is not');
  });

  test('what the turn itself saved is not its source', () => {
    deliver('n-chat', 't-1', [], { framed: true });
    chat('n-chat');
    const saved = memory('The user\'s locker is 4471.', { source: { nodeId: 'n-chat', turnId: 't-1' } });
    noteSearched({ ownerUserId: ME, nodeId: 'n-chat', turnId: 't-1', memoryIds: [saved.id] });
    assert.deepEqual(finish('n-chat', 't-1', 'remember my locker', 'Saved: locker 4471.')!.used, []);
  });
});

describe('guards', () => {
  function setup() {
    const dog = memory('The user\'s dog is called Biscuit.', { keywords: ['dog', 'Biscuit'] });
    deliver('n-chat', 't', [memoryItem(dog, 'preferences')], { framed: true });
    return dog;
  }

  test('cancelled, failed, unpersisted, not typed by a person: nothing is written', () => {
    for (const [index, extra] of ([{ outcome: 'cancelled' }, { status: 'error', outcome: 'error' }, { persisted: false }, { humanOrigin: false }] as Array<Partial<AttributionTurn>>).entries()) {
      const dog = setup();
      const turnId = `t-guard-${index}`;
      deliver('n-chat', turnId, [], { pinned: false });
      assert.equal(finish('n-chat', turnId, 'What is my dog called?', 'Your dog is Biscuit.', extra), null);
      assert.equal(lastUsedAt(dog.id), null);
    }
  });

  test('a Use only or Off chat, a hidden document, memory off or another cloud owner: nothing is written', () => {
    setup();
    chat('n-use');
    setConversationMemoryMode({ ownerUserId: ME }, 'n-use', 'use_only');
    assert.equal(finish('n-use', 't-use', 'What is my dog called?', 'Your dog is Biscuit.'), null, 'Use only indexes nothing');
    setup();
    past('n-chat', 'What is my dog called?', 'Your dog is Biscuit.', 't-hidden');
    hideConversationTurns(ME, 'n-chat');
    assert.equal(attributeTurn({ ownerUserId: null, nodeId: 'n-chat', turnId: 't-hidden', humanOrigin: true, userText: 'x', assistantText: 'Biscuit' }), null);
    setup();
    setMemorySettings(ME, { mode: 'off' });
    assert.equal(finish('n-chat', 't-off', 'dog name?', 'Your dog is Biscuit.'), null);
    setMemorySettings(ME, { mode: 'auto' });
    process.env.MICHI_CLOUD = '1';
    getDb().prepare("UPDATE workspaces SET owner_user_id = 'alice' WHERE id = 'ws'").run();
    past('n-chat', 'dog name?', 'Biscuit.', 't-cloud');
    assert.equal(attributeTurn({ ownerUserId: 'mallory', nodeId: 'n-chat', turnId: 't-cloud', humanOrigin: true, userText: 'dog name?', assistantText: 'Biscuit.' }), null);
    delete process.env.MICHI_CLOUD;
  });

  test('the mark exists before the listener returns, and the listener never throws', () => {
    const dog = setup();
    finish('n-chat', 't', 'What is my dog called?', 'Your dog is Biscuit.');
    assert.notEqual(lastUsedAt(dog.id), null);
    assert.doesNotThrow(() => attributeTurn(null as never));
    assert.doesNotThrow(() => attributeTurn({ nodeId: 'n-chat', turnId: 't', humanOrigin: true } as never));
  });
});

describe('review fixes: what counts, cost', () => {
  test('a candidate whose words the reply cannot add is never searched; a large workspace checks fewer', () => {
    const notes = Array.from({ length: 4 }, (_, i) => memory(`Quillfeather note ${i}: the quillfeather valve ${i} is calibrated.`, { keywords: ['quillfeather'] }));
    deliver('n-chat', 't-1', notes.map((record) => memoryItem(record, 'related')), { framed: true });
    const before = replySourceGateCalls();
    // The user wrote every word the reply holds: nothing to add, no search.
    const said = 'Quillfeather valves 0, 1, 2 and 3 are calibrated';
    assert.deepEqual(finish('n-chat', 't-1', said, said)!.used, []);
    assert.equal(replySourceGateCalls() - before, 0);
    // A workspace of more documents than LIMITS.evaluatedDocs allows one check per turn.
    const insert = getDb().prepare(`INSERT INTO memory_recall_docs (id, owner_user_id, workspace_id, doc_kind, ref_id, node_id, turn_id, at, title, snippet, keys, active, hidden)
      VALUES (?, ?, 'ws', 'turn', ?, NULL, NULL, 1, NULL, '', '', 1, 1)`);
    for (let i = 0; i < 30_001; i += 1) insert.run(1_000_000 + i, ME, `filler-${i}`);
    deliver('n-chat', 't-2', notes.map((record) => memoryItem(record, 'related')));
    const busy = finish('n-chat', 't-2', 'status?', `All quillfeather valves are calibrated: ${notes.map((_, i) => `valve ${i}`).join(', ')}.`)!;
    assert.equal(busy.evaluated, 1);
    assert.equal(busy.used.length, 1);
  });
});
