import type { RunSummaryV1 } from 'michi-shared';
import { ownerMatchParams, ownerMatchSql } from '../agentOwner';
import { prepareCached, runInTransaction } from '../db';
import { RunsRepository } from './runsRepository';

/** Snapshot and live feed reads share the owner/workspace scope and child-count calculation. */
const repo = new RunsRepository();

export function readRunFeedHeader(ownerUserId: string, workspaceId: string, runId: string): RunSummaryV1 | null {
  const run = repo.getRun(ownerUserId, runId);
  if (run?.workspaceId !== workspaceId) return null;
  // The schema requires ended_at exactly for the four terminal statuses.
  const counts = prepareCached(`SELECT count(*) AS total, count(*) - count(ended_at) AS active
    FROM runs INDEXED BY idx_runs_parent WHERE parent_run_id = ? AND owner_user_id = ? AND workspace_id = ?`)
    .get(runId, ownerUserId, workspaceId)!;
  return { ...run, childCounts: { total: Number(counts.total), active: Number(counts.active) } };
}

/** Active runs first (one waiting on the user can be old by update time), then the most recently updated. */
export function listRunFeedSnapshot(ownerUserId: string, workspaceId: string, limit: number): RunSummaryV1[] {
  return runInTransaction(() => {
    const ids = prepareCached(`SELECT r.id FROM runs r JOIN workspaces w ON w.id = r.workspace_id
      WHERE r.owner_user_id = ? AND ${ownerMatchSql('w')} AND r.workspace_id = ?
      ORDER BY r.ended_at IS NULL DESC, r.updated_at DESC, r.id DESC LIMIT ?`)
      .all(ownerUserId, ...ownerMatchParams(ownerUserId), workspaceId, limit) as { id: string }[];
    const seen = new Set(ids.map(row => row.id));
    const runs: RunSummaryV1[] = [];
    const maxIds = ids.length + 200;
    for (const { id } of ids) {
      const run = readRunFeedHeader(ownerUserId, workspaceId, id);
      if (!run) continue;
      runs.push(run);
      const parent = run.parentRunId;
      if (parent !== null && !seen.has(parent) && ids.length < maxIds) {
        seen.add(parent);
        ids.push({ id: parent });
      }
    }
    return runs;
  });
}
