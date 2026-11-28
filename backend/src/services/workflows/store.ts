/**
 * A script run's row (plan §2.1): multi_model_runs with plan_json version 3
 * (kind 'script': the script, its meta and the roles it resolved) and
 * state_json version 3 (phase, why it paused, its log, limits, who started
 * it, its result). The v1 and v2 readers of that table (multiModel/store.ts)
 * leave version 3 alone. The table's status has no paused: a paused script
 * run is 'running' with state.phase 'paused', as a paused workflow plan is.
 */
import type {
  MultiModelPhase,
  WorkflowChangesDto,
  WorkflowLogEntry,
  WorkflowScriptMetaV1,
  WorkflowStartedByDto,
} from 'michi-shared';
import { getDb } from '../db';
import { writeRunSource } from '../runs/runDualWrite';
import { log } from '../logger';
import type { BudgetLimits } from './budget';
import type { WorkflowRequirements } from './featureGate';
import type { ScriptRunPhase } from './projection';
import type { ResolvedRole } from './roles';

export interface ScriptRunPlanV3 {
  version: 3;
  kind: 'script';
  /** The script as proposed or last edited. */
  script: string;
  /** What the runner runs: the script with `export` taken off meta (scriptMeta.ts). */
  body: string;
  meta: WorkflowScriptMetaV1;
  args: Record<string, unknown>;
  /** Proposals revised in place count up; the plan card shows "version N". */
  planRevision: number;
  /** Edits made while it ran (edit and continue). */
  scriptRevision: number;
  /** meta.agents resolved when it was proposed or edited; '' is agent() without a role. */
  roles: Record<string, ResolvedRole>;
  /** Includes direct calls using the implicit caller role. Older plans are checked from their body. */
  usesAgentSteps?: boolean;
  /** The saved template it ran, if any; `trusted`: that version was trusted when it was proposed; `saved`: its meta and roles as the file has them, for U19. */
  recipe?: { name: string; source: 'repo' | 'personal' | 'builtin'; trusted?: boolean; saved?: { meta: WorkflowScriptMetaV1; roles: Record<string, ResolvedRole> } };
  /**
   * The script as the agent last proposed it, kept once Michi edited meta
   * before Start (the plan card's model buttons, U15) so View script can
   * mark what changed; absent while the script is the agent's own. For a
   * recipe run_workflow gave other models or limits, the recipe's script.
   */
  proposedScript?: string;
  /** Why a saved recipe waits for Start (design §9, directRun.ts); the plan card says it. */
  needsStart?: string;
  /** Roles of meta.agents whose runtime or model could not run when proposed (design §9 case 6). */
  unavailable?: string[];
  /**
   * A recipe that started without its plan card: the sha256 of each
   * template its workflow() calls name, as they were when that was decided.
   * workflow() runs only these, as they were (design §9 case 3).
   */
  nestedPins?: Record<string, string>;
}

export type ScriptPauseReason = 'user' | 'budget' | 'diverged' | 'feature_off';

export interface ScriptRunStateV3 {
  version: 3;
  phase: ScriptRunPhase;
  pause: { reason: ScriptPauseReason; detail?: string; at: number } | null;
  log: WorkflowLogEntry[];
  /** The last log() seq written, so a replay's log() calls are not written twice. */
  logSeq: number;
  /** The last phase() title. */
  currentPhase: string | null;
  limits: BudgetLimits;
  startedBy?: WorkflowStartedByDto;
  overrides?: string[];
  result?: unknown;
  deliveredText?: string;
  /** Explicit retry counts by the original content key. */
  stepRetries?: Record<string, number>;
  /** Branch threads that no longer speak for their role: a Compare branch given another model after Start answers in a new one. */
  retiredBranches?: string[];
  /** Counts terminal runs reopened by a retry. */
  endGeneration?: number;
  /** Includes agent() accessed dynamically. */
  calledAgent?: boolean;
  nestedRequirements?: Record<string, WorkflowRequirements>;
  error?: string;
  changes?: WorkflowChangesDto;
  /** Where the user saved this run's script as a template (U13): the card's save row says so. */
  saved?: { source: 'repo' | 'personal' };
  /** Roles of the templates workflow() ran, by template name, resolved when first run. */
  nestedRoles: Record<string, Record<string, ResolvedRole>>;
  /** The meta.uses of the templates workflow() ran, by template name: what the runner allows inside each. */
  nestedUses?: Record<string, string[]>;
}

export interface ScriptRunRecord {
  id: string;
  nativeId: string;
  ownerUserId: string;
  workspaceId: string;
  callerNodeId: string;
  callerTurnId: string | null;
  callerMessageId: string | null;
  status: MultiModelPhase;
  plan: ScriptRunPlanV3;
  state: ScriptRunStateV3;
  revision: number;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
  updatedAt: number;
}

/** The table's status for a phase. */
export function rowStatus(phase: ScriptRunPhase): MultiModelPhase {
  return phase === 'paused' ? 'running' : phase;
}

interface Row {
  id: string; native_id: string; owner_user_id: string; workspace_id: string; caller_node_id: string; caller_turn_id: string | null;
  caller_message_id: string | null; status: string; plan_json: string; state_json: string; revision: number;
  created_at: number; started_at: number | null; ended_at: number | null; updated_at: number;
}

function toRecord(row: Row | undefined): ScriptRunRecord | null {
  if (!row) return null;
  try {
    const plan = JSON.parse(row.plan_json) as ScriptRunPlanV3;
    const state = JSON.parse(row.state_json) as ScriptRunStateV3;
    if (plan?.version !== 3 || plan.kind !== 'script' || state?.version !== 3 || typeof plan.body !== 'string') return null;
    return {
      id: row.id, nativeId: row.native_id, ownerUserId: row.owner_user_id, workspaceId: row.workspace_id, callerNodeId: row.caller_node_id,
      callerTurnId: row.caller_turn_id, callerMessageId: row.caller_message_id, status: row.status as MultiModelPhase,
      plan, state: { ...state, nestedRoles: state.nestedRoles ?? {}, log: state.log ?? [] },
      revision: row.revision, createdAt: row.created_at, startedAt: row.started_at, endedAt: row.ended_at, updatedAt: row.updated_at,
    };
  } catch {
    log.warn('chat', 'script workflow run is unreadable; skipped', { runId: row.id });
    return null;
  }
}

const SCRIPT_ROWS = "json_extract(plan_json, '$.version') = 3";

export interface ScriptRunStore {
  insert(record: Omit<ScriptRunRecord, 'revision' | 'updatedAt'>, at: number): void;
  /** Owner-scoped: null for another owner's run, and for a run that is not a script run. */
  get(ownerUserId: string, runId: string): ScriptRunRecord | null;
  save(record: ScriptRunRecord, at: number): void;
  /** Proposed and running (or paused) script runs, oldest first. */
  listOpen(): ScriptRunRecord[];
  /** The caller's proposed script run, which a new proposal revises in place. */
  proposedFor(callerNodeId: string): ScriptRunRecord | null;
}

export class SqliteScriptRunStore implements ScriptRunStore {
  insert(record: Omit<ScriptRunRecord, 'revision' | 'updatedAt'>, at: number): void {
    writeRunSource(record.id, () => getDb().prepare(`INSERT INTO multi_model_runs (id, native_id, owner_user_id, workspace_id, caller_node_id, caller_turn_id,
        caller_message_id, ask_message_id, status, plan_json, state_json, revision, created_at, started_at, ended_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 0, ?, ?, ?, ?)`).run(
      record.id, record.nativeId, record.ownerUserId, record.workspaceId, record.callerNodeId, record.callerTurnId, record.callerMessageId,
      record.status, JSON.stringify(record.plan), JSON.stringify(record.state), record.createdAt, record.startedAt, record.endedAt, at,
    ));
  }

  get(ownerUserId: string, runId: string): ScriptRunRecord | null {
    return toRecord(getDb().prepare(`SELECT * FROM multi_model_runs WHERE id = ? AND owner_user_id = ? AND ${SCRIPT_ROWS}`)
      .get(runId, ownerUserId) as Row | undefined);
  }

  save(record: ScriptRunRecord, at: number): void {
    writeRunSource(record.id, () => getDb().prepare(`UPDATE multi_model_runs SET caller_turn_id = ?, caller_message_id = ?, status = ?, plan_json = ?, state_json = ?,
        started_at = ?, ended_at = ?, revision = revision + 1, updated_at = ? WHERE id = ?`).run(
      record.callerTurnId, record.callerMessageId, record.status, JSON.stringify(record.plan), JSON.stringify(record.state),
      record.startedAt, record.endedAt, at, record.id,
    ));
    record.revision += 1;
    record.updatedAt = at;
  }

  listOpen(): ScriptRunRecord[] {
    return (getDb().prepare(`SELECT * FROM multi_model_runs WHERE status IN ('proposed', 'running') AND ${SCRIPT_ROWS} ORDER BY created_at`)
      .all() as unknown as Row[]).flatMap((row) => toRecord(row) ?? []);
  }

  proposedFor(callerNodeId: string): ScriptRunRecord | null {
    return toRecord(getDb().prepare(`SELECT * FROM multi_model_runs WHERE caller_node_id = ? AND status = 'proposed' AND ${SCRIPT_ROWS}
      ORDER BY created_at DESC LIMIT 1`).get(callerNodeId) as Row | undefined);
  }
}

/** Whether the chat is a branch thread of a script run (nodes.multi_model_run_id, as the thread executor marks it). */
export function isScriptRunBranch(nodeId: string): boolean {
  return !!getDb().prepare(`SELECT 1 FROM nodes n JOIN multi_model_runs r ON r.id = n.multi_model_run_id
    WHERE n.id = ? AND json_extract(r.plan_json, '$.version') = 3`).get(nodeId);
}
