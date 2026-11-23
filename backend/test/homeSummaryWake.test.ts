import './isolatedConfigDir';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, getDb, initDb } from '../src/services/db';
import { updateAgentConfig } from '../src/services/agentConfig';
import { PageMaintenanceConfigService } from '../src/services/pages/maintenanceConfig';
import { ensureWorkspaceHomePageId } from '../src/services/pages/homePages';
import { queueFirstRun, updateFirstRun } from '../src/services/pages/firstRun';
import { ensureHomeState, getHomeState, updateHomeState } from '../src/services/metaAgent/firstRunStore';
import { homeSummaryInput, SUMMARY_QUIET_MS, SUMMARY_SPACING_MS } from '../src/services/metaAgent/globalSummary';
import { MaintenanceCoordinator, maintenanceCoordinatorState } from '../src/services/metaAgent/maintenanceCoordinator';
import { ScheduledJobsRepository } from '../src/services/scheduledJobs/repository';
import { ScheduledJobEventBus } from '../src/services/scheduledJobs/events';
import { ScheduledJobScheduler, type ScheduledRunOutcome } from '../src/services/scheduledJobs/scheduler';
import { turnBackgroundWorkOn } from './helpers/backgroundWork';

const OWNER = 'local-user';
let dir: string;
let oldData: string | undefined;
let oldCloud: string | undefined;
let now: number;
let serial: number;
let repository: ScheduledJobsRepository;
let scheduler: ScheduledJobScheduler;
let calls: string[];
let finishes: Array<(outcome: ScheduledRunOutcome) => void>;
const flush = async () => {
  for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setImmediate(resolve));
};

beforeEach(() => {
  oldData = process.env.MICHI_DATA_DIR;
  oldCloud = process.env.MICHI_CLOUD;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-summary-wake-'));
  process.env.MICHI_DATA_DIR = dir;
  delete process.env.MICHI_CLOUD;
  closeDb(); initDb();
  now = 1_800_000_000_000;
  serial = 0;
  calls = [];
  finishes = [];
  turnBackgroundWorkOn([OWNER], now);
  updateAgentConfig({ runtime: 'pi' });
  repository = new ScheduledJobsRepository();
  scheduler = new ScheduledJobScheduler({
    repository, events: new ScheduledJobEventBus(), clock: () => now, createId: () => `wake-job-${++serial}`,
    workspaceExists: () => true, runtimeExists: () => true, pollIntervalMs: 600_000,
    executor: {
      start: async (job) => {
        calls.push(job.workspaceId);
        const nodeId = `wake-node-${++serial}`;
        getDb().prepare("INSERT INTO nodes(id,workspace_id,kind,status,created_at) VALUES(?,?,'chat','idle',?)")
          .run(nodeId, job.workspaceId, now);
        let finish!: (outcome: ScheduledRunOutcome) => void;
        const done = new Promise<ScheduledRunOutcome>((resolve) => { finish = resolve; });
        finishes.push(finish);
        return { nodeId, treeId: null, turnId: null, done,
          cancel: () => finish({ status: 'cancelled', summary: null, error: null }) };
      },
    },
  });
});

afterEach(async () => {
  await scheduler.stop();
  for (const finish of finishes) finish({ status: 'cancelled', summary: null, error: null });
  await flush();
  closeDb();
  if (oldData === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = oldData;
  if (oldCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = oldCloud;
  fs.rmSync(dir, { recursive: true, force: true });
});

function home(id = 'ws'): { jobId: string; pageId: string } {
  ensureHomeState(OWNER, now);
  getDb().prepare('INSERT INTO workspaces(id,name,owner_user_id,created_at,updated_at) VALUES(?,?,?,?,?)')
    .run(id, id, OWNER, ++serial, now);
  const jobId = new PageMaintenanceConfigService(scheduler, () => now).enable({ workspaceId: id, ownerUserId: OWNER }).job.id;
  const pageId = ensureWorkspaceHomePageId(id, OWNER, now);
  queueFirstRun({ workspaceId: id, ownerUserId: OWNER, startSeq: 0, total: 0, now: now - 2 * SUMMARY_SPACING_MS });
  updateFirstRun({ workspaceId: id, ownerUserId: OWNER, state: 'done', now: now - 2 * SUMMARY_SPACING_MS });
  return { jobId, pageId };
}

function write(pageId: string, text: string, at: number): void {
  getDb().prepare('UPDATE pages SET blocks=?,updated_at=? WHERE id=?')
    .run(JSON.stringify([{ id: 'block', type: 'markdown', text, rev: 1 }]), at, pageId);
}

test('the scheduler reaches a summary deadline without another write or a minute poll', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { pageId } = home();
  write(pageId, 'Changed', now - SUMMARY_QUIET_MS + 5_000);
  updateHomeState(OWNER, { summary_fingerprint: 'old', summarized_at: now - SUMMARY_SPACING_MS - 1 }, now);
  scheduler.start();
  await flush();
  assert.deepEqual(calls, []);
  now += 4_999; t.mock.timers.tick(4_999);
  await flush();
  assert.deepEqual(calls, []);
  now++; t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(calls, ['ws']);
});

test('a home-state change wakes an idle scheduler and stopped schedulers unsubscribe', async () => {
  home();
  const input = homeSummaryInput(OWNER);
  updateHomeState(OWNER, { summary_fingerprint: input.fingerprint, summarized_at: now }, now);
  scheduler.start();
  await flush();
  assert.equal(maintenanceCoordinatorState(OWNER).lastCheckedAt, now);
  now += 1_000;
  updateHomeState(OWNER, { halted_reason: 'Stopped' }, now);
  await flush();
  assert.equal(maintenanceCoordinatorState(OWNER).lastCheckedAt, now, 'the hint bypasses the minute guard');
  assert.deepEqual(calls, []);
  await scheduler.stop();
  const stoppedAt = now;
  now += 1_000;
  updateHomeState(OWNER, { halted_reason: null }, now);
  await flush();
  assert.equal(maintenanceCoordinatorState(OWNER).lastCheckedAt, stoppedAt);
  assert.deepEqual(calls, []);
});

test('a scheduler without the lease keeps its normal poll interval instead of spinning on an unset deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const acquire = t.mock.method(repository, 'acquireLease', () => null);
  scheduler.start();
  await flush();
  assert.equal(acquire.mock.callCount(), 1);
  now += 1_000; t.mock.timers.tick(1_000);
  await flush();
  assert.equal(acquire.mock.callCount(), 1);
  now += 29_000; t.mock.timers.tick(29_000);
  await flush();
  assert.equal(acquire.mock.callCount(), 2);
});

test('refused admission retains a manual request and a later check can admit it', async () => {
  const { jobId } = home();
  // The test's clock measures each check, so its backoff after a check stays the minute.
  const coordinator = new MaintenanceCoordinator(() => null, undefined, () => now);
  const record = repository.getJob(jobId)!.record;
  coordinator.ask(jobId);
  let admissions = 0;
  await coordinator.check(now, [record], (_record, manual) => { admissions++; assert.equal(manual, true); return false; });
  assert.equal(admissions, 1);
  assert.equal(coordinator.asks(jobId), true);
  assert.equal(getHomeState(OWNER)!.summaryFingerprint, null);
  await coordinator.check(now, [record], () => { admissions++; return true; });
  assert.equal(admissions, 1, 'refusal does not cause a busy loop');
  now += 60_000;
  await coordinator.check(now, [record], (_record, manual) => { admissions++; assert.equal(manual, true); return true; });
  assert.equal(admissions, 2);
  assert.equal(coordinator.asks(jobId), false);
});

test('a refused start that synchronously writes does not hide the next workspace', async () => {
  const first = home('first');
  const second = home('second');
  write(first.pageId, 'Before', now - SUMMARY_QUIET_MS - 1);
  write(second.pageId, 'Second', now - SUMMARY_QUIET_MS - 1);
  updateHomeState(OWNER, { summary_fingerprint: 'old', summarized_at: now - SUMMARY_SPACING_MS - 1 }, now);
  const before = homeSummaryInput(OWNER);
  const coordinator = new MaintenanceCoordinator(() => null);
  const records = [first, second].map(({ jobId }) => repository.getJob(jobId)!.record);
  const admissions: string[] = [];
  // Discovery reads every record before the first start, so a start's own
  // writes cannot settle the summary for the records after it in this pass.
  await coordinator.check(now, records, (record) => {
    admissions.push(record.id);
    if (admissions.length === 1) {
      write(first.pageId, 'After', now);
      getDb().prepare("UPDATE page_first_runs SET updated_at=? WHERE workspace_id='first'").run(now);
      updateHomeState(OWNER, { summary_fingerprint: before.fingerprint }, now);
    }
    return false;
  });
  assert.deepEqual(admissions, [first.jobId, second.jobId], 'the second record is still offered after the first start wrote');
});
