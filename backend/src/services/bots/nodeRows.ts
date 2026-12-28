import { getDb, isDbOpen } from '../db';
import { ownerMatchParams, ownerMatchSql } from '../agentOwner';

// The node, turn and workspace reads the Bot code in the agent and route
// layers needs, which reach the database through services, not the raw
// handle (backend/scripts/dependencyRules.cjs). Each answers "none" while no
// database is open.

/** Whether the node is a Bot's conversation: its main chat or a task session. */
export function isBotNode(nodeId: string): boolean {
  if (!isDbOpen()) return false;
  return !!(getDb().prepare('SELECT bot_id FROM nodes WHERE id=?').get(nodeId) as { bot_id: string | null } | undefined)?.bot_id;
}

/** Whether the node is the conversation with a Bot, not one of its tasks. */
export function isBotMainNode(nodeId: string): boolean {
  return isDbOpen() && getDb().prepare('SELECT 1 FROM bots WHERE main_node_id=? AND archived_at IS NULL').get(nodeId) !== undefined;
}

/** The owner's live workspace used most recently, where the built-in Bot is placed. */
export function latestLiveWorkspaceId(owner: string): string | undefined {
  if (!isDbOpen()) return undefined;
  return (getDb().prepare(`SELECT w.id FROM workspaces w WHERE ${ownerMatchSql()}
      AND w.deleted_at IS NULL AND w.archived_at IS NULL AND w.purged_at IS NULL
      ORDER BY COALESCE((SELECT MAX(t.last_active_at) FROM trees t WHERE t.workspace_id=w.id AND t.archived_at IS NULL),
        w.updated_at) DESC, w.id LIMIT 1`).get(...ownerMatchParams(owner)) as { id: string } | undefined)?.id;
}
