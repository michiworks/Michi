import { parseRunSummaryV1, type RunSummaryV1 } from 'michi-shared';
import type { SQLOutputValue } from 'node:sqlite';
import { ownerMatchParams, ownerMatchSql } from '../agentOwner';
import { prepareCached, runInTransaction } from '../db';
import { queueRunHeaderChange } from './runEvents';

/** The legacy store that drives the Run. A thread child of a Compare or workflow run has its parent's
 * driver; a spawn_branches child chat has chat_branch (migration 0118). */
export type RunDriver = 'agent_run' | 'multi_model_v1' | 'workflow_v3' | 'observed_hub' | 'history' | 'chat_branch';

export interface RunHeader {
  summary: RunSummaryV1;
  ownerUserId: string;
  driver: RunDriver;
  parentAttemptId: string | null;
  nativeId: string | null;
  expiresAt: number | null;
}

function summary(row: Record<string, SQLOutputValue>): RunSummaryV1 {
  return parseRunSummaryV1({
    version: 1, id: row.id, workspaceId: row.workspace_id, executor: row.executor, skin: row.skin,
    parentRunId: row.parent_run_id, rootRunId: row.root_run_id, nodeId: row.node_id,
    caller: { nodeId: row.caller_node_id, turnId: row.caller_turn_id, messageId: row.caller_message_id, toolCallId: row.caller_tool_call_id },
    title: row.title, runtime: row.runtime, status: row.status, waitingReason: row.waiting_reason,
    activeAttemptId: row.active_attempt_id, revision: row.revision, latestEventSeq: row.latest_event_seq,
    createdAt: row.created_at, startedAt: row.started_at, updatedAt: row.updated_at, endedAt: row.ended_at,
  });
}

const mutableColumns = [
  'parent_run_id', 'parent_attempt_id', 'root_run_id', 'node_id', 'caller_node_id', 'caller_turn_id',
  'caller_message_id', 'caller_tool_call_id', 'skin', 'runtime', 'title', 'status', 'waiting_reason',
  'active_attempt_id', 'revision', 'latest_event_seq', 'created_at', 'started_at', 'updated_at', 'ended_at', 'expires_at',
];
const columns = ['id', 'owner_user_id', 'workspace_id', 'executor', 'driver', 'native_id', ...mutableColumns];
const differs = mutableColumns.map(c => `runs.${c} IS NOT excluded.${c}`).join(' OR ');
const upsert = `INSERT INTO runs (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})
  ON CONFLICT(id) DO UPDATE SET ${['executor', 'driver', ...mutableColumns].map(c => `${c} = excluded.${c}`).join(', ')}
  WHERE runs.driver <> excluded.driver OR runs.revision < excluded.revision OR
    (runs.revision = excluded.revision AND (
      (runs.driver = 'agent_run' AND runs.updated_at < excluded.updated_at) OR (? AND (${differs}))))`;

const scoped = `SELECT r.* FROM runs r JOIN workspaces w ON w.id = r.workspace_id
  WHERE r.owner_user_id = ? AND ${ownerMatchSql('w')}`;

function scope(owner: string): string[] {
  if (!owner.trim()) throw new Error('ownerUserId is required');
  return [owner, ...ownerMatchParams(owner)];
}

export class RunsRepository {
  /** Only a projection read from its source in this transaction may repair
   * differences at the same revision (attempts, FK actions, tied clocks). */
  upsertHeader(header: RunHeader, source?: 'import' | 'live'): 'written' | 'unchanged' | 'collisions' | 'invalidScope' | 'missingParents' {
    const r = parseRunSummaryV1(header.summary);
    const { ownerUserId: owner, driver, nativeId } = header;
    return runInTransaction(() => {
      if (!owner.trim() || !prepareCached(`SELECT 1 FROM workspaces w WHERE w.id = ? AND ${ownerMatchSql('w')}`)
        .get(r.workspaceId, ...ownerMatchParams(owner))) return 'invalidScope';
      const existing = prepareCached('SELECT owner_user_id, workspace_id, driver, executor, runtime, native_id, revision, parent_run_id FROM runs WHERE id = ?').get(r.id);
      // The orphan Michi card and its exact driver share one identity but
      // have independent revision clocks. Either source can appear first.
      const script = (d: unknown) => d === 'workflow_v3' || d === 'multi_model_v1';
      const cardTransition = source && existing?.runtime === 'michi' && r.runtime === 'michi' &&
        ((existing.driver === 'history' && script(driver)) || (script(existing.driver) && driver === 'history'));
      if (existing && (existing.owner_user_id !== owner || existing.workspace_id !== r.workspaceId ||
        (!cardTransition && (existing.driver !== driver || existing.executor !== r.executor)) || existing.native_id !== nativeId ||
        (r.executor === 'observed' && existing.runtime !== r.runtime))) return 'collisions';
      if (source === 'live' && existing && !cardTransition && Number(existing.revision) > r.revision) {
        throw new Error('run header revision is newer than its source');
      }
      if (r.executor === 'observed' && prepareCached(`SELECT 1 FROM runs WHERE executor = 'observed'
        AND owner_user_id = ? AND runtime = ? AND native_id = ? AND id <> ?`).get(owner, r.runtime, nativeId, r.id)) return 'collisions';
      if (r.parentRunId !== null && !prepareCached(`SELECT 1 FROM runs WHERE id = ? AND owner_user_id = ?
        AND workspace_id = ? AND root_run_id = ?`).get(r.parentRunId, owner, r.workspaceId, r.rootRunId)) return 'missingParents';
      // A pruned caller turn/message can survive as a historical anchor. An existing
      // anchor must belong to this workspace and, when supplied, this caller node.
      const foreignAnchor = prepareCached(`SELECT 1 FROM nodes WHERE id IN (?, ?) AND workspace_id <> ?
        UNION ALL SELECT 1 FROM turns t JOIN nodes n ON n.id = t.node_id
          WHERE t.turn_id = ? AND (n.workspace_id <> ? OR n.id <> ?)
        UNION ALL SELECT 1 FROM messages m JOIN nodes n ON n.id = m.node_id
          WHERE m.id = ? AND (n.workspace_id <> ? OR n.id <> ?)
        UNION ALL SELECT 1 FROM agent_run_attempts WHERE (id = ? AND run_id <> ?) OR (id = ? AND run_id IS NOT ?)
        LIMIT 1`)
        .get(r.nodeId, r.caller.nodeId, r.workspaceId, r.caller.turnId, r.workspaceId, r.caller.nodeId,
          r.caller.messageId, r.workspaceId, r.caller.nodeId, r.activeAttemptId, r.id, header.parentAttemptId, r.parentRunId);
      if (foreignAnchor) return 'invalidScope';
      const result = prepareCached(upsert).run(
        r.id, owner, r.workspaceId, r.executor, driver, nativeId,
        r.parentRunId, header.parentAttemptId, r.rootRunId, r.nodeId, r.caller.nodeId, r.caller.turnId,
        r.caller.messageId, r.caller.toolCallId, r.skin, r.runtime, r.title, r.status, r.waitingReason,
        r.activeAttemptId, r.revision, r.latestEventSeq, r.createdAt, r.startedAt, r.updatedAt, r.endedAt, header.expiresAt, Number(!!source),
      );
      if (!result.changes) return 'unchanged';
      queueRunHeaderChange({ ownerUserId: owner, workspaceId: r.workspaceId, runId: r.id, kind: 'upsert' },
        r.parentRunId, existing?.parent_run_id as string | null | undefined);
      return 'written';
    });
  }

  getRun(owner: string, id: string): RunSummaryV1 | null {
    const row = prepareCached(`${scoped} AND r.id = ?`).get(...scope(owner), id);
    return row ? summary(row) : null;
  }

  listForWorkspace(owner: string, workspaceId: string, options: {
    limit?: number; cursor?: Pick<RunSummaryV1, 'updatedAt' | 'id'> | null;
  } = {}): RunSummaryV1[] {
    const { cursor } = options;
    const limit = Math.max(1, Math.min(100, options.limit ?? 50));
    return prepareCached(`${scoped} AND r.workspace_id = ? ${cursor ? 'AND (r.updated_at, r.id) < (?, ?)' : ''}
      ORDER BY r.updated_at DESC, r.id DESC LIMIT ?`)
      .all(...scope(owner), workspaceId, ...(cursor ? [cursor.updatedAt, cursor.id] : []), limit).map(summary);
  }

  listChildren(owner: string, parentRunId: string): RunSummaryV1[] {
    return prepareCached(`${scoped} AND r.parent_run_id = ? AND EXISTS
      (SELECT 1 FROM runs p WHERE p.id = r.parent_run_id AND p.owner_user_id = r.owner_user_id AND p.workspace_id = r.workspace_id)
      ORDER BY r.created_at, r.id`).all(...scope(owner), parentRunId).map(summary);
  }

  listByCallerNode(owner: string, nodeId: string): RunSummaryV1[] {
    return prepareCached(`${scoped} AND r.caller_node_id = ? AND EXISTS
      (SELECT 1 FROM nodes n WHERE n.id = r.caller_node_id AND n.workspace_id = r.workspace_id)
      ORDER BY r.updated_at DESC, r.id DESC`).all(...scope(owner), nodeId).map(summary);
  }
}
