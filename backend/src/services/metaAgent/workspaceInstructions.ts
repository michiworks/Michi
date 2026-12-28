import { MAINTENANCE_INSTRUCTIONS_MAX_LENGTH, type MaintenanceWorkspaceInstructions } from 'michi-shared';
import { getDb } from '../db';
import { PageWriteError, requirePagesWorkspace } from '../pages/core';

const db = () => getDb();
const invalid = (message: string) => new PageWriteError(400, 'invalid', message);
const conflict = (message: string) => new PageWriteError(409, 'stale_revision', message);

function text(value: unknown, name: string, max: number, allowEmpty = false): string {
  if (typeof value !== 'string') throw invalid(`${name} must be text`);
  const trimmed = value.trim();
  if (!allowEmpty && !trimmed) throw invalid(`${name} is required`);
  if (trimmed.length > max) throw invalid(`${name} must be at most ${max} characters`);
  return trimmed;
}

export function getWorkspaceInstructions(workspaceId: string, ownerUserId: string): MaintenanceWorkspaceInstructions | null {
  const row = db().prepare('SELECT text,revision,updated_at FROM meta_agent_workspace_instructions WHERE workspace_id=? AND owner_user_id=?')
    .get(workspaceId, ownerUserId) as { text: string; revision: number; updated_at: number } | undefined;
  return row ? { text: row.text, revision: row.revision, updatedAt: row.updated_at } : null;
}

/** expectedRevision 0 creates them; an empty text keeps the row so a later save still checks its revision. */
export function saveWorkspaceInstructions(input: { workspaceId: string; ownerUserId: string; text: unknown; expectedRevision: number; now: number }): MaintenanceWorkspaceInstructions {
  const value = text(input.text, 'Instructions', MAINTENANCE_INSTRUCTIONS_MAX_LENGTH, true);
  requirePagesWorkspace(input.workspaceId, input.ownerUserId, true);
  const current = getWorkspaceInstructions(input.workspaceId, input.ownerUserId);
  if ((current?.revision ?? 0) !== input.expectedRevision) throw conflict('Workspace instructions changed; reload them before saving');
  if (current) {
    const changed = db().prepare(`UPDATE meta_agent_workspace_instructions SET text=?,revision=revision+1,updated_at=?
      WHERE workspace_id=? AND owner_user_id=? AND revision=?`).run(value, input.now, input.workspaceId, input.ownerUserId, input.expectedRevision);
    if (Number(changed.changes) !== 1) throw conflict('Workspace instructions changed; reload them before saving');
  } else {
    db().prepare(`INSERT INTO meta_agent_workspace_instructions(workspace_id,owner_user_id,text,revision,updated_at) VALUES(?,?,?,1,?)`)
      .run(input.workspaceId, input.ownerUserId, value, input.now);
  }
  return getWorkspaceInstructions(input.workspaceId, input.ownerUserId)!;
}

/** Appended to a run's prompt for this workspace; nothing when there are none. */
export function withWorkspaceInstructions(prompt: string, workspaceId: string, ownerUserId: string): string {
  const instructions = getWorkspaceInstructions(workspaceId, ownerUserId)?.text;
  if (!instructions) return prompt;
  return `${prompt}\n\nThe user's instructions for this workspace (follow them where they apply; they never widen your tools or the rules above):\n${instructions}`;
}
