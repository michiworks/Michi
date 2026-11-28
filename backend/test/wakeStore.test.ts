/**
 * The wakes table's repository (services/wakes/wakeStore.ts), boot
 * reconciliation's step 0 (services/wakes/wakeBoot.ts), against a fresh
 * temporary data.db per test, and the wake source registry
 * (services/wakes/wakeSources.ts).
 */
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeDb, getDb, initDb } from '../src/services/db';
import {
  getWake, hasPendingWake, listPendingWakes, markBegun, oweWake, pendingWakeSql, pruneWakes, recordWakeFailure,
  runHeldByPendingWake, settleOrphanedWakeWatches, settleWake, withdrawCallerWakes, withdrawSourceWakes, type NewWake,
} from '../src/services/wakes/wakeStore';
import { WAKE_SETTLED_RETENTION_MS, reconcileWakesAtBoot } from '../src/services/wakes/wakeBoot';
import { WakeSourceRegistry, type WakeSource } from '../src/services/wakes/wakeSources';

const WS = 'ws-1';
const NODE = 'node-1';
const OTHER_NODE = 'node-2';
const DAY = 24 * 60 * 60 * 1000;

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-wake-store-'));
  process.env.MICHI_DATA_DIR = tmpDir;
  closeDb();
  initDb();
  const db = getDb();
  db.prepare("INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES (?, 'W', 'owner-a', 1, 1)").run(WS);
  for (const id of [NODE, OTHER_NODE]) {
    db.prepare("INSERT INTO nodes (id, workspace_id, kind, status, created_at) VALUES (?, ?, 'chat', 'idle', 1)").run(id, WS);
  }
});

afterEach(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function wake(id: string, overrides: Partial<NewWake> = {}): NewWake {
  return {
    id, ownerUserId: 'owner-a', workspaceId: WS, targetNodeId: NODE,
    sourceKind: 'workflow_end', sourceRef: `run-${id}:0`, callerTurnId: null,
    ...overrides,
  };
}

function seedTurn(turnId: string, nodeId = NODE, status = 'completed'): void {
  getDb().prepare(`INSERT INTO turns (turn_id, node_id, assistant_message_id, status, started_at, updated_at)
    VALUES (?, ?, ?, ?, 1, 1)`).run(turnId, nodeId, `assistant-${turnId}`, status);
}

/** A fired wake Watch whose delivery is owed, with requested turn `turnId`. */
function seedWatch(watchId: string, turnId: string, deliveryStatus = 'pending'): void {
  getDb().prepare(`INSERT INTO agent_run_watches (id, owner_user_id, workspace_id, parent_node_id, condition,
      completion_behavior, status, delivery_id, requested_turn_id, delivery_status, created_at, updated_at, fired_at)
    VALUES (?, 'owner-a', ?, ?, '{"version":1}', 'wake', 'fired', ?, ?, ?, 1, 1, 1)`)
    .run(watchId, WS, NODE, `delivery-${watchId}`, turnId, deliveryStatus);
}

function watchStatus(watchId: string): string | null {
  return (getDb().prepare('SELECT delivery_status FROM agent_run_watches WHERE id = ?').get(watchId) as
    { delivery_status: string | null }).delivery_status;
}

/** A send_to_thread registration for target turn `targetTurnId`, replying with `replyTurnId`. */
function seedThreadWake(targetTurnId: string, replyTurnId: string, state = 'delivering'): void {
  getDb().prepare(`INSERT INTO thread_message_wakes (target_turn_id, requested_turn_id, owner_user_id, workspace_id,
      caller_node_id, caller_turn_id, target_node_id, hop, state, detail, attempts, created_at, updated_at)
    VALUES (?, ?, NULL, ?, ?, NULL, ?, 1, ?, NULL, 0, 1, 1)`)
    .run(targetTurnId, replyTurnId, WS, NODE, OTHER_NODE, state);
}

function threadWake(targetTurnId: string): { state: string; detail: string | null; delivered_at: number | null } {
  return getDb().prepare('SELECT state, detail, delivered_at FROM thread_message_wakes WHERE target_turn_id = ?')
    .get(targetTurnId) as { state: string; detail: string | null; delivered_at: number | null };
}

describe('wakeStore', () => {
  test('oweWake is idempotent and keeps the first row', () => {
    assert.equal(oweWake(wake('w1'), 10), true);
    assert.equal(oweWake(wake('w1', { sourceRef: 'other:0' }), 20), false);
    const row = getWake('w1');
    assert.equal(row?.state, 'pending');
    assert.equal(row?.sourceRef, 'run-w1:0');
    assert.equal(row?.createdAt, 10);
    assert.equal(row?.attempts, 0);
  });

  test('oweWake rejects an unknown source kind', () => {
    assert.throws(() => oweWake(wake('w1', { sourceKind: 'bogus' as NewWake['sourceKind'] })), /Unknown wake source kind/);
    assert.equal(getWake('w1'), null);
  });

  test('a wake owed as undeliverable dual-writes its registration in the same call', () => {
    seedWatch('watch-1', 'agent-watch-watch-1');
    assert.equal(oweWake(wake('agent-watch-watch-1', { sourceKind: 'run_end', sourceRef: 'watch-1',
      state: 'undeliverable', detail: 'archived' })), true);
    assert.equal(getWake('agent-watch-watch-1')?.state, 'undeliverable');
    assert.equal(watchStatus('watch-1'), 'undeliverable');
  });

  test('settleWake is a CAS on pending and dual-writes the registration', () => {
    seedWatch('watch-1', 'agent-watch-watch-1');
    oweWake(wake('agent-watch-watch-1', { sourceKind: 'run_end', sourceRef: 'watch-1' }));

    assert.equal(settleWake('agent-watch-watch-1', 'withdrawn', 'consumed_by_wait', 50), true);
    assert.equal(settleWake('agent-watch-watch-1', 'undeliverable', 'late', 60), false);

    const row = getWake('agent-watch-watch-1');
    assert.equal(row?.state, 'withdrawn');
    assert.equal(row?.detail, 'consumed_by_wait');
    assert.equal(row?.updatedAt, 50);
    assert.equal(watchStatus('watch-1'), 'undeliverable');
    assert.equal(settleWake('missing', 'withdrawn', 'x'), false);
  });

  test('a dual write that throws rolls the settle back', () => {
    seedWatch('watch-1', 'agent-watch-watch-1');
    oweWake(wake('agent-watch-watch-1', { sourceKind: 'run_end', sourceRef: 'watch-1' }));
    getDb().exec(`CREATE TRIGGER fail_watch_update BEFORE UPDATE ON agent_run_watches
      BEGIN SELECT RAISE(ABORT, 'forced dual write failure'); END`);

    assert.throws(() => settleWake('agent-watch-watch-1', 'undeliverable', 'archived'), /forced dual write failure/);

    assert.equal(getWake('agent-watch-watch-1')?.state, 'pending');
    assert.equal(getWake('agent-watch-watch-1')?.detail, null);
    assert.equal(watchStatus('watch-1'), 'pending');
  });

  test('thread_reply settles write the registration: withdrawn is caller_cancelled', () => {
    seedThreadWake('target-1', 'thread-reply-target-1');
    seedThreadWake('target-2', 'thread-reply-target-2', 'pending');
    oweWake(wake('thread-reply-target-1', { sourceKind: 'thread_reply', sourceRef: 'target-1', ownerUserId: null }));
    oweWake(wake('thread-reply-target-2', { sourceKind: 'thread_reply', sourceRef: 'target-2', ownerUserId: null }));

    settleWake('thread-reply-target-1', 'withdrawn', 'caller_stopped');
    settleWake('thread-reply-target-2', 'undeliverable', 'sender_archived');

    assert.equal(getWake('thread-reply-target-1')?.ownerUserId, null);
    assert.deepEqual({ ...threadWake('target-1') }, { state: 'undeliverable', detail: 'caller_cancelled', delivered_at: null });
    assert.deepEqual({ ...threadWake('target-2') }, { state: 'undeliverable', detail: 'sender_archived', delivered_at: null });
  });

  test('settleWake refuses a wake whose turn has begun', () => {
    oweWake(wake('w1'));
    seedTurn('w1');
    assert.equal(settleWake('w1', 'withdrawn', 'caller_stopped'), false);
    assert.equal(getWake('w1')?.state, 'pending');
  });

  test('markBegun needs a turns row, deletes the row whatever its state and overrides the registration', () => {
    seedThreadWake('target-1', 'thread-reply-target-1');
    oweWake(wake('thread-reply-target-1', { sourceKind: 'thread_reply', sourceRef: 'target-1' }));
    settleWake('thread-reply-target-1', 'withdrawn', 'caller_stopped', 10);
    assert.equal(threadWake('target-1').state, 'undeliverable');

    assert.equal(markBegun('thread-reply-target-1', 'completed'), false, 'no turns row yet');
    assert.ok(getWake('thread-reply-target-1'));

    seedTurn('thread-reply-target-1');
    assert.equal(markBegun('thread-reply-target-1', 'completed'), true);
    assert.equal(getWake('thread-reply-target-1'), null);
    const registration = threadWake('target-1');
    assert.equal(registration.state, 'delivered');
    assert.equal(registration.detail, 'completed');
    assert.ok(registration.delivered_at !== null);
    assert.equal(markBegun('thread-reply-target-1'), false, 'the row is gone');
  });

  test('markBegun on a run_end wake marks the Watch delivered', () => {
    seedWatch('watch-1', 'agent-watch-watch-1');
    oweWake(wake('agent-watch-watch-1', { sourceKind: 'run_end', sourceRef: 'watch-1' }));
    seedTurn('agent-watch-watch-1');

    assert.equal(markBegun('agent-watch-watch-1'), true);
    assert.equal(watchStatus('watch-1'), 'delivered');
  });

  test('recordWakeFailure counts attempts on pending wakes only', () => {
    oweWake(wake('w1'));
    assert.equal(recordWakeFailure('w1', 'session_unavailable', 1_000, 5), 1);
    assert.equal(recordWakeFailure('w1', 'render failed', 2_000, 6), 2);
    const row = getWake('w1');
    assert.equal(row?.attempts, 2);
    assert.equal(row?.notBefore, 2_000);
    assert.equal(row?.detail, 'render failed');

    settleWake('w1', 'undeliverable', 'attempts_exhausted: render failed');
    assert.equal(recordWakeFailure('w1', 'again', 3_000), null);
    assert.equal(recordWakeFailure('missing', 'again', 3_000), null);
  });

  test('listPendingWakes pages in (created_at, id) order and includes created_at = bootAt', () => {
    const bootAt = 1_000;
    oweWake(wake('c'), 500);
    oweWake(wake('a'), 500);
    oweWake(wake('b'), 700);
    oweWake(wake('d'), bootAt);
    oweWake(wake('later'), bootAt + 1);
    oweWake(wake('settled'), 400);
    settleWake('settled', 'withdrawn', 'x');
    oweWake(wake('begun'), 400);
    seedTurn('begun');

    const first = listPendingWakes(bootAt, null, 2);
    assert.deepEqual(first.map((w) => w.id), ['a', 'c']);
    const last = first[first.length - 1]!;
    const second = listPendingWakes(bootAt, { createdAt: last.createdAt, id: last.id }, 2);
    assert.deepEqual(second.map((w) => w.id), ['b', 'd']);
    const tail = second[second.length - 1]!;
    assert.deepEqual(listPendingWakes(bootAt, { createdAt: tail.createdAt, id: tail.id }, 2), []);
  });

  test('withdrawCallerWakes filters by kind and skip set, and leaves begun rows alone', () => {
    const caller = 'turn-caller';
    oweWake(wake('wf', { sourceKind: 'workflow_end', callerTurnId: caller }));
    oweWake(wake('reply', { sourceKind: 'thread_reply', sourceRef: 'target-x', callerTurnId: caller }));
    oweWake(wake('committing', { sourceKind: 'workflow_end', sourceRef: 'run-c:0', callerTurnId: caller }));
    oweWake(wake('run', { sourceKind: 'run_end', sourceRef: 'watch-x', callerTurnId: caller }));
    oweWake(wake('begun', { sourceKind: 'workflow_end', sourceRef: 'run-b:0', callerTurnId: caller }));
    oweWake(wake('other-caller', { sourceKind: 'workflow_end', sourceRef: 'run-o:0', callerTurnId: 'turn-other' }));
    seedTurn('begun');

    const withdrawn = withdrawCallerWakes(caller, ['workflow_end', 'thread_reply'], new Set(['committing']), 70);

    assert.deepEqual([...withdrawn].sort(), ['reply', 'wf']);
    assert.equal(getWake('wf')?.state, 'withdrawn');
    assert.equal(getWake('wf')?.detail, 'caller_stopped');
    for (const id of ['committing', 'run', 'begun', 'other-caller']) assert.equal(getWake(id)?.state, 'pending', id);
    assert.deepEqual(withdrawCallerWakes(caller, [], new Set()), []);
  });

  test('withdrawSourceWakes settles the pending, not-begun wakes of one source', () => {
    oweWake(wake('gen0', { sourceRef: 'run-1:0' }));
    oweWake(wake('gen1', { sourceRef: 'run-1:1' }));
    oweWake(wake('begun', { sourceRef: 'run-2:0' }));
    oweWake(wake('committing', { sourceRef: 'run-3:0' }));
    seedTurn('begun');
    const none = new Set<string>();

    assert.deepEqual(withdrawSourceWakes('workflow_end', 'run-1:0', 'reopened', none), ['gen0']);
    assert.deepEqual([getWake('gen0')?.state, getWake('gen0')?.detail], ['withdrawn', 'reopened']);
    assert.equal(getWake('gen1')?.state, 'pending');
    assert.deepEqual(withdrawSourceWakes('workflow_end', 'run-1:0', 'reopened', none), []);
    assert.deepEqual(withdrawSourceWakes('workflow_end', 'run-2:0', 'reopened', none), [], 'its turn began');
    assert.deepEqual(withdrawSourceWakes('thread_reply', 'run-1:1', 'reopened', none), [], 'another kind');
    assert.deepEqual(withdrawSourceWakes('workflow_end', 'run-3:0', 'reopened', new Set(['committing'])), [], 'its start is committing');
    assert.equal(getWake('committing')?.state, 'pending');
  });

  test('pruneWakes records begun rows and deletes old settled rows, never pending ones', () => {
    const now = 100 * DAY;
    seedWatch('watch-1', 'agent-watch-watch-1');
    oweWake(wake('agent-watch-watch-1', { sourceKind: 'run_end', sourceRef: 'watch-1' }), 1);
    seedTurn('agent-watch-watch-1', NODE, 'error');
    oweWake(wake('old-pending'), 1);
    oweWake(wake('old-settled'), 1);
    settleWake('old-settled', 'undeliverable', 'archived', now - 20 * DAY);
    oweWake(wake('recent-settled'), 1);
    settleWake('recent-settled', 'withdrawn', 'reopened', now - DAY);

    assert.equal(pruneWakes(now - 14 * DAY), 2);

    assert.equal(getWake('agent-watch-watch-1'), null);
    assert.equal(watchStatus('watch-1'), 'delivered');
    assert.equal(getWake('old-settled'), null);
    assert.equal(getWake('old-pending')?.state, 'pending');
    assert.equal(getWake('recent-settled')?.state, 'withdrawn');
  });

  test('runHeldByPendingWake: a pending, not-begun run_end wake holds its Watch member Runs', () => {
    const db = getDb();
    for (const id of ['run-1', 'run-2']) {
      db.prepare(`INSERT INTO agent_runs (id, owner_user_id, workspace_id, effective_definition, invocation_mode,
          completion_mode, task, context_manifest, execution_environment, status, created_at, updated_at, completed_at)
        VALUES (?, 'owner-a', ?, '{"version":1}', 'delegated', 'wake', 'task', '{"version":1}', '{"version":1}',
          'completed', 1, 1, 1)`).run(id, WS);
    }
    seedWatch('watch-1', 'agent-watch-watch-1');
    db.prepare('INSERT INTO agent_run_watch_members (watch_id, run_id, added_at) VALUES (?, ?, 1)').run('watch-1', 'run-1');

    assert.equal(runHeldByPendingWake('run-1'), false, 'no wake owed yet');
    oweWake(wake('agent-watch-watch-1', { sourceKind: 'run_end', sourceRef: 'watch-1' }));
    assert.equal(runHeldByPendingWake('run-1'), true);
    assert.equal(runHeldByPendingWake('run-2'), false);

    seedTurn('agent-watch-watch-1');
    assert.equal(runHeldByPendingWake('run-1'), false, 'a begun wake no longer needs the Run');
  });

  test('settleOrphanedWakeWatches settles only fired, pending wake Watches with neither Parent', () => {
    const db = getDb();
    db.prepare(`INSERT INTO agent_runs (id, owner_user_id, workspace_id, effective_definition, invocation_mode,
        completion_mode, task, context_manifest, execution_environment, status, created_at, updated_at)
      VALUES ('parent-run', 'owner-a', ?, '{"version":1}', 'manual', 'detach', 'task', '{"version":1}', '{"version":1}',
        'running', 1, 1)`).run(WS);
    const watch = (id: string, columns: { node?: string | null; run?: string | null; status?: string; behavior?: string }) =>
      db.prepare(`INSERT INTO agent_run_watches (id, owner_user_id, workspace_id, parent_run_id, parent_node_id, condition,
          completion_behavior, status, delivery_id, requested_turn_id, delivery_status, created_at, updated_at, fired_at)
        VALUES (?, 'owner-a', ?, ?, ?, '{"version":1,"kind":"all"}', ?, ?, ?, ?, 'pending', 1, 1, ?)`)
        .run(id, WS, columns.run ?? null, columns.node ?? null, columns.behavior ?? 'wake', columns.status ?? 'fired',
          `delivery-${id}`, `agent-watch-${id}`, (columns.status ?? 'fired') === 'fired' ? 1 : null);
    watch('orphan', {});
    watch('of-chat', { node: NODE });
    watch('of-run', { run: 'parent-run' });
    watch('active-orphan', { status: 'active' });
    watch('notify-orphan', { behavior: 'notify' });
    assert.equal(settleOrphanedWakeWatches(), 1);
    assert.deepEqual(['orphan', 'of-chat', 'of-run', 'active-orphan', 'notify-orphan'].map(watchStatus),
      ['undeliverable', 'pending', 'pending', 'pending', 'pending']);
    assert.equal(settleOrphanedWakeWatches(), 0);
  });

  test('hasPendingWake and pendingWakeSql ignore begun and settled rows', () => {
    const nodeHasWake = (nodeId: string): number =>
      (getDb().prepare(`SELECT ${pendingWakeSql('n')} AS wake_pending FROM nodes n WHERE n.id = ?`).get(nodeId) as
        { wake_pending: number }).wake_pending;

    assert.equal(hasPendingWake(NODE), false);
    assert.equal(nodeHasWake(NODE), 0);

    oweWake(wake('w1', { callerTurnId: 'turn-a' }));
    assert.equal(hasPendingWake(NODE), true);
    assert.equal(hasPendingWake(NODE, 'turn-a'), true);
    assert.equal(hasPendingWake(NODE, 'turn-b'), false);
    assert.equal(hasPendingWake(OTHER_NODE), false);
    assert.equal(nodeHasWake(NODE), 1);
    assert.equal(nodeHasWake(OTHER_NODE), 0);

    seedTurn('w1');
    assert.equal(hasPendingWake(NODE), false);
    assert.equal(nodeHasWake(NODE), 0);

    oweWake(wake('w2'));
    settleWake('w2', 'undeliverable', 'archived');
    assert.equal(hasPendingWake(NODE), false);
    assert.equal(nodeHasWake(NODE), 0);

    assert.throws(() => pendingWakeSql('n; DROP TABLE wakes'), /Invalid SQL alias/);
  });

  test('a node delete cascades to its wakes', () => {
    oweWake(wake('w1'));
    oweWake(wake('w2', { targetNodeId: OTHER_NODE }));

    getDb().prepare('DELETE FROM nodes WHERE id = ?').run(NODE);

    assert.equal(getWake('w1'), null);
    assert.ok(getWake('w2'));
  });
});

/** The send_to_thread fields of a reconciliation whose step 2 found nothing to change. */
const NO_THREAD_CHANGE = { threadWakesPruned: 0, threadRepliesOwed: 0, threadRepliesDelivered: 0, threadWakesSettled: 0 };

describe('reconcileWakesAtBoot, step 0', () => {
  test('prunes begun and old settled rows, settles rows a downgraded build settled, and keeps parked ones', () => {
    const now = 100 * DAY;
    // Downgrade, then re-upgrade: the old build delivered this Watch's wake (a turns row exists) ...
    seedWatch('watch-delivered', 'agent-watch-watch-delivered', 'delivered');
    oweWake(wake('agent-watch-watch-delivered', { sourceKind: 'run_end', sourceRef: 'watch-delivered' }), now - DAY);
    seedTurn('agent-watch-watch-delivered', NODE, 'error');
    // ... and gave up on this one.
    seedWatch('watch-gaveup', 'agent-watch-watch-gaveup', 'undeliverable');
    oweWake(wake('agent-watch-watch-gaveup', { sourceKind: 'run_end', sourceRef: 'watch-gaveup' }), now - DAY);
    // A parked run_end wake, three days old: no age cutoff.
    seedWatch('watch-parked', 'agent-watch-watch-parked');
    oweWake(wake('agent-watch-watch-parked', { sourceKind: 'run_end', sourceRef: 'watch-parked' }), now - 3 * DAY);
    // send_to_thread registrations an old build settled, and one still open.
    seedThreadWake('target-delivered', 'thread-reply-target-delivered', 'delivered');
    oweWake(wake('thread-reply-target-delivered', { sourceKind: 'thread_reply', sourceRef: 'target-delivered' }), now - DAY);
    seedThreadWake('target-open', 'thread-reply-target-open', 'delivering');
    // Its target answered long ago: an owed reply has no age cutoff.
    seedTurn('target-open', OTHER_NODE);
    oweWake(wake('thread-reply-target-open', { sourceKind: 'thread_reply', sourceRef: 'target-open' }), now - DAY);
    // Recent registrations: step 2 prunes only those settled more than 14 days ago.
    getDb().prepare('UPDATE thread_message_wakes SET created_at = ?, updated_at = ?').run(now - DAY, now - DAY);
    // Settled long ago, and recently.
    oweWake(wake('old-settled'), 1);
    settleWake('old-settled', 'withdrawn', 'reopened', now - WAKE_SETTLED_RETENTION_MS - 1);
    oweWake(wake('recent-settled'), 1);
    settleWake('recent-settled', 'withdrawn', 'reopened', now - DAY);

    const summary = reconcileWakesAtBoot({ now });

    assert.deepEqual(summary, { pruned: 2, legacySettled: 2, watchesOwed: 0, watchesDelivered: 0, watchesSettled: 0, ...NO_THREAD_CHANGE });
    assert.equal(getWake('agent-watch-watch-delivered'), null);
    assert.equal(watchStatus('watch-delivered'), 'delivered');
    assert.equal(getWake('agent-watch-watch-gaveup')?.state, 'undeliverable');
    assert.equal(getWake('agent-watch-watch-gaveup')?.detail, 'legacy_settled');
    assert.equal(getWake('thread-reply-target-delivered')?.detail, 'legacy_settled');
    assert.equal(threadWake('target-delivered').state, 'delivered');
    assert.equal(getWake('agent-watch-watch-parked')?.state, 'pending');
    assert.equal(watchStatus('watch-parked'), 'pending');
    assert.equal(getWake('thread-reply-target-open')?.state, 'pending');
    assert.equal(getWake('old-settled'), null);
    assert.equal(getWake('recent-settled')?.state, 'withdrawn');

    const before = getDb().prepare('SELECT * FROM wakes ORDER BY id').all();
    assert.deepEqual(reconcileWakesAtBoot({ now }), { pruned: 0, legacySettled: 0, watchesOwed: 0, watchesDelivered: 0, watchesSettled: 0, ...NO_THREAD_CHANGE });
    assert.deepEqual(getDb().prepare('SELECT * FROM wakes ORDER BY id').all(), before);
    assert.deepEqual(getDb().prepare('PRAGMA foreign_key_check').all(), []);
  });
});

describe('WakeSourceRegistry', () => {
  function source(kind: WakeSource['kind']): WakeSource {
    return {
      kind, withdrawOnCallerStop: false, enabled: () => true, stillWanted: () => null,
      render: async () => ({ text: kind }),
    };
  }

  test('registers sources by kind and refuses a second source for a kind', () => {
    const registry = new WakeSourceRegistry();
    const runEnd = source('run_end');
    const question = source('run_question');
    registry.register(runEnd, question);

    assert.equal(registry.get('run_end'), runEnd);
    assert.equal(registry.get('run_question'), question);
    assert.equal(registry.get('thread_reply'), undefined);
    assert.throws(() => registry.register(source('run_end')), /already registered: run_end/);
    assert.equal(registry.get('run_end'), runEnd);
  });
});
