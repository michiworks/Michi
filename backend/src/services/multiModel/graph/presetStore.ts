/**
 * Storage for workflow presets (migration 0096): one workflow_presets row
 * per owner, scope and name, where the scope is one workspace or, with
 * workspace_id NULL, every workspace of the owner. Every read and write
 * names the owner. json holds the preset without its name and revision,
 * which are the row's; a row that does not validate is logged and skipped.
 */
import { randomUUID } from 'node:crypto';
import { validatePresetBody, type PresetBody, type PresetV1 } from 'michi-shared';
import { getDb } from '../../db';
import { log } from '../../logger';

export interface PresetScope {
  ownerUserId: string;
  /** Null: every workspace of the owner. */
  workspaceId: string | null;
}

export interface StoredPreset extends PresetV1 {
  workspaceId: string | null;
}

/** name_taken: the scope has a preset of that name. changed: the preset to overwrite is gone or at another revision. */
export type SavePresetResult = { ok: true; preset: StoredPreset } | { ok: false; code: 'name_taken' | 'changed' };

interface PresetRow {
  id: string;
  owner_user_id: string;
  workspace_id: string | null;
  name: string;
  json: string;
  revision: number;
  created_at: number;
  updated_at: number;
}

function toPreset(row: PresetRow): StoredPreset | null {
  let result: ReturnType<typeof validatePresetBody> | null = null;
  try {
    result = validatePresetBody({ ...JSON.parse(row.json), name: row.name });
  } catch { /* logged below */ }
  if (!result?.ok) {
    log.warn('chat', 'workflow preset is unreadable; skipped', { presetId: row.id });
    return null;
  }
  return { version: 1, ...result.preset, revision: row.revision, updatedAt: row.updated_at, workspaceId: row.workspace_id };
}

function storedJson(body: PresetBody): string {
  const { name: _name, ...rest } = body;
  return JSON.stringify({ version: 1, ...rest });
}

/** The owner's presets of the workspace's scope, then of every workspace's, each by name. Null lists only the latter. */
export function readPresets(ownerUserId: string, workspaceId: string | null): StoredPreset[] {
  const rows = getDb().prepare(`SELECT * FROM workflow_presets
    WHERE owner_user_id = ? AND (workspace_id IS NULL OR workspace_id = ?)
    ORDER BY workspace_id IS NULL, name`).all(ownerUserId, workspaceId) as unknown as PresetRow[];
  return rows.flatMap((row) => { const preset = toPreset(row); return preset ? [preset] : []; });
}

/**
 * A new preset at revision 1 or, with `replaces`, the scope's preset of
 * that name overwritten at revision `replaces` + 1. Either way the row's
 * owner and scope are the caller's.
 */
export function savePreset(scope: PresetScope, body: PresetBody, at: number, replaces?: number): SavePresetResult {
  const db = getDb();
  const json = storedJson(body);
  const saved = (revision: number): SavePresetResult => ({
    ok: true, preset: { version: 1, ...body, revision, updatedAt: at, workspaceId: scope.workspaceId },
  });
  if (replaces === undefined) {
    // Only a uniqueness conflict is skipped; a json the CHECK refuses still throws.
    const inserted = db.prepare(`INSERT INTO workflow_presets (id, owner_user_id, workspace_id, name, json, revision, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?) ON CONFLICT DO NOTHING`).run(randomUUID(), scope.ownerUserId, scope.workspaceId, body.name, json, at, at);
    return inserted.changes === 1 ? saved(1) : { ok: false, code: 'name_taken' };
  }
  const updated = db.prepare(`UPDATE workflow_presets SET json = ?, revision = revision + 1, updated_at = ?
    WHERE owner_user_id = ? AND IFNULL(workspace_id, '') = IFNULL(?, '') AND name = ? AND revision = ?`)
    .run(json, at, scope.ownerUserId, scope.workspaceId, body.name, replaces);
  return updated.changes === 1 ? saved(replaces + 1) : { ok: false, code: 'changed' };
}
