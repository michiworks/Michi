import { BOT_HUES, WORK_LIMITS, withWorkState, type BotProfile, type WorkNow, type WorkTask, type DecisionDto } from 'michi-shared';
import { chatHub } from '../../../agents/chatHub';
import { getDb, runInTransaction } from '../../db';
import { ownerMatchParams } from '../../agentOwner';
import { runningWorkIndex } from '../../runningWork/runningWorkService';
import type { WorkLiveFacts, WorkSnapshots } from './contract';
import { madeBy } from './made';
import { decisionsOf, liveWorkspaceSql, requireTask, tasksOf, wholeTree, type BotRow } from './rows';
import { suggestionsFor } from './suggestionRows';
import { talkOf } from './talk';

const actions = new Map<string, WorkNow>();
export function setWorkNow(taskId: string, now: WorkNow | null): void {
  if (now) actions.set(taskId, { ...now }); else actions.delete(taskId);
}
export function botProfile(row: BotRow): BotProfile {
  let hue = 0;
  for (const char of row.name) hue = (hue * 31 + char.codePointAt(0)!) >>> 0;
  return {
    id: row.id, name: row.name, charter: row.role_text, seed: row.seed ?? row.name, hue: row.hue ?? hue % BOT_HUES,
    scope: JSON.parse(row.scope), builtin: row.builtin === 1, nodeId: row.main_node_id ?? '',
    homeWorkspaceId: row.default_workspace_id ?? '', runtime: JSON.parse(row.runtime_profile), permissionTier: row.permission_tier,
    revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at, archivedAt: row.archived_at, unread: !!row.unread,
  };
}

/** The conversations a task is worked in: its own, and the one whose turn works a step. No other can make a task busy. */
function liveNodes(owner: string) {
  return getDb().prepare(`SELECT n.id,n.acp_session_id,n.external_session_id,
    t.turn_id,t.status FROM nodes n JOIN workspaces w ON w.id=n.workspace_id
    LEFT JOIN turns t ON t.turn_id=(SELECT lt.turn_id FROM turns lt WHERE lt.node_id=n.id ORDER BY lt.started_at DESC,lt.rowid DESC LIMIT 1)
    WHERE ${liveWorkspaceSql} AND n.deleted_at IS NULL AND n.purged_at IS NULL
    AND n.id IN (SELECT node_id FROM tasks WHERE owner_user_id=? UNION
      SELECT s.node_id FROM tasks k JOIN turns s ON s.turn_id=k.turn_id WHERE k.owner_user_id=?)`)
    .all(...ownerMatchParams(owner), owner, owner) as unknown as Array<{ id: string; acp_session_id: string | null; external_session_id: string | null; turn_id: string | null; status: string | null }>;
}

export const workLiveFacts: WorkLiveFacts = {
  busyNodes(owner) {
    const busy = new Set(runningWorkIndex.snapshot(owner).entries.map(entry => entry.nodeId));
    for (const node of liveNodes(owner)) {
      // Durable active turns also cover a worker in another backend process.
      const keys = [node.id, node.acp_session_id, node.external_session_id].filter((key): key is string => !!key);
      if (node.status === 'active' || chatHub.activeTurnIdForNode(node.id) || keys.some(key => chatHub.isBusy(key))) busy.add(node.id);
    }
    return busy;
  },
  activeTurns(owner) {
    const active = new Set<string>();
    for (const node of liveNodes(owner)) {
      if (node.status === 'active' && node.turn_id) active.add(node.turn_id);
      const turn = chatHub.activeTurnIdForNode(node.id);
      if (turn) active.add(turn);
    }
    return active;
  },
};

export function taskDtos(owner: string, tasks: WorkTask[], decisions: DecisionDto[] = decisionsOf(owner), live: WorkLiveFacts = workLiveFacts) {
  const openDecision = new Map<string, string>();
  for (const decision of decisions) if (decision.status === 'open' && decision.taskId && !openDecision.has(decision.taskId)) {
    openDecision.set(decision.taskId, decision.id);
  }
  return withWorkState(tasks, { openDecision, busyNodes: live.busyNodes(owner), activeTurns: live.activeTurns(owner) });
}

export function createWorkSnapshots(live: WorkLiveFacts = workLiveFacts): WorkSnapshots {
  return {
    read(owner) {
      return runInTransaction(() => {
        const bots = (getDb().prepare(`SELECT b.*,COALESCE(n.completion_seq,0)>COALESCE(n.seen_completion_seq,0) AS unread
          FROM bots b LEFT JOIN nodes n ON n.id=b.main_node_id WHERE b.owner_user_id=? AND b.archived_at IS NULL
          ORDER BY b.position,b.created_at,b.id`).all(owner) as unknown as BotRow[]).map(botProfile);
        const all = tasksOf(owner), decisions = decisionsOf(owner);
        const recent = Date.now() - WORK_LIMITS.closedWindowMs;
        const included = new Set<string>(), visible = new Set(all.map(task => task.id));
        for (const root of all.filter(task => task.parentId === null || !visible.has(task.parentId))) {
          const tree = wholeTree(all, root.id);
          if (tree.some(task => task.outcome === null || task.seenAt === null || task.closedAt! >= recent)) {
            for (const task of tree) included.add(task.id);
          }
        }
        const tasks = taskDtos(owner, all.filter(task => included.has(task.id)), decisions, live);
        return { bots, tasks, decisions: decisions.filter(d => d.status === 'open' || (d.answeredBy === 'bot' && (d.seenAt === null || d.answeredAt! >= recent)) || (d.taskId !== null && included.has(d.taskId))),
          now: Object.fromEntries(tasks.flatMap(task => { const now = this.now(task.id); return now ? [[task.id, now]] : []; })),
          made: madeBy(owner, all), talk: talkOf(tasks), suggestions: suggestionsFor(owner) };
      });
    },
    tree(owner, taskId) {
      return runInTransaction(() => {
        const all = tasksOf(owner); requireTask(owner, taskId, all);
        const tree = wholeTree(all, taskId), ids = new Set(tree.map(task => task.id));
        const decisions = decisionsOf(owner).filter(d => d.taskId && ids.has(d.taskId));
        return { tasks: taskDtos(owner, tree, decisions, live), decisions, talk: talkOf(tree) };
      });
    },
    now(taskId) { const now = actions.get(taskId); return now ? { ...now } : null; },
  };
}
export const workSnapshots: WorkSnapshots = createWorkSnapshots();
