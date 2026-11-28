/**
 * What the script runner (service.ts) hands its effects to. The runner owns
 * the log, replay, budget and card; an executor only does the one thing:
 *
 *  - WorkflowAgentExecutor: agent() as an Agent Run (executors/runExecutor.ts, lane P3);
 *  - WorkflowThreadExecutor: thread(role).say() as a turn in the role's branch thread (executors/threadExecutor.ts, P3);
 *  - WorkflowWaitExecutor: waitFor('cr' | 'pipeline' | 'time', …) (waits/scheduler.ts, P5);
 *  - WorkflowApplyHook: the end of a run, which applies the writing steps' worktrees together (A7, P9);
 *  - WorkflowTemplateSource: workflow(name), a saved template read as a step (library.ts, P6).
 *
 * gate() and the runner's own timers are the runner's (gates.ts). A missing
 * executor fails its step with a sentence that says so; the run goes on
 * with null, as for any failed step.
 */
import type { WorkflowChangesDto, WorkflowScriptSource, WorkflowUsage, WorkflowWatchDto } from 'michi-shared';
import type { ResolvedRole } from './roles';

/** The run an effect belongs to. */
export interface WorkflowRunRef {
  /** multi_model_runs.id, the workflow run id ("wfr_…"). */
  runId: string;
  ownerUserId: string;
  workspaceId: string;
  /** The chat that started the run: its runtime is the default role's, and its checkout the steps'. */
  callerNodeId: string;
  /** The hub's native id ("wfs_…"): approvals a step hosts on the run's card go there. */
  nativeId?: string;
  /** The caller's turn and message that proposed the run: what its Agent Runs and branches are anchored to. */
  callerTurnId?: string | null;
  callerMessageId?: string | null;
}

/** What an executor reports while its step runs: what the card shows and the budget counts. */
export interface WorkflowEffectProgress {
  /** The Agent Run it started (U2 Open run; the effect row's agent_run_id). */
  agentRunId?: string;
  /** The branch thread and turn it runs in (U2 Open branch). */
  threadNodeId?: string;
  turnId?: string;
  /** Usage so far: tokens count against the run's limit while the step runs. */
  usage?: WorkflowUsage;
  currentTool?: string;
  statusMessage?: string;
  /** A waitFor's polling (U5). */
  watch?: WorkflowWatchDto;
  /** A waitFor whose checks are paused while Authentication is expired (U5): the node's line and, while nothing else runs, the run's. */
  paused?: { node: string; run: string };
  /** The step waits on the user (a tool approval of its own). */
  needsInput?: boolean;
}

/** Where a step logged before a restart, for an executor to take it up again instead of starting it twice. */
export interface WorkflowEffectAttachment {
  agentRunId: string | null;
  threadNodeId: string | null;
  turnId: string | null;
  startedAt: number | null;
}

export interface WorkflowEffectContext {
  run: WorkflowRunRef;
  /** The effect key: kind|role|hash|occurrence. Agent Runs keep it as workflow_effect_key. */
  key: string;
  /** The card node it is (WorkflowNodeDto.id). */
  nodeId: string;
  /** The meta.agents name ('' for agent() without one: the chat's own model, read-only, an Agent Run). */
  roleName: string;
  role: ResolvedRole;
  /** Its phase title and label, for names and prompts. */
  phase: string | null;
  label: string | null;
  /** Aborted when the run stops or the script cancels the step (parallel's join any or waitMin). */
  signal: AbortSignal;
  progress(update: WorkflowEffectProgress): void;
  /** Set after a restart: the step was started before, take it up again. */
  attach: WorkflowEffectAttachment | null;
}

/** How a step ended. A failed or skipped step hands the script null; value is what agent() or say() returns. */
export type WorkflowEffectOutcome =
  | { status: 'completed'; value: unknown; usage?: WorkflowUsage }
  | { status: 'failed' | 'skipped' | 'cancelled'; error: string; usage?: WorkflowUsage };

/** agent(prompt, { role, schema, isolation, timeoutMin }). */
export interface WorkflowAgentRequest {
  prompt: string;
  /** With a schema, value is the validated object (submit_result); without, the final text. */
  schema: unknown | null;
  isolation: 'worktree' | 'none' | null;
  timeoutMin: number | null;
}

export interface WorkflowAgentExecutor {
  run(ctx: WorkflowEffectContext, request: WorkflowAgentRequest): Promise<WorkflowEffectOutcome>;
}

/** thread(role).say(prompt, { schema, timeoutMin }): one turn in the role's branch thread, the same thread every say. */
export interface WorkflowThreadRequest {
  prompt: string;
  schema: unknown | null;
  timeoutMin: number | null;
}

export interface WorkflowThreadExecutor {
  say(ctx: WorkflowEffectContext, request: WorkflowThreadRequest): Promise<WorkflowEffectOutcome>;
}

/** waitFor(source, query, { timeoutMin }): resolves with the event, or completes with null once it gives up. */
export interface WorkflowWaitRequest {
  source: 'cr' | 'pipeline' | 'time';
  query: unknown;
  timeoutMin: number | null;
}

/** What Check now did: checked; nothing of this run waits under that key here; or another Michi process does the checking. */
export type WorkflowWaitCheckNow = 'checked' | 'not_waiting' | 'not_owner';

/** A watch node's controls (U5), sent to /workflow-runs/:id/actions with the node's id. */
export const WORKFLOW_WAIT_ACTIONS = ['check_wait', 'stop_wait'] as const;
export type WorkflowWaitAction = typeof WORKFLOW_WAIT_ACTIONS[number];

export function isWorkflowWaitAction(value: unknown): value is WorkflowWaitAction {
  return (WORKFLOW_WAIT_ACTIONS as readonly unknown[]).includes(value);
}

export interface WorkflowWaitExecutor {
  wait(ctx: Omit<WorkflowEffectContext, 'role' | 'roleName'>, request: WorkflowWaitRequest): Promise<WorkflowEffectOutcome>;
  /** The watch node's Check now (U5): checks the wait at once; one paused for Authentication checks Authentication again first. */
  checkNow?(run: WorkflowRunRef, key: string): Promise<WorkflowWaitCheckNow>;
  /** The watch node's Stop waiting (U5): the step ends skipped and waitFor() returns null. False when it does not wait here. */
  stop?(run: WorkflowRunRef, key: string): boolean;
}

/** A writing step's Agent Run, in the order its effect was asked. */
export interface WorkflowWritingRun {
  agentRunId: string;
  nodeId: string;
  key: string;
}

/**
 * Called once when a run ends (completed, failed or stopped): apply or list
 * what its writing steps changed in their worktrees. The result is the
 * card's Changes (U12); null when no step wrote in a worktree.
 */
export type WorkflowApplyHook = (run: WorkflowRunRef & { status: 'completed' | 'failed' | 'cancelled'; writingRuns: WorkflowWritingRun[] }) =>
  Promise<WorkflowChangesDto | null>;

/**
 * A saved template workflow(name) runs: its source, which the runner checks
 * as it checks any script, and the sha256 of its file, held against the
 * version a run that started without its plan card was decided on.
 */
export interface WorkflowTemplateSource {
  read(run: WorkflowRunRef, name: string): Promise<{ source: string; librarySource?: WorkflowScriptSource; sha256?: string } | null>;
}

export interface WorkflowExecutors {
  agent?: WorkflowAgentExecutor;
  thread?: WorkflowThreadExecutor;
  wait?: WorkflowWaitExecutor;
  apply?: WorkflowApplyHook;
  /** The card's Discard after the end (U12): drops the writing steps' worktrees; the result is the card's Changes. */
  discard?: WorkflowApplyHook;
  templates?: WorkflowTemplateSource;
}
