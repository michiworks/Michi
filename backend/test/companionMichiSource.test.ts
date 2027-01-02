/**
 * The Companion's Michi source (sources/michi.ts, DESIGN §5, R2.2, R2.4) on
 * desktop workspaces stored with a NULL owner: waiting (a failed turn, a
 * reply ending in a question, a live approval), stalled after three days,
 * done until the user has it on screen, abandoned after a month; what it
 * never reads (system workspaces, "Let AI navigate" off, scheduled-job runs,
 * archived conversations); the delegated conversation a worker report
 * covers; failed scheduled jobs; versions that change with the state only;
 * focus, worker states, and a whole poll stored through applySourcePoll.
 * Temp MICHI_DATA_DIR per test; times are explicit.
 */

import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_COMPANION_SETTINGS, type ChatStreamEvent, type CompanionSettings } from 'michi-shared';
import { closeDb, getDb, initDb } from '../src/services/db';
import { FAILED_WAIT_MS, type HomeLiveWaitReader } from '../src/services/pages/homeSections';
import {
  applySourcePoll,
  closeDelegation,
  getItemByKey,
  getSnapshots,
  markDelegationReported,
  recordDelegation,
  snapshotDto,
} from '../src/services/companion/repository';
import { createMichiSource, MICHI_ABANDONED_AFTER_MS, resolveMichiJobItem, resolveMichiWaitingItem, resolvePeerApprovalItem } from '../src/services/companion/sources/michi';
import { CompanionEventBus } from '../src/services/companion/delivery';
import { watchConversationWaiting } from '../src/services/companion/conversationWaiting';
import { watchScheduledJobItems } from '../src/services/companion/scheduledJobItems';
import { ScheduledJobEventBus } from '../src/services/scheduledJobs/events';
import { recordBlockSubmission } from '../src/services/pages/blockSubmissions';
import type { ItemDraft, SourcePollResult } from '../src/services/companion/types';
import { oweWake, settleWake } from '../src/services/wakes/wakeStore';
import { seedConversation, type SeedTurn } from './helpers/homeConversations';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = new Date(2026, 10, 5, 12, 0, 0, 0).getTime();
const settings: CompanionSettings = structuredClone(DEFAULT_COMPANION_SETTINGS);

let n = 0;
function chat(turn: Partial<SeedTurn> & Pick<SeedTurn, 'status'>, extra: { workspaceId?: string; nodeId?: string; title?: string | null; userMessageAt?: number; nodeStatus?: string } = {}): string {
  const nodeId = extra.nodeId ?? `c${++n}`;
  seedConversation({
    nodeId, workspaceId: extra.workspaceId ?? 'ws', title: extra.title, userMessageAt: extra.userMessageAt, nodeStatus: extra.nodeStatus,
    turns: [{ startedAt: NOW - HOUR, ...turn }],
  });
  return nodeId;
}

const viewed = (nodeId: string, at: number) => getDb().prepare('UPDATE nodes SET viewed_at = ? WHERE id = ?').run(at, nodeId);

async function poll(now = NOW, live?: HomeLiveWaitReader): Promise<{ result: SourcePollResult; drafts: ItemDraft[] }> {
  const source = createMichiSource({ live: live ?? (() => null) });
  const previous = getSnapshots('michi');
  const result = await source.poll({ settings, now, previous });
  assert.equal(result.ok, true, JSON.stringify(result));
  return { result, drafts: source.draft({ observations: result.observations, previous, settings, now }) };
}

const byNode = (drafts: ItemDraft[]) => new Map(drafts.map((draft) => [draft.itemKey.replace(/^michi:node:/, ''), draft]));

describe('Companion Michi source', () => {
  let tmpDir: string;
  let oldCloud: string | undefined;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-companion-michi-'));
    process.env.MICHI_DATA_DIR = tmpDir;
    oldCloud = process.env.MICHI_CLOUD;
    delete process.env.MICHI_CLOUD;
    closeDb();
    initDb();
    const insert = getDb().prepare('INSERT INTO workspaces(id,name,owner_user_id,settings,created_at,updated_at) VALUES (?,?,?,?,1,1)');
    insert.run('ws', 'sample-project', null, null);
    insert.run('ws-off', 'Private', null, JSON.stringify({ aiGlobalContext: false }));
    insert.run('ws-sys', 'Assistant', null, JSON.stringify({ system: 'assistant' }));
    insert.run('ws-x', 'Elsewhere', 'someone-else', null);
  });

  afterEach(() => {
    closeDb();
    if (oldCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = oldCloud;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('reads the conversations of a NULL-owner workspace: waiting, stalled and done, nothing else', async () => {
    const failed = chat({ status: 'error', error: 'Kiro exited with code 1\nstack…', startedAt: NOW - 2 * HOUR });
    const asked = chat({ status: 'completed', reply: 'I fixed the parser. Should I also update the docs?', startedAt: NOW - 90 * MINUTE });
    const approval = chat({ status: 'active', startedAt: NOW - 30 * MINUTE });
    const running = chat({ status: 'active', startedAt: NOW - 20 * MINUTE });
    const done = chat({ status: 'completed', reply: 'All tests pass now.\n\nDetails…', startedAt: NOW - 50 * MINUTE });
    const seenDone = chat({ status: 'completed', reply: 'Done', startedAt: NOW - 40 * MINUTE });
    viewed(seenDone, NOW - 10 * MINUTE);
    const oldDone = chat({ status: 'completed', reply: 'Long ago', startedAt: NOW - 4 * DAY });
    const stalled = chat({ status: 'error', error: 'boom', startedAt: NOW - 4 * DAY - HOUR });
    const abandoned = chat({ status: 'error', error: 'boom', startedAt: NOW - MICHI_ABANDONED_AFTER_MS - DAY });
    const answered = chat({ status: 'completed', reply: 'Ship it?', startedAt: NOW - 3 * HOUR }, { userMessageAt: NOW - HOUR });
    const early = chat({ status: 'completed', stopReason: 'max_tokens', reply: 'Half a', startedAt: NOW - 45 * MINUTE });
    const elsewhere = [
      chat({ status: 'error', error: 'boom' }, { workspaceId: 'ws-off' }),
      chat({ status: 'error', error: 'boom' }, { workspaceId: 'ws-sys' }),
      chat({ status: 'error', error: 'boom' }, { nodeStatus: 'archived' }),
    ];
    const scheduledRun = `c${++n}`;
    seedConversation({ nodeId: scheduledRun, workspaceId: 'ws', turns: [{ status: 'error', error: 'boom', startedAt: NOW - HOUR, scheduledJobId: 'job-1' }] });
    const live: HomeLiveWaitReader = (nodeId) => (nodeId === approval ? { kind: 'approval', text: 'Run   npm test\nin backend' } : null);

    const { result, drafts } = await poll(NOW, live);
    assert.equal(result.complete, true);
    const items = byNode(drafts);
    assert.deepEqual([...items.keys()].sort(), [approval, asked, done, early, failed, stalled].sort());
    for (const id of [running, seenDone, oldDone, abandoned, answered, scheduledRun, ...elsewhere]) assert.equal(items.has(id), false, id);

    assert.deepEqual(
      [items.get(failed)!.subtype, items.get(failed)!.bucket, items.get(failed)!.severity, items.get(failed)!.summary],
      ['michi_waiting', 'needs_you', 'digest', 'Failed: Kiro exited with code 1'],
      'michi_waiting is digest: Michi notified the approval or question itself',
    );
    assert.equal(items.get(asked)!.summary, 'Asked: Should I also update the docs?');
    assert.equal(items.get(approval)!.summary, 'Waiting for your approval: Run npm test in backend');
    assert.deepEqual([items.get(done)!.subtype, items.get(done)!.bucket, items.get(done)!.summary], ['michi_done', 'update', 'All tests pass now.']);
    assert.equal(items.get(early)!.summary, 'Stopped early: it reached its output limit');
    assert.deepEqual([items.get(stalled)!.subtype, items.get(stalled)!.bucket], ['michi_stalled', 'stalled']);
    assert.match(items.get(stalled)!.summary ?? '', /^Waiting on you for 4 days · Failed: boom$/);
    assert.deepEqual(items.get(done)!.target, { kind: 'node', workspaceId: 'ws', nodeId: done });
    assert.equal(items.get(failed)!.itemKey, `michi:node:${failed}`);

    const list = result.observations.find((observation) => observation.objectKey === 'michi:list');
    assert.ok(list, 'every poll carries its list object, so a feed that empties is not a suspect drop');
    assert.equal(list.state.waiting, 3);
    assert.equal(drafts.some((draft) => draft.itemKey === 'michi:list'), false);
  });

  test('a failed or interrupted last turn leaves the feed once the user had it on screen since, or after a week, as on the Spaces Home; a question stays', async () => {
    const unseen = chat({ status: 'error', error: 'boom', startedAt: NOW - 2 * HOUR });
    const seenBefore = chat({ status: 'error', error: 'boom', startedAt: NOW - 2 * HOUR });
    viewed(seenBefore, NOW - 3 * HOUR);
    const seen = chat({ status: 'error', error: 'boom', startedAt: NOW - 2 * HOUR });
    viewed(seen, NOW - HOUR);
    const interrupted = chat({ status: 'error', error: 'backend_restarted', startedAt: NOW - 2 * HOUR });
    viewed(interrupted, NOW - HOUR);
    const lastDay = chat({ status: 'error', error: 'boom', startedAt: NOW - FAILED_WAIT_MS - 10, completedAt: NOW - FAILED_WAIT_MS });
    const weekOld = chat({ status: 'error', error: 'boom', startedAt: NOW - FAILED_WAIT_MS - 20, completedAt: NOW - FAILED_WAIT_MS - 1 });
    const question = chat({ status: 'completed', reply: 'Ship it?', startedAt: NOW - 10 * DAY });
    viewed(question, NOW - DAY);

    const { result, drafts } = await poll();
    const items = byNode(drafts);
    assert.deepEqual([...items.keys()].sort(), [unseen, seenBefore, lastDay, question].sort());
    for (const id of [seen, interrupted, weekOld]) assert.equal(items.has(id), false, id);
    assert.deepEqual([items.get(unseen)!.subtype, items.get(seenBefore)!.subtype], ['michi_waiting', 'michi_waiting'], 'a look before it failed is not a look at the failure');
    assert.equal(items.get(lastDay)!.subtype, 'michi_stalled', 'a week to the millisecond still waits');
    assert.equal(items.get(question)!.subtype, 'michi_stalled', 'a question waits for its answer, seen or not');
    const list = result.observations.find((observation) => observation.objectKey === 'michi:list');
    assert.deepEqual([list?.state.waiting, list?.state.stalled], [2, 2], 'the counts leave them out too');

    viewed(unseen, NOW);
    assert.equal(byNode((await poll(NOW + MINUTE)).drafts).has(unseen), false, 'having it on screen settles it by the next poll');
  });

  test('a reply whose card waits on the user is waiting, as on the Spaces Home, until the card is answered or skipped', async () => {
    const form = { id: 'cb-form', type: 'form', title: 'Trip', prompt: 'Plan it', fields: [{ key: 'city', label: 'City', type: 'text' }] };
    const replyBlocks = [{ id: 'b0', kind: 'answer', rawText: 'Before I plan:' }, { id: 'b1', kind: 'blocks', blocks: [form], fallbackText: 'Trip\n- City?' }];
    // Its stored text ends with the form's fields; the question mark there asks nothing.
    const card = chat({ status: 'completed', reply: 'Before I plan:\n\nTrip\n- City?', replyBlocks, startedAt: NOW - 2 * HOUR });
    const quiet = chat({ status: 'completed', reply: 'Before I plan:', replyBlocks, startedAt: NOW - 4 * DAY - HOUR });
    let items = byNode((await poll()).drafts);
    assert.deepEqual([items.get(card)!.subtype, items.get(card)!.bucket, items.get(card)!.summary, items.get(card)!.facts.wait],
      ['michi_waiting', 'needs_you', 'Waiting for your answer: Trip', 'block']);
    assert.deepEqual([items.get(quiet)!.subtype, items.get(quiet)!.summary], ['michi_stalled', 'Waiting on you for 4 days · Waiting for your answer: Trip']);

    recordBlockSubmission({
      workspaceId: 'ws', ownerUserId: 'local-user', host: { kind: 'chat', nodeId: card, messageId: `${card}-t0-a` },
      blockId: 'cb-form', signature: 'sig', value: { skipped: true }, text: '',
    });
    items = byNode((await poll(NOW + MINUTE)).drafts);
    assert.deepEqual([items.get(card)!.subtype, items.get(card)!.summary], ['michi_done', 'Before I plan:'], 'skipped: it finished');
  });

  test('Today keeps the older unanswered card after a background reply with no card', async () => {
    seedConversation({ nodeId: 'background-card', workspaceId: 'ws', turns: [
      { status: 'completed', startedAt: NOW - 2 * HOUR, replyBlocks: [{ id: 'b', kind: 'blocks', blocks: [{ id: 'form', type: 'form', title: 'Trip' }] }] },
      { status: 'completed', startedAt: NOW - HOUR, reply: 'Background result.', userMetadata: { companionSend: { runId: 'bg', via: 'checkin' } } },
    ] });
    const item = byNode((await poll()).drafts).get('background-card');
    assert.equal(item?.subtype, 'michi_waiting');
    assert.equal(item?.summary, 'Waiting for your answer: Trip');
  });

  test('Today keeps an unanswered card after a later turn failed and was seen', async () => {
    seedConversation({ nodeId: 'card-then-failure', workspaceId: 'ws', turns: [
      { status: 'completed', startedAt: NOW - 2 * HOUR, replyBlocks: [{ id: 'b', kind: 'blocks', blocks: [{ id: 'form', type: 'form', title: 'Trip' }] }] },
      { status: 'error', error: 'boom', startedAt: NOW - HOUR, userMetadata: { companionSend: { runId: 'bg', via: 'checkin' } } },
    ] });
    viewed('card-then-failure', NOW);
    assert.equal(byNode((await poll()).drafts).get('card-then-failure')?.summary, 'Waiting for your answer: Trip');
  });

  test('a latest turn agents handed each other that showed the user nothing is neither done nor asking; its card and failure still count', async () => {
    const message = { threadMessage: { fromNodeId: 'peer', fromTitle: 'Peer', hop: 1 } };
    const form = { id: 'cb-form', type: 'form', title: 'Trip', prompt: 'Plan it', fields: [{ key: 'city', label: 'City', type: 'text' }] };
    const replyBlocks = [{ id: 'b0', kind: 'answer', rawText: 'Before I plan:' }, { id: 'b1', kind: 'blocks', blocks: [form], fallbackText: 'Trip' }];
    const silent = chat({ status: 'completed', reply: 'Handed back.', userMetadata: message, startedAt: NOW - 3 * HOUR });
    const asking = chat({ status: 'completed', reply: 'Which branch?', userMetadata: message, startedAt: NOW - 3 * HOUR });
    const carded = chat({ status: 'completed', reply: 'Before I plan:', replyBlocks, userMetadata: message, startedAt: NOW - 2 * HOUR });
    const shown = chat({ status: 'completed', reply: 'The peer says: done.', userMetadata: message, counted: true, startedAt: NOW - 2 * HOUR });
    const failed = chat({ status: 'error', error: 'boom', userMetadata: message, startedAt: NOW - HOUR });
    const items = byNode((await poll()).drafts);
    assert.equal(items.has(silent), false);
    assert.equal(items.has(asking), false);
    assert.deepEqual([items.get(carded)?.subtype, items.get(shown)?.subtype, items.get(failed)?.subtype], ['michi_waiting', 'michi_done', 'michi_waiting']);
  });

  test('a chat Michi still owes a wake is not done; it is done once the wake has begun or settled', async () => {
    const owed = chat({ status: 'completed', reply: 'Started two Runs.', startedAt: NOW - HOUR });
    const begun = chat({ status: 'completed', reply: 'Both Runs finished.', startedAt: NOW - HOUR });
    const owe = (id: string, nodeId: string) => oweWake({
      id, ownerUserId: null, workspaceId: 'ws', targetNodeId: nodeId, sourceKind: 'run_end', sourceRef: `watch-${id}`, callerTurnId: null,
    });
    owe('agent-watch-1', owed);
    // The wake's own turn is the chat's latest: it began, so nothing is owed any more.
    owe(`${begun}-t0`, begun);
    let items = byNode((await poll()).drafts);
    assert.equal(items.has(owed), false);
    assert.equal(items.get(begun)?.subtype, 'michi_done');
    assert.equal(settleWake('agent-watch-1', 'undeliverable', 'watch_gone'), true);
    items = byNode((await poll()).drafts);
    assert.equal(items.get(owed)?.subtype, 'michi_done');
  });

  test('skipping a card clears its Today wait at once, though no turn follows; answering one of two leaves it', async () => {
    const form = { id: 'cb-form', type: 'form', title: 'Trip', fields: [{ key: 'city', label: 'City', type: 'text' }] };
    const when = { id: 'cb-poll', type: 'poll', question: 'When?', options: ['Mon', 'Tue'] };
    const card = chat({ status: 'completed', reply: 'Trip', replyBlocks: [{ id: 'b1', kind: 'blocks', blocks: [form, when] }] });
    const { result, drafts } = await poll();
    applySourcePoll({ source: 'michi', result, drafts, now: NOW });
    assert.equal(getItemByKey(`michi:node:${card}`)?.subtype, 'michi_waiting');
    const bus = new CompanionEventBus();
    const reasons: string[] = [];
    const unsubscribe = bus.subscribe({ changed: (event) => { reasons.push(event.reason); } });
    const checked: string[] = [];
    // The default block signal, as server.ts starts it; the hub never sends a turn event here.
    const stop = watchConversationWaiting({
      hub: { subscribeBackground: () => () => {} },
      bus,
      resolveWaitingItem: (id) => { checked.push(id); return resolveMichiWaitingItem(id, () => null, NOW + 1); },
    });
    const store = (blockId: string) => recordBlockSubmission({
      workspaceId: 'ws', ownerUserId: 'local-user', host: { kind: 'chat', nodeId: card, messageId: `${card}-t0-a` },
      blockId, signature: 'sig', value: null, text: '',
    });
    try {
      store('cb-form');
      assert.equal(getItemByKey(`michi:node:${card}`)?.status, 'seen', 'the poll still waits');
      store('cb-poll');
      assert.equal(getItemByKey(`michi:node:${card}`)?.status, 'resolved');
      assert.deepEqual(reasons, ['items']);
    } finally {
      stop();
      unsubscribe();
    }
    store('cb-later');
    assert.deepEqual(checked, [card, card], 'stopped, it hears no more');
  });

  test('versions hold while the state holds; entering stalled is a new version; the age is a display field', async () => {
    const failed = chat({ status: 'error', error: 'boom', startedAt: NOW - 2 * HOUR });
    const done = chat({ status: 'completed', reply: 'Finished', startedAt: NOW - HOUR });
    const first = byNode((await poll(NOW)).drafts);
    const again = byNode((await poll(NOW + 10 * MINUTE)).drafts);
    assert.equal(again.get(failed)!.version, first.get(failed)!.version);
    assert.equal(again.get(done)!.version, first.get(done)!.version);

    const later = byNode((await poll(NOW + 3 * DAY)).drafts);
    assert.equal(later.get(failed)!.subtype, 'michi_stalled');
    assert.notEqual(later.get(failed)!.version, first.get(failed)!.version, 'stalled is news (R2.8)');
    assert.equal(later.has(done), false, 'done only for three days unless opened');
    const day4 = byNode((await poll(NOW + 4 * DAY)).drafts);
    assert.equal(day4.get(failed)!.version, later.get(failed)!.version);
    assert.notEqual(day4.get(failed)!.summary, later.get(failed)!.summary);
  });

  test('a done conversation the Companion delegated is the worker report\'s, not the feed\'s', async () => {
    const worker = chat({ status: 'completed', reply: 'Here is the fix.', startedAt: NOW - HOUR });
    recordDelegation({ workspaceId: 'ws', nodeId: worker, title: 'Fix it', now: NOW - 2 * HOUR });
    let drafts = byNode((await poll(NOW)).drafts);
    assert.equal(drafts.has(worker), false, 'while the delegation is open');
    markDelegationReported(worker, `${worker}-t0-a`, NOW);
    closeDelegation(worker, NOW);
    drafts = byNode((await poll(NOW + MINUTE)).drafts);
    assert.equal(drafts.has(worker), false, 'the reply it reported');

    const other = chat({ status: 'completed', reply: 'Done too', startedAt: NOW - HOUR });
    recordDelegation({ workspaceId: 'ws', nodeId: other, title: 'Other', now: NOW - 2 * HOUR });
    closeDelegation(other, NOW);
    assert.equal(byNode((await poll(NOW + 2 * MINUTE)).drafts).get(other)?.subtype, 'michi_done', 'closed without a report: the user\'s again');
  });

  test('a delegation the MVP left (closed by 0082, never by the MVP) no longer hides its reply (DESIGN-v2 §4)', async () => {
    const left = chat({ status: 'completed', reply: 'Old work done', startedAt: NOW - HOUR });
    getDb().prepare(`INSERT INTO companion_delegations (id, owner_user_id, workspace_id, node_id, title, created_at)
      VALUES ('cmd-mvp', 'local-user', 'ws', ?, 'Old work', ?)`).run(left, NOW - 2 * HOUR);
    assert.equal(byNode((await poll(NOW)).drafts).get(left)?.subtype, 'michi_done', 'no worker report covers it');
  });

  test('the user took over only by writing themselves: the agent\'s follow-ups and its thread messages never count (DESIGN-v2 §4)', () => {
    getDb().prepare(`INSERT INTO workspaces (id, name, settings, created_at, updated_at) VALUES ('ws-agent', 'Michi', ?, 1, 1)`)
      .run(JSON.stringify({ system: 'assistant' }));
    getDb().prepare(`INSERT INTO nodes (id, workspace_id, kind, title, status, created_at) VALUES ('n-v', 'ws-agent', 'chat', 'V', 'idle', 1)`).run();
    const worker = chat({ status: 'completed', reply: 'Done', startedAt: NOW - HOUR });
    const message = getDb().prepare('INSERT INTO messages (id, node_id, role, content, metadata, seq, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    message.run('m-send', worker, 'user', 'Follow-up', JSON.stringify({ threadMessage: { fromNodeId: 'n-v' }, companionSend: { runId: 'cmr-1', via: 'card' } }), 10, NOW);
    message.run('m-mvp', worker, 'user', 'From the assistant', JSON.stringify({ threadMessage: { fromNodeId: 'n-v' } }), 11, NOW);
    message.run('m-job', worker, 'user', 'Not JSON', '{', 12, NOW);
    const source = createMichiSource({ live: () => null });
    assert.equal(source.workerStates([worker]).get(worker)!.userTookOver, true, 'a message Michi cannot read counts as the user\'s');
    getDb().prepare("DELETE FROM messages WHERE id = 'm-job'").run();
    assert.equal(source.workerStates([worker]).get(worker)!.userTookOver, false, 'the brief and the agent\'s own messages');
    message.run('m-peer', worker, 'user', 'From a peer thread', JSON.stringify({ threadMessage: { fromNodeId: 'c-peer' } }), 13, NOW);
    assert.equal(source.workerStates([worker]).get(worker)!.userTookOver, true, 'a thread the user runs is the user\'s doing');
  });

  test('a scheduled job whose latest finished run failed waits on the user until a run succeeds', async () => {
    const db = getDb();
    db.prepare(`INSERT INTO scheduled_jobs (id, owner_user_id, workspace_id, name, prompt, schedule, created_at, updated_at)
      VALUES (?, NULL, 'ws', ?, 'p', '{"kind":"every","minutes":60}', 1, 1)`).run('job-1', 'Nightly report');
    db.prepare(`INSERT INTO scheduled_jobs (id, owner_user_id, workspace_id, name, prompt, schedule, created_at, updated_at, execution_kind)
      VALUES ('job-m', NULL, 'ws', 'Maintenance', 'p', '{"kind":"every","minutes":60}', 1, 1, 'maintenance')`).run();
    const run = db.prepare(`INSERT INTO scheduled_job_runs (id, job_id, workspace_id, trigger, status, started_at, finished_at, error, claimed_by)
      VALUES (?, ?, 'ws', 'scheduled', ?, ?, ?, ?, 'test')`);
    run.run('run-1', 'job-1', 'succeeded', NOW - 3 * HOUR, NOW - 3 * HOUR + 1, null);
    run.run('run-2', 'job-1', 'timed_out', NOW - 2 * HOUR, NOW - 2 * HOUR + 1, 'Timed out after 30 min\nmore');
    run.run('run-3', 'job-1', 'running', NOW - MINUTE, null, null);
    run.run('run-m', 'job-m', 'failed', NOW - HOUR, NOW - HOUR + 1, 'boom');

    let job = (await poll(NOW)).drafts.find((draft) => draft.itemKey.startsWith('michi:job:'));
    assert.ok(job);
    assert.deepEqual([job.itemKey, job.subtype, job.bucket, job.severity, job.version, job.title, job.summary],
      ['michi:job:job-1', 'michi_scheduled_failed', 'needs_you', 'digest', 'run-2', 'Scheduled job "Nightly report" timed out', 'Timed out after 30 min']);
    assert.equal((await poll(NOW)).drafts.filter((draft) => draft.itemKey.startsWith('michi:job:')).length, 1, 'never the Meta agent\'s maintenance');

    db.prepare(`UPDATE scheduled_job_runs SET status = 'succeeded', finished_at = ? WHERE id = 'run-3'`).run(NOW);
    job = (await poll(NOW + MINUTE)).drafts.find((draft) => draft.itemKey.startsWith('michi:job:'));
    assert.equal(job, undefined);
  });

  test('Today surfaces unattended interruptions and auto-paused failures with Notify off', async () => {
    const db = getDb();
    db.prepare(`INSERT INTO scheduled_jobs (id, workspace_id, name, prompt, schedule, created_at, updated_at, run_mode, notify, auto_paused)
      VALUES ('job-u', 'ws', 'Nightly check', 'p', '{"kind":"every","everySeconds":3600}', 1, 1, 'unattended', 0, 0)`).run();
    db.prepare(`INSERT INTO scheduled_job_runs (id, job_id, workspace_id, trigger, status, started_at, finished_at, error, claimed_by)
      VALUES ('run-u', 'job-u', 'ws', 'scheduled', 'interrupted', ?, ?, 'Michi stopped', 'test')`).run(NOW - HOUR, NOW);
    let item = (await poll(NOW)).drafts.find((draft) => draft.itemKey === 'michi:job:job-u');
    assert.ok(item);
    assert.equal(item.title, 'Scheduled job "Nightly check" was interrupted');
    db.prepare("UPDATE scheduled_jobs SET run_mode='interactive' WHERE id='job-u'").run();
    assert.equal((await poll(NOW)).drafts.some((draft) => draft.itemKey === 'michi:job:job-u'), false);
    db.prepare("UPDATE scheduled_jobs SET run_mode='unattended', auto_paused=1 WHERE id='job-u'").run();
    db.prepare("UPDATE scheduled_job_runs SET status='failed' WHERE id='run-u'").run();
    item = (await poll(NOW)).drafts.find((draft) => draft.itemKey === 'michi:job:job-u');
    assert.ok(item);
    db.prepare("UPDATE scheduled_jobs SET enabled=0 WHERE id='job-u'").run();
    assert.equal((await poll(NOW)).drafts.some((draft) => draft.itemKey === 'michi:job:job-u'), false);
    db.prepare(`UPDATE scheduled_jobs SET schedule='{"kind":"at","at":1}' WHERE id='job-u'`).run();
    assert.ok((await poll(NOW)).drafts.find((draft) => draft.itemKey === 'michi:job:job-u'),
      'a one-shot job switched off after running still reports failure with Notify off');
  });

  test('a failed job retried says so while its run goes or waits for a slot, and a run that ends well clears its row at once', async () => {
    const db = getDb();
    db.prepare(`INSERT INTO scheduled_jobs (id, owner_user_id, workspace_id, name, prompt, schedule, created_at, updated_at, next_run_at)
      VALUES ('job-1', NULL, 'ws', 'Nightly report', 'p', '{"kind":"every","minutes":60}', 1, 1, ?)`).run(NOW + HOUR);
    const run = db.prepare(`INSERT INTO scheduled_job_runs (id, job_id, workspace_id, trigger, status, started_at, finished_at, error, claimed_by)
      VALUES (?, 'job-1', 'ws', ?, ?, ?, ?, ?, 'test')`);
    run.run('run-1', 'scheduled', 'failed', NOW - HOUR, NOW - HOUR + 1, 'failed to load AWS credentials');
    const store = async (now: number) => {
      const { result, drafts } = await poll(now);
      applySourcePoll({ source: 'michi', result, drafts, now });
      return getItemByKey('michi:job:job-1');
    };
    assert.equal((await store(NOW))?.facts.retrying, false);

    // Every slot was taken: the retry made it due, so it waits in the due loop.
    db.prepare('UPDATE scheduled_jobs SET next_run_at = ? WHERE id = ?').run(NOW, 'job-1');
    assert.equal((await store(NOW + 1))?.facts.retrying, true);
    db.prepare('UPDATE scheduled_jobs SET next_run_at = ? WHERE id = ?').run(NOW + HOUR, 'job-1');
    run.run('run-2', 'manual', 'running', NOW + 2, null, null);
    const item = await store(NOW + 2);
    assert.deepEqual([item?.facts.retrying, item?.version, item?.status], [true, 'run-1', 'seen'], 'the same failure, now being retried');

    const bus = new ScheduledJobEventBus();
    const events = new CompanionEventBus();
    const changes: string[] = [];
    const unsubscribe = events.subscribe({ changed: (event) => { changes.push(event.reason); } });
    let polls = 0;
    const stop = watchScheduledJobItems({ bus, events, pollSoon: () => { polls += 1; }, resolveJobItem: (jobId) => resolveMichiJobItem(jobId, NOW + 3) });
    const event = (phase: 'started' | 'finished', jobId = 'job-1') => bus.publish({
      phase, runId: 'run-2', jobId, jobName: 'Nightly report', workspaceId: 'ws', nodeId: null, treeId: null,
      status: phase === 'started' ? 'running' : 'succeeded', summary: null, error: null, notify: false, at: NOW + 3,
    });
    try {
      event('started');
      event('started', 'job-without-a-row');
      assert.equal(polls, 1, 'a run start refreshes only a job Today shows');
      assert.equal(resolveMichiJobItem('job-1', NOW + 3), false, 'its latest finished run still failed');

      db.prepare("UPDATE scheduled_job_runs SET status = 'succeeded', finished_at = ? WHERE id = 'run-2'").run(NOW + 3);
      event('finished');
      assert.equal(getItemByKey('michi:job:job-1')?.status, 'resolved');
      assert.deepEqual(changes, ['items']);
      assert.equal(polls, 1, 'cleared without waiting for a poll');
    } finally {
      stop();
      unsubscribe();
    }
  });

  test('a Continue in a failed run\'s own thread retries it there: Retrying while it goes, kept when it fails, cleared at once when it completes', async () => {
    const db = getDb();
    const finished = NOW - HOUR;
    // A reused thread: an earlier run's completed turn, then the run that timed out.
    seedConversation({ nodeId: 'c-run', workspaceId: 'ws', turns: [
      { id: 'c-run-old', status: 'completed', startedAt: NOW - 3 * HOUR },
      { id: 'c-run-t0', status: 'cancelled', startedAt: finished - 30 * MINUTE, completedAt: finished },
    ] });
    chat({ status: 'completed', startedAt: NOW - MINUTE }, { nodeId: 'c-other' });
    db.prepare(`INSERT INTO scheduled_jobs (id, owner_user_id, workspace_id, name, prompt, schedule, created_at, updated_at, next_run_at)
      VALUES ('job-1', NULL, 'ws', 'Worktree check', 'p', '{"kind":"every","minutes":60}', 1, 1, ?)`).run(NOW + HOUR);
    db.prepare(`INSERT INTO scheduled_job_runs (id, job_id, workspace_id, node_id, turn_id, trigger, status, started_at, finished_at, error, claimed_by)
      VALUES ('run-1', 'job-1', 'ws', 'c-run', 'c-run-t0', 'scheduled', 'timed_out', ?, ?, 'Timed out after 30 min', 'test')`).run(finished - 30 * MINUTE, finished);
    const turn = db.prepare(`INSERT INTO turns(turn_id,node_id,assistant_message_id,status,started_at,completed_at,updated_at) VALUES (?,'c-run',?,?,?,?,?)`);
    const store = async (now: number) => {
      const { result, drafts } = await poll(now);
      applySourcePoll({ source: 'michi', result, drafts, now });
      return getItemByKey('michi:job:job-1');
    };
    let item = await store(NOW);
    assert.deepEqual([item?.facts.retrying, item?.version], [false, 'run-1'], 'a completed turn from before the run is not a retry');

    turn.run('c-run-t1', 'c-run-t1-a', 'active', NOW + 1, null, NOW + 1);
    item = await store(NOW + 1);
    assert.deepEqual([item?.facts.retrying, item?.version, item?.status], [true, 'run-1', 'seen'], 'the same failure, being continued');

    let send!: (chatId: string, event: ChatStreamEvent) => void;
    const bus = new ScheduledJobEventBus();
    const events = new CompanionEventBus();
    const changes: string[] = [];
    const unsubscribe = events.subscribe({ changed: (event) => { changes.push(event.reason); } });
    let polls = 0;
    const stop = watchScheduledJobItems({
      bus, events, pollSoon: () => { polls += 1; },
      hub: { subscribeBackground: (subscriber) => { send = subscriber.send; return () => {}; } },
      resolveJobItem: (jobId) => resolveMichiJobItem(jobId, NOW + 3),
    });
    const frame = (event: 'turn_start' | 'done' | 'error', nodeId: string, turnId: string) =>
      send(nodeId, { event, data: { nodeId, turnId } } as unknown as ChatStreamEvent);
    try {
      frame('turn_start', 'c-run', 'c-run-t1');
      frame('turn_start', 'c-other', 'c-other-t0');
      frame('done', 'c-other', 'c-other-t0');
      assert.equal(polls, 1, 'only a turn in a failed run\'s thread moves its row');

      db.prepare("UPDATE turns SET status='error', completed_at=? WHERE turn_id='c-run-t1'").run(NOW + 2);
      frame('error', 'c-run', 'c-run-t1');
      assert.deepEqual([getItemByKey('michi:job:job-1')?.status, polls], ['seen', 2], 'a Continue that failed keeps the row');
      item = await store(NOW + 2);
      assert.deepEqual([item?.facts.retrying, item?.status], [false, 'seen']);

      turn.run('c-run-t2', 'c-run-t2-a', 'completed', NOW + 3, NOW + 3, NOW + 3);
      frame('done', 'c-run', 'c-run-t2');
      assert.equal(getItemByKey('michi:job:job-1')?.status, 'resolved');
      assert.deepEqual([changes, polls], [['items'], 2], 'cleared without waiting for a poll');
      assert.equal((await store(NOW + 4))?.status, 'resolved', 'the next poll does not restore it');
    } finally {
      stop();
      unsubscribe();
    }
  });

  test('a whole poll stores as a baseline first, then as news; an emptied feed resolves after two polls', async () => {
    const failed = chat({ status: 'error', error: 'boom', startedAt: NOW - HOUR });
    const source = createMichiSource({ live: () => null });
    const store = async (now: number) => {
      const previous = getSnapshots('michi');
      const result = await source.poll({ settings, now, previous });
      return applySourcePoll({ source: 'michi', result, drafts: source.draft({ observations: result.observations, previous, settings, now }), now });
    };
    assert.equal((await store(NOW)).baseline, true);
    assert.equal(getItemByKey(`michi:node:${failed}`)?.status, 'seen', 'what was there before is not news');
    const fresh = chat({ status: 'completed', reply: 'Which one?', startedAt: NOW });
    await store(NOW + MINUTE);
    assert.equal(getItemByKey(`michi:node:${fresh}`)?.status, 'new');

    // The user answers both: the feed empties, which is no suspect drop thanks to the list object.
    getDb().prepare("INSERT INTO messages(id,node_id,role,content,seq,created_at) VALUES ('later-1',?,'user','ok',99,?)").run(failed, NOW + 2 * MINUTE);
    getDb().prepare("INSERT INTO messages(id,node_id,role,content,seq,created_at) VALUES ('later-2',?,'user','ok',99,?)").run(fresh, NOW + 2 * MINUTE);
    assert.equal((await store(NOW + 3 * MINUTE)).outcome, 'applied');
    assert.equal(getItemByKey(`michi:node:${failed}`)?.status, 'seen', 'one absence only counts');
    assert.equal((await store(NOW + 4 * MINUTE)).resolved.length, 2);
    assert.equal(getItemByKey(`michi:node:${fresh}`)?.status, 'resolved');
  });

  test('once the user had a failure on screen, its stored item resolves after two polls and focus no longer says it waits', async () => {
    const failed = chat({ status: 'error', error: 'boom', startedAt: NOW - HOUR });
    const unseen = chat({ status: 'error', error: 'boom', startedAt: NOW - 2 * HOUR });
    const source = createMichiSource({ live: () => null });
    const store = async (now: number) => {
      const previous = getSnapshots('michi');
      const result = await source.poll({ settings, now, previous });
      return applySourcePoll({ source: 'michi', result, drafts: source.draft({ observations: result.observations, previous, settings, now }), now });
    };
    await store(NOW);
    assert.deepEqual(source.focusSnapshot(NOW).map((entry) => [entry.nodeId, entry.state]), [[failed, 'waiting'], [unseen, 'waiting']]);

    viewed(failed, NOW + MINUTE);
    assert.equal((await store(NOW + 2 * MINUTE)).outcome, 'applied');
    assert.equal(getItemByKey(`michi:node:${failed}`)?.status, 'seen', 'one absence only counts');
    assert.equal((await store(NOW + 3 * MINUTE)).resolved.length, 1);
    assert.equal(getItemByKey(`michi:node:${failed}`)?.status, 'resolved');
    assert.equal(getItemByKey(`michi:node:${unseen}`)?.status, 'seen', 'the one not looked at still waits');
    assert.deepEqual(source.focusSnapshot(NOW + 3 * MINUTE).map((entry) => [entry.nodeId, entry.state]), [[failed, 'idle'], [unseen, 'waiting']]);
  });

  test('answering an ordinary conversation removes its Today wait and broadcasts the updated snapshot immediately', async () => {
    const nodeId = chat({ status: 'active' });
    let waiting = true;
    const live: HomeLiveWaitReader = () => waiting ? { kind: 'question', text: 'Switch to Bedrock?' } : null;
    const { result, drafts } = await poll(NOW, live);
    applySourcePoll({ source: 'michi', result, drafts, now: NOW });
    assert.equal(snapshotDto({ now: NOW, conversation: null }).items.length, 1);
    let send!: (chatId: string, event: ChatStreamEvent) => void;
    const bus = new CompanionEventBus();
    const snapshots: Array<{ reason: string; needsYou: number; items: number }> = [];
    const unsubscribe = bus.subscribe({ changed: (event) => {
      const snapshot = snapshotDto({ now: NOW + 1, conversation: null });
      snapshots.push({ reason: event.reason, needsYou: snapshot.counts.needsYou, items: snapshot.items.length });
    } });
    const stop = watchConversationWaiting({
      hub: { subscribeBackground: (subscriber) => { send = subscriber.send; return () => {}; } },
      bus,
      conversationNodeId: () => 'michi-chat',
      resolveWaitingItem: (id) => resolveMichiWaitingItem(id, live, NOW + 1),
    });
    try {
      waiting = false;
      const answer = { event: 'user_input_resolved', data: { nodeId, turnId: `${nodeId}-t0`, requestId: 1, answers: [] } } as ChatStreamEvent;
      send(nodeId, answer);
      assert.equal(getItemByKey(`michi:node:${nodeId}`)?.status, 'resolved');
      assert.deepEqual(snapshots, [{ reason: 'items', needsYou: 0, items: 0 }]);
      send(nodeId, answer);
      assert.equal(snapshots.length, 1, 'duplicate answers do not emit another change');

      const after = await poll(NOW + 2, live);
      applySourcePoll({ source: 'michi', ...after, now: NOW + 2 });
      assert.equal(snapshotDto({ now: NOW + 2, conversation: null }).items.length, 0, 'the next poll does not restore the answered wait');
    } finally {
      stop();
      unsubscribe();
    }
  });

  test('a late answer keeps a newer wait, while approved and stalled conversations clear as soon as they resume', async () => {
    const question = chat({ status: 'active' });
    const approval = chat({ status: 'active' });
    const stalled = chat({ status: 'active', startedAt: NOW - 4 * DAY });
    const waits = new Map<string, NonNullable<ReturnType<HomeLiveWaitReader>>>([
      [question, { kind: 'question' as const, text: 'A newer question' }],
      [approval, { kind: 'approval' as const, text: 'Run tests' }],
      [stalled, { kind: 'question' as const, text: 'Continue?' }],
    ]);
    const live: HomeLiveWaitReader = (id) => waits.get(id) ?? null;
    const { result, drafts } = await poll(NOW, live);
    applySourcePoll({ source: 'michi', result, drafts, now: NOW });
    assert.equal(getItemByKey(`michi:node:${stalled}`)?.subtype, 'michi_stalled');
    assert.equal(resolveMichiWaitingItem(question, live, NOW + 1), false, 'the current question is still unanswered');
    assert.equal(getItemByKey(`michi:node:${question}`)?.status, 'seen');
    waits.delete(approval);
    waits.delete(stalled);
    assert.equal(resolveMichiWaitingItem(approval, live, NOW + 1), true);
    assert.equal(resolveMichiWaitingItem(stalled, live, NOW + 1), true);
    assert.deepEqual(snapshotDto({ now: NOW + 1, conversation: null }).items.map((item) => item.itemKey), [`michi:node:${question}`]);
  });

  test('focus: what the user wrote in during the last three hours, newest first, with its state', () => {
    const live: HomeLiveWaitReader = (nodeId) => (nodeId === 'c-waiting' ? { kind: 'question', text: 'Which?' } : null);
    chat({ status: 'active', startedAt: NOW - 10 * MINUTE }, { nodeId: 'c-running', title: 'Refactor' });
    chat({ status: 'active', startedAt: NOW - 20 * MINUTE }, { nodeId: 'c-waiting', title: 'Plan' });
    chat({ status: 'completed', reply: 'ok', startedAt: NOW - 30 * MINUTE }, { nodeId: 'c-idle', title: 'Notes' });
    chat({ status: 'completed', reply: 'ok', startedAt: NOW - 4 * HOUR }, { nodeId: 'c-old', title: 'Old' });
    chat({ status: 'completed', reply: 'ok', startedAt: NOW - 5 * MINUTE }, { nodeId: 'c-private', workspaceId: 'ws-off' });
    // Only Michi wrote here lately: an Agent Run wake's prompt is its turn's user message.
    chat({ status: 'completed', reply: 'ok', startedAt: NOW - 2 * MINUTE,
      userMetadata: { agentRunWake: { kind: 'end', runIds: ['run-1'] } } }, { nodeId: 'c-woken', title: 'Woken' });
    const focus = createMichiSource({ live }).focusSnapshot(NOW);
    assert.deepEqual(focus.map((entry) => [entry.nodeId, entry.state, entry.title, entry.workspaceName]), [
      ['c-running', 'running', 'Refactor', 'sample-project'],
      ['c-waiting', 'waiting', 'Plan', 'sample-project'],
      ['c-idle', 'idle', 'Notes', 'sample-project'],
    ]);
  });

  test('a temporary chat is never an item nor in focus, whatever its state', async () => {
    const failed = chat({ status: 'error', error: 'secret failure', startedAt: NOW - 2 * HOUR }, { title: 'Secret plan' });
    const asked = chat({ status: 'completed', reply: 'Should I send it?', startedAt: NOW - 10 * MINUTE });
    const ordinary = chat({ status: 'error', error: 'boom', startedAt: NOW - HOUR });
    getDb().prepare("UPDATE nodes SET memory_mode = 'off' WHERE id IN (?, ?)").run(failed, asked);
    const { drafts } = await poll();
    assert.deepEqual([...byNode(drafts).keys()], [ordinary]);
    assert.deepEqual(createMichiSource({ live: () => null }).focusSnapshot(NOW).map((entry) => entry.nodeId), [ordinary]);
  });

  test('worker states: the reply, when it ended, whether the user saw it or wrote in it', () => {
    const worker = chat({ status: 'completed', reply: 'Here is the fix.', startedAt: NOW - HOUR }, { title: 'Fix it' });
    const busy = chat({ status: 'active', startedAt: NOW - MINUTE });
    const takenOver = chat({ status: 'completed', reply: 'Done', startedAt: NOW - HOUR }, { userMessageAt: NOW - 30 * MINUTE });
    viewed(worker, NOW - 2 * HOUR);
    const states = createMichiSource().workerStates([worker, busy, takenOver, 'missing']);
    const state = states.get(worker)!;
    assert.deepEqual([state.exists, state.turnStatus, state.messageId, state.endedAt, state.reply, state.viewedAt, state.userTookOver, state.title],
      [true, 'completed', `${worker}-t0-a`, NOW - HOUR + 10, 'Here is the fix.', NOW - 2 * HOUR, false, 'Fix it']);
    assert.equal(states.get(busy)!.endedAt, null);
    assert.equal(states.get(takenOver)!.userTookOver, true);
    assert.equal(states.has('missing'), false);
  });

  test('a new thread another machine asks to start waits on Today as an approval, in readable workspaces only, and goes once answered', async () => {
    const ask = getDb().prepare(`INSERT INTO peer_inbound_requests (source_machine_id,request_id,source_machine_name,caller_connection_id,op,args_hash,
        workspace_id,node_id,turn_id,text,from_node_id,from_title,hop,reply_returns,state,created_at,updated_at)
      VALUES ('mac-id',?,'Mac','conn-mac','start_thread','h',?,?,?, 'Run the soak test r4.','n-mac-src','Release prep',1,1,?,?,?)`);
    ask.run('req-1', 'ws', 'n-new-1', 'peer-1', 'awaiting_approval', NOW - 5 * MINUTE, NOW - 5 * MINUTE);
    ask.run('req-off', 'ws-off', 'n-new-2', 'peer-2', 'awaiting_approval', NOW - 5 * MINUTE, NOW - 5 * MINUTE);
    ask.run('req-done', 'ws', 'n-new-3', 'peer-3', 'declined', NOW - 5 * MINUTE, NOW - 5 * MINUTE);
    const { result, drafts } = await poll();
    const peers = drafts.filter((draft) => draft.itemKey.startsWith('michi:peer:'));
    assert.equal(peers.length, 1);
    const [item] = peers;
    assert.deepEqual([item.itemKey, item.subtype, item.bucket, item.title, item.summary, item.target],
      ['michi:peer:mac-id:req-1', 'michi_waiting', 'needs_you', 'Start a thread in sample-project', 'Waiting for your approval: From Mac · “Release prep”', null]);
    assert.deepEqual([item.facts.peerApproval, item.facts.wait, item.facts.waitingSince], ['mac-id:req-1', 'approval', NOW - 5 * MINUTE]);
    assert.match(result.detail ?? '', /^1 waiting on you/);

    applySourcePoll({ source: 'michi', result, drafts, now: NOW });
    assert.notEqual(getItemByKey('michi:peer:mac-id:req-1')?.status ?? 'resolved', 'resolved');
    getDb().prepare("UPDATE peer_inbound_requests SET state = 'declined' WHERE request_id = 'req-1'").run();
    assert.equal(resolvePeerApprovalItem('mac-id:req-1', NOW + MINUTE), true);
    assert.equal(getItemByKey('michi:peer:mac-id:req-1')?.status, 'resolved');
  });

  test('an Agent Run or a scheduled job another machine asks to create is named as such on Today', async () => {
    const ask = getDb().prepare(`INSERT INTO peer_inbound_requests (source_machine_id,request_id,source_machine_name,caller_connection_id,op,args_hash,
        workspace_id,node_id,turn_id,text,from_node_id,from_title,hop,reply_returns,state,created_at,updated_at)
      VALUES ('mac-id',?,'Mac','conn-mac',?,'h','ws',?,?,'Bisect the flaky spec.','n-mac-src','Release prep',1,1,'awaiting_approval',?,?)`);
    ask.run('req-run', 'start_run', 'n-run', 'peer-run', NOW - 5 * MINUTE, NOW - 5 * MINUTE);
    ask.run('req-job', 'create_scheduled_job', 'n-job', 'peer-job', NOW - 4 * MINUTE, NOW - 4 * MINUTE);
    const { drafts } = await poll();
    const titles = Object.fromEntries(drafts.filter((draft) => draft.itemKey.startsWith('michi:peer:')).map((draft) => [draft.itemKey, draft.title]));
    assert.deepEqual(titles, {
      'michi:peer:mac-id:req-run': 'Start an agent in sample-project',
      'michi:peer:mac-id:req-job': 'Create a scheduled job in sample-project',
    });
  });

  test('a Michi source turned off reports disabled and observes nothing', async () => {
    const off = structuredClone(settings);
    off.sources.michi.enabled = false;
    const result = await createMichiSource().poll({ settings: off, now: NOW, previous: new Map() });
    assert.deepEqual([result.ok, result.error, result.observations.length], [false, 'disabled', 0]);
  });
});
