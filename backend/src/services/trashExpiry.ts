import { SERVER_PREF_DEFAULTS, isArchiveGroupId } from 'michi-shared';
import { getDb, runInTransaction } from './db';
import { readSettingsPrefs } from './prefsConfig';
import { purgeWorkspaceNodes } from './repository/nodeTrash';
import { log } from './logger';

/** Read settings once per sweep; a failed read never falls back to deletion. */
export function sweepExpiredTrash(now = Date.now()): number {
  let count = 0;
  try {
    const prefs = readSettingsPrefs();
    const days = prefs.trashTTLDays === undefined ? SERVER_PREF_DEFAULTS.trashTTLDays : prefs.trashTTLDays;
    if (typeof days !== 'number' || !Number.isSafeInteger(days) || days <= 0 || !Number.isFinite(now)) return 0;
    const cutoff = now - days * 86_400_000;
    const workspaces = getDb().prepare('SELECT id, owner_user_id FROM workspaces WHERE purged_at IS NULL')
      .all() as { id: string; owner_user_id: string | null }[];
    for (const workspace of workspaces) {
      if (process.env.MICHI_CLOUD === '1' && !workspace.owner_user_id) continue;
      try {
        count += runInTransaction(() => {
          const groups = getDb().prepare(`SELECT deletion_group_id AS id FROM nodes
            WHERE workspace_id = ? AND purged_at IS NULL AND deleted_at IS NOT NULL AND deletion_group_id IS NOT NULL
            GROUP BY deletion_group_id HAVING MIN(deleted_at) < ?`).all(workspace.id, cutoff) as { id: string }[];
          let changed = 0;
          for (const group of groups) {
            if (isArchiveGroupId(group.id)) continue;
            const nodes = getDb().prepare(`SELECT id FROM nodes WHERE workspace_id = ? AND deletion_group_id = ?
              AND purged_at IS NULL AND deleted_at IS NOT NULL`).all(workspace.id, group.id) as { id: string }[];
            changed += purgeWorkspaceNodes(workspace.id, nodes.map(n => n.id), workspace.owner_user_id ?? undefined);
          }
          return changed;
        });
      } catch { /* A failed workspace is retried on the next daily pass. */ }
    }
  } catch { /* Missing or unreadable settings/database: remove nothing. */ }
  finally { log.info('scheduler', 'trash expiry complete', { purged: count }); }
  return count;
}

/** Same delayed, unref'ed timers as the server's other retention work. */
export function startTrashExpiry(): () => void {
  const startup = setTimeout(sweepExpiredTrash, 10 * 60_000);
  const daily = setInterval(sweepExpiredTrash, 24 * 60 * 60_000);
  startup.unref(); daily.unref();
  return () => { clearTimeout(startup); clearInterval(daily); };
}
