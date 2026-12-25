import { codePoints, type BotProfile, type DecisionDto, type WorkTask } from 'michi-shared';
import { getDb } from '../../db';
import { ownerMatchParams, ownerMatchSql } from '../../agentOwner';
import { BotError } from '../contract';
import { botEvents } from '../events';

type Stored<T> = { [K in keyof T]: T[K] };
export interface BotRow {
  id: string; name: string; role_text: string; seed: string | null; hue: number | null; scope: string;
  builtin: number; main_node_id: string | null; default_workspace_id: string | null;
  runtime_profile: string; permission_tier: BotProfile['permissionTier']; revision: number;
  created_at: number; updated_at: number; archived_at: number | null; unread?: number;
}

export const liveWorkspaceSql = `${ownerMatchSql()} AND w.deleted_at IS NULL AND w.archived_at IS NULL AND w.purged_at IS NULL`;

export function botRow(owner: string, id: string): BotRow {
  const row = getDb().prepare('SELECT * FROM bots WHERE owner_user_id=? AND id=? AND archived_at IS NULL').get(owner, id) as unknown as BotRow | undefined;
  if (!row) throw new BotError('not_found', `Bot ${id} not found`);
  return row;
}

export function text(value: string, name: string, limit: number, required = false): string {
  if (typeof value !== 'string' || codePoints(value) > limit || (required && !value.trim())) {
    throw new BotError('invalid', `${name} must ${required ? 'be nonempty and ' : ''}fit in ${limit} characters`);
  }
  return value;
}
export function timestamp(value: number | null | undefined, name: string): void {
  if (value != null && (!Number.isSafeInteger(value) || value < 0)) throw new BotError('invalid', `Invalid ${name}`);
}

const taskColumns = `t.id,t.bot_id AS botId,t.parent_id AS parentId,t.after_id AS afterId,t.position,t.title,t.detail,
 t.detail_was AS detailWas,t.place,t.workspace_id AS workspaceId,t.node_id AS nodeId,t.turn_id AS turnId,
 t.outcome,t.result,t.answer,t.did,t.why,t.words,t.waits_for AS waitsFor,t.check_at AS checkAt,t.routine_id AS routineId,
 t.from_node_id,t.from_message_id,t.halted_at AS haltedAt,t.closed_at AS closedAt,t.seen_at AS seenAt,
 t.created_at AS createdAt,t.updated_at AS updatedAt`;
const decisionColumns = `d.id,d.bot_id AS botId,d.workspace_id AS workspaceId,d.task_id AS taskId,d.node_id AS nodeId,
 d.source,d.ref,d.question,d.why,d.options,d.pick,d.act,d.stakes,d.answer,d.answered_by AS answeredBy,d.status,
 d.asked_at AS askedAt,d.answered_at AS answeredAt,d.due_at AS dueAt,d.seen_at AS seenAt`;
type TaskRow = Omit<Stored<WorkTask>, 'did' | 'words' | 'from'> & { did: string; words: string; from_node_id: string | null; from_message_id: string | null };
type DecisionRow = Omit<Stored<DecisionDto>, 'options'> & { options: string };
export function tasksOf(owner: string): WorkTask[] {
  const rows = getDb().prepare(`SELECT ${taskColumns} FROM tasks t
    JOIN bots b ON b.id=t.bot_id AND b.owner_user_id=t.owner_user_id AND b.archived_at IS NULL
    JOIN workspaces w ON w.id=t.workspace_id WHERE t.owner_user_id=? AND ${liveWorkspaceSql}
    ORDER BY t.created_at,t.position,t.id`).all(owner, ...ownerMatchParams(owner)) as unknown as TaskRow[];
  return rows.map(({ from_node_id, from_message_id, ...row }) => ({ ...row, did: JSON.parse(row.did), words: JSON.parse(row.words),
    from: from_node_id && from_message_id ? { nodeId: from_node_id, messageId: from_message_id } : null }));
}
export function decisionsOf(owner: string): DecisionDto[] {
  const rows = getDb().prepare(`SELECT ${decisionColumns} FROM decisions d
    JOIN bots b ON b.id=d.bot_id AND b.owner_user_id=d.owner_user_id AND b.archived_at IS NULL
    JOIN workspaces w ON w.id=d.workspace_id WHERE d.owner_user_id=? AND ${liveWorkspaceSql}
    ORDER BY d.asked_at,d.id`).all(owner, ...ownerMatchParams(owner)) as unknown as DecisionRow[];
  return rows.map(row => ({ ...row, options: JSON.parse(row.options) }));
}
export function requireTask(owner: string, id: string, rows = tasksOf(owner)): WorkTask {
  const task = rows.find(row => row.id === id);
  if (!task) throw new BotError('not_found', `Task ${id} not found`);
  return task;
}
export function requireDecision(owner: string, id: string): DecisionDto {
  const decision = decisionsOf(owner).find(row => row.id === id);
  if (!decision) throw new BotError('not_found', `Decision ${id} not found`);
  return decision;
}
export function subtree(rows: readonly WorkTask[], id: string): WorkTask[] {
  const children = new Map<string, WorkTask[]>();
  for (const task of rows) if (task.parentId) {
    const list = children.get(task.parentId) ?? [];
    list.push(task); children.set(task.parentId, list);
  }
  const found: WorkTask[] = [], seen = new Set<string>();
  const visit = (task: WorkTask) => {
    if (seen.has(task.id)) return;
    seen.add(task.id); found.push(task);
    for (const child of children.get(task.id) ?? []) visit(child);
  };
  const root = rows.find(t => t.id === id);
  if (root) visit(root);
  return found;
}
export function wholeTree(rows: readonly WorkTask[], id: string): WorkTask[] {
  const byId = new Map(rows.map(row => [row.id, row])), seen = new Set<string>();
  let at = byId.get(id);
  if (!at) return [];
  while (at.parentId && byId.has(at.parentId) && !seen.has(at.id)) {
    seen.add(at.id); at = byId.get(at.parentId)!;
  }
  return subtree(rows, at.id);
}
export function updateTask(owner: string, id: string, patch: Record<string, string | number | null>): void {
  const values = { ...patch, updated_at: Date.now() };
  getDb().prepare(`UPDATE tasks SET ${Object.keys(values).map(key => `${key}=?`).join(',')} WHERE id=? AND owner_user_id=?`)
    .run(...Object.values(values), id, owner);
}
/** Work frames invalidate an owner's snapshot, even when one edit spans several Bots. */
export function publishWork(owner: string): void {
  botEvents.publish(owner, { change: 'work', botId: '', workspaceId: '' });
}
