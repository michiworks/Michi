import { prepareCached, runInTransaction } from '../db';

interface AdmissionKey {
  runId: string;
  taskKey: string;
  attemptId: string;
}

interface AdmissionScope {
  rootRunId: string;
  chatScope: string | null;
  limits: { rootConcurrency: number; chatConcurrency: number };
}

type Decision =
  | { decision: 'admitted'; reason: null }
  | { decision: 'would_refuse'; reason: 'root_concurrency' | 'chat_concurrency' };

const admitted = { decision: 'admitted', reason: null } as const;

export class RunLedger {
  /** Descendants without a chat anchor inherit the root's chat. */
  header(runId: string) {
    return prepareCached(`SELECT r.root_run_id AS rootRunId, r.owner_user_id AS owner,
      r.workspace_id AS workspace, coalesce(root.caller_node_id, r.caller_node_id) AS chat
      FROM runs r LEFT JOIN runs root ON root.id = r.root_run_id
        AND root.owner_user_id = r.owner_user_id AND root.workspace_id = r.workspace_id
      WHERE r.id = ?`).get(runId) as
      { rootRunId: string; owner: string; workspace: string; chat: string | null } | undefined;
  }

  /** A read-only comparison for a legacy admission that was held before work started. */
  compare({ rootRunId, chatScope, limits }: AdmissionScope): Decision {
    const counts = prepareCached(`SELECT
      (SELECT json_extract(limits_json, '$.rootConcurrency') FROM run_budgets WHERE root_run_id = ?) AS rootLimit,
      (SELECT count(*) FROM run_admissions WHERE root_run_id = ? AND state IN ('reserved','active')) AS inRoot,
      (SELECT count(*) FROM run_admissions WHERE chat_scope = ? AND state IN ('reserved','active')) AS inChat`)
      .get(rootRunId, rootRunId, chatScope) as { rootLimit: number | null; inRoot: number; inChat: number };
    if (counts.inRoot >= (counts.rootLimit ?? limits.rootConcurrency)) return { decision: 'would_refuse', reason: 'root_concurrency' };
    if (chatScope !== null && counts.inChat >= limits.chatConcurrency) return { decision: 'would_refuse', reason: 'chat_concurrency' };
    return admitted;
  }

  reserve(input: AdmissionKey & AdmissionScope, replacingRunAttempt = false): Decision {
    const { runId, taskKey, attemptId, rootRunId, chatScope, limits } = input;
    return runInTransaction(() => {
      const existing = prepareCached('SELECT 1 FROM run_admissions WHERE run_id = ? AND task_key = ? AND attempt_id = ?')
        .get(runId, taskKey, attemptId);
      if (existing) return admitted; // Replay consumes no additional slot, including after release.
      const now = Date.now();
      // Take the SQLite writer lock before sampling either count. The first
      // reservation fixes the tree's ceiling; the chat policy is current.
      prepareCached(`INSERT INTO run_budgets(root_run_id, limits_json, started_at) VALUES (?, ?, ?)
        ON CONFLICT(root_run_id) DO NOTHING`).run(rootRunId, JSON.stringify(limits), now);
      if (replacingRunAttempt) this.release({ runId });
      const decision = this.compare(input);
      prepareCached(`INSERT INTO run_admissions(run_id, task_key, attempt_id, root_run_id, chat_scope, state, ordinal, created_at)
        SELECT ?, ?, ?, ?, ?, 'reserved', coalesce(max(ordinal), 0) + 1, ?
        FROM run_admissions WHERE root_run_id = ?`).run(runId, taskKey, attemptId, rootRunId, chatScope, now, rootRunId);
      return decision;
    });
  }

  /** The coordinator publishes its preparing claim before allocating the attempt UUID. */
  bindPreparingAttempt({ runId, taskKey, attemptId }: AdmissionKey) {
    prepareCached(`UPDATE run_admissions SET attempt_id = ? WHERE run_id = ? AND task_key = ?
      AND attempt_id GLOB 'claim:*' AND state = 'reserved'`).run(attemptId, runId, taskKey);
  }

  activate({ runId, taskKey, attemptId }: AdmissionKey) {
    prepareCached(`UPDATE run_admissions SET state = 'active'
      WHERE run_id = ? AND task_key = ? AND attempt_id = ? AND state = 'reserved'`).run(runId, taskKey, attemptId);
  }

  release(key: AdmissionKey | { runId: string }) {
    const where = 'taskKey' in key ? ' AND task_key = ? AND attempt_id = ?' : '';
    prepareCached(`UPDATE run_admissions SET state = 'released', released_at = ?
      WHERE run_id = ? AND state IN ('reserved','active')${where}`)
      .run(Date.now(), key.runId, ...('taskKey' in key ? [key.taskKey, key.attemptId] : []));
  }

  charge({ runId, attemptId, sourceKey, tokens, spendMicros }: {
    runId: string; attemptId: string; sourceKey: string; tokens: number; spendMicros: number;
  }) {
    prepareCached(`INSERT INTO run_usage(run_id, attempt_id, source_key, tokens, spend_micros, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(run_id, attempt_id, source_key) DO UPDATE SET
      tokens = excluded.tokens, spend_micros = excluded.spend_micros, recorded_at = excluded.recorded_at
      WHERE tokens <> excluded.tokens OR spend_micros <> excluded.spend_micros`)
      .run(runId, attemptId, sourceKey, tokens, spendMicros, Date.now());
  }

  totals(rootRunId: string): { tokens: number; spendMicros: number } {
    const row = prepareCached(`SELECT coalesce(sum(tokens), 0) AS tokens, coalesce(sum(spend_micros), 0) AS spendMicros
      FROM run_usage WHERE run_id IN (
        SELECT id FROM runs WHERE root_run_id = ?
        UNION ALL SELECT ? WHERE NOT EXISTS (SELECT 1 FROM runs WHERE id = ?)
      )`).get(rootRunId, rootRunId, rootRunId)!;
    return { tokens: Number(row.tokens), spendMicros: Number(row.spendMicros) };
  }

  recover(): number {
    // During header rollout, a driver can still be live when its header has
    // not been imported yet. Its committed status also closes stale headers.
    return Number(prepareCached(`UPDATE run_admissions AS a SET state = 'released', released_at = ?
      WHERE state IN ('reserved','active') AND coalesce(
        (SELECT completed_at IS NOT NULL FROM agent_runs WHERE id = a.run_id),
        (SELECT ended_at IS NOT NULL FROM multi_model_runs WHERE id = a.run_id),
        (SELECT ended_at IS NOT NULL FROM runs WHERE id = a.run_id), 1
      )`).run(Date.now()).changes);
  }
}
