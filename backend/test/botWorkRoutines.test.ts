import './isolatedConfigDir';
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_COMPANION_SETTINGS, TURN_ERROR_CODES, type DecisionDto, type WorkTaskDto } from 'michi-shared';
import { closeDb, getDb, initDb } from '../src/services/db';
import { BotRoutineService, ROUTINE_QUIET_MS, ROUTINE_RETRY_MS, routineFailureCause } from '../src/services/bots/work/routines';
import type { AskInput, DecisionService, OpenWork, WorkTaskService } from '../src/services/bots/work/contract';
import { workTasks } from '../src/services/bots/work/tasks';
import { workDecisions } from '../src/services/bots/work/decisions';
import { ScheduledJobsRepository } from '../src/services/scheduledJobs/repository';
import { ScheduledJobScheduler, type ScheduledRunOutcome, type ScheduledJobExecutor } from '../src/services/scheduledJobs/scheduler';
import { ScheduledJobEventBus } from '../src/services/scheduledJobs/events';
import { bindConversationBatch, reportConversationNoChange } from '../src/services/scheduledJobs/conversationBatch';
import { createMichiSource } from '../src/services/companion/sources/michi';

const failed = { status: 'failed', summary: null, error: 'Token expired', errorCode: TURN_ERROR_CODES.providerForbidden } as const;
const quiet = { status: 'succeeded', summary: 'No news', error: null, report: { outcome: 'nothing' } } as const;
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise<void>(r => setImmediate(r)); };

class WorkFakes {
  tasks: WorkTaskDto[] = [];
  decisions: DecisionDto[] = [];
  private hooks = new Set<(owner: string, decision: DecisionDto, changed: boolean) => void>();
  readonly taskService = {
    open: async (_owner: string, input: OpenWork) => {
      const existing = this.tasks.find(t => t.routineId === input.routineId);
      if (existing) return existing;
      const task = { id: `task-${this.tasks.length}`, nodeId: 'question-node', detail: input.detail,
        botId: input.botId, routineId: input.routineId } as WorkTaskDto;
      this.tasks.push(task);
      return task;
    },
    get: (_owner: string, id: string) => this.tasks.find(t => t.id === id) ?? null,
    change: (_owner: string, id: string, input: { detail: string }) => { this.tasks.find(t => t.id === id)!.detail = input.detail; return []; },
    close: (_owner: string, id: string) => this.tasks.find(t => t.id === id)!,
  } as unknown as WorkTaskService;
  readonly decisionService = {
    ask: (_owner: string, input: AskInput) => {
      const existing = this.decisions.find(d => d.ref === input.ref && d.status === 'open');
      if (existing) return existing;
      const decision = { ...input, id: `decision-${this.decisions.length}`, status: 'open', answeredBy: null, answer: null } as DecisionDto;
      this.decisions.push(decision);
      return decision;
    },
    get: (_owner: string, id: string) => this.decisions.find(d => d.id === id) ?? null,
    explain: (_owner: string, id: string, why: string) => { this.decisions.find(d => d.id === id)!.why = why; },
    onAnswer: (hook: (owner: string, decision: DecisionDto, changed: boolean) => void) => {
      this.hooks.add(hook); return () => { this.hooks.delete(hook); };
    },
  } as unknown as DecisionService;
  answer(index: number, answer: string) {
    const d = this.decisions[index]; d.status = 'answered'; d.answeredBy = 'user'; d.answer = answer;
    for (const hook of this.hooks) hook('local-user', d, true);
  }
}

describe('Bot routines', () => {
  let dir: string;
  let now: number;
  let service: BotRoutineService;
  let scheduler: ScheduledJobScheduler;
  let schedulers: ScheduledJobScheduler[];
  let fakes: WorkFakes;
  let completions: Array<{ id: string; resolve: (value: ScheduledRunOutcome) => void }>;
  let notified: boolean[];
  let count: number;
  const repo = new ScheduledJobsRepository();

  function boot() {
    service = new BotRoutineService(() => now);
    const executor: ScheduledJobExecutor = { processExitStopsExecution: true, start: async (job, run) => {
      const i = ++count;
      getDb().prepare("INSERT INTO nodes(id,workspace_id,kind,created_at) VALUES (?,?,'chat',1)").run(`run-node-${i}`, job.workspaceId);
      return { nodeId: `run-node-${i}`, treeId: null, turnId: null,
        done: new Promise< ScheduledRunOutcome>(resolve => completions.push({ id: job.id, resolve })), cancel() {} };
    } };
    const events = new ScheduledJobEventBus();
    events.subscribe({ send: event => { if (event.phase === 'finished') notified.push(event.notify); } });
    scheduler = new ScheduledJobScheduler({ repository: repo, executor, events, clock: () => now,
      workspaceExists: () => true, runtimeExists: () => true, runPolicy: service, pollIntervalMs: 60_000,
      instanceId: 'routine-test', maxConcurrentRuns: 4 });
    service.attachScheduler(scheduler);
    service.registerWorkServices({ tasks: fakes.taskService, decisions: fakes.decisionService });
    schedulers.push(scheduler);
    scheduler.start();
  }
  function create(name = 'Read mail') {
    return service.createRoutine('local-user', 'bot', { name, prompt: 'Read the source', schedule: { kind: 'every', everySeconds: 3600 } }).jobId;
  }
  /** One that has not worked for a day: a passing failure asks now. */
  function stuck(name?: string) {
    const id = create(name), at = now - ROUTINE_QUIET_MS;
    getDb().prepare(`INSERT INTO scheduled_job_runs(id,job_id,workspace_id,claimed_by,status,trigger,scheduled_for,started_at,finished_at,routine_outcome)
      VALUES(?,?,'ws','t','failed','scheduled',?,?,?,'failed')`).run(`old-${id}`, id, at, at, at);
    return id;
  }
  async function run(id: string, outcome: ScheduledRunOutcome = failed) {
    await scheduler.runNow(id);
    await flush();
    completions.filter(c => c.id === id).at(-1)!.resolve(outcome);
    await flush();
  }
  async function retryAll(outcome: ScheduledRunOutcome = failed) {
    now += ROUTINE_RETRY_MS;
    const previous = completions.length;
    await scheduler.tick(); await flush();
    for (const c of completions.slice(previous)) c.resolve(outcome);
    await flush(); await scheduler.tick(); await flush();
  }

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-routines-'));
    process.env.MICHI_DATA_DIR = dir; closeDb(); initDb();
    getDb().prepare("INSERT INTO workspaces(id,name,created_at,updated_at) VALUES('ws','Work',1,1)").run();
    getDb().prepare(`INSERT INTO bots(id,owner_user_id,name,name_key,runtime_profile,default_workspace_id,created_at,updated_at)
      VALUES('bot','local-user','Mail','mail','{"runtimeId":"kiro","modelId":"auto","providerId":"Outlook"}','ws',1,1)`).run();
    now = Date.parse('2026-12-23T09:00:00Z'); count = 0; completions = []; notified = []; schedulers = []; fakes = new WorkFakes();
    boot(); await flush();
  });
  afterEach(async () => {
    // All test handles must end before stopping the scheduler.
    for (const c of completions) c.resolve(quiet);
    await flush();
    for (const s of schedulers) await s.stop();
    closeDb(); fs.rmSync(dir, { recursive: true, force: true });
  });

  test('new times wait for a run it still owes, and its one time cannot be turned on again once past', async () => {
    const id = create();
    service.changeRoutine('local-user', 'bot', id, { schedule: { kind: 'every', everySeconds: 7200 } });
    assert.equal(repo.getJob(id)!.record.nextRunAt, now + 7200_000);
    await run(id);
    const retry = repo.getJob(id)!.record.nextRunAt;
    service.changeRoutine('local-user', 'bot', id, { schedule: { kind: 'every', everySeconds: 3600 }, name: 'Mail' });
    assert.equal(repo.getJob(id)!.record.nextRunAt, retry);
    assert.equal(retry, now + ROUTINE_RETRY_MS);
    const once = create('Once');
    service.changeRoutine('local-user', 'bot', once, { schedule: { kind: 'at', at: now + 1000 }, enabled: false });
    assert.equal(repo.getJob(once)!.record.nextRunAt, null);
    now += 2000;
    assert.throws(() => service.changeRoutine('local-user', 'bot', once, { enabled: true }), /one time has passed/);
    service.changeRoutine('local-user', 'bot', once, { enabled: true, schedule: { kind: 'at', at: now + 5000 } });
    assert.equal(repo.getJob(once)!.record.nextRunAt, now + 5000);
    assert.equal(service.botNameOf(once), 'Mail');
    assert.equal(service.botNameOf('job-nowhere'), null);
  });

  test('retry succeeds silently and records recovered, without drifting the schedule', async () => {
    const id = create();
    await run(id);
    assert.equal(repo.getJob(id)!.record.nextRunAt, now + ROUTINE_RETRY_MS);
    now += ROUTINE_RETRY_MS - 1; await scheduler.tick(); assert.equal(completions.length, 1);
    now += 1; await scheduler.tick(); await flush(); completions.at(-1)!.resolve(quiet); await flush();
    assert.equal(fakes.tasks.length, 0); assert.equal(fakes.decisions.length, 0);
    assert.deepEqual(notified, [false, false]);
    assert.deepEqual(service.routinesOf('local-user', 'bot')[0].runs.map(r => r.outcome), ['recovered', 'failed']);
    assert.equal(repo.getJob(id)!.record.nextRunAt, Date.parse('2026-12-23T10:00:00Z'));
  });

  test('a routine says the last thing it had to say, on one line', async () => {
    const id = create();
    const said = () => service.routinesOf('local-user', 'bot')[0].said;
    assert.equal(said(), undefined);
    const record = getDb().prepare(`INSERT INTO scheduled_job_runs(id,job_id,workspace_id,claimed_by,status,trigger,scheduled_for,started_at,finished_at,summary,routine_outcome)
      VALUES(?,?,'ws','t','succeeded','scheduled',?,?,?,?,?)`);
    record.run('r1', id, 1, 1, 1, 'Two replies\n\nare late.', 'spoke');
    record.run('r2', id, 2, 2, 2, 'Nothing new.', 'nothing');
    assert.equal(said(), 'Two replies are late.');
  });

  test('retry fails into exactly one task and question, then holds scheduled and manual starts', async () => {
    const id = stuck(); await run(id); await retryAll();
    assert.equal(fakes.tasks.length, 1); assert.equal(fakes.tasks[0].routineId, id);
    assert.equal(fakes.decisions.length, 1); assert.deepEqual(fakes.decisions[0].options, [{ label: 'Done' }, { label: 'Turn it off' }]);
    assert.equal(fakes.decisions[0].why, 'Token expired.');
    now += 24 * 3600_000; await scheduler.tick(); await scheduler.tick();
    await assert.rejects(service.runRoutineNow('local-user', 'bot', id), /waiting/);
    assert.equal(completions.length, 2); assert.equal(repo.getJob(id)!.record.autoPaused, false);
    assert.deepEqual(notified, [false, false]);
  });

  test('run now starts one run; a second while it goes is a conflict, not a success', async () => {
    const id = create();
    await service.runRoutineNow('local-user', 'bot', id); await flush();
    assert.equal(completions.length, 1);
    await assert.rejects(service.runRoutineNow('local-user', 'bot', id), { name: 'BotError', code: 'conflict' });
    assert.equal(completions.length, 1);
  });

  test('a failure that clears by itself waits for the next time, and asks once a day has gone without a run that worked', async () => {
    const lost = { status: 'failed', summary: null, error: 'API Error: Could not load AWS credentials · Could not load credentials from any providers.' } as const;
    const id = create(), started = now;
    service.changeRoutine('local-user', 'bot', id, { schedule: { kind: 'every', everySeconds: 4 * 3600 } });
    const slot = async () => { now = repo.getJob(id)!.record.nextRunAt!; await scheduler.tick(); await flush(); completions.at(-1)!.resolve(lost); await flush(); await retryAll(lost); };
    for (let i = 1; i <= 6; i++) {
      await slot();
      assert.equal(fakes.decisions.length, 0, `slot ${i}`); assert.equal(fakes.tasks.length, 0);
      assert.equal(repo.getJob(id)!.record.nextRunAt, started + (i + 1) * 4 * 3600_000);
    }
    await slot();
    assert.equal(fakes.decisions.length, 1); assert.equal(fakes.decisions[0].question, 'Sign in to Outlook again?');
    assert.equal(repo.getJob(id)!.record.nextRunAt, null);
  });

  test('a run that works starts the day again', async () => {
    const id = stuck(); now += 3600_000; await run(id, quiet); now += 3600_000;
    await run(id); await retryAll();
    assert.equal(fakes.decisions.length, 0);
  });

  test('it asks at once when waiting would not help: another cause, a next time over a day away, or a history full of failures', async () => {
    const broken = create('Broken'); const unknown = { ...failed, error: 'Unknown error', errorCode: undefined };
    await run(broken, unknown); await retryAll(unknown);
    assert.equal(fakes.decisions.length, 1); assert.equal(fakes.decisions[0].question, 'Check what stopped this routine?');
    const weekly = create('Weekly');
    service.changeRoutine('local-user', 'bot', weekly, { schedule: { kind: 'every', everySeconds: 7 * 86400 } });
    await run(weekly); await retryAll();
    assert.equal(fakes.decisions.length, 2); assert.equal(repo.getJob(weekly)!.record.nextRunAt, null);
    const often = create('Often');
    const past = getDb().prepare(`INSERT INTO scheduled_job_runs(id,job_id,workspace_id,claimed_by,status,trigger,scheduled_for,started_at,finished_at)
      VALUES(?,?,'ws','t','failed','scheduled',?,?,?)`);
    for (let i = 1; i <= 48; i++) past.run(`often-${i}`, often, now - i, now - i, now - i);
    await run(often, { ...failed, errorCode: TURN_ERROR_CODES.providerLimited }); await retryAll({ ...failed, errorCode: TURN_ERROR_CODES.providerLimited });
    assert.equal(fakes.decisions.length, 3);
  });

  test('two routines share a cause and the question lists later arrivals', async () => {
    const a = stuck('Mail'); const b = stuck('Calendar');
    await run(a); await retryAll();
    await run(b); await retryAll();
    assert.equal(fakes.tasks.length, 1); assert.equal(fakes.decisions.length, 1);
    assert.match(fakes.decisions[0].why!, /^Token expired\. Also waiting: Calendar\.$/);
  });

  test('two causes produce two questions, even for the same Bot', async () => {
    const a = stuck('Mail'); const b = stuck('Calendar');
    await run(a); await run(b, { ...failed, errorCode: TURN_ERROR_CODES.providerLimited });
    now += ROUTINE_RETRY_MS; const previous = completions.length;
    await scheduler.tick(); await flush();
    for (const c of completions.slice(previous)) c.resolve(c.id === a ? failed : { ...failed, errorCode: TURN_ERROR_CODES.providerLimited });
    await flush(); await scheduler.tick();
    assert.equal(fakes.tasks.length, 2); assert.equal(fakes.decisions.length, 2);
  });

  test('Done runs each held routine once, regardless of missed slots or repeated answers', async () => {
    const a = stuck('Mail'); const b = stuck('Calendar'); await run(a); await run(b); await retryAll();
    now += 48 * 3600_000; await scheduler.tick(); const previous = completions.length;
    fakes.answer(0, 'Done'); fakes.answer(0, 'Done'); await flush(); await scheduler.tick(); await flush();
    assert.deepEqual(completions.slice(previous).map(c => c.id).sort(), [a, b].sort());
    for (const c of completions.slice(previous)) c.resolve(quiet);
    await flush(); await scheduler.tick(); assert.equal(completions.length, previous + 2);
    assert.equal(repo.getJob(a)!.record.nextRunAt, now + 3600_000);
  });

  test('Turn it off pauses every routine blocked by that question', async () => {
    const a = stuck('Mail'); const b = stuck('Calendar'); await run(a); await run(b); await retryAll();
    fakes.answer(0, 'Turn it off'); now += 86400_000; await scheduler.tick();
    assert.equal(repo.getJob(a)!.record.enabled, false); assert.equal(repo.getJob(b)!.record.enabled, false);
    assert.equal(completions.length, 4);
  });

  test('a restart after the first failure keeps the retry and the recovery record', async () => {
    const id = create(); await run(id); await scheduler.stop(); closeDb(); initDb(); boot(); await flush();
    await retryAll(quiet);
    assert.equal(completions.length, 2);
    assert.equal(service.routinesOf('local-user', 'bot')[0].runs[0].outcome, 'recovered');
    assert.equal(fakes.decisions.length, 0);
  });

  test('could not read overrides a successful turn; a failed turn overrides nothing', async () => {
    const id = stuck();
    await run(id, { status: 'succeeded', error: null, summary: 'No news', report: { outcome: 'could_not_read', reason: 'Inbox unavailable', source: 'Outlook' } });
    assert.equal(repo.getJob(id)!.record.lastStatus, 'failed');
    await retryAll({ ...failed, report: { outcome: 'nothing' } });
    assert.equal(fakes.decisions.length, 1);
    assert.equal(service.routinesOf('local-user', 'bot')[0].runs[0].outcome, 'failed');
  });

  describe('with the real task and decision stores', () => {
    const long = { ...failed, error: `Token expired: ${'the sign-in page answered 403 '.repeat(40)}` };
    const open = () => workDecisions.open('local-user');
    beforeEach(() => { service.registerWorkServices({ tasks: workTasks, decisions: workDecisions }); });

    test('a long error still opens one short question, and later arrivals join it', async () => {
      const a = stuck('Mail'), b = stuck('Calendar');
      await run(a, long); await retryAll(long);
      assert.equal(open().length, 1);
      const [task] = workTasks.openOf('local-user', 'bot');
      assert.equal(task.routineId, a); assert.equal(open()[0].taskId, task.id);
      await run(b, long); await retryAll(long);
      assert.equal(open().length, 1); assert.match(open()[0].why!, /Also waiting: Calendar\.$/);
      assert.ok([...open()[0].why!].length <= 160);
      workDecisions.answer('local-user', open()[0].id, { option: 1, by: 'user' }); await flush();
      assert.equal(repo.getJob(a)!.record.enabled, false); assert.equal(repo.getJob(b)!.record.enabled, false);
      assert.equal(workTasks.get('local-user', task.id)!.outcome, 'dropped');
    });

    test('an answer in their own words runs it again; a run that still fails asks again', async () => {
      const id = stuck(); await run(id); await retryAll();
      const first = open()[0], before = completions.length;
      workDecisions.answer('local-user', first.id, { text: 'Signed in, try now', by: 'user' });
      await flush(); await scheduler.tick(); await flush();
      assert.equal(completions.length, before + 1);
      completions.at(-1)!.resolve(failed); await flush(); await retryAll();
      assert.equal(open().length, 1); assert.notEqual(open()[0].id, first.id);
    });

    test('closing the question without an answer leaves the routine on its schedule', async () => {
      const id = stuck(); await run(id); await retryAll();
      assert.equal(repo.getJob(id)!.record.nextRunAt, null);
      workTasks.close('local-user', open()[0].taskId!, { outcome: 'dropped', by: 'user' });
      await scheduler.tick(); await flush();
      assert.equal(open().length, 0);
      assert.equal(repo.getJob(id)!.record.nextRunAt, now + 3600_000);
    });
  });

  test('ordinary jobs still notify and auto-pause at five failures', async () => {
    const id = scheduler.createJob({ workspaceId: 'ws', name: 'Ordinary', prompt: 'Check', schedule: { kind: 'every', everySeconds: 3600 } }).id;
    for (let i = 0; i < 5; i++) await run(id, { ...failed, error: 'Command failed', errorCode: undefined });
    assert.equal(repo.getJob(id)!.record.autoPaused, true); assert.equal(repo.getJob(id)!.record.consecutiveFailures, 5);
    assert.equal(fakes.tasks.length, 0); assert.equal(notified.every(Boolean), true);
  });

  test('a failed routine has no duplicate Today row, while an ordinary failed job does', async () => {
    const id = stuck(); await run(id); await retryAll();
    const ordinary = scheduler.createJob({ workspaceId: 'ws', name: 'Ordinary', prompt: 'Check', schedule: { kind: 'every', everySeconds: 3600 } }).id;
    await run(ordinary, { ...failed, error: 'Failed to read' });
    const source = createMichiSource({ live: () => null });
    const result = await source.poll({ settings: DEFAULT_COMPANION_SETTINGS, now, previous: new Map() });
    assert.equal(result.ok, true);
    const keys = result.observations.map(o => o.objectKey);
    assert.ok(!keys.includes(`michi:job:${id}`));
    assert.ok(keys.includes(`michi:job:${ordinary}`));
  });

  test('creation, ownership, schedule validation and enablement use existing job rules', () => {
    const id = create(); assert.equal(repo.getJob(id)!.record.botId, 'bot');
    assert.equal(repo.getJob(id)!.record.workspaceId, 'ws');
    assert.equal(service.routinesOf('local-user', 'bot')[0].schedule, 'Every hour');
    assert.throws(() => service.routinesOf('someone-else', 'bot'), /not found/);
    assert.throws(() => service.setRoutineEnabled('local-user', 'other-bot', id, false), /not found/);
    assert.throws(() => service.createRoutine('local-user', 'bot', { name: 'Invalid', prompt: 'Read', schedule: { kind: 'every', everySeconds: 1 } }), /at least/);
    service.setRoutineEnabled('local-user', 'bot', id, false); assert.equal(repo.getJob(id)!.record.nextRunAt, null);
    service.setRoutineEnabled('local-user', 'bot', id, true); assert.equal(repo.getJob(id)!.record.nextRunAt, now + 3600_000);
  });

  test('a known error code wins over misleading text, unknown causes stay separate', () => {
    const id = create(); const job = repo.getJob(id)!.record;
    assert.match(routineFailureCause(job, 'Token expired', undefined, TURN_ERROR_CODES.providerLimited).question, /usage/);
    assert.notEqual(routineFailureCause(job, 'Unknown error').ref, routineFailureCause({ ...job, id: 'another' }, 'Unknown error').ref);
  });

  test('the existing report tool binds a routine outcome to its token and releases it', () => {
    const bound = bindConversationBatch('node', 'ws');
    const token = /batchToken ([\w-]+)/.exec(bound.prompt)![1];
    assert.equal(reportConversationNoChange({ nodeId: 'node', workspaceId: 'other' }, { batchToken: token, outcome: 'nothing' }).isError, true);
    assert.equal(reportConversationNoChange({ nodeId: 'node', workspaceId: 'ws' }, { batchToken: token, outcome: 'could_not_read' }).isError, true);
    reportConversationNoChange({ nodeId: 'node', workspaceId: 'ws' }, { batchToken: token, outcome: 'could_not_read', reason: 'Signed out', code: TURN_ERROR_CODES.providerForbidden, source: 'Outlook' });
    assert.equal(bound.report()!.outcome, 'could_not_read'); bound.release();
    assert.equal(reportConversationNoChange({ nodeId: 'node', workspaceId: 'ws' }, { batchToken: token, outcome: 'nothing' }).isError, true);
  });
});
