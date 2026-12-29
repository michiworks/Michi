import { deniedTool, permissionDenialFromEvent } from '../agents/runs/agentRunPermissionReview';
import { randomUUID } from 'node:crypto';
import {
  AGENT_RUN_LIMITS,
  AGENT_RUN_TERMINAL_STATUSES,
  AgentRunCompletionMode,
  AgentRunEventType,
  type AgentRunDelegationV1,
  readRunDelegation,
  AgentRunStatus,
  AgentRunWaitingReason,
  parseAgentRunDtoV1,
  parseAgentRunEventV1,
  parseAgentRunWatchDtoV1,
  type AgentAttemptStatus,
  type AgentInteractionKind,
  type AgentInteractionStatus,
  type AgentRunContextManifestV1,
  type AgentRunDtoV1,
  type AgentRunAttemptDtoV1,
  type AgentRunEventV1,
  type AgentRunInteractionDtoV1,
  type AgentRunListQueryV1,
  type AgentRunServiceTierV1,
  type AgentRunStopReasonV1,
  type AgentRunWatchDtoV1,
  type EffectiveAgentDefinitionV1,
  type ExecutionEnvironmentSnapshotV1,
  type ExpectedResultContractV1,
  type JsonValue,
  type RecoveryEnvelopeV1,
  type ResultBundleV1,
  type RuntimeProfileV1,
  type StructuredRunErrorV1,
  type WatchConditionV1,
} from 'michi-shared';
import { getDb, runInTransaction } from './db';
import { deleteAgentRunHeaders, syncRunHeader, writeRunSource } from './runs/runDualWrite';
import { withCommandReceipt } from './commandReceipts';
import { log } from './logger';
import { workspaceOwnerMatches } from './agentOwner';
import { assertAgentOwnerWritable } from './agentOwnerDeletionGate';
import { assertAgentRunTransition, assertWaitingProjection, isTerminalRunStatus } from '../agents/runs/agentRunStateMachine';
import { backendPermissionDenial } from '../agents/runs/agentRunInteractions';
import { decodeInheritedPermissions, snapshotChatPermissions, type InheritedPermissionSnapshot } from '../agents/runs/inheritedPermissions';
import { resolveChatApproveForMe, resolveChatPermissionMode } from './chatPermissions';
import { guardForApprovals, turnGuard } from './turnGuard';
import { planWaitingRunRestart } from '../agents/runs/agentRunRecovery';
import { oweWake, pendingRunWakeSql, runHeldByPendingWake, settleOrphanedWakeWatches } from './wakes/wakeStore';

export interface AgentRunsRepositoryDeps {
  now?: () => number;
  createId?: (kind: 'run' | 'attempt' | 'interaction' | 'watch') => string;
}

export interface CreateAgentRunInput {
  fixedRunId?: string;
  outsideSourced?: true;
  operationId: string;
  ownerUserId: string;
  workspaceId: string;
  definitionId: string | null;
  definitionRevision: number | null;
  effectiveDefinition: EffectiveAgentDefinitionV1;
  invocationMode: 'delegated' | 'manual';
  completionMode: AgentRunCompletionMode;
  parentRunId: string | null;
  parentAttemptId: string | null;
  parentNodeId: string | null;
  parentTurnId: string | null;
  parentMessageId: string | null;
  parentToolCallId: string | null;
  task: string;
  contextManifest: AgentRunContextManifestV1;
  expectedResult: ExpectedResultContractV1 | null;
  executionEnvironment: ExecutionEnvironmentSnapshotV1;
  expiresAt: number | null;
  delegation?: AgentRunDelegationV1 | null;
  /** A script workflow's step: agent_runs.workflow_run_id and workflow_effect_key. */
  workflow?: { runId: string; effectKey: string } | null;
  /** A few words naming the work: agent_runs.title. */
  title?: string | null;
  initialEvent: { type: AgentRunEventType; payload: JsonValue };
  /**
   * What the caller asked for, which the operation receipt compares. The
   * fields above also hold values the server derives, such as creation times,
   * so a repeated request would never match them. Defaults to the whole input.
   */
  spawnRequest?: unknown;
}

export interface CreateAttemptInput {
  operationId: string;
  ownerUserId: string;
  runId: string;
  profileIndex: number;
  runtimeProfile: RuntimeProfileV1;
  recoveryEnvelope: RecoveryEnvelopeV1 | null;
}

export interface AgentRunProjectionPatch {
  status?: AgentRunStatus;
  waitingReason?: AgentRunWaitingReason | null;
  activeAttemptId?: string | null;
  resultBundle?: ResultBundleV1 | null;
  startedAt?: number | null;
  completedAt?: number | null;
  archivedAt?: number | null;
  leaseToken?: string | null;
  leaseOwner?: string | null;
  leaseExpiresAt?: number | null;
  heartbeatAt?: number | null;
  checkpointAt?: number | null;
  handoffSearchText?: string;
  serviceTier?: AgentRunServiceTierV1 | null;
}

/** The columns a Run is read from (rowToRun): not its search text, delegation, inherited permissions or applied result. */
const RUN_COLUMNS = [
  'id', 'owner_user_id', 'workspace_id', 'definition_id', 'definition_revision', 'effective_definition',
  'invocation_mode', 'completion_mode', 'parent_run_id', 'parent_attempt_id', 'parent_node_id', 'parent_turn_id',
  'parent_message_id', 'parent_tool_call_id', 'task', 'context_manifest', 'expected_result', 'execution_environment',
  'status', 'waiting_reason', 'active_attempt_id', 'result_bundle', 'latest_event_seq', 'created_at', 'started_at',
  'events_cleared_at', 'completed_at', 'archived_at', 'expires_at', 'service_tier', 'workflow_run_id', 'title',
] as const;
type RunRow = Record<(typeof RUN_COLUMNS)[number], any>;
type AttemptRow = Record<string, any>;

/** Why a failed or cancelled Run stopped: its last Attempt's error. */
function stopReasonOf(row: RunRow): { stopReason?: AgentRunStopReasonV1 } {
  if (row.status !== AgentRunStatus.Failed && row.status !== AgentRunStatus.Cancelled) return {};
  const last = getDb().prepare('SELECT error FROM agent_run_attempts WHERE run_id = ? ORDER BY attempt_index DESC LIMIT 1')
    .get(row.id) as { error: string | null } | undefined;
  if (!last?.error) return {};
  const error = JSON.parse(last.error) as Partial<StructuredRunErrorV1>;
  const code = typeof error.code === 'string' ? error.code.trim().slice(0, AGENT_RUN_LIMITS.id) : '';
  const message = typeof error.message === 'string' ? error.message.trim().slice(0, AGENT_RUN_LIMITS.receiptText) : '';
  return code && message ? { stopReason: { code, message } } : {};
}

function requireOwner(ownerUserId: string): void {
  if (!ownerUserId?.trim()) throw new Error('ownerUserId is required');
}

/** How Run search columns and queries store text, so a query matches however the text was spaced or cased. */
export function normalizeAgentRunSearchText(value: string): string {
  return value.normalize('NFKC').trim().toLocaleLowerCase().replace(/\s+/g, ' ').slice(0, 8_000);
}

/** The handoff text a Run is searched by, before normalizeAgentRunSearchText. */
export function handoffSearchText(bundle: ResultBundleV1 | null): string {
  const handoff = bundle?.handoff;
  return handoff ? `${handoff.conclusion} ${handoff.artifactsOrChanges} ${handoff.unresolvedIssues}` : '';
}


interface CancellableRunRow {
  status: AgentRunStatus;
  active_attempt_id: string | null;
  lease_token: string | null;
  lease_expires_at: number | null;
  latest_event_seq: number;
}

/** A list of what changed since a time also brings this much before it: a stamp is taken before its write, and a clock can step back. */
const CHANGED_SINCE_MARGIN_MS = 60_000;

const EVENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;

/**
 * The most events one call of pruneAgentRunEvents deletes, so a batch of the
 * retention sweep stays short: a Run held up to 8,441 on 2026-12-21.
 */
export const AGENT_RUN_EVENTS_ROWS_PER_BATCH = 200;

/**
 * The retention step for Agent Run events: a Run that ended EVENT_RETENTION_MS
 * ago is marked cleared in the transaction that starts on its events, so no
 * reader asks for them again, and its events go at most `rowLimit` a call,
 * newest first; the next calls finish a cleared Run before they mark another.
 * `changed` counts the Runs marked; `limit` caps them per call.
 */
export function pruneAgentRunEvents(now: number, limit = 50, rowLimit = AGENT_RUN_EVENTS_ROWS_PER_BATCH): { changed: number; more: boolean } {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('limit must be a non-negative integer');
  if (!Number.isSafeInteger(rowLimit) || rowLimit < 1) throw new RangeError('rowLimit must be a positive integer');
  const cutoff = now - EVENT_RETENTION_MS;
  const db = getDb();
  // `+status` keeps the planner on idx_agent_runs_event_retention: through the status index it read every
  // ended Run's row, 31 ms for 1,214 Runs on a copy of the owner's data.db.
  const eligible = `events_cleared_at IS NULL AND completed_at <= ? AND +status IN ('completed','failed','cancelled')
    AND EXISTS (SELECT 1 FROM agent_run_events e WHERE e.run_id = agent_runs.id)
    AND NOT ${pendingRunWakeSql('agent_runs.id')}`;
  // A cleared Run that still holds events: found from the events' own key, one index seek per Run that has any.
  const unfinished = db.prepare(`WITH RECURSIVE held(run_id) AS (
      SELECT (SELECT run_id FROM agent_run_events ORDER BY run_id LIMIT 1)
      UNION ALL
      SELECT (SELECT run_id FROM agent_run_events WHERE run_id > held.run_id ORDER BY run_id LIMIT 1)
      FROM held WHERE held.run_id IS NOT NULL)
    SELECT r.id FROM held JOIN agent_runs r ON r.id = held.run_id WHERE r.events_cleared_at IS NOT NULL LIMIT 1`);
  const candidates = db.prepare(`SELECT id FROM agent_runs WHERE ${eligible} ORDER BY completed_at, id LIMIT ?`);
  const mark = db.prepare(`UPDATE agent_runs SET events_cleared_at = ? WHERE id = ? AND ${eligible}`);
  const remove = db.prepare(`DELETE FROM agent_run_events WHERE run_id = ?
    AND seq IN (SELECT seq FROM agent_run_events WHERE run_id = ? ORDER BY seq DESC LIMIT ?)`);
  const held = db.prepare('SELECT 1 AS held FROM agent_run_events WHERE run_id = ? LIMIT 1');
  let budget = rowLimit;
  const drain = (id: string): boolean => {
    budget -= Number(runInTransaction(() => remove.run(id, id, budget).changes));
    return budget > 0 || !held.get(id);
  };
  for (let leftover = unfinished.get() as { id: string } | undefined; leftover; leftover = unfinished.get() as { id: string } | undefined) {
    if (!drain(leftover.id) || budget === 0) return { changed: 0, more: true };
  }
  const runs = candidates.all(cutoff, limit + 1) as Array<{ id: string }>;
  let changed = 0;
  for (const [index, { id }] of runs.slice(0, limit).entries()) {
    if (budget === 0) return { changed, more: true };
    const marked = runInTransaction(() => {
      if (!mark.run(now, id, cutoff).changes) return false;
      budget -= Number(remove.run(id, id, budget).changes);
      return true;
    });
    if (!marked) continue;
    changed += 1;
    if (budget === 0 && held.get(id)) return { changed, more: true };
    if (budget === 0) return { changed, more: index + 1 < runs.length };
  }
  return { changed, more: runs.length > limit };
}

export class AgentRunsRepository {
  private readonly now: () => number;
  private readonly createId: (kind: 'run' | 'attempt' | 'interaction' | 'watch') => string;
  /** Watches and Runs a read left out because they do not parse: logged once each. */
  private readonly unreadableWatches = new Set<string>();
  private readonly unreadableRuns = new Set<string>();

  constructor(deps: AgentRunsRepositoryDeps = {}) {
    this.now = deps.now ?? Date.now;
    this.createId = deps.createId ?? ((kind) => `${kind}-${randomUUID()}`);
  }

  private assertWorkspaceOwner(ownerUserId: string, workspaceId: string): void {
    const row = getDb().prepare('SELECT owner_user_id FROM workspaces WHERE id = ?').get(workspaceId) as { owner_user_id: string | null } | undefined;
    if (!row || !workspaceOwnerMatches(row.owner_user_id, ownerUserId)) throw new Error('workspace not found');
  }

  private idempotent<T>(workspaceId: string, operationId: string, payload: unknown, fn: () => T): T {
    if (!operationId?.trim()) throw new Error('operationId is required');
    return withCommandReceipt({ ledgerId: workspaceId, operationId: `agent-run:${operationId}`, request: payload, now: this.now() }, fn);
  }

  private rowToRun(row: RunRow, lean = false): AgentRunDtoV1 {
    const definitionId = row.definition_id as string | null;
    const definitionRevision = row.definition_revision as number | null;
    const effectiveDefinition = JSON.parse(row.effective_definition);
    if (lean && effectiveDefinition.capabilitySnapshot) effectiveDefinition.capabilitySnapshot.entries = [];
    return parseAgentRunDtoV1({
      version: 1, id: row.id, ownerUserId: row.owner_user_id, workspaceId: row.workspace_id,
      definitionId, definitionRevision, effectiveDefinition,
      invocationMode: row.invocation_mode, completionMode: row.completion_mode,
      parentRunId: row.parent_run_id, parentAttemptId: row.parent_attempt_id ?? null, parentNodeId: row.parent_node_id,
      parentTurnId: row.parent_turn_id, parentMessageId: row.parent_message_id,
      parentToolCallId: row.parent_tool_call_id, task: row.task,
      contextManifest: JSON.parse(row.context_manifest),
      expectedResult: row.expected_result ? JSON.parse(row.expected_result) : null,
      executionEnvironment: JSON.parse(row.execution_environment), status: row.status,
      waitingReason: row.waiting_reason, activeAttemptId: row.active_attempt_id,
      resultBundle: row.result_bundle ? JSON.parse(row.result_bundle) : null,
      latestEventSeq: row.latest_event_seq, createdAt: row.created_at, startedAt: row.started_at,
      eventsClearedAt: row.events_cleared_at ?? undefined,
      completedAt: row.completed_at, archivedAt: row.archived_at, expiresAt: row.expires_at,
      ...(row.service_tier ? { serviceTier: JSON.parse(row.service_tier) } : {}),
      // A script workflow's step (U11): the workflow's cards show it, not a card of its own.
      ...(row.workflow_run_id ? { workflowRunId: row.workflow_run_id } : {}),
      ...(row.title ? { title: row.title } : {}),
      ...stopReasonOf(row),
    });
  }

  createRun(input: CreateAgentRunInput): AgentRunDtoV1 {
    requireOwner(input.ownerUserId);
    return runInTransaction(() => {
      assertAgentOwnerWritable(input.ownerUserId, this.now());
      this.assertWorkspaceOwner(input.ownerUserId, input.workspaceId);
      return this.idempotent(input.workspaceId, input.operationId, input.spawnRequest ?? input, () => {
      if ((input.definitionId === null) !== (input.definitionRevision === null)) {
        throw new Error('definitionId and definitionRevision must have matching nullability');
      }
      if (input.definitionId) {
        const definition = getDb().prepare(`SELECT revision FROM agent_definitions
          WHERE id = ? AND owner_user_id = ? AND status = 'enabled'
            AND (workspace_id IS NULL OR workspace_id = ?)`).get(
          input.definitionId, input.ownerUserId, input.workspaceId,
        ) as { revision: number } | undefined;
        if (!definition || definition.revision !== input.definitionRevision) {
          throw new Error('enabled Agent Definition revision not found');
        }
      }
      if ((input.parentRunId === null) !== (input.parentAttemptId === null)) {
        throw new Error('parentRunId and parentAttemptId must have matching nullability');
      }
      if (input.parentRunId && input.parentAttemptId) {
        const parent = getDb().prepare(`SELECT 1 FROM agent_run_attempts a
          JOIN agent_runs r ON r.id = a.run_id
          WHERE r.id = ? AND a.id = ? AND r.owner_user_id = ? AND r.workspace_id = ?`)
          .get(input.parentRunId, input.parentAttemptId, input.ownerUserId, input.workspaceId);
        if (!parent) throw new Error('parent Run not found');
      }
      if (input.parentNodeId) {
        const parentNode = getDb().prepare(`SELECT w.owner_user_id FROM nodes n JOIN workspaces w ON w.id = n.workspace_id
          WHERE n.id = ? AND n.workspace_id = ?`).get(
          input.parentNodeId, input.workspaceId,
        ) as { owner_user_id: string | null } | undefined;
        if (!parentNode || !workspaceOwnerMatches(parentNode.owner_user_id, input.ownerUserId)) throw new Error('parent Node not found');
      }
      const permissions = this.permissionsAtSpawn(input);
      const now = this.now();
      const runId = input.fixedRunId ?? this.createId('run');
      getDb().prepare(`INSERT INTO agent_runs (
        id, owner_user_id, workspace_id, definition_id, definition_revision,
        effective_definition, invocation_mode, completion_mode, parent_run_id, parent_attempt_id, parent_node_id,
        parent_turn_id, parent_message_id, parent_tool_call_id, task, task_search_text,
        agent_name_snapshot, handoff_search_text, context_manifest, expected_result,
        execution_environment, status, waiting_reason, latest_event_seq,
        created_at, updated_at, expires_at, delegation, workflow_run_id, workflow_effect_key, title, inherited_permissions
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, 'queued', NULL, -1, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        runId, input.ownerUserId, input.workspaceId, input.definitionId, input.definitionRevision,
        JSON.stringify(input.effectiveDefinition), input.invocationMode, input.completionMode, input.parentRunId,
        input.parentAttemptId, input.parentNodeId, input.parentTurnId, input.parentMessageId, input.parentToolCallId,
        input.task, normalizeAgentRunSearchText(input.task), normalizeAgentRunSearchText(input.effectiveDefinition.name),
        JSON.stringify(input.contextManifest), input.expectedResult ? JSON.stringify(input.expectedResult) : null,
        JSON.stringify(input.executionEnvironment), now, now, input.expiresAt,
        input.delegation ? JSON.stringify(input.delegation) : null,
        input.workflow?.runId ?? null, input.workflow?.effectKey ?? null, input.title ?? null,
        permissions && JSON.stringify(permissions),
      );
      this.appendEventAndProjectInternal(input.ownerUserId, runId, -1, input.initialEvent, {});
        return this.getRun(input.ownerUserId, runId)!;
      });
    });
  }

  getRun(ownerUserId: string, runId: string): AgentRunDtoV1 | null {
    requireOwner(ownerUserId);
    const row = getDb().prepare('SELECT * FROM agent_runs WHERE id = ? AND owner_user_id = ?')
      .get(runId, ownerUserId) as RunRow | undefined;
    return row ? this.rowToRun(row) : null;
  }

  getInheritedPermissions(ownerUserId: string, runId: string): InheritedPermissionSnapshot | null {
    requireOwner(ownerUserId);
    const row = getDb().prepare('SELECT inherited_permissions FROM agent_runs WHERE id = ? AND owner_user_id = ?')
      .get(runId, ownerUserId) as { inherited_permissions: string | null } | undefined;
    return decodeInheritedPermissions(row?.inherited_permissions);
  }

  /** Capture once in the creation transaction, after checking parent identity and before publishing the Run. */
  private permissionsAtSpawn(input: CreateAgentRunInput): InheritedPermissionSnapshot | null {
    if (input.outsideSourced) return snapshotChatPermissions('ask', [], { michiDriven: true, outsideContent: true, outsideSourced: true, background: false });
    if (input.invocationMode !== 'delegated' || (input.workflow && !input.parentNodeId)) return null;
    if (input.parentRunId) {
      const parent = this.getRun(input.ownerUserId, input.parentRunId);
      if (!parent || parent.activeAttemptId !== input.parentAttemptId || isTerminalRunStatus(parent.status)) return null;
      return this.getInheritedPermissions(input.ownerUserId, input.parentRunId);
    }
    if (!input.parentNodeId) return null;
    // A workflow can start its next step after the proposing turn ends. Its node and reply still have to match.
    const turn = getDb().prepare(`SELECT t.status FROM turns t
      JOIN nodes n ON n.id = t.node_id JOIN messages m ON m.id = t.assistant_message_id AND m.node_id = n.id
      WHERE t.turn_id = ? AND t.assistant_message_id = ?
        AND n.id = ? AND n.workspace_id = ? AND n.kind = 'chat' AND n.deleted_at IS NULL`)
      .get(input.parentTurnId, input.parentMessageId, input.parentNodeId, input.workspaceId);
    if (!turn || (!input.workflow && turn.status !== 'active')) return null;
    const mode = resolveChatPermissionMode(input.parentNodeId, input.ownerUserId);
    const approveForMe = mode === 'ask' && resolveChatApproveForMe(input.parentNodeId, input.ownerUserId);
    const grants = getDb().prepare('SELECT tool_key FROM chat_permission_grants WHERE node_id = ? ORDER BY tool_key')
      .all(input.parentNodeId) as { tool_key: string }[];
    return snapshotChatPermissions(mode, grants.map(row => row.tool_key), guardForApprovals(input.parentNodeId, turnGuard(input.parentNodeId)), approveForMe);
  }

  /** Internal routing of an already committed event. Its Run supplies the owner and direct parent. */
  getRunForCommittedEvent(event: AgentRunEventV1): AgentRunDtoV1 | null {
    const row = getDb().prepare('SELECT * FROM agent_runs WHERE id = ?').get(event.runId) as RunRow | undefined;
    return row ? this.rowToRun(row) : null;
  }

  /** What a delegation policy resolved for the Run at spawn, or null. */
  getRunDelegation(ownerUserId: string, runId: string): AgentRunDelegationV1 | null {
    requireOwner(ownerUserId);
    const row = getDb().prepare('SELECT delegation FROM agent_runs WHERE id = ? AND owner_user_id = ?')
      .get(runId, ownerUserId) as { delegation: string | null } | undefined;
    return row?.delegation ? readRunDelegation(JSON.parse(row.delegation)) : null;
  }

  /**
   * Whether an Attempt can still run: `terminal` once it, or its Run, has
   * finished (native files of a runtime that never resumes are then of no use);
   * `gone` when no row has the id. Not owner-scoped: a host sweep's lookup.
   */
  getAttemptState(attemptId: string): 'active' | 'terminal' | 'gone' {
    const row = getDb().prepare(`SELECT a.status AS attempt_status, r.status AS run_status
      FROM agent_run_attempts a JOIN agent_runs r ON r.id = a.run_id WHERE a.id = ?`).get(attemptId) as
      { attempt_status: string; run_status: string } | undefined;
    if (!row) return 'gone';
    const terminal: ReadonlySet<string> = AGENT_RUN_TERMINAL_STATUSES;
    return terminal.has(row.attempt_status) || terminal.has(row.run_status) ? 'terminal' : 'active';
  }

  /** Whether a Run can still run: `terminal` once it has finished, `gone` when no row has the id. Not owner-scoped: a host sweep's lookup. */
  getRunState(runId: string): 'active' | 'terminal' | 'gone' {
    const row = getDb().prepare('SELECT status FROM agent_runs WHERE id = ?').get(runId) as { status: string } | undefined;
    if (!row) return 'gone';
    const terminal: ReadonlySet<string> = AGENT_RUN_TERMINAL_STATUSES;
    return terminal.has(row.status) ? 'terminal' : 'active';
  }

  listAttempts(ownerUserId: string, runId: string): AgentRunAttemptDtoV1[] {
    requireOwner(ownerUserId);
    if (!this.getRun(ownerUserId, runId)) return [];
    const rows = getDb().prepare('SELECT * FROM agent_run_attempts WHERE run_id = ? ORDER BY attempt_index')
      .all(runId) as AttemptRow[];
    return rows.map((row): AgentRunAttemptDtoV1 => ({
      version: 1, id: row.id, runId: row.run_id, attemptIndex: row.attempt_index,
      profileIndex: row.profile_index, runtimeProfile: JSON.parse(row.runtime_profile),
      // Runtime sessions have always used the Attempt id. Older rows may
      // contain a separately generated operation/import id in this column.
      status: row.status, publicSessionId: row.id,
      recoveryEnvelope: row.recovery_envelope ? JSON.parse(row.recovery_envelope) : null,
      startedAt: row.started_at, checkpointAt: row.checkpoint_at,
      completedAt: row.completed_at, error: row.error ? JSON.parse(row.error) : null,
    }));
  }

  getLatestAttemptRecovery(ownerUserId: string, runId: string): {
    attemptId: string;
    profileIndex: number;
    recoveryEnvelope: RecoveryEnvelopeV1 | null;
    nativeResumeToken: JsonValue | null;
    restartNote?: string;
  } | null {
    requireOwner(ownerUserId);
    const row = getDb().prepare(`SELECT a.id, a.profile_index, a.recovery_envelope, a.native_resume_token,
      (SELECT json_extract(e.payload, '$.restartNote') FROM agent_run_events e
        WHERE e.run_id = a.run_id AND e.attempt_id = a.id AND e.type = 'recovery_started'
        ORDER BY e.seq DESC LIMIT 1) AS restart_note
      FROM agent_run_attempts a JOIN agent_runs r ON r.id = a.run_id
      WHERE a.run_id = ? AND r.owner_user_id = ?
      ORDER BY a.attempt_index DESC LIMIT 1`).get(runId, ownerUserId) as {
        id: string;
        profile_index: number;
        recovery_envelope: string | null;
        native_resume_token: string | null;
        restart_note: string | null;
      } | undefined;
    if (!row) return null;
    return {
      attemptId: row.id,
      profileIndex: row.profile_index,
      recoveryEnvelope: row.recovery_envelope ? JSON.parse(row.recovery_envelope) : null,
      nativeResumeToken: row.native_resume_token ? JSON.parse(row.native_resume_token) : null,
      ...(row.restart_note && { restartNote: row.restart_note }),
    };
  }

  listEvents(ownerUserId: string, runId: string, afterSeq = -1, limit = 500): AgentRunEventV1[] {
    requireOwner(ownerUserId);
    if (!this.getRun(ownerUserId, runId)) return [];
    const rows = getDb().prepare(`SELECT * FROM agent_run_events WHERE run_id = ? AND seq > ?
      ORDER BY seq LIMIT ?`).all(runId, afterSeq, Math.max(1, Math.min(limit, 1000))) as Array<Record<string, any>>;
    return rows.map((row) => parseAgentRunEventV1({
      version: 1, runId: row.run_id, seq: row.seq, attemptId: row.attempt_id,
      type: row.type, payload: JSON.parse(row.payload), createdAt: row.created_at,
    }));
  }

  latestPermissionDenial(ownerUserId: string, runId: string, throughSeq: number) {
    const row = getDb().prepare(`SELECT e.payload FROM agent_run_events e JOIN agent_runs r ON r.id = e.run_id
      WHERE r.owner_user_id = ? AND e.run_id = ? AND e.type = ? AND e.seq <= ? ORDER BY e.seq DESC LIMIT 1`)
      .get(ownerUserId, runId, AgentRunEventType.PermissionDenied, throughSeq) as { payload: string } | undefined;
    return row ? permissionDenialFromEvent(JSON.parse(row.payload)) : null;
  }

  getInteraction(ownerUserId: string, interactionId: string): AgentRunInteractionDtoV1 | null {
    requireOwner(ownerUserId);
    const row = getDb().prepare(`SELECT i.* FROM agent_run_interactions i
      JOIN agent_runs r ON r.id = i.run_id WHERE i.id = ? AND r.owner_user_id = ?`)
      .get(interactionId, ownerUserId) as Record<string, any> | undefined;
    if (!row) return null;
    return {
      version: 1, id: row.id, runId: row.run_id, attemptId: row.attempt_id,
      kind: row.type, status: row.status, request: JSON.parse(row.request_payload).value,
      response: row.response_payload ? JSON.parse(row.response_payload).value : null,
      createdAt: row.created_at, resolvedAt: row.resolved_at,
    };
  }

  listInteractions(ownerUserId: string, runId: string): AgentRunInteractionDtoV1[] {
    requireOwner(ownerUserId);
    if (!this.getRun(ownerUserId, runId)) return [];
    const rows = getDb().prepare('SELECT id FROM agent_run_interactions WHERE run_id = ? ORDER BY created_at, rowid')
      .all(runId) as Array<{ id: string }>;
    return rows.map((row) => this.getInteraction(ownerUserId, row.id)).filter((value): value is AgentRunInteractionDtoV1 => value !== null);
  }

  /** Its Runs are in the order they joined (rowid settles a tie: ids are random), which is the order the Parent reads their results in. */
  getWatch(ownerUserId: string, watchId: string): AgentRunWatchDtoV1 | null {
    requireOwner(ownerUserId);
    const row = getDb().prepare('SELECT * FROM agent_run_watches WHERE id = ? AND owner_user_id = ?')
      .get(watchId, ownerUserId) as Record<string, any> | undefined;
    if (!row || !['active', 'fired', 'cancelled'].includes(row.status)) return null;
    const runIds = (getDb().prepare('SELECT run_id FROM agent_run_watch_members WHERE watch_id = ? ORDER BY added_at, rowid')
      .all(watchId) as Array<{ run_id: string }>).map((member) => member.run_id);
    return parseAgentRunWatchDtoV1({
      version: 1, id: row.id, ownerUserId: row.owner_user_id, workspaceId: row.workspace_id,
      runIds, condition: JSON.parse(row.condition), completionMode: row.completion_behavior,
      status: row.status, deliveryId: row.delivery_id, requestedTurnId: row.requested_turn_id,
      parentRunId: row.parent_run_id, parentNodeId: row.parent_node_id,
      parentTurnId: row.parent_turn_id, createdAt: row.created_at, firedAt: row.fired_at,
    });
  }

  /** The Runs a chat's turn delegated with the default wait that are still going. */
  listActiveWaitRunsForParentTurn(parentNodeId: string, parentTurnId: string): Array<{ id: string; ownerUserId: string }> {
    return getDb().prepare(`SELECT id, owner_user_id AS ownerUserId FROM agent_runs
      WHERE parent_node_id = ? AND parent_turn_id = ? AND parent_run_id IS NULL
        AND invocation_mode = 'delegated' AND completion_mode = 'wait'
        AND status IN ('queued','preparing','running','waiting','recovering')
      ORDER BY created_at, rowid`)
      .all(parentNodeId, parentTurnId) as Array<{ id: string; ownerUserId: string }>;
  }

  /**
   * Still-going wait Runs whose Parent turn committed its end, other than a
   * Stop, and left them wait: the process died between the turn's commit and
   * the callback that promotes them (wakeWaitRunsAfter).
   */
  listWaitRunsLeftBehindEndedTurns(): Array<{ id: string; ownerUserId: string }> {
    return getDb().prepare(`SELECT r.id, r.owner_user_id AS ownerUserId FROM agent_runs r
      JOIN turns t ON t.turn_id = r.parent_turn_id AND t.node_id = r.parent_node_id
      WHERE r.parent_run_id IS NULL AND r.invocation_mode = 'delegated' AND r.completion_mode = 'wait'
        AND r.status IN ('queued','preparing','running','waiting','recovering')
        AND t.status IN ('completed','error') AND (t.stop_reason IS NULL OR t.stop_reason <> 'cancelled')
      ORDER BY r.created_at, r.rowid`)
      .all() as Array<{ id: string; ownerUserId: string }>;
  }

  /** Makes a still-going wait Run a wake one; null when it is no longer both. */
  promoteWaitToWake(ownerUserId: string, runId: string): AgentRunDtoV1 | null {
    requireOwner(ownerUserId);
    const changed = getDb().prepare(`UPDATE agent_runs SET completion_mode = 'wake', updated_at = ?
      WHERE id = ? AND owner_user_id = ? AND completion_mode = 'wait'
        AND status IN ('queued','preparing','running','waiting','recovering')`)
      .run(this.now(), runId, ownerUserId).changes;
    return changed ? this.getRun(ownerUserId, runId) : null;
  }

  listActiveWatchesForRun(runId: string): Array<Pick<AgentRunWatchDtoV1, 'id' | 'ownerUserId'>> {
    return getDb().prepare(`SELECT w.id, w.owner_user_id AS ownerUserId
      FROM agent_run_watch_members m JOIN agent_run_watches w ON w.id = m.watch_id
      WHERE m.run_id = ? AND w.status = 'active'`).all(runId) as Array<{ id: string; ownerUserId: string }>;
  }

  /** The wake Watches of a Parent chat that hold the Run and have not settled: active, or fired. */
  listWakeWatchesForRun(ownerUserId: string, runId: string): AgentRunWatchDtoV1[] {
    requireOwner(ownerUserId);
    const rows = getDb().prepare(`SELECT w.id FROM agent_run_watch_members m JOIN agent_run_watches w ON w.id = m.watch_id
      WHERE m.run_id = ? AND w.owner_user_id = ? AND w.completion_behavior = 'wake' AND w.parent_node_id IS NOT NULL
        AND w.status IN ('active','fired') ORDER BY w.created_at, w.id`).all(runId, ownerUserId) as Array<{ id: string }>;
    return rows.map(({ id }) => this.getWatch(ownerUserId, id)).filter((watch): watch is AgentRunWatchDtoV1 => !!watch);
  }

  listActiveWatchesForRecovery(afterId: string | null = null, limit = 100): AgentRunWatchDtoV1[] {
    return this.listWatchesForRecovery('active', afterId, limit);
  }

  listFiredWatchesPendingDelivery(afterId: string | null = null, limit = 100): AgentRunWatchDtoV1[] {
    return this.listWatchesForRecovery('fired_pending', afterId, limit);
  }

  /** Reads a page of rows, leaving out (and logging once) a row that does not parse, so one bad row does not fail the page. */
  private readable<R extends Record<string, any>, T>(rows: R[], read: (row: R) => T | null, seen: Set<string>, what: string): T[] {
    return rows.flatMap((row) => {
      try {
        const value = read(row);
        return value ? [value] : [];
      } catch (error) {
        if (!seen.has(row.id)) {
          seen.add(row.id);
          log.warn('chat', `${what} skipped: it does not parse`, { id: row.id, error: error instanceof Error ? error.message : String(error) });
        }
        return [];
      }
    });
  }

  private readableRuns(rows: RunRow[], lean = false): AgentRunDtoV1[] {
    return this.readable(rows, (row) => this.rowToRun(row, lean), this.unreadableRuns, 'Agent Run');
  }

  /** A page of rows by id after `afterId`; it reads on past a row left out, so a full page still means more may follow. */
  private readablePage<R extends Record<string, any>, T>(fetch: (afterId: string, limit: number) => R[], afterId: string,
    limit: number, read: (rows: R[]) => T[]): T[] {
    const page: T[] = [];
    for (let after = afterId; page.length < limit;) {
      const want = limit - page.length;
      const rows = fetch(after, want);
      page.push(...read(rows));
      if (rows.length < want) break;
      after = rows[rows.length - 1].id;
    }
    return page;
  }

  /**
   * The sweep's pages. Fired-pending lists the deliveries the Watch
   * coordinator makes itself: notify Watches and wake Watches of a Parent
   * Run. A wake Watch of a Parent chat is delivered from its wakes row (the
   * wake dispatcher), and one with neither Parent is settled by
   * settleOrphanedWakeWatches.
   */
  private listWatchesForRecovery(kind: 'active' | 'fired_pending', afterId: string | null,
    limit: number): AgentRunWatchDtoV1[] {
    const clauses = [kind === 'active' ? "status = 'active'" : `status = 'fired' AND delivery_status = 'pending'
      AND (completion_behavior <> 'wake' OR (parent_node_id IS NULL AND parent_run_id IS NOT NULL))`];
    const page = getDb().prepare(`SELECT id, owner_user_id FROM agent_run_watches
      WHERE ${clauses.join(' AND ')} AND id > ? ORDER BY id LIMIT ?`);
    return this.readablePage((after, size) => page.all(after, size) as Array<{ id: string; owner_user_id: string }>,
      afterId ?? '', Math.max(1, Math.min(limit, 100)),
      (rows) => this.readable(rows, (row) => this.getWatch(row.owner_user_id, row.id), this.unreadableWatches, 'Agent Run watch'));
  }

  listRuns(ownerUserId: string, query: AgentRunListQueryV1): AgentRunDtoV1[] {
    requireOwner(ownerUserId);
    this.assertWorkspaceOwner(ownerUserId, query.workspaceId);
    const clauses = ['owner_user_id = ?', 'workspace_id = ?'];
    const params: any[] = [ownerUserId, query.workspaceId];
    if (query.statuses?.length) {
      clauses.push(`status IN (${query.statuses.map(() => '?').join(',')})`);
      params.push(...query.statuses);
    }
    if (!query.includeArchived) clauses.push('archived_at IS NULL');
    if (query.q?.trim()) {
      const q = `%${normalizeAgentRunSearchText(query.q)}%`;
      clauses.push('(task_search_text LIKE ? OR agent_name_snapshot LIKE ? OR handoff_search_text LIKE ?)');
      params.push(q, q, q);
    }
    if (query.changedSince !== undefined) {
      // Every write a Run shows sets updated_at, except the mark that its events are gone (pruneAgentRunEvents). A
      // delete that clears a Run's link (parent chat or Run, definition) sets nothing: a window that holds the Run
      // keeps the link, to something it no longer lists, until it loads again.
      clauses.push('(updated_at >= ? OR events_cleared_at >= ?)');
      params.push(query.changedSince - CHANGED_SINCE_MARGIN_MS, query.changedSince - CHANGED_SINCE_MARGIN_MS);
    }
    const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
    // The page's ids first: sorted with the rows, every page carried all the later Runs' text through the sort.
    const page = getDb().prepare(`SELECT ${RUN_COLUMNS.join(', ')} FROM agent_runs WHERE id IN (
      SELECT id FROM agent_runs WHERE ${clauses.join(' AND ')} AND id > ? ORDER BY id LIMIT ?) ORDER BY id`);
    return this.readablePage((afterId, size) => page.all(...params, afterId, size) as RunRow[], query.cursor ?? '', limit,
      (rows) => this.readableRuns(rows, query.lean));
  }

  listTtlCandidates(ownerUserId: string, workspaceId: string, now: number, limit = 100): AgentRunDtoV1[] {
    requireOwner(ownerUserId);
    this.assertWorkspaceOwner(ownerUserId, workspaceId);
    // A Run a pending wake will still render (its Watch's run_end wake) is kept until the wake begins or settles.
    const rows = getDb().prepare(`SELECT * FROM agent_runs WHERE owner_user_id = ? AND workspace_id = ?
      AND archived_at IS NULL AND expires_at <= ? AND status IN ('completed','failed','cancelled')
      AND NOT ${pendingRunWakeSql('agent_runs.id')}
      ORDER BY expires_at, id LIMIT ?`).all(ownerUserId, workspaceId, now, Math.max(1, Math.min(limit, 100))) as RunRow[];
    return this.readableRuns(rows);
  }

  /**
   * Finished worktree Runs that ended by `endedBefore`, by id after `afterId`, whose checkout may still be on
   * disk. Only the id and the checkout: most are long gone, and maintenance looks at a page of them every minute.
   */
  listCheckoutCandidates(ownerUserId: string, workspaceId: string, endedBefore: number, afterId: string | null, limit = 100): Array<{ id: string; cwd: string }> {
    requireOwner(ownerUserId);
    this.assertWorkspaceOwner(ownerUserId, workspaceId);
    return getDb().prepare(`SELECT id, json_extract(execution_environment, '$.cwd') AS cwd FROM agent_runs
      WHERE owner_user_id = ? AND workspace_id = ?
      AND archived_at IS NULL AND status IN ('completed','failed','cancelled') AND completed_at <= ?
      AND workflow_run_id IS NULL AND json_extract(execution_environment, '$.kind') = 'git_worktree'
      AND id > ? AND NOT ${pendingRunWakeSql('agent_runs.id')}
      ORDER BY id LIMIT ?`).all(ownerUserId, workspaceId, endedBefore, afterId ?? '', Math.max(1, Math.min(limit, 100))) as Array<{ id: string; cwd: string }>;
  }

  archiveRun(ownerUserId: string, runId: string, archivedAt = this.now()): boolean {
    requireOwner(ownerUserId);
    return Number(writeRunSource(runId, () => getDb().prepare(`UPDATE agent_runs SET archived_at = ?, updated_at = ?
      WHERE id = ? AND owner_user_id = ? AND status IN ('completed','failed','cancelled')`)
      .run(archivedAt, this.now(), runId, ownerUserId)).changes) === 1;
  }

  deleteRun(ownerUserId: string, runId: string): boolean {
    requireOwner(ownerUserId);
    return runInTransaction(() => {
      const row = getDb().prepare('SELECT workspace_id FROM agent_runs WHERE id = ? AND owner_user_id = ?')
        .get(runId, ownerUserId) as { workspace_id: string } | undefined;
      if (!row) return false;
      const deleted = getDb().prepare('DELETE FROM agent_runs WHERE id = ? AND owner_user_id = ?').run(runId, ownerUserId);
      if (deleted.changes) deleteAgentRunHeaders(ownerUserId, [runId]);
      return Number(deleted.changes) === 1;
    });
  }

  claimRun(ownerUserId: string, runId: string, leaseOwner: string, leaseToken: string,
    leaseExpiresAt: number, expectedLatestSeq: number): AgentRunEventV1 | null {
    requireOwner(ownerUserId);
    const now = this.now();
    return runInTransaction(() => {
      assertAgentOwnerWritable(ownerUserId, now);
      const current = getDb().prepare(`SELECT status FROM agent_runs WHERE id = ? AND owner_user_id = ?
        AND status IN ('queued','recovering') AND latest_event_seq = ?
        AND (lease_token IS NULL OR lease_expires_at <= ?)`).get(
        runId, ownerUserId, expectedLatestSeq, now,
      ) as { status: AgentRunStatus.Queued | AgentRunStatus.Recovering } | undefined;
      if (!current) return null;
      const claimed = getDb().prepare(`UPDATE agent_runs SET
      lease_owner = ?, lease_token = ?, lease_expires_at = ?,
      heartbeat_at = ?, updated_at = ?
      WHERE id = ? AND owner_user_id = ? AND status IN ('queued','recovering')
        AND latest_event_seq = ? AND (lease_token IS NULL OR lease_expires_at <= ?)`).run(
      leaseOwner, leaseToken, leaseExpiresAt, now, now, runId, ownerUserId, expectedLatestSeq, now,
      );
      if (Number(claimed.changes) !== 1) return null;
      return this.appendEventAndProjectInternal(ownerUserId, runId, expectedLatestSeq, {
        type: 'run_status_changed' as AgentRunEventType,
        payload: { version: 1, from: current.status, to: AgentRunStatus.Preparing },
      }, { status: AgentRunStatus.Preparing });
    });
  }

  heartbeat(ownerUserId: string, runId: string, leaseToken: string, leaseExpiresAt: number): boolean {
    requireOwner(ownerUserId);
    const now = this.now();
    return Number(writeRunSource(runId, () => getDb().prepare(`UPDATE agent_runs SET lease_expires_at = ?, heartbeat_at = ?, updated_at = ?
      WHERE id = ? AND owner_user_id = ? AND lease_token = ? AND status IN ('preparing','running','waiting','recovering')`)
      .run(leaseExpiresAt, now, now, runId, ownerUserId, leaseToken)).changes) === 1;
  }

  createAttempt(input: CreateAttemptInput): { id: string; attemptIndex: number } {
    requireOwner(input.ownerUserId);
    const run = this.getRun(input.ownerUserId, input.runId);
    if (!run) throw new Error('run not found');
    return runInTransaction(() => this.idempotent(run.workspaceId, input.operationId, input, () => {
      const raw = getDb().prepare('SELECT next_attempt_index FROM agent_runs WHERE id = ? AND owner_user_id = ?')
        .get(input.runId, input.ownerUserId) as { next_attempt_index: number } | undefined;
      if (!raw) throw new Error('run not found');
      const id = this.createId('attempt');
      getDb().prepare(`INSERT INTO agent_run_attempts (
        id, run_id, attempt_index, profile_index, runtime_profile, status,
        public_session_id, recovery_envelope, started_at
      ) VALUES (?, ?, ?, ?, ?, 'preparing', ?, ?, ?)`).run(
        id, input.runId, raw.next_attempt_index, input.profileIndex,
        JSON.stringify(input.runtimeProfile), id,
        input.recoveryEnvelope ? JSON.stringify(input.recoveryEnvelope) : null, this.now(),
      );
      getDb().prepare('UPDATE agent_runs SET active_attempt_id = ?, next_attempt_index = next_attempt_index + 1, updated_at = ? WHERE id = ? AND owner_user_id = ?')
        .run(id, this.now(), input.runId, input.ownerUserId);
      syncRunHeader(input.runId);
      return { id, attemptIndex: raw.next_attempt_index };
    }));
  }

  checkpointAttempt(ownerUserId: string, runId: string, attemptId: string, leaseToken: string, nativeResumeToken: JsonValue | null): boolean {
    requireOwner(ownerUserId);
    const now = this.now();
    return runInTransaction(() => {
      const owned = getDb().prepare('SELECT 1 FROM agent_runs WHERE id = ? AND owner_user_id = ? AND active_attempt_id = ? AND lease_token = ?')
        .get(runId, ownerUserId, attemptId, leaseToken);
      if (!owned) return false;
      const attempt = getDb().prepare('UPDATE agent_run_attempts SET checkpoint_at = ?, native_resume_token = ? WHERE id = ? AND run_id = ?')
        .run(now, nativeResumeToken === null ? null : JSON.stringify(nativeResumeToken), attemptId, runId);
      if (Number(attempt.changes) !== 1) return false;
      getDb().prepare('UPDATE agent_runs SET checkpoint_at = ?, heartbeat_at = ?, updated_at = ? WHERE id = ?')
        .run(now, now, now, runId);
      syncRunHeader(runId);
      return true;
    });
  }

  appendEventAndProject(ownerUserId: string, runId: string, expectedLatestSeq: number,
    event: { type: AgentRunEventType; payload: JsonValue; attemptId?: string | null }, patch: AgentRunProjectionPatch = {}): AgentRunEventV1 {
    requireOwner(ownerUserId);
    return runInTransaction(() => this.appendEventAndProjectInternal(ownerUserId, runId, expectedLatestSeq, event, patch));
  }

  private appendEventAndProjectInternal(ownerUserId: string, runId: string, expectedLatestSeq: number,
    event: { type: AgentRunEventType; payload: JsonValue; attemptId?: string | null }, patch: AgentRunProjectionPatch): AgentRunEventV1 {
    const row = getDb().prepare('SELECT latest_event_seq, status, waiting_reason FROM agent_runs WHERE id = ? AND owner_user_id = ?')
      .get(runId, ownerUserId) as { latest_event_seq: number; status: AgentRunStatus; waiting_reason: AgentRunWaitingReason | null } | undefined;
    if (!row) throw new Error('run not found');
    if (row.latest_event_seq !== expectedLatestSeq) throw new Error('event sequence conflict');
    // Every status write passes here: a move the shared table forbids, or a
    // waiting reason that disagrees with the status, never reaches the row.
    if ('status' in patch && patch.status !== row.status) assertAgentRunTransition(row.status, patch.status!);
    if ('status' in patch || 'waitingReason' in patch) {
      assertWaitingProjection(patch.status ?? row.status,
        'waitingReason' in patch ? patch.waitingReason ?? null : row.waiting_reason);
    }
    const seq = expectedLatestSeq + 1;
    const createdAt = this.now();
    const persisted = parseAgentRunEventV1({
      version: 1, runId, seq, attemptId: event.attemptId ?? null,
      type: event.type, payload: event.payload, createdAt,
    });
    getDb().prepare('INSERT INTO agent_run_events (run_id, seq, attempt_id, type, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(runId, seq, persisted.attemptId, persisted.type, JSON.stringify(persisted.payload), createdAt);

    const sets = ['latest_event_seq = ?', 'updated_at = ?'];
    const values: any[] = [seq, createdAt];
    const columns: Record<keyof AgentRunProjectionPatch, string> = {
      status: 'status', waitingReason: 'waiting_reason', activeAttemptId: 'active_attempt_id',
      resultBundle: 'result_bundle', startedAt: 'started_at', completedAt: 'completed_at',
      archivedAt: 'archived_at', leaseToken: 'lease_token', leaseOwner: 'lease_owner',
      leaseExpiresAt: 'lease_expires_at', heartbeatAt: 'heartbeat_at', checkpointAt: 'checkpoint_at',
      handoffSearchText: 'handoff_search_text', serviceTier: 'service_tier',
    };
    for (const [key, column] of Object.entries(columns) as Array<[keyof AgentRunProjectionPatch, string]>) {
      if (!(key in patch)) continue;
      sets.push(`${column} = ?`);
      const value = patch[key];
      values.push((key === 'resultBundle' || key === 'serviceTier') && value != null ? JSON.stringify(value)
        : key === 'handoffSearchText' && typeof value === 'string' ? normalizeAgentRunSearchText(value) : value ?? null);
    }
    values.push(runId, ownerUserId, expectedLatestSeq);
    const result = getDb().prepare(`UPDATE agent_runs SET ${sets.join(', ')} WHERE id = ? AND owner_user_id = ? AND latest_event_seq = ?`)
      .run(...values);
    if (Number(result.changes) !== 1) throw new Error('event sequence conflict');
    syncRunHeader(runId);
    return persisted;
  }

  finalizeAttempt(ownerUserId: string, runId: string, attemptId: string, leaseToken: string,
    attemptStatus: Extract<AgentAttemptStatus, 'completed' | 'failed' | 'cancelled'>,
    runStatus: Extract<AgentRunStatus, AgentRunStatus.Completed | AgentRunStatus.Failed | AgentRunStatus.Cancelled>,
    resultBundle: ResultBundleV1 | null, error: StructuredRunErrorV1 | null,
    expectedLatestSeq: number, event: { type: AgentRunEventType; payload: JsonValue }): AgentRunDtoV1 {
    requireOwner(ownerUserId);
    return runInTransaction(() => {
      const run = getDb().prepare('SELECT lease_token FROM agent_runs WHERE id = ? AND owner_user_id = ? AND active_attempt_id = ?')
        .get(runId, ownerUserId, attemptId) as { lease_token: string | null } | undefined;
      if (!run || run.lease_token !== leaseToken) throw new Error('run lease lost');
      const now = this.now();
      const attempt = getDb().prepare(`UPDATE agent_run_attempts SET status = ?, completed_at = ?, error = ?
        WHERE id = ? AND run_id = ? AND status NOT IN ('completed','failed','cancelled')`).run(
        attemptStatus, now, error ? JSON.stringify(error) : null, attemptId, runId,
      );
      if (Number(attempt.changes) !== 1) throw new Error('attempt is already terminal');
      this.appendEventAndProjectInternal(ownerUserId, runId, expectedLatestSeq,
        { ...event, attemptId }, {
          status: runStatus, waitingReason: null, resultBundle, completedAt: now,
          leaseToken: null, leaseOwner: null, leaseExpiresAt: null,
          handoffSearchText: handoffSearchText(resultBundle),
        });
      return this.getRun(ownerUserId, runId)!;
    });
  }

  finishAttemptForRecovery(ownerUserId: string, runId: string, attemptId: string,
    leaseToken: string, error: StructuredRunErrorV1, expectedLatestSeq: number,
    recoveryEnvelope: RecoveryEnvelopeV1 | null = null): AgentRunEventV1 {
    requireOwner(ownerUserId);
    return runInTransaction(() => {
      const run = getDb().prepare(`SELECT lease_token FROM agent_runs
        WHERE id = ? AND owner_user_id = ? AND active_attempt_id = ?`)
        .get(runId, ownerUserId, attemptId) as { lease_token: string | null } | undefined;
      if (!run || run.lease_token !== leaseToken) throw new Error('run lease lost');
      const now = this.now();
      const attempt = getDb().prepare(`UPDATE agent_run_attempts SET
        status = 'failed', completed_at = ?, error = ?,
        recovery_envelope = COALESCE(?, recovery_envelope)
        WHERE id = ? AND run_id = ? AND status NOT IN ('completed','failed','cancelled')`)
        .run(now, JSON.stringify(error), recoveryEnvelope ? JSON.stringify(recoveryEnvelope) : null, attemptId, runId);
      if (Number(attempt.changes) !== 1) throw new Error('attempt is already terminal');
      return this.appendEventAndProjectInternal(ownerUserId, runId, expectedLatestSeq, {
        type: 'recovery_started' as AgentRunEventType,
        attemptId,
        payload: { version: 1, attemptId, error: JSON.parse(JSON.stringify(error)) as JsonValue },
      }, {
        status: AgentRunStatus.Recovering,
        waitingReason: null,
        leaseToken: null,
        leaseOwner: null,
        leaseExpiresAt: null,
      });
    });
  }

  releaseLease(ownerUserId: string, runId: string, leaseToken: string): boolean {
    requireOwner(ownerUserId);
    return Number(writeRunSource(runId, () => getDb().prepare(`UPDATE agent_runs SET
      lease_token = NULL, lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
      WHERE id = ? AND owner_user_id = ? AND lease_token = ?`)
      .run(this.now(), runId, ownerUserId, leaseToken)).changes) === 1;
  }

  /** Close the orphaned questions and retire their Attempt in one transaction, fenced by the scan's sequence and lease. */
  recoverWaitingRun(run: AgentRunDtoV1, now: number, atStartup = true): AgentRunEventV1[] {
    const { id, ownerUserId, activeAttemptId } = run;
    return runInTransaction(() => {
      const current = this.cancellableRun(ownerUserId, id);
      if (!current || current.status !== run.status || current.latest_event_seq !== run.latestEventSeq || current.active_attempt_id !== activeAttemptId
        || (current.lease_token && (current.lease_expires_at ?? Infinity) > now)) return [];
      if (run.status !== AgentRunStatus.Waiting && run.status !== AgentRunStatus.Recovering) return [];
      const pending = this.listInteractions(ownerUserId, id).filter((item) => item.status === 'pending');
      // An orderly shutdown can leave a recovering Attempt's question open.
      if (run.status === AgentRunStatus.Recovering && !pending.length) return [];
      const question = pending.filter((item) => item.attemptId === activeAttemptId).at(-1);
      // An unsafe retry deliberately waits without a runtime or lease. Maintenance leaves that question open.
      const request = question?.request;
      if (!atStartup && run.status === AgentRunStatus.Waiting && current.lease_token === null
        && request && typeof request === 'object' && !Array.isArray(request) && request.reason === 'unsafe_recovery') return [];
      const { note, error } = planWaitingRunRestart(run, this.listAttempts(ownerUserId, id), question);
      let seq = current.latest_event_seq;
      const events: AgentRunEventV1[] = [];
      for (const interaction of pending) {
        this.resolveInteraction(ownerUserId, interaction.id, 'cancelled', { reason: 'backend_restarted' }, `restart:${interaction.id}`);
        events.push(this.appendEventAndProjectInternal(ownerUserId, id, seq++, {
          type: AgentRunEventType.InteractionResolved, attemptId: interaction.attemptId,
          payload: { version: 1, interactionId: interaction.id, status: 'cancelled', reason: 'backend_restarted' },
        }, {}));
      }
      getDb().prepare(`UPDATE agent_run_attempts SET status = 'failed', completed_at = ?, error = ?
        WHERE run_id = ? AND id = ?`).run(now, JSON.stringify(error), id, activeAttemptId);
      events.push(this.appendEventAndProjectInternal(ownerUserId, id, seq++, {
        type: AgentRunEventType.RecoveryStarted, attemptId: activeAttemptId,
        payload: { version: 1, previousStatus: run.status, reason: 'backend_restarted', restartNote: note },
      }, { status: AgentRunStatus.Recovering, waitingReason: null, leaseToken: null, leaseOwner: null, leaseExpiresAt: null }));
      if (!error.retryable) {
        events.push(this.appendEventAndProjectInternal(ownerUserId, id, seq, {
          type: AgentRunEventType.RunStatusChanged, attemptId: activeAttemptId,
          payload: { version: 1, from: AgentRunStatus.Recovering, to: AgentRunStatus.Failed, reason: error.message },
        }, { status: AgentRunStatus.Failed, completedAt: now }));
      }
      return events;
    });
  }

  administrativelyCancelRun(ownerUserId: string, runId: string,
    leaseToken: string | null, reason: string): AgentRunEventV1 | null {
    requireOwner(ownerUserId);
    const now = this.now();
    return runInTransaction(() => {
      const run = this.cancellableRun(ownerUserId, runId);
      if (!run) return null;
      if (isTerminalRunStatus(run.status)) {
        if (run.lease_token !== null) throw new Error('terminal Run still has a live lease');
        return null;
      }
      if (leaseToken !== null) {
        if (run.lease_token !== leaseToken) throw new Error('run lease lost');
      } else if (run.lease_token !== null && (run.lease_expires_at ?? Number.POSITIVE_INFINITY) > now) {
        throw new Error('Run is leased by another live instance');
      }
      return this.writeCancelled(ownerUserId, runId, run, now, {
        version: 1, code: 'administrative_delete', category: 'terminal', message: reason, retryable: false,
      }, reason, 'administrative_delete');
    });
  }

  /**
   * Cancel a Run that no live handle owns: one waiting after a restart or for
   * an unsafe recovery, one between Attempts, or one whose owner's lease
   * expired. Writes nothing and returns null when the Run is gone, already
   * terminal, or leased by a live owner.
   */
  cancelRunWithoutHandle(ownerUserId: string, runId: string, reason: string | null): AgentRunEventV1 | null {
    requireOwner(ownerUserId);
    const now = this.now();
    return runInTransaction(() => {
      const run = this.cancellableRun(ownerUserId, runId);
      if (!run || isTerminalRunStatus(run.status)) return null;
      if (run.lease_token !== null && (run.lease_expires_at ?? Number.POSITIVE_INFINITY) > now) return null;
      return this.writeCancelled(ownerUserId, runId, run, now, {
        version: 1, code: 'cancelled', category: 'terminal', message: 'Run was cancelled', retryable: false,
      }, reason);
    });
  }

  private cancellableRun(ownerUserId: string, runId: string): CancellableRunRow | undefined {
    return getDb().prepare(`SELECT status, active_attempt_id, lease_token, lease_expires_at,
      latest_event_seq FROM agent_runs WHERE id = ? AND owner_user_id = ?`).get(runId, ownerUserId) as CancellableRunRow | undefined;
  }

  /** Ends the Run, its active Attempt and its open questions as cancelled. */
  private writeCancelled(ownerUserId: string, runId: string, run: CancellableRunRow, now: number,
    error: StructuredRunErrorV1, reason: string | null, eventReason?: string): AgentRunEventV1 {
    if (run.active_attempt_id) {
      getDb().prepare(`UPDATE agent_run_attempts SET status = 'cancelled', completed_at = ?, error = ?
        WHERE id = ? AND run_id = ? AND status NOT IN ('completed','failed','cancelled')`).run(
        now, JSON.stringify(error), run.active_attempt_id, runId,
      );
    }
    getDb().prepare(`UPDATE agent_run_interactions SET
      status = 'cancelled', response_payload = ?, resolved_at = ?
      WHERE run_id = ? AND status = 'pending'`).run(
      JSON.stringify({ version: 1, value: { version: 1, reason } }), now, runId,
    );
    return this.appendEventAndProjectInternal(ownerUserId, runId, run.latest_event_seq, {
      type: AgentRunEventType.RunStatusChanged,
      attemptId: run.active_attempt_id,
      payload: {
        version: 1,
        from: run.status,
        to: AgentRunStatus.Cancelled,
        ...(eventReason ? { reason: eventReason } : {}),
      },
    }, {
      status: AgentRunStatus.Cancelled,
      waitingReason: null,
      completedAt: now,
      leaseToken: null,
      leaseOwner: null,
      leaseExpiresAt: null,
    });
  }

  createInteraction(ownerUserId: string, runId: string, attemptId: string | null,
    kind: AgentInteractionKind, request: JsonValue, operationId: string): AgentRunInteractionDtoV1 {
    requireOwner(ownerUserId);
    const run = this.getRun(ownerUserId, runId);
    if (!run) throw new Error('run not found');
    return runInTransaction(() => this.idempotent(run.workspaceId, operationId,
      { runId, attemptId, kind, request }, () => {
        const dto: AgentRunInteractionDtoV1 = {
          version: 1, id: this.createId('interaction'), runId, attemptId, kind,
          status: 'pending', request, response: null, createdAt: this.now(), resolvedAt: null,
        };
        getDb().prepare(`INSERT INTO agent_run_interactions
          (id, run_id, attempt_id, type, status, request_payload, response_payload, created_at, resolved_at)
          VALUES (?, ?, ?, ?, 'pending', ?, NULL, ?, NULL)`).run(
          dto.id, runId, attemptId, kind, JSON.stringify({ version: 1, value: request }), dto.createdAt,
        );
        return dto;
      }));
  }

  requestWaitingInteraction(ownerUserId: string, runId: string, attemptId: string | null,
    kind: AgentInteractionKind, request: JsonValue, operationId: string, leaseToken: string | null, waitingReason?: AgentRunWaitingReason): AgentRunEventV1 | null {
    return runInTransaction(() => {
      const run = this.cancellableRun(ownerUserId, runId);
      if (!run || run.active_attempt_id !== attemptId || run.lease_token !== leaseToken
        || run.status !== (leaseToken === null ? AgentRunStatus.Recovering : AgentRunStatus.Running)) return null;
      const interaction = this.createInteraction(ownerUserId, runId, attemptId, kind, request, operationId);
      return this.appendEventAndProjectInternal(ownerUserId, runId, run.latest_event_seq, {
        type: AgentRunEventType.InteractionRequested, attemptId,
        payload: { version: 1, interactionId: interaction.id, kind },
      }, { status: AgentRunStatus.Waiting, waitingReason: waitingReason ?? kind as AgentRunWaitingReason });
    });
  }

  resolveWaitingInteraction(ownerUserId: string, runId: string, interactionId: string, attemptId: string,
    leaseToken: string, response: JsonValue, operationId: string) {
    return runInTransaction(() => {
      // Check before consulting the command receipt. Only the caller that changes
      // pending to resolved can deliver input to this particular runtime.
      const owned = getDb().prepare(`SELECT r.latest_event_seq FROM agent_runs r
        JOIN agent_run_attempts a ON a.id = r.active_attempt_id AND a.run_id = r.id
        JOIN agent_run_interactions i ON i.attempt_id = a.id AND i.run_id = r.id
        WHERE r.id = ? AND r.owner_user_id = ? AND r.status = 'waiting' AND (r.waiting_reason = i.type OR (r.waiting_reason = 'parent_input' AND i.type = 'permission'))
          AND a.id = ? AND a.status NOT IN ('completed','failed','cancelled')
          AND r.lease_token = ? AND i.id = ? AND i.status = 'pending'
          AND NOT EXISTS (SELECT 1 FROM agent_run_events e WHERE e.run_id = r.id AND e.attempt_id = a.id
            AND e.type = 'cancellation_requested')`)
        .get(runId, ownerUserId, attemptId, leaseToken, interactionId) as { latest_event_seq: number } | undefined;
      if (!owned) return null;
      const interaction = this.resolveInteraction(ownerUserId, interactionId, 'resolved', response, operationId);
      if (!interaction) return null;
      const event = this.appendEventAndProjectInternal(ownerUserId, runId, owned.latest_event_seq, {
        type: AgentRunEventType.InteractionResolved, attemptId,
        payload: { version: 1, interactionId, status: 'resolved' },
      }, { status: AgentRunStatus.Running, waitingReason: null });
      return { interaction, event };
    });
  }

  recordDelegatedPermissionDenial(ownerUserId: string, runId: string, attemptId: string, leaseToken: string,
    request: JsonValue, reason: string, operationId: string) {
    return runInTransaction(() => {
      const run = this.cancellableRun(ownerUserId, runId);
      if (run?.status !== AgentRunStatus.Running || run.active_attempt_id !== attemptId || run.lease_token !== leaseToken) return null;
      const interaction = this.createInteraction(ownerUserId, runId, attemptId, 'permission', request, operationId);
      const resolved = this.resolveInteraction(ownerUserId, interaction.id, 'resolved', backendPermissionDenial(reason), `${operationId}:deny`);
      if (!resolved) throw new Error('delegated permission could not be denied');
      // Crash before the same handle consumes the denial: recovery must stop this attempt without replay.
      getDb().prepare(`UPDATE agent_run_interactions SET response_payload = json_set(response_payload, '$.delivery', 'pending') WHERE id = ?`)
        .run(interaction.id);
      const event = this.appendEventAndProjectInternal(ownerUserId, runId, run.latest_event_seq, {
        type: AgentRunEventType.PermissionDenied, attemptId, payload: { version: 1, tool: deniedTool(request), reason },
      }, {});
      return { interaction: resolved, event };
    });
  }

  markParentPermissionDelivered(ownerUserId: string, runId: string, interactionId: string, attemptId: string, leaseToken: string): boolean {
    const result = getDb().prepare(`UPDATE agent_run_interactions SET response_payload = json_set(response_payload, '$.delivery', 'delivered')
      WHERE id = ? AND run_id = ? AND attempt_id = ? AND type = 'permission' AND status = 'resolved'
        AND json_extract(response_payload, '$.delivery') = 'pending'
        AND EXISTS (SELECT 1 FROM agent_runs WHERE id = ? AND owner_user_id = ? AND active_attempt_id = ?
          AND lease_token = ? AND lease_expires_at > ? AND status = 'running')
        AND NOT EXISTS (SELECT 1 FROM agent_run_events WHERE run_id = ? AND attempt_id = ? AND type = 'cancellation_requested')`)
      .run(interactionId, runId, attemptId, runId, ownerUserId, attemptId, leaseToken, this.now(), runId, attemptId);
    return Number(result.changes) === 1;
  }

  getInterruptedParentPermission(ownerUserId: string, runId: string, attemptId: string): AgentRunInteractionDtoV1 | null {
    const row = getDb().prepare(`SELECT i.id FROM agent_run_interactions i JOIN agent_runs r ON r.id = i.run_id
      WHERE r.owner_user_id = ? AND r.id = ? AND r.active_attempt_id = ? AND i.attempt_id = r.active_attempt_id
        AND i.type = 'permission' AND (i.status = 'pending'
          OR (i.status = 'resolved' AND json_extract(i.response_payload, '$.delivery') = 'pending'))
      ORDER BY i.created_at DESC, i.rowid DESC LIMIT 1`).get(ownerUserId, runId, attemptId) as { id: string } | undefined;
    return row ? this.getInteraction(ownerUserId, row.id) : null;
  }

  failInterruptedParentPermission(ownerUserId: string, runId: string, permission: AgentRunInteractionDtoV1,
    leaseToken: string | null, reason: string): AgentRunEventV1[] {
    return runInTransaction(() => {
      const run = this.cancellableRun(ownerUserId, runId);
      if (!run || isTerminalRunStatus(run.status) || !permission.attemptId) return [];
      const current = this.getInterruptedParentPermission(ownerUserId, runId, permission.attemptId);
      if (!current || current.id !== permission.id || current.status !== permission.status) return [];
      const now = this.now();
      if (leaseToken !== null ? run.lease_token !== leaseToken
        : run.lease_token !== null && (run.lease_expires_at ?? Infinity) > now) return [];

      let seq = run.latest_event_seq;
      const events: AgentRunEventV1[] = [];
      const attemptId = permission.attemptId;
      if (current.status === 'pending') {
        this.resolveInteraction(ownerUserId, current.id, 'resolved', backendPermissionDenial(reason),
          `${current.id}:interrupted`);
        events.push(this.appendEventAndProjectInternal(ownerUserId, runId, seq++, {
          type: AgentRunEventType.InteractionResolved, attemptId,
          payload: { version: 1, interactionId: current.id, status: 'resolved', decision: 'deny', reason },
        }, {}));
        events.push(this.appendEventAndProjectInternal(ownerUserId, runId, seq++, {
          type: AgentRunEventType.PermissionDenied, attemptId, payload: { version: 1, tool: deniedTool(current.request), reason },
        }, {}));
      }
      // Another backend can request cancellation while the issuing handle is consuming the denial.
      const cancellation = getDb().prepare(`SELECT payload FROM agent_run_events WHERE run_id = ? AND attempt_id = ?
        AND type = ? ORDER BY seq DESC LIMIT 1`).get(runId, attemptId, AgentRunEventType.CancellationRequested) as { payload: string } | undefined;
      if (cancellation) {
        const { reason: cancelReason } = JSON.parse(cancellation.payload);
        events.push(this.writeCancelled(ownerUserId, runId, { ...run, latest_event_seq: seq }, now, {
          version: 1, code: 'cancelled', category: 'terminal', message: 'Run was cancelled', retryable: false,
        }, typeof cancelReason === 'string' ? cancelReason : null));
        return events;
      }
      const error: StructuredRunErrorV1 = {
        version: 1, code: 'parent_permission_interrupted', category: 'unsafe_recovery', message: reason, retryable: false,
      };
      // Lease reclamation can already have marked this Attempt failed. Preserve
      // the blocker on that Attempt and end the Run before a replacement starts.
      getDb().prepare(`UPDATE agent_run_attempts SET status = 'failed', completed_at = COALESCE(completed_at, ?), error = ?
        WHERE id = ? AND run_id = ? AND status NOT IN ('completed','cancelled')`)
        .run(now, JSON.stringify(error), attemptId, runId);
      events.push(this.appendEventAndProjectInternal(ownerUserId, runId, seq, {
        type: AgentRunEventType.RunStatusChanged, attemptId,
        payload: { version: 1, from: run.status, to: AgentRunStatus.Failed, interactionId: current.id, reason },
      }, {
        status: AgentRunStatus.Failed, waitingReason: null, completedAt: now,
        leaseToken: null, leaseOwner: null, leaseExpiresAt: null,
      }));
      return events;
    });
  }

  resolveInteraction(ownerUserId: string, interactionId: string, status: Exclude<AgentInteractionStatus, 'pending'>,
    response: JsonValue, operationId: string): AgentRunInteractionDtoV1 | null {
    requireOwner(ownerUserId);
    const row = getDb().prepare(`SELECT i.*, r.workspace_id FROM agent_run_interactions i
      JOIN agent_runs r ON r.id = i.run_id WHERE i.id = ? AND r.owner_user_id = ?`)
      .get(interactionId, ownerUserId) as Record<string, any> | undefined;
    if (!row) return null;
    return runInTransaction(() => this.idempotent(row.workspace_id, operationId,
      { interactionId, status, response }, () => {
        const now = this.now();
        const result = getDb().prepare(`UPDATE agent_run_interactions SET status = ?, response_payload = ?, resolved_at = ?
          WHERE id = ? AND run_id IN (SELECT id FROM agent_runs WHERE owner_user_id = ?) AND status = 'pending'`)
          .run(status, JSON.stringify({ version: 1, value: response }), now, interactionId, ownerUserId);
        if (Number(result.changes) !== 1) throw new Error('interaction is already resolved');
        return { version: 1, id: interactionId, runId: row.run_id, attemptId: row.attempt_id,
          kind: row.type, status, request: JSON.parse(row.request_payload).value,
          response, createdAt: row.created_at, resolvedAt: now } as AgentRunInteractionDtoV1;
      }));
  }

  createWatch(ownerUserId: string, workspaceId: string, runIds: readonly string[], condition: WatchConditionV1,
    completionMode: 'notify' | 'wake', parent: { parentRunId: string | null; parentNodeId: string | null; parentTurnId: string | null },
    operationId: string): AgentRunWatchDtoV1 {
    requireOwner(ownerUserId);
    return runInTransaction(() => {
      this.assertWorkspaceOwner(ownerUserId, workspaceId);
      return this.idempotent(workspaceId, operationId, { runIds, condition, completionMode, parent }, () => {
        const uniqueRunIds = [...new Set(runIds)];
        if (!uniqueRunIds.length) throw new Error('watch requires at least one Run');
        const placeholders = uniqueRunIds.map(() => '?').join(',');
        const count = (getDb().prepare(`SELECT COUNT(*) AS count FROM agent_runs WHERE owner_user_id = ? AND workspace_id = ? AND id IN (${placeholders})`)
          .get(ownerUserId, workspaceId, ...uniqueRunIds) as { count: number }).count;
        if (count !== uniqueRunIds.length) throw new Error('watch Run not found');
        const id = this.createId('watch');
        const deliveryId = `delivery-${id}`;
        const requestedTurnId = `agent-watch-${id}`;
        const now = this.now();
        getDb().prepare(`INSERT INTO agent_run_watches (
          id, owner_user_id, workspace_id, parent_run_id, parent_node_id, parent_turn_id,
          condition, completion_behavior, status, delivery_id, requested_turn_id,
          delivery_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, 'pending', ?, ?)`).run(
          id, ownerUserId, workspaceId, parent.parentRunId, parent.parentNodeId,
          parent.parentTurnId, JSON.stringify(condition), completionMode,
          deliveryId, requestedTurnId, now, now,
        );
        const insert = getDb().prepare('INSERT INTO agent_run_watch_members (watch_id, run_id, added_at) VALUES (?, ?, ?)');
        for (const runId of uniqueRunIds) insert.run(id, runId, now);
        return parseAgentRunWatchDtoV1({ version: 1, id, ownerUserId, workspaceId,
          runIds: uniqueRunIds, condition, completionMode, status: 'active', deliveryId,
          requestedTurnId, ...parent, createdAt: now, firedAt: null });
      });
    });
  }

  addWatchMembers(ownerUserId: string, watchId: string, runIds: readonly string[]): number {
    requireOwner(ownerUserId);
    return runInTransaction(() => {
      const watch = getDb().prepare('SELECT workspace_id FROM agent_run_watches WHERE id = ? AND owner_user_id = ? AND status = \'active\'')
        .get(watchId, ownerUserId) as { workspace_id: string } | undefined;
      if (!watch) throw new Error('active watch not found');
      const insert = getDb().prepare('INSERT OR IGNORE INTO agent_run_watch_members (watch_id, run_id, added_at) SELECT ?, id, ? FROM agent_runs WHERE id = ? AND owner_user_id = ? AND workspace_id = ?');
      let added = 0;
      for (const runId of new Set(runIds)) added += Number(insert.run(watchId, this.now(), runId, ownerUserId, watch.workspace_id).changes);
      return added;
    });
  }

  updateWatchCondition(ownerUserId: string, watchId: string, condition: WatchConditionV1): boolean {
    requireOwner(ownerUserId);
    return Number(getDb().prepare(`UPDATE agent_run_watches SET condition = ?, updated_at = ?
      WHERE id = ? AND owner_user_id = ? AND status = 'active'`).run(
      JSON.stringify(condition), this.now(), watchId, ownerUserId,
    ).changes) === 1;
  }

  updateWatch(ownerUserId: string, watchId: string, addRunIds: readonly string[], condition?: WatchConditionV1): AgentRunWatchDtoV1 | null {
    requireOwner(ownerUserId);
    return runInTransaction(() => {
      const watch = getDb().prepare(`SELECT workspace_id FROM agent_run_watches
        WHERE id = ? AND owner_user_id = ? AND status = 'active'`).get(
        watchId, ownerUserId,
      ) as { workspace_id: string } | undefined;
      if (!watch) return null;
      const unique = [...new Set(addRunIds)];
      for (const runId of unique) {
        const run = getDb().prepare('SELECT workspace_id FROM agent_runs WHERE id = ? AND owner_user_id = ?')
          .get(runId, ownerUserId) as { workspace_id: string } | undefined;
        if (!run || run.workspace_id !== watch.workspace_id) throw new Error('watch Run not found');
      }
      const existingCount = (getDb().prepare('SELECT COUNT(*) AS count FROM agent_run_watch_members WHERE watch_id = ?')
        .get(watchId) as { count: number }).count;
      const existingIds = new Set((getDb().prepare('SELECT run_id FROM agent_run_watch_members WHERE watch_id = ?')
        .all(watchId) as Array<{ run_id: string }>).map((row) => row.run_id));
      const newCount = unique.filter((runId) => !existingIds.has(runId)).length;
      if (condition?.kind === 'quorum' && condition.count > existingCount + newCount) throw new Error('watch quorum exceeds member count');
      const now = this.now();
      const insert = getDb().prepare('INSERT OR IGNORE INTO agent_run_watch_members (watch_id, run_id, added_at) VALUES (?, ?, ?)');
      for (const runId of unique) insert.run(watchId, runId, now);
      if (condition) getDb().prepare('UPDATE agent_run_watches SET condition = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(condition), now, watchId);
      return this.getWatch(ownerUserId, watchId);
    });
  }

  /**
   * The atomic active -> fired claim. A wake Watch of a Parent chat owes
   * that chat its wake (a run_end wakes row, id = the requested turn id) in
   * the same transaction; the wake dispatcher delivers it. wakeId is that
   * row's id, null when the Watch owes none (notify, or a Parent Run).
   */
  fireWatch(ownerUserId: string, watchId: string): { fired: boolean; wakeId: string | null } {
    requireOwner(ownerUserId);
    const now = this.now();
    return runInTransaction(() => {
      const fired = Number(getDb().prepare(`UPDATE agent_run_watches SET status = 'fired', fired_at = ?, updated_at = ?
        WHERE id = ? AND owner_user_id = ? AND status = 'active'`).run(now, now, watchId, ownerUserId).changes) === 1;
      if (!fired) return { fired: false, wakeId: null };
      const row = getDb().prepare(`SELECT workspace_id, completion_behavior, parent_node_id, parent_turn_id, requested_turn_id
        FROM agent_run_watches WHERE id = ?`).get(watchId) as {
          workspace_id: string; completion_behavior: string; parent_node_id: string | null;
          parent_turn_id: string | null; requested_turn_id: string;
        } | undefined;
      if (!row || row.completion_behavior !== 'wake' || !row.parent_node_id) return { fired: true, wakeId: null };
      oweWake({
        id: row.requested_turn_id, ownerUserId, workspaceId: row.workspace_id, targetNodeId: row.parent_node_id,
        sourceKind: 'run_end', sourceRef: watchId, callerTurnId: row.parent_turn_id,
      }, now);
      return { fired: true, wakeId: row.requested_turn_id };
    });
  }

  /** Fired wake Watches with neither Parent left (wakeStore.settleOrphanedWakeWatches). */
  settleOrphanedWakeWatches(): number {
    return settleOrphanedWakeWatches(this.now());
  }

  /** A pending wake of a Watch holding the Run will still render its result (retention guard). */
  runHeldByPendingWake(runId: string): boolean {
    return runHeldByPendingWake(runId);
  }

  markWatchDelivery(ownerUserId: string, watchId: string,
    status: 'pending' | 'delivered' | 'undeliverable'): boolean {
    requireOwner(ownerUserId);
    const now = this.now();
    return Number(getDb().prepare(`UPDATE agent_run_watches SET delivery_status = ?, delivered_at = ?, updated_at = ?
      WHERE id = ? AND owner_user_id = ? AND status = 'fired'`).run(
      status, status === 'delivered' || status === 'undeliverable' ? now : null,
      now, watchId, ownerUserId,
    ).changes) === 1;
  }
}
