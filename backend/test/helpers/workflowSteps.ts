// A plan v2 step's running turn as the graph scheduler records it (design
// §3.2): its run (plan_json and state_json version 2, an open run is status
// 'running' with state.phase 'running' or 'paused'), the turn registered in
// multi_model_turns (role 'answer', thread_key = stepId), and chatHub's
// active turn row, whose message Michi sent (threadMessage, as a v1 step's).
// Written with plain SQL, as no scheduler writes them yet.
import { getDb } from '../../src/services/db';
import { activeTurnRow } from './checkinNodes';

export interface WorkflowStepOptions {
  access?: 'read-only' | 'write';
  autonomy?: 'ask' | 'trust' | 'yolo';
  status?: string;
  phase?: string;
  /** Raw plan_json / state_json in place of the ones built from the options above. */
  planJson?: string;
  stateJson?: string;
}

let runs = 0;

/** Starts a step turn on `nodeId` (a chat of `workspaceId`, which is also the run's caller); returns its turn id. */
export function startWorkflowStep(nodeId: string, workspaceId: string, options: WorkflowStepOptions = {}): string {
  const n = ++runs;
  const runId = `wfr_step_${n}`;
  const turnId = `mm-${n}-w-review-g0-check-a1`;
  const plan = {
    version: 2, title: 'Review', task: 'Review the change',
    lanes: [{ key: 'review', label: 'Reviewer', runtime: 'codex', context: 'fresh', access: options.access ?? 'read-only' }],
    steps: [{ id: 'check', lane: 'review', prompt: 'Review it', inputs: [], minInputs: 0, quorumWaitMin: 10, timeoutMin: 20 }],
    finish: { kind: 'synthesize' }, limits: {}, planRevision: 1,
  };
  const state = {
    version: 2, phase: options.phase ?? 'running',
    autonomy: { mode: options.autonomy ?? 'ask', approveForMe: false, confirmedAt: 1, restore: [] },
  };
  const db = getDb();
  db.prepare(`INSERT INTO multi_model_runs (id, native_id, owner_user_id, workspace_id, caller_node_id, status, plan_json, state_json, created_at, updated_at)
    VALUES (?, ?, 'local-user', ?, ?, ?, ?, ?, 1, 1)`)
    .run(runId, `mm_step_${n}`, workspaceId, nodeId, options.status ?? 'running', options.planJson ?? JSON.stringify(plan), options.stateJson ?? JSON.stringify(state));
  db.prepare(`INSERT INTO multi_model_turns (turn_id, run_id, node_id, thread_key, role, round, attempt, created_at)
    VALUES (?, ?, ?, 'check', 'answer', 0, 1, 1)`).run(turnId, runId, nodeId);
  db.prepare("UPDATE turns SET status = 'completed' WHERE node_id = ? AND status = 'active'").run(nodeId);
  activeTurnRow(nodeId, turnId, `self-${nodeId}-${turnId}`);
  db.prepare("INSERT INTO messages (id, node_id, role, content, seq, metadata) VALUES (?, ?, 'user', 'Review it', ?, ?)")
    .run(`m-${turnId}`, nodeId, n, JSON.stringify({ threadMessage: { fromNodeId: nodeId, fromTitle: 'Caller', hop: 1, plan: { runId, step: 'step' } } }));
  db.prepare('UPDATE turns SET user_message_id = ? WHERE turn_id = ?').run(`m-${turnId}`, turnId);
  return turnId;
}
