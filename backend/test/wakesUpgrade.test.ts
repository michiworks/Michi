/**
 * Upgrading a data.db that a build before the wakes table (migration 0121)
 * left, and downgrading then upgrading again: the Agent Run Watch part of
 * boot reconciliation (services/wakes/wakeBoot.ts step 1), the send_to_thread
 * part (step 2), the dual write of agent_run_watches.delivery_status and
 * thread_message_wakes.state (spec R3), the backup record of wakes (R4), and
 * script workflow runs (spec R2): a run that ended before the upgrade owes
 * no wake and never wakes its chat, while one still running wakes it once
 * when it ends.
 *
 * The old database is the current schema with 0121 taken back out (the
 * wakes table and its indexes dropped, the ledger entry removed): 0121 adds
 * nothing else. Its rows are written through the repository, and Watches are
 * fired with raw SQL, as a pre-wakes build did (no wakes row). Then the
 * test boots as server.ts does: initDb() applies 0121,
 * recoverInterruptedTurns(now), then reconcileWakesAtBoot({ now }).
 */
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AgentRunCompletionMode, AgentRunEventType, AgentRunInvocationMode, AgentRunStatus, BACKEND_RESTARTED_ERROR,
  applyTurnEvent, createDurableTurn, threadMessageBody, type ChatStreamEvent, type EffectiveAgentDefinitionV1,
} from 'michi-shared';
import { createAgentRunWakeSources } from '../src/agents/runs/agentRunWakeSources';
import { exportAgentRunBackup } from '../src/services/agentRunBackup';
import { AgentRunsRepository } from '../src/services/agentRunsRepository';
import { closeDb, getDb, initDb } from '../src/services/db';
import { beginTurn, finalizeTurn, recoverInterruptedTurns } from '../src/services/dbRepository';
import { threadReplyTurnId } from '../src/agents/threadMessageWakes';
import { createThreadWake, getThreadWake } from '../src/services/threadMessageWakeStore';
import { createThreadReplyWakeSource } from '../src/services/wakes/threadReplyWakeSource';
import { reconcileWakesAtBoot } from '../src/services/wakes/wakeBoot';
import { WakeDispatcher } from '../src/services/wakes/wakeDispatcher';
import { WakeSourceRegistry } from '../src/services/wakes/wakeSources';
import { getWake, listPendingWakes, oweWake, settleWake } from '../src/services/wakes/wakeStore';
import { recordingWakeHub } from './helpers/agentRunWakes';
import { scriptRunEndWakeHarness } from './helpers/scriptRunEndWakes';
import {
  CALLER as WF_CALLER, caller as workflowCaller, FakeSteps, makeService, OWNER as WF_OWNER, THREAD_NODE as WF_THREAD, until,
  WORKSPACE as WF_WORKSPACE,
} from './helpers/scriptWorkflows';
import type { ScriptWorkflowService } from '../src/services/workflows/service';

const OWNER = 'owner-a';
const WS = 'ws-a';
const CHAT = 'chat';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = 400 * DAY;

const effectiveDefinition: EffectiveAgentDefinitionV1 = {
  version: 1, name: 'Worker', description: 'Works', instructions: 'Work',
  runtimeProfile: { version: 1, runtimeId: 'pi' }, fallbackChain: [],
  capabilitySnapshot: { version: 1, entries: [] },
  permissionPolicy: { version: 1, preset: 'research', categories: {}, maxDelegationDepth: 1,
    maxConcurrentRuns: 2, maxWallTimeMs: 60_000, maxAttempts: 2 },
  contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true,
    allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 1000 },
};

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-wakes-upgrade-'));
  process.env.MICHI_DATA_DIR = tmpDir;
  closeDb();
});

afterEach(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** A data.db as a build before 0121 left it, open, with a chat and the turn that set its Watches. */
function oldDatabase(): void {
  initDb();
  const db = getDb();
  db.exec("DROP TABLE wakes; DELETE FROM schema_migrations WHERE version = '0121_wakes'");
  db.exec(`INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES ('${WS}', 'W', '${OWNER}', 1, 1);
    INSERT INTO nodes (id, workspace_id, kind, status, created_at) VALUES ('${CHAT}', '${WS}', 'chat', 'idle', 1);
    INSERT INTO turns (turn_id, node_id, assistant_message_id, status, started_at, updated_at)
      VALUES ('parent-turn', '${CHAT}', 'parent-answer', 'completed', 1, 1);`);
}

/** Boots as server.ts does: migrations, interrupted turns, then wake reconciliation. */
function boot(now = NOW) {
  closeDb();
  initDb();
  const interrupted = recoverInterruptedTurns(now);
  return { interrupted, reconciliation: reconcileWakesAtBoot({ now }) };
}

const repository = (now = NOW) => new AgentRunsRepository({ now: () => now });

function member(operationId: string): string {
  return repository().createRun({
    operationId, ownerUserId: OWNER, workspaceId: WS, definitionId: null, definitionRevision: null, effectiveDefinition,
    invocationMode: AgentRunInvocationMode.Manual, completionMode: AgentRunCompletionMode.Detach,
    parentRunId: null, parentAttemptId: null, parentNodeId: null, parentTurnId: null, parentMessageId: null, parentToolCallId: null,
    task: `Task ${operationId}`, contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 }, expectedResult: null,
    executionEnvironment: { version: 1, kind: 'shared_workspace', cwd: tmpDir, sourceWorkspaceId: WS, snapshotHash: 'a'.repeat(64), createdAt: 1 },
    expiresAt: null,
    initialEvent: { type: AgentRunEventType.RunStatusChanged, payload: { version: 1, from: null, to: AgentRunStatus.Queued } },
  }).id;
}

const CHAT_PARENT = { parentRunId: null, parentNodeId: CHAT, parentTurnId: 'parent-turn' };

/** A Watch over one new Run, as the repository writes it (active, delivery pending). */
function watch(operationId: string, completionMode: 'wake' | 'notify' = 'wake',
  parent: { parentRunId: string | null; parentNodeId: string | null; parentTurnId: string | null } = CHAT_PARENT) {
  return repository().createWatch(OWNER, WS, [member(`${operationId}-run`)], { version: 1, kind: 'manual' },
    completionMode, parent, operationId);
}

/** Fired as a build before the wakes table fired it: the Watch row only. */
function legacyFire(watchId: string, firedAt: number, deliveryStatus = 'pending'): void {
  getDb().prepare(`UPDATE agent_run_watches SET status = 'fired', fired_at = ?, updated_at = ?, delivery_status = ? WHERE id = ?`)
    .run(firedAt, firedAt, deliveryStatus, watchId);
}

function watchRow(watchId: string) {
  return { ...getDb().prepare('SELECT status, delivery_status, parent_node_id, parent_turn_id FROM agent_run_watches WHERE id = ?')
    .get(watchId) as { status: string; delivery_status: string; parent_node_id: string | null; parent_turn_id: string | null } };
}

function turnRow(turnId: string) {
  const row = getDb().prepare('SELECT status, error, user_message_id FROM turns WHERE turn_id = ?').get(turnId) as
    { status: string; error: string | null; user_message_id: string | null } | undefined;
  return row ? { ...row } : undefined;
}

const wakeCount = () => (getDb().prepare('SELECT COUNT(*) AS n FROM wakes').get() as { n: number }).n;

/** Thread fields of a boot's reconciliation when step 2 found nothing. */
const NO_THREAD_CHANGE = { threadWakesPruned: 0, threadRepliesOwed: 0, threadRepliesDelivered: 0, threadWakesSettled: 0 };

/** Delivers the owed wakes through a dispatcher with the real run_end and thread_reply sources and a hub that begins each turn. */
async function deliverOwed(now = NOW) {
  const hub = recordingWakeHub();
  const sources = new WakeSourceRegistry();
  sources.register(...createAgentRunWakeSources({ enabled: () => true, repository: repository(now) }), createThreadReplyWakeSource());
  const dispatcher = new WakeDispatcher({
    hub, ensureSession: async ({ nodeId }) => ({ id: nodeId, runtimeId: 'kiro' }) as never, acquireRestoreLock: async () => () => {},
    isLiveSession: () => true, targetUnavailable: () => null, sources, notifyUndeliverable: () => {},
  });
  // open() starts the owed wakes WAKE_BOOT_STAGGER_MS apart.
  dispatcher.open(now);
  for (let i = 0; i < 300 && listPendingWakes(Number.MAX_SAFE_INTEGER, null, 1).length > 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  dispatcher.stop();
  return hub.started;
}

describe('upgrading a database a build before the wakes table left', () => {
  test('fired chat Watches still pending are owed, recorded or settled; every other Watch is left as it was', async () => {
    oldDatabase();
    // A pre-9fc5c40ac build spared the wake turn of a pending delivery: its turns row is still active.
    const spared = watch('spared');
    legacyFire(spared.id, NOW - HOUR);
    getDb().prepare(`INSERT INTO turns (turn_id, node_id, assistant_message_id, status, started_at, updated_at)
      VALUES (?, ?, ?, 'active', 1, 1)`).run(spared.requestedTurnId, CHAT, `self-${CHAT}-${spared.requestedTurnId}`);
    const recent = watch('recent');
    legacyFire(recent.id, NOW - HOUR);
    const stale = watch('stale');
    legacyFire(stale.id, NOW - 30 * DAY);
    // A purged chat: the hard delete set the Parent columns NULL; one kept its turn id.
    const orphan = watch('orphan');
    legacyFire(orphan.id, NOW - HOUR);
    getDb().prepare('UPDATE agent_run_watches SET parent_node_id = NULL WHERE id = ?').run(orphan.id);
    const ofRun = watch('of-run', 'wake', { parentRunId: member('parent-run'), parentNodeId: null, parentTurnId: null });
    legacyFire(ofRun.id, NOW - HOUR);
    const notify = watch('notify', 'notify', { parentRunId: null, parentNodeId: null, parentTurnId: null });
    legacyFire(notify.id, NOW - HOUR);
    const active = watch('active');
    const delivered = watch('delivered');
    legacyFire(delivered.id, NOW - HOUR, 'delivered');
    const gaveUp = watch('gave-up');
    legacyFire(gaveUp.id, NOW - HOUR, 'undeliverable');

    const { interrupted, reconciliation } = boot();

    assert.equal(interrupted, 1, 'nothing is spared any more');
    assert.deepEqual(reconciliation, { pruned: 0, legacySettled: 0, watchesOwed: 1, watchesDelivered: 1, watchesSettled: 2, ...NO_THREAD_CHANGE });
    // The spared turn ends interrupted and counts as delivered: it is not run again.
    assert.deepEqual(turnRow(spared.requestedTurnId), { status: 'error', error: BACKEND_RESTARTED_ERROR, user_message_id: null });
    assert.equal(watchRow(spared.id).delivery_status, 'delivered');
    assert.equal(getWake(spared.requestedTurnId), null);
    // Fired an hour ago: owed now, with created_at = the boot, so open(bootAt) lists it.
    const owed = getWake(recent.requestedTurnId);
    assert.deepEqual(owed && [owed.state, owed.sourceKind, owed.sourceRef, owed.targetNodeId, owed.callerTurnId, owed.ownerUserId, owed.createdAt],
      ['pending', 'run_end', recent.id, CHAT, 'parent-turn', OWNER, NOW]);
    assert.deepEqual(listPendingWakes(NOW, null, 100).map((wake) => wake.id), [recent.requestedTurnId]);
    assert.equal(watchRow(recent.id).delivery_status, 'pending');
    // A month old: history, settled silently. No Parent at all: nothing can deliver it, and nothing throws.
    assert.equal(watchRow(stale.id).delivery_status, 'undeliverable');
    assert.deepEqual([watchRow(orphan.id).delivery_status, watchRow(orphan.id).parent_turn_id], ['undeliverable', 'parent-turn']);
    // A Parent Run's wake and a notify Watch stay with the Watch coordinator's sweep; active and settled ones are untouched.
    assert.deepEqual(repository().listFiredWatchesPendingDelivery().map((row) => row.id).sort(), [ofRun.id, notify.id].sort());
    assert.deepEqual([watchRow(active.id).status, watchRow(active.id).delivery_status], ['active', 'pending']);
    assert.equal(watchRow(delivered.id).delivery_status, 'delivered');
    assert.equal(watchRow(gaveUp.id).delivery_status, 'undeliverable');
    assert.equal(wakeCount(), 1);
    assert.deepEqual(getDb().prepare('PRAGMA foreign_key_check').all(), []);

    // Idempotent: the next boot changes nothing.
    assert.deepEqual(boot().reconciliation, { pruned: 0, legacySettled: 0, watchesOwed: 0, watchesDelivered: 0, watchesSettled: 0, ...NO_THREAD_CHANGE });
    assert.equal(wakeCount(), 1);

    // R4: a backup lists the owed wake for the record.
    assert.deepEqual(exportAgentRunBackup(OWNER, WS).wakes?.map((wake) => [wake.id, wake.sourceKind, wake.state]),
      [[recent.requestedTurnId, 'run_end', 'pending']]);

    // D1: the wake turn keeps its prompt as a user message marked as Michi's, so Resume can carry it on.
    const [woken, ...more] = await deliverOwed();
    assert.deepEqual(more, []);
    assert.equal(woken.turnId, recent.requestedTurnId);
    assert.match(woken.text, /^Background Agent work reached its Watch condition\./);
    assert.equal(woken.displayText, woken.text);
    assert.deepEqual(woken.userMetadata, { agentRunWake: { kind: 'end', runIds: recent.runIds } });
    // R3: the begin's dual write records the Watch delivered in the same transaction that deletes the wake.
    assert.equal(getWake(recent.requestedTurnId), null);
    assert.equal(watchRow(recent.id).delivery_status, 'delivered');
  });
});

const TARGET = 'target';

/** The target chat the sender's messages went to, beside the chat of oldDatabase(). */
function targetChat(): void {
  getDb().prepare(`INSERT INTO nodes (id, workspace_id, kind, status, created_at) VALUES (?, ?, 'chat', 'idle', 1)`).run(TARGET, WS);
}

/** A send_to_thread wake the sender (CHAT) registered, as every build since 0065 writes it, in `state`. */
function threadWake(targetTurnId: string, state: 'pending' | 'delivering' | 'delivered' | 'undeliverable' = 'pending',
  opts: { ownerUserId?: string | null; at?: number } = {}): void {
  createThreadWake({
    targetTurnId, requestedTurnId: threadReplyTurnId(targetTurnId), ownerUserId: opts.ownerUserId === undefined ? OWNER : opts.ownerUserId,
    workspaceId: WS, callerNodeId: CHAT, callerTurnId: 'parent-turn', targetNodeId: TARGET, hop: 2,
  }, opts.at ?? NOW - HOUR);
  if (state !== 'pending') getDb().prepare('UPDATE thread_message_wakes SET state = ? WHERE target_turn_id = ?').run(state, targetTurnId);
}

/** The target's turn for a message, persisted as ChatHub does, ended at `endedAt` ('active' leaves it running). */
function targetTurn(turnId: string, end: 'completed' | 'active', endedAt = NOW - HOUR): void {
  let snapshot = createDurableTurn({
    turnId, assistantId: `self-${TARGET}-${turnId}`, nodeId: TARGET, workspaceId: WS, displayUserText: 'message',
    selfInitiated: true, keepUserMessage: true, startedAt: endedAt,
  });
  beginTurn(snapshot);
  if (end === 'active') return;
  snapshot = applyTurnEvent(snapshot, { event: 'chunk', data: { text: `Answer to ${turnId}.`, seq: 1 } } as ChatStreamEvent);
  finalizeTurn(applyTurnEvent(snapshot, { event: 'done', data: { stopReason: 'end_turn', seq: 2 } } as ChatStreamEvent));
  getDb().prepare('UPDATE turns SET completed_at = ?, updated_at = ? WHERE turn_id = ?').run(endedAt, endedAt, turnId);
}

const registration = (targetTurnId: string) => [getThreadWake(targetTurnId)?.state, getThreadWake(targetTurnId)?.detail];

describe('upgrading send_to_thread wakes a build before the wakes table left open', () => {
  test('answers that ended are owed a reply wake once; what a restart cut short, never began or is long past starts nothing', async () => {
    oldDatabase();
    targetChat();
    // The target answered an hour ago and the old process stopped before it delivered the reply.
    threadWake('th-done');
    targetTurn('th-done', 'completed');
    // A local send: the record has no owner.
    threadWake('th-local', 'pending', { ownerUserId: null });
    targetTurn('th-local', 'completed');
    // The old build had claimed it (delivering) and crashed before the reply turn began: it counts as fired.
    threadWake('th-claimed', 'delivering');
    targetTurn('th-claimed', 'completed');
    // Claimed, and its reply turn began: delivered, not sent again.
    threadWake('th-replied', 'delivering');
    targetTurn('th-replied', 'completed');
    getDb().prepare(`INSERT INTO turns (turn_id, node_id, assistant_message_id, status, started_at, updated_at)
      VALUES (?, ?, ?, 'completed', 1, 1)`).run(threadReplyTurnId('th-replied'), CHAT, `self-${CHAT}-${threadReplyTurnId('th-replied')}`);
    // The restart cut the target's answer short; a message that never began; an answer a month old.
    threadWake('th-cut');
    targetTurn('th-cut', 'active');
    threadWake('th-lost');
    threadWake('th-stale', 'pending', { at: NOW - 31 * DAY });
    targetTurn('th-stale', 'completed', NOW - 30 * DAY);
    // Settled three weeks ago: pruned.
    threadWake('th-old', 'delivered', { at: NOW - 21 * DAY });

    const { interrupted, reconciliation } = boot();

    assert.equal(interrupted, 1);
    assert.deepEqual(reconciliation, {
      pruned: 0, legacySettled: 0, watchesOwed: 0, watchesDelivered: 0, watchesSettled: 0,
      threadWakesPruned: 1, threadRepliesOwed: 3, threadRepliesDelivered: 1, threadWakesSettled: 3,
    });
    for (const [id, owner] of [['th-done', OWNER], ['th-local', null], ['th-claimed', OWNER]] as const) {
      const owed = getWake(threadReplyTurnId(id));
      assert.deepEqual(owed && [owed.state, owed.sourceKind, owed.sourceRef, owed.targetNodeId, owed.callerTurnId, owed.ownerUserId, owed.createdAt],
        ['pending', 'thread_reply', id, CHAT, 'parent-turn', owner, NOW], id);
      assert.equal(getThreadWake(id)?.state, 'delivering', `${id}: fired in the same transaction`);
    }
    assert.deepEqual(registration('th-replied'), ['delivered', 'began']);
    assert.deepEqual(registration('th-cut'), ['undeliverable', 'interrupted']);
    assert.deepEqual(registration('th-lost'), ['undeliverable', 'not_started']);
    assert.deepEqual(registration('th-stale'), ['undeliverable', 'stale'], 'history: settled silently');
    assert.equal(getThreadWake('th-old'), null);
    assert.equal(wakeCount(), 3);
    assert.deepEqual(getDb().prepare('PRAGMA foreign_key_check').all(), []);

    // Idempotent: the next boot changes nothing.
    assert.deepEqual(boot().reconciliation, { pruned: 0, legacySettled: 0, watchesOwed: 0, watchesDelivered: 0, watchesSettled: 0, ...NO_THREAD_CHANGE });
    assert.equal(wakeCount(), 3);

    // Each owed reply starts one turn in the sender; its begin records the registration delivered with the target's outcome.
    const replies = await deliverOwed();
    assert.deepEqual(replies.map((reply) => reply.turnId).sort(), ['th-claimed', 'th-done', 'th-local'].map(threadReplyTurnId).sort());
    const done = replies.find((reply) => reply.turnId === threadReplyTurnId('th-done'))!;
    assert.match(done.text, /^\[Thread reply\] /);
    assert.equal(threadMessageBody(done.text), 'Answer to th-done.');
    assert.deepEqual(done.userMetadata?.threadMessage, { fromNodeId: TARGET, fromTitle: 'Untitled thread', kind: 'reply', hop: 2 });
    assert.equal(replies.find((reply) => reply.turnId === threadReplyTurnId('th-local'))!.ownerUserId, null, 'the turn keeps the record\'s owner');
    for (const id of ['th-done', 'th-local', 'th-claimed']) assert.deepEqual(registration(id), ['delivered', 'completed'], id);
    assert.equal(wakeCount(), 0);
  });
});

describe('downgrading, then upgrading again', () => {
  test('wakes an older build delivered or gave up on settle; a parked one stays owed; a withdrawal is already on the Watch; a released reply claim is taken again', () => {
    initDb();
    getDb().exec(`INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES ('${WS}', 'W', '${OWNER}', 1, 1);
      INSERT INTO nodes (id, workspace_id, kind, status, created_at) VALUES ('${CHAT}', '${WS}', 'chat', 'idle', 1);
      INSERT INTO turns (turn_id, node_id, assistant_message_id, status, started_at, updated_at)
        VALUES ('parent-turn', '${CHAT}', 'parent-answer', 'completed', 1, 1);`);
    const fire = (operationId: string, at: number) => {
      const owed = watch(operationId);
      assert.equal(repository(at).fireWatch(OWNER, owed.id).wakeId, owed.requestedTurnId);
      return owed;
    };
    const deliveredByOld = fire('delivered-by-old', NOW - DAY);
    const gaveUpByOld = fire('gave-up-by-old', NOW - DAY);
    const parked = fire('parked', NOW - 3 * DAY);
    const consumed = fire('consumed', NOW - DAY);
    // R3: a withdrawal (wait_agent took the result) settles the Watch with it, so an older build does not deliver it.
    assert.equal(settleWake(consumed.requestedTurnId, 'withdrawn', 'consumed_by_wait', NOW - DAY), true);
    assert.equal(watchRow(consumed.id).delivery_status, 'undeliverable');

    // The older build ignores the wakes table: it delivered one Watch's wake (a turns row) and gave up on another.
    getDb().prepare(`INSERT INTO turns (turn_id, node_id, assistant_message_id, status, started_at, updated_at)
      VALUES (?, ?, ?, 'completed', 1, 1)`).run(deliveredByOld.requestedTurnId, CHAT, `self-${CHAT}-${deliveredByOld.requestedTurnId}`);
    getDb().prepare("UPDATE agent_run_watches SET delivery_status = 'delivered' WHERE id = ?").run(deliveredByOld.id);
    getDb().prepare("UPDATE agent_run_watches SET delivery_status = 'undeliverable' WHERE id = ?").run(gaveUpByOld.id);

    // send_to_thread replies this build owed: an older build delivered one (its turn exists), gave up on
    // another, and handed a third's claim back to pending for its next startup.
    targetChat();
    const owe = (targetTurnId: string) => {
      threadWake(targetTurnId, 'delivering', { at: NOW - DAY });
      targetTurn(targetTurnId, 'completed', NOW - DAY);
      assert.equal(oweWake({ id: threadReplyTurnId(targetTurnId), ownerUserId: OWNER, workspaceId: WS, targetNodeId: CHAT,
        sourceKind: 'thread_reply', sourceRef: targetTurnId, callerTurnId: 'parent-turn' }, NOW - DAY), true);
    };
    owe('th-delivered-by-old');
    owe('th-gave-up-by-old');
    owe('th-released-by-old');
    getDb().prepare(`INSERT INTO turns (turn_id, node_id, assistant_message_id, status, started_at, updated_at)
      VALUES (?, ?, ?, 'completed', 1, 1)`).run(threadReplyTurnId('th-delivered-by-old'), CHAT, `self-${threadReplyTurnId('th-delivered-by-old')}`);
    getDb().prepare("UPDATE thread_message_wakes SET state = 'delivered', detail = 'completed' WHERE target_turn_id = 'th-delivered-by-old'").run();
    getDb().prepare("UPDATE thread_message_wakes SET state = 'undeliverable', detail = 'session_unavailable' WHERE target_turn_id = 'th-gave-up-by-old'").run();
    getDb().prepare("UPDATE thread_message_wakes SET state = 'pending', attempts = 1 WHERE target_turn_id = 'th-released-by-old'").run();

    const { reconciliation } = boot();

    assert.deepEqual(reconciliation, { pruned: 2, legacySettled: 2, watchesOwed: 0, watchesDelivered: 0, watchesSettled: 0, ...NO_THREAD_CHANGE });
    assert.equal(getWake(threadReplyTurnId('th-delivered-by-old')), null);
    assert.deepEqual(registration('th-delivered-by-old'), ['delivered', 'completed'], 'an older build\'s settle stays');
    assert.deepEqual([getWake(threadReplyTurnId('th-gave-up-by-old'))?.state, getWake(threadReplyTurnId('th-gave-up-by-old'))?.detail],
      ['undeliverable', 'legacy_settled']);
    assert.deepEqual(registration('th-gave-up-by-old'), ['undeliverable', 'session_unavailable']);
    // The released claim is taken again: the wake is still owed, not withdrawn as stopped.
    assert.equal(getThreadWake('th-released-by-old')?.state, 'delivering');
    assert.equal(getWake(threadReplyTurnId('th-released-by-old'))?.state, 'pending');
    assert.equal(getWake(deliveredByOld.requestedTurnId), null, 'its turn exists: recorded begun and deleted');
    assert.equal(watchRow(deliveredByOld.id).delivery_status, 'delivered');
    assert.deepEqual([getWake(gaveUpByOld.requestedTurnId)?.state, getWake(gaveUpByOld.requestedTurnId)?.detail],
      ['undeliverable', 'legacy_settled']);
    assert.equal(getWake(parked.requestedTurnId)?.state, 'pending', 'pending wakes have no age cutoff');
    assert.equal(getWake(consumed.requestedTurnId)?.state, 'withdrawn');
    assert.deepEqual(getDb().prepare('PRAGMA foreign_key_check').all(), []);
    assert.deepEqual(boot().reconciliation, { pruned: 0, legacySettled: 0, watchesOwed: 0, watchesDelivered: 0, watchesSettled: 0, ...NO_THREAD_CHANGE });
  });
});

describe('script workflow runs across the upgrade', () => {
  const script = (body: string) => `export const meta = {
  name: 'upgrade-test', description: 'Asks a branch',
  agents: { talker: { runtime: 'kiro', executor: 'thread' } },
  phases: [{ title: 'Talk', agents: ['talker'] }],
}
${body}`;
  const NO_CHANGE = { pruned: 0, legacySettled: 0, watchesOwed: 0, watchesDelivered: 0, watchesSettled: 0, ...NO_THREAD_CHANGE };

  test('runs that ended before the upgrade never wake their chat; one still running wakes it once when it ends', async () => {
    oldDatabase();
    getDb().exec(`INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES ('${WF_WORKSPACE}', 'WF', NULL, 1, 1);
      INSERT INTO nodes (id, workspace_id, parent_node_id, kind, created_at) VALUES ('${WF_CALLER}', '${WF_WORKSPACE}', NULL, 'chat', 1),
        ('${WF_THREAD}', '${WF_WORKSPACE}', '${WF_CALLER}', 'chat', 2);`);
    const steps = new FakeSteps(() => 'an answer');
    steps.hold = (call) => call.prompt === 'hold';
    // The build before the wakes table: its runs ended with nothing owed in the database.
    const ended = new Set<string>();
    const old = makeService(steps, { endWake: { ready: (record) => { ended.add(record.id); } } });
    const start = async (body: string) => {
      const { runId } = await old.service.propose(workflowCaller(), { script: script(body) });
      await old.service.start(WF_OWNER, runId);
      return runId;
    };
    const completed = await start("return await thread('talker').say('answer')");
    const failed = await start("throw new Error('no luck')");
    // As compare.js hands its synthesis to the caller.
    const synthesis = await start("deliver('the synthesis'); return 1");
    const stopped = await start("return await thread('talker').say('hold')");
    await until(() => steps.heldKeys().length === 1, 'the step to stop');
    await old.service.stop(WF_OWNER, stopped);
    const running = await start("return await thread('talker').say('hold')");
    await until(() => [completed, failed, synthesis, stopped].every((id) => ended.has(id)) && steps.heldKeys().length === 1, 'the old runs');
    const nativeOf = (runId: string) => old.service.store.get(WF_OWNER, runId)!.nativeId;
    // The older build delivered one end wake (its turn exists); the others it lost, or the user saw long ago.
    const completedWake = `wf-${nativeOf(completed).slice(4)}-end`;
    getDb().prepare(`INSERT INTO turns (turn_id, node_id, assistant_message_id, status, started_at, updated_at)
      VALUES (?, ?, ?, 'completed', 1, 1)`).run(completedWake, WF_CALLER, `self-${completedWake}`);
    // A Compare the multi-model run (MICHI_COMPARE_ON_WORKFLOW=0) finished: its synthesis never was a wake.
    getDb().prepare(`INSERT INTO multi_model_runs (id, native_id, owner_user_id, workspace_id, caller_node_id, status, plan_json, state_json,
      created_at, ended_at, updated_at) VALUES ('wfr_mm_done', 'mm_done', ?, ?, ?, 'completed', '{"version":2}', '{}', 1, 2, 2)`)
      .run(WF_OWNER, WF_WORKSPACE, WF_CALLER);
    const runningWake = `wf-${nativeOf(running).slice(4)}-end`;
    await old.service.close();

    assert.deepEqual(boot().reconciliation, NO_CHANGE);
    assert.equal(wakeCount(), 0, 'nothing enumerates ended runs');

    // This build takes the running run up again; the dispatcher opens at the boot gate.
    steps.hold = () => false;
    let service!: ScriptWorkflowService;
    const wakes = scriptRunEndWakeHarness(() => service, { openAt: false, sessionId: WF_CALLER });
    service = makeService(steps, { endWake: wakes.port }).service;
    try {
      service.resumeAtBoot();
      wakes.dispatcher.open(Date.now());
      await until(() => wakes.hub.started.length === 1, 'the end wake of the run that was still going');
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.deepEqual(wakes.hub.started.map((turn) => turn.turnId), [runningWake]);
      assert.match(wakes.hub.started[0].text, /^The workflow \/upgrade-test started from this chat has completed\./);
      assert.equal(wakeCount(), 0, 'begun, so its row is gone');
      assert.deepEqual(getDb().prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
      wakes.dispatcher.stop();
      await service.close();
    }
    assert.deepEqual(boot().reconciliation, NO_CHANGE);
    assert.equal(wakeCount(), 0);
  });
});
