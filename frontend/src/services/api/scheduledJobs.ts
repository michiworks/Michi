import type {
  ScheduledJobBlockedExecution,
  ScheduledJobDto,
  ScheduledJobInput,
  ScheduledJobPatch,
  ScheduledJobPreviewResponse,
  ScheduledJobRunDto,
  ScheduledJobRunEvent,
  ScheduledJobSchedule,
  ScheduledJobSettings,
  ScheduledJobsChangedEvent,
  ScheduledJobsListResponse,
  ScheduledJobsSchedulerStatus,
} from 'michi-shared';
import { backendApiBase, backendConnectionIdForWorkspace, isLocalConnectionId, LOCAL_BACKEND_CONNECTION_ID } from '../../config/backendConnections';
import { backendEntityId, entityConnectionId, serverEntityId } from '../../config/backendIdentity';
import { backendFetch } from './backendRequest';

/*
 * Each machine runs its own jobs. In the renderer a remote job's references
 * (job, run, workspace, thread) carry its connection (`remote:<connection>:<id>`),
 * so every call below goes to the machine that owns the id it is given.
 */

function base(connectionId: string): string {
  return `${backendApiBase(connectionId)}/scheduled-jobs`;
}

/** The URL of `/scheduled-jobs/<prefix><id>` on the id's own machine. */
function at(id: string, prefix = ''): { connectionId: string; url: string } {
  const connectionId = entityConnectionId(id);
  return { connectionId, url: `${base(connectionId)}/${prefix}${encodeURIComponent(serverEntityId(id, connectionId))}` };
}

function request(connectionId: string, url: string, init?: RequestInit): Promise<Response> {
  if (!isLocalConnectionId(connectionId)) return backendFetch(url, init, { mapPayload: false });
  return init ? fetch(url, init) : fetch(url);
}

async function json<T>(response: Response, operation: string): Promise<T> {
  if (response.status === 204) return undefined as T;
  const body: unknown = await response.json().catch((error: unknown) => {
    // A remote connection that changed mid-read: its answer belongs to no one.
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return null;
  });
  if (!response.ok) {
    const message = body && typeof body === 'object' && 'error' in body && typeof (body as { error: unknown }).error === 'string'
      ? (body as { error: string }).error
      : `${operation} failed: ${response.status}`;
    throw new Error(message);
  }
  return body as T;
}

const jsonHeaders = { 'Content-Type': 'application/json' };

function scoped<T extends string | null | undefined>(connectionId: string, id: T): T {
  return (typeof id === 'string' && id ? backendEntityId(connectionId, id) : id) as T;
}

function scopeJob(connectionId: string, job: ScheduledJobDto): ScheduledJobDto {
  if (isLocalConnectionId(connectionId)) return job;
  return {
    ...job,
    id: scoped(connectionId, job.id),
    workspaceId: scoped(connectionId, job.workspaceId),
    activeRunId: scoped(connectionId, job.activeRunId),
    persistentNodeId: scoped(connectionId, job.persistentNodeId),
  };
}

function scopeRun(connectionId: string, run: ScheduledJobRunDto): ScheduledJobRunDto {
  if (isLocalConnectionId(connectionId)) return run;
  return {
    ...run,
    id: scoped(connectionId, run.id),
    jobId: scoped(connectionId, run.jobId),
    workspaceId: scoped(connectionId, run.workspaceId),
    nodeId: scoped(connectionId, run.nodeId),
    treeId: scoped(connectionId, run.treeId),
  };
}

function scopeBlocked(connectionId: string, execution: ScheduledJobBlockedExecution): ScheduledJobBlockedExecution {
  return {
    ...execution,
    runId: scoped(connectionId, execution.runId),
    jobId: scoped(connectionId, execution.jobId),
    workspaceId: scoped(connectionId, execution.workspaceId),
  };
}

function scopeScheduler(connectionId: string, scheduler: ScheduledJobsSchedulerStatus): ScheduledJobsSchedulerStatus {
  if (isLocalConnectionId(connectionId) || !scheduler?.blockedExecutions) return scheduler;
  return { ...scheduler, blockedExecutions: scheduler.blockedExecutions.map(execution => scopeBlocked(connectionId, execution)) };
}

/**
 * A remote feed's run frame, its job and run ids scoped like the rest of it
 * (the feed already scopes workspace, thread and tree ids).
 */
export function scopeScheduledJobRunEvent(connectionId: string, event: ScheduledJobRunEvent): ScheduledJobRunEvent {
  if (isLocalConnectionId(connectionId)) return event;
  return { ...event, runId: scoped(connectionId, event.runId), jobId: scoped(connectionId, event.jobId), workspaceId: scoped(connectionId, event.workspaceId) };
}

export function scopeScheduledJobsChangedEvent(connectionId: string, event: ScheduledJobsChangedEvent): ScheduledJobsChangedEvent {
  if (isLocalConnectionId(connectionId)) return event;
  return { ...event, jobId: scoped(connectionId, event.jobId), workspaceId: scoped(connectionId, event.workspaceId) };
}

function serverInput<T extends { workspaceId?: string }>(connectionId: string, input: T): T {
  return input.workspaceId === undefined ? input : { ...input, workspaceId: serverEntityId(input.workspaceId, connectionId) };
}

export async function listScheduledJobs(connectionId: string = LOCAL_BACKEND_CONNECTION_ID, signal?: AbortSignal): Promise<ScheduledJobsListResponse> {
  const result = await json<ScheduledJobsListResponse>(await request(connectionId, base(connectionId), { signal }), 'listScheduledJobs');
  if (isLocalConnectionId(connectionId)) return result;
  return { jobs: result.jobs.map(job => scopeJob(connectionId, job)), scheduler: scopeScheduler(connectionId, result.scheduler) };
}

/** Created on the machine that holds the job's workspace. */
export async function createScheduledJob(input: ScheduledJobInput): Promise<ScheduledJobDto> {
  const connectionId = backendConnectionIdForWorkspace(input.workspaceId);
  const created = await json<ScheduledJobDto>(await request(connectionId, base(connectionId), {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify(serverInput(connectionId, input)),
  }), 'createScheduledJob');
  return scopeJob(connectionId, created);
}

export async function updateScheduledJob(id: string, patch: ScheduledJobPatch): Promise<ScheduledJobDto> {
  const { connectionId, url } = at(id);
  if (patch.workspaceId !== undefined && backendConnectionIdForWorkspace(patch.workspaceId) !== connectionId) {
    throw new Error('A job stays on the machine it was made on');
  }
  return scopeJob(connectionId, await json<ScheduledJobDto>(await request(connectionId, url, {
    method: 'PATCH', headers: jsonHeaders, body: JSON.stringify(serverInput(connectionId, patch)),
  }), 'updateScheduledJob'));
}

export async function deleteScheduledJob(id: string): Promise<void> {
  const { connectionId, url } = at(id);
  await json(await request(connectionId, url, { method: 'DELETE' }), 'deleteScheduledJob');
}

export async function runScheduledJobNow(id: string): Promise<ScheduledJobRunDto> {
  const { connectionId, url } = at(id);
  return scopeRun(connectionId, await json<ScheduledJobRunDto>(await request(connectionId, `${url}/run`, { method: 'POST' }), 'runScheduledJobNow'));
}

export async function cancelScheduledJobRun(id: string): Promise<{ cancelled: boolean }> {
  const { connectionId, url } = at(id);
  return json(await request(connectionId, `${url}/cancel`, { method: 'POST' }), 'cancelScheduledJobRun');
}

/** Explicit recovery, on the run's machine, after the previous process and agent have stopped. */
export async function confirmScheduledExecutionStopped(runId: string): Promise<{ released: true }> {
  const { connectionId, url } = at(runId, 'executions/');
  return json(await request(connectionId, `${url}/confirm-stopped`, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({ executionStopped: true }),
  }), 'confirmScheduledExecutionStopped');
}

export async function listScheduledJobRuns(id: string, signal?: AbortSignal): Promise<ScheduledJobRunDto[]> {
  const { connectionId, url } = at(id);
  const body = await json<{ runs: ScheduledJobRunDto[] }>(await request(connectionId, `${url}/runs`, { signal }), 'listScheduledJobRuns');
  return body.runs.map(run => scopeRun(connectionId, run));
}

export async function getScheduledJobRun(runId: string, signal?: AbortSignal): Promise<ScheduledJobRunDto> {
  const { connectionId, url } = at(runId, 'runs/');
  return scopeRun(connectionId, await json<ScheduledJobRunDto>(await request(connectionId, url, { signal }), 'getScheduledJobRun'));
}

/** Show a Scheduled-only run's thread among its workspace's conversations; returns the run as it is now. */
export async function moveScheduledRunToWorkspace(runId: string): Promise<ScheduledJobRunDto> {
  const { connectionId, url } = at(runId, 'runs/');
  return scopeRun(connectionId, await json<ScheduledJobRunDto>(
    await request(connectionId, `${url}/move-to-workspace`, { method: 'POST' }), 'moveScheduledRunToWorkspace'));
}

/** Read by the machine that will run the job. */
export async function previewScheduledJobSchedule(schedule: ScheduledJobSchedule, signal?: AbortSignal,
  connectionId: string = LOCAL_BACKEND_CONNECTION_ID): Promise<ScheduledJobPreviewResponse> {
  return json(await request(connectionId, `${base(connectionId)}/preview`, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({ schedule }), signal,
  }), 'previewScheduledJobSchedule');
}

export async function getScheduledJobSettings(connectionId: string = LOCAL_BACKEND_CONNECTION_ID): Promise<ScheduledJobSettings> {
  return json(await request(connectionId, `${base(connectionId)}/settings`), 'getScheduledJobSettings');
}

/** This computer's settings. Saves only the named fields; returns every setting as saved. */
export async function updateScheduledJobSettings(patch: Partial<ScheduledJobSettings>): Promise<ScheduledJobSettings> {
  return json(await fetch(`${base(LOCAL_BACKEND_CONNECTION_ID)}/settings`, {
    method: 'PATCH', headers: jsonHeaders, body: JSON.stringify(patch),
  }), 'updateScheduledJobSettings');
}
