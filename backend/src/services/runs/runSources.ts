import { BACKEND_RESTARTED_ERROR, isTerminalRunStatus, parseRunSummaryV1, type RunStatus } from 'michi-shared';
import type { SQLOutputValue } from 'node:sqlite';
import { LOCAL_AGENT_OWNER_ID } from '../agentOwner';
import { prepareCached, runAfterCommit } from '../db';
import { log } from '../logger';
import { queueRunHeaderChange } from './runEvents';
import { RunsRepository, type RunDriver, type RunHeader } from './runsRepository';

// The card and its driver share both ids. Scope is part of the match even on
// desktop databases, where one local user can open workspaces of several owners.
const matchingCard = `m.id = w.id AND m.native_id = w.native_id AND m.owner_user_id = w.owner_user_id
  AND m.workspace_id = w.workspace_id`;

type RunRowDriver = Exclude<RunDriver, 'chat_branch'>;

/** The legacy rows that are Runs themselves, one per id. Built per call: an
 * Agent Run's caller thread (callerThreadRun) reads the cloud flag. */
function runRows(): Record<RunRowDriver, string> {
  const caller = callerThreadRun('a.parent_node_id', 'a.owner_user_id', 'a.workspace_id', 'a.created_at');
  return {
    agent_run: `SELECT a.id, a.owner_user_id, a.workspace_id, COALESCE(a.workflow_run_id, a.parent_run_id, ${caller}) AS parentId,
      CASE WHEN a.workflow_run_id IS NOT NULL THEN 'workflow_v3' WHEN a.parent_run_id IS NOT NULL THEN 'agent_run' END AS parentDriver
      FROM agent_runs a`,
    multi_model_v1: `SELECT id, owner_user_id, workspace_id, NULL AS parentId, NULL AS parentDriver FROM multi_model_runs WHERE json_extract(plan_json, '$.version') = 1`,
    workflow_v3: `SELECT id, owner_user_id, workspace_id, NULL AS parentId, NULL AS parentDriver FROM multi_model_runs WHERE json_extract(plan_json, '$.version') = 3`,
    observed_hub: `SELECT id, owner_user_id, workspace_id, NULL AS parentId, NULL AS parentDriver FROM workflow_runs WHERE runtime IN ('claude', 'kiro')`,
    history: `SELECT w.id, w.owner_user_id, w.workspace_id, NULL AS parentId, NULL AS parentDriver FROM workflow_runs w WHERE w.runtime = 'michi'
      AND NOT EXISTS (SELECT 1 FROM multi_model_runs m WHERE ${matchingCard})`,
  };
}

function runIdentities(): string {
  const rows = runRows();
  return (Object.keys(rows) as RunRowDriver[]).map(driver =>
    `SELECT *, '${driver}' AS driver, 'run' AS kind FROM (${rows[driver]})`).join(' UNION ALL ');
}

/*
 * Thread Runs: a chat node driven by chatHub turns, materialized from the
 * stores of the orchestrator that drives it. Nothing about how a branch runs
 * changes. They have no row of their own, so each id is derived from the
 * source, the same way by the boot import and by every dual write:
 *
 * | Source | Id | Header |
 * |---|---|---|
 * | Compare v1 branch: a node marked with multi_model_run_id that the run's state names as a lane's current or earlier child | `compare-branch:<run>:g<generation>:<lane key>` | thread/compare, driver multi_model_v1, parent and root the Compare run |
 * | Workflow say() step: a workflow_effects row of kind 'say' | `say:<run>:<effect key>` | thread/workflow, driver workflow_v3, parent the workflow run |
 * | spawn_branches child: a chat with spawned_by_agent and no multi_model_run_id | `chat-branch:<node>` | thread/task, driver chat_branch, caller the parent chat, parent its caller thread (below) or none |
 *
 * Caller thread: an Agent Run with neither a workflow nor a parent Run, and a
 * spawn_branches child, whose caller chat is a thread Run's branch join that
 * Run's tree under it (callerThreadRun), so the ledger charges them to its root.
 *
 * A branch's generation is its place among its lane's children: its index in
 * previousChildNodeIds, and their count for the current child
 * (multiModel/types.ts), which never changes once the node exists. node_id is
 * the branch's chat (a say() step's thread_node_id), title the node's title
 * (a step's card label, else its role), runtime the node's. Compare and
 * workflow children carry their run's caller anchors, as an agent() step does.
 *
 * Status of a Compare branch, current child, from its lane's steps:
 * - a step waiting on the user is waiting (user_input); else one running is
 *   running; else one queued is queued;
 * - otherwise the latest step that ran (neither pending nor skipped) decides:
 *   completed is idle while a later step is pending in a running run (it
 *   answered and waits for its round), else completed; failed is failed;
 *   stopped and cancelled are cancelled; interrupted is interrupted;
 * - no step ran yet: queued, or cancelled (interrupted) once the run ended;
 * - a step still in flight under a run that ended is cancelled when the run
 *   was cancelled and interrupted otherwise.
 * An earlier child (replaced, or a stray the restart recovery adopted) takes
 * the outcome of its latest multi_model_turns row: completed, failed,
 * interrupted, cancelled for stopped, withdrawn or cancelled, interrupted for
 * one never settled, and cancelled when it had no turn.
 * Its revision and updated_at follow the Compare run's (no earlier than the
 * node's creation), the source's own counter, so every committed state
 * reaches it; started_at is its first recorded turn.
 *
 * Status of a say() step, from its effect: pending is queued, running is
 * running, waiting is waiting (user_input), completed, failed, skipped
 * (cancelled), and cancelled, which is interrupted when the step's turn was
 * cut short by a backend restart (SAY_STEP_RESTARTED). Revision 0 pending, 1
 * open, 2 settled: a step's effect never reopens (a retry is another key).
 *
 * Status of a spawn_branches child, from the node's first turn, which the
 * backend starts itself (spawnChild.ts): none yet is queued, active is
 * running, then completed, cancelled, and error, which is interrupted after a
 * backend restart and failed otherwise. Later turns are the user's own chat
 * and do not change it. Revision 0, 1, 2 as for a step.
 */
type ThreadKind = 'compare_branch' | 'say' | 'chat_branch';

/** threadExecutor's error for a say() step whose turn a backend restart cut short: the step is interrupted. */
export const SAY_STEP_RESTARTED = 'The backend restarted during the turn';

/** A say() step's thread Run: its workflow run and its complete effect key. */
export function sayStepRunId(workflowRunId: string, effectKey: string): string {
  return `say:${workflowRunId}:${effectKey}`;
}

/** A spawn_branches child chat's thread Run. */
export function chatBranchRunId(nodeId: string): string {
  return `chat-branch:${nodeId}`;
}

// Each thread source also has a lifetime, created_at and ended_at, the
// moments its header starts and ends: what orders the thread Runs that share
// a node (callerThreadRun). Only say() steps share one; a Compare branch or a
// spawned chat is its node's only thread Run and stays open there.

// json_each and json_type throw on a value that is not JSON, and json_each's
// value of a string element is the bare string: CASE keeps them to objects.
function compareBranchRows(filter: string): string {
  const v1 = `json_extract(r.plan_json, '$.version') = 1 AND json_type(r.state_json, '$.threads') = 'object' ${filter}`;
  return `SELECT 'compare-branch:' || b.run_id || ':g' || b.generation || ':' || b.lane AS id, b.owner_user_id, b.workspace_id,
      b.run_id AS parentId, 'multi_model_v1' AS parentDriver, b.lane, b.generation, b.is_current, b.node_id,
      n.created_at, NULL AS ended_at
    FROM (
      SELECT r.id AS run_id, r.owner_user_id, r.workspace_id, t.key AS lane, 1 AS is_current,
        json_extract(t.value, '$.childNodeId') AS node_id,
        CASE json_type(t.value, '$.previousChildNodeIds') WHEN 'array' THEN json_array_length(t.value, '$.previousChildNodeIds') ELSE 0 END AS generation
      FROM multi_model_runs r, json_each(r.state_json, '$.threads') t
      WHERE ${v1} AND CASE t.type WHEN 'object' THEN json_type(t.value, '$.childNodeId') END = 'text'
      UNION ALL
      SELECT r.id, r.owner_user_id, r.workspace_id, t.key, 0, p.value, p.key
      FROM multi_model_runs r, json_each(r.state_json, '$.threads') t,
        json_each(CASE t.type WHEN 'object' THEN t.value ELSE '{}' END, '$.previousChildNodeIds') p
      WHERE ${v1} AND CASE t.type WHEN 'object' THEN json_type(t.value, '$.previousChildNodeIds') END = 'array' AND p.type = 'text'
    ) b JOIN nodes n ON n.id = b.node_id AND n.multi_model_run_id = b.run_id`;
}

/** A step's lifetime is its header's (sayStepHeader). */
function sayStepRows(filter: string): string {
  const createdAt = 'coalesce(e.started_at, r.started_at, r.created_at)';
  return `SELECT 'say:' || e.run_id || ':' || e.key AS id, r.owner_user_id, r.workspace_id, e.run_id AS parentId,
      'workflow_v3' AS parentDriver, e.key AS effect_key, e.status AS step_status, e.thread_node_id AS node_id,
      ${createdAt} AS created_at, CASE WHEN e.status IN ('completed', 'failed', 'skipped', 'cancelled')
        THEN coalesce(e.ended_at, e.started_at, ${createdAt}) END AS ended_at
    FROM workflow_effects e JOIN multi_model_runs r ON r.id = e.run_id
    WHERE e.kind = 'say' AND json_extract(r.plan_json, '$.version') = 3 ${filter}`;
}

/** Nodes have no owner: the workspace's in the cloud, the local user's on the desktop (agentOwner.ts). */
function chatBranchNodes(filter: string): string {
  const owner = process.env.MICHI_CLOUD === '1' ? `coalesce(w.owner_user_id, '')` : `'${LOCAL_AGENT_OWNER_ID}'`;
  return `SELECT 'chat-branch:' || n.id AS id, ${owner} AS owner_user_id, n.workspace_id, n.id AS node_id, n.parent_node_id,
      n.created_at, NULL AS ended_at
    FROM nodes n JOIN workspaces w ON w.id = n.workspace_id
    WHERE n.spawned_by_agent = 1 AND n.multi_model_run_id IS NULL AND n.kind = 'chat' AND n.parent_node_id IS NOT NULL
      AND n.purged_at IS NULL ${filter}`;
}

function chatBranchRows(filter: string): string {
  return `SELECT c.*, ${callerThreadRun('c.parent_node_id', 'c.owner_user_id', 'c.workspace_id', 'c.created_at')} AS parentId,
      NULL AS parentDriver FROM (${chatBranchNodes(filter)}) c`;
}

/**
 * The caller thread of a Run called from chat `node` (SQL expressions of
 * the outer row): the thread Run whose branch that chat is, in the same
 * owner and workspace, created before the Run (`createdAt`). Of a node's
 * say() steps, the one whose lifetime covers that moment, else the latest
 * one created before it; NULL when the chat is no branch. A spawned chat is
 * the only thread Run with a caller thread of its own, and each such link
 * goes strictly back in time, so no chain of them can loop.
 *
 * Compare branches and say() steps are found through the run that marked
 * the node (nodes.multi_model_run_id, as both orchestrators mark their
 * branches), which keeps every lookup on an index. The parent's driver
 * follows from its id (threadDriver).
 */
function callerThreadRun(node: string, owner: string, workspace: string, createdAt: string): string {
  const marked = `(SELECT tn.multi_model_run_id FROM nodes tn WHERE tn.id = ${node})`;
  const lifetime = 'id, owner_user_id, workspace_id, node_id, created_at, ended_at';
  // SQLite resolves no outer column in a subquery's ORDER BY: covers is a column.
  return `(SELECT tr.id FROM (SELECT *, (ended_at IS NULL OR ended_at >= ${createdAt}) AS covers FROM (
      SELECT ${lifetime} FROM (${compareBranchRows(`AND r.id = ${marked}`)})
      UNION ALL SELECT ${lifetime} FROM (${sayStepRows(`AND e.run_id = ${marked}`)})
      UNION ALL SELECT ${lifetime} FROM (${chatBranchNodes(`AND n.id = ${node}`)})
    )) tr WHERE tr.node_id = ${node} AND tr.owner_user_id = ${owner} AND tr.workspace_id = ${workspace} AND tr.created_at < ${createdAt}
    ORDER BY tr.covers DESC, tr.created_at DESC, tr.id DESC LIMIT 1)`;
}

/** A caller thread's driver, from the id prefixes threadSourcesOf reads. */
function threadDriver(id: string): RunDriver {
  return id.startsWith('compare-branch:') ? 'multi_model_v1' : id.startsWith('say:') ? 'workflow_v3' : 'chat_branch';
}

export const sourceDrivers: RunDriver[] = ['agent_run', 'multi_model_v1', 'workflow_v3', 'observed_hub', 'history', 'chat_branch'];

/** Every source of a driver, thread children included: what the importer pages and counts. */
export function runSourceRows(driver: RunDriver): string {
  const threads = driver === 'multi_model_v1' ? compareBranchRows('') : driver === 'workflow_v3' ? sayStepRows('')
    : driver === 'chat_branch' ? chatBranchRows('') : null;
  return [driver === 'chat_branch' ? null : runRows()[driver], threads].filter((sql): sql is string => sql !== null)
    .map(sql => `SELECT id, owner_user_id, workspace_id, parentId, parentDriver FROM (${sql})`).join(' UNION ALL ');
}

// An Agent Run's first event is seq 0, and -1 means no events. Adding one
// gives both a nonnegative revision. Attempt metadata and FK actions can
// change between events, even in the same millisecond. Both writers reread
// the source in their transaction so they can repair such revision ties.
// Scripts use the row's revision, and cards the persisted hub snapshot's
// revision (zero for older snapshots). A card never advances a script's clock.
const timestamps = `id, owner_user_id, workspace_id, created_at, started_at, updated_at`;
const agentHeader = `SELECT ${timestamps}, parent_node_id AS caller_node_id, parent_turn_id AS caller_turn_id,
  parent_message_id AS caller_message_id, parent_tool_call_id AS caller_tool_call_id, parent_run_id, parent_attempt_id,
  workflow_run_id, title, status, waiting_reason, active_attempt_id, latest_event_seq, completed_at AS ended_at, expires_at,
  latest_event_seq + 1 AS revision, COALESCE(
    (SELECT nullif(json_extract(a.runtime_profile, '$.runtimeId'), '') FROM agent_run_attempts a
      WHERE a.id = agent_runs.active_attempt_id AND a.run_id = agent_runs.id),
    nullif(json_extract(effective_definition, '$.runtimeProfile.runtimeId'), '')
  ) AS runtime FROM agent_runs WHERE id = ?`;
const scriptFields = `SELECT ${timestamps}, native_id, caller_node_id, caller_turn_id, caller_message_id, revision, ended_at`;
const cardHeader = `SELECT id, owner_user_id, workspace_id, native_id, runtime, node_id, node_id AS caller_node_id,
  json_extract(run_json, '$.parentToolCallId') AS caller_tool_call_id,
  json_extract(run_json, '$.multiModel.callerMessageId') AS caller_message_id,
  json_extract(run_json, '$.name') AS title, json_extract(run_json, '$.multiModel') IS NOT NULL AS is_compare,
  CASE WHEN status = 'cancelled' AND json_extract(run_json, '$.interrupted') = 1 THEN 'interrupted'
       WHEN runtime = 'michi' AND status IN ('paused', 'running') THEN 'interrupted' ELSE status END AS status,
  coalesce(json_extract(run_json, '$.revision'), 0) AS revision, started_at AS created_at, started_at, updated_at,
  json_extract(run_json, '$.endedAt') AS ended_at FROM workflow_runs WHERE id = ?`;

const headerQueries: Record<RunRowDriver, string> = {
  agent_run: agentHeader,
  multi_model_v1: `${scriptFields}, 'michi' AS runtime, json_extract(plan_json, '$.title') AS title, status FROM multi_model_runs WHERE id = ?`,
  workflow_v3: `${scriptFields}, 'michi' AS runtime, json_extract(plan_json, '$.meta.name') AS title,
    json_extract(state_json, '$.phase') AS status, json_extract(state_json, '$.pause.reason') AS waiting_reason
    FROM multi_model_runs WHERE id = ?`,
  observed_hub: cardHeader,
  history: cardHeader,
};

/** Only the fields needed for the header cross the SQLite boundary. The
 * parent is the source row's: an Agent Run's workflow, parent or caller thread. */
function loadRunHeader(driver: RunRowDriver, id: string, parentRunId: string | null, rootRunId: string): RunHeader | null {
  const row = prepareCached(headerQueries[driver]).get(id)!;
  const script = driver === 'multi_model_v1' || driver === 'workflow_v3';
  const agent = driver === 'agent_run';
  const status = row.status as RunStatus;
  if (driver === 'workflow_v3' && !['proposed', 'running', 'paused', 'completed', 'failed', 'cancelled', 'interrupted'].includes(status)) {
    return null;
  }
  try {
    const summary = parseRunSummaryV1({
      version: 1, id: row.id, workspaceId: row.workspace_id,
      executor: agent ? 'headless' : script ? 'script' : 'observed',
      skin: agent ? 'task' : driver === 'multi_model_v1' || (driver === 'history' && row.is_compare === 1) ? 'compare' : 'workflow',
      parentRunId, rootRunId, nodeId: row.node_id ?? null,
      caller: {
        nodeId: row.caller_node_id, turnId: row.caller_turn_id ?? null, messageId: row.caller_message_id ?? null,
        toolCallId: row.caller_tool_call_id ?? null,
      },
      title: row.title, runtime: row.runtime, status, waitingReason: row.waiting_reason ?? null,
      activeAttemptId: row.active_attempt_id ?? null, revision: row.revision, latestEventSeq: row.latest_event_seq ?? -1,
      createdAt: row.created_at, startedAt: row.started_at, updatedAt: row.updated_at,
      endedAt: isTerminalRunStatus(status) ? row.ended_at ?? row.updated_at : null,
    });
    return {
      summary, ownerUserId: row.owner_user_id as string, driver,
      parentAttemptId: row.workflow_run_id ? null : (row.parent_attempt_id ?? null) as string | null,
      nativeId: (row.native_id ?? null) as string | null,
      expiresAt: (row.expires_at ?? null) as number | null,
    };
  } catch {
    return null;
  }
}

interface SourceRef {
  id: string;
  parentId: string | null;
  driver: RunDriver;
  owner_user_id: string;
  workspace_id: string;
  parentDriver: RunDriver | null;
  /** A legacy run row, or the thread source the id derives from. */
  kind: 'run' | ThreadKind;
  /** Compare branches: the lane, its generation, whether it is the lane's current child. */
  lane?: string;
  generation?: number;
  is_current?: number;
  /** Thread Runs: the branch node (a say() step's once it has one). */
  node_id?: string;
  /** say() steps: the effect key and status. */
  effect_key?: string;
  step_status?: string;
}

const text = (value: SQLOutputValue | undefined): string | null => typeof value === 'string' && value ? value : null;
const time = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

interface ThreadFields {
  skin: 'task' | 'workflow' | 'compare';
  nodeId: string | null;
  caller: { nodeId: string | null; turnId: string | null; messageId: string | null };
  title: string | null;
  runtime: string | null;
  status: RunStatus;
  waitingReason: string | null;
  revision: number;
  createdAt: number;
  startedAt: number | null;
  updatedAt: number;
  /** Used for a terminal status only; updatedAt when unknown. */
  endedAt: number | null;
}

function threadHeader(source: SourceRef, rootRunId: string, fields: ThreadFields): RunHeader | null {
  try {
    const summary = parseRunSummaryV1({
      version: 1, id: source.id, workspaceId: source.workspace_id, executor: 'thread', skin: fields.skin,
      parentRunId: source.parentId, rootRunId, nodeId: fields.nodeId, caller: { ...fields.caller, toolCallId: null },
      title: fields.title, runtime: fields.runtime, status: fields.status, waitingReason: fields.waitingReason,
      activeAttemptId: null, revision: fields.revision, latestEventSeq: -1,
      createdAt: fields.createdAt, startedAt: fields.startedAt, updatedAt: fields.updatedAt,
      endedAt: isTerminalRunStatus(fields.status) ? fields.endedAt ?? fields.updatedAt : null,
    });
    return { summary, ownerUserId: source.owner_user_id, driver: source.driver, parentAttemptId: null, nativeId: null, expiresAt: null };
  } catch {
    return null;
  }
}

const RUN_ENDED = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
const STEP_OUTCOME: Record<string, RunStatus> = { failed: 'failed', stopped: 'cancelled', cancelled: 'cancelled', interrupted: 'interrupted' };
const TURN_OUTCOME: Record<string, RunStatus> = {
  completed: 'completed', failed: 'failed', cancelled: 'cancelled', stopped: 'cancelled', withdrawn: 'cancelled', interrupted: 'interrupted',
};

type BranchState = Pick<ThreadFields, 'status' | 'waitingReason' | 'endedAt'>;

/** The current child's status from its lane's steps (the mapping above); null for a lane that is not readable. */
function currentBranchState(laneJson: SQLOutputValue | undefined, runStatus: string): BranchState | null {
  let lane: unknown;
  try { lane = typeof laneJson === 'string' ? JSON.parse(laneJson) : null; } catch { return null; }
  const steps = (lane as { steps?: unknown } | null)?.steps;
  if (!Array.isArray(steps) || steps.some(step => !step || typeof step !== 'object')) return null;
  const statuses = steps.map(step => String((step as { status?: unknown }).status));
  const ended = RUN_ENDED.has(runStatus);
  const open = (['waiting', 'running', 'queued'] as const).find(status => statuses.includes(status));
  if (open) {
    if (ended) return { status: runStatus === 'cancelled' ? 'cancelled' : 'interrupted', waitingReason: null, endedAt: null };
    return { status: open, waitingReason: open === 'waiting' ? 'user_input' : null, endedAt: null };
  }
  let last = statuses.length - 1;
  while (last >= 0 && (statuses[last] === 'pending' || statuses[last] === 'skipped')) last -= 1;
  if (last < 0) {
    return { status: !ended ? 'queued' : runStatus === 'interrupted' ? 'interrupted' : 'cancelled', waitingReason: null, endedAt: null };
  }
  const endedAt = time((steps[last] as { endedAt?: unknown }).endedAt);
  if (statuses[last] === 'completed') {
    const waitsForRound = !ended && statuses.slice(last + 1).includes('pending');
    return { status: waitsForRound ? 'idle' : 'completed', waitingReason: null, endedAt };
  }
  const status = STEP_OUTCOME[statuses[last]];
  return status ? { status, waitingReason: null, endedAt } : null;
}

function compareBranchHeader(source: SourceRef, rootRunId: string): RunHeader | null {
  const runId = source.parentId!;
  const nodeId = source.node_id!;
  const run = prepareCached(`SELECT status, revision, updated_at, caller_node_id, caller_turn_id, caller_message_id
    FROM multi_model_runs WHERE id = ?`).get(runId)!;
  const node = prepareCached('SELECT created_at, title, runtime_id FROM nodes WHERE id = ?').get(nodeId)!;
  const first = prepareCached('SELECT min(created_at) AS at FROM multi_model_turns WHERE run_id = ? AND node_id = ?').get(runId, nodeId)!;
  let state: BranchState | null;
  if (source.is_current === 1) {
    const lane = prepareCached(`SELECT t.value FROM multi_model_runs r, json_each(r.state_json, '$.threads') t
      WHERE r.id = ? AND t.key = ?`).get(runId, source.lane!);
    state = currentBranchState(lane?.value, String(run.status));
  } else {
    const last = prepareCached(`SELECT outcome, ended_at FROM multi_model_turns WHERE run_id = ? AND node_id = ?
      ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(runId, nodeId);
    state = {
      status: !last ? 'cancelled' : TURN_OUTCOME[String(last.outcome)] ?? 'interrupted',
      waitingReason: null, endedAt: time(last?.ended_at),
    };
  }
  const createdAt = time(node.created_at);
  const runUpdatedAt = time(run.updated_at);
  if (!state || createdAt === null || runUpdatedAt === null) return null;
  return threadHeader(source, rootRunId, {
    ...state, skin: 'compare', nodeId,
    caller: { nodeId: text(run.caller_node_id), turnId: text(run.caller_turn_id), messageId: text(run.caller_message_id) },
    title: typeof node.title === 'string' ? node.title : null, runtime: text(node.runtime_id),
    revision: Number(run.revision), createdAt, startedAt: time(first.at), updatedAt: Math.max(runUpdatedAt, createdAt),
  });
}

const SAY_STATUS: Record<string, { status: RunStatus; revision: number }> = {
  pending: { status: 'queued', revision: 0 },
  running: { status: 'running', revision: 1 },
  waiting: { status: 'waiting', revision: 1 },
  completed: { status: 'completed', revision: 2 },
  failed: { status: 'failed', revision: 2 },
  skipped: { status: 'cancelled', revision: 2 },
  cancelled: { status: 'cancelled', revision: 2 },
};

function sayStepHeader(source: SourceRef, rootRunId: string): RunHeader | null {
  const row = prepareCached(`SELECT e.status, e.error, e.started_at, e.ended_at, e.thread_node_id, e.role,
      json_extract(e.request_json, '$.view.label') AS label, r.started_at AS run_started_at, r.created_at AS run_created_at,
      r.caller_node_id, r.caller_turn_id, r.caller_message_id, n.runtime_id
    FROM workflow_effects e JOIN multi_model_runs r ON r.id = e.run_id LEFT JOIN nodes n ON n.id = e.thread_node_id
    WHERE e.run_id = ? AND e.key = ?`).get(source.parentId!, source.effect_key!)!;
  const mapped = SAY_STATUS[String(row.status)];
  const createdAt = time(row.started_at) ?? time(row.run_started_at) ?? time(row.run_created_at);
  if (!mapped || createdAt === null) return null;
  const restarted = row.status === 'cancelled' && row.error === SAY_STEP_RESTARTED;
  const updatedAt = time(row.ended_at) ?? time(row.started_at) ?? createdAt;
  return threadHeader(source, rootRunId, {
    skin: 'workflow', nodeId: text(row.thread_node_id),
    caller: { nodeId: text(row.caller_node_id), turnId: text(row.caller_turn_id), messageId: text(row.caller_message_id) },
    title: text(row.label) ?? text(row.role), runtime: text(row.runtime_id),
    status: restarted ? 'interrupted' : mapped.status, waitingReason: mapped.status === 'waiting' ? 'user_input' : null,
    revision: mapped.revision, createdAt, startedAt: time(row.started_at), updatedAt, endedAt: time(row.ended_at),
  });
}

function chatBranchHeader(source: SourceRef, rootRunId: string): RunHeader | null {
  const row = prepareCached(`SELECT n.parent_node_id, n.title, n.runtime_id, n.created_at, t.status AS turn_status,
      t.error AS turn_error, t.started_at AS turn_started_at, t.completed_at AS turn_completed_at, t.updated_at AS turn_updated_at
    FROM nodes n LEFT JOIN turns t ON t.turn_id =
      (SELECT f.turn_id FROM turns f WHERE f.node_id = n.id ORDER BY f.started_at, f.rowid LIMIT 1)
    WHERE n.id = ?`).get(source.node_id!)!;
  const createdAt = time(row.created_at);
  if (createdAt === null) return null;
  const turn = row.turn_status ?? null;
  const status: RunStatus | null = turn === null ? 'queued' : turn === 'active' ? 'running' : turn === 'completed' ? 'completed'
    : turn === 'cancelled' ? 'cancelled' : turn === 'error' ? (row.turn_error === BACKEND_RESTARTED_ERROR ? 'interrupted' : 'failed') : null;
  if (!status) return null;
  const startedAt = time(row.turn_started_at);
  const endedAt = isTerminalRunStatus(status) ? time(row.turn_completed_at) ?? time(row.turn_updated_at) : null;
  return threadHeader(source, rootRunId, {
    skin: 'task', nodeId: source.node_id!, caller: { nodeId: text(row.parent_node_id), turnId: null, messageId: null },
    title: typeof row.title === 'string' ? row.title : null, runtime: text(row.runtime_id), status, waitingReason: null,
    revision: turn === null ? 0 : turn === 'active' ? 1 : 2,
    createdAt, startedAt, updatedAt: Math.max(createdAt, endedAt ?? startedAt ?? createdAt), endedAt,
  });
}

function loadSourceHeader(source: SourceRef, rootRunId: string): RunHeader | null {
  switch (source.kind) {
    case 'compare_branch': return compareBranchHeader(source, rootRunId);
    case 'say': return sayStepHeader(source, rootRunId);
    case 'chat_branch': return chatBranchHeader(source, rootRunId);
    default: return loadRunHeader(source.driver as RunRowDriver, source.id, source.parentId, rootRunId);
  }
}

/** A Michi card naming a driver by only one of its two ids, or in another
 * workspace, is ambiguous. Quarantine both sides even when their PKs differ. */
function hasConflictingCard(source: SourceRef): boolean {
  const { id, driver } = source;
  if (source.kind !== 'run' || (driver !== 'history' && driver !== 'multi_model_v1' && driver !== 'workflow_v3')) return false;
  const column = driver === 'history' ? 'w.id' : 'm.id';
  return !!prepareCached(`SELECT 1 FROM multi_model_runs m JOIN workflow_runs w
    ON (m.id = w.id OR (m.native_id = w.native_id AND w.owner_user_id = m.owner_user_id))
    WHERE ${column} = ? AND w.runtime = 'michi' AND NOT (${matchingCard}) LIMIT 1`).get(id);
}

/** A thread id names its source by that source's own indexed key; the full
 * id is compared again, so a key that happens to hold a separator cannot
 * name another row. */
function threadSourcesOf(id: string): SourceRef[] {
  let lookup: { kind: ThreadKind; driver: RunDriver; sql: string; params: string[] };
  const compare = /^compare-branch:(.+?):g\d+:/s.exec(id);
  const say = /^say:(.+?):(.*)$/s.exec(id);
  if (compare) {
    lookup = { kind: 'compare_branch', driver: 'multi_model_v1', sql: compareBranchRows('AND r.id = ?'), params: [compare[1], compare[1]] };
  } else if (say) {
    lookup = { kind: 'say', driver: 'workflow_v3', sql: sayStepRows('AND e.run_id = ? AND e.key = ?'), params: [say[1], say[2]] };
  } else if (id.startsWith('chat-branch:')) {
    lookup = { kind: 'chat_branch', driver: 'chat_branch', sql: chatBranchRows('AND n.id = ?'), params: [id.slice('chat-branch:'.length)] };
  } else {
    return [];
  }
  return prepareCached(`SELECT *, '${lookup.driver}' AS driver, '${lookup.kind}' AS kind FROM (${lookup.sql}) WHERE id = ?`)
    .all(...lookup.params, id) as unknown as SourceRef[];
}

function sourcesOf(id: string): SourceRef[] {
  const runs = prepareCached(`SELECT * FROM (${runIdentities()}) WHERE id = ?`).all(id) as unknown as SourceRef[];
  return [...runs, ...threadSourcesOf(id)].map(source => source.parentId === null || source.parentDriver !== null ? source
    : { ...source, parentDriver: threadDriver(source.parentId) });
}

/** Whether any source still names the id (the importer's reconciliation of deleted sources). */
export function hasRunSource(id: string): boolean {
  return sourcesOf(id).length > 0;
}

const repo = new RunsRepository();

interface ImportPlan {
  parentId: string | null; cyclic: boolean; acceptedParent: (id: string) => boolean;
}

type ProjectionOutcome = ReturnType<RunsRepository['upsertHeader']> | 'sourceChanged' | 'cycles' | 'crossScopeParents' | 'invalidHeaders';

function projectOne(id: string, plan?: ImportPlan): { outcome: ProjectionOutcome; source?: SourceRef } {
  const sources = sourcesOf(id);
  if (!sources.length) return { outcome: 'sourceChanged' };
  if (sources.length > 1) return { outcome: 'collisions' };
  const source = sources[0];
  if (hasConflictingCard(source)) return { outcome: 'collisions' };
  if (plan && source.parentId !== plan.parentId) return { outcome: 'sourceChanged' };
  if (plan?.cyclic) return { outcome: 'cycles' };
  let root = id;
  if (source.parentId !== null) {
    const parents = sourcesOf(source.parentId);
    if (parents.length !== 1) return { outcome: 'missingParents' };
    const parent = parents[0];
    if (parent.owner_user_id !== source.owner_user_id || parent.workspace_id !== source.workspace_id) return { outcome: 'crossScopeParents' };
    if (parent.driver !== source.parentDriver || (plan && !plan.acceptedParent(parent.id))) return { outcome: 'missingParents' };
    if (!plan && hasConflictingCard(parent)) return { outcome: 'missingParents' };
    const stored = prepareCached(`SELECT parent_run_id, root_run_id FROM runs
      WHERE id = ? AND owner_user_id = ? AND workspace_id = ? AND driver = ?`)
      .get(parent.id, source.owner_user_id, source.workspace_id, parent.driver);
    if (!stored || stored.parent_run_id !== parent.parentId) return { outcome: 'missingParents' };
    root = stored.root_run_id as string;
  }
  const header = loadSourceHeader(source, root);
  return { outcome: header ? repo.upsertHeader(header, plan ? 'import' : 'live') : 'invalidHeaders', source };
}

function warnRefresh(runId: string, error: unknown): void {
  runAfterCommit(() => log.warn('chat', 'thread run header refresh failed', { runId, error: String(error) }));
}

/** A Compare or workflow run's thread children follow the state its writer
 * just committed. Each child projects on its own: one that cannot (the next
 * boot import counts it) never undoes the run's header, and a child whose
 * source is gone loses its header. Compare branches are few and follow their
 * run's revision, so all of them project; a workflow projects the say()
 * steps whose header can still change. Returns the children whose header it
 * wrote or removed. */
function refreshThreadChildren(source: SourceRef): string[] {
  if (source.kind !== 'run' || (source.driver !== 'multi_model_v1' && source.driver !== 'workflow_v3')) return [];
  const compare = source.driver === 'multi_model_v1';
  const rows = compare ? compareBranchRows('AND r.id = ?') : sayStepRows('AND e.run_id = ?');
  const params = compare ? [source.id, source.id] : [source.id];
  let changed: string[];
  let children: Array<{ id: string }>;
  try {
    const deleted = prepareCached(`DELETE FROM runs WHERE parent_run_id = ? AND executor = 'thread'
      AND id NOT IN (SELECT id FROM (${rows})) RETURNING id, owner_user_id, workspace_id`).all(source.id, ...params);
    changed = deleted.map(row => {
      const id = String(row.id);
      queueRunHeaderChange({ ownerUserId: String(row.owner_user_id), workspaceId: String(row.workspace_id), runId: id, kind: 'delete' }, source.id);
      return id;
    });
    children = prepareCached(compare ? `SELECT id FROM (${rows})` : `SELECT s.id FROM (${rows}) s LEFT JOIN runs h ON h.id = s.id
      WHERE h.id IS NULL OR h.ended_at IS NULL OR s.step_status IN ('pending', 'running', 'waiting')`)
      .all(...params) as Array<{ id: string }>;
  } catch (error) {
    warnRefresh(source.id, error);
    return [];
  }
  for (const { id } of children) {
    try {
      if (projectOne(id).outcome === 'written') changed.push(id);
    } catch (error) {
      warnRefresh(id, error);
    }
  }
  return changed;
}

/** The Runs a header can parent: those it parents now, and for a thread Run
 * the ones called from its branch, which callerThreadRun may give it. */
function calledRuns(): string {
  return `SELECT id FROM runs WHERE parent_run_id = ?
    UNION SELECT a.id FROM runs t JOIN agent_runs a ON a.parent_node_id = t.node_id
      AND a.owner_user_id = t.owner_user_id AND a.workspace_id = t.workspace_id
      WHERE t.id = ? AND t.executor = 'thread' AND a.workflow_run_id IS NULL AND a.parent_run_id IS NULL
    UNION SELECT c.id FROM runs t JOIN (${chatBranchNodes('')}) c ON c.parent_node_id = t.node_id AND c.workspace_id = t.workspace_id
      WHERE t.id = ? AND t.executor = 'thread'`;
}

/** Runs called from a thread Run's branch follow a live write that changed
 * or removed its header: one projected before that header existed, or before
 * its source named the branch, joins the tree now, and a root that moved
 * reaches every Run below. Each projects on its own, as a thread child does,
 * and only one whose header changed passes it on. */
function refreshCalledRuns(changed: string[]): void {
  const seen = new Set(changed);
  const queue = [...changed];
  const sql = calledRuns();
  for (let i = 0; i < queue.length; i++) {
    let called: Array<{ id: string }>;
    try {
      called = prepareCached(sql).all(queue[i], queue[i], queue[i]) as Array<{ id: string }>;
    } catch (error) {
      warnRefresh(queue[i], error);
      continue;
    }
    for (const { id } of called) {
      if (seen.has(id)) continue;
      seen.add(id);
      try {
        if (projectOne(id).outcome === 'written') queue.push(id);
      } catch (error) {
        warnRefresh(id, error);
      }
    }
  }
}

/** The importer checks its paged traversal plan against the current rows.
 * A live child write can beat the boot import of a preexisting parent. In
 * that case materialize the source chain, still inside the same savepoint.
 * A live write of a Compare or workflow run also refreshes its thread
 * children, and a thread Run's changed header the Runs its branch called. */
export function projectRunHeader(id: string, plan?: ImportPlan): ProjectionOutcome {
  if (plan) return projectOne(id, plan).outcome;
  const changedThreads: string[] = [];
  const project = (runId: string) => {
    const result = projectOne(runId);
    if (result.outcome === 'written' && result.source && result.source.kind !== 'run') changedThreads.push(runId);
    return result;
  };
  let projected = project(id);
  if (projected.outcome === 'missingParents') {
    const path = [id];
    const seen = new Set(path);
    for (;;) {
      const refs = sourcesOf(path[path.length - 1]);
      if (refs.length !== 1) return 'missingParents';
      const parent = refs[0].parentId;
      if (parent === null) break;
      if (seen.has(parent)) return 'cycles';
      seen.add(parent);
      path.push(parent);
    }
    for (let i = path.length - 1; i > 0; i--) {
      const result = project(path[i]).outcome;
      if (result !== 'written' && result !== 'unchanged') return result;
    }
    projected = project(id);
  }
  if (!projected.source || (projected.outcome !== 'written' && projected.outcome !== 'unchanged')) return projected.outcome;
  refreshCalledRuns([...changedThreads, ...refreshThreadChildren(projected.source)]);
  return projected.outcome;
}
