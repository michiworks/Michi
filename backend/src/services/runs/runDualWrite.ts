import type { StatementResultingChanges } from 'node:sqlite';
import { prepareCached, runAfterCommit, runInTransaction } from '../db';
import { log } from '../logger';
import { queueRunHeaderChange } from './runEvents';
import { projectRunHeader } from './runSources';

/** The legacy statement has already succeeded in the outer transaction.
 * Roll back all header work together. Emit one warning if that transaction
 * commits, including when the database retries the outer write. */
function inHeaderSavepoint(id: string, write: () => void): void {
  try {
    runInTransaction(write);
  } catch (error) {
    runAfterCommit(() => log.warn('chat', 'unified run header write failed', { runId: id, error: String(error) }));
  }
}

function project(id: string): void {
  const outcome = projectRunHeader(id);
  // A matching card for a retired v2 plan has no imported source.
  if (outcome !== 'written' && outcome !== 'unchanged' && outcome !== 'sourceChanged') {
    throw new Error(`${outcome} for run ${id}`);
  }
}

/** For callers already inside the transaction that wrote the source. */
export function syncRunHeader(id: string): void {
  inHeaderSavepoint(id, () => project(id));
}

/** For standalone legacy statements, including owner/revision-fenced updates. */
export function writeRunSource(id: string, write: () => StatementResultingChanges): StatementResultingChanges {
  return runInTransaction(() => {
    const result = write();
    if (result.changes) syncRunHeader(id);
    return result;
  });
}

export function deleteAgentRunHeaders(owner: string, ids: readonly string[]): void {
  if (!ids.length) return;
  inHeaderSavepoint(ids[0], () => {
    const deleted = prepareCached(`DELETE FROM runs WHERE owner_user_id = ? AND driver = 'agent_run'
      AND id IN (SELECT value FROM json_each(?)) RETURNING id, workspace_id, parent_run_id`).all(owner, JSON.stringify(ids)) as
      { id: string; workspace_id: string; parent_run_id: string | null }[];
    for (const row of deleted) queueRunHeaderChange({ ownerUserId: owner, workspaceId: row.workspace_id, runId: row.id, kind: 'delete' }, row.parent_run_id);
    // Legacy FKs have already cleared the direct children's parent fields.
    // Walk the old header edges, parent first, to refresh each descendant's
    // root even when neither its revision nor its timestamp changed.
    const parents = new Set(ids);
    const children = prepareCached('SELECT id FROM runs WHERE parent_run_id = ? AND owner_user_id = ?');
    for (const parent of parents) {
      for (const child of children.all(parent, owner) as { id: string }[]) {
        if (parents.has(child.id)) throw new Error(`cyclic run header ${child.id}`);
        parents.add(child.id);
        project(child.id);
      }
    }
  });
}
