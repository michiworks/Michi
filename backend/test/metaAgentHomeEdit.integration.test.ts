// Must stay first: agentConfig would otherwise persist these fixtures to ~/.michi/config.json.
import './isolatedConfigDir';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime';
import { applyTurnEvent, createDurableTurn, type ChatStreamEvent, type PageBlock, type PageWriteResult } from 'michi-shared';
import type { AgentRuntime } from '../src/agents/types';
import { registerRuntime } from '../src/agents/registry';
import { updateMetaAgentSettings } from '../src/services/metaAgent/settings';
import { beginTurn, finalizeTurn } from '../src/services/dbRepository';
import { closeDb, getDb, initDb } from '../src/services/db';
import { getMaintenanceConfig } from '../src/services/pages/maintenanceRepository';
import { createMaintenanceTools } from '../src/services/pages/maintenanceTools';
import type { MaintenanceExecutionContext } from '../src/services/pages/maintenanceWriter';
import { deletePage, getPage, insertTopicPage, restorePageDeletionGroup, savePageContent } from '../src/services/pages/repository';
import { redoBatch, revertBatch } from '../src/services/pages/pageChanges';
import { getFirstRun } from '../src/services/pages/firstRun';
import { listWorkspaceHomes } from '../src/services/pages/homePages';
import { assertWithinPageBudget, PAGE_TEXT_BUDGET, pageBudgetStatus, pageRole, pageTextSize } from '../src/services/pages/pageBudget';
import { ScheduledJobEventBus } from '../src/services/scheduledJobs/events';
import { ScheduledJobsRepository, type ScheduledJobRecord, type ScheduledJobRunRecord } from '../src/services/scheduledJobs/repository';
import {
  ScheduledJobScheduler, type ScheduledJobExecutor, type ScheduledRunHandle, type ScheduledRunHooks, type ScheduledRunOutcome,
} from '../src/services/scheduledJobs/scheduler';
import { startSpacesFirstRun } from '../src/services/metaAgent/firstRun';
import { homeEditDue, HOME_EDIT_INTERVAL_MS } from '../src/services/metaAgent/homeEdit';
import { lastHomeEdit } from '../src/services/metaAgent/firstRunStore';
import { openTaskDatabase } from '../src/services/pages/taskDatabase';
import { applyWatchDatabaseSet } from '../src/services/pages/databaseWrites';
import { getDatabase } from '../src/services/pages/repository';
import { setMemorySettings } from '../src/services/memory/memoryService';
import { recordTypedText, releaseTypedText } from '../src/services/memory/typedText';
import { turnBackgroundWorkOn } from './helpers/backgroundWork';

const OWNER = 'local-user';

registerRuntime({
  id: 'pi', label: 'pi', descriptor: UNKNOWN_RUNTIME_DESCRIPTOR,
  capabilities: {
    modes: false, permissions: true, models: true, providerModels: false, reasoning: true,
    supportedReasoningLevels: ['low', 'medium', 'high'], apiKeys: false, warmSessions: false,
    saveContext: false, spawnBranches: false, nativeResume: false,
  },
  async warm() {}, async newSession() { throw new Error('not used'); }, async releaseSession() {}, async shutdown() {},
} as AgentRuntime);

let tmpDir: string;
let now: number;
let priorDataDir: string | undefined;
let jobSeq = 0;

type ToolResult = { isError?: boolean; content: Array<{ text: string }>; details?: unknown };
interface ModelRun {
  job: ScheduledJobRecord; run: ScheduledJobRunRecord; hooks: ScheduledRunHooks; runId: string;
  call<T = any>(name: string, args: Record<string, unknown>): T;
  attempt(name: string, args: Record<string, unknown>): ToolResult;
}

/** Stands in for the runtime: drives the maintenance tools with each run's server-bound context. */
class FakeModel implements ScheduledJobExecutor {
  processExitStopsExecution = true;
  started: ModelRun[] = [];
  script: (run: ModelRun) => void = () => {};

  async start(job: ScheduledJobRecord, run: ScheduledJobRunRecord, hooks: ScheduledRunHooks): Promise<ScheduledRunHandle> {
    const index = this.started.length + 1;
    const ids = { nodeId: `maintenance-node-${index}`, turnId: `maintenance-turn-${index}`, assistantId: `maintenance-assistant-${index}` };
    getDb().prepare(`INSERT INTO nodes(id,workspace_id,kind,status,minimized,created_at,maintenance_job_id) VALUES(?,?,'chat','idle',0,?,?)`)
      .run(ids.nodeId, job.workspaceId, now, job.id);
    let turn = createDurableTurn({ ...ids, workspaceId: job.workspaceId, displayUserText: job.prompt,
      userMetadata: { scheduledJobId: job.id }, selfInitiated: true, keepUserMessage: true, startedAt: now });
    beginTurn(turn);
    const base = hooks.maintenanceContext!;
    const context = { ...base, execution: { ...ids, runId: run.id } } as MaintenanceExecutionContext;
    const attempt = (name: string, args: Record<string, unknown>) =>
      createMaintenanceTools(context, { now: () => now }).find((tool) => tool.name === name)!.execute(args) as ToolResult;
    const modelRun: ModelRun = { job, run, hooks, runId: base?.planId, attempt,
      call: (name, args) => { const result = attempt(name, args); assert.notEqual(result.isError, true, result.content[0]?.text); return result.details as any; } };
    this.started.push(modelRun);
    const done = (async (): Promise<ScheduledRunOutcome> => {
      await flush();
      this.script(modelRun);
      turn = applyTurnEvent(turn, { event: 'chunk', data: { seq: 1, text: 'Done.' } } as ChatStreamEvent);
      finalizeTurn(applyTurnEvent(turn, { event: 'done', data: { seq: 2, stopReason: 'end_turn' } } as ChatStreamEvent));
      return { status: 'succeeded', summary: 'done', error: null };
    })();
    return { nodeId: ids.nodeId, treeId: null, turnId: ids.turnId, done, cancel: () => {} };
  }
}

function flush(): Promise<void> { return new Promise((resolve) => setImmediate(resolve)); }
async function until(predicate: () => boolean, label: string, sched: ScheduledJobScheduler): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    if (predicate()) return;
    await flush();
    if (i % 10 === 9 && idle(sched)) await sched.tick();
  }
  assert.fail(`${label} did not become true`);
}
const idle = (sched: ScheduledJobScheduler) => new ScheduledJobsRepository().listMaintenanceExecutions().every((job) => sched.getJob(job.id).activeRunId === null);
const homeOf = (workspaceId: string) => listWorkspaceHomes(OWNER).find((home) => home.workspaceId === workspaceId)!.homePageId!;

function conversation(workspaceId: string, title: string, at: number): void {
  const n = `${title.replace(/\W/g, '')}-${at}`;
  getDb().prepare("INSERT INTO nodes(id,workspace_id,kind,status,title,created_at) VALUES(?,?,'chat','idle',?,?)").run(`node-${n}`, workspaceId, title, at);
  let turn = createDurableTurn({ turnId: `turn-${n}`, assistantId: `assistant-${n}`, nodeId: `node-${n}`, workspaceId, displayUserText: title, startedAt: at });
  beginTurn(turn);
  turn = applyTurnEvent(turn, { event: 'chunk', data: { seq: 1, text: `Reply on ${title}` } } as ChatStreamEvent);
  finalizeTurn(applyTurnEvent(turn, { event: 'done', data: { seq: 2, stopReason: 'end_turn' } } as ChatStreamEvent));
}

function scheduler(model: FakeModel): ScheduledJobScheduler {
  const created = new ScheduledJobScheduler({ repository: new ScheduledJobsRepository(), executor: model,
    events: new ScheduledJobEventBus(), workspaceExists: () => true, runtimeExists: (id) => id === 'pi',
    clock: () => now, instanceId: 'home-edit-test', createId: () => `job-${++jobSeq}`, pollIntervalMs: 600_000, maxConcurrentRuns: 1, cancelGraceMs: 5 });
  created.start();
  return created;
}

const SOURCE = [{ nodeId: 'node-old', turnId: 'turn-old', assistantId: 'assistant-old' }];
const agentBlock = (id: string, text: string, extra: Record<string, unknown> = {}): PageBlock =>
  ({ id, type: 'markdown', text, rev: 2, sources: SOURCE, ...extra }) as PageBlock;

/** A home that grew into a log: a status, a long design record, a commit table and a person's note. */
function grownHome(pageId: string): void {
  const blocks = [
    { id: 'b-status', type: 'callout', text: 'Release blocked on the remote install.', rev: 2, sources: SOURCE },
    agentBlock('b-design', `Design notes. ${'The cache keeps every revision and the reader rebuilds it on start. '.repeat(27)}`),
    agentBlock('b-design-2', `Reader recovery. ${'A reader that crashes restarts from the last revision it saved. '.repeat(28)}`),
    agentBlock('b-commits', `Commit table. ${'a1b2c3d fixes the reader; tests pass. '.repeat(40)}`),
    { id: 'b-mine', type: 'markdown', text: 'My own note.', rev: 2, edit: { at: 1 } },
  ];
  getDb().prepare('UPDATE pages SET blocks=?, revision=revision+12 WHERE id=?').run(JSON.stringify(blocks), pageId);
}

beforeEach(() => {
  priorDataDir = process.env.MICHI_DATA_DIR;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-home-edit-'));
  process.env.MICHI_DATA_DIR = tmpDir;
  closeDb();
  initDb();
  turnBackgroundWorkOn();
  now = Date.parse('2026-11-24T09:00:00Z');
  mock.method(Date, 'now', () => now);
  jobSeq = 0;
  updateMetaAgentSettings({ runtimeId: 'pi' });
  setMemorySettings(OWNER, { mode: 'off' });
  getDb().prepare('INSERT INTO workspaces(id,name,created_at,updated_at) VALUES(?,?,?,?)').run('ws-a', 'Workspace A', 1, 1);
  conversation('ws-a', 'Release', now - 3_600_000);
});

afterEach(() => {
  mock.restoreAll();
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  if (priorDataDir === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = priorDataDir;
});

/** Answers the first home and the Spaces Home summary that closes it; false for any other run. */
function homeSetup(run: ModelRun): boolean {
  if (/First-time/.test(run.job.prompt)) {
    const pageId = homeOf('ws-a');
    run.call('maintenance_read_page', { sourceTurnId: run.runId, pageId });
    run.call('maintenance_write_page', { sourceTurnId: run.runId, pageId, ops: [{ op: 'insert', block: { type: 'callout', text: 'A ships' }, after: null }] });
    return true;
  }
  if (/Spaces Home summary/.test(run.job.prompt)) {
    run.call('maintenance_no_change', { sourceTurnId: run.runId, resourceKind: 'page', resourceId: listSpacesHome(), reason: 'Nothing to summarise' });
    return true;
  }
  return false;
}
const listSpacesHome = () => (getDb().prepare("SELECT id FROM pages WHERE role='spaces-home'").get() as { id: string }).id;

/** Writes the first home and lets its closing summary run, so later runs are the editor pass or incremental batches. */
async function firstHome(sched: ScheduledJobScheduler): Promise<string> {
  startSpacesFirstRun(sched, OWNER, now);
  await until(() => getFirstRun('ws-a', OWNER)?.state === 'done' && idle(sched), 'the first home', sched);
  now += 61_000; await sched.tick();
  await until(() => idle(sched), 'the closing summary', sched);
  return homeOf('ws-a');
}

test('a maintenance write may not grow a page past its budget, and the editor pass must fit it', () => {
  const small = [agentBlock('x', 'short')];
  const big = [agentBlock('x', 'y'.repeat(PAGE_TEXT_BUDGET.page + 10))];
  const bigger = [agentBlock('x', 'y'.repeat(PAGE_TEXT_BUDGET.page + 50))];
  assert.equal(pageTextSize([agentBlock('x', 'a b\nc')]), 3, 'whitespace does not count');
  assert.equal(assertWithinPageBudget('pg-none', small, big.slice(0, 0)).over, false);
  assert.throws(() => assertWithinPageBudget('pg-none', small, big), /over its budget of 20000 \(it is 5 now, so a write may not make it longer\)/);
  // A page already over its budget still takes a write that does not lengthen it.
  assert.equal(assertWithinPageBudget('pg-none', bigger, big).over, true);
  assert.throws(() => assertWithinPageBudget('pg-none', bigger, big, true), /over its budget of 20000\. Shorten/);
});

test('the editor pass moves detail onto a topic page, previews its plan and leaves a home within budget', async () => {
  const model = new FakeModel();
  const sched = scheduler(model);
  let preview: any;
  let passes = 0;
  model.script = (run) => {
    if (homeSetup(run)) return;
    passes += 1;
    assert.match(run.job.prompt, /Editor pass for the home page of the workspace "Workspace A"/);
    assert.match(run.job.prompt, /Its budget is 3000 characters/);
    const pageId = homeOf('ws-a');
    const read = run.call('maintenance_read_page', { sourceTurnId: run.runId, pageId });
    assert.deepEqual(read.topicPages, []);
    assert.equal(read.textBudget.over, true);
    assert.match(run.attempt('maintenance_move_blocks', { sourceTurnId: run.runId, pageId, blockIds: ['b-mine'], toTitle: 'Notes' }).content[0]!.text, /added by a person/);
    const moved = run.call('maintenance_move_blocks', { sourceTurnId: run.runId, pageId, blockIds: ['b-design', 'b-design-2', 'b-commits'], toTitle: 'Reader design' });
    assert.equal(moved.topicPage.created, true);
    assert.equal(moved.home.over, false);
    // Planned writes are previewed without being made; one that is still too long is refused at the write.
    const before = getPage(pageId, OWNER).revision;
    const ops = [{ op: 'update', id: 'b-status', expectRev: 2, block: { type: 'callout', text: 'Waiting on the remote install.' } },
      { op: 'insert', block: { type: 'markdown', text: `- Reader rebuild in review · [Reader design](michi://page/${moved.topicPage.pageId})` }, after: 'b-status' }];
    preview = run.call('maintenance_preview_page', { sourceTurnId: run.runId, pageId, ops });
    assert.equal(getPage(pageId, OWNER).revision, before);
    assert.equal(preview.planned, true);
    assert.equal(preview.fits, true);
    assert.match(preview.outline[0], /^1\. callout .*Waiting on the remote install\./);
    assert.match(run.attempt('maintenance_write_page', { sourceTurnId: run.runId, pageId,
      ops: [{ op: 'insert', block: { type: 'markdown', text: 'z'.repeat(1_600) }, after: null },
        { op: 'insert', block: { type: 'markdown', text: 'y'.repeat(1_600) }, after: null }] }).content[0]!.text, /over its budget of 3000\. Shorten/);
    // The tasks the lanes stand on: a duplicate is merged and a stale one closed, by row updates only.
    const listed = run.call('maintenance_list_tasks', { sourceTurnId: run.runId, statuses: ['waiting', 'doing'] });
    assert.deepEqual(listed.tasks.map((task: { task: string }) => task.task).sort(), ['Old idea', 'Ship release', 'Ship the release']);
    const named = (name: string) => listed.tasks.find((task: { task: string }) => task.task === name);
    assert.match(run.attempt('maintenance_write_database', { sourceTurnId: run.runId, databaseId: listed.databaseId,
      ops: [{ op: 'row.add', values: { task: 'New goal' } }] }).content[0]!.text, /only updates tasks/);
    run.call('maintenance_write_database', { sourceTurnId: run.runId, databaseId: listed.databaseId, ops: [
      { op: 'row.update', id: named('Ship release').id, expectRev: named('Ship release').rev, values: { status: 'done', next: 'Merged into: Ship the release' } },
      { op: 'row.update', id: named('Old idea').id, expectRev: named('Old idea').rev, values: { status: 'done', next: 'Superseded by the reader design' } },
    ] });
    const board = [
      { op: 'insert', after: 'b-status', block: { type: 'lanes', lanes: [
        { title: 'You decide', who: 'user', tone: 'warn', items: [{ text: 'Pick the launch date', tag: 'Reader design', pageId: moved.topicPage.pageId }] },
        { title: 'Agent working', who: 'agent', items: [] },
      ] } },
      { op: 'insert', after: 'b-status', block: { type: 'topic-map', topics: [
        { title: 'Reader design', state: 'Waiting on you', tone: 'warn', open: 1, activity: ['2026-11-24'], pageId: moved.topicPage.pageId },
      ] } },
    ];
    // A tile opens a page of this workspace only.
    assert.match(run.attempt('maintenance_preview_page', { sourceTurnId: run.runId, pageId, ops: [{ op: 'insert', after: null,
      block: { type: 'topic-map', topics: [{ title: 'Elsewhere', state: 'x', pageId: listSpacesHome() }] } }] }).content[0]!.text, /must open pages of the page workspace/);
    const planned = run.call('maintenance_preview_page', { sourceTurnId: run.runId, pageId, ops: [...ops, ...board] });
    assert.ok(planned.outline.some((line: string) => /^\d+\. lanes .*You decide \(1\)/.test(line)), planned.outline.join('\n'));
    run.call<PageWriteResult>('maintenance_write_page', { sourceTurnId: run.runId, pageId, ops: [...ops, ...board] });
  };
  let taskDb = '';
  try {
    const home = await firstHome(sched);
    taskDb = openTaskDatabase({ workspaceId: 'ws-a', ownerUserId: OWNER, now }).database.id;
    // Tasks earlier maintenance wrote, so their statuses are an agent's.
    applyWatchDatabaseSet({ databaseId: taskDb, workspaceId: 'ws-a', ownerUserId: OWNER, jobId: getMaintenanceConfig('ws-a', OWNER)!.jobId,
      expectedRevision: getDatabase(taskDb, OWNER).revision, authorize: () => {}, now,
      execution: { nodeId: 'maintenance-node-1', turnId: 'maintenance-turn-1', assistantId: 'maintenance-assistant-1', runId: 'run-earlier' }, ops: [
        { op: 'row.add', values: { task: 'Ship the release', status: 'waiting' } },
        { op: 'row.add', values: { task: 'Ship release', status: 'waiting' } },
        { op: 'row.add', values: { task: 'Old idea', status: 'doing' } },
      ] });
    assert.equal(homeEditDue('ws-a', OWNER, now), null, 'a short home that took few writes needs no pass');
    grownHome(home);
    now += 61_000;
    assert.ok(homeEditDue('ws-a', OWNER, now), 'a home over its budget is due');
    await sched.tick();
    await until(() => passes === 1 && idle(sched), 'the editor pass', sched);

    const page = getPage(home, OWNER);
    assert.deepEqual(page.blocks.map((block) => block.type), ['callout', 'topic-map', 'lanes', 'markdown', 'markdown']);
    assert.equal(page.blocks.at(-1)!.id, 'b-mine');
    const tasks = getDatabase(taskDb, OWNER).rows.map((row) => [row.values.task, row.values.status]);
    assert.deepEqual(tasks.sort(), [['Old idea', 'done'], ['Ship release', 'done'], ['Ship the release', 'waiting']]);
    const topic = getDb().prepare("SELECT id,title,parent_id,blocks FROM pages WHERE title='Reader design'").get() as { id: string; title: string; parent_id: string | null; blocks: string };
    assert.equal(topic.parent_id, null, 'a topic page is a top-level page, so the workspace home lists it');
    const moved = JSON.parse(topic.blocks) as PageBlock[];
    assert.deepEqual(moved.map((block) => block.id), ['b-design', 'b-design-2', 'b-commits']);
    assert.deepEqual(moved[0]!.sources, SOURCE, 'a moved block keeps its sources');
    // The removals are in the home's change history, so a person can undo them.
    const deletions = getDb().prepare("SELECT COUNT(*) AS n FROM page_changes WHERE page_id=? AND op='delete'").get(home) as { n: number };
    assert.equal(deletions.n, 3);
    const ended = lastHomeEdit('ws-a', OWNER)!;
    assert.equal(ended.state, 'written');
    assert.equal(ended.fingerprint, String(page.revision));
    assert.equal(sched.listRuns(getMaintenanceConfig('ws-a', OWNER)!.jobId)[0]!.summary, 'Tidied the workspace home');
    // Nothing changed on the home since the pass; the detail it moved now waits on the topic page, which upkeep made.
    assert.equal(homeEditDue('ws-a', OWNER, now, true)?.pageId, topic.id);
    assert.ok(preview.topicPages.length === 1);

    // A person undoes the pass's last home write in Page history and adds a line where the moved blocks went back:
    // neither Undo can put them back on the home, so they stay on the topic page.
    const batchOf = (pageId: string) => (getDb().prepare('SELECT batch_id FROM page_changes WHERE page_id=? ORDER BY seq DESC LIMIT 1').get(pageId) as { batch_id: string }).batch_id;
    assert.deepEqual(revertBatch(batchOf(home), OWNER, 'ws-a', now).conflicts, []);
    const restored = getPage(home, OWNER);
    savePageContent(home, OWNER, { ...restored, blocks: [restored.blocks[0]!, { id: 'b-typed', type: 'markdown', text: 'Typed.', rev: restored.revision + 1 } as PageBlock,
      ...restored.blocks.slice(1)], revision: restored.revision + 1 }, { source: { kind: 'user' }, now, expectedRevision: restored.revision });
    assert.notDeepEqual(revertBatch(batchOf(topic.id), OWNER, 'ws-a', now).conflicts, []);
    assert.deepEqual(getPage(topic.id, OWNER).blocks.map((block) => block.id), ['b-design', 'b-design-2', 'b-commits']);
    assert.deepEqual(getPage(home, OWNER).blocks.map((block) => block.id), ['b-status', 'b-typed', 'b-mine']);
    const typed = getPage(home, OWNER);
    savePageContent(home, OWNER, { ...typed, blocks: typed.blocks.filter((block) => block.id !== 'b-typed'), revision: typed.revision + 1 },
      { source: { kind: 'user' }, now, expectedRevision: typed.revision });

    // Page history's Undo of the move: the moved blocks are back on the home and off the topic page,
    // and the person puts the emptied topic page in the Trash.
    const move = batchOf(topic.id);
    assert.deepEqual(revertBatch(move, OWNER, 'ws-a', now).conflicts, []);
    assert.deepEqual(getPage(home, OWNER).blocks.map((block) => block.id), ['b-status', 'b-design', 'b-design-2', 'b-commits', 'b-mine']);
    assert.deepEqual(getPage(topic.id, OWNER).blocks.map((block) => block.id), []);
    deletePage(topic.id, OWNER, { now });

    // With the topic page in the Trash, Page history's Redo of the move leaves the blocks on the home, and once the
    // move is redone and the page trashed again, its Undo puts them back on the home. What stays on the trashed page
    // is a conflict and still applied, so a second Undo says so rather than answering as if it undid something.
    const homeIds = () => getPage(home, OWNER).blocks.map((block) => block.id);
    assert.notDeepEqual(redoBatch(move, OWNER, 'ws-a', now).conflicts, []);
    assert.deepEqual(homeIds(), ['b-status', 'b-design', 'b-design-2', 'b-commits', 'b-mine']);
    restorePageDeletionGroup((getDb().prepare('SELECT deletion_group_id AS id FROM pages WHERE id=?').get(topic.id) as { id: string }).id, OWNER, { now });
    assert.deepEqual(redoBatch(move, OWNER, 'ws-a', now).conflicts, []);
    deletePage(topic.id, OWNER, { now });
    const onTopic = () => (getDb().prepare('SELECT id,application_state AS state FROM page_changes WHERE batch_id=? AND page_id=? ORDER BY id')
      .all(move, topic.id) as Array<{ id: string; state: string }>);
    const changeIds = (conflicts: Array<{ changeId: string }>) => conflicts.map((item) => item.changeId).sort();
    assert.deepEqual(changeIds(revertBatch(move, OWNER, 'ws-a', now).conflicts), onTopic().map((change) => change.id));
    assert.deepEqual(homeIds(), ['b-status', 'b-design', 'b-design-2', 'b-commits', 'b-mine']);
    const again = revertBatch(move, OWNER, 'ws-a', now);
    assert.deepEqual(again.reverted, []);
    assert.deepEqual(changeIds(again.conflicts), onTopic().map((change) => change.id));
    assert.deepEqual(onTopic().map((change) => change.state), ['applied', 'applied', 'applied']);
  } finally {
    await sched.stop();
  }
});

test('the automatic pass waits most of a day, a person\'s Update skips only the wait, and other runs cannot use its tools', async () => {
  const model = new FakeModel();
  const sched = scheduler(model);
  const kinds: string[] = [];
  let summaries = 0;
  model.script = (run) => {
    if (/Spaces Home summary/.test(run.job.prompt) && getFirstRun('ws-a', OWNER)?.state === 'done' && summaries++ > 0) kinds.push('summary');
    if (homeSetup(run)) return;
    const pageId = homeOf('ws-a');
    if (/Editor pass/.test(run.job.prompt)) {
      kinds.push('edit');
      run.call('maintenance_no_change', { sourceTurnId: run.runId, resourceKind: 'page', resourceId: pageId, reason: 'Reads well' });
      return;
    }
    kinds.push('batch');
    for (const { sourceTurnId } of run.hooks.maintenanceContext?.sources ?? []) {
      assert.match(run.attempt('maintenance_move_blocks', { sourceTurnId, pageId, blockIds: ['b-status'], toTitle: 'X' }).content[0]!.text, /only available while Pages upkeep tidies/);
      const parts = run.call<{ parts: Array<{ partId: string; partHash: string }> }>('maintenance_read_source', { sourceTurnId }).parts;
      run.call('maintenance_read_source', { sourceTurnId, acknowledgeParts: parts.map(({ partId, partHash }) => ({ partId, partHash })) });
      run.call('maintenance_list_resources', { sourceTurnId });
      run.call('maintenance_route_source', { sourceTurnId, candidates: [], reason: 'Nothing to record' });
    }
  };
  try {
    const home = await firstHome(sched);
    grownHome(home);
    const jobId = getMaintenanceConfig('ws-a', OWNER)!.jobId;
    now += 61_000; await sched.tick();
    await until(() => kinds.length === 1 && idle(sched), 'the first pass', sched);
    assert.deepEqual(kinds, ['edit']);

    // The page changes again, still over budget: the automatic path waits, a person's Update runs the pass and then the batch.
    getDb().prepare('UPDATE pages SET revision=revision+1 WHERE id=?').run(home);
    conversation('ws-a', 'Hotfix', now);
    assert.equal(homeEditDue('ws-a', OWNER, now + 3_600_000), null);
    assert.ok(homeEditDue('ws-a', OWNER, now + HOME_EDIT_INTERVAL_MS));
    // The pass changed the home, so the Spaces Home summary is due too: each run that takes the Update asks for the
    // next. The person is typing, so the automatic path would not start the batch; only the Update's asks do.
    recordTypedText('node-typing', 'turn-typing', 'Still typing');
    try {
      assert.ok('run' in sched.startNow(jobId));
      await until(() => kinds.length === 4 && idle(sched), 'the pass, the summary and the batch after them', sched);
    } finally {
      releaseTypedText('node-typing', 'turn-typing');
    }
    assert.deepEqual(kinds, ['edit', 'edit', 'summary', 'batch']);
  } finally {
    await sched.stop();
  }
});

/** A top-level page with these blocks, made by Pages upkeep (`maintenance`) or by a chat at the person's request. */
function topicPage(title: string, madeBy: 'maintenance' | 'chat', blocks: PageBlock[]): string {
  const source = madeBy === 'maintenance'
    ? { kind: 'maintenance' as const, ...SOURCE[0]!, jobId: 'job-earlier', runId: 'run-earlier', evidence: [] }
    : { kind: 'chat' as const, ...SOURCE[0]! };
  const page = insertTopicPage({ ownerUserId: OWNER, workspaceId: 'ws-a', title, source, now });
  getDb().prepare('UPDATE pages SET blocks=?, revision=revision+3 WHERE id=?').run(JSON.stringify(blocks), page.id);
  return page.id;
}

test('a topic page upkeep made is held to the home\'s budget and gets its own editor pass; a page a chat made keeps the wider budget', async () => {
  const model = new FakeModel();
  const sched = scheduler(model);
  let passes = 0;
  let topic = '';
  let release = '';
  model.script = (run) => {
    if (homeSetup(run)) return;
    passes += 1;
    assert.match(run.job.prompt, /Editor pass for the topic page "Reader design" of the workspace "Workspace A"/);
    assert.match(run.job.prompt, /Its budget is 3000 characters/);
    assert.match(run.job.prompt, /not the story of how it got there/);
    const read = run.call('maintenance_read_page', { sourceTurnId: run.runId, pageId: topic });
    assert.equal(read.textBudget.budget, PAGE_TEXT_BUDGET.topicPage);
    const others = read.topicPages.map((page: { title: string }) => page.title).sort();
    assert.deepEqual(others, ['Release', 'Wake design'], 'the page it edits is not among the pages blocks can move to');
    assert.match(run.attempt('maintenance_move_blocks', { sourceTurnId: run.runId, pageId: topic, blockIds: ['b-mine'], toPageId: release }).content[0]!.text, /added by a person; leave it on this page/);
    assert.match(run.attempt('maintenance_move_blocks', { sourceTurnId: run.runId, pageId: topic, blockIds: ['b-other'], toPageId: topic }).content[0]!.text, /not another of this workspace's topic pages/);
    assert.match(run.attempt('maintenance_move_blocks', { sourceTurnId: run.runId, pageId: topic, blockIds: ['b-other'], toTitle: 'Release notes' }).content[0]!.text, /moves blocks only onto an existing topic page/);
    assert.match(run.attempt('maintenance_move_blocks', { sourceTurnId: run.runId, pageId: homeOf('ws-a'), blockIds: ['b-other'], toPageId: release }).content[0]!.text, /only from the page this pass edits/);
    const moved = run.call('maintenance_move_blocks', { sourceTurnId: run.runId, pageId: topic, blockIds: ['b-other'], toPageId: release });
    assert.equal(moved.topicPage.title, 'Release');
    assert.equal(moved.page.over, true, 'the log is still on the page');
    // The page it would leave: where the subject stands now, the log deleted.
    const ops = [
      { op: 'update', id: 'b-status', expectRev: 2, block: { type: 'callout', text: 'Reader rebuild on local dev.' } },
      { op: 'delete', id: 'b-log', expectRev: 2 },
      { op: 'delete', id: 'b-log-2', expectRev: 2 },
    ];
    const preview = run.call('maintenance_preview_page', { sourceTurnId: run.runId, pageId: topic, ops });
    assert.equal(preview.planned, true);
    assert.equal(preview.fits, true);
    assert.equal(preview.budget, PAGE_TEXT_BUDGET.topicPage);
    run.call<PageWriteResult>('maintenance_write_page', { sourceTurnId: run.runId, pageId: topic, ops });
  };
  try {
    const home = await firstHome(sched);
    topic = topicPage('Reader design', 'maintenance', [
      { id: 'b-status', type: 'callout', text: 'Reader rebuild in review.', rev: 2, sources: SOURCE } as PageBlock,
      agentBlock('b-log', `How it went. ${'You asked for a rebuild; the agent committed a1b2c3d and 84 tests passed. '.repeat(26)}`),
      agentBlock('b-log-2', `Then. ${'You asked again; the agent pushed e4f5a6b to dev, not installed yet. '.repeat(26)}`),
      agentBlock('b-other', 'The release waits on the remote install.'),
      { id: 'b-mine', type: 'markdown', text: 'My own note.', rev: 2, edit: { at: 1 } } as PageBlock,
    ]);
    release = topicPage('Release', 'maintenance', [agentBlock('b-release', 'Release 1.4 ships Friday.')]);
    const chatMade = topicPage('Wake design', 'chat', [agentBlock('b-wake', `Wake design. ${'Every wake names the turn it resumes. '.repeat(50)}`),
      agentBlock('b-wake-2', `Wake recovery. ${'A wake lost to a restart is found again on boot. '.repeat(40)}`)]);

    assert.equal(pageRole(topic), 'topic-page');
    assert.equal(pageRole(chatMade), null);
    assert.equal(pageRole(home), 'workspace-home');
    const chatStatus = pageBudgetStatus(chatMade, getPage(chatMade, OWNER).blocks);
    assert.equal(chatStatus.budget, PAGE_TEXT_BUDGET.page, 'upkeep never cuts what a chat wrote to fit');
    assert.ok(chatStatus.size > PAGE_TEXT_BUDGET.topicPage);
    assert.equal(pageBudgetStatus(topic, getPage(topic, OWNER).blocks).over, true);
    // An incremental write may not grow an upkeep topic page past the topic budget.
    assert.throws(() => assertWithinPageBudget(topic, [agentBlock('x', 'short')], getPage(topic, OWNER).blocks), /over its budget of 3000/);

    now += 61_000;
    const due = homeEditDue('ws-a', OWNER, now);
    assert.equal(due?.pageId, topic, 'the home is short, so the topic page furthest over budget is due; the chat page never is');
    assert.equal(due?.topic, true);
    await sched.tick();
    await until(() => passes === 1 && idle(sched), 'the topic page pass', sched);

    const page = getPage(topic, OWNER);
    assert.deepEqual(page.blocks.map((block) => block.id), ['b-status', 'b-mine']);
    assert.ok(pageTextSize(page.blocks) <= PAGE_TEXT_BUDGET.topicPage);
    assert.deepEqual(page.blocks[0]!.sources?.[0], SOURCE[0], 'an update keeps the conversations the block cites');
    assert.deepEqual(getPage(release, OWNER).blocks.map((block) => block.id), ['b-release', 'b-other']);
    assert.equal(sched.listRuns(getMaintenanceConfig('ws-a', OWNER)!.jobId)[0]!.summary, 'Tidied the topic page “Reader design”');
    assert.equal(lastHomeEdit('ws-a', OWNER, topic)!.fingerprint, String(page.revision));
    assert.equal(lastHomeEdit('ws-a', OWNER, home), null, 'a topic page pass does not count as the home\'s');
    assert.equal(homeEditDue('ws-a', OWNER, now, true), null, 'nothing changed since the pass, and the chat page is never due');
  } finally {
    await sched.stop();
  }
});
