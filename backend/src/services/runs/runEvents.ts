import { prepareCached, runAfterCommit } from '../db';
import { log } from '../logger';

/**
 * A unified run header changed in a committed transaction. Header writers
 * publish through runAfterCommit, so a rolled-back write announces nothing.
 * The change names the run; observers read its current header themselves.
 */
export interface RunChange {
  ownerUserId: string;
  workspaceId: string;
  runId: string;
  kind: 'upsert' | 'delete';
}

const listeners = new Set<(change: RunChange) => void>();

function queueChange(change: RunChange): void {
  const key = JSON.stringify(['runs', change.ownerUserId, change.workspaceId, change.runId]);
  runAfterCommit(() => publishRunChange(change), key);
}

/** Both ends of a moved edge have new direct-child counts. A removed parent
 * already has its own deletion queued in this transaction. */
export function queueRunHeaderChange(change: RunChange, parentId: string | null, previousParentId?: string | null): void {
  queueChange(change);
  for (const id of new Set([parentId, previousParentId])) {
    if (id && prepareCached('SELECT 1 FROM runs WHERE id = ? AND owner_user_id = ? AND workspace_id = ?')
      .get(id, change.ownerUserId, change.workspaceId)) {
      queueChange({ ...change, runId: id, kind: 'upsert' });
    }
  }
}

export function publishRunChange(change: RunChange): void {
  for (const listener of [...listeners]) {
    try {
      listener(change);
    } catch (error) {
      // One observer must not stop the others or fail the write's caller.
      log.warn('chat', 'run change listener failed', { runId: change.runId, error: String(error) });
    }
  }
}

/** Returns the unsubscribe function. */
export function subscribeRunChanges(listener: (change: RunChange) => void): () => void {
  const entry = (change: RunChange) => listener(change);
  listeners.add(entry);
  return () => { listeners.delete(entry); };
}
