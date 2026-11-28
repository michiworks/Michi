import {
  AgentRunEventType, AgentRunStatus, isRecord, isWorkflowRunTerminal,
  type AgentRunEventV1, type WorkflowRunDtoV1,
} from 'michi-shared';
import { DEFAULT_PLATFORM_POLICY } from '../../agents/runs/effectivePermissionPolicy';
import type { AgentRunEventBus } from '../../agents/runs/agentRunEventBus';
import { prepareCached, runInTransaction } from '../db';
import { effectiveDelegationPolicyForChat } from '../delegationPolicies';
import { log } from '../logger';
import type { WorkflowRunHub } from '../workflowRunHub';
import { RunLedger } from './ledger';

type Context = { rootRunId: string; owner: string; workspace: string; chat: string | null };
type Mismatch = 'shadow_would_refuse' | 'legacy_would_refuse';

function agentContext(ledger: RunLedger, runId: string): Context | undefined {
  // Fresh claims can precede the background header import. Walk only the
  // same owner's legacy ancestors, stopping at the first unified header.
  let context: Context | undefined;
  let id: string | null = runId;
  const seen = new Set<string>();
  while (id !== null) {
    if (seen.has(id)) return undefined;
    seen.add(id);
    const header = ledger.header(id);
    if (header) {
      if (context && (header.owner !== context.owner || header.workspace !== context.workspace)) return undefined;
      return { ...header, chat: header.chat ?? context?.chat ?? null };
    }
    const row = prepareCached(`SELECT owner_user_id AS owner, workspace_id AS workspace, parent_node_id AS chat,
      coalesce(workflow_run_id, parent_run_id) AS parent FROM agent_runs WHERE id = ?
      UNION ALL SELECT owner_user_id, workspace_id, caller_node_id, NULL FROM multi_model_runs WHERE id = ?`)
      .get(id, id) as Omit<Context, 'rootRunId'> & { parent: string | null } | undefined;
    if (!row || (context && (row.owner !== context.owner || row.workspace !== context.workspace))) return undefined;
    context = { rootRunId: id, owner: row.owner, workspace: row.workspace, chat: row.chat ?? context?.chat ?? null };
    id = row.parent;
  }
  return context;
}

function scope(context: Context) {
  const platform = DEFAULT_PLATFORM_POLICY.maxConcurrentRuns;
  const chatLimit = context.chat ? effectiveDelegationPolicyForChat(context.owner, context.chat)?.limits?.maxConcurrentPerChat : undefined;
  const limit = Math.min(platform, chatLimit ?? platform);
  return {
    rootRunId: context.rootRunId,
    chatScope: context.chat === null ? null : JSON.stringify([context.owner, context.workspace, context.chat]),
    limits: { rootConcurrency: limit, chatConcurrency: limit },
  };
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function chargeEvent(ledger: RunLedger, event: AgentRunEventV1) {
  if (!event.attemptId || !isRecord(event.payload)) return;
  const { inputTokens, outputTokens, totalTokens, charge, costMicros } = event.payload;
  const spendMicros = isRecord(charge) && charge.unit === 'USD' && typeof charge.amount === 'number'
    ? count(Math.round(charge.amount * 1_000_000)) : count(costMicros);
  // Each committed Usage is a turn summary, with a durable sequence even
  // when several turns in an attempt used the same prompt/model.
  ledger.charge({
    runId: event.runId, attemptId: event.attemptId, sourceKey: `usage:${event.seq}`,
    tokens: inputTokens == null && outputTokens == null ? count(totalTokens) : count(inputTokens) + count(outputTokens),
    spendMicros,
  });
}

interface SayEffect {
  key: string;
  settled: number;
  tokens: number | null;
  recorded: number | null;
  admission: string | null;
}

function sayEffects(runId: string): SayEffect[] {
  // Cards coalesce rapid completions, fold loop rounds, and omit earlier
  // retries. The effect log keeps their final usage and full occurrence keys.
  return prepareCached(`SELECT e.key, e.status NOT IN ('running','waiting') AS settled,
    json_extract(e.usage_json, '$.totalTokens') AS tokens, u.tokens AS recorded, a.state AS admission
    FROM workflow_effects e
    LEFT JOIN run_admissions a ON a.run_id = e.run_id AND a.task_key = e.key AND a.attempt_id = e.key
    LEFT JOIN run_usage u ON u.run_id = e.run_id AND u.attempt_id = e.key AND u.source_key = e.key
    WHERE e.run_id = ? AND e.kind = 'say' AND e.started_at IS NOT NULL AND e.status <> 'pending'
      AND (a.state IS NOT 'released' OR (e.usage_json IS NOT NULL AND u.tokens IS NOT json_extract(e.usage_json, '$.totalTokens')))
    ORDER BY settled DESC, e.started_at, e.key`).all(runId) as unknown as SayEffect[];
}

export function startRunLedgerShadow(options: {
  agentEvents: Pick<AgentRunEventBus, 'subscribeAll'>;
  workflowRuns: Pick<WorkflowRunHub, 'subscribe'>;
  report?: (rootRunId: string, direction: Mismatch, reason: string) => void;
}): () => void {
  if (process.env.MICHI_DISABLE_RUN_LEDGER === '1') return () => {};
  const ledger = new RunLedger();
  const reported = { shadow_would_refuse: new Set<string>(), legacy_would_refuse: new Set<string>() };
  function report(rootRunId: string, direction: Mismatch, reason: string) {
    const roots = reported[direction];
    if (roots.has(rootRunId)) return;
    roots.add(rootRunId);
    if (options.report) options.report(rootRunId, direction, reason);
    else log.info('chat', 'Run ledger shadow admission mismatch', { rootRunId, direction, reason, roots: roots.size });
  }

  try { ledger.recover(); } catch (error) {
    log.warn('boot', 'Run ledger shadow recovery failed', { error: String(error) });
  }
  // Both buses isolate a failing listener from the production coordinator.
  const stopAgent = options.agentEvents.subscribeAll((event) => {
    const { runId, attemptId, type, payload } = event;
    if (type === AgentRunEventType.Usage) return chargeEvent(ledger, event);
    if (type === AgentRunEventType.RecoveryStarted) return ledger.release({ runId });
    if (type !== AgentRunEventType.RunStatusChanged || !isRecord(payload)) return;
    const key = { runId, taskKey: runId, attemptId: attemptId ?? `claim:${event.seq}` };
    if (payload.to === AgentRunStatus.Completed || payload.to === AgentRunStatus.Failed || payload.to === AgentRunStatus.Cancelled) {
      return runInTransaction(() => {
        if (attemptId) ledger.bindPreparingAttempt(key); // Runtime startup may have failed before running.
        ledger.release({ runId });
      });
    }
    if (payload.to !== AgentRunStatus.Preparing && payload.to !== AgentRunStatus.Running) return;
    const context = agentContext(ledger, runId);
    if (!context) return;
    const admission = scope(context);
    const decision = runInTransaction(() => {
      // Expired lease reclamation can commit recovery without a broadcast.
      const replacingAttempt = payload.from === AgentRunStatus.Recovering && payload.to === AgentRunStatus.Preparing;
      if (attemptId && payload.to === AgentRunStatus.Running) ledger.bindPreparingAttempt(key);
      const result = ledger.reserve({ ...admission, ...key }, replacingAttempt);
      if (payload.to === AgentRunStatus.Running) ledger.activate(key);
      return result;
    });
    if (decision.decision === 'would_refuse') report(context.rootRunId, 'shadow_would_refuse', decision.reason);
  });

  const stopWorkflow = options.workflowRuns.subscribe((owner, run, previous) => {
    if (run.runtime !== 'michi' || !run.scriptPlan) return;
    const context = ledger.header(run.id) ?? { rootRunId: run.id, owner, workspace: run.workspaceId, chat: run.nodeId };
    const newBudgetHold = run.approvals?.some(a => a.kind === 'budget' && !previous.approvals?.some(p => p.id === a.id));
    const effects = sayEffects(run.id);
    if (!effects.length && !newBudgetHold && !isWorkflowRunTerminal(run.status)) return;
    const admission = scope(context);
    const liveUsage = new Map(run.nodes.map(n => [n.effectKey, n.usage?.totalTokens]));
    const mismatch = runInTransaction(() => {
      let refusal: string | null = null;
      for (const effect of effects) {
        // One say effect may run several thread turns. Its cumulative reading
        // belongs to this execution key, including the retry suffix when present.
        const key = { runId: run.id, taskKey: effect.key, attemptId: effect.key };
        if (!effect.admission) {
          const decision = ledger.reserve({ ...admission, ...key });
          if (!effect.settled && decision.decision === 'would_refuse') refusal = decision.reason;
        }
        if (effect.settled) ledger.release(key);
        else if (effect.admission !== 'active') ledger.activate(key);
        const tokens = effect.tokens ?? liveUsage.get(effect.key);
        if (tokens != null && tokens !== effect.recorded) {
          ledger.charge({ ...key, sourceKey: effect.key, tokens, spendMicros: 0 });
        }
      }
      if (isWorkflowRunTerminal(run.status)) ledger.release({ runId: run.id });
      return refusal;
    });
    if (mismatch) report(context.rootRunId, 'shadow_would_refuse', mismatch);
    // A script budget approval is public evidence of held work. Pre-spawn
    // chat refusals and errors caught by the guest never reach either bus.
    if (newBudgetHold && hasPendingAgentStep(run) && ledger.compare(admission).decision === 'admitted') {
      report(context.rootRunId, 'legacy_would_refuse', 'workflow_budget');
    }
  });
  return () => { stopAgent(); stopWorkflow(); };
}

function hasPendingAgentStep(run: WorkflowRunDtoV1) {
  return !!prepareCached(`SELECT 1 FROM workflow_effects WHERE run_id = ? AND kind IN ('agent','say')
    AND status = 'pending' LIMIT 1`).get(run.id);
}
