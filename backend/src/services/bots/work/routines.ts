import { randomUUID } from 'node:crypto';
import {
  nodePermissionForTier, SCHEDULED_JOB_LIMITS, storedFinalAnswerText, TURN_ERROR_CODES, WORK_LIMITS, type BotPermissionTier, type BotRuntimeProfile, type BotScope,
  type BotRoutine, type CreateRoutine, type DecisionDto, type RoutineReport, type RoutineRun,
  type ScheduledJobRunTrigger, type ScheduledJobSchedule,
} from 'michi-shared';
import { getDb, runAfterCommit, runInTransaction } from '../../db';
import { ownerMatchParams, ownerMatchSql } from '../../agentOwner';
import { BotError } from '../contract';
import { botEvents } from '../events';
import { log } from '../../logger';
import { classifyTurnFailure } from '../../turnFailure';
import { metaAgentGuardFailureOf } from '../../metaAgent/guardStatus';
import { computeNextRun } from '../../scheduledJobs/schedule';
import { ScheduledJobsRepository, type JobUpdate, type ScheduledJobRecord, type ScheduledJobRunRecord } from '../../scheduledJobs/repository';
import { ScheduledJobConflictError, type ScheduledJobScheduler, type ScheduledRunOutcome } from '../../scheduledJobs/scheduler';
import { JobValidationError } from '../../scheduledJobs/validation';
import type { ScheduledRunPolicy } from '../../scheduledJobs/runPolicy';
import { getAssistantMessage } from '../../repository/messages';
import type { DecisionService, WorkTaskService } from './contract';

export const ROUTINE_RETRY_MS = 3 * 60_000;
/** How long a routine may go without a run that works, on a failure that clears by itself, before it asks. */
export const ROUTINE_QUIET_MS = 24 * 3600_000;
/** The turn a routine's words are in, once they are in its Bot's conversation. */
export const SAID_BY_ROUTINE = 'work-said-';
/** A row shows one line of it. */
const SAID_LINE = 160;
export interface RoutineNews { owner: string; mainNodeId: string; turnId: string; text: string; from: { nodeId: string; turnId: string } }
interface BotRow {
  id: string; scope: string; default_workspace_id: string | null;
  runtime_profile: string; permission_tier: BotPermissionTier;
}
interface State {
  job_id: string; retry_of: string | null; resume_at: number | null; cause_ref: string | null;
  question: string | null; detail: string | null; task_id: string | null; decision_id: string | null; catchup: number;
}
/** `passing`: it clears without a change to the routine (a sign-in, a limit, the network). */
interface Cause { ref: string; question: string; detail: string; passing: boolean }
type Scheduler = Pick<ScheduledJobScheduler, 'validateCreate' | 'createJob' | 'validateUpdate' | 'updateJob' | 'runNow' | 'tick'>;
/** What its Bot can change of a routine. Where and as what it runs follow the Bot. */
export type RoutineFields = Pick<ScheduledJobRecord, 'name' | 'schedule' | 'prompt' | 'enabled'>;
type WorkServices = { tasks: WorkTaskService; decisions: DecisionService };

/** Codes are authoritative. Text-only adapters fall back to the same classifier as ordinary jobs. */
export function routineFailureCause(job: ScheduledJobRecord, error: string | null, report?: RoutineReport, code?: string): Cause {
  const provider = report?.source || job.providerId || job.runtimeId || 'default';
  const knownCode = code || report?.code || (Object.values(TURN_ERROR_CODES).some(value => value === error) ? error : undefined);
  const kind = knownCode === TURN_ERROR_CODES.providerLimited ? 'limited'
    : knownCode === TURN_ERROR_CODES.providerOverloaded ? 'throttled'
      : knownCode === TURN_ERROR_CODES.providerForbidden || knownCode === 'credentials' || knownCode === 'auth' || knownCode === 'authentication_failed' ? 'credentials'
        : knownCode && ['connection', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN'].includes(knownCode) ? 'connection'
          : knownCode ? 'other' : classifyTurnFailure(error);
  const guard = metaAgentGuardFailureOf(error);
  const passing = !guard && ['auth', 'credentials', 'limited', 'throttled', 'connection', 'transient'].includes(kind);
  const identity = guard ? ['guard', guard.runtimeId, [...guard.unexpectedTools].sort()]
    : kind === 'auth' ? ['auth']
      : passing ? [kind, provider]
        : ['job', job.id, knownCode || 'unreadable'];
  const question = kind === 'credentials' || kind === 'auth' ? `Sign in to ${kind === 'auth' ? 'this computer' : provider} again?`
    : kind === 'limited' ? `Check the usage limit for ${provider}?`
      : kind === 'throttled' || kind === 'connection' || kind === 'transient' ? `Try ${provider} again when it is available?`
        : guard ? 'Check the agent’s tool permissions?' : 'Check what stopped this routine?';
  return { ref: `routine:${JSON.stringify(identity)}`, passing, question: question.slice(0, 200), detail: (error || report?.reason || 'Could not read the source.').slice(0, 1000) };
}

function clip(value: string, limit: number): string {
  const points = [...value];
  return points.length <= limit ? value : `${points.slice(0, limit - 1).join('')}…`;
}

/** A one-time moment as a tool gives it, an ISO date-time, becomes the milliseconds the job validators take. */
const jobSchedule = (schedule: CreateRoutine['schedule'] | ScheduledJobSchedule) =>
  (schedule.kind === 'at' && typeof schedule.at === 'string' ? { kind: 'at', at: Date.parse(schedule.at) } : schedule) as ScheduledJobSchedule;

export function scheduleWords(schedule: ScheduledJobSchedule): string {
  if (schedule.kind === 'at') return `Once on ${new Date(schedule.at).toISOString()}`;
  if (schedule.kind === 'every') {
    const unit = schedule.everySeconds % 86400 === 0 ? ['day', 86400] as const
      : schedule.everySeconds % 3600 === 0 ? ['hour', 3600] as const
        : schedule.everySeconds % 60 === 0 ? ['minute', 60] as const : ['second', 1] as const;
    const n = schedule.everySeconds / unit[1];
    return n === 1 ? `Every ${unit[0]}` : `Every ${n} ${unit[0]}s`;
  }
  const [minute, hour, day, month, weekday] = schedule.expression.split(' ');
  const zone = schedule.timezone ? ` (${schedule.timezone})` : '';
  if (/^\d+$/.test(minute) && /^\d+$/.test(hour) && day === '*' && month === '*') {
    const time = `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`;
    if (weekday === '*') return `Daily at ${time}${zone}`;
    if (weekday === '1-5') return `Weekdays at ${time}${zone}`;
    if (/^[0-6](,[0-6])*$/.test(weekday)) return `${weekday.split(',').map(d => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][Number(d)]).join(', ')} at ${time}${zone}`;
  }
  return `Minutes ${minute}, hours ${hour}, days ${day}, months ${month}, weekdays ${weekday}${zone}`;
}

/** D7: each failed occurrence owns one durable retry. Then a passing cause waits for its next time, up to a day; any other waits on one question. */
export class BotRoutineService implements ScheduledRunPolicy {
  private readonly repo = new ScheduledJobsRepository();
  private scheduler?: Scheduler;
  private work?: WorkServices;
  private unlisten?: () => void;
  private reconciling: Promise<void> | null = null;
  private post?: (news: RoutineNews) => Promise<void>;
  private readonly posting = new Set<string>();
  constructor(private readonly clock: () => number = Date.now) {}

  attachScheduler(scheduler: Scheduler): void { this.scheduler = scheduler; }
  /** Puts what a run said into its Bot's conversation; the same turn id twice says it once. */
  postNewsWith(post: (news: RoutineNews) => Promise<void>): void { this.post = post; }

  /** Integration seam: call once with lane S's real singletons. */
  registerWorkServices(services: WorkServices): () => void {
    this.unlisten?.();
    this.work = services;
    const unsubscribe = services.decisions.onAnswer((owner, decision) => this.answer(owner, decision));
    this.unlisten = unsubscribe;
    return () => { unsubscribe(); if (this.work === services) this.work = undefined; };
  }

  private bot(owner: string, id: string): BotRow {
    const bot = getDb().prepare('SELECT * FROM bots WHERE id=? AND owner_user_id=? AND archived_at IS NULL')
      .get(id, owner) as BotRow | undefined;
    if (!bot) throw new BotError('not_found', 'Bot not found');
    return bot;
  }
  private job(owner: string, botId: string, id: string): ScheduledJobRecord {
    this.bot(owner, botId);
    const job = this.repo.getJob(id)?.record;
    if (!job || job.botId !== botId || job.ownerUserId !== owner) throw new BotError('not_found', 'Routine not found');
    this.workspace(owner, job.workspaceId);
    return job;
  }
  private workspace(owner: string, id: string): void {
    if (!getDb().prepare(`SELECT 1 FROM workspaces w WHERE w.id=? AND ${ownerMatchSql()}
      AND w.deleted_at IS NULL AND w.purged_at IS NULL AND w.archived_at IS NULL`).get(id, ...ownerMatchParams(owner))) {
      throw new BotError('not_found', 'Workspace not found or archived');
    }
  }
  private state(jobId: string): State | undefined {
    return getDb().prepare('SELECT * FROM bot_routine_state WHERE job_id=?').get(jobId) as State | undefined;
  }
  private changed(job: ScheduledJobRecord): void {
    botEvents.publish(job.ownerUserId!, { change: 'work', botId: job.botId!, workspaceId: job.workspaceId });
  }

  createRoutine(owner: string, botId: string, input: CreateRoutine, from: { nodeId: string; turnId: string } | null = null): BotRoutine {
    if (!this.scheduler) throw new BotError('unavailable', 'Routine scheduler is not attached');
    const bot = this.bot(owner, botId);
    const scope = JSON.parse(bot.scope) as BotScope[];
    const workspaceId = scope.length === 1 && scope[0].workspaceId ? scope[0].workspaceId : bot.default_workspace_id;
    if (!workspaceId) throw new BotError('not_found', 'Bot has no home workspace');
    this.workspace(owner, workspaceId);
    if (from && !getDb().prepare(`SELECT 1 FROM nodes n JOIN workspaces w ON w.id=n.workspace_id
      WHERE n.id=? AND n.bot_id=? AND ${ownerMatchSql()} AND n.purged_at IS NULL`).get(from.nodeId, botId, ...ownerMatchParams(owner))) {
      throw new BotError('invalid', 'The origin is not this Bot’s conversation');
    }
    const runtime = JSON.parse(bot.runtime_profile) as BotRuntimeProfile;
    const fields = this.scheduler.validateCreate({ ...input, schedule: jobSchedule(input.schedule), workspaceId, ...runtime,
      permissionMode: nodePermissionForTier(bot.permission_tier).mode, sessionMode: 'fresh', visibility: 'scheduled', notify: false });
    const id = `job-${randomUUID()}`;
    runInTransaction(() => {
      this.scheduler!.createJob(fields, id);
      // The existing job identity is the routine identity; no second schedule or timer.
      getDb().prepare('UPDATE scheduled_jobs SET bot_id=?,owner_user_id=?,routine_from=? WHERE id=?')
        .run(botId, owner, from ? JSON.stringify(from) : null, id);
      this.changed(this.repo.getJob(id)!.record);
    });
    return this.routinesOf(owner, botId).find(r => r.jobId === id)!;
  }

  routinesOf(owner: string, botId: string): BotRoutine[] {
    this.bot(owner, botId);
    return this.repo.listJobs().filter(({ record: j }) => j.botId === botId && j.ownerUserId === owner).map(({ record: job }) => {
      const runs = getDb().prepare(`SELECT started_at AS at, COALESCE(routine_outcome,
        CASE status WHEN 'running' THEN 'running' WHEN 'succeeded' THEN CASE WHEN summary IS NULL THEN 'nothing' ELSE 'spoke' END
        WHEN 'cancelled' THEN 'missed' ELSE 'failed' END) AS outcome FROM scheduled_job_runs WHERE job_id=?
        UNION ALL SELECT at,'missed' AS outcome FROM bot_routine_misses WHERE job_id=? ORDER BY at DESC LIMIT 14`)
        .all(job.id, job.id) as unknown as RoutineRun[];
      const last = getDb().prepare(`SELECT summary FROM scheduled_job_runs WHERE job_id=? AND status='succeeded'
        AND COALESCE(routine_outcome,'spoke') IN ('spoke','recovered') AND summary IS NOT NULL ORDER BY started_at DESC LIMIT 1`).get(job.id) as { summary: string } | undefined;
      const said = last && clip(last.summary.replace(/\s+/g, ' ').trim(), SAID_LINE);
      return { jobId: job.id, name: job.name, schedule: scheduleWords(job.schedule), enabled: job.enabled,
        nextRunAt: job.enabled ? job.nextRunAt : null, runs, ...(said ? { said } : {}) };
    });
  }

  /** Whose routine a scheduled job is; null for the user's own job. */
  botNameOf(jobId: string): string | null {
    return (getDb().prepare('SELECT b.name FROM scheduled_jobs j JOIN bots b ON b.id=j.bot_id WHERE j.id=?').get(jobId) as { name: string } | undefined)?.name ?? null;
  }

  routineFields(owner: string, botId: string, id: string): RoutineFields {
    const { name, schedule, prompt, enabled } = this.job(owner, botId, id);
    return { name, schedule, prompt, enabled };
  }

  /** What of `asked` differs from the routine as it is, checked as it would be saved. Saves nothing. */
  routineChanges(owner: string, botId: string, id: string, asked: Partial<RoutineFields>): Partial<RoutineFields> {
    if (!this.scheduler) throw new BotError('unavailable', 'Routine scheduler is not attached');
    const job = this.job(owner, botId, id);
    try {
      const changes = this.scheduler.validateUpdate(id, { ...asked, ...(asked.schedule ? { schedule: jobSchedule(asked.schedule) } : {}) }) as Partial<RoutineFields>;
      const schedule = changes.schedule ?? job.schedule;
      if (changes.enabled && schedule.kind === 'at' && schedule.at <= this.clock()) throw new BotError('invalid', 'Its one time has passed: give it a new schedule to turn it on again.');
      return changes;
    } catch (error) { throw error instanceof JobValidationError ? new BotError('invalid', error.message) : error; }
  }

  changeRoutine(owner: string, botId: string, id: string, asked: Partial<RoutineFields>): BotRoutine {
    const { enabled, ...fields } = this.routineChanges(owner, botId, id, asked), job = this.job(owner, botId, id), state = this.state(id);
    runInTransaction(() => {
      if (Object.keys(fields).length) {
        this.scheduler!.updateJob(id, fields);
        // A run it still owes, or a question it waits on, stays before the new times (D7).
        if (state?.cause_ref || state?.retry_of || state?.catchup) this.repo.updateJob(id, { nextRunAt: job.nextRunAt });
        this.changed(job);
      }
      if (enabled !== undefined) this.setRoutineEnabled(owner, botId, id, enabled);
    });
    return this.routinesOf(owner, botId).find(r => r.jobId === id)!;
  }

  setRoutineEnabled(owner: string, botId: string, id: string, enabled: boolean): void {
    const job = this.job(owner, botId, id);
    runInTransaction(() => {
      const state = this.state(id);
      this.repo.updateJob(id, { enabled, autoPaused: false, updatedAt: this.clock(),
        nextRunAt: !enabled || state?.cause_ref ? null : state?.retry_of || state?.catchup ? this.clock() : computeNextRun(job.schedule, this.clock()) });
      this.changed(job);
    });
  }

  /** Starts one run; refused with a conflict while it is paused, waiting for an answer or already going. */
  async runRoutineNow(owner: string, botId: string, id: string): Promise<void> {
    const job = this.job(owner, botId, id);
    if (!job.enabled || this.held(job)) throw new BotError('conflict', 'This routine is paused or waiting for an answer');
    if (!this.scheduler) throw new BotError('unavailable', 'Routine scheduler is not attached');
    try { await this.scheduler.runNow(id); }
    catch (error) { throw error instanceof ScheduledJobConflictError ? new BotError('conflict', error.message) : error; }
  }

  owns(job: ScheduledJobRecord): boolean { return !!job.botId; }
  held(job: ScheduledJobRecord): boolean {
    if (!job.enabled || this.state(job.id)?.cause_ref) return true;
    return !getDb().prepare('SELECT 1 FROM bots WHERE id=? AND owner_user_id=? AND archived_at IS NULL').get(job.botId!, job.ownerUserId!);
  }
  prepare(job: ScheduledJobRecord): ScheduledJobRecord {
    const bot = this.bot(job.ownerUserId!, job.botId!);
    this.workspace(job.ownerUserId!, job.workspaceId);
    const runtime = JSON.parse(bot.runtime_profile) as BotRuntimeProfile;
    return { ...job, runMode: 'interactive', sessionMode: 'fresh', visibility: 'scheduled', runtimeId: runtime.runtimeId, providerId: runtime.providerId ?? null, modelId: runtime.modelId,
      reasoning: runtime.reasoning ?? null, permissionMode: nodePermissionForTier(bot.permission_tier).mode, notify: false };
  }
  nextRunAt(job: ScheduledJobRecord, now: number, trigger: ScheduledJobRunTrigger): number | null | undefined {
    const state = this.state(job.id);
    if (state?.retry_of || state?.catchup) return state.resume_at !== null && state.resume_at > now
      ? state.resume_at : computeNextRun(job.schedule, now);
    return trigger === 'scheduled' ? computeNextRun(job.schedule, now) : undefined;
  }
  settle(outcome: ScheduledRunOutcome): ScheduledRunOutcome {
    return outcome.status === 'succeeded' && outcome.report?.outcome === 'could_not_read'
      ? { ...outcome, status: 'failed', error: outcome.report.reason || 'Could not read the source' } : outcome;
  }

  finished(job: ScheduledJobRecord, run: ScheduledJobRunRecord, now: number, report?: RoutineReport, code?: string): JobUpdate {
    const state = this.state(job.id);
    const failed = run.status === 'failed' || run.status === 'timed_out';
    const outcome = failed ? 'failed' : run.status === 'cancelled' || run.status === 'interrupted' ? 'missed'
      : state?.retry_of ? 'recovered' : report?.outcome === 'nothing' || (!report && !run.summary) ? 'nothing' : 'spoke';
    const news = run.status === 'succeeded' && (report ? report.outcome === 'spoke' : !!run.summary);
    getDb().prepare('UPDATE scheduled_job_runs SET routine_outcome=?,routine_news=? WHERE id=?').run(outcome, news ? 1 : 0, run.id);
    if (news) runAfterCommit(() => this.postNews());
    const update: JobUpdate = { lastStatus: run.status, lastError: run.error, updatedAt: now, autoPaused: false, consecutiveFailures: 0 };
    if (failed && !state?.retry_of) {
      getDb().prepare(`INSERT INTO bot_routine_state(job_id,retry_of,resume_at) VALUES(?,?,?)
        ON CONFLICT(job_id) DO UPDATE SET retry_of=excluded.retry_of,resume_at=excluded.resume_at,catchup=0`)
        .run(job.id, run.id, job.nextRunAt);
      update.nextRunAt = job.enabled ? now + ROUTINE_RETRY_MS : null;
    } else if (failed) {
      const cause = routineFailureCause(job, run.error, report, code);
      if (cause.passing && this.canWait(job)) {
        // Its next time is already set: the retry's claim put it there (nextRunAt).
        getDb().prepare('DELETE FROM bot_routine_state WHERE job_id=?').run(job.id);
        this.changed(job);
        return update;
      }
      getDb().prepare(`UPDATE bot_routine_state SET cause_ref=?,question=?,detail=?,catchup=0 WHERE job_id=?`)
        .run(cause.ref, cause.question, cause.detail, job.id);
      update.nextRunAt = null;
      runAfterCommit(() => {
        void this.tick(now).catch(error => log.warn('scheduler', 'routine question could not open', { jobId: job.id, error: String(error) }));
      });
    } else {
      getDb().prepare('DELETE FROM bot_routine_state WHERE job_id=?').run(job.id);
      if (job.schedule.kind === 'at' && run.status === 'succeeded') { update.enabled = false; update.nextRunAt = null; }
    }
    this.changed(job);
    return update;
  }

  /**
   * Its next time comes within a day of the first run since one that worked. History keeps a limited
   * number of runs: a routine so frequent that none of them worked has waited long enough.
   */
  private canWait(job: ScheduledJobRecord): boolean {
    if (job.nextRunAt === null) return false;
    const { since, runs } = getDb().prepare(`SELECT MIN(started_at) AS since,COUNT(*) AS runs FROM scheduled_job_runs WHERE job_id=?
      AND started_at>COALESCE((SELECT MAX(started_at) FROM scheduled_job_runs WHERE job_id=? AND status='succeeded'),0)`)
      .get(job.id, job.id) as { since: number; runs: number };
    return runs < SCHEDULED_JOB_LIMITS.runHistoryPerJob && job.nextRunAt <= since + ROUTINE_QUIET_MS;
  }

  skipped(job: ScheduledJobRecord, at: number): void {
    getDb().prepare('INSERT OR IGNORE INTO bot_routine_misses(job_id,at) VALUES(?,?)').run(job.id, at);
    getDb().prepare(`DELETE FROM bot_routine_misses WHERE job_id=? AND at NOT IN
      (SELECT at FROM bot_routine_misses WHERE job_id=? ORDER BY at DESC LIMIT 14)`).run(job.id, job.id);
    this.changed(job);
  }

  /** From the rows, so a restart while the conversation was busy loses nothing. */
  private postNews(): void {
    if (!this.post) return;
    const rows = getDb().prepare(`SELECT r.id,r.node_id AS nodeId,r.turn_id AS turnId,b.owner_user_id AS owner,b.main_node_id AS mainNodeId,t.assistant_message_id AS messageId
      FROM scheduled_job_runs r JOIN scheduled_jobs j ON j.id=r.job_id JOIN bots b ON b.id=j.bot_id AND b.archived_at IS NULL
      LEFT JOIN turns t ON t.turn_id=r.turn_id WHERE r.routine_news=1 ORDER BY r.started_at`)
      .all() as unknown as Array<{ id: string; nodeId: string | null; turnId: string | null; owner: string; mainNodeId: string | null; messageId: string | null }>;
    for (const row of rows) {
      if (this.posting.has(row.id)) continue;
      const message = row.nodeId && row.messageId ? getAssistantMessage(row.nodeId, row.messageId) : null;
      const text = message ? storedFinalAnswerText(message.content, message.blocks ?? null, message.tool_calls ?? null).trim() : '';
      const said = () => { getDb().prepare('UPDATE scheduled_job_runs SET routine_news=0 WHERE id=?').run(row.id); };
      if (!text || !row.mainNodeId) { said(); continue; }
      this.posting.add(row.id);
      void this.post({ owner: row.owner, mainNodeId: row.mainNodeId, turnId: `${SAID_BY_ROUTINE}${row.id}`, text, from: { nodeId: row.nodeId!, turnId: row.turnId! } })
        .then(said)
        .catch(error => log.warn('scheduler', 'routine news not posted', { runId: row.id, error: String(error) }))
        .finally(() => { this.posting.delete(row.id); });
    }
  }

  tick(_now: number): Promise<void> {
    this.postNews();
    if (!this.work) return Promise.resolve();
    if (this.reconciling) return this.reconciling;
    this.reconciling = this.reconcile().finally(() => { this.reconciling = null; });
    return this.reconciling;
  }
  private async reconcile(): Promise<void> {
    const work = this.work!;
    const rows = getDb().prepare(`SELECT s.*,j.owner_user_id FROM bot_routine_state s JOIN scheduled_jobs j ON j.id=s.job_id
      JOIN bots b ON b.id=j.bot_id AND b.owner_user_id=j.owner_user_id WHERE s.cause_ref IS NOT NULL AND b.archived_at IS NULL`)
      .all() as unknown as Array<State & { owner_user_id: string }>;
    const groups = new Map<string, typeof rows>();
    for (const row of rows) {
      const key = JSON.stringify([row.owner_user_id, row.cause_ref]);
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    // One cause that cannot be asked about must not keep the others quiet.
    for (const group of groups.values()) {
      try { await this.askAbout(work, group); }
      catch (error) { log.warn('scheduler', 'routine question could not open', { jobId: group[0].job_id, error: String(error) }); }
    }
  }
  private async askAbout(work: WorkServices, group: Array<State & { owner_user_id: string }>): Promise<void> {
    const first = group[0];
    const owner = first.owner_user_id;
    const prior = group.find(row => row.decision_id);
    const decision = prior?.decision_id ? work.decisions.get(owner, prior.decision_id) : null;
    if (decision?.status === 'answered') { this.answer(owner, decision); return; }
    // Closed without an answer: the question is over, the routine is not. It runs at its next time.
    if (prior && decision?.status !== 'open') { this.release(group.map(row => row.job_id)); return; }
    const jobs = group.map(row => this.repo.getJob(row.job_id)!.record);
    // The task has the first one's name; only the others need saying.
    const others = jobs.length > 1 ? `Also waiting: ${jobs.slice(1).map(job => job.name).join(', ')}.` : '';
    const detail = clip([first.detail, others].filter(Boolean).join('\n\n'), WORK_LIMITS.detail);
    const reason = clip(first.detail!.replace(/\s+/g, ' ').trim(), 90);
    const why = clip([/[.!?…]$/.test(reason) ? reason : `${reason}.`, others].filter(Boolean).join(' '), WORK_LIMITS.why);
    const origin = getDb().prepare('SELECT routine_from FROM scheduled_jobs WHERE id=?').get(jobs[0].id) as { routine_from: string | null };
    const task = prior?.task_id ? work.tasks.get(owner, prior.task_id) : await work.tasks.open(owner, {
      botId: jobs[0].botId!, workspaceId: jobs[0].workspaceId, routineId: jobs[0].id,
      from: origin.routine_from ? JSON.parse(origin.routine_from) : null,
      title: clip(jobs[0].name, WORK_LIMITS.title), detail, operationId: `routine:${first.retry_of}`,
    });
    if (!task?.nodeId) throw new Error('Routine failure task has no conversation');
    // Re-read after open's await: a concurrent answer must not resurrect a cleared cause.
    if (!this.state(first.job_id)?.cause_ref) return;
    runInTransaction(() => {
      const asked = decision?.status === 'open' ? decision : work.decisions.ask(owner, {
        botId: jobs[0].botId!, nodeId: task.nodeId!, taskId: task.id, source: 'question', ref: first.cause_ref,
        question: first.question!, why, options: [{ label: 'Done' }, { label: 'Turn it off' }], act: 'Continue', stakes: 'none',
      });
      if (task.detail !== detail) work.tasks.change(owner, task.id, { detail }, null);
      if (asked.why !== why) work.decisions.explain(owner, asked.id, why);
      for (const row of group) getDb().prepare('UPDATE bot_routine_state SET task_id=?,decision_id=? WHERE job_id=? AND cause_ref=?')
        .run(task.id, asked.id, row.job_id, first.cause_ref);
    });
  }
  private release(jobIds: string[]): void {
    const now = this.clock();
    runInTransaction(() => {
      for (const id of jobIds) {
        const job = this.repo.getJob(id)!.record;
        getDb().prepare('DELETE FROM bot_routine_state WHERE job_id=?').run(id);
        this.repo.updateJob(id, { nextRunAt: job.enabled ? computeNextRun(job.schedule, now) : null, updatedAt: now });
        this.changed(job);
      }
    });
  }

  private answer(owner: string, decision: DecisionDto): void {
    if (decision.status !== 'answered' || decision.answeredBy !== 'user' || !decision.ref?.startsWith('routine:')) return;
    // Anything said other than "Turn it off" is worth one more run: a run that still fails asks again.
    const off = decision.answer === 'Turn it off';
    const now = this.clock();
    runInTransaction(() => {
      const rows = getDb().prepare(`SELECT s.job_id FROM bot_routine_state s JOIN scheduled_jobs j ON j.id=s.job_id
        WHERE j.owner_user_id=? AND s.cause_ref=?`).all(owner, decision.ref) as unknown as Array<{ job_id: string }>;
      for (const { job_id: id } of rows) {
        const job = this.repo.getJob(id)!.record;
        if (off) {
          this.repo.updateJob(id, { enabled: false, nextRunAt: null, updatedAt: now });
          getDb().prepare('DELETE FROM bot_routine_state WHERE job_id=?').run(id);
        } else {
          getDb().prepare(`UPDATE bot_routine_state SET retry_of=NULL,cause_ref=NULL,question=NULL,detail=NULL,
            task_id=NULL,decision_id=NULL,catchup=1 WHERE job_id=?`).run(id);
          this.repo.updateJob(id, { nextRunAt: job.enabled ? now : null, updatedAt: now });
        }
        this.changed(job);
      }
      if (rows.length && decision.taskId) this.work?.tasks.close(owner, decision.taskId, { outcome: off ? 'dropped' : 'done', result: off ? 'Turned off' : 'Running it again', by: 'user' });
      if (rows.length) runAfterCommit(() => { void this.scheduler?.tick(); });
    });
  }
}

export const botRoutines = new BotRoutineService();
export const createRoutine = botRoutines.createRoutine.bind(botRoutines);
export const routinesOf = botRoutines.routinesOf.bind(botRoutines);
export const routineFields = botRoutines.routineFields.bind(botRoutines);
export const routineChanges = botRoutines.routineChanges.bind(botRoutines);
export const changeRoutine = botRoutines.changeRoutine.bind(botRoutines);
export const setRoutineEnabled = botRoutines.setRoutineEnabled.bind(botRoutines);
export const runRoutineNow = botRoutines.runRoutineNow.bind(botRoutines);
