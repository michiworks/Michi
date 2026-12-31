import { taskMap, topTask, type BotMadePage, type WorkTask } from 'michi-shared';
import { getDb } from '../../db';
import { ownerMatchParams } from '../../agentOwner';
import { liveWorkspaceSql, tasksOf } from './rows';

/**
 * The pages the owner's Bots made: the conversation a page's first revision
 * came from, or that an Artifact was saved from, is a Bot's. A page a Bot only
 * edited is not its own. `tasks` are all of the owner's.
 */
export function madeBy(owner: string, tasks: readonly WorkTask[] = tasksOf(owner)): BotMadePage[] {
  const byId = taskMap(tasks), topOf = new Map<string, NonNullable<BotMadePage['task']>>();
  for (const task of tasks) if (task.nodeId && task.place === 'own') {
    const { id, title } = topTask(byId, task.id) ?? task;
    topOf.set(task.nodeId, { id, title });
  }
  const pages = getDb().prepare(`SELECT p.id,b.id AS botId,p.workspace_id AS workspaceId,p.title,s.file_path AS file,p.updated_at AS updatedAt,n.id AS nodeId
    FROM pages p JOIN workspaces w ON w.id=p.workspace_id
      LEFT JOIN contexts s ON s.page_id=p.id
      LEFT JOIN page_revisions r ON r.page_id=p.id AND r.revision=1
      JOIN nodes n ON n.id=COALESCE(s.origin_node_id,json_extract(r.source,'$.nodeId'))
      JOIN bots b ON b.id=n.bot_id AND b.owner_user_id=? AND b.archived_at IS NULL
    WHERE p.owner_user_id=? AND p.deleted_at IS NULL AND p.role IS NULL AND ${liveWorkspaceSql}
    ORDER BY p.updated_at DESC,p.id`).all(owner, owner, ...ownerMatchParams(owner)) as unknown as BotMadePage[];
  return pages.map(page => { const task = topOf.get(page.nodeId); return task ? { ...page, task } : page; });
}

/** The same origin and owner rule as Made in the snapshot. */
export function madePage(owner: string, pageId: string): BotMadePage | null {
  return madeBy(owner).find(page => page.id === pageId) ?? null;
}
