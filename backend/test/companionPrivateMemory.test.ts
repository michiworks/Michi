import { patchCompanionSettings } from '../src/services/companion/settings';
import './isolatedConfigDir';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { applyCompanionCard, dismissCompanionCard, proposeCompanionCard } from '../src/services/companion/cards';
import { disbandTodayGroup } from '../src/services/companion/dismissMemory';
import { applyItemAction, COMPANION_OWNER, getCard, listTodayGroups, upsertItem } from '../src/services/companion/repository';
import { closeDb, getDb, initDb } from '../src/services/db';
import { memoryTool } from '../src/agents/memoryTools';
import { buildMemoryPack } from '../src/services/memory/contextBuilder';
import { buildExtractionPrompt, commitExtractionPayload, validateExtractionPayload } from '../src/services/memory/extractionV2';
import { companionMemoryRows, consolidationActiveRows, memoriesAfterRow, profileMemoryRows } from '../src/services/memory/memoryRepository';
import { forgetMemory, listMemories, setMemorySettings } from '../src/services/memory/memoryService';
import { localMidnightInDays } from '../src/services/memory/validity';
import { memoryRef } from '../src/services/memory/memoryRefs';
import { indexTurn, recallSearch } from '../src/services/memory/recallIndex';

const ownerUserId = COMPANION_OWNER;
const now = new Date(2026, 10, 18, 12).getTime();
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-private-memory-test-'));
  process.env.MICHI_DATA_DIR = dir;
  closeDb(); initDb();
  const db = getDb();
  for (const id of ['general', 'assistant']) {
    db.prepare('INSERT INTO workspaces (id,name,settings,created_at,updated_at) VALUES (?,?,?,?,?)')
      .run(id, id, id === 'assistant' ? JSON.stringify({system:'assistant'}) : null, now, now);
    db.prepare("INSERT INTO nodes (id,workspace_id,kind,status,title,created_at) VALUES (?, ?, 'chat', 'idle', 'Test', ?)").run(`n-${id}`, id, now);
  }
});
afterEach(() => { closeDb(); fs.rmSync(dir, {recursive:true, force:true}); });
const goal = (text: string, at = now) => proposeCompanionCard({kind:'goal.add', payload:{text}}, at);
const privateList = () => listMemories({ownerUserId}, {audience:'companion'}).items;
const pack = (consumer: 'chat' | 'assistant' | 'checkin' | 'job', at = now) => buildMemoryPack({consumer, ownerUserId,
  workspaceId: consumer === 'chat' || consumer === 'job' ? 'general' : 'assistant', nodeId: null, query:'', now:at}).text ?? '';
function toolSearch(nodeId: string, query: string, history = false) {
  const result = memoryTool('memory_search', { ownerUserId, nodeId: `n-${nodeId}`, workspaceId: nodeId, isAgentRun:false }, { query, history });
  return result.content[0]?.text ?? '';
}

test('a repeated dismissal renews one private record, with atomic, version-checked Undo and an exact expiry', () => {
  const a = goal('Private Marmot');
  const b = goal('  PRIVATE   Marmot ');
  const first = dismissCompanionCard(a.id, now).card.remembered!;
  assert.equal(first.until, localMidnightInDays(now, 14));
  assert.throws(() => goal('Private marmot'), /turned this proposal down/);
  assert.doesNotThrow(() => goal('Different goal'));
  const second = dismissCompanionCard(b.id, localMidnightInDays(now, 1)).card.remembered!;
  assert.equal(second.id, first.id); assert.equal(second.version, first.version + 1);
  assert.equal(second.until, localMidnightInDays(now, 15));
  assert.equal(dismissCompanionCard(b.id, now).outcome, 'not_pending');
  assert.equal(privateList().length, 1); assert.equal(privateList()[0]!.sourceRisk, 'untrusted');
  assert.equal(companionMemoryRows(ownerUserId, now, {material:true}).length, 1);
  assert.equal(companionMemoryRows(ownerUserId, second.until!, {material:true}).length, 0);
  assert.doesNotThrow(() => goal('Private Marmot', second.until!));
  assert.throws(() => forgetMemory({ownerUserId}, first.id, first.version), /changed/);
  forgetMemory({ownerUserId}, second.id, second.version);
  assert.equal(privateList().length, 0); assert.equal(getCard(b.id)?.status, 'dismissed');
});

test('a failed memory insert rolls back the card, and memory off, Apply and expiry create no note', async () => {
  const a = goal('Atomic');
  getDb().exec("CREATE TEMP TRIGGER fail_note BEFORE INSERT ON memories BEGIN SELECT RAISE(ABORT, 'failed memory'); END");
  assert.throws(() => dismissCompanionCard(a.id, now), /failed memory/); assert.equal(getCard(a.id)?.status, 'pending');
  getDb().exec('DROP TRIGGER fail_note');
  await applyCompanionCard(a.id, now);
  const expiring = goal('Expiry'); assert.equal(dismissCompanionCard(expiring.id, expiring.expiresAt).outcome, 'expired');
  setMemorySettings(ownerUserId, {mode:'off'});
  assert.equal(dismissCompanionCard(goal('Off').id, now).card.remembered, undefined);
  assert.deepEqual(privateList(), []);
});

test('only a user conversation with Companion can create a trusted private note; date, pack, search, source transcript and background reads respect its audience', () => {
  const words = 'Keep the Marmot topic off Today';
  const turn = {turnId:'turn-private', nodeId:'n-assistant', userText:words, userAt:now};
  const ctx = {ownerUserId, workspaceId:'assistant', turns:[turn], now};
  const answer = { memories:[{op:'add', kind:'decision', audience:'companion', about:'user', body:words,
    quote:words, source_turn:turn.turnId, keywords:['Marmot']}] };
  assert.throws(() => validateExtractionPayload(answer), /additional properties/);
  const payload = validateExtractionPayload(answer, true);
  const ordinary = {...ctx, workspaceId:'general', turns:[{...turn,nodeId:'n-general'}]};
  assert.match(buildExtractionPrompt(ctx).system, /audience: "companion"/);
  assert.doesNotMatch(buildExtractionPrompt(ordinary).system, /audience: "companion"/);
  assert.equal(commitExtractionPayload(payload, ordinary).dropped[0]?.reason, 'invalid');
  assert.equal(commitExtractionPayload(payload, {...ctx, turns:[{...turn, userText:'not my words'}]}).dropped[0]?.reason, 'quote_not_found');
  indexTurn({ownerUserId, nodeId:turn.nodeId, turnId:turn.turnId, userText:words, assistantText:'OK', humanOrigin:true, completedAt:now});
  const result = commitExtractionPayload(payload, ctx);
  const note = result.saved[0]!.memory;
  assert.equal(note.validUntil, localMidnightInDays(now, 7));
  assert.equal(commitExtractionPayload(payload, ctx).dropped[0]?.reason, 'duplicate');
  const dismissal = dismissCompanionCard(goal('Sidewinder').id, now).card.remembered!;
  for (const consumer of ['assistant','checkin'] as const) {
    assert.match(pack(consumer), /For Michi only:[\s\S]*Marmot/);
    assert.doesNotMatch(pack(consumer), /Sidewinder/); assert.doesNotMatch(pack(consumer, note.validUntil!), /Marmot/);
  }
  for (const consumer of ['chat','job'] as const) assert.doesNotMatch(pack(consumer), /Marmot|Sidewinder/);
  assert.deepEqual(listMemories({ownerUserId}).items, []); assert.deepEqual(profileMemoryRows(ownerUserId, 10, now), []);
  assert.deepEqual(consolidationActiveRows(ownerUserId, []), []); assert.deepEqual(memoriesAfterRow(0, 10), []);
  assert.equal(recallSearch({ownerUserId, workspaceIds:'all', includeUserScope:true, query:'Marmot', now}).length, 0);
  const visible = companionMemoryRows(ownerUserId, now, { material:false })[0]!;
  const req = memoryRef(visible.rowId, note.version);
  assert.match(toolSearch('assistant', req, true), /Marmot/); assert.doesNotMatch(toolSearch('general', req, true), /Marmot/);
  assert.match(toolSearch('assistant', 'Marmot', true), /Marmot/); assert.doesNotMatch(toolSearch('general', 'Marmot', true), /Keep the Marmot/);
  const material = companionMemoryRows(ownerUserId, now, {material:true})[0]!;
  assert.equal(material.record.id, dismissal.id); assert.doesNotMatch(toolSearch('assistant', memoryRef(material.rowId, 1), true), /Sidewinder/);
  assert.deepEqual(companionMemoryRows('another-owner', now, {material:false}), []);
});

test('approved groups and their two removal actions use live source items and independent lifetimes', async () => {
  patchCompanionSettings({ sources: { cr: { enabled: true } } }, now);
  const add = (n: number) => upsertItem({source:'cr',subtype:'cr_unpublished',itemKey:`cr:${n}:mine`,version:'v1',bucket:'stalled',severity:'digest',
    title:`Marmot draft ${n}`,summary:'Pull request',target:null,facts:{},observedAt:now}, now).item;
  const items = [add(1), add(2)];
  const propose = () => proposeCompanionCard({kind:'group.add',payload:{name:'Marmot',basis:'topic',match:'MARMOT'}}, now);
  const a = propose(); assert.deepEqual(listTodayGroups(), []);
  assert.equal((await applyCompanionCard(a.id, now)).outcome, 'applied');
  const choice = disbandTodayGroup(listTodayGroups()[0]!.id, false, now)!;
  assert.equal(choice.until, localMidnightInDays(now, 14)); assert.throws(propose, /turned this proposal down/);
  for (const item of items) applyItemAction(item.id, {action:'dismiss'}, now);
  assert.equal(companionMemoryRows(ownerUserId, now, {material:true}).length, 0);
  add(3); add(4); await applyCompanionCard(propose().id, now);
  const permanent = disbandTodayGroup(listTodayGroups()[0]!.id, true, now)!;
  assert.equal(permanent.until, null); assert.throws(propose, /stop grouping by topic/);
  forgetMemory({ownerUserId}, permanent.id, permanent.version); assert.doesNotThrow(propose);
});
