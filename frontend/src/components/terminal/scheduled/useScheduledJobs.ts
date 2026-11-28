import React from 'react';
import type { ScheduledJobDto, ScheduledJobsSchedulerStatus } from 'michi-shared';
import { listScheduledJobs } from '../../../services/api/scheduledJobs';
import { entityConnectionId } from '../../../config/backendIdentity';
import { SCHEDULED_JOB_RUN_WINDOW_EVENT, SCHEDULED_JOBS_CHANGED_WINDOW_EVENT } from '../../../state/scheduledRunNotice';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../../config/backendConnections';
import { BACKEND_CONNECTION_READY, backendConnectionUnavailable } from '../../../config/backendConnectionState';

const POLL_MS = 15_000;

/** One machine's jobs, as its own backend last listed them. */
export interface ScheduledMachineJobs {
  connectionId: string;
  jobs: ScheduledJobDto[];
  scheduler: ScheduledJobsSchedulerStatus | null;
  /** Its first read has not answered yet. */
  loading: boolean;
  error: string | null;
  /** The backend has no scheduler (cloud server or an older backend). */
  unavailable: boolean;
}

export interface ScheduledJobsState {
  /** Every listed machine's jobs. */
  jobs: ScheduledJobDto[];
  /** This computer's scheduler and read state. */
  scheduler: ScheduledJobsSchedulerStatus | null;
  loading: boolean;
  error: string | null;
  unavailable: boolean;
  /** This computer first, then each remote connection a view asked for. */
  machines: ScheduledMachineJobs[];
}

interface Entry {
  machine: ScheduledMachineJobs;
  updatedAt: number;
  generation: number;
  inFlight: Promise<void> | null;
  refreshAgain: boolean;
  /** Views asking for this remote connection; this computer is always listed. */
  wanted: number;
}

const machineInitial = (connectionId: string): ScheduledMachineJobs => ({
  connectionId, jobs: [], scheduler: null, loading: true, error: null, unavailable: false,
});
const INITIAL: ScheduledJobsState = {
  jobs: [], scheduler: null, loading: true, error: null, unavailable: false, machines: [machineInitial(LOCAL_BACKEND_CONNECTION_ID)],
};
const NO_REMOTES: readonly string[] = [];

let entries = new Map<string, Entry>();
let state = INITIAL;
const listeners = new Set<() => void>();
let stop: (() => void) | null = null;

function entryFor(connectionId: string): Entry {
  let entry = entries.get(connectionId);
  if (!entry) {
    entry = { machine: machineInitial(connectionId), updatedAt: 0, generation: 0, inFlight: null, refreshAgain: false, wanted: 0 };
    entries.set(connectionId, entry);
  }
  return entry;
}
entryFor(LOCAL_BACKEND_CONNECTION_ID);

const listed = (entry: Entry) => entry.machine.connectionId === LOCAL_BACKEND_CONNECTION_ID || entry.wanted > 0;

function publish() {
  const machines = [...entries.values()].filter(listed).map(entry => entry.machine);
  const local = entryFor(LOCAL_BACKEND_CONNECTION_ID).machine;
  state = {
    jobs: machines.flatMap(machine => machine.jobs),
    scheduler: local.scheduler, loading: local.loading, error: local.error, unavailable: local.unavailable,
    machines,
  };
  for (const listener of listeners) listener();
}

function setMachine(entry: Entry, machine: ScheduledMachineJobs) {
  entry.machine = machine;
  publish();
}

function refreshMachine(connectionId: string): Promise<void> {
  const entry = entryFor(connectionId);
  if (entry.inFlight) return entry.inFlight;
  // An unreachable remote is read again once it is back (BACKEND_CONNECTION_READY).
  if (connectionId !== LOCAL_BACKEND_CONNECTION_ID && backendConnectionUnavailable(connectionId)) return Promise.resolve();
  const current = entry.generation;
  const request = Promise.resolve().then(() => listScheduledJobs(connectionId)).then(result => {
    if (current !== entry.generation) return;
    entry.updatedAt = Date.now();
    setMachine(entry, { connectionId, jobs: result.jobs, scheduler: result.scheduler, loading: false, error: null, unavailable: false });
  }, (reason: unknown) => {
    if (current !== entry.generation) return;
    const message = reason instanceof Error ? reason.message : String(reason);
    const unavailable = /not available|404/.test(message);
    setMachine(entry, { ...entry.machine, loading: false, unavailable, error: unavailable ? null : message });
  }).finally(() => {
    if (entry.inFlight !== request) return;
    entry.inFlight = null;
    if (entry.refreshAgain) { entry.refreshAgain = false; void refreshMachine(connectionId); }
  });
  entry.inFlight = request;
  return request;
}

/** Reads every listed machine again. */
function refresh(): Promise<void> {
  return Promise.all([...entries.values()].filter(listed).map(entry => refreshMachine(entry.machine.connectionId))).then(() => {});
}

function invalidate(entry: Entry) {
  entry.generation++;
  entry.updatedAt = 0;
  if (entry.inFlight) entry.refreshAgain = true;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    for (const entry of entries.values()) {
      if (listed(entry) && (entry.machine.loading || Date.now() - entry.updatedAt >= POLL_MS)) void refreshMachine(entry.machine.connectionId);
    }
    const poll = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      for (const entry of entries.values()) if (listed(entry) && !entry.machine.unavailable) void refreshMachine(entry.machine.connectionId);
    }, POLL_MS);
    let debounce: number | undefined;
    const onChange = (event: Event) => {
      // A frame names its job; one without (or an unknown one) re-reads every machine.
      const jobId = (event as CustomEvent<{ jobId?: unknown } | null>).detail?.jobId;
      const changed = typeof jobId === 'string' ? [entryFor(entityConnectionId(jobId))] : [...entries.values()];
      for (const entry of changed) invalidate(entry);
      window.clearTimeout(debounce);
      debounce = window.setTimeout(() => {
        for (const entry of entries.values()) if (listed(entry) && entry.updatedAt === 0) void refreshMachine(entry.machine.connectionId);
      }, 200);
    };
    const onReady = (event: Event) => {
      const connectionId = (event as CustomEvent<{ connectionId?: string }>).detail?.connectionId;
      const entry = connectionId ? entries.get(connectionId) : undefined;
      if (entry && listed(entry)) void refreshMachine(entry.machine.connectionId);
    };
    window.addEventListener(SCHEDULED_JOB_RUN_WINDOW_EVENT, onChange);
    window.addEventListener(SCHEDULED_JOBS_CHANGED_WINDOW_EVENT, onChange);
    window.addEventListener(BACKEND_CONNECTION_READY, onReady);
    stop = () => {
      window.clearInterval(poll);
      window.clearTimeout(debounce);
      window.removeEventListener(SCHEDULED_JOB_RUN_WINDOW_EVENT, onChange);
      window.removeEventListener(SCHEDULED_JOBS_CHANGED_WINDOW_EVENT, onChange);
      window.removeEventListener(BACKEND_CONNECTION_READY, onReady);
      // Events may be missed while unmounted: keep the snapshot, revalidate on return.
      for (const entry of entries.values()) entry.updatedAt = 0;
    };
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) { stop?.(); stop = null; }
  };
}

/** Lists these remote connections' jobs too, while the caller is mounted. */
function want(connectionIds: readonly string[]): () => void {
  const asked = connectionIds.filter(id => id !== LOCAL_BACKEND_CONNECTION_ID).map(entryFor);
  for (const entry of asked) {
    entry.wanted++;
    if (entry.wanted === 1 && listeners.size > 0 && (entry.machine.loading || entry.updatedAt === 0)) void refreshMachine(entry.machine.connectionId);
  }
  if (asked.length) publish();
  return () => {
    for (const entry of asked) entry.wanted--;
    if (asked.length) publish();
  };
}

function upsert(job: ScheduledJobDto) {
  const entry = entryFor(entityConnectionId(job.id));
  invalidate(entry);
  const found = entry.machine.jobs.some(candidate => candidate.id === job.id);
  setMachine(entry, {
    ...entry.machine,
    jobs: found ? entry.machine.jobs.map(candidate => candidate.id === job.id ? job : candidate) : [...entry.machine.jobs, job],
  });
}
function remove(jobId: string) {
  const entry = entryFor(entityConnectionId(jobId));
  invalidate(entry);
  setMachine(entry, { ...entry.machine, jobs: entry.machine.jobs.filter(job => job.id !== jobId) });
}

/** One snapshot and poll per machine (this computer, and the remote connections asked for), shared by the sidebar and Scheduled page.
 * Cached content remains visible during revalidation and transient failures.
 * Sign-out reloads the renderer, so this in-memory cache cannot cross accounts.
 */
export function useScheduledJobs(remoteConnectionIds: readonly string[] = NO_REMOTES) {
  const key = remoteConnectionIds.join('\n');
  React.useEffect(() => want(key ? key.split('\n') : NO_REMOTES), [key]);
  const snapshot = React.useSyncExternalStore(subscribe, () => state, () => INITIAL);
  return { ...snapshot, refresh, upsert, remove };
}

/** @testonly */
export function resetScheduledJobsStore(): void {
  entries = new Map();
  entryFor(LOCAL_BACKEND_CONNECTION_ID);
  state = INITIAL;
  for (const listener of listeners) listener();
}
