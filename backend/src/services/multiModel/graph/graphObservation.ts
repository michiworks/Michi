/**
 * What the pane tools read of a workflow plan's run (inspect_pane,
 * read_pane_output and wait_pane with workflowRunId): the run as its card
 * shows it (the hub's snapshot, each step's record by stepRecordOf), a step
 * in full and a page of one of its parts (StepInspection), and a bounded
 * wait on the hub's changes. server.ts passes these to the tools as part of
 * MultiModelToolPort. Data only: agents/paneInspectionGraph.ts writes the
 * text.
 *
 * Scoped to the reader: a run of another owner or in another workspace is
 * not found, like a run that does not exist.
 */
import {
  isWorkflowRunTerminal,
  PaneInspectionError,
  parseWaitTimeoutMs,
  stepRecordOf,
  type GraphStepStatus,
  type MultiModelGraphView,
  type StepRecord,
  type WorkflowRunDtoV1,
} from 'michi-shared';
import { MultiModelError, type MultiModelToolPort } from '../../../agents/multiModelTool';
import type { WorkflowRunHub } from '../../workflowRunHub';
import type { StepDetail, StepInspection, StepPartPage } from './stepInspection';

/** Who reads: the pane tools' caller, by its owner and the workspace it may read. */
export interface GraphRunReader {
  ownerUserId: string;
  workspaceId: string;
}

export interface GraphRunSnapshot {
  run: WorkflowRunDtoV1;
  view: MultiModelGraphView;
  /** Each step's record, in plan order. */
  steps: StepRecord[];
  /** The time the records count to. */
  at: number;
}

export interface GraphRunInspection extends GraphRunSnapshot {
  /** With a stepId: that step in full. */
  detail?: StepDetail;
}

export interface StepPartRead {
  step: StepRecord;
  page: StepPartPage;
}

const GRAPH_WAIT_UNTIL = ['step_settled', 'run_terminal', 'needs_input', 'changed'] as const;
export type GraphWaitUntil = typeof GRAPH_WAIT_UNTIL[number];

export interface GraphWaitRequest {
  until: GraphWaitUntil;
  /** step_settled: the step. */
  stepId?: string;
  /** changed: the run's revision in the caller's cursor. */
  revision?: number;
  timeoutMs: number;
}

export interface GraphWaitResult {
  /** run_terminal also ends a wait for a step or for the user: once the run ended, neither comes. */
  reason: GraphWaitUntil | 'timed_out';
  snapshot: GraphRunSnapshot;
}

interface GraphObservationDeps {
  inspection: Pick<StepInspection, 'stepDetail' | 'pagePart'>;
  hub: Pick<WorkflowRunHub, 'get' | 'subscribe'>;
  now?: () => number;
  /** Calls `fn` after `ms`; returns what cancels it. */
  timer?: (fn: () => void, ms: number) => () => void;
}

const OPEN_STEP: ReadonlySet<GraphStepStatus> = new Set(['pending', 'queued', 'running', 'waiting']);
const CURSOR = /^r(\d{1,16})$/;

/** A wait_pane cursor for a workflow plan's run: its revision. */
export function graphRunCursor(run: Pick<WorkflowRunDtoV1, 'revision'>): string {
  return `r${run.revision}`;
}

function invalid(path: string, message: string): never {
  throw new PaneInspectionError('INVALID_ARGUMENT', path, message);
}

/**
 * wait_pane's arguments with a workflowRunId: until is one of
 * GRAPH_WAIT_UNTIL; step_settled needs stepId, and only it takes one;
 * changed needs a cursor (`r<revision>`), which the other conditions
 * ignore: they hold or not whatever the caller saw. timeoutMs as for a pane.
 */
export function parseGraphWait(args: { until?: unknown; stepId?: unknown; cursor?: unknown; timeoutMs?: unknown }): GraphWaitRequest {
  const until = GRAPH_WAIT_UNTIL.find((value) => value === args.until);
  if (!until) invalid('until', `with workflowRunId, must be one of ${GRAPH_WAIT_UNTIL.join(', ')}`);
  const request: GraphWaitRequest = { until, timeoutMs: parseWaitTimeoutMs(args.timeoutMs) };
  if (until === 'step_settled') {
    if (typeof args.stepId !== 'string' || !args.stepId) invalid('stepId', 'is required when until is "step_settled"');
    request.stepId = args.stepId;
  } else if (args.stepId !== undefined) {
    invalid('stepId', 'is only for until "step_settled"');
  }
  if (until === 'changed') {
    const match = typeof args.cursor === 'string' ? CURSOR.exec(args.cursor) : null;
    if (!match) invalid('cursor', 'is required when until is "changed": the cursor (like "r41") of a prior inspect_pane or wait_pane result');
    request.revision = Number(match[1]);
  }
  return request;
}

/** What waits on the user: the plan before Start, the paused (or pausing) run, an approval or question of a step or of the finish. */
function waitsOnUser(snapshot: GraphRunSnapshot): boolean {
  const { view, steps } = snapshot;
  if (view.phase === 'proposed' || view.phase === 'paused' || view.finish.status === 'waiting') return true;
  return steps.some((step) => step.blockedBy?.kind === 'approval' || step.blockedBy?.kind === 'question' || step.blockedBy?.kind === 'run_paused');
}

function metBy(request: GraphWaitRequest, snapshot: GraphRunSnapshot): GraphWaitUntil | null {
  const ended = isWorkflowRunTerminal(snapshot.run.status);
  switch (request.until) {
    case 'changed':
      return snapshot.run.revision !== request.revision ? 'changed' : null;
    case 'run_terminal':
      return ended ? 'run_terminal' : null;
    case 'step_settled': {
      const status = snapshot.view.steps.find((step) => step.id === request.stepId)?.status;
      return status && !OPEN_STEP.has(status) ? 'step_settled' : ended ? 'run_terminal' : null;
    }
    case 'needs_input':
      return waitsOnUser(snapshot) ? 'needs_input' : ended ? 'run_terminal' : null;
  }
}

function notFound(message = 'The workflow run was not found'): MultiModelError {
  return new MultiModelError('not_found', message, 404);
}

function systemTimer(fn: () => void, ms: number): () => void {
  const handle = setTimeout(fn, ms);
  handle.unref?.();
  return () => clearTimeout(handle);
}

/** inspectRun, readStepPart and waitRun of MultiModelToolPort. */
export function graphRunReads(deps: GraphObservationDeps): Pick<MultiModelToolPort, 'inspectRun' | 'readStepPart' | 'waitRun'> {
  const now = deps.now ?? Date.now;
  const timer = deps.timer ?? systemTimer;

  /** Null for a run that is not a workflow plan this build reads. */
  const snapshotOf = (run: WorkflowRunDtoV1): GraphRunSnapshot | null => {
    const view = run.runtime === 'michi' ? run.multiModelGraph : undefined;
    if (!view || 'unsupported' in view) return null;
    const at = now();
    return { run, view, steps: view.steps.flatMap((step) => stepRecordOf(run, step.id, at) ?? []), at };
  };

  const snapshot = (reader: GraphRunReader, runId: string): GraphRunSnapshot => {
    const run = deps.hub.get(reader.ownerUserId, runId);
    if (!run || run.workspaceId !== reader.workspaceId) throw notFound();
    const found = snapshotOf(run);
    if (found) return found;
    const view = run.runtime === 'michi' ? run.multiModelGraph : undefined;
    throw new MultiModelError('refused', view
      ? 'This workflow plan was made by a newer Michi; this one cannot read it'
      : 'workflowRunId reads workflow plans; this workflow run is not one', 409);
  };

  const stepOf = (found: GraphRunSnapshot, stepId: string): StepRecord => {
    const step = found.steps.find((candidate) => candidate.stepId === stepId);
    if (!step) throw notFound(`The workflow run has no step "${stepId}"; its steps are ${found.steps.map((candidate) => candidate.stepId).join(', ')}`);
    return step;
  };

  return {
    inspectRun(reader, runId, stepId) {
      const found = snapshot(reader, runId);
      if (stepId === undefined) return found;
      stepOf(found, stepId);
      return { ...found, detail: deps.inspection.stepDetail(reader.ownerUserId, runId, stepId) };
    },

    readStepPart(reader, runId, stepId, part, cursor, limitBytes) {
      const step = stepOf(snapshot(reader, runId), stepId);
      return { step, page: deps.inspection.pagePart(reader.ownerUserId, runId, stepId, part, cursor, limitBytes) };
    },

    async waitRun(reader, runId, request) {
      const first = snapshot(reader, runId);
      if (request.stepId !== undefined) stepOf(first, request.stepId);
      const met = metBy(request, first);
      if (met) return { reason: met, snapshot: first };
      // Read, subscribe and arm the timer in one tick (nothing above awaits): no commit can fall between them.
      return new Promise<GraphWaitResult>((resolve) => {
        let latest = first;
        let settled = false;
        let unsubscribe = (): void => {};
        let cancel = (): void => {};
        const finish = (result: GraphWaitResult): void => {
          if (settled) return;
          settled = true;
          unsubscribe();
          cancel();
          resolve(result);
        };
        unsubscribe = deps.hub.subscribe((ownerUserId, run) => {
          if (ownerUserId !== reader.ownerUserId || run.id !== runId) return;
          const next = snapshotOf(run);
          if (!next) return;
          latest = next;
          const reason = metBy(request, next);
          if (reason) finish({ reason, snapshot: next });
        });
        // Every commit of the run reached the listener, so the last one seen is current; only its times move on.
        cancel = timer(() => finish({ reason: 'timed_out', snapshot: snapshotOf(latest.run) ?? latest }), request.timeoutMs);
      });
    },
  };
}
