import {
  MULTI_MODEL_LIMITS,
  MULTI_MODEL_STEP_IN_FLIGHT,
  clampText,
  isChatPermissionMode,
  multiModelLeafId,
  oneLine,
  type ChatPermissionMode,
  type MultiModelContext,
  type MultiModelPhase,
  type MultiModelRunView,
  type MultiModelStepStatus,
  type MultiModelStepView,
  type MultiModelSynthesisStatus,
  type MultiModelThreadView,
  type WorkflowNodeDto,
  type WorkflowRunDtoV1,
  type WorkflowScriptPlanViewV1,
  type WorkflowScriptRoleViewV1,
} from 'michi-shared';

/**
 * A Compare that runs on the script workflow engine (the built-in compare.js;
 * its plan says `card: 'compare'`) as the multi-model card draws it: roles
 * t1..t5 are the branches and `synth` the synthesis, one say() step each, no
 * review rounds. compareRunModel makes the run into the MultiModelRunView the
 * card renders, with the synthesis as a row of its own (it runs on a model the
 * plan names, not in the caller chat). Pure: no React, no requests.
 */

const BRANCH_KEY = /^t[1-5]$/;
const SYNTHESIS_KEY = 'synth';

/** `scriptPlan.card`, read narrowly until the shared plan view carries it. */
function scriptPlanCard(run: Pick<WorkflowRunDtoV1, 'scriptPlan'>): unknown {
  return (run.scriptPlan as { card?: unknown } | undefined)?.card;
}

/** A projected step's effect key (what the step retry names), read narrowly until the shared node carries it. */
function nodeEffectKey(node: WorkflowNodeDto): string | undefined {
  const key = (node as { effectKey?: unknown }).effectKey;
  return typeof key === 'string' && key.length > 0 ? key : undefined;
}

/**
 * A branch role's context (`scriptPlan.roles[i].context`), read narrowly
 * until the shared role view carries it: compare.js starts a branch fresh
 * unless the plan says fork.
 */
function roleContext(role: WorkflowScriptRoleViewV1): MultiModelContext {
  return (role as { context?: unknown }).context === 'fork' ? 'fork' : 'fresh';
}

/** The permission a Compare's branches run under. */
interface ComparePermission {
  mode: ChatPermissionMode;
  approveForMe?: true;
}

/** `scriptPlan.permission`, read narrowly until the shared plan view carries it; null when the plan does not say. */
function planPermission(plan: WorkflowScriptPlanViewV1): ComparePermission | null {
  const raw = (plan as { permission?: unknown }).permission;
  if (!raw || typeof raw !== 'object') return null;
  const { mode, approveForMe } = raw as { mode?: unknown; approveForMe?: unknown };
  if (!isChatPermissionMode(mode)) return null;
  return approveForMe === true ? { mode, approveForMe: true } : { mode };
}

/** A Compare on the workflow engine: its card is the compare skin, never a generic workflow card. */
export function isCompareScriptRun(run: Pick<WorkflowRunDtoV1, 'runtime' | 'scriptPlan'>): boolean {
  return run.runtime === 'michi' && scriptPlanCard(run) === 'compare';
}

/** The say() step of a role: its latest agent node (a retried step keeps its node). */
export function roleNode(run: Pick<WorkflowRunDtoV1, 'nodes'>, key: string): WorkflowNodeDto | undefined {
  for (let index = run.nodes.length - 1; index >= 0; index -= 1) {
    const node = run.nodes[index];
    if (node.kind === 'agent' && node.agentName === key) return node;
  }
  return undefined;
}

/** The effect key of a role's step, while that step failed: what its Retry sends. */
export function compareRetryKey(run: Pick<WorkflowRunDtoV1, 'nodes'>, key: string): string | undefined {
  const node = roleNode(run, key);
  return node?.status === 'failed' ? nodeEffectKey(node) : undefined;
}

/** A step still to answer: queued, running, or paused on the user. */
const NODE_IN_FLIGHT: ReadonlySet<WorkflowNodeDto['status']> = new Set(['queued', 'running', 'paused']);

/** The effect key of a branch's step, while that step is queued, running or waiting: what its Stop sends. */
export function compareStopKey(run: Pick<WorkflowRunDtoV1, 'nodes'>, key: string): string | undefined {
  if (!BRANCH_KEY.test(key)) return undefined;
  const node = roleNode(run, key);
  return node && NODE_IN_FLIGHT.has(node.status) ? nodeEffectKey(node) : undefined;
}

/** A branch row that answered, failed or was stopped: Replace model runs it again on another model. */
const REPLACEABLE: ReadonlySet<MultiModelStepStatus> = new Set(['completed', 'failed', 'stopped', 'cancelled', 'interrupted']);

function phaseOf(run: WorkflowRunDtoV1): MultiModelPhase {
  const plan = run.scriptPlan;
  if (plan?.phase === 'proposed') return 'proposed';
  if (plan?.phase === 'cancelled') return 'cancelled';
  switch (run.status) {
    case 'running':
    case 'paused': return 'running';
    case 'completed': return 'completed';
    case 'failed': return 'failed';
    case 'cancelled': return run.interrupted ? 'interrupted' : 'cancelled';
  }
}

/** A step's status as a row says it; `waiting` when it asks the user something. No node yet: queued (a branch) or pending (the synthesis) while the run is open. */
function stepStatus(node: WorkflowNodeDto | undefined, phase: MultiModelPhase, waiting: boolean, synthesis: boolean): MultiModelStepStatus {
  if (!node) {
    if (phase === 'running') return synthesis ? 'pending' : 'queued';
    return phase === 'cancelled' && !synthesis ? 'cancelled' : phase === 'interrupted' && !synthesis ? 'interrupted' : 'skipped';
  }
  switch (node.status) {
    case 'queued': return 'queued';
    case 'running': return waiting || node.needsInput ? 'waiting' : 'running';
    case 'paused': return 'waiting';
    case 'completed': return 'completed';
    case 'failed': return 'failed';
    // A branch the user stopped while the run went on: Stopped, as a multi-model row's Stop leaves it.
    case 'cancelled': return phase === 'interrupted' ? 'interrupted' : phase === 'cancelled' ? 'cancelled' : 'stopped';
    case 'skipped': return 'skipped';
  }
}

function synthesisStatus(status: MultiModelStepStatus | undefined): MultiModelSynthesisStatus {
  switch (status) {
    case undefined:
    case 'pending': return 'pending';
    case 'waiting': return 'running';
    case 'stopped': return 'cancelled';
    default: return status;
  }
}

function stepOf(node: WorkflowNodeDto | undefined, status: MultiModelStepStatus, synthesis: boolean): MultiModelStepView {
  const step: MultiModelStepView = { kind: 'answer', round: 0, status };
  if (!node) return step;
  if (node.attempt !== undefined) step.attempt = node.attempt;
  if (node.startedAt !== undefined) step.startedAt = node.startedAt;
  if (node.endedAt !== undefined) step.endedAt = node.endedAt;
  // The synthesis reaches the caller chat as its own turn: its row does not repeat it.
  if (!synthesis && status === 'completed' && node.result) {
    step.summary = oneLine(node.result, MULTI_MODEL_LIMITS.summary);
    // As much of the answer as the run carries: what its seat opens to.
    step.excerpt = node.result;
  }
  const error = clampText(node.error, MULTI_MODEL_LIMITS.error);
  if (error) step.error = error;
  const now = MULTI_MODEL_STEP_IN_FLIGHT.has(status) ? clampText(node.statusMessage ?? node.currentTool, MULTI_MODEL_LIMITS.now) : undefined;
  if (now) step.now = now;
  return step;
}

export interface CompareRunModel {
  /** The run as the multi-model card reads it: the view, and each row's approval on its row (multiModelLeafId). */
  run: WorkflowRunDtoV1;
  /** The synthesis role as a row: its model, then (from Start) its one step. Null when the plan names none. */
  synthesis: MultiModelThreadView | null;
  /** What the synthesis says, once written: the chat's card shows it, the drawer's row does not. */
  synthesisText?: string;
  /** Rows whose step failed and can run again (branches and the synthesis). */
  retryable: ReadonlySet<string>;
  /** Branch rows whose step is queued, running or waiting, with the effect key Stop sends. */
  stoppable: ReadonlySet<string>;
  /** Branch rows whose step answered, failed or was stopped: Replace model applies (after Start). */
  replaceable: ReadonlySet<string>;
  /** Models that cannot run now: Start waits until another is picked. */
  unavailable: string[];
  /** The plan revision the card shows: Start and every plan edit send it. */
  planRevision: number;
  /** The plan says the permission its branches run under (the view's permissionMode then is it). */
  permission: boolean;
}

/** The multi-model card's model of a Compare on the workflow engine; null for any other run. */
export function compareRunModel(run: WorkflowRunDtoV1): CompareRunModel | null {
  const plan = run.scriptPlan;
  if (!plan || !isCompareScriptRun(run)) return null;
  const phase = phaseOf(run);
  const started = plan.phase === 'started';
  const approvals = run.approvals ?? [];
  const permission = planPermission(plan);
  const leafOf = new Map<string, string>();
  const retryable = new Set<string>();
  const stoppable = new Set<string>();
  const replaceable = new Set<string>();
  const row = (role: WorkflowScriptRoleViewV1, synthesis: boolean): MultiModelThreadView => {
    const node = started ? roleNode(run, role.key) : undefined;
    if (node) leafOf.set(node.id, multiModelLeafId(role.key, 0));
    const waiting = !!node && approvals.some((approval) => approval.nodeId === node.id);
    const status = stepStatus(node, phase, waiting, synthesis);
    if (node?.status === 'failed' && nodeEffectKey(node)) retryable.add(role.key);
    // Stop and Replace model are a branch's: the synthesis stops with the run.
    if (!synthesis && node && NODE_IN_FLIGHT.has(node.status) && nodeEffectKey(node)) stoppable.add(role.key);
    if (!synthesis && started && REPLACEABLE.has(status)) replaceable.add(role.key);
    return {
      key: role.key,
      runtimeId: role.runtimeId,
      providerId: role.providerId,
      modelId: role.modelId,
      reasoning: null,
      runtimeLabel: role.runtimeLabel,
      modelLabel: role.modelLabel,
      // The synthesis reads only the question, the brief and the answers.
      context: synthesis ? 'fresh' : roleContext(role),
      promptPreview: node?.prompt ?? '',
      childNodeId: node?.open && 'thread' in node.open ? node.open.thread : null,
      steps: started ? [stepOf(node, status, synthesis)] : [],
    };
  };
  const threads = plan.roles.filter((role) => BRANCH_KEY.test(role.key)).map((role) => row(role, false));
  const synthRole = plan.roles.find((role) => role.key === SYNTHESIS_KEY);
  const synthesis = synthRole ? row(synthRole, true) : null;
  const synthesisStep = synthesis?.steps[0];
  const synthesisResult = synthesisStep ? roleNode(run, SYNTHESIS_KEY)?.result : undefined;
  const view: MultiModelRunView = {
    version: 1,
    phase,
    title: run.name,
    askPreview: '',
    callerNodeId: run.nodeId ?? '',
    callerMessageId: null,
    // The synthesis is written by its own role, not the caller chat.
    callerRuntimeId: synthRole?.runtimeId ?? '',
    callerRuntimeLabel: synthRole?.runtimeLabel ?? '',
    callerModelLabel: synthRole?.modelLabel ?? '',
    permissionMode: permission?.mode ?? 'ask',
    ...(permission?.approveForMe ? { approveForMe: true as const } : {}),
    reviewRounds: 0,
    threads,
    synthesis: {
      status: synthesisStatus(synthesisStep?.status),
      ...(synthesisStep?.startedAt !== undefined ? { startedAt: synthesisStep.startedAt } : {}),
      ...(synthesisStep?.endedAt !== undefined ? { endedAt: synthesisStep.endedAt } : {}),
      ...(synthesisStep?.error ? { error: synthesisStep.error } : {}),
    },
    ...(run.usage?.totalTokens !== undefined ? { totalTokens: run.usage.totalTokens } : {}),
    ...(started ? { startedAt: run.startedAt } : {}),
  };
  const mapped = approvals.map((approval) => {
    const leaf = approval.nodeId ? leafOf.get(approval.nodeId) : undefined;
    return leaf ? { ...approval, nodeId: leaf } : approval;
  });
  return {
    run: { ...run, multiModel: view, ...(run.approvals ? { approvals: mapped } : {}) },
    synthesis,
    ...(synthesisStep?.status === 'completed' && synthesisResult ? { synthesisText: synthesisResult } : {}),
    retryable,
    stoppable,
    replaceable,
    unavailable: plan.roles.filter((role) => role.unavailable && (BRANCH_KEY.test(role.key) || role.key === SYNTHESIS_KEY)).map((role) => role.modelLabel),
    planRevision: plan.planRevision,
    permission: permission !== null,
  };
}
