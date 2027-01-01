/**
 * Scheduled Job agent tools: workspace scoping from the session binding,
 * single-use approval for every change except pausing, refusal inside Agent
 * Runs and scheduled runs, and registration on chat MCP slots and Pi only.
 * Uses a real scheduler on a temp SQLite MICHI_DATA_DIR with a fake executor.
 */
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ScheduledJobsChangedEvent } from 'michi-shared';
import { closeDb, getDb, initDb } from '../src/services/db';
import { ScheduledJobsRepository } from '../src/services/scheduledJobs/repository';
import { updateScheduledJobSettings } from '../src/services/scheduledJobs/settings';
import { ScheduledJobEventBus } from '../src/services/scheduledJobs/events';
import { ScheduledJobScheduler, type ScheduledJobExecutor } from '../src/services/scheduledJobs/scheduler';
import {
  askUserScheduledJobApprover,
  assistantScheduledJobTool,
  scheduledJobTool,
  type AssistantScheduledJobCaller,
  type ScheduledJobApprovalRequest,
  type ScheduledJobApprovalResult,
  type ScheduledJobToolCaller,
  type ScheduledJobToolDeps,
  type ScheduledJobToolName,
} from '../src/agents/scheduledJobTools';
import { CHAT_ONLY_BUILTIN_TOOLS, SCHEDULE_TIME_GUIDANCE, SCHEDULE_TIME_UPDATE_NOTE, listEnabledBuiltinTools } from '../src/agents/builtinTools';
import { assistantTool } from '../src/assistant/tools';
import { McpSlotRegistry, buildMcpServerForSlot } from '../src/services/mcpServer';
import { buildPiTools } from '../src/agents/pi/piTools';
import { buildPreamble } from '../src/agents/preamble';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { clearAllSessions } from '../src/agents/sessionRegistry';
import { recordCompanionTaint, recordUntrustedSource } from '../src/services/turnTrust';
import { chatOwner, runOwner } from './helpers/owners';
import { activeTurnRow } from './helpers/checkinNodes';
import { registerLiveSession } from './helpers/liveSession';

const TOOL_NAMES: ScheduledJobToolName[] = [
  'list_scheduled_jobs', 'create_scheduled_job', 'update_scheduled_job', 'run_scheduled_job', 'delete_scheduled_job',
];

const NOW = Date.parse('2026-10-16T12:00:00Z');

function seedWorkspace(id: string, name = id): void {
  getDb().prepare('INSERT INTO workspaces (id, name, created_at, updated_at) VALUES (?, ?, 1, 1)').run(id, name);
}

/** Starts nothing real; records a graph node so run rows satisfy foreign keys. */
class FakeExecutor implements ScheduledJobExecutor {
  started = 0;
  async start(job: { workspaceId: string }) {
    this.started += 1;
    const index = this.started;
    getDb().prepare('INSERT INTO trees (id, workspace_id, root_node_id, last_active_at, created_at) VALUES (?, ?, ?, 1, 1)')
      .run(`tree-${index}`, job.workspaceId, `node-run-${index}`);
    getDb().prepare(`INSERT INTO nodes (id, workspace_id, tree_id, kind, status, minimized, created_at) VALUES (?, ?, ?, 'chat', 'idle', 0, 1)`)
      .run(`node-run-${index}`, job.workspaceId, `tree-${index}`);
    return {
      nodeId: `node-run-${index}`, treeId: `tree-${index}`, turnId: `turn-${index}`,
      done: new Promise<never>(() => {}),
      cancel: () => {},
    };
  }
}

function parse(result: { content: Array<{ text: string }>; isError?: true }): any {
  assert.equal(result.isError, undefined, `unexpected error: ${result.content[0]?.text}`);
  return JSON.parse(result.content[0].text);
}

function errorText(result: { content: Array<{ text: string }>; isError?: true }): string {
  assert.equal(result.isError, true, 'expected an error result');
  return result.content[0].text;
}

describe('scheduled job agent tools', () => {
  let tmpDir: string;
  let scheduler: ScheduledJobScheduler;
  let executor: FakeExecutor;
  let changes: ScheduledJobsChangedEvent[];
  let deps: ScheduledJobToolDeps;
  let runningNodes: Set<string>;
  let asked: ScheduledJobApprovalRequest[];
  let answer: ScheduledJobApprovalResult;
  let nextId: number;

  const caller: ScheduledJobToolCaller = { ownerUserId: null, workspaceId: 'ws-a', nodeId: 'n-chat', isAgentRun: false };
  const approve = async (request: ScheduledJobApprovalRequest) => { asked.push(request); return answer; };
  const call = (name: ScheduledJobToolName, args: unknown, who: ScheduledJobToolCaller = caller) =>
    scheduledJobTool(name, who, args, approve, deps);

  const hourly = { name: 'Digest', prompt: 'Summarize overnight changes.', schedule: { kind: 'every', everySeconds: 3600 } };

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-scheduled-tools-'));
    process.env.MICHI_DATA_DIR = tmpDir;
    closeDb();
    initDb();
    seedWorkspace('ws-a', 'Research');
    seedWorkspace('ws-b');
    executor = new FakeExecutor();
    const events = new ScheduledJobEventBus();
    changes = [];
    events.subscribe({ send: () => {}, sendChange: (event) => changes.push(event) });
    nextId = 0;
    scheduler = new ScheduledJobScheduler({
      repository: new ScheduledJobsRepository(),
      executor,
      events,
      workspaceExists: (id) => id === 'ws-a' || id === 'ws-b',
      runtimeExists: () => true,
      clock: () => NOW,
      instanceId: 'tools-test',
      createId: () => `job-${++nextId}`,
      pollIntervalMs: 60_000,
    });
    runningNodes = new Set();
    deps = {
      scheduler,
      isScheduledRunNode: (nodeId) => runningNodes.has(nodeId),
      workspaceName: (id) => (id === 'ws-a' ? 'Research' : id),
      clock: () => NOW,
      timeZone: () => 'Asia/Tokyo',
    };
    asked = [];
    answer = { approved: true };
  });

  afterEach(async () => {
    await scheduler.stop();
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('create, list and update carry the run mode and show it in approvals', async () => {
    const result = parse(await call('create_scheduled_job', { ...hourly, runMode: 'unattended' }));
    assert.equal(result.job.runMode, 'unattended');
    assert.match(asked[0].lines.join('\n'), /Run mode: Unattended/);
    assert.ok(asked[0].presentation?.facts?.some((fact) => fact.text === 'Unattended'));
    const listed = parse(await call('list_scheduled_jobs', {}));
    assert.equal(listed.jobs[0].runMode, 'unattended');
    const updated = parse(await call('update_scheduled_job', { jobId: result.job.jobId, runMode: 'interactive' }));
    assert.equal(updated.job.runMode, 'interactive');
    assert.match(asked[1].lines.join('\n'), /Run mode: Unattended → Interactive/);
    assert.equal(updated.job.sessionMode, 'fresh');
  });

  test('create asks once with the saved values and defaults to trust', async () => {
    const result = parse(await call('create_scheduled_job', hourly));

    assert.equal(result.status, 'created');
    assert.equal(asked.length, 1);
    assert.equal(asked[0].title, 'Create scheduled job “Digest”?');
    assert.equal(asked[0].approveLabel, 'Create');
    const lines = asked[0].lines.join('\n');
    assert.match(lines, /Workspace: Research/);
    assert.match(lines, /Schedule: Every 1 hour, first run Friday, Oct 16, 2026, 22:00 GMT\+9 \(in 1h\)/);
    assert.match(lines, /Permissions: Trust: tools run without asking/);
    assert.match(lines, /Prompt: “Summarize overnight changes\.”/);
    const [job] = scheduler.listJobs();
    assert.equal(job.workspaceId, 'ws-a');
    assert.equal(job.permissionMode, 'trust');
    assert.deepEqual(changes.map((change) => change.change), ['created']);
  });

  test('the card draws a create: a weekly time as a week strip, the rest as chips, the prompt folded', async () => {
    parse(await call('create_scheduled_job', {
      ...hourly, schedule: { kind: 'cron', expression: '30 18 * * 1-5', timezone: 'Asia/Tokyo' }, sessionMode: 'persistent', notify: true,
    }));
    const drawn = asked[0].presentation!;
    assert.deepEqual([drawn.verb, drawn.subject, drawn.week], ['Create', 'Digest', { days: [1, 2, 3, 4, 5], time: '18:30', zone: 'GMT+9' }]);
    // Friday 21:00 in Tokyo: the next weekday run is Monday's. Every setting is the default one, so only what the job
    // may do without asking and its workspace stand on the card (owner 2027-01-01); the question still lists them all.
    assert.deepEqual(drawn.facts, [
      { icon: 'next', text: 'First run Mon, Oct 19, in 2d 21h' },
      { icon: 'permissions', strong: 'Trust', text: 'runs tools without asking', tone: 'warn' },
      { icon: 'workspace', text: 'Research' },
    ]);
    assert.match(asked[0].lines.join('\n'), /Run mode: Interactive\n[\s\S]*Thread: one thread[\s\S]*Notify: when each run finishes\nTime limit: 30 minutes per run/);
    assert.deepEqual(drawn.body, { text: 'Summarize overnight changes.' });
    assert.equal(drawn.danger, undefined);

    // A schedule the strip cannot draw stands right before the first run, which says its time.
    parse(await call('create_scheduled_job', { ...hourly, name: 'Hourly' }));
    assert.equal(asked[1].presentation!.week, undefined);
    assert.deepEqual(asked[1].presentation!.facts!.slice(0, 2), [
      { icon: 'schedule', text: 'Every 1 hour' },
      { icon: 'next', text: 'First run today 22:00, in 1h' },
    ]);
    // One at a clock time carries its zone apart; a one-off's first run does not repeat its time.
    parse(await call('create_scheduled_job', { ...hourly, name: 'Monthly', schedule: { kind: 'cron', expression: '0 9 1 * *', timezone: 'Asia/Tokyo' } }));
    assert.deepEqual(asked[2].presentation!.facts![0], { icon: 'schedule', strong: 'Cron 0 9 1 * *', text: 'GMT+9' });
    parse(await call('create_scheduled_job', { ...hourly, name: 'Once', schedule: { kind: 'at', at: '2026-10-17T09:00:00+09:00' } }));
    assert.deepEqual(asked[3].presentation!.facts!.slice(0, 2), [
      { icon: 'schedule', strong: 'Once at Oct 17, 2026, 09:00', text: 'GMT+9' },
      { icon: 'next', text: 'First run tomorrow, in 12h' },
    ]);
  });

  const settingsOf = (request: ScheduledJobApprovalRequest) => request.presentation!.facts!.filter((fact) => fact.icon !== 'schedule' || fact.text === 'Unattended').filter((fact) => fact.icon !== 'next').map((fact) => fact.strong ?? fact.text);

  test('the card names each setting that is not the default, between the permission and the workspace', async () => {
    parse(await call('create_scheduled_job', { ...hourly, sessionMode: 'fresh', visibility: 'scheduled', notify: false, timeoutSeconds: 600, permissionMode: 'ask' }));
    const all = ['Ask', 'New thread each run', 'Scheduled only', 'No notification', '10 minutes', 'Research'];
    assert.deepEqual(settingsOf(asked[0]), all);
    parse(await call('run_scheduled_job', { jobId: scheduler.listJobs()[0].id }));
    assert.deepEqual(settingsOf(asked[1]), all, 'running it says the same');
    parse(await call('create_scheduled_job', { ...hourly, name: 'Alone', runMode: 'unattended' }));
    assert.deepEqual(settingsOf(asked[2]), ['Trust', 'Unattended', 'New thread each run', 'Scheduled only', 'Research']);
  });

  test('the thread mode is left out when it is the one the user chose in Settings, and named when it is not', async () => {
    updateScheduledJobSettings({ sessionMode: 'fresh' });
    try {
      parse(await call('create_scheduled_job', hourly));
      parse(await call('create_scheduled_job', { ...hourly, name: 'Kept', sessionMode: 'persistent' }));
      assert.deepEqual(asked.map(settingsOf), [['Trust', 'Research'], ['Trust', 'One thread', 'Research']]);
    } finally {
      updateScheduledJobSettings({ sessionMode: 'persistent' });
    }
  });

  test('run and delete draw their facts too; a delete is drawn as one, and a change keeps its before → after lines', async () => {
    parse(await call('create_scheduled_job', { ...hourly, permissionMode: 'yolo' }));
    const [job] = scheduler.listJobs();
    parse(await call('run_scheduled_job', { jobId: job.id }));
    assert.deepEqual(asked[1].presentation!.facts![0], { icon: 'permissions', strong: 'YOLO', text: 'full access, without asking', tone: 'danger' });
    assert.deepEqual(asked[1].presentation!.body, { text: hourly.prompt });
    parse(await call('update_scheduled_job', { jobId: job.id, name: 'Weekly' }));
    assert.deepEqual(asked[2].presentation, { verb: 'Change', subject: 'Digest' });
    parse(await call('delete_scheduled_job', { jobId: job.id }));
    const removed = asked[3].presentation!;
    assert.deepEqual([removed.danger, removed.verb, removed.subject], [true, 'Delete', 'Weekly']);
    assert.deepEqual(removed.facts!.map((fact) => [fact.text, fact.tone]), [['The job', 'danger'], ['Its run history', 'danger'], ['Its threads stay', undefined], ['Research', undefined]]);
  });

  test('a temporary chat creates no job and changes one only to pause it, asking no one', async () => {
    getDb().prepare("INSERT INTO nodes (id, workspace_id, kind, status, minimized, created_at, memory_mode) VALUES ('n-temp', 'ws-a', 'chat', 'idle', 0, 1, 'off')").run();
    const temporary: ScheduledJobToolCaller = { ...caller, nodeId: 'n-temp' };
    assert.match(errorText(await call('create_scheduled_job', hourly, temporary)), /^UNSUPPORTED: This is a temporary chat: .*no job was created\./);
    assert.equal(scheduler.listJobs().length, 0);
    assert.equal(asked.length, 0);
    parse(await call('create_scheduled_job', hourly));
    const [job] = scheduler.listJobs();
    asked = [];
    assert.match(errorText(await call('update_scheduled_job', { jobId: job.id, prompt: 'Something said here.' }, temporary)),
      /^UNSUPPORTED: This is a temporary chat: .*the job was not changed\./);
    assert.equal(asked.length, 0);
    assert.equal(scheduler.getJob(job.id).prompt, hourly.prompt);
    assert.equal(parse(await call('update_scheduled_job', { jobId: job.id, enabled: false }, temporary)).status, 'paused');
    assert.equal(parse(await call('list_scheduled_jobs', {}, temporary)).count, 1);
  });

  test('every card quotes the prompt whole, line breaks kept, as its last line', async () => {
    const long = `Step 1: check the branch.\n\n${'Keep every rule. '.repeat(40)}\r\n  - indented item\n`;
    const whole = `Prompt: “Step 1: check the branch.\n\n${'Keep every rule. '.repeat(40)}\n  - indented item”`;
    parse(await call('create_scheduled_job', { ...hourly, prompt: long }));
    assert.equal(asked[0].lines.at(-1), whole);

    const [job] = scheduler.listJobs();
    parse(await call('run_scheduled_job', { jobId: job.id }));
    assert.equal(asked[1].lines.at(-1), whole);

    parse(await call('update_scheduled_job', { jobId: job.id, name: 'Weekly', prompt: 'Short now.' }));
    const lines = asked[2].lines;
    assert.equal(lines.at(-1), `Prompt: “${whole.slice('Prompt: “'.length, -1)}” → “Short now.”`);
    assert.match(lines.at(-2) ?? '', /^Permissions \(unchanged\): /);
  });

  test('the agent can choose the permission mode, and the card shows it', async () => {
    parse(await call('create_scheduled_job', { ...hourly, permissionMode: 'ask', sessionMode: 'persistent' }));
    assert.match(asked[0].lines.join('\n'), /Permissions: Ask: tool approvals wait for you/);
    assert.match(asked[0].lines.join('\n'), /Thread: one thread that every run continues/);
    assert.equal(scheduler.listJobs()[0].permissionMode, 'ask');
    assert.equal(scheduler.listJobs()[0].sessionMode, 'persistent');
  });

  test('the workspace always comes from the session, never from arguments', async () => {
    parse(await call('create_scheduled_job', { ...hourly, workspaceId: 'ws-b', runtimeId: 'pi', modelId: 'x' }));
    const [job] = scheduler.listJobs();
    assert.equal(job.workspaceId, 'ws-a');
    assert.equal(job.runtimeId, null);
    assert.equal(job.modelId, null);
  });

  test('a declined create saves nothing and tells the agent not to retry', async () => {
    answer = { approved: false, reason: 'declined', note: 'not hourly, daily' };
    const result = parse(await call('create_scheduled_job', hourly));
    assert.equal(result.status, 'declined');
    assert.equal(result.userNote, 'not hourly, daily');
    assert.match(result.next, /Do not retry unless the user asks/);
    assert.equal(scheduler.listJobs().length, 0);
    assert.equal(changes.length, 0);
  });

  test('invalid input is rejected before the user is asked', async () => {
    const text = errorText(await call('create_scheduled_job', { ...hourly, schedule: { kind: 'every', everySeconds: 10 } }));
    assert.match(text, /^INVALID_ARGUMENT: Interval must be at least 1 minute/);
    assert.equal(asked.length, 0);
  });

  test('accepts an ISO 8601 time for one-shot jobs', async () => {
    parse(await call('create_scheduled_job', { ...hourly, schedule: { kind: 'at', at: '2026-10-17T09:00:00+09:00' } }));
    const [job] = scheduler.listJobs();
    assert.deepEqual(job.schedule, { kind: 'at', at: Date.parse('2026-10-17T00:00:00Z') });
    assert.match(asked[0].lines.join('\n'), /Once at Oct 17, 2026, 09:00 GMT\+9/);
    assert.match(errorText(await call('create_scheduled_job', { ...hourly, schedule: { kind: 'at', at: 'tomorrow' } })),
      /schedule\.at must be an ISO 8601 date-time/);
  });

  test('after midnight the result and the card say when a "tomorrow" run fires: its weekday, local time and how far away', async () => {
    // 01:12 on Thursday 26 Nov in Tokyo: "明天早上 9 点" is Thursday 09:00, 7h48m away; Friday's 09:00 is 31h48m away.
    deps = { ...deps, clock: () => Date.parse('2026-11-25T16:12:00Z') };
    const result = parse(await call('create_scheduled_job', { ...hourly, name: 'Look at the CR', schedule: { kind: 'at', at: '2026-11-26T09:00:00+09:00' } }));
    assert.deepEqual(result.now, { at: '2026-11-25T16:12:00.000Z', local: 'Nov 26, 2026, 01:12 GMT+9', weekday: 'Thursday' });
    assert.deepEqual(result.job.nextRun, { at: '2026-11-26T00:00:00.000Z', local: 'Nov 26, 2026, 09:00 GMT+9', weekday: 'Thursday', fromNow: 'in 7h48m' });
    assert.match(asked[0].lines.join('\n'), /first run Thursday, Nov 26, 2026, 09:00 GMT\+9 \(in 7h48m\)/);
    // Read a day late, the run is a day and a half away, and the result says so.
    const late = parse(await call('create_scheduled_job', { ...hourly, name: 'Late', schedule: { kind: 'at', at: '2026-11-27T09:00:00+09:00' } }));
    assert.deepEqual([late.job.nextRun.weekday, late.job.nextRun.fromNow], ['Friday', 'in 31h48m']);
    // Moving it, the card and the result say the new run's day and distance.
    const moved = parse(await call('update_scheduled_job', { jobId: late.job.jobId, schedule: { kind: 'at', at: '2026-11-26T09:00:00+09:00' } }));
    assert.match(asked[2].lines.join('\n'),
      /^Schedule: Once at Nov 27, 2026, 09:00 GMT\+9 → Once at Nov 26, 2026, 09:00 GMT\+9, next run Thursday, Nov 26, 2026, 09:00 GMT\+9 \(in 7h48m\)$/m);
    assert.equal(moved.job.nextRun.fromNow, 'in 7h48m');
    assert.equal(moved.now.weekday, 'Thursday');
    // Two days or more read in days; the list has the local time now too.
    const later = parse(await call('create_scheduled_job', { ...hourly, name: 'Later', schedule: { kind: 'at', at: '2026-11-29T05:12:00+09:00' } }));
    assert.equal(later.job.nextRun.fromNow, 'in 3d 4h');
    const list = parse(await call('list_scheduled_jobs', {}));
    assert.deepEqual(list.now, result.now);
    assert.deepEqual(list.jobs.map((job: any) => job.nextRun.fromNow), ['in 7h48m', 'in 7h48m', 'in 3d 4h']);
  });

  test('list says when another Michi instance schedules the jobs', async () => {
    // Not started: this process holds no scheduler lease.
    const list = parse(await call('list_scheduled_jobs', {}));
    assert.match(list.note, /Another Michi instance/);
  });

  test('list names each blocked execution with its age and automatic release, hiding other workspaces’ jobs', async () => {
    const own = scheduler.createJob({ ...hourly, workspaceId: 'ws-a', timeoutSeconds: 7200 });
    const other = scheduler.createJob({ ...hourly, name: 'Other', workspaceId: 'ws-b', timeoutSeconds: 3 * 3600 });
    for (const [job, blockedMinutes] of [[own, 85], [other, 80]] as const) {
      getDb().prepare(`INSERT INTO scheduler_execution_claims (run_id, job_id, holder, generation, acquired_at, workspace_id, quarantined_at, reason)
        VALUES (?, ?, 'old-backend', 1, ?, ?, ?, 'Scheduler ownership changed')`)
        .run(`run-${job.id}`, job.id, NOW - 90 * 60_000, job.workspaceId, NOW - blockedMinutes * 60_000);
    }
    const list = parse(await call('list_scheduled_jobs', {}));
    assert.match(list.note, /^New scheduled runs are on hold: 2 earlier runs have not confirmed they stopped\. /);
    // Started 90 min ago (19:30 in Tokyo): released 10 min after a 2 h and a 3 h limit.
    assert.match(list.note, /“Digest”: blocked for 1 hour 25 minutes, releases automatically at Oct 16, 2026, 21:40 GMT\+9; /);
    assert.match(list.note, /A job in another workspace: blocked for 1 hour 20 minutes, releases automatically at Oct 16, 2026, 22:40 GMT\+9\. /);
    assert.doesNotMatch(list.note, /“Other”/);
    assert.match(list.note, /Runs resume when all are released, or sooner if the user .* confirms it on the Scheduled page\. Another Michi instance/);
    const detail = parse(await call('list_scheduled_jobs', { jobId: own.id }));
    assert.match(detail.note, /“Digest”: blocked for 1 hour 25 minutes/);
  });

  test('list shows only this workspace and details one job with its runs', async () => {
    scheduler.start();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const own = scheduler.createJob({ ...hourly, workspaceId: 'ws-a' });
    scheduler.createJob({ ...hourly, name: 'Other', workspaceId: 'ws-b' });

    const list = parse(await call('list_scheduled_jobs', {}));
    assert.equal(list.count, 1);
    assert.equal(list.jobs[0].jobId, own.id);
    assert.equal(list.jobs[0].state, 'active');
    assert.equal(list.jobs[0].scheduleText, 'Every 1 hour');
    assert.equal(list.jobs[0].nextRun.local, 'Oct 16, 2026, 22:00 GMT+9');
    assert.equal(list.jobs[0].prompt, undefined);
    assert.match(list.note, /only while Michi's backend is running/);

    await scheduler.runNow(own.id);
    const detail = parse(await call('list_scheduled_jobs', { jobId: own.id }));
    assert.equal(detail.job.prompt, 'Summarize overnight changes.');
    assert.equal(detail.recentRuns.length, 1);
    assert.equal(detail.recentRuns[0].trigger, 'manual');
    assert.equal(asked.length, 0, 'listing never asks');
  });

  test('a job that is a Bot’s routine says whose it is, in the list, in one job and after a change', async () => {
    for (const name of ['Escta', 'Mine']) await call('create_scheduled_job', { ...hourly, name });
    const [routine, own] = parse(await call('list_scheduled_jobs', {})).jobs.map((job: { jobId: string }) => job.jobId);
    deps.botName = (id) => (id === routine ? 'Escta' : null);
    const jobs = parse(await call('list_scheduled_jobs', {})).jobs;
    assert.deepEqual(jobs.map((job: { routineOfBot?: string }) => job.routineOfBot), ['Escta', undefined]);
    assert.deepEqual(jobs.map((job: { permissionMode?: string }) => job.permissionMode), [undefined, 'trust'], 'a routine runs with its Bot’s, not with what its row kept');
    assert.equal(parse(await call('list_scheduled_jobs', { jobId: routine })).job.routineOfBot, 'Escta');
    assert.equal(parse(await call('update_scheduled_job', { jobId: routine, enabled: false })).job.routineOfBot, 'Escta');
    assert.equal('routineOfBot' in parse(await call('list_scheduled_jobs', { jobId: own })).job, false);
  });

  test('another workspace’s job is reported as not found by every tool', async () => {
    const other = scheduler.createJob({ ...hourly, workspaceId: 'ws-b' });
    for (const name of ['update_scheduled_job', 'run_scheduled_job', 'delete_scheduled_job'] as const) {
      assert.match(errorText(await call(name, { jobId: other.id, name: 'x' })), /^NOT_FOUND/, name);
    }
    assert.match(errorText(await call('list_scheduled_jobs', { jobId: other.id })), /^NOT_FOUND/);
    assert.equal(asked.length, 0);
    assert.equal(scheduler.getJob(other.id).name, 'Digest');
  });

  test('pausing needs no approval; resuming and other edits do', async () => {
    const job = scheduler.createJob({ ...hourly, workspaceId: 'ws-a' });
    changes = [];

    const paused = parse(await call('update_scheduled_job', { jobId: job.id, enabled: false }));
    assert.equal(paused.status, 'paused');
    assert.equal(asked.length, 0);
    assert.equal(scheduler.getJob(job.id).enabled, false);

    const resumed = parse(await call('update_scheduled_job', { jobId: job.id, enabled: true, permissionMode: 'yolo' }));
    assert.equal(resumed.status, 'updated');
    assert.equal(asked.length, 1);
    assert.equal(asked[0].approveLabel, 'Save changes');
    // Each change names what it replaces.
    assert.match(asked[0].lines.join('\n'), /^Status: paused → on$/m);
    assert.match(asked[0].lines.join('\n'), /^Permissions: Trust: .+ → YOLO: /m);
    assert.doesNotMatch(asked[0].lines.join('\n'), /\(unchanged\)/);
    assert.equal(scheduler.getJob(job.id).permissionMode, 'yolo');
    assert.deepEqual(changes.map((change) => change.change), ['updated', 'updated']);
  });

  test('an edit that changes nothing does not ask', async () => {
    const job = scheduler.createJob({ ...hourly, workspaceId: 'ws-a' });
    const result = parse(await call('update_scheduled_job', { jobId: job.id, name: 'Digest' }));
    assert.equal(result.status, 'unchanged');
    assert.equal(asked.length, 0);
    assert.match(errorText(await call('update_scheduled_job', { jobId: job.id })), /pass at least one field/);
  });

  test('a declined edit leaves the job as it was', async () => {
    const job = scheduler.createJob({ ...hourly, workspaceId: 'ws-a' });
    answer = { approved: false, reason: 'no_answer' };
    const result = parse(await call('update_scheduled_job', { jobId: job.id, prompt: 'Something else' }));
    assert.equal(result.status, 'declined');
    assert.match(result.next, /did not answer/);
    assert.equal(scheduler.getJob(job.id).prompt, 'Summarize overnight changes.');
  });

  test('run now and delete each need approval', async () => {
    const job = scheduler.createJob({ ...hourly, workspaceId: 'ws-a' });

    answer = { approved: false, reason: 'declined' };
    parse(await call('run_scheduled_job', { jobId: job.id }));
    assert.equal(executor.started, 0);

    answer = { approved: true };
    const started = parse(await call('run_scheduled_job', { jobId: job.id }));
    assert.equal(started.status, 'started');
    assert.equal(executor.started, 1);
    assert.match(asked[1].lines.join('\n'), /Permissions: Trust/);
    assert.match(errorText(await call('run_scheduled_job', { jobId: job.id })), /^CONFLICT/);

    const deleted = parse(await call('delete_scheduled_job', { jobId: job.id }));
    assert.equal(deleted.status, 'deleted');
    assert.equal(asked.at(-1)?.approveLabel, 'Delete');
    assert.equal(scheduler.listJobs().length, 0);
  });

  test('refuses Agent Runs, unbound sessions and the turn of a scheduled run', async () => {
    const job = scheduler.createJob({ ...hourly, workspaceId: 'ws-a' });
    runningNodes.add('n-run');
    for (const name of TOOL_NAMES) {
      const args = { ...hourly, jobId: job.id };
      assert.match(errorText(await call(name, args, { ...caller, isAgentRun: true })), /^UNSUPPORTED: .*not Agent Runs/, name);
      assert.match(errorText(await call(name, args, { ...caller, nodeId: null })), /^SOURCE_UNAVAILABLE/, name);
      assert.match(errorText(await call(name, args, { ...caller, nodeId: 'n-run' })), /^UNSUPPORTED: .*inside a scheduled run/, name);
    }
    assert.equal(asked.length, 0);
    assert.equal(scheduler.listJobs().length, 1);
  });

  test('reports unavailable when scheduling is off', async () => {
    const result = await scheduledJobTool('list_scheduled_jobs', caller, {}, approve, null);
    assert.match(errorText(result), /^UNAVAILABLE/);
  });

  test('an approver that cannot ask fails closed', async () => {
    answer = { approved: false, reason: 'unavailable' };
    assert.match(errorText(await call('create_scheduled_job', hourly)), /^APPROVAL_UNAVAILABLE/);
    assert.equal(scheduler.listJobs().length, 0);
  });

  describe('the create-approval setting', () => {
    let needsApproval: boolean;
    beforeEach(() => {
      needsApproval = false;
      deps = { ...deps, createNeedsApproval: () => needsApproval };
    });

    test('off: creates without asking and returns what was saved', async () => {
      answer = { approved: false, reason: 'unavailable' };
      const result = parse(await call('create_scheduled_job', { ...hourly, sessionMode: 'fresh', notify: false }));
      assert.equal(asked.length, 0, 'the user is not asked, even where the runtime could not ask');
      assert.equal(result.status, 'created');
      assert.equal(result.job.name, 'Digest');
      assert.equal(result.job.scheduleText, 'Every 1 hour');
      assert.deepEqual(result.job.schedule, { kind: 'every', everySeconds: 3600 });
      assert.equal(result.job.nextRun.at, new Date(NOW + 3_600_000).toISOString());
      assert.equal(result.job.permissionMode, 'trust');
      assert.equal(result.job.sessionMode, 'fresh');
      assert.equal(result.job.notify, false);
      assert.equal(result.job.promptPreview, 'Summarize overnight changes.');
      assert.match(result.next, /Tell the user what you scheduled/);
      assert.equal(scheduler.listJobs().length, 1);
    });

    test('off: invalid input is still rejected, and other changes still ask', async () => {
      assert.match(errorText(await call('create_scheduled_job', { ...hourly, schedule: { kind: 'every', everySeconds: 10 } })), /^INVALID_ARGUMENT/);
      const created = parse(await call('create_scheduled_job', hourly));
      answer = { approved: false, reason: 'declined' };
      assert.equal(parse(await call('update_scheduled_job', { jobId: created.job.jobId, name: 'Renamed' })).status, 'declined');
      assert.equal(parse(await call('run_scheduled_job', { jobId: created.job.jobId })).status, 'declined');
      assert.equal(parse(await call('delete_scheduled_job', { jobId: created.job.jobId })).status, 'declined');
      assert.deepEqual(asked.map((request) => request.action), ['update', 'run', 'delete']);
    });

    test('on: asks before creating, read at each call', async () => {
      needsApproval = true;
      answer = { approved: false, reason: 'declined' };
      assert.equal(parse(await call('create_scheduled_job', hourly)).status, 'declined');
      assert.equal(asked.length, 1);
      assert.equal(scheduler.listJobs().length, 0);
      answer = { approved: true };
      const approved = parse(await call('create_scheduled_job', hourly));
      assert.equal(approved.status, 'created');
      assert.equal(approved.next, undefined, 'only a create nobody approved asks the agent to report it');
      assert.equal(asked.length, 2);
      needsApproval = false;
      assert.equal(parse(await call('create_scheduled_job', { ...hourly, name: 'Second' })).status, 'created');
      assert.equal(asked.length, 2);
    });

    test('the Scheduled window follows it too, and still checks the workspace', async () => {
      const window: AssistantScheduledJobCaller = {
        ownerUserId: null,
        nodeId: 'n-schedule',
        workspace: (id) => (id === 'ws-a' ? { id, name: 'Research' } : { refused: 'NAVIGATION_DISABLED', message: `AI navigation is off in ${id}` }),
      };
      assert.match(errorText(await assistantScheduledJobTool('create_scheduled_job', window, { ...hourly, workspaceId: 'ws-b' }, approve, deps)),
        /^NAVIGATION_DISABLED/);
      const created = parse(await assistantScheduledJobTool('create_scheduled_job', window, { ...hourly, workspaceId: 'ws-a' }, approve, deps));
      assert.deepEqual(created.job.workspace, { id: 'ws-a', name: 'Research' });
      assert.equal(asked.length, 0);
    });

    test('off: a turn that read outside content or check-in material asks anyway, and the card says why', async (t) => {
      getDb().prepare("INSERT INTO nodes (id, workspace_id, kind, status, created_at) VALUES ('n-chat', 'ws-a', 'chat', 'idle', 1)").run();
      // The chat's live session, which carries check-in material to its next turn (services/turnTrust.ts).
      registerLiveSession('n-chat');
      t.after(() => clearAllSessions());
      const turn = (turnId: string) => {
        getDb().prepare("UPDATE turns SET status = 'completed' WHERE node_id = 'n-chat'").run();
        activeTurnRow('n-chat', turnId, `a-${turnId}`);
        return { nodeId: 'n-chat', turnId };
      };
      turn('turn-clean');
      assert.equal(parse(await call('create_scheduled_job', hourly)).status, 'created', 'a clean turn: the setting holds');
      assert.equal(asked.length, 0);

      answer = { approved: false, reason: 'declined' };
      recordUntrustedSource(turn('turn-web'), { tool: 'WebFetch', runtimeId: 'claude' });
      assert.equal(parse(await call('create_scheduled_job', { ...hourly, name: 'From the web' })).status, 'declined');
      recordCompanionTaint(turn('turn-items'), 'companion_items', 'collector');
      assert.equal(parse(await call('create_scheduled_job', { ...hourly, name: 'From Today' })).status, 'declined');
      turn('turn-next');
      assert.equal(parse(await call('create_scheduled_job', { ...hourly, name: 'Carried' })).status, 'declined', 'what its session took in earlier');
      // The reason sits before the quoted prompt, which stays the card's last line.
      assert.deepEqual(asked.map((request) => request.lines.at(-2)), Array(3).fill('Michi asks because this conversation read content from outside it.'));
      assert.ok(asked.every((request) => request.lines.at(-1)!.startsWith('Prompt: “')));
      assert.deepEqual(asked.map((request) => request.presentation?.note), Array(3).fill('This conversation read outside content'));
      assert.deepEqual(scheduler.listJobs().map((job) => job.name), ['Digest'], 'only the clean turn\'s job');

      // With the setting on it asks as it always did: no reason needed.
      needsApproval = true;
      answer = { approved: true };
      assert.equal(parse(await call('create_scheduled_job', { ...hourly, name: 'Asked' })).status, 'created');
      assert.equal(asked.length, 4);
      assert.equal(asked[3].lines.some((line) => line.startsWith('Michi asks because')), false);
      assert.equal(asked[3].presentation?.note, undefined);
    });

    test('off: the assistant\'s conversation asks the same in such a turn', async () => {
      getDb().prepare("INSERT INTO nodes (id, workspace_id, kind, status, created_at) VALUES ('n-schedule', 'ws-a', 'chat', 'idle', 1)").run();
      activeTurnRow('n-schedule', 'turn-v', 'a-turn-v');
      recordCompanionTaint({ nodeId: 'n-schedule', turnId: 'turn-v' }, 'companion_read', 'checkin');
      const window: AssistantScheduledJobCaller = { ownerUserId: null, nodeId: 'n-schedule', workspace: (id) => ({ id, name: 'Research' }) };
      answer = { approved: false, reason: 'declined' };
      assert.equal(parse(await assistantScheduledJobTool('create_scheduled_job', window, { ...hourly, workspaceId: 'ws-a' }, approve, deps)).status, 'declined');
      assert.equal(asked.length, 1);
      assert.equal(scheduler.listJobs().length, 0);
    });
  });

  describe('the Scheduled window (assistantScheduledJobTool)', () => {
    /** The user's rules per workspace, as assistant/tools.ts applies them; anything unlisted does not exist. */
    let rules: Record<string, 'ok' | 'archived' | 'off'>;
    const window: AssistantScheduledJobCaller = {
      ownerUserId: null,
      nodeId: 'n-schedule',
      workspace: (id, use) => {
        const rule = rules[id];
        if (!rule) return { refused: 'INVALID_ARGUMENT', message: `workspace not found: ${id}` };
        if (rule === 'off') return { refused: 'NAVIGATION_DISABLED', message: `AI navigation is off in ${id}` };
        if (rule === 'archived' && use === 'create') return { refused: 'INVALID_ARGUMENT', message: `${id} is archived` };
        return { id, name: id === 'ws-a' ? 'Research' : 'Archive' };
      },
    };
    const callAs = (name: ScheduledJobToolName, args: unknown, who: AssistantScheduledJobCaller = window, approver = approve) =>
      assistantScheduledJobTool(name, who, args, approver, deps);

    beforeEach(() => { rules = { 'ws-a': 'ok', 'ws-b': 'archived' }; });

    test('each new job names its workspace, which must take jobs; the card names it first', async () => {
      assert.match(errorText(await callAs('create_scheduled_job', hourly)), /^INVALID_ARGUMENT: workspaceId is required/);
      assert.match(errorText(await callAs('create_scheduled_job', { ...hourly, workspaceId: 'ws-b' })), /^INVALID_ARGUMENT: ws-b is archived/);
      assert.match(errorText(await callAs('create_scheduled_job', { ...hourly, workspaceId: 'ws-x' })), /^INVALID_ARGUMENT: workspace not found/);
      rules['ws-off'] = 'off';
      assert.match(errorText(await callAs('create_scheduled_job', { ...hourly, workspaceId: 'ws-off' })), /^NAVIGATION_DISABLED/);
      assert.equal(asked.length, 0, 'nothing is put to the user before the workspace is checked');
      assert.equal(scheduler.listJobs().length, 0);

      const created = parse(await callAs('create_scheduled_job', { ...hourly, workspaceId: ' ws-a ', runtimeId: 'pi', modelId: 'x' }));
      assert.equal(created.status, 'created');
      assert.deepEqual(created.job.workspace, { id: 'ws-a', name: 'Research' });
      assert.equal(asked.length, 1);
      assert.equal(asked[0].lines[0], 'Workspace: Research');
      const [job] = scheduler.listJobs();
      assert.equal(job.workspaceId, 'ws-a');
      assert.equal(job.runtimeId, null, 'agent profile fields never come from the agent');
    });

    test('a workspace that stops taking jobs while the user decides gets none', async () => {
      const result = await callAs('create_scheduled_job', { ...hourly, workspaceId: 'ws-a' }, window, async (request) => {
        asked.push(request);
        rules['ws-a'] = 'off';
        return { approved: true };
      });
      assert.match(errorText(result), /^NAVIGATION_DISABLED/);
      assert.equal(scheduler.listJobs().length, 0);
    });

    test('lists jobs across the workspaces it may use, each with its workspace', async () => {
      const research = scheduler.createJob({ ...hourly, workspaceId: 'ws-a' });
      const archived = scheduler.createJob({ ...hourly, name: 'Old', workspaceId: 'ws-b' });

      const all = parse(await callAs('list_scheduled_jobs', {}));
      assert.equal(all.count, 2, 'an archived workspace keeps its jobs reachable');
      assert.equal(all.timeZone, 'Asia/Tokyo');
      assert.deepEqual(all.jobs.map((job: any) => job.workspace.name), ['Research', 'Archive']);
      const one = parse(await callAs('list_scheduled_jobs', { workspaceId: 'ws-a' }));
      assert.deepEqual(one.jobs.map((job: any) => job.jobId), [research.id]);

      rules['ws-b'] = 'off';
      assert.deepEqual(parse(await callAs('list_scheduled_jobs', {})).jobs.map((job: any) => job.jobId), [research.id]);
      assert.match(errorText(await callAs('list_scheduled_jobs', { workspaceId: 'ws-b' })), /^NAVIGATION_DISABLED/);
      for (const name of ['update_scheduled_job', 'run_scheduled_job', 'delete_scheduled_job'] as const) {
        assert.match(errorText(await callAs(name, { jobId: archived.id, name: 'x' })), /^NOT_FOUND/, name);
      }
      assert.match(errorText(await callAs('list_scheduled_jobs', { jobId: archived.id })), /^NOT_FOUND/);
      assert.equal(asked.length, 0);
      assert.equal(scheduler.getJob(archived.id).name, 'Old');
    });

    test('update, run and delete name the job\'s workspace on the card; pausing still asks nothing', async () => {
      const job = scheduler.createJob({ ...hourly, workspaceId: 'ws-b' });

      assert.equal(parse(await callAs('update_scheduled_job', { jobId: job.id, enabled: false })).status, 'paused');
      assert.equal(asked.length, 0);

      assert.equal(parse(await callAs('update_scheduled_job', { jobId: job.id, prompt: 'Summarize the archive.' })).status, 'updated');
      assert.equal(asked[0].lines[0], 'Workspace: Archive');
      assert.match(asked[0].lines.join('\n'), /^Prompt: “[^”]+” → “Summarize the archive\.”$/m);

      assert.equal(parse(await callAs('run_scheduled_job', { jobId: job.id })).status, 'started');
      assert.equal(asked[1].lines[0], 'Workspace: Archive');
      assert.equal(executor.started, 1);

      answer = { approved: false, reason: 'declined' };
      assert.equal(parse(await callAs('delete_scheduled_job', { jobId: job.id })).status, 'declined');
      assert.equal(asked[2].lines[0], 'Workspace: Archive');
      assert.equal(scheduler.listJobs().length, 1);
    });

    test('refuses a session not bound to its conversation', async () => {
      for (const name of TOOL_NAMES) {
        assert.match(errorText(await callAs(name, { ...hourly, workspaceId: 'ws-a' }, { ...window, nodeId: null })), /^SOURCE_UNAVAILABLE/, name);
      }
      assert.equal(asked.length, 0);
    });
  });
});

describe('askUserScheduledJobApprover', () => {
  const request: ScheduledJobApprovalRequest = {
    toolName: 'create_scheduled_job', action: 'create', jobName: 'Digest',
    title: 'Create scheduled job “Digest”?', lines: ['Schedule: Every 1 hour', 'Permissions: Trust'], approveLabel: 'Create',
  };

  test('only the exact approve option approves; typed answers decline with a note', async () => {
    let question = '';
    const approver = (reply: string | null) => askUserScheduledJobApprover(async (questions) => {
      question = questions[0].question;
      assert.deepEqual(questions[0].options.map((option) => option.label), ['Create', 'Cancel']);
      return reply === null ? null : { [questions[0].question]: reply };
    });
    assert.deepEqual(await approver('Create')(request), { approved: true });
    assert.equal(question, 'Create scheduled job “Digest”?\nSchedule: Every 1 hour\nPermissions: Trust');
    let marked: unknown;
    await askUserScheduledJobApprover(async (questions) => { marked = questions[0].approval; return null; })(
      { ...request, presentation: { verb: 'Create', subject: 'Digest', facts: [{ icon: 'workspace', text: 'Research' }] } });
    assert.deepEqual(marked, { approve: 'Create', decline: 'Cancel', verb: 'Create', subject: 'Digest', facts: [{ icon: 'workspace', text: 'Research' }] },
      'the question names its choices for the card, and carries how to draw it');
    assert.deepEqual(await approver('Cancel')(request), { approved: false, reason: 'declined' });
    assert.deepEqual(await approver('make it daily')(request), { approved: false, reason: 'declined', note: 'make it daily' });
    assert.deepEqual(await approver(null)(request), { approved: false, reason: 'no_answer' });
    assert.deepEqual(await askUserScheduledJobApprover(undefined)(request), { approved: false, reason: 'unavailable' });
  });
});

describe('scheduled job tool registration', () => {
  const previous = { cloud: process.env.MICHI_CLOUD, flag: process.env.MICHI_SCHEDULED_JOBS };
  afterEach(() => {
    if (previous.cloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = previous.cloud;
    if (previous.flag === undefined) delete process.env.MICHI_SCHEDULED_JOBS; else process.env.MICHI_SCHEDULED_JOBS = previous.flag;
  });

  function callbacks() {
    return {
      onSpawnBranches: async () => [], onSaveArtifact: async () => ({}), onUpdateArtifact: async () => ({}),
      onShowImage: async () => ({}), onAskUser: async () => null,
    };
  }

  function mcpToolNames(owner?: unknown): string[] {
    const registry = new McpSlotRegistry();
    const slot = registry.create(`slot-${Math.random()}`, '/tmp', null, { ...callbacks(), ...(owner ? { owner } : {}) } as never);
    return Object.keys((buildMcpServerForSlot(slot) as any)._registeredTools);
  }

  function piTools(owner: unknown): Array<{ name: string; description: string }> {
    configureRuntimeDeps({
      historyStore: { getNode: () => null, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null } as any,
      agentConfig: { getAgentConfig: () => ({ runtime: 'pi', provider: 'x', modelByRuntime: {}, reasoningByRuntime: {} }), resolveModel: () => '', resolveReasoning: () => undefined } as any,
      dataDir: '/tmp/agent-runtime-test',
    });
    const Type: any = new Proxy({}, { get: () => () => ({}) });
    try {
      return buildPiTools({
        bridge: {} as any, cwd: '/tmp', parentChatId: 'p', workspaceId: 'ws-a', enableFollowUps: true,
        imageQuota: { usedBytes: 0, limitBytes: 1 } as any, seenPaths: new Set<string>(), Type, owner,
      } as any);
    } finally {
      __resetRuntimeDeps();
    }
  }

  const piToolNames = (owner: unknown): string[] => piTools(owner).map((tool) => tool.name);

  const preamble = () => buildPreamble({ enableFollowUps: false, cwd: '/tmp/x' });

  test('chat MCP slots get all five tools; Agent Run slots get none', () => {
    delete process.env.MICHI_CLOUD;
    delete process.env.MICHI_SCHEDULED_JOBS;
    const chat = mcpToolNames();
    for (const name of TOOL_NAMES) assert.ok(chat.includes(name), `${name} on chat slot`);
    const run = mcpToolNames(runOwner('run-1', 'attempt-1'));
    for (const name of TOOL_NAMES) assert.ok(!run.includes(name), `${name} must not be on a Run slot`);
  });

  test('Pi offers them to chat threads only', () => {
    delete process.env.MICHI_CLOUD;
    const chat = piToolNames(chatOwner('n-a'));
    for (const name of TOOL_NAMES) assert.ok(chat.includes(name), `${name} for Pi chat`);
    const run = piToolNames(runOwner('run-1', 'attempt-1'));
    for (const name of TOOL_NAMES) assert.ok(!run.includes(name), `${name} must not be offered to Pi Runs`);
  });

  test('the tools and their preamble line disappear when scheduling is off', () => {
    process.env.MICHI_SCHEDULED_JOBS = '0';
    const names = listEnabledBuiltinTools().map((tool) => tool.name as string);
    for (const name of TOOL_NAMES) assert.ok(!names.includes(name));
    assert.ok(!mcpToolNames().includes('create_scheduled_job'));
    assert.doesNotMatch(preamble(), /create_scheduled_job/);

    delete process.env.MICHI_SCHEDULED_JOBS;
    process.env.MICHI_CLOUD = '1';
    assert.ok(!listEnabledBuiltinTools().some((tool) => tool.name === 'create_scheduled_job'));

    delete process.env.MICHI_CLOUD;
    assert.match(preamble(), /create_scheduled_job/);
  });

  test('every runtime and the Scheduled window read "tomorrow" said after midnight by the same words', () => {
    delete process.env.MICHI_CLOUD;
    delete process.env.MICHI_SCHEDULED_JOBS;
    const slot = new McpSlotRegistry().create(`slot-${Math.random()}`, '/tmp', null, callbacks() as never);
    const mcp = (buildMcpServerForSlot(slot) as any)._registeredTools;
    const pi = piTools(chatOwner('n-a'));
    const described = (name: ScheduledJobToolName) => [
      mcp[name].description as string,
      pi.find((tool) => tool.name === name)!.description,
      assistantTool(name)!.description,
    ];
    assert.match(SCHEDULE_TIME_GUIDANCE, /Between 00:00 and 04:59 .*the same calendar day/);
    for (const description of described('create_scheduled_job')) assert.ok(description.includes(SCHEDULE_TIME_GUIDANCE), description);
    for (const description of described('update_scheduled_job')) assert.ok(description.includes(SCHEDULE_TIME_UPDATE_NOTE), description);
    for (const description of described('list_scheduled_jobs')) assert.match(description, /the local time now/);
  });

  test('they are never offered as Agent capabilities', () => {
    for (const name of TOOL_NAMES) assert.ok(CHAT_ONLY_BUILTIN_TOOLS.has(name));
  });

  test('create_scheduled_job leaves an omitted thread mode to the user\'s default, as validation does', () => {
    const create = listEnabledBuiltinTools().find((tool) => tool.name === 'create_scheduled_job')!;
    const fields = (create.parameters as { object: Record<string, { description?: string }> }).object;
    assert.doesNotMatch(fields.sessionMode!.description ?? '', /fresh \(default\)/);
    assert.match(fields.sessionMode!.description ?? '', /Settings › Background/);
    assert.doesNotMatch(create.description, /a new thread \(or one persistent thread\)/);
  });
});
