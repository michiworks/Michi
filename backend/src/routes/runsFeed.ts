import express from 'express';
import { runFeedSummaryChanged, type RunSummaryV1 } from 'michi-shared';
import { beginSse } from '../services/httpSse';
import { log } from '../services/logger';
import { subscribeRunChanges, type RunChange } from '../services/runs/runEvents';
import { listRunFeedSnapshot, readRunFeedHeader } from '../services/runs/runFeedReads';
import type { WorkflowRunHub } from '../services/workflowRunHub';
import { workflowWorkspaceScope } from './workflowRunScope';

/**
 * The unified run headers of one workspace (read-only):
 *
 *   GET /runs/subscribe?workspaceId=   SSE
 *     snapshot  { runs: RunSummaryV1[] }  first: 50 active-first/newest runs plus up to 200 missing ancestors
 *     summary   RunSummaryV1              a new or changed header, including its direct-child counts
 *     removed   { id }                    a run's header was deleted
 *     heartbeat {}
 *
 * Owner and workspace scoped like /workflow-runs/subscribe. A change names
 * its run; the feed reads the run's current header when it writes, so changes
 * that pile up while the client is slow collapse to one frame per run. Past
 * MAX_PENDING_RUNS such runs the connection closes, and the client
 * resubscribes for a new snapshot.
 */

const SNAPSHOT_LIMIT = 50;
/** Runs with a change not yet written to this subscriber. */
const MAX_PENDING_RUNS = 256;
/** Revisions remembered for dedupe; past it the oldest is forgotten and its next change goes out again. */
const MAX_TRACKED_RUNS = 2_048;
/** Live writes pause above this many buffered bytes and resume on drain. */
const HIGH_WATER_BYTES = 256_000;
const HEARTBEAT_MS = 15_000;

interface RunsFeedDeps {
  workspaces: Pick<WorkflowRunHub, 'workspaceOwnedBy'>;
  subscribe?: (listener: (change: RunChange) => void) => () => void;
  heartbeatMs?: number;
  maxPendingRuns?: number;
}

function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function setupRunsFeedRoutes(deps: RunsFeedDeps): express.Router {
  const router = express.Router();
  const subscribe = deps.subscribe ?? subscribeRunChanges;
  const maxPending = deps.maxPendingRuns ?? MAX_PENDING_RUNS;

  router.get('/runs/subscribe', (req, res) => {
    const scope = workflowWorkspaceScope(req, res, deps.workspaces);
    if (!scope) return;
    const { ownerUserId, workspaceId } = scope;
    const observer = beginSse(res);
    const sent = new Map<string, RunSummaryV1>();
    const pending = new Map<string, RunChange['kind']>();
    let flushTimer: ReturnType<typeof setImmediate> | null = null;
    let draining = false;

    const sendSummary = (run: RunSummaryV1): void => {
      if (!runFeedSummaryChanged(run, sent.get(run.id))) return;
      sent.delete(run.id);
      sent.set(run.id, run);
      if (sent.size > MAX_TRACKED_RUNS) sent.delete(sent.keys().next().value!);
      observer.write(frame('summary', run));
    };
    const deliver = (runId: string, kind: RunChange['kind']): void => {
      let run: RunSummaryV1 | null;
      try {
        run = readRunFeedHeader(ownerUserId, workspaceId, runId);
      } catch (error) {
        log.warn('http', 'runs feed could not read a run header', { runId, error: String(error) });
        return;
      }
      if (run) sendSummary(run);
      else if (kind === 'delete' || sent.has(runId)) {
        sent.delete(runId);
        observer.write(frame('removed', { id: runId }));
      }
    };
    const flush = (): void => {
      flushTimer = null;
      draining = false;
      for (const [runId, kind] of pending) {
        if (observer.closed) return;
        if (res.writableLength > HIGH_WATER_BYTES) {
          draining = true;
          res.once('drain', flush);
          return;
        }
        pending.delete(runId);
        deliver(runId, kind);
      }
    };
    const onChange = (change: RunChange): void => {
      if (observer.closed || change.ownerUserId !== ownerUserId || change.workspaceId !== workspaceId) return;
      // The latest kind wins (an upsert after a delete re-creates the run); the run keeps its place.
      // A deleted run's revision is forgotten either way: it goes out as removed or as new.
      if (change.kind === 'delete') sent.delete(change.runId);
      pending.set(change.runId, change.kind);
      if (pending.size > maxPending) {
        log.warn('http', 'runs feed subscriber fell behind; closing', { workspaceId, pending: pending.size });
        observer.close();
        res.destroy();
        return;
      }
      if (!flushTimer && !draining) flushTimer = setImmediate(flush);
    };

    // Subscribe before reading the snapshot so no change between the two is
    // lost; the revision dedupe drops the copy the snapshot already holds.
    observer.addCleanup(subscribe(onChange));
    observer.addCleanup(() => {
      if (flushTimer) clearImmediate(flushTimer);
      res.off('drain', flush);
      pending.clear();
    });
    let runs: RunSummaryV1[];
    try {
      runs = listRunFeedSnapshot(ownerUserId, workspaceId, SNAPSHOT_LIMIT);
    } catch (error) {
      log.warn('http', 'runs feed snapshot failed', { workspaceId, error: String(error) });
      observer.close();
      res.destroy();
      return;
    }
    for (const run of runs) sent.set(run.id, run);
    observer.write(frame('snapshot', { runs }));
    observer.heartbeat(frame('heartbeat', {}), deps.heartbeatMs ?? HEARTBEAT_MS);
  });

  return router;
}
