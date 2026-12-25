import { setImmediate as yieldToRequests } from 'node:timers/promises';
import { withPerformanceContext } from '../performanceDiagnostics';
import { MaintenanceCoordinator, maintenanceExecutionHasWork, type MaintenanceDiscovery } from '../metaAgent/maintenanceCoordinator';
import { onHomeSummaryChange } from '../metaAgent/homeSummaryChanges';
import { structureEvents } from '../structureEvents';
const authRenewedAt = (): number | null => null;
import { isMemoryExtractionJob } from '../memory/extractionRepository';
import { isCheckinIdentityJob } from '../companion/checkinIdentity';
import type { MemoryDirectAnswerer, MemoryDirectRun } from '../memory/extractionDirect';
import {
  MEMORY_EXTRACTION_LIMITS, combineSettledExtractions, failMemoryExtractionRun, planMemoryExtractionRun, settleMemoryExtractionRun,
  type ExtractionPlan, type SettledExtraction,
} from '../memory/extractionRun';
import { sweepMemoryExtraction } from '../memory/extractionService';
import { getScheduledJobSettings } from './settings';
import { randomUUID } from 'node:crypto';
import {
  SCHEDULED_JOB_LIMITS,
  providerTurnErrorCode,
  type RoutineReport,
  type ScheduledJobDto,
  type ScheduledJobPreviewResponse,
  type ScheduledJobRetryResponse,
  type ScheduledJobRunDto,
  type ScheduledJobRunEvent,
  type ScheduledJobRunEventPhase,
  type ScheduledJobRunStatus,
  type ScheduledJobRunTrigger,
  type ScheduledJobSchedule,
  type ScheduledJobsSchedulerStatus,
  type ConversationUpdates,
  type MaintenancePlan,
} from 'michi-shared';
import { conversationCompletionCounter, readConversationUpdates } from '../conversationUpdates';
import { getMaintenanceConfig, listMaintenanceBacklog, createMaintenancePlan, claimMaintenancePlan,
  listQueuedMaintenanceRequests, claimQueuedMaintenanceReconsider, claimQueuedMaintenanceCatchup,
  findTerminalMaintenancePlan, claimTerminalMaintenancePlan, maintenancePlanIsTerminal, skipRemovedMaintenanceSources,
  maintenancePlanWaitsOnEditLeases,
} from '../pages/maintenanceRepository';
import { maintenanceRuntimeAvailability } from '../../agents/maintenancePolicy';
import { resolveBackgroundRuntime } from '../metaAgent/settings';
import {
  getMetaAgentGuardStatus, metaAgentGuardFailureOf, metaAgentGuardOwnerKey, metaAgentGuardStatusMessage,
  onMetaAgentGuardRetry, recordMetaAgentGuardCheck,
} from '../metaAgent/guardStatus';
import { failHomeRun, planHomeRun, settleHomeRun, sweepMetaAgentHome, type HomeRunPlan } from '../metaAgent/firstRun';
import { failWatchRun, planWatchRun, settleWatchRun, withWorkspaceInstructions, type WatchRunPlan } from '../metaAgent/watches';
import { registerScheduledWorkspacePurge } from './workspacePurge';
import {
  isScheduledOnlyThread, moveRunThreadToWorkspace, pruneAllScheduledOnlyThreads, pruneScheduledOnlyThreads, sweepDeletedJobThreads,
} from './scheduledOnly';
import { LOCAL_AGENT_OWNER_ID } from '../agentOwner';
import { log } from '../logger';
import type { ScheduledJobEventBus } from './events';
import type { ScheduledRunPolicy } from './runPolicy';
import { isSkipNote, lateNote, skipNote, SKIP_REASONS, stopIsNotJobFailure } from './runNotes';
import {
  toJobDto,
  toRunDto,
  type JobUpdate,
  type ScheduledJobRecord,
  type ScheduledJobRunRecord,
  type ScheduledJobsRepository,
  type SchedulerLease,
  type RunAdmissionResult,
} from './repository';
import { computeNextRun, parseSchedule, previewSchedule, ScheduleValidationError, systemTimeZone } from './schedule';
import {
  JobValidationError,
  parseJobCreate,
  parseJobPatch,
  type JobValidationContext,
  type ParsedJobFields,
} from './validation';

export type ScheduledRunOutcomeStatus = 'succeeded' | 'failed' | 'cancelled';

export interface ScheduledRunOutcome {
  status: ScheduledRunOutcomeStatus;
  summary: string | null;
  error: string | null;
  report?: RoutineReport;
  errorCode?: string;
  /** Explicit structured acknowledgments, never inferred from the assistant's prose. */
  conversationHandledTurnIds?: string[];
  conversationNoChangeReasons?: Record<string, string>;
}

export interface ScheduledRunHandle {
  nodeId: string;
  treeId: string | null;
  turnId: string | null;
  /** Settles after execution and its pending setup/cleanup have ended. A DB
   * terminal status or cancel acknowledgment is insufficient. Must not reject. */
  done: Promise<ScheduledRunOutcome>;
  cancel(): void;
}

export interface ScheduledRunHooks {
  onAttention(kind: 'approval' | 'input'): void;
  /** Abort pending setup as well as a live turn; executors must recheck after awaits. */
  signal?: AbortSignal;
  isCurrent?: () => boolean;
  conversationBatch?: ConversationUpdates;
  /** Resolved when the run started; replaces the job's own runtime fields for this run. */
  runtimeProfile?: ScheduledRunRuntimeProfile;
  maintenanceContext?: {
    workspaceId: string; ownerUserId: string; jobId: string; runId: string; claimedBy: string;
    configRevision: number; planId: string;
    sources: Array<{ sourceTurnId: string; evidence: { nodeId: string; turnId: string; assistantId: string };
      manifest: Array<{ kind: 'page' | 'database'; id: string; revision: number; pageIds: string[] }> }>;
  };
}

export interface ScheduledRunRuntimeProfile {
  runtimeId: string;
  providerId: string | null;
  modelId: string | null;
  reasoning: string | null;
  serviceTier?: string | null;
}

/** Runs one job's prompt. start() rejection must leave no live execution; a
 * returned handle must retain its lifetime in done. Production drives ChatHub. */
export interface ScheduledJobExecutor {
  /** Opt in only if backend process exit proves all work has ended. External
   * agent/provider work does not satisfy this merely because its host exited. */
  readonly processExitStopsExecution?: boolean;
  start(job: ScheduledJobRecord, run: ScheduledJobRunRecord, hooks: ScheduledRunHooks): Promise<ScheduledRunHandle>;
}

export class ScheduledJobNotFoundError extends Error {}
export class ScheduledJobConflictError extends Error {}
export type ScheduledJobStartRefusal = 'running' | 'capacity' | 'unresolved_execution' | 'lease_lost' | 'stopping' | 'no_work';
export { JobValidationError };

export interface ScheduledJobSchedulerDeps {
  runPolicy?: ScheduledRunPolicy;
  repository: ScheduledJobsRepository;
  executor: ScheduledJobExecutor;
  events: ScheduledJobEventBus;
  workspaceExists(workspaceId: string): boolean;
  /**
   * A workspace no job may run in that an internal maintenance execution may
   * still be made for (the assistant's: automatic memory reads V there with
   * direct calls only). Asked only when a maintenance execution is created.
   */
  maintenanceWorkspaceExists?(workspaceId: string): boolean;
  /**
   * An archived workspace is read-only, so its jobs do not run (Run now
   * included) until it is unarchived; they stay editable and keep their
   * schedule. Absent: no workspace is archived.
   */
  workspaceArchived?(workspaceId: string): boolean;
  runtimeExists(runtimeId: string): boolean;
  clock?: () => number;
  instanceId?: string;
  createId?: () => string;
  serviceMode?: boolean;
  pollIntervalMs?: number;
  leaseTtlMs?: number;
  maxConcurrentRuns?: number;
  /** Extra time a cancelled/timed-out turn gets to settle. */
  cancelGraceMs?: number;
  /**
   * Answers an automatic memory run with direct structured model calls when
   * the run's runtime has them (memory/extractionDirect.ts); without it, or
   * for another runtime, the run opens a maintenance session.
   */
  memoryDirect?: MemoryDirectAnswerer;
  /** When this computer's sign-in was last seen renewed (default: authStatus.ts); a sign-in stop older than that runs again at once. */
  signInRenewedAt?: () => number | null;
  /** Pages upkeep discovery (default: on this thread); the server reads it in a worker thread (backgroundReader.ts). */
  maintenanceDiscovery?: MaintenanceDiscovery;
  /**
   * The check-in lane (companion/checkinLane.ts: unification D11, P6), looked
   * at each tick after the jobs that are due and before the maintenance slot:
   * it keeps its execution identity and, while the Companion's engine is the
   * scheduler, starts check-ins (startCheckin), which `run` then runs.
   */
  checkinLane?: {
    tick(scheduler: ScheduledJobScheduler, now: number): void;
    run(input: { runId: string; signal: AbortSignal; cancel: () => void }): Promise<ScheduledCheckinOutcome>;
  };
}

/** How a check-in the lane ran ended: a preempted one is cancelled, never a failure. */
export interface ScheduledCheckinOutcome {
  status: 'succeeded' | 'failed' | 'cancelled';
  summary: string | null;
  error: string | null;
}

interface ActiveRun {
  outcome?: ScheduledRunOutcome;
  run: ScheduledJobRunRecord;
  lease: SchedulerLease;
  controller: AbortController;
  jobId: string;
  handle: ScheduledRunHandle | null;
  cancelledHandle?: ScheduledRunHandle;
  /** Why the scheduler asked the execution to stop. The first request is the run's outcome; only requestStop sets it. */
  stopCause: 'cancelled' | 'timed_out' | null;
  finalized: boolean;
  executionEnded: boolean;
  /** Its claim was released after its time limit plus grace; it holds no slot while its handle settles. */
  released?: boolean;
  /** A check-in lane run: it holds none of the maxConcurrentRuns. */
  checkin?: boolean;
  conversationBatch?: ConversationUpdates;
  maintenanceConfigRevision?: number;
  maintenancePlan?: MaintenancePlan;
  runtimeProfile?: ScheduledRunRuntimeProfile;
  attentionRequested?: boolean;
  homeRun?: Extract<HomeRunPlan, { id: string }>;
  watchRun?: WatchRunPlan;
  /** A workspace's automatic memory extraction (memory/extractionRun.ts); bound like a watch check. */
  memoryExtraction?: boolean;
  memoryRun?: { id: string; prompt: string };
  /** The memory run planned a batch and asked a model: when it ends, the coordinator checks again soon for the next conversation. */
  memoryAnswered?: boolean;
}

const MIN_TIMER_DELAY_MS = 1_000;
/** How often runs that aged out of retention lose their Scheduled-only threads. */
const SCHEDULED_ONLY_SWEEP_MS = 10 * 60_000;

/**
 * The turns of a claimed plan the feed can still read, without the sources
 * recorded as skipped. Every unfinished source must be among them.
 */
function readablePlanTurns(plan: MaintenancePlan, feed: ConversationUpdates, unreadable: string): ConversationUpdates['turns'] {
  const listed = new Set(plan.sources.filter((source) => source.state !== 'skipped').map((source) => source.sourceTurnId));
  const turns = feed.turns.filter((turn) => listed.has(turn.turnId));
  const read = new Set(turns.map((turn) => turn.turnId));
  const unfinished = plan.sources.filter((source) => source.state !== 'terminal' && source.state !== 'skipped');
  if (unfinished.some((source) => !read.has(source.sourceTurnId)) || turns.some((turn) => turn.contentUnavailable)) {
    throw new Error(unreadable);
  }
  return turns;
}

/** A run as the API gives it; `schedule` (its job's) gives a late run its lateNote. */
function summaryOf(record: ScheduledJobRunRecord, schedule?: ScheduledJobSchedule): ScheduledJobRunDto {
  const dto = toRunDto(record);
  const late = schedule ? lateNote(record, schedule) : null;
  return late ? { ...dto, lateNote: late } : dto;
}

export class ScheduledJobScheduler {
  private readonly repo: ScheduledJobsRepository;
  private readonly clock: () => number;
  private readonly instanceId: string;
  private readonly createId: () => string;
  private readonly pollIntervalMs: number;
  private readonly leaseTtlMs: number;
  private readonly maxConcurrentRuns: number;
  private readonly cancelGraceMs: number;
  private readonly maintenance: MaintenanceCoordinator;
  private readonly active = new Map<string, ActiveRun>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private ticking: Promise<void> | null = null;
  private lastTickMs = 0;
  private tickNumber = 0;
  private lastHintAt = -Infinity;
  private pendingWake: false | 'memory' | 'all' = false;
  private willCheckMaintenance = false;
  private running = false;
  private lease: SchedulerLease | null = null;
  private stopped = false;
  private unregisterWorkspacePurge: (() => void) | null = null;
  private unsubscribeGuardRetry: (() => void) | null = null;
  private unsubscribeHomeChanges: (() => void) | null = null;
  private unsubscribeStructure: (() => void) | null = null;
  private lastScheduledOnlySweepAt = Number.NEGATIVE_INFINITY;
  /**
   * When the next tick should come at the latest (MIN_TIMER_DELAY_MS after an
   * automatic memory run that asked a model ended), so the next conversation
   * waiting is read without waiting for the poll interval; null when nothing
   * asked for one.
   */
  private soonAt: number | null = null;

  constructor(private readonly deps: ScheduledJobSchedulerDeps) {
    this.repo = deps.repository;
    this.clock = deps.clock ?? Date.now;
    this.instanceId = deps.instanceId ?? `scheduler-${process.pid}-${randomUUID()}`;
    this.createId = deps.createId ?? (() => `job-${randomUUID()}`);
    this.pollIntervalMs = deps.pollIntervalMs ?? 30_000;
    this.leaseTtlMs = deps.leaseTtlMs ?? 90_000;
    this.maxConcurrentRuns = Math.max(1, Math.floor(deps.maxConcurrentRuns ?? 2));
    this.cancelGraceMs = deps.cancelGraceMs ?? 15_000;
    this.maintenance = new MaintenanceCoordinator(deps.signInRenewedAt ?? authRenewedAt, deps.maintenanceDiscovery, deps.clock, this.clock());
  }

  private registerWorkspacePurge(): void {
    if (this.unregisterWorkspacePurge) return;
    this.unregisterWorkspacePurge = registerScheduledWorkspacePurge((workspaceId) => {
      for (const active of this.active.values()) {
        if (active.run.workspaceId !== workspaceId || active.finalized) continue;
        this.requestStop(active, 'cancelled');
      }
    });
  }

  // ── Lifecycle ───────────────────────────────────────────────────────────

  start(): void {
    if (this.running) return;
    this.stopped = false;
    this.registerWorkspacePurge();
    this.unsubscribeGuardRetry ??= onMetaAgentGuardRetry(({ ownerKey, toolsets }) => {
      if (toolsets.includes('maintenance')) this.retryHeldMaintenance(ownerKey);
    });
    this.running = true;
    this.unsubscribeHomeChanges ??= onHomeSummaryChange(() => this.wakeJobs([]));
    this.unsubscribeStructure ??= structureEvents.subscribe({
      send: (event) => {
        if (event.resync || event.changes.some((change) => change.entity === 'workspace')) this.wakeJobs([]);
      },
    });
    void this.tick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.running = false;
    this.unregisterWorkspacePurge?.();
    this.unregisterWorkspacePurge = null;
    this.unsubscribeGuardRetry?.();
    this.unsubscribeGuardRetry = null;
    this.unsubscribeHomeChanges?.();
    this.unsubscribeHomeChanges = null;
    this.unsubscribeStructure?.();
    this.unsubscribeStructure = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.ticking?.catch(() => {});
    for (const active of this.active.values()) {
      this.finalize(active, 'interrupted', null, 'Michi stopped while this run was in progress', this.clock());
      this.requestCancel(active);
      this.repo.quarantineExecution(active.run.id, active.lease, this.clock(), 'Michi stopped before this execution confirmed it ended');
    }
    // Do not release execution reservations here: cancel() is only a request.
    // execute() retains pending starts/handles until their real lifetime ends.
    try { if (this.lease) this.repo.releaseLease(this.lease); } catch { /* database may already be closed */ }
    this.lease = null;
  }

  status(): ScheduledJobsSchedulerStatus {
    return { blockedExecutions: this.repo.blockedExecutions(), active: !!this.lease && this.repo.ownsLease(this.lease), serviceMode: !!this.deps.serviceMode, timezone: systemTimeZone() };
  }

  // ── Job management ──────────────────────────────────────────────────────

  private validationContext(maintenance = false): JobValidationContext {
    return {
      now: this.clock(),
      defaultSessionMode: getScheduledJobSettings().sessionMode,
      workspaceExists: (id) => this.deps.workspaceExists(id) || (maintenance && this.deps.maintenanceWorkspaceExists?.(id) === true),
      runtimeExists: (id) => this.deps.runtimeExists(id),
    };
  }

  now(): number { return this.clock(); }

  /** Reject ordinary job controls for internal maintenance execution identities. */
  requirePromptJob(id: string): void {
    const record = this.repo.getJob(id)?.record;
    if (!record || record.executionKind === 'maintenance') throw new ScheduledJobNotFoundError('Scheduled job not found; open Pages upkeep');
  }

  listJobs(): ScheduledJobDto[] {
    return this.repo.listJobs().map(({ record, activeRunId }) => toJobDto(record, activeRunId));
  }

  getJob(id: string): ScheduledJobDto {
    const found = this.repo.getJob(id);
    if (!found) throw new ScheduledJobNotFoundError('Scheduled job not found');
    return toJobDto(found.record, found.activeRunId);
  }

  /**
   * Validate a create request without saving it, returning the normalized
   * fields (defaults applied). Lets a caller show exactly what will be saved
   * before asking the user to approve it.
   */
  validateCreate(raw: unknown): ParsedJobFields {
    const fields = parseJobCreate(raw, this.validationContext());
    if (this.repo.countJobs() >= SCHEDULED_JOB_LIMITS.maxJobs) {
      throw new JobValidationError(`You can have at most ${SCHEDULED_JOB_LIMITS.maxJobs} scheduled jobs`);
    }
    return fields;
  }

  /** Validate an edit without saving it; returns only the fields that change. */
  validateUpdate(id: string, raw: unknown): Partial<ParsedJobFields> {
    const found = this.repo.getJob(id);
    if (!found) throw new ScheduledJobNotFoundError('Scheduled job not found');
    const patch = this.parsePatch(raw, found.record);
    this.validateManagedJobPatch(found.record, patch);
    const current = found.record as unknown as Record<string, unknown>;
    const changed: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      const before = key === 'conversationUpdates' ? found.record.conversationCursor != null : current[key];
      if (JSON.stringify(value) !== JSON.stringify(before)) changed[key] = value;
    }
    return changed as Partial<ParsedJobFields>;
  }

  createJob(raw: unknown, fixedId?: string): ScheduledJobDto {
    return this.createExecution(raw, undefined, fixedId);
  }

  /** Internal ledger entry: no public job, recurring due time or job quota. */
  createMaintenanceExecution(raw: unknown, ownerUserId: string): ScheduledJobDto {
    return this.createExecution(raw, ownerUserId);
  }

  private createExecution(raw: unknown, maintenanceOwner?: string, fixedId?: string): ScheduledJobDto {
    const fields = maintenanceOwner === undefined ? this.validateCreate(raw) : parseJobCreate(raw, this.validationContext(true));
    const { conversationUpdates, ...jobFields } = fields;
    const now = this.clock();
    const record: ScheduledJobRecord = {
      id: fixedId ?? this.createId(),
      ownerUserId: maintenanceOwner ?? null,
      executionKind: maintenanceOwner === undefined ? 'scheduled' : 'maintenance',
      ...jobFields,
      conversationCursor: conversationUpdates ? conversationCompletionCounter(fields.workspaceId) : null,
      persistentNodeId: null,
      autoPaused: false,
      consecutiveFailures: 0,
      nextRunAt: maintenanceOwner === undefined && fields.enabled ? computeNextRun(fields.schedule, now) : null,
      lastRunAt: null,
      lastStatus: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };
    this.repo.insertJob(record);
    this.rearm();
    this.publishChange('created', record.id, record.workspaceId);
    return this.getJob(record.id);
  }

  updateJob(id: string, raw: unknown): ScheduledJobDto {
    const found = this.repo.getJob(id);
    if (!found) throw new ScheduledJobNotFoundError('Scheduled job not found');
    const current = found.record;
    const patch = this.parsePatch(raw, current);
    this.validateManagedJobPatch(current, patch);
    const now = this.clock();
    const { conversationUpdates, ...jobPatch } = patch;
    const consumerMoved = patch.workspaceId !== undefined && patch.workspaceId !== current.workspaceId;
    if (found.activeRunId && (current.conversationCursor != null || conversationUpdates === true)
      && (consumerMoved || conversationUpdates !== undefined)) {
      throw new ScheduledJobConflictError('Wait for the running job before changing its conversation consumer');
    }
    const update: JobUpdate = { ...jobPatch, updatedAt: now };
    if (conversationUpdates === false) update.conversationCursor = null;
    else if ((conversationUpdates === true && current.conversationCursor == null)
      || (consumerMoved && current.conversationCursor != null)) {
      update.conversationCursor = conversationCompletionCounter(patch.workspaceId ?? current.workspaceId);
    }

    const scheduleChanged = patch.schedule !== undefined
      && JSON.stringify(patch.schedule) !== JSON.stringify(current.schedule);
    const enabled = patch.enabled ?? current.enabled;
    const resuming = patch.enabled === true && (!current.enabled || current.autoPaused);
    if (resuming) {
      update.autoPaused = false;
      update.consecutiveFailures = 0;
      update.lastError = current.lastStatus === 'succeeded' ? null : current.lastError;
    }
    if (resuming && current.schedule.kind === 'at' && !scheduleChanged && current.schedule.at <= now) {
      throw new JobValidationError('This one-time run already happened. Pick a new time to turn it back on.');
    }
    if (!enabled) {
      update.nextRunAt = null;
    } else if (scheduleChanged || resuming || current.nextRunAt === null) {
      update.nextRunAt = computeNextRun(patch.schedule ?? current.schedule, now);
    }
    // A persistent thread is bound to one workspace and agent profile.
    const profileChanged = (['workspaceId', 'runtimeId', 'providerId', 'modelId', 'reasoning'] as const)
      .some((key) => patch[key] !== undefined && patch[key] !== current[key]);
    // So is where it shows: a Scheduled-only thread is never continued in the workspace, or the reverse.
    const placementChanged = patch.visibility !== undefined && patch.visibility !== (current.visibility ?? 'workspace');
    if (profileChanged || placementChanged || (patch.sessionMode !== undefined && patch.sessionMode !== current.sessionMode)) {
      update.persistentNodeId = null;
    }
    if (current.executionKind === 'maintenance') update.nextRunAt = null;
    this.repo.updateJob(id, update);
    this.maintenance.wake();
    this.rearm();
    // A moved job disappears from one workspace and appears in another.
    if (patch.workspaceId && patch.workspaceId !== current.workspaceId) {
      this.publishChange('deleted', id, current.workspaceId);
      this.publishChange('created', id, patch.workspaceId);
    } else {
      this.publishChange('updated', id, current.workspaceId);
    }
    return this.getJob(id);
  }

  private publishChange(change: 'created' | 'updated' | 'deleted', jobId: string, workspaceId: string): void {
    this.deps.events.publishChange({ change, jobId, workspaceId, at: this.clock() });
  }

  private parsePatch(raw: unknown, current: ScheduledJobRecord): Partial<ParsedJobFields> {
    const body = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    // A one-shot job keeps its (past) time when other fields are edited.
    const sameAt = current.schedule.kind === 'at'
      && body.schedule && typeof body.schedule === 'object'
      && JSON.stringify(body.schedule) === JSON.stringify(current.schedule);
    if (sameAt) {
      const { schedule: _unchanged, ...rest } = body;
      return parseJobPatch(rest, this.validationContext(), current.runMode);
    }
    return parseJobPatch(raw, this.validationContext(), current.runMode);
  }

  /** Managed maintenance jobs must retain the restricted scheduled-send contract. */
  private validateManagedJobPatch(current: ScheduledJobRecord, patch: Partial<ParsedJobFields>): void {
    const config = getMaintenanceConfig(current.workspaceId, current.ownerUserId ?? LOCAL_AGENT_OWNER_ID);
    if (!config || config.jobId !== current.id) return;

    const allowed = new Set(['enabled', 'runtimeId', 'providerId', 'modelId', 'reasoning', 'schedule']);
    if (Object.keys(patch).some((key) => !allowed.has(key))) {
      throw new JobValidationError('Managed maintenance jobs can only be changed through Space maintenance settings');
    }
    const expectedEnabled = config.enabled && !config.paused;
    if (patch.enabled !== undefined && patch.enabled !== expectedEnabled) {
      throw new JobValidationError('Managed maintenance job state must match Space maintenance settings');
    }
    for (const key of ['runtimeId', 'providerId', 'modelId', 'reasoning'] as const) {
      if (patch[key] !== undefined && patch[key] !== config[key]) {
        throw new JobValidationError('Space maintenance runs on the Pages upkeep settings; change the runtime there');
      }
    }
    if (patch.schedule !== undefined
      && (patch.schedule.kind !== 'every' || patch.schedule.everySeconds !== 60)) {
      throw new JobValidationError('Managed maintenance schedule is fixed');
    }
  }

  deleteJob(id: string): void {
    const workspaceId = this.repo.getJob(id)?.record.workspaceId ?? null;
    for (const active of this.active.values()) {
      if (active.jobId !== id) continue;
      this.requestStop(active, 'cancelled');
      active.finalized = true;
      this.repo.quarantineExecution(active.run.id, active.lease, this.clock(), 'The job was deleted before its execution confirmed it stopped');
    }
    if (!this.repo.deleteJob(id)) throw new ScheduledJobNotFoundError('Scheduled job not found');
    // Its Scheduled-only threads go with it: nothing else shows them.
    this.sweepScheduledOnly(() => sweepDeletedJobThreads({ now: this.clock(), activeNodeIds: this.activeNodeIds() }));
    this.rearm();
    if (workspaceId) this.publishChange('deleted', id, workspaceId);
  }

  /**
   * Show a Scheduled-only run's thread in its workspace from now on. The
   * job's next run starts a new hidden thread if it was continuing this one.
   */
  moveRunToWorkspace(runId: string): ScheduledJobRunDto {
    const result = moveRunThreadToWorkspace(runId, this.clock());
    if (result.kind === 'missing') throw new ScheduledJobNotFoundError(result.reason);
    if (!result.alreadyVisible) this.publishChange('updated', result.jobId, result.workspaceId);
    return this.getRun(runId);
  }

  /** Threads this process's live executions hold. */
  private activeNodeIds(): Set<string> {
    const ids = new Set<string>();
    for (const active of this.active.values()) {
      if (active.run.nodeId) ids.add(active.run.nodeId);
      if (active.handle?.nodeId) ids.add(active.handle.nodeId);
    }
    return ids;
  }

  /** Retention never fails the operation that triggered it. */
  private sweepScheduledOnly(sweep: () => number): void {
    try {
      const purged = sweep();
      if (purged > 0) log.info('scheduler', 'removed Scheduled-only run threads', { purged });
    } catch (error) {
      log.warn('scheduler', 'could not remove Scheduled-only run threads', { error: error instanceof Error ? error.message : String(error) });
    }
  }

  listRuns(jobId: string): ScheduledJobRunDto[] {
    const job = this.repo.getJob(jobId)?.record;
    if (!job) throw new ScheduledJobNotFoundError('Scheduled job not found');
    return this.repo.listRuns(jobId).map((run) => summaryOf(run, job.schedule));
  }

  getRun(runId: string): ScheduledJobRunDto {
    const run = this.repo.getRun(runId);
    if (!run) throw new ScheduledJobNotFoundError('Run not found');
    return summaryOf(run, this.repo.getJob(run.jobId)?.record.schedule);
  }

  preview(raw: unknown): ScheduledJobPreviewResponse {
    const now = this.clock();
    try {
      const schedule = parseSchedule(raw, now);
      return { valid: true, nextRuns: previewSchedule(schedule, now, 3) };
    } catch (error) {
      return {
        valid: false,
        error: error instanceof ScheduleValidationError ? error.message : 'Invalid schedule',
        nextRuns: [],
      };
    }
  }

  async runNow(jobId: string): Promise<ScheduledJobRunDto> {
    const started = this.startNow(jobId);
    if ('run' in started) return started.run;
    throw new ScheduledJobConflictError(started.message);
  }

  /**
   * A failed job tried again (Today's Retry): it starts now as Run now does,
   * one already running counts as retried, and with every run slot taken a
   * job the due loop can start is made due now, so it starts as soon as one
   * frees up (several retried at once never fail on the slot limit).
   */
  retry(jobId: string): ScheduledJobRetryResponse {
    const started = this.startNow(jobId);
    if ('run' in started) return { state: 'started' };
    if (started.refused === 'running') return { state: 'running' };
    const job = started.refused === 'capacity' ? this.repo.getJob(jobId)?.record : undefined;
    // The due loop's own conditions (listScheduledJobs): a paused, disabled or one-time job would never start from there.
    if (job && job.executionKind === 'scheduled' && job.enabled && !job.autoPaused && job.nextRunAt !== null && job.schedule.kind !== 'at') {
      const now = this.clock();
      if (job.nextRunAt > now) this.repo.updateJob(jobId, { nextRunAt: now, updatedAt: now });
      this.rearm();
      return { state: 'queued' };
    }
    throw new ScheduledJobConflictError(started.message);
  }

  /**
   * runNow without throwing on a refused start, so a caller starting several
   * jobs can tell a full run slot or an already running job from a failure.
   * A missing job or workspace still throws.
   */
  startNow(jobId: string): { run: ScheduledJobRunDto } | { refused: ScheduledJobStartRefusal; message: string; activeRunId: string | null } {
    this.registerWorkspacePurge();
    const found = this.repo.getJob(jobId);
    if (!found) throw new ScheduledJobNotFoundError('Scheduled job not found');
    if (!this.deps.workspaceExists(found.record.workspaceId)) {
      throw new JobValidationError('The workspace for this job is missing or in Trash');
    }
    // Maintenance decides for itself whether an archived workspace has work (maintenanceExecutionHasWork).
    if (found.record.executionKind !== 'maintenance' && this.deps.workspaceArchived?.(found.record.workspaceId)) {
      throw new JobValidationError('The workspace for this job is archived');
    }
    const refuse =(refused: ScheduledJobStartRefusal, message: string) => ({ refused, message, activeRunId: this.repo.getJob(jobId)?.activeRunId ?? null });
    if (this.stopped) return refuse('stopping', 'The scheduler is stopping');
    const now = this.clock();
    if (found.record.executionKind === 'maintenance') {
      // Only the check-in lane starts a check-in.
      if (isCheckinIdentityJob(found.record.id)) return refuse('no_work', 'Michi starts its check-ins itself');
      // A person's start runs while Michi is paused: Pause Michi holds only the automatic path (maintenanceHasWork).
      if (found.activeRunId) return refuse('running', 'Already updating this workspace');
      if (!maintenanceExecutionHasWork(found.record, now)) return refuse('no_work', 'Already up to date');
    }
    if (!this.acquireOwnership(now)) return refuse('lease_lost', 'Another Michi process owns scheduled execution');
    const result = this.launch(found.record, 'manual', now);
    if (result.run) return { run: summaryOf(result.run) };
    if (result.reason === 'capacity') {
      // Pages maintenance with no free slot starts once one frees up, still as this manual start.
      if (found.record.executionKind === 'maintenance' && !isMemoryExtractionJob(found.record.id)) this.maintenance.ask(found.record.id);
      return refuse('capacity', 'The scheduled job concurrency limit is reached');
    }
    if (result.reason === 'unresolved_execution') return refuse('unresolved_execution', 'A previous scheduled execution has not confirmed it stopped');
    if (result.reason === 'lease_lost') return refuse('lease_lost', 'Scheduler ownership changed; try again after it recovers');
    return refuse('running', 'This job is already running');
  }

  /** A manual start of this maintenance job is still to come: startNow found no free slot, or its manual run went to the Spaces Home summary. */
  manualStartWaiting(jobId: string): boolean {
    return this.maintenance.asks(jobId);
  }

  /** Wake the global coordinator. Durable cursors and plans retain the work. */
  wakeJobs(_jobIds: readonly string[], scope?: 'memory'): void {
    this.maintenance.wake(scope);
    if (!this.running || this.willCheckMaintenance) return;
    if (this.pendingWake) {
      if (scope !== 'memory') this.pendingWake = 'all';
      return;
    }
    this.pendingWake = scope ?? 'all';
    const wake = () => {
      const memoryOnly = this.pendingWake === 'memory';
      this.pendingWake = false;
      if (!this.running || this.stopped) return;
      const now = this.clock();
      if (memoryOnly && now < this.lastHintAt + 10000) {
        this.soonAt = Math.min(this.soonAt ?? Infinity, this.lastHintAt + 10000);
        this.rearm();
      } else {
        this.lastHintAt = now;
        void this.tick();
      }
    };
    void (this.ticking ?? Promise.resolve()).then(wake, wake);
  }


  cancelActiveRun(jobId: string): boolean {
    let cancelled = false;
    for (const active of this.active.values()) {
      if (active.jobId !== jobId || active.finalized) continue;
      this.requestStop(active, 'cancelled');
      this.repo.quarantineExecution(active.run.id, active.lease, this.clock(), 'Cancellation requested; the execution has not confirmed it stopped');
      cancelled = true;
    }
    return cancelled;
  }

  /**
   * The check-in lane starts its identity's run (P6b): admitted apart
   * (repository.claimRun), with the identity's own 240 s limit. False when it
   * did not start: no lease, already running, or a claim still unconfirmed.
   */
  startCheckin(jobId: string, now: number): boolean {
    if (this.stopped || !this.running || !this.lease || !isCheckinIdentityJob(jobId)) return false;
    const job = this.repo.getJob(jobId)?.record;
    if (!job || job.executionKind !== 'maintenance') return false;
    return !!this.launch(job, 'scheduled', now).run;
  }

  /**
   * Once the Companion has cleaned up what a stopped Michi left of its
   * check-ins (their S), the check-in claims that process left are released
   * at once, not after their time limit and grace. Returns how many.
   */
  releaseSettledCheckinClaims(now: number): number {
    if (!this.lease) return 0;
    return this.repo.releaseForeignCheckinClaims(this.lease, now);
  }

  confirmExecutionStopped(runId: string, raw: unknown): void {
    if (!raw || typeof raw !== 'object' || (raw as { executionStopped?: unknown }).executionStopped !== true) {
      throw new JobValidationError('Confirm that the previous Michi process and its agent execution have stopped');
    }
    const result = this.repo.confirmExecutionStopped(runId);
    if (result === 'missing') throw new ScheduledJobNotFoundError('Execution reservation not found');
    if (result === 'active') throw new ScheduledJobConflictError('The previous Michi process may still start or run this execution. Stop that process and its agent before confirming.');
    this.rearm();
  }

  // ── Scheduling loop ─────────────────────────────────────────────────────

  /** Exposed for tests; production ticks come from the internal timer. */
  async tick(): Promise<void> {
    if (this.ticking) return this.ticking;
    const start = performance.now();
    this.willCheckMaintenance = true;
    this.ticking = withPerformanceContext(`job:scheduler#${++this.tickNumber}`, () => this.tickOnce()).finally(() => {
      this.willCheckMaintenance = false;
      this.lastTickMs = Math.round(performance.now() - start);
      this.ticking = null;
      this.rearm();
    });
    return this.ticking;
  }

  private async tickOnce(): Promise<void> {
    if (this.stopped || (!this.running && this.active.size === 0)) return;
    this.soonAt = null;
    try {
      const now = this.clock();
      for (const active of this.active.values()) if (active.executionEnded) this.releaseEndedExecution(active);
      if (!this.acquireOwnership(now) || !this.running) return;
      try { await this.deps.runPolicy?.tick(now); }
      catch (error) { log.warn('scheduler', 'run policy reconciliation failed', { error: String(error) }); }
      if (!this.running) return;
      const stopped = () => this.stopped || !this.running;
      await sweepMetaAgentHome(this, now, stopped);
      if (stopped()) return;
      sweepMemoryExtraction(this, now);
      // Age-based retention needs no new run to apply (a paused job's runs still expire).
      if (now - this.lastScheduledOnlySweepAt >= SCHEDULED_ONLY_SWEEP_MS) {
        this.lastScheduledOnlySweepAt = now;
        this.sweepScheduledOnly(() => pruneAllScheduledOnlyThreads({ now, activeNodeIds: this.activeNodeIds() }));
      }
      for (const job of this.repo.listScheduledJobs()) {
        if (job.nextRunAt === null || job.nextRunAt > now) break;
        if (this.activeCount() >= this.maxConcurrentRuns) break;
        const unavailable = !this.deps.workspaceExists(job.workspaceId) ? SKIP_REASONS.workspaceMissing
          : this.deps.workspaceArchived?.(job.workspaceId) ? SKIP_REASONS.workspaceArchived : null;
        if (unavailable) {
          // Keep the schedule moving so the job does not spin, and resumes once its workspace is back.
          this.skipOccurrence(job, unavailable, now);
          continue;
        }
        const held = this.heldByMetaAgentGuard(job);
        if (held) {
          this.skipOccurrence(job, held, now);
          continue;
        }
        // Held, not skipped: the job stays due and starts once a slot or the old claim frees up (its run then says how late).
        const result = this.launch(job, 'scheduled', now);
        if (!result.run && (result.reason === 'capacity' || result.reason === 'unresolved_execution' || result.reason === 'lease_lost')) break;
        if (!result.run) {
          // Still running (overlap) or claimed elsewhere: skip this occurrence.
          this.skipOccurrence(job, this.skipReasonFor(job.id, result.reason), now);
        }
      }
      await yieldToRequests();
      if (stopped()) return;
      if (this.deps.checkinLane) {
        try {
          this.deps.checkinLane.tick(this, now);
        } catch (error) {
          log.warn('scheduler', 'the check-in lane failed', { error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (this.deps.checkinLane) await yieldToRequests();
      if (stopped()) return;
      this.willCheckMaintenance = false;
      await this.maintenance.check(this.clock(), this.repo.listMaintenanceExecutions(), (record, manual) => {
        // Discovery is awaited: meanwhile the scheduler may have stopped, a run of this job ended (its
        // failure count, backoff or auto-pause is the next check's to read) or someone changed the job,
        // and the lease is renewed before a run starts on it.
        if (this.stopped || !this.running || !this.lease) return false;
        const current = this.repo.getJob(record.id)?.record;
        const startAt = this.clock();
        if (!current?.enabled || current.updatedAt !== record.updatedAt || !this.repo.renewLease(this.lease, startAt, this.leaseTtlMs)) return false;
        if (this.activeCount() >= this.maxConcurrentRuns || this.heldByMetaAgentGuard(current)
          || !maintenanceRuntimeAvailability(resolveBackgroundRuntime(current.ownerUserId ?? LOCAL_AGENT_OWNER_ID).runtimeId).available) return false;
        // A sign-in stop due for another try (maintenanceCoordinator.ts): the
        // run goes ahead unpaused, and its failure count, already past the
        // threshold, stops it again on one more failure.
        const retried = current.autoPaused;
        if (retried) this.repo.updateJob(current.id, { autoPaused: false });
        let started = false;
        try {
          started = !!this.launch(retried ? { ...current, autoPaused: false } : current, manual ? 'manual' : 'scheduled', startAt).run;
        } finally {
          if (retried && !started) this.repo.updateJob(current.id, { autoPaused: true });
        }
        return started;
      });
    } catch (error) {
      log.warn('scheduler', 'tick failed', { error: error instanceof Error ? error.message : String(error) });
    }
  }

  private rearm(): void {
    if (this.stopped || (!this.running && this.active.size === 0)) return;
    if (this.timer) clearTimeout(this.timer);
    let delay = Math.max(this.pollIntervalMs, 4 * this.lastTickMs);
    try {
      if (this.running && this.lease && this.activeCount() < this.maxConcurrentRuns) {
        const next = this.repo.listScheduledJobs()[0]?.nextRunAt ?? null;
        if (next !== null) delay = Math.min(delay, Math.max(MIN_TIMER_DELAY_MS, next - this.clock()));
      }
    } catch {
      // Keep the poll cadence if the database is busy.
    }
    if (this.soonAt !== null && this.running) delay = Math.min(delay, Math.max(1, this.soonAt - this.clock()));
    const maintenanceAt = this.maintenance.nextWakeAt();
    if (this.running && this.lease && maintenanceAt > this.clock()) {
      delay = Math.min(delay, Math.max(MIN_TIMER_DELAY_MS, maintenanceAt - this.clock()));
    }
    const heartbeat = Math.max(1, Math.floor(this.leaseTtlMs / 3));
    const dueAt = this.clock() + delay;
    const schedule = () => {
      const remaining = dueAt - this.clock();
      this.timer = setTimeout(() => {
        if (remaining > heartbeat && this.lease && !this.stopped) {
          try {
            if (this.repo.renewLease(this.lease, this.clock(), this.leaseTtlMs)) { schedule(); return; }
          } catch { /* The normal tick handles a busy database or lost ownership. */ }
        }
        void this.tick();
      }, Math.max(1, Math.min(remaining, heartbeat)));
      this.timer.unref?.();
    };
    schedule();
  }

  private activeCount(): number {
    let count = 0;
    for (const active of this.active.values()) if (!active.released && !active.checkin) count++;
    return count;
  }

  private acquireOwnership(now: number): boolean {
    const lease = this.repo.acquireLease(this.instanceId, now, this.leaseTtlMs);
    if (!lease || (this.lease && this.lease.generation !== lease.generation)) {
      for (const active of this.active.values()) this.loseOwnership(active, now);
    }
    this.lease = lease;
    if (!lease) return false;
    const interrupted = this.repo.interruptStaleRuns(lease, now);
    if (interrupted > 0) log.warn('scheduler', 'fenced runs from previous scheduler ownership', { interrupted });
    this.repo.reapExitedExecutions(lease, now);
    for (const released of this.repo.releaseExpiredExecutions(lease, now)) {
      log.warn('scheduler', 'released an unconfirmed execution after its time limit plus grace; the old process may still be running', {
        runId: released.runId, jobId: released.jobId, workspaceId: released.workspaceId,
        startedAt: new Date(released.acquiredAt).toISOString(), releasesAt: new Date(released.releasesAt).toISOString(),
      });
      const active = this.active.get(released.runId);
      if (active) {
        active.finalized = true;
        active.released = true;
        this.requestCancel(active);
      }
    }
    return true;
  }

  /** Ask the execution to stop for `cause`. A cause asked for earlier stays the outcome; returns the one that holds. */
  private requestStop(active: ActiveRun, cause: 'cancelled' | 'timed_out'): 'cancelled' | 'timed_out' {
    active.stopCause ??= cause;
    this.requestCancel(active);
    return active.stopCause;
  }

  private requestCancel(active: ActiveRun): void {
    active.controller.abort();
    if (active.handle && active.cancelledHandle !== active.handle) {
      active.cancelledHandle = active.handle;
      try { active.handle.cancel(); } catch { /* reservation remains until done settles */ }
    }
  }

  private loseOwnership(active: ActiveRun, now: number): void {
    active.finalized = true;
    this.requestCancel(active);
    try { this.repo.interruptExecution(active.run.id, active.lease, now); }
    catch (error) { log.warn('scheduler', 'could not fence lost execution', { runId: active.run.id, error: String(error) }); }
  }

  private nextAfterScheduledRun(job: ScheduledJobRecord, now: number): number | null {
    return computeNextRun(job.schedule, now);
  }

  /**
   * The due run does not start: the schedule moves on to the next one, and
   * the job's lastError says which run was skipped and why (skipNote), for
   * the Scheduled page and the log.
   */
  private skipOccurrence(job: ScheduledJobRecord, reason: string, now: number): void {
    if (this.deps.runPolicy?.owns(job)) this.deps.runPolicy.skipped(job, job.nextRunAt ?? now);
    const note = skipNote(job.schedule, job.nextRunAt, reason);
    this.repo.updateJob(job.id, { nextRunAt: this.nextAfterScheduledRun(job, now), lastError: note, updatedAt: now });
    log.info('scheduler', 'skipped a due run', { jobId: job.id, dueAt: job.nextRunAt, reason });
  }

  /** Why the claim of a due run came back empty (repository.claimRun), in skipNote's words. */
  private skipReasonFor(jobId: string, reason: NonNullable<RunAdmissionResult['reason']>): string {
    if (reason === 'missing') return SKIP_REASONS.jobDeleted;
    if (reason === 'not_due') return SKIP_REASONS.claimedElsewhere;
    // A running row: the last run goes on. Only a claim left: its execution has not confirmed it stopped.
    return this.repo.getJob(jobId)?.activeRunId ? SKIP_REASONS.stillRunning : SKIP_REASONS.unconfirmedStop;
  }

  /** A failed maintenance check on the profile a run would use now holds scheduled maintenance runs. */
  private heldByMetaAgentGuard(job: ScheduledJobRecord): string | null {
    const owner = job.ownerUserId ?? LOCAL_AGENT_OWNER_ID;
    if (getMaintenanceConfig(job.workspaceId, owner)?.jobId !== job.id) return null;
    const status = getMetaAgentGuardStatus('maintenance', () => resolveBackgroundRuntime(owner), owner);
    return status?.state === 'failed' ? metaAgentGuardStatusMessage(status) : null;
  }

  /** After a retry one managed maintenance run starts now; the others follow their schedule. */
  private retryHeldMaintenance(ownerKey: string): void {
    try {
      const job = this.repo.listMaintenanceExecutions().find((candidate) => {
        const owner = candidate.ownerUserId ?? LOCAL_AGENT_OWNER_ID;
        return metaAgentGuardOwnerKey(owner) === ownerKey && getMaintenanceConfig(candidate.workspaceId, owner)?.jobId === candidate.id;
      });
      if (!job) return;
      this.startNow(job.id);
      this.maintenance.wake();
    } catch (error) {
      log.warn('scheduler', 'could not start maintenance after a Meta agent retry', { error: error instanceof Error ? error.message : String(error) });
    }
  }

  /** `error` null: the run's turn succeeded, so it passed its check. Other errors leave the stored check as it is. */
  private recordMetaAgentCheck(job: ScheduledJobRecord, active: ActiveRun, error: unknown | null): void {
    // Automatic memory checks a different closed toolset; its result says nothing about Pages maintenance's.
    if (!active.runtimeProfile || active.memoryExtraction) return;
    const failure = error === null ? null : metaAgentGuardFailureOf(error);
    if (error !== null && !failure) return;
    try {
      recordMetaAgentGuardCheck({ toolset: 'maintenance', profile: active.runtimeProfile, failure,
        ownerUserId: job.ownerUserId ?? LOCAL_AGENT_OWNER_ID, now: this.clock() });
    } catch (dbError) {
      log.warn('scheduler', 'could not record the Meta agent check', { runId: active.run.id, error: String(dbError) });
    }
  }

  private launch(job: ScheduledJobRecord, trigger: ScheduledJobRunTrigger, now: number): RunAdmissionResult {
    if (!this.lease) return { run: null, reason: 'lease_lost' };
    const policy = this.deps.runPolicy?.owns(job) ? this.deps.runPolicy : undefined;
    if (policy?.held(job)) return { run: null, reason: 'not_due' };
    if (policy) job = policy.prepare(job);
    const policyNext = policy?.nextRunAt(job, now, trigger);
    const result = this.repo.claimRun({
      jobId: job.id,
      runId: `run-${randomUUID()}`,
      trigger, now,
      lease: this.lease,
      maxConcurrentRuns: this.maxConcurrentRuns,
      processExitStopsExecution: this.deps.executor.processExitStopsExecution === true,
      nextRunAt: policyNext !== undefined ? policyNext
        : job.executionKind === 'maintenance' ? null : trigger === 'scheduled' ? this.nextAfterScheduledRun(job, now) : undefined,
      requireDue: job.executionKind !== 'maintenance' && trigger === 'scheduled',
    });
    if (!result.run) return result;
    // A due run that came late (asleep, not running, or no free slot) still runs once; its run says how late.
    const late = lateNote(result.run, job.schedule);
    if (late) log.info('scheduler', 'starting a due run late', { jobId: job.id, runId: result.run.id, scheduledFor: result.run.scheduledFor, note: late });
    const active: ActiveRun = {
      run: result.run, lease: this.lease, controller: new AbortController(),
      jobId: job.id, handle: null, stopCause: null, finalized: false, executionEnded: false,
      ...(job.executionKind === 'maintenance' && isCheckinIdentityJob(job.id) ? { checkin: true } : {}),
    };
    this.active.set(result.run.id, active);
    void this.execute(job, active);
    this.rearm();
    return result;
  }

  private async execute(job: ScheduledJobRecord, active: ActiveRun): Promise<void> {
    const { run } = active;
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    let lifetime: Promise<ScheduledRunOutcome> | null = null;
    try {
      timeoutTimer = setTimeout(() => {
        if (active.finalized) return;
        // After a cancel the limit only bounds how long stopping may take; the cancel stays the outcome.
        const cause = this.requestStop(active, 'timed_out');
        this.repo.quarantineExecution(run.id, active.lease, this.clock(), 'Timed out; the execution has not confirmed it stopped');
        graceTimer = setTimeout(() => {
          this.finalize(active, cause, null,
            cause === 'timed_out' ? `Timed out after ${Math.round(job.timeoutSeconds / 60)} min` : 'Cancelled', this.clock());
        }, this.cancelGraceMs);
        graceTimer.unref?.();
      }, job.timeoutSeconds * 1000);
      timeoutTimer.unref?.();
      if (active.checkin) {
        // The Companion runs it (companion/checkinLane.ts): its own ephemeral session, no node of the run's.
        // A stop asked for (cancel, timeout, lost lease, shutdown) aborts the signal, which preempts the turn.
        const lane = this.deps.checkinLane;
        if (!lane) throw new Error('The check-in lane is not running');
        const done = lifetime = lane.run({ runId: run.id, signal: active.controller.signal, cancel: () => { this.cancelActiveRun(job.id); } })
          .then((outcome): ScheduledRunOutcome => outcome, (error: unknown): ScheduledRunOutcome => ({
            status: 'failed', summary: null, error: error instanceof Error ? error.message : String(error),
          }));
        const outcome = await done;
        if (active.finalized) return;
        const status: ScheduledJobRunStatus = active.stopCause ?? outcome.status;
        const error = status === 'timed_out' ? `Timed out after ${Math.round(job.timeoutSeconds / 60)} min`
          : status === 'failed' ? outcome.error ?? 'The check-in failed' : null;
        this.finalize(active, status, outcome.summary, error, this.clock());
        return;
      }
      const config = getMaintenanceConfig(job.workspaceId, job.ownerUserId ?? LOCAL_AGENT_OWNER_ID);
      const managedMaintenance = config?.jobId === job.id ? config : null;
      if (managedMaintenance && (job.conversationCursor == null || job.sessionMode !== 'fresh' || job.permissionMode !== 'trust'
        || job.notify || job.runtimeId !== managedMaintenance.runtimeId || job.providerId !== managedMaintenance.providerId
        || job.modelId !== managedMaintenance.modelId || job.reasoning !== managedMaintenance.reasoning
        || job.schedule.kind !== 'every' || job.schedule.everySeconds !== 60
        || job.enabled !== (managedMaintenance.enabled && !managedMaintenance.paused))) {
        throw new Error('Managed maintenance job no longer matches its restricted configuration');
      }
      if (managedMaintenance && (!managedMaintenance.enabled || managedMaintenance.paused)) {
        throw new Error('Workspace maintenance is paused');
      }
      if (!managedMaintenance && job.executionKind === 'maintenance' && isMemoryExtractionJob(job.id)) {
        active.memoryExtraction = true;
        const ownerUserId = job.ownerUserId ?? LOCAL_AGENT_OWNER_ID;
        // Resolved once per run, like maintenance: the Meta agent's runtime, model and credentials.
        const { followsGlobal: _followsGlobal, ...profile } = resolveBackgroundRuntime(ownerUserId);
        const availability = maintenanceRuntimeAvailability(profile.runtimeId);
        if (!availability.available) throw new Error(availability.reason ?? `Runtime "${profile.runtimeId}" is unavailable for automatic memory`);
        const direct = this.deps.memoryDirect?.supports(profile.runtimeId) === true;
        const plan = planMemoryExtractionRun({ jobId: job.id, workspaceId: job.workspaceId, ownerUserId, runId: run.id, now: this.clock(),
          manual: run.trigger === 'manual', direct });
        if (plan.kind === 'skip') {
          // Nothing to read, or held since discovery: no session, no model call, not a failure.
          this.finalize(active, 'succeeded', plan.summary, null, this.clock());
          return;
        }
        active.memoryRun = { id: plan.id, prompt: plan.prompt };
        active.memoryAnswered = true;
        active.runtimeProfile = profile;
        active.maintenanceConfigRevision = plan.configRevision;
        if (direct) {
          // Direct structured calls (and their repairs) answer the run: no node, no session. Several conversations, a few at once.
          const settled = await this.answerMemoryDirect(job, active, ownerUserId, profile, plan);
          if (active.finalized) return;
          this.finalize(active, settled.status, settled.summary, settled.error, this.clock());
          return;
        }
      }
      if (managedMaintenance) {
        const manual = run.trigger === 'manual';
        const plan = planHomeRun({ workspaceId: job.workspaceId, ownerUserId: job.ownerUserId ?? LOCAL_AGENT_OWNER_ID,
          jobId: job.id, runId: run.id, now: this.clock(), manual });
        if (plan?.kind === 'refuse') throw new Error(plan.error);
        // The owner's summary or the home's editor pass took this manual run: the workspace's own work follows it, manually too.
        if (manual && (plan?.kind === 'home-summary' || plan?.kind === 'home-edit')) this.maintenance.ask(job.id);
        if (plan) active.homeRun = plan;
        // A due watch check runs before conversation work; its interval counts from this start.
        else active.watchRun = planWatchRun({ workspaceId: job.workspaceId, ownerUserId: job.ownerUserId ?? LOCAL_AGENT_OWNER_ID,
          jobId: job.id, runId: run.id, now: this.clock() }) ?? undefined;
      }
      if (managedMaintenance) {
        // Resolved once per run: a settings change applies from the next run, never to this one.
        const { followsGlobal: _followsGlobal, ...profile } = resolveBackgroundRuntime(job.ownerUserId ?? LOCAL_AGENT_OWNER_ID);
        const availability = maintenanceRuntimeAvailability(profile.runtimeId);
        if (!availability.available) throw new Error(availability.reason ?? `Runtime "${profile.runtimeId}" is unavailable for maintenance`);
        active.runtimeProfile = profile;
        active.maintenanceConfigRevision = managedMaintenance.revision;
      }
      const cursor = active.homeRun || active.watchRun ? null : managedMaintenance?.completionCursor ?? job.conversationCursor;
      if (cursor != null) {
        const ownerUserId = job.ownerUserId ?? LOCAL_AGENT_OWNER_ID;
        if (managedMaintenance) {
          const currentCounter = conversationCompletionCounter(job.workspaceId);
          const completed = findTerminalMaintenancePlan({ workspaceId: job.workspaceId, ownerUserId, jobId: job.id,
            after: cursor, through: currentCounter });
          if (completed) {
            const authority = { workspaceId: job.workspaceId, ownerUserId, jobId: job.id, runId: active.run.id,
              claimedBy: this.instanceId, configRevision: managedMaintenance.revision };
            active.maintenancePlan = claimTerminalMaintenancePlan({ ...authority, planId: completed.id, now: this.clock() });
            active.maintenanceConfigRevision = managedMaintenance.revision;
            active.conversationBatch = { after: cursor, through: completed.through, totalTurns: completed.sources.length,
              byNode: [], turns: [], nextAfter: completed.through, hasMore: false };
            this.finalize(active, 'succeeded', 'Recovered completed maintenance plan', null, this.clock(), true);
            return;
          }
        }
        const queued = managedMaintenance ? listQueuedMaintenanceRequests(job.workspaceId, ownerUserId)[0] : undefined;
        const backlog = managedMaintenance ? listMaintenanceBacklog(job.workspaceId, ownerUserId) : null;
        const pending = !queued ? backlog?.plans.find((plan) => plan.state === 'routing' || plan.state === 'processing') : undefined;
        let page: ConversationUpdates;
        if ((queued || pending) && managedMaintenance) {
          const authority = { workspaceId: job.workspaceId, ownerUserId, jobId: job.id, runId: active.run.id,
            claimedBy: this.instanceId, configRevision: managedMaintenance.revision };
          const claimed = queued
            ? queued.kind === 'reconsider'
              ? claimQueuedMaintenanceReconsider({ ...authority, requestId: queued.requestId, now: this.clock() })
              : claimQueuedMaintenanceCatchup({ ...authority, requestId: queued.requestId, now: this.clock() })
            : claimMaintenancePlan({ ...authority, planId: pending!.id, now: this.clock() });
          active.maintenanceConfigRevision = managedMaintenance.revision;
          const plan = active.maintenancePlan = skipRemovedMaintenanceSources({ ...authority, planId: claimed.id, now: this.clock() });
          const feed = readConversationUpdates({ workspaceId: job.workspaceId, ownerUserId, backendConnectionId: 'local' },
            // The maintenance reader fetches source messages from durable descriptors, including oversized turns.
            { after: plan.after, through: plan.through, includeMessages: false, limit: 100 }, { includeAgentRunWakes: true });
          const turns = readablePlanTurns(plan, feed, queued
            ? 'A reconsidered conversation source is no longer readable; progress retained'
            : 'A pending maintenance source is no longer readable; progress retained');
          page = { ...feed, after: cursor, through: cursor, totalTurns: turns.length, turns,
            nextAfter: cursor, hasMore: false };
          if (maintenancePlanIsTerminal(plan.id, ownerUserId)) {
            // Every source left was removed by the user: the batch completes without a session.
            const nextAfter = plan.after === cursor && !plan.reconsiderOfPlanId ? plan.through : cursor;
            active.conversationBatch = { ...page, through: nextAfter, totalTurns: 0, turns: [], nextAfter };
            this.finalize(active, 'succeeded', 'Skipped conversations that were deleted or archived', null, this.clock(), true);
            return;
          }
        } else {
          page = readConversationUpdates({ workspaceId: job.workspaceId,
            ownerUserId, backendConnectionId: 'local' }, { after: cursor, includeMessages: !managedMaintenance },
            { includeAgentRunWakes: !!managedMaintenance });
        }
        active.conversationBatch = page;
        if (!page.turns.length) {
          if (managedMaintenance && !active.maintenancePlan && page.nextAfter > cursor) {
            active.maintenancePlan = createMaintenancePlan({ workspaceId: job.workspaceId,
              ownerUserId: job.ownerUserId ?? LOCAL_AGENT_OWNER_ID, jobId: job.id, runId: active.run.id,
              claimedBy: this.instanceId, configRevision: managedMaintenance.revision,
              after: cursor, through: page.nextAfter, now: this.clock() });
          }
          this.finalize(active, 'succeeded', 'No new conversation turns', null, this.clock(), true);
          return;
        }
        if (!managedMaintenance && page.turns.some(turn => turn.contentTooLarge || turn.contentUnavailable)) {
          throw new Error(`Conversation input ${page.turns[0].turnId} is too large or unavailable; progress retained`);
        }
        if (managedMaintenance && !active.maintenancePlan && page.turns.length) {
          const authority = { workspaceId: job.workspaceId, ownerUserId: job.ownerUserId ?? LOCAL_AGENT_OWNER_ID, jobId: job.id,
            runId: active.run.id, claimedBy: this.instanceId, configRevision: managedMaintenance.revision };
          active.maintenancePlan = createMaintenancePlan({ ...authority, after: page.after, through: page.nextAfter, now: this.clock() });
        }
      }
      const homeRun = active.homeRun;
      const watchRun = active.watchRun;
      const ownerUserId = job.ownerUserId ?? LOCAL_AGENT_OWNER_ID;
      // The workspace's instructions join every run that writes this workspace; the Spaces Home summary spans all of them.
      const memoryRun = active.memoryRun;
      const prompt = memoryRun ? memoryRun.prompt : watchRun ? watchRun.prompt
        : homeRun?.kind === 'home-summary' ? homeRun.prompt
          : managedMaintenance ? withWorkspaceInstructions(homeRun?.prompt ?? job.prompt, job.workspaceId, ownerUserId)
            : job.prompt;
      const boundRun = homeRun ?? watchRun ?? memoryRun;
      const handle = await this.deps.executor.start(prompt === job.prompt ? job : { ...job, prompt }, run, {
        onAttention: (kind) => this.onAttention(job, active, kind),
        signal: active.controller.signal,
        isCurrent: () => !active.finalized && !active.controller.signal.aborted
          && this.repo.ownsRun(run.id, active.lease),
        conversationBatch: active.conversationBatch,
        ...(active.runtimeProfile ? { runtimeProfile: active.runtimeProfile } : {}),
        ...(boundRun && active.maintenanceConfigRevision !== undefined ? { maintenanceContext: {
          workspaceId: job.workspaceId, ownerUserId, jobId: job.id,
          runId: run.id, claimedBy: this.instanceId, configRevision: active.maintenanceConfigRevision,
          planId: boundRun.id, sources: [],
        } } : {}),
        ...(!boundRun && active.maintenancePlan && active.maintenanceConfigRevision !== undefined ? { maintenanceContext: {
          workspaceId: job.workspaceId, ownerUserId: job.ownerUserId ?? LOCAL_AGENT_OWNER_ID, jobId: job.id,
          runId: run.id, claimedBy: this.instanceId, configRevision: active.maintenanceConfigRevision,
          planId: active.maintenancePlan.id,
          sources: active.maintenancePlan.sources.filter((source) => source.state !== 'skipped')
            .map((source) => ({ sourceTurnId: source.sourceTurnId, evidence: source.evidence, manifest: [] })),
        } } : {}),
      });
      active.handle = handle;
      const done = lifetime = handle.done.catch((error: unknown): ScheduledRunOutcome => ({
        status: 'failed', summary: null, error: error instanceof Error ? error.message : String(error),
      }));
      if (!active.finalized && !this.repo.ownsRun(run.id, active.lease)) this.loseOwnership(active, this.clock());
      if (active.finalized || active.controller.signal.aborted) {
        this.requestCancel(active);
      } else {
        const target = { nodeId: handle.nodeId, treeId: handle.treeId, turnId: handle.turnId };
        const attached = this.repo.attachRunTarget(run.id, target, active.lease,
          job.sessionMode === 'persistent' ? handle.nodeId : undefined);
        if (!attached) this.loseOwnership(active, this.clock());
        else {
          active.run = { ...run, ...target };
          if (this.repo.ownsLease(active.lease)) this.publish('started', job, active.run);
          else this.loseOwnership(active, this.clock());
        }
      }
      // Even after timeout, deletion, shutdown or ownership loss we await the
      // actual handle. A requested cancellation never releases admission.
      const completed = await done;
      const outcome = this.deps.runPolicy?.owns(job) ? this.deps.runPolicy.settle(completed) : completed;
      active.outcome = outcome;
      if (outcome.status !== 'cancelled') this.recordMetaAgentCheck(job, active, outcome.status === 'succeeded' ? null : outcome.error);
      if (active.finalized) return;
      let status: ScheduledJobRunStatus = active.stopCause
        ?? (outcome.status === 'cancelled' ? 'failed' : outcome.status);
      let error = status === 'timed_out' ? `Timed out after ${Math.round(job.timeoutSeconds / 60)} min`
        : status === 'cancelled' ? 'Cancelled'
          : status === 'failed' ? outcome.error ?? 'The agent stopped before finishing' : null;
      let summary = outcome.summary;
      if (active.homeRun) {
        const settled = settleHomeRun({ id: active.homeRun.id, ownerUserId: job.ownerUserId ?? LOCAL_AGENT_OWNER_ID,
          status, error, turnId: handle.turnId, now: this.clock() });
        status = settled.status;
        error = settled.error;
        summary = settled.summary ?? summary;
      }
      if (active.watchRun) {
        const settled = settleWatchRun({ id: active.watchRun.id, ownerUserId: job.ownerUserId ?? LOCAL_AGENT_OWNER_ID,
          status, error, turnId: handle.turnId, now: this.clock() });
        status = settled.status;
        error = settled.error;
        summary = settled.summary ?? summary;
      }
      if (active.memoryRun) {
        // Commits the staged memory_extract answer and the cursor together; the reply never settles it.
        const settled = settleMemoryExtractionRun({ id: active.memoryRun.id, ownerUserId: job.ownerUserId ?? LOCAL_AGENT_OWNER_ID,
          status, error, turnId: handle.turnId, claimedBy: this.instanceId, now: this.clock() });
        status = settled.status;
        error = settled.error;
        summary = settled.summary ?? summary;
      }
      const page = active.conversationBatch;
      let consumed = false;
      if (page && status === 'succeeded') {
        if (active.maintenancePlan && active.maintenanceConfigRevision !== undefined) {
          const ownerUserId = job.ownerUserId ?? LOCAL_AGENT_OWNER_ID;
          consumed = !active.attentionRequested && maintenancePlanIsTerminal(active.maintenancePlan.id, ownerUserId);
          // Pages left for conversations editing them are not a failure: the plan resumes after their turns end.
          const deferred = !consumed && !active.attentionRequested
            ? maintenancePlanWaitsOnEditLeases(active.maintenancePlan.id, ownerUserId, this.clock(), active.run.id) : null;
          if (deferred?.waiting) {
            summary = `Waiting for a conversation to finish editing ${deferred.pages === 1 ? '1 page' : `${deferred.pages} pages`}; progress retained`;
          } else if (!consumed) { status = 'failed'; error = 'Maintenance plan has unfinished source decisions; progress retained'; }
        } else {
          const handled = new Set(outcome.conversationHandledTurnIds ?? []);
          consumed = !active.attentionRequested && handled.size === page.turns.length && page.turns.every(turn => handled.has(turn.turnId));
          if (!consumed) { status = 'failed'; error = 'Conversation batch was not fully confirmed; progress retained'; }
        }
      }
      this.finalize(active, status, summary, error, this.clock(), consumed);
    } catch (error) {
      if (active.handle) {
        this.requestCancel(active);
        this.repo.quarantineExecution(run.id, active.lease, this.clock(), 'Run setup failed; the execution has not confirmed it stopped');
      }
      const message = error instanceof Error ? error.message : String(error);
      active.outcome = { status: 'failed', summary: null, error: message, errorCode: providerTurnErrorCode(error) };
      this.recordMetaAgentCheck(job, active, error ?? message);
      if (!active.finalized && !this.repo.ownsRun(run.id, active.lease)) this.loseOwnership(active, this.clock());
      // A run stopped from outside (shutdown, lost ownership) is not the agent's failure: as after
      // setup, its home, watch or memory row is left for the next run's stale sweep. A timeout still counts.
      if (!active.finalized || active.stopCause === 'timed_out') {
        const ownerUserId = job.ownerUserId ?? LOCAL_AGENT_OWNER_ID;
        if (active.homeRun) failHomeRun(active.homeRun.id, ownerUserId, message, this.clock(), error);
        if (active.watchRun) failWatchRun(active.watchRun.id, ownerUserId, message, this.clock(), active.stopCause !== 'cancelled');
        if (active.memoryRun) failMemoryExtractionRun(active.memoryRun.id, ownerUserId, message, this.clock(), active.stopCause === 'cancelled');
      }
      if (!active.finalized) {
        log.warn('scheduler', 'scheduled run could not start', { jobId: job.id, runId: run.id, error: message });
        const status = active.stopCause ?? 'failed';
        this.finalize(active, status, null, message, this.clock());
      }
    } finally {
      if (lifetime) await lifetime;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (graceTimer) clearTimeout(graceTimer);
      // start() must reject only after it has cleaned up any executor it created.
      // A returned handle must keep done pending until real execution ends.
      active.executionEnded = true;
      this.releaseEndedExecution(active);
      // Automatic memory reads one conversation per session run: the next one waiting starts about a second later,
      // not at the next poll. Only after a run that asked a model, so a run with nothing to read cannot spin.
      if (active.memoryAnswered) this.soonAt = Math.min(this.soonAt ?? Number.POSITIVE_INFINITY, this.clock() + MIN_TIMER_DELAY_MS);
      this.rearm();
    }
  }

  /**
   * An automatic memory run answered with direct structured calls: the
   * planned batch, then more due conversations of the workspace, each a batch
   * of its own planned as a call frees up (planMemoryExtractionRun leaves out
   * those this run reads), up to MEMORY_EXTRACTION_LIMITS
   * conversationsPerExecution, directConcurrency at once. Each batch settles
   * on its own, checking its conversation's position and this run's lease as
   * it commits; once the run is stopped (cancelled, timed out, its lease
   * lost) nothing more is planned, and what still answers settles as
   * stopped. A profile rebuild answers alone.
   */
  private async answerMemoryDirect(job: ScheduledJobRecord, active: ActiveRun, ownerUserId: string, profile: MemoryDirectRun['profile'],
    first: Extract<ExtractionPlan, { kind: 'run' }>): Promise<SettledExtraction> {
    const claimed = new Set<string>(first.nodeId ? [first.nodeId] : []);
    const stopped = () => active.finalized || active.stopCause !== null || active.controller.signal.aborted;
    const next = (): Extract<ExtractionPlan, { kind: 'run' }> | null => {
      if (!first.nodeId || claimed.size >= MEMORY_EXTRACTION_LIMITS.conversationsPerExecution || stopped()) return null;
      try {
        const plan = planMemoryExtractionRun({ jobId: job.id, workspaceId: job.workspaceId, ownerUserId, runId: active.run.id,
          now: this.clock(), manual: active.run.trigger === 'manual', direct: true, exclude: claimed });
        if (plan.kind !== 'run' || !plan.nodeId) return null;
        claimed.add(plan.nodeId);
        return plan;
      } catch (error) {
        log.warn('scheduler', 'automatic memory: no further conversation was planned', { jobId: job.id, error: error instanceof Error ? error.message : String(error) });
        return null;
      }
    };
    const results: SettledExtraction[] = [];
    const answerFrom = async (start: Extract<ExtractionPlan, { kind: 'run' }>): Promise<void> => {
      for (let plan: Extract<ExtractionPlan, { kind: 'run' }> | null = start; plan; plan = next()) {
        const answer = await this.deps.memoryDirect!.answer({ runId: plan.id, ownerUserId, profile, system: plan.system, prompt: plan.prompt,
          signal: active.controller.signal });
        // A stop the scheduler asked for is the outcome, the first cause asked for (requestStop).
        const status = active.stopCause ?? answer.status;
        const error = status === 'timed_out' ? `Timed out after ${Math.round(job.timeoutSeconds / 60)} min` : status === 'cancelled' ? 'Cancelled' : answer.error;
        results.push(settleMemoryExtractionRun({ id: plan.id, ownerUserId, status, error, turnId: null, reportedTokens: answer.tokens ?? 0,
          claimedBy: this.instanceId, now: this.clock() }));
      }
    };
    const starts = [first];
    for (let slot = 1; slot < MEMORY_EXTRACTION_LIMITS.directConcurrency; slot += 1) {
      const plan = next();
      if (!plan) break;
      starts.push(plan);
    }
    // Every batch settles before the run ends; a settle that threw fails the run once the others are done.
    const thrown = (await Promise.allSettled(starts.map(answerFrom))).find((outcome) => outcome.status === 'rejected');
    if (thrown) throw (thrown as PromiseRejectedResult).reason;
    return combineSettledExtractions(results);
  }

  private releaseEndedExecution(active: ActiveRun): void {
    this.maintenance.wake();
    try {
      this.repo.releaseExecution(active.run.id, active.lease);
      this.active.delete(active.run.id);
    } catch (error) {
      log.warn('scheduler', 'could not release execution reservation', { runId: active.run.id, error: String(error) });
      try { this.repo.quarantineExecution(active.run.id, active.lease, this.clock(), 'Execution ended but its reservation could not be cleared; waiting for scheduler recovery'); }
      catch { /* Retain the in-memory end acknowledgment and retry next tick. */ }
    }
  }

  private onAttention(job: ScheduledJobRecord, active: ActiveRun, kind: 'approval' | 'input'): void {
    if (active.finalized) return;
    if (this.deps.runPolicy?.owns(job)) return;
    active.attentionRequested = true;
    try {
      if (!this.repo.markAttention(active.run.id, kind, active.lease)) {
        this.loseOwnership(active, this.clock());
        return;
      }
    } catch {
      return;
    }
    if (!this.repo.ownsLease(active.lease)) { this.loseOwnership(active, this.clock()); return; }
    // The attention service turns it into a record, and wakes a quit app for it (services/attention).
    this.publish('attention', job, active.run, kind);
  }

  private finalize(
    active: ActiveRun,
    status: Exclude<ScheduledJobRunStatus, 'running'>,
    summary: string | null,
    error: string | null,
    now: number,
    consumed = false,
  ): void {
    if (active.finalized) return;
    if (!this.repo.ownsRun(active.run.id, active.lease)) {
      this.loseOwnership(active, now);
      return;
    }
    active.finalized = true;
    let job: ScheduledJobRecord | null = null;
    let finished = false;
    try {
      job = this.repo.getJob(active.jobId)?.record ?? null;
      const policy = job && this.deps.runPolicy?.owns(job) ? this.deps.runPolicy : undefined;
      const notify = !policy && !!job?.notify && (status === 'succeeded' || status === 'failed' || status === 'timed_out')
        && !(consumed && active.conversationBatch?.totalTurns === 0);
      finished = this.repo.finishRun(active.run.id, active.lease, { status, finishedAt: now, summary, error, notify,
        ...(policy && job ? { afterFinish: (run: ScheduledJobRunRecord) => {
          this.repo.updateJob(job!.id, policy.finished(job!, run, now, active.outcome?.report, active.outcome?.errorCode));
        } } : {}),
        ...(consumed && active.conversationBatch ? { conversationProgress: {
          after: active.conversationBatch.after, nextAfter: active.conversationBatch.nextAfter,
          workspaceId: active.run.workspaceId, claimedBy: this.instanceId,
          ...(active.maintenanceConfigRevision !== undefined ? { maintenanceConfigRevision: active.maintenanceConfigRevision,
            maintenancePlanId: active.maintenancePlan?.id ?? null,
            maintenanceOwnerUserId: job?.ownerUserId ?? LOCAL_AGENT_OWNER_ID } : {}),
        } } : {}),
      });
      const stored = this.repo.getRun(active.run.id);
      if (stored) { status = stored.status as Exclude<ScheduledJobRunStatus, 'running'>; error = stored.error; }
    } catch (dbError) {
      log.warn('scheduler', 'could not record run result', { runId: active.run.id, error: (dbError as Error).message });
      return;
    }
    if (!finished || !job) return;
    if (this.deps.runPolicy?.owns(job)) {
      this.repo.pruneRuns(job.id);
      this.publish('finished', { ...job, notify: false }, this.repo.getRun(active.run.id)!);
      this.rearm();
      return;
    }

    // A job's own run that met a usage limit or an expired sign-in is not its failure, as a Stop
    // (cancelled) is not: neither counts toward the auto-pause. Maintenance keeps counting them, as
    // its sign-in retry and backoff read the count (maintenanceCoordinator.ts).
    const exempt = job.executionKind !== 'maintenance' && stopIsNotJobFailure(error);
    const failed = (status === 'failed' || status === 'timed_out') && !exempt;
    const failures = status === 'succeeded' ? 0 : failed ? job.consecutiveFailures + 1 : job.consecutiveFailures;
    // A check-in never pauses its lane: each one stands alone, and the planner's retry spaces them (P6).
    const pauseNow = failed && !active.checkin && !job.autoPaused && failures >= SCHEDULED_JOB_LIMITS.autoPauseThreshold;
    // A skip written while this run ran (the next due run found it still running) stays beside its success.
    const skippedMeanwhile = isSkipNote(job.lastError) && job.updatedAt >= active.run.startedAt;
    const update: JobUpdate = {
      lastStatus: status,
      lastError: status === 'succeeded' ? (skippedMeanwhile ? job.lastError : null) : error,
      consecutiveFailures: failures,
      updatedAt: now,
    };
    if (pauseNow) {
      update.autoPaused = true;
      update.lastError = `${error ?? 'Run failed'}. Paused after ${failures} failed runs in a row.`;
    }
    if (job.schedule.kind === 'at' && active.run.trigger === 'scheduled') {
      update.enabled = false;
      update.nextRunAt = null;
    }
    try {
      if (!this.repo.updateFinishedJob(active.run.id, active.lease, update)) return;
      this.repo.pruneRuns(job.id);
      if (job.visibility === 'scheduled') {
        const jobId = job.id;
        this.sweepScheduledOnly(() => pruneScheduledOnlyThreads(jobId, { now, activeNodeIds: this.activeNodeIds() }));
      }
    } catch (dbError) {
      log.warn('scheduler', 'could not update job after run', { jobId: job.id, error: (dbError as Error).message });
    }
    const latestRun = this.repo.getRun(active.run.id) ?? { ...active.run, status, finishedAt: now, summary, error };
    if (!this.repo.ownsLease(active.lease)) return;
    this.publish('finished', { ...job, notify: job.notify && !(consumed && active.conversationBatch?.totalTurns === 0) }, latestRun);
    this.rearm();
  }

  private eventFor(
    phase: ScheduledJobRunEventPhase,
    job: ScheduledJobRecord,
    run: ScheduledJobRunRecord,
    attention?: 'approval' | 'input',
  ): ScheduledJobRunEvent {
    return {
      phase,
      runId: run.id,
      jobId: job.id,
      jobName: job.name,
      workspaceId: run.workspaceId,
      nodeId: run.nodeId,
      treeId: run.treeId,
      status: run.status,
      summary: run.summary,
      error: run.error,
      notify: job.notify,
      ...(attention ? { attention } : {}),
      ...(isScheduledOnlyThread(run.nodeId) ? { scheduledOnly: true } : {}),
      at: run.finishedAt ?? this.clock(),
    };
  }

  private publish(
    phase: ScheduledJobRunEventPhase,
    job: ScheduledJobRecord,
    run: ScheduledJobRunRecord,
    attention?: 'approval' | 'input',
  ): void {
    this.deps.events.publish(this.eventFor(phase, job, run, attention));
  }
}
