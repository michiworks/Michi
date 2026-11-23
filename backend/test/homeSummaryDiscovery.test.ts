import './isolatedConfigDir';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, getDb, initDb, runInTransaction } from '../src/services/db';
import { ensureHomeState, getHomeState, updateHomeState } from '../src/services/metaAgent/firstRunStore';
import { applyHomeSummaryDiscoveryWrites, HomeSummaryDiscovery, HOME_SUMMARY_AUDIT_MS } from '../src/services/metaAgent/homeSummaryDiscovery';
import { homeSummaryInput, homeSummaryNextCheckAt, SUMMARY_QUIET_MS, SUMMARY_SPACING_MS } from '../src/services/metaAgent/globalSummary';
import { notifyHomeSummaryChange, onHomeSummaryChange } from '../src/services/metaAgent/homeSummaryChanges';
import { ensureWorkspaceHomePageId } from '../src/services/pages/homePages';
import { queueFirstRun, updateFirstRun } from '../src/services/pages/firstRun';
import { CONSOLIDATION_LIMITS } from '../src/services/memory/consolidationPolicy';

const OWNER = 'local-user';
const NOW = 1_800_000_000_000;
let dir: string;
let oldData: string | undefined;
let oldCloud: string | undefined;
let page: string;

beforeEach(() => {
  oldData = process.env.MICHI_DATA_DIR;
  oldCloud = process.env.MICHI_CLOUD;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-summary-discovery-'));
  process.env.MICHI_DATA_DIR = dir;
  delete process.env.MICHI_CLOUD;
  closeDb(); initDb();
  ensureHomeState(OWNER, NOW);
  getDb().prepare("INSERT INTO workspaces(id,name,created_at,updated_at) VALUES('ws','Workspace',1,1)").run();
  page = ensureWorkspaceHomePageId('ws', OWNER, NOW);
  queueFirstRun({ workspaceId: 'ws', ownerUserId: OWNER, startSeq: 0, total: 0, now: NOW - 100 });
  updateFirstRun({ workspaceId: 'ws', ownerUserId: OWNER, state: 'done', now: NOW - 50 });
});

afterEach(() => {
  closeDb();
  if (oldData === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = oldData;
  if (oldCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = oldCloud;
  fs.rmSync(dir, { recursive: true, force: true });
});

function rewrite(text: string, now = NOW): void {
  getDb().prepare('UPDATE pages SET blocks=?,updated_at=? WHERE id=?')
    .run(JSON.stringify([{ id: 'block', type: 'markdown', text, rev: 1 }]), now, page);
}

test('one changed owner is read once across records; idle checks and a restart reuse its durable projection', () => {
  let reads = 0;
  const read = (owner: string) => { reads++; return homeSummaryInput(owner); };
  const round = new HomeSummaryDiscovery(read);
  for (let i = 0; i < 20; i++) assert.equal(round.input(OWNER, NOW).ready, true);
  assert.equal(reads, 1);
  new HomeSummaryDiscovery(read).input(OWNER, NOW + 60_000);
  closeDb(); initDb();
  new HomeSummaryDiscovery(read).input(OWNER, NOW + 120_000);
  assert.equal(reads, 1, 'a process restart does not require hashing unchanged pages');
  rewrite('new content');
  new HomeSummaryDiscovery(read).input(OWNER, NOW + 180_000);
  assert.equal(reads, 2);
});

test('a write during computation remains dirty; clearing the round before admission permits a fresh input', () => {
  rewrite('before');
  const stale = new HomeSummaryDiscovery((owner) => {
    const input = homeSummaryInput(owner);
    rewrite('after');
    return input;
  });
  const before = stale.input(OWNER, NOW);
  const row = getDb().prepare('SELECT input_version,checked_version FROM home_summary_discovery WHERE owner_user_id=?')
    .get(OWNER) as { input_version: number; checked_version: number };
  assert.notEqual(row.input_version, row.checked_version, 'CAS cannot acknowledge the later write');
  stale.clear();
  const after = new HomeSummaryDiscovery().input(OWNER, NOW);
  assert.notEqual(before.fingerprint, after.fingerprint);
});

test('a bounded safety audit and malformed projection recover without trusting stale cached input', () => {
  let reads = 0;
  const read = (owner: string) => { reads++; return homeSummaryInput(owner); };
  new HomeSummaryDiscovery(read).input(OWNER, NOW);
  new HomeSummaryDiscovery(read).input(OWNER, NOW + HOME_SUMMARY_AUDIT_MS - 1);
  assert.equal(reads, 1);
  new HomeSummaryDiscovery(read).input(OWNER, NOW + HOME_SUMMARY_AUDIT_MS);
  assert.equal(reads, 2);
  getDb().prepare("UPDATE home_summary_discovery SET input_json='{}' WHERE owner_user_id=?").run(OWNER);
  new HomeSummaryDiscovery(read).input(OWNER, NOW + HOME_SUMMARY_AUDIT_MS + 1);
  assert.equal(reads, 3);
  getDb().prepare('DELETE FROM home_summary_discovery WHERE owner_user_id=?').run(OWNER);
  new HomeSummaryDiscovery(read).input(OWNER, NOW + HOME_SUMMARY_AUDIT_MS + 2);
  new HomeSummaryDiscovery(read).input(OWNER, NOW + HOME_SUMMARY_AUDIT_MS + 3);
  assert.equal(reads, 4, 'a missing derived row repairs itself');
});

test('switching from desktop to cloud revalidates the same owner under its new visibility rules', () => {
  getDb().prepare("UPDATE workspaces SET owner_user_id='cloud-owner' WHERE id='ws'").run();
  assert.equal(new HomeSummaryDiscovery().input(OWNER, NOW).workspaces.length, 1);
  process.env.MICHI_CLOUD = '1';
  assert.equal(new HomeSummaryDiscovery().input(OWNER, NOW + 1).workspaces.length, 0);
});

test('eligibility reads fresh success/failure/halt state even when the input version is unchanged', () => {
  rewrite('changed', NOW);
  getDb().prepare("UPDATE page_first_runs SET updated_at=? WHERE workspace_id='ws'").run(NOW - 2 * SUMMARY_SPACING_MS);
  const discovery = new HomeSummaryDiscovery();
  const input = discovery.input(OWNER, NOW);
  updateHomeState(OWNER, { summary_fingerprint: 'previous', summarized_at: NOW - SUMMARY_SPACING_MS + 1 }, NOW);
  assert.equal(discovery.due(getHomeState(OWNER)!, NOW), false);
  assert.equal(discovery.nextCheckAt(), NOW + SUMMARY_QUIET_MS);
  assert.equal(discovery.due(getHomeState(OWNER)!, NOW + SUMMARY_QUIET_MS), true, 'time alone reaches the saved deadline');
  updateHomeState(OWNER, { summary_fingerprint: input.fingerprint, summarized_at: NOW + SUMMARY_QUIET_MS }, NOW);
  assert.equal(discovery.due(getHomeState(OWNER)!, NOW + SUMMARY_QUIET_MS), false);
  updateHomeState(OWNER, { summary_fingerprint: 'previous', halted_reason: 'stopped' }, NOW);
  assert.equal(discovery.due(getHomeState(OWNER)!, NOW + SUMMARY_SPACING_MS), false);
});

test('a deferred pass reads on a read-only connection and leaves its writes to the main thread', () => {
  rewrite('changed', NOW);
  getDb().prepare("UPDATE page_first_runs SET updated_at=? WHERE workspace_id='ws'").run(NOW - 2 * SUMMARY_SPACING_MS);
  updateHomeState(OWNER, { summary_fingerprint: 'previous', summarized_at: NOW - SUMMARY_SPACING_MS + 1 }, NOW);
  let reads = 0;
  const read = (owner: string) => { reads++; return homeSummaryInput(owner); };
  const deferredPass = () => {
    // As on the worker's connection (backgroundReadWorker.ts): any write throws.
    getDb().exec('PRAGMA query_only=ON');
    try {
      const deferred = new HomeSummaryDiscovery(read, true);
      assert.equal(deferred.due(getHomeState(OWNER)!, NOW), false);
      return deferred.writes();
    } finally { getDb().exec('PRAGMA query_only=OFF'); }
  };
  const writes = deferredPass();
  assert.equal(reads, 1);
  assert.equal(writes.inputs.length, 1);
  assert.equal(writes.nextCheckAt, NOW + SUMMARY_QUIET_MS);
  const row = () => getDb().prepare('SELECT checked_version,next_check_at FROM home_summary_discovery WHERE owner_user_id=?')
    .get(OWNER) as { checked_version: number; next_check_at: number | null };
  assert.deepEqual({ ...row() }, { checked_version: 0, next_check_at: null }, 'nothing written while reading');

  applyHomeSummaryDiscoveryWrites(writes);
  assert.equal(row().next_check_at, NOW + SUMMARY_QUIET_MS);
  new HomeSummaryDiscovery(read).input(OWNER, NOW);
  assert.equal(reads, 1, 'the applied input is reused');

  const stale = deferredPass();
  rewrite('newer', NOW);
  applyHomeSummaryDiscoveryWrites({ ...stale, inputs: writes.inputs });
  new HomeSummaryDiscovery(read).input(OWNER, NOW);
  assert.equal(reads, 2, 'an input read before a newer write is not acknowledged');
});

test('wake hints coalesce after commit and disappear on rollback', async () => {
  let wakes = 0;
  const off = onHomeSummaryChange(() => { wakes++; });
  try {
    assert.throws(() => runInTransaction(() => {
      rewrite('rolled back');
      notifyHomeSummaryChange();
      throw new Error('rollback');
    }), /rollback/);
    await Promise.resolve();
    assert.equal(wakes, 0);
    runInTransaction(() => {
      rewrite('committed');
      notifyHomeSummaryChange();
      notifyHomeSummaryChange();
      assert.equal(wakes, 0);
    });
    await Promise.resolve();
    assert.equal(wakes, 1);
  } finally { off(); }
});

test('next-check timestamps agree with the previous cadence predicate across timing boundaries', () => {
  const originalDue = (state: NonNullable<ReturnType<typeof getHomeState>>, input: ReturnType<typeof homeSummaryInput>, now: number, manual: boolean) => {
    if (!input.ready || state.haltedReason || input.fingerprint === state.summaryFingerprint) return false;
    if (state.summaryFailedFingerprint === input.fingerprint && state.summaryFailedAt !== null) {
      return now - state.summaryFailedAt >= Math.min(60 * 60_000, 5 * 60_000 * 2 ** Math.max(0, state.summaryFailures - 1));
    }
    const attempted = Math.max(state.summarizedAt ?? -Infinity, state.summaryFailedAt ?? -Infinity);
    const since = (at: number | null) => at !== null && at > attempted;
    if (manual || since(input.firstRunEndedAt) || since(input.manualRunAt)) return true;
    if (now - attempted >= SUMMARY_SPACING_MS + CONSOLIDATION_LIMITS.oldestWaitingMs) return true;
    return (state.summarizedAt === null || now - state.summarizedAt >= SUMMARY_SPACING_MS)
      && (input.lastWriteAt === null || now - input.lastWriteAt >= SUMMARY_QUIET_MS);
  };
  const baseState = getHomeState(OWNER)!;
  const baseInput = homeSummaryInput(OWNER);
  for (const success of [null, NOW - SUMMARY_SPACING_MS, NOW]) {
    for (const failed of [null, NOW - 5 * 60_000, NOW]) {
      for (const lastWrite of [null, NOW - SUMMARY_QUIET_MS, NOW]) {
        for (const manual of [false, true]) {
          for (const delta of [-1, 0, 1, SUMMARY_QUIET_MS, SUMMARY_SPACING_MS, 3 * SUMMARY_SPACING_MS]) {
            for (const sameFailure of [false, true]) {
              const state = { ...baseState, summaryFingerprint: 'older', summarizedAt: success,
                summaryFailedAt: failed, summaryFailures: 2, summaryFailedFingerprint: sameFailure ? baseInput.fingerprint : 'different' };
              const input = { ...baseInput, lastWriteAt: lastWrite, firstRunEndedAt: NOW - SUMMARY_SPACING_MS };
              const now = NOW + delta;
              const at = homeSummaryNextCheckAt(state, input, now, manual);
              assert.equal(at !== null && at <= now, originalDue(state, input, now, manual),
                JSON.stringify({ success, failed, lastWrite, manual, delta, sameFailure }));
            }
          }
        }
      }
    }
  }
});
