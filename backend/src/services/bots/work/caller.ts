import type { BotConversationPlace } from 'michi-shared';
import { getDb, isDbOpen } from '../../db';
import { LOCAL_AGENT_OWNER_ID, ownerMatchParams } from '../../agentOwner';
import { getNodeSessionBinding } from '../../repository/ownership';
import { liveWorkspaceSql, tasksOf, wholeTree } from './rows';

/**
 * What a Bot's conversation is for, read from the rows and never from the
 * model. main: the talk with the Bot. task: one task's own conversation.
 * routine: one run of a routine. branch: a side talk a person opened from any
 * of them; it is an ordinary conversation, with none of the work tools.
 */
export type WorkRole = 'main' | 'task' | 'routine' | 'branch';

export interface WorkCaller {
  ownerUserId: string;
  botId: string;
  role: WorkRole;
  /** The task this conversation, or the one it branches from, is worked in. */
  taskId: string | null;
  routineId: string | null;
  workspaceId: string;
  nodeId: string;
  turnId: string | null;
}

/** For what the backend itself runs there (a turn, a wake): the owner is the one whose Bot the conversation is. */
export function nodeWork(nodeId: string): WorkCaller | null {
  if (!isDbOpen()) return null;
  const row = getDb().prepare('SELECT b.owner_user_id AS owner FROM nodes n JOIN bots b ON b.id=n.bot_id WHERE n.id=?').get(nodeId) as { owner: string } | undefined;
  return row ? workCaller(nodeId, row.owner) : null;
}

export const liveBots = (owner: string): Array<{ id: string; name: string }> =>
  getDb().prepare('SELECT id,name FROM bots WHERE owner_user_id=? AND archived_at IS NULL ORDER BY position,created_at,id').all(owner) as unknown as Array<{ id: string; name: string }>;
export const liveWorkspaces = (owner: string): Array<{ id: string; name: string }> =>
  getDb().prepare(`SELECT w.id,w.name FROM workspaces w WHERE ${liveWorkspaceSql} ORDER BY w.created_at,w.id`).all(...ownerMatchParams(owner)) as unknown as Array<{ id: string; name: string }>;

/** The conversation with a Bot of this owner. */
export function mainNodeOf(owner: string, botId: string): string | null {
  return (getDb().prepare('SELECT main_node_id AS id FROM bots WHERE id=? AND owner_user_id=? AND archived_at IS NULL')
    .get(botId, owner) as { id: string | null } | undefined)?.id ?? null;
}

/** Where Bot mode shows a conversation; null for one that is no live Bot's. */
export function conversationPlace(nodeId: string, owner: string): BotConversationPlace | null {
  const caller = workCaller(nodeId, owner);
  if (!caller) return null;
  const top = caller.taskId ? wholeTree(tasksOf(owner), caller.taskId)[0]?.id ?? null : null;
  return {
    botId: caller.botId, at: caller.role === 'main' || caller.role === 'task' ? caller.role : 'aside',
    taskId: top, stepId: top === caller.taskId ? null : caller.taskId,
  };
}

/** Null for an ordinary conversation, one of an archived Bot, or one that is not the owner's. */
export function workCaller(identifier: string | null | undefined, owner?: string | null): WorkCaller | null {
  const ownerUserId = owner ?? (process.env.MICHI_CLOUD === '1' ? null : LOCAL_AGENT_OWNER_ID);
  if (!identifier || !ownerUserId || !isDbOpen()) return null;
  const nodeId = getNodeSessionBinding(identifier, ownerUserId)?.nodeId;
  if (!nodeId) return null;
  const row = getDb().prepare(`SELECT n.id,n.workspace_id,n.scheduled_only_job_id,b.id AS bot_id,b.main_node_id
    FROM nodes n JOIN bots b ON b.id=n.bot_id WHERE n.id=? AND b.owner_user_id=? AND b.archived_at IS NULL`)
    .get(nodeId, ownerUserId) as {
      id: string; workspace_id: string; scheduled_only_job_id: string | null; bot_id: string; main_node_id: string | null;
    } | undefined;
  if (!row) return null;
  const task = row.id === row.main_node_id ? undefined : getDb().prepare(`WITH RECURSIVE chain(id,parent_node_id,workspace_id,depth) AS (
      SELECT id,parent_node_id,workspace_id,0 FROM nodes WHERE id=?
      UNION ALL SELECT n.id,n.parent_node_id,n.workspace_id,c.depth+1 FROM nodes n JOIN chain c ON n.id=c.parent_node_id AND n.workspace_id=c.workspace_id
        WHERE c.depth<100
    ) SELECT k.id,c.depth FROM chain c JOIN tasks k ON k.node_id=c.id AND k.place='own' AND k.owner_user_id=? ORDER BY c.depth LIMIT 1`)
    .get(row.id, ownerUserId) as { id: string; depth: number } | undefined;
  const turn = getDb().prepare("SELECT turn_id FROM turns WHERE node_id=? AND status='active' ORDER BY started_at DESC,rowid DESC LIMIT 1")
    .get(row.id) as { turn_id: string } | undefined;
  return {
    ownerUserId, botId: row.bot_id, workspaceId: row.workspace_id, nodeId: row.id, turnId: turn?.turn_id ?? null,
    role: row.id === row.main_node_id ? 'main' : task?.depth === 0 ? 'task' : row.scheduled_only_job_id ? 'routine' : 'branch',
    taskId: task?.id ?? null, routineId: row.scheduled_only_job_id,
  };
}
