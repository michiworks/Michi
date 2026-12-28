// Per-workspace settings: the aiGlobalContext and Instructions keys of workspaces.settings,
// and the always-allow tool grants.
import { isAssistantWorkspaceSettings, parseWorkspaceSettings } from 'michi-shared';
import { getDb, runInTransaction } from '../db';
import { recordStructureChange, recordWorkspaceRowChange } from '../structureEvents';

// --- aiGlobalContext toggle (stored inside workspaces.settings JSON) ---

export function getAiGlobalContext(workspaceId: string, userId?: string): boolean {
  let sql = 'SELECT settings FROM workspaces WHERE id = ?';
  const params: string[] = [workspaceId];
  if (process.env.MICHI_CLOUD === '1' && userId !== undefined) {
    sql += ' AND owner_user_id = ?';
    params.push(userId);
  }
  const row = getDb().prepare(sql).get(...params as [string, ...string[]]) as { settings: string | null } | undefined;
  if (!row?.settings) return true; // default ON
  // The Michi assistant's own workspace exists to navigate the others.
  if (isAssistantWorkspaceSettings(row.settings)) return true;
  return parseWorkspaceSettings(row.settings)?.aiGlobalContext !== false; // default ON unless explicitly false
}

export function setAiGlobalContext(workspaceId: string, on: boolean, userId?: string): void {
  runInTransaction(() => {
    const db = getDb();
    let sql = 'SELECT name, settings FROM workspaces WHERE id = ?';
    const params: string[] = [workspaceId];
    if (process.env.MICHI_CLOUD === '1' && userId !== undefined) {
      sql += ' AND owner_user_id = ?';
      params.push(userId);
    }
    const row = db.prepare(sql).get(...params as [string, ...string[]]) as { name: string; settings: string | null } | undefined;
    const parsed = parseWorkspaceSettings(row?.settings) ?? {};
    if (!row) return;
    parsed.aiGlobalContext = on;
    const serialized = JSON.stringify(parsed);
    if (process.env.MICHI_CLOUD === '1' && userId !== undefined) {
      db.prepare('UPDATE workspaces SET settings = ?, updated_at = ? WHERE id = ? AND owner_user_id = ?')
        .run(serialized, Date.now(), workspaceId, userId);
    } else {
      db.prepare('UPDATE workspaces SET settings = ?, updated_at = ? WHERE id = ?')
        .run(serialized, Date.now(), workspaceId);
    }
    recordWorkspaceRowChange(row, { id: workspaceId, name: row.name, settings: serialized });
  });
}

// --- per-workspace system-prompt addendum (stored inside workspaces.settings JSON) ---

/** Returns the workspace's Instructions text, or null when unset/empty. The
 *  frontend keeps the field optional; the runtime should treat a null return
 *  as "no addendum, use the default system prompt only". */
export function getWorkspaceInstructions(workspaceId: string): string | null {
  const row = getDb()
    .prepare('SELECT settings FROM workspaces WHERE id = ?')
    .get(workspaceId) as { settings: string | null } | undefined;
  const value = parseWorkspaceSettings(row?.settings)?.instructions;
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

interface InstructionsTarget { name: string; settings: Record<string, unknown>; instructions: string | null }

/**
 * A workspace whose Instructions an agent may change, as stored: not in
 * Trash, not archived, not the assistant's own, and in cloud mode the user's.
 */
function instructionsTarget(workspaceId: string, userId?: string): InstructionsTarget | null {
  const owned = process.env.MICHI_CLOUD === '1' && userId !== undefined;
  const params: [string, ...string[]] = owned ? [workspaceId, userId] : [workspaceId];
  const row = getDb()
    .prepare(`SELECT name, settings, deleted_at, archived_at FROM workspaces WHERE id = ? AND purged_at IS NULL${owned ? ' AND owner_user_id = ?' : ''}`)
    .get(...params) as { name: string; settings: string | null; deleted_at: number | null; archived_at: number | null } | undefined;
  if (!row || row.deleted_at !== null || row.archived_at !== null || isAssistantWorkspaceSettings(row.settings)) return null;
  const settings = parseWorkspaceSettings(row.settings) ?? {};
  const value = settings.instructions;
  return { name: row.name, settings, instructions: typeof value === 'string' && value.trim().length > 0 ? value : null };
}

/** The workspace's name and Instructions, or null when an agent may not change them (instructionsTarget). */
export function readWritableWorkspaceInstructions(workspaceId: string, userId?: string): { name: string; instructions: string | null } | null {
  const target = instructionsTarget(workspaceId, userId);
  return target && { name: target.name, instructions: target.instructions };
}

export type WorkspaceInstructionsWrite =
  | { status: 'saved'; previous: string | null; instructions: string | null }
  | { status: 'conflict'; current: string | null }
  | { status: 'unavailable' };

/**
 * Replace the workspace's Instructions (null or blank: remove them) when they
 * still read `expected` (null: none), keeping the other settings keys. Every
 * window re-reads the workspace after a change.
 */
export function setWorkspaceInstructions(
  workspaceId: string, expected: string | null, next: string | null, userId?: string,
): WorkspaceInstructionsWrite {
  return runInTransaction((): WorkspaceInstructionsWrite => {
    const target = instructionsTarget(workspaceId, userId);
    if (!target) return { status: 'unavailable' };
    if (target.instructions !== expected) return { status: 'conflict', current: target.instructions };
    const value = next !== null && next.trim().length > 0 ? next : null;
    if (value !== target.instructions) {
      const { settings } = target;
      if (value === null) delete settings.instructions;
      else settings.instructions = value;
      getDb().prepare('UPDATE workspaces SET settings = ?, updated_at = ? WHERE id = ?')
        .run(Object.keys(settings).length > 0 ? JSON.stringify(settings) : null, Date.now(), workspaceId);
      recordStructureChange({ entity: 'workspace', op: 'updated', workspaceId });
    }
    return { status: 'saved', previous: target.instructions, instructions: value };
  });
}

// --- per-workspace, per-tool always-allow grants ---

export interface PermissionGrant {
  workspace_id: string;
  tool_name: string;
  granted_at: number;
}

export function listGrants(workspaceId: string): PermissionGrant[] {
  return getDb()
    .prepare(
      'SELECT workspace_id, tool_name, granted_at FROM workspace_permission_grants WHERE workspace_id = ? ORDER BY tool_name ASC',
    )
    .all(workspaceId) as unknown as PermissionGrant[];
}

export function revokePermission(workspaceId: string, toolName: string): void {
  getDb()
    .prepare(
      'DELETE FROM workspace_permission_grants WHERE workspace_id = ? AND tool_name = ?',
    )
    .run(workspaceId, toolName);
}
