/**
 * Which workflow template versions the user trusted (migration
 * 0112_workflow_trust): one row per owner, workspace (repo templates; NULL
 * for personal and built-in ones), source and name, overwritten when trusted
 * again. A template is trusted only while its file still has the sha256 the
 * row records, so one changed byte, or a deleted file, ends it. Only the UI
 * writes rows (routes/workflowScripts.ts, the UI-token guard). Every read and
 * write names the owner; another owner's row reads as absent.
 */
import { randomUUID } from 'node:crypto';
import type { WorkflowScriptSource } from 'michi-shared';
import { getDb, runInTransaction } from '../db';
import type { WorkflowTemplateFile } from './library';

export interface WorkflowTrustRecord {
  id: string;
  ownerUserId: string;
  workspaceId: string | null;
  source: WorkflowScriptSource;
  name: string;
  relPath: string;
  sha256: string;
  trustedAt: number;
}

interface TrustRow {
  id: string;
  owner_user_id: string;
  workspace_id: string | null;
  source: WorkflowScriptSource;
  name: string;
  rel_path: string;
  sha256: string;
  trusted_at: number;
}

function record(row: TrustRow): WorkflowTrustRecord {
  return {
    id: row.id, ownerUserId: row.owner_user_id, workspaceId: row.workspace_id, source: row.source,
    name: row.name, relPath: row.rel_path, sha256: row.sha256, trustedAt: row.trusted_at,
  };
}

/** The workspace a source's trust belongs to: repo templates are the workspace's, the others the user's. */
function trustWorkspace(source: WorkflowScriptSource, workspaceId: string | null): string | null {
  return source === 'repo' ? workspaceId : null;
}

/** The owner's trust rows a workspace's library reads: its repo templates' and every personal and built-in one. */
export function listWorkflowTrust(ownerUserId: string, workspaceId: string | null): WorkflowTrustRecord[] {
  const rows = getDb().prepare(`SELECT * FROM workflow_trust WHERE owner_user_id = ?
      AND (workspace_id IS NULL OR workspace_id = ?) ORDER BY source, name`).all(ownerUserId, workspaceId ?? '') as unknown as TrustRow[];
  return rows.map(record).filter((row) => row.workspaceId === trustWorkspace(row.source, workspaceId));
}

/** The row of this template's name, whatever bytes it trusted. */
export function trustFor(rows: readonly WorkflowTrustRecord[], template: Pick<WorkflowTemplateFile, 'source' | 'name'>): WorkflowTrustRecord | undefined {
  return rows.find((row) => row.source === template.source && row.name === template.name);
}

/** Whether the user trusted exactly this file as it is now. */
export function isWorkflowTrusted(rows: readonly WorkflowTrustRecord[], template: Pick<WorkflowTemplateFile, 'source' | 'name' | 'relPath' | 'sha256'>): boolean {
  const row = trustFor(rows, template);
  return !!row && row.sha256 === template.sha256 && row.relPath === template.relPath;
}

/** Trusts this version of the template, replacing an earlier trust of its name. */
export function trustWorkflowTemplate(ownerUserId: string, workspaceId: string | null,
  template: Pick<WorkflowTemplateFile, 'source' | 'name' | 'relPath' | 'sha256'>, now = Date.now()): WorkflowTrustRecord {
  const scope = trustWorkspace(template.source, workspaceId);
  return runInTransaction(() => {
    const db = getDb();
    const existing = db.prepare(`SELECT id FROM workflow_trust WHERE owner_user_id = ? AND IFNULL(workspace_id, '') = ?
        AND source = ? AND name = ?`).get(ownerUserId, scope ?? '', template.source, template.name) as { id: string } | undefined;
    const id = existing?.id ?? randomUUID();
    if (existing) {
      db.prepare('UPDATE workflow_trust SET rel_path = ?, sha256 = ?, trusted_at = ? WHERE id = ?')
        .run(template.relPath, template.sha256, now, id);
    } else {
      db.prepare(`INSERT INTO workflow_trust (id, owner_user_id, workspace_id, source, name, rel_path, sha256, trusted_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, ownerUserId, scope, template.source, template.name, template.relPath, template.sha256, now);
    }
    return { id, ownerUserId, workspaceId: scope, source: template.source, name: template.name, relPath: template.relPath, sha256: template.sha256, trustedAt: now };
  });
}

/** Revokes the owner's trust row; false when the owner has none of that id. */
export function revokeWorkflowTrust(ownerUserId: string, id: string): boolean {
  const result = getDb().prepare('DELETE FROM workflow_trust WHERE id = ? AND owner_user_id = ?').run(id, ownerUserId);
  return Number(result.changes) > 0;
}
