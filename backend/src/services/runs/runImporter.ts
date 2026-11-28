import { setImmediate as yieldToServer } from 'node:timers/promises';
import { prepareCached, runInTransaction } from '../db';
import { log } from '../logger';
import { queueRunHeaderChange } from './runEvents';
import { hasRunSource, projectRunHeader, runSourceRows, sourceDrivers } from './runSources';
import type { RunDriver } from './runsRepository';

/** Keep only ids and edges between pages. Read mutable headers inside the
 * transaction that writes them, so deleting a source during import wins. */
async function readEdges(pageSize: number) {
  const edges = new Map<string, string | null>();
  for (const driver of sourceDrivers) {
    let after: string | null = null;
    for (;;) {
      const page = prepareCached(`SELECT id, parentId FROM (${runSourceRows(driver)})
        ${after === null ? '' : 'WHERE id > ?'} ORDER BY id LIMIT ?`)
        .all(...(after === null ? [] : [after]), pageSize) as Array<{ id: string; parentId: string | null }>;
      if (!page.length) break;
      for (const row of page) edges.set(row.id, row.parentId);
      after = page[page.length - 1].id;
      await yieldToServer();
    }
  }
  return edges;
}

/** Emit every root first, then each parent before its children. Walk paths
 * iteratively so a deep or cyclic legacy chain cannot overflow the stack. */
function* parentFirst(edges: Map<string, string | null>) {
  const seen = new Set<string>();
  for (const [id, parent] of edges) {
    if (parent === null) {
      seen.add(id);
      yield { id, cyclic: false };
    }
  }
  for (const start of edges.keys()) {
    if (seen.has(start)) continue;
    const path: string[] = [];
    const positions = new Map<string, number>();
    let id: string | null = start;
    while (id !== null && edges.has(id) && !seen.has(id) && !positions.has(id)) {
      positions.set(id, path.length);
      path.push(id);
      id = edges.get(id)!;
    }
    const cycleStart = id === null ? undefined : positions.get(id);
    for (let i = path.length - 1; i >= 0; i--) {
      seen.add(path[i]);
      yield { id: path[i], cyclic: cycleStart !== undefined && i >= cycleStart };
    }
  }
}

export function runImportParity() {
  const parity = {} as Record<RunDriver, { source: number; imported: number }>;
  const imported = prepareCached('SELECT driver, count(*) AS n FROM runs GROUP BY driver').all();
  for (const driver of sourceDrivers) {
    const count = prepareCached(`SELECT count(*) AS n FROM (${runSourceRows(driver)})`).get()!;
    parity[driver] = { source: Number(count.n), imported: Number(imported.find(row => row.driver === driver)?.n ?? 0) };
  }
  return parity;
}

/** Retry deletions whose shadow savepoint failed. Recheck the source inside
 * the write transaction, by each id's own indexed key (a thread id names its
 * node or effect). Preserve a conflicting observed native identity for
 * quarantine if a snapshot has reappeared under a different primary key. */
async function pruneDeletedSources(pageSize: number): Promise<number> {
  let after: string | null = null;
  let deleted = 0;
  for (;;) {
    const page: { ids: { id: string }[]; deleted: number } = runInTransaction(() => {
      const ids = prepareCached(`SELECT id FROM runs ${after === null ? '' : 'WHERE id > ?'} ORDER BY id LIMIT ?`)
        .all(...(after === null ? [] : [after]), pageSize) as { id: string }[];
      const gone = ids.filter(({ id }) => !hasRunSource(id)).map(({ id }) => id);
      if (!gone.length) return { ids, deleted: 0 };
      const removed = prepareCached(`DELETE FROM runs WHERE id IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (SELECT 1 FROM workflow_runs w WHERE w.owner_user_id = runs.owner_user_id
          AND w.runtime = runs.runtime AND w.native_id = runs.native_id AND w.id <> runs.id AND runs.executor = 'observed')
        RETURNING id, owner_user_id, workspace_id, parent_run_id`).all(JSON.stringify(gone));
      for (const row of removed) {
        queueRunHeaderChange({ ownerUserId: String(row.owner_user_id), workspaceId: String(row.workspace_id), runId: String(row.id), kind: 'delete' },
          row.parent_run_id as string | null);
      }
      return { ids, deleted: removed.length };
    });
    deleted += page.deleted;
    if (page.ids.length < pageSize) return deleted;
    after = page.ids[page.ids.length - 1].id;
    await yieldToServer();
  }
}

/** Restarting scans by id again. Committed pages are durable and the revision
 * guard makes replay a no-op. No checkpoint or write in a legacy table. */
export async function importRunHeaders(pageSize = 100) {
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 1000) throw new Error('invalid run import page size');
  const edges = await readEdges(pageSize);
  const accepted = new Set<string>();
  const counters = {
    written: await pruneDeletedSources(pageSize), unchanged: 0, collisions: 0, cycles: 0, missingParents: 0, crossScopeParents: 0,
    invalidScope: 0, invalidHeaders: 0, sourceChanged: 0,
  };
  const order = parentFirst(edges);
  for (;;) {
    const page: Array<{ id: string; cyclic: boolean }> = [];
    while (page.length < pageSize) {
      const next = order.next();
      if (next.done) break;
      page.push(next.value);
    }
    if (!page.length) break;
    const results = runInTransaction(() => {
      const acceptedInPage = new Set<string>();
      return page.map(({ id, cyclic }) => {
        const outcome = projectRunHeader(id, {
          parentId: edges.get(id)!, cyclic, acceptedParent: parent => accepted.has(parent) || acceptedInPage.has(parent),
        });
        if (outcome === 'written' || outcome === 'unchanged') acceptedInPage.add(id);
        return { id, outcome };
      });
    });
    // Count and log only committed results, including after a SQLITE_BUSY retry.
    for (const { id, outcome } of results) {
      counters[outcome]++;
      if (outcome === 'written' || outcome === 'unchanged') accepted.add(id);
      else log.warn('boot', 'skipped unified run header', { runId: id, parentRunId: edges.get(id), reason: outcome });
    }
    await yieldToServer();
  }
  return { ...counters, parity: runInTransaction(runImportParity) };
}
