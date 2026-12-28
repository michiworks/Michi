import type { WorkSuggestion } from 'michi-shared';
import { getDb } from '../../db';
import { ownerMatchParams } from '../../agentOwner';
import { liveWorkspaceSql } from './rows';

export type SuggestionRow = Omit<WorkSuggestion, 'from'> & {
  taskId: string | null; routineId: string | null; fromTitle: string; nodeId: string; turnId: string; status: 'open' | 'started' | 'dismissed'; outcome: string | null;
};
const COLUMNS = `s.id,s.bot_id AS botId,s.workspace_id AS workspaceId,s.title,s.why,s.detail,s.until_at AS until,s.created_at AS createdAt,
  s.task_id AS taskId,s.routine_id AS routineId,s.node_id AS nodeId,s.turn_id AS turnId,s.status,COALESCE(t.title,j.name) AS fromTitle,t.outcome`;

/** An owner's, of Bots and workspaces that are still there; newest first. */
export function suggestionRows(owner: string): SuggestionRow[] {
  return getDb().prepare(`SELECT ${COLUMNS} FROM work_suggestions s
    JOIN bots b ON b.id=s.bot_id AND b.owner_user_id=s.owner_user_id AND b.archived_at IS NULL
    JOIN workspaces w ON w.id=s.workspace_id LEFT JOIN tasks t ON t.id=s.task_id LEFT JOIN scheduled_jobs j ON j.id=s.routine_id
    WHERE s.owner_user_id=? AND ${liveWorkspaceSql} ORDER BY COALESCE(s.settled_at,s.created_at) DESC,s.rowid DESC`)
    .all(owner, ...ownerMatchParams(owner)) as unknown as SuggestionRow[];
}

/** What a window shows: a task's only once that task is done. */
export function suggestionsFor(owner: string, now = Date.now()): WorkSuggestion[] {
  return suggestionRows(owner).filter(row => row.status === 'open' && row.until > now && (row.routineId !== null || row.outcome === 'done'))
    .map(({ id, botId, workspaceId, title, why, detail, until, createdAt, taskId, routineId, fromTitle }) => ({
      id, botId, workspaceId, title, why, detail, until, createdAt,
      from: taskId ? { kind: 'task', id: taskId, title: fromTitle } : { kind: 'routine', id: routineId!, title: fromTitle },
    }));
}
