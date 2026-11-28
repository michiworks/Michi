/**
 * `list_ready_models` and `propose_multi_model_plan`: a chat agent lists the
 * runtimes and models ready right now, then proposes asking several of them
 * the user's question in parallel branches. Proposing only shows a plan card
 * in the caller; the user edits its models and presses Start, and the
 * backend runs the plan without the agent (services/multiModel/).
 *
 * This module imports no ChatHub and no database. The orchestrator reaches
 * it through MultiModelToolPort, configured once at boot (server.ts), the
 * way configureThreadMessaging works. MultiModelError lives here so the
 * handlers recognize it without importing the orchestrator, which
 * re-exports it.
 *
 * By default propose_multi_model_plan proposes the built-in compare.js
 * workflow (services/workflows/builtin/compare.ts; MICHI_COMPARE_ON_WORKFLOW=0
 * keeps the multi-model run) through the script workflow tools' port: the same picks, checked against
 * list_ready_models, answer once each, and a model that did not answer
 * writes the synthesis. reviewRounds is ignored.
 */
import {
  MULTI_MODEL_LIMITS,
  type MultiModelContext,
  type MultiModelModelPick,
  type MultiModelProposalResult,
  type ReadyModelsDto,
  type WorkflowScriptProblem,
} from 'michi-shared';
import { LOCAL_AGENT_OWNER_ID } from '../services/agentOwner';
import { listedPickEntries, readyListText, resolveReadyPick, type ReadyPickEntry } from '../services/multiModel/readyModels';
import type { MultiModelModelChoice } from '../services/multiModel/types';
import { compareOnWorkflow, compareSynthesisCandidates, type CompareModel } from '../services/workflows/builtin/compare';
import { configuredWorkflowScriptTools, type WorkflowScriptToolCaller, type WorkflowScriptToolPort } from './workflowScriptTool';

export interface MultiModelToolCaller {
  ownerUserId: string | null;
  workspaceId: string | null;
  nodeId: string | null;
  runtimeSessionId: string | null;
  turn: { turnId: string; assistantId: string } | null;
  isAgentRun: boolean;
  assistant: boolean;
  maintenance: boolean;
}

export type MultiModelErrorCode =
  | 'not_found' | 'not_proposed' | 'not_running' | 'already_running' | 'thread_busy' | 'thread_not_retryable'
  | 'limit' | 'duplicate_model' | 'model_unavailable' | 'caller_unavailable' | 'refused' | 'invalid';

/** Defined here (not in the orchestrator) so this module needs only shared types; orchestrator.ts re-exports it. */
export class MultiModelError extends Error {
  constructor(readonly code: MultiModelErrorCode, message: string, readonly status: 400 | 404 | 409) {
    super(message);
  }
}

export interface MultiModelToolPort {
  propose(caller: MultiModelToolCaller, args: unknown, opts?: { signal?: AbortSignal }): Promise<MultiModelProposalResult>;
  listReadyModels(caller: MultiModelToolCaller): Promise<ReadyModelsDto>;
}

export const PROPOSE_MULTI_MODEL_PLAN_TOOL = 'propose_multi_model_plan';
export const LIST_READY_MODELS_TOOL = 'list_ready_models';

/** The shape threadMessageTool returns: MCP text content, isError on failure. */
interface MichiToolResult {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

let configuredPort: MultiModelToolPort | null = null;

/** Wired once at boot (server.ts). Tests pass a port explicitly instead. */
export function configureMultiModelTools(port: MultiModelToolPort | null): void {
  configuredPort = port;
}

const UNAVAILABLE_RESULT = {
  status: 'error',
  code: 'unavailable',
  message: 'Multi-model plans are not available in this Michi backend.',
} as const;

const CANCELLED_RESULT = {
  status: 'error',
  code: 'cancelled',
  message: 'The call was cancelled before the plan was proposed; nothing was created.',
} as const;

function errorResult(value: { status: 'error'; code: string; message: string }): MichiToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }], isError: true };
}

function jsonResult(value: MultiModelProposalResult | CompareWorkflowProposalResult | ReadyModelsDto): MichiToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] };
}

/** The abort of this call's own signal, as opposed to a backend fault that happened while it was aborted. */
function isAbortOf(error: unknown, signal?: AbortSignal): boolean {
  if (!signal?.aborted) return false;
  return error === signal.reason || (error as { name?: unknown } | null)?.name === 'AbortError';
}

/** A MultiModelError is the agent's to read; anything else is a backend fault for the generic error path. */
function toolError(error: unknown, signal?: AbortSignal): MichiToolResult {
  if (error instanceof MultiModelError) return errorResult({ status: 'error', code: error.code, message: error.message });
  if (isAbortOf(error, signal)) return errorResult(CANCELLED_RESULT);
  throw error;
}

/** Handler of propose_multi_model_plan: creates the proposed run and returns at once; the user starts it. */
export async function proposeMultiModelPlanTool(
  caller: MultiModelToolCaller,
  args: unknown,
  opts: { signal?: AbortSignal } = {},
  port: MultiModelToolPort | null = configuredPort,
  workflows: WorkflowScriptToolPort | null = configuredWorkflowScriptTools(),
): Promise<MichiToolResult> {
  if (!port) return errorResult(UNAVAILABLE_RESULT);
  if (opts.signal?.aborted) return errorResult(CANCELLED_RESULT);
  try {
    if (compareOnWorkflow()) return jsonResult(await proposeCompareWorkflow(caller, args, port, workflows, opts.signal));
    return jsonResult(await port.propose(caller, args, { signal: opts.signal }));
  } catch (error) {
    return toolError(error, opts.signal);
  }
}

// ---- Compare on the script workflow engine (the default; MICHI_COMPARE_ON_WORKFLOW=0 opts out) ----

/** propose_multi_model_plan's result for a compare.js run; its card is the workflow's (shape 'script', as propose_workflow's). */
interface CompareWorkflowProposalResult {
  status: 'proposed';
  engine: 'workflow';
  shape: 'script';
  /** The workflow run id ("wfr_…"); inspect_pane takes it as workflowRunId. */
  runId: string;
  planRevision: number;
  threads: Array<{ key: string; label: string; context: MultiModelContext }>;
  next: string;
}

interface CompareBranch {
  key: string;
  choice: MultiModelModelChoice;
  context: MultiModelContext;
}

const COMPARE_NEXT_HINT = 'The plan card is shown to the user. End your turn now with one short sentence; do not repeat the plan. '
  + 'If the user presses Start, each model answers on its own and another model writes the synthesis, which comes to this chat as it is '
  + 'for the user to read: do not rewrite, summarize or repeat it.';

/** Who a problem of the synthesis role is about, in an error the agent reads. */
const SYNTHESIS = 'the synthesis';

function invalid(message: string): MultiModelError {
  return new MultiModelError('invalid', message, 400);
}

function labelOf(choice: Pick<MultiModelModelChoice, 'runtimeLabel' | 'modelLabel'>): string {
  return `${choice.runtimeLabel} · ${choice.modelLabel}`;
}

function sameModel(a: CompareModel, b: CompareModel): boolean {
  return a.runtimeId === b.runtimeId && a.providerId === b.providerId && a.modelId === b.modelId;
}

/**
 * propose_multi_model_plan's threads checked as the orchestrator checks
 * them (a ready runtime and model each, no model twice), against the ready
 * list, and the one question they all answer.
 */
function compareBranches(args: unknown, entries: readonly ReadyPickEntry[]): { question: string; branches: CompareBranch[] } {
  const raw = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : null;
  if (!raw) throw invalid('Arguments must be an object');
  if (!Array.isArray(raw.threads) || raw.threads.length < 1 || raw.threads.length > MULTI_MODEL_LIMITS.threads) {
    throw invalid(`threads must list 1-${MULTI_MODEL_LIMITS.threads} branches`);
  }
  const optionalString = (value: unknown, field: string): string | null => {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string' || value.length > 200) throw invalid(`${field} must be a string`);
    return value.trim() || null;
  };
  const branches: CompareBranch[] = [];
  let question = '';
  for (const [index, item] of raw.threads.entries()) {
    const field = `threads[${index}]`;
    const thread = item && typeof item === 'object' && !Array.isArray(item) ? item as Record<string, unknown> : null;
    if (!thread || typeof thread.runtime !== 'string' || !thread.runtime.trim()) throw invalid(`${field}.runtime must be a runtime id from list_ready_models`);
    const prompt = typeof thread.prompt === 'string' ? thread.prompt.trim() : '';
    if (!prompt || prompt.length > MULTI_MODEL_LIMITS.prompt) throw invalid(`${field}.prompt must be 1-${MULTI_MODEL_LIMITS.prompt} characters`);
    if (index === 0) question = prompt;
    else if (prompt !== question) {
      throw invalid(`${field}.prompt differs from threads[0].prompt: every model answers the same question, the one the synthesis reads. Give every thread the same prompt`);
    }
    const context = thread.context === undefined ? 'fresh' : thread.context;
    if (context !== 'fork' && context !== 'fresh') throw invalid(`${field}.context must be "fork" or "fresh"`);
    const pick: MultiModelModelPick = {
      runtimeId: thread.runtime.trim(),
      providerId: optionalString(thread.provider, `${field}.provider`),
      modelId: optionalString(thread.model, `${field}.model`),
      reasoning: optionalString(thread.reasoning, `${field}.reasoning`),
    };
    const choice = resolveReadyPick(entries, pick);
    if (branches.some((other) => sameModel(other.choice, choice))) {
      throw new MultiModelError('duplicate_model', `${field} repeats ${labelOf(choice)}; each branch needs a different model`, 409);
    }
    branches.push({ key: `t${index + 1}`, choice, context });
  }
  return { question, branches };
}

/** run_workflow's `agents` entry that puts a role on this model. */
function roleOverride(choice: MultiModelModelChoice): Record<string, string> {
  return {
    runtime: choice.runtimeId,
    ...(choice.providerId ? { provider: choice.providerId } : {}),
    ...(choice.modelId ? { model: choice.modelId } : {}),
    ...(choice.reasoning ? { effort: choice.reasoning } : {}),
  };
}

/** A synthesis candidate with its labels: as the ready list names it, else by its ids (the caller's own model may not be listed). */
function synthesisChoice(entries: readonly ReadyPickEntry[], model: CompareModel): MultiModelModelChoice {
  try {
    return resolveReadyPick(entries, model);
  } catch {
    return { ...model, reasoning: null, runtimeLabel: model.runtimeId, modelLabel: model.modelId ?? 'Default model' };
  }
}

/** The branch, or the synthesis, a problem of the compare.js run is about; null for neither. */
function problemOwner(problem: WorkflowScriptProblem, branches: readonly CompareBranch[]): string | null {
  const role = /^meta\.agents\.([A-Za-z0-9_-]+)/.exec(problem.path)?.[1];
  if (role === 'synth') return SYNTHESIS;
  const index = branches.findIndex((branch) => branch.key === role);
  return index < 0 ? null : `threads[${index}] (${labelOf(branches[index].choice)})`;
}

/**
 * propose_multi_model_plan by default (MICHI_COMPARE_ON_WORKFLOW unset or not 0): the built-in
 * compare.js proposed for the caller chat through run_workflow's path, so
 * its plan card and Start are a workflow's. The synthesis goes to the
 * first candidate (compareSynthesisCandidates) whose runtime can run it;
 * the user can change it on the card.
 */
async function proposeCompareWorkflow(caller: MultiModelToolCaller, args: unknown, port: MultiModelToolPort,
  workflows: WorkflowScriptToolPort | null, signal?: AbortSignal): Promise<CompareWorkflowProposalResult> {
  if (caller.isAgentRun || caller.assistant || caller.maintenance || !caller.nodeId) {
    throw new MultiModelError('refused', 'Multi-model plans can only be proposed from an ordinary chat', 409);
  }
  if (!workflows) throw new MultiModelError('refused', 'Compare on workflows is not available in this Michi backend', 409);
  const ready = await port.listReadyModels(caller);
  const entries = listedPickEntries(ready);
  const withReadyList = (error: MultiModelError) => {
    const list = readyListText(ready);
    return list ? new MultiModelError(error.code, `${error.message}. Ready: ${list}`, error.status) : error;
  };
  let plan: ReturnType<typeof compareBranches>;
  try {
    plan = compareBranches(args, entries);
  } catch (error) {
    throw error instanceof MultiModelError ? withReadyList(error) : error;
  }
  const workflowCaller: WorkflowScriptToolCaller = {
    ownerUserId: caller.ownerUserId ?? LOCAL_AGENT_OWNER_ID, workspaceId: caller.workspaceId, nodeId: caller.nodeId,
    turnId: caller.turn?.turnId ?? null, isAgentRun: caller.isAgentRun,
  };
  const candidates = compareSynthesisCandidates(ready, plan.branches.map(({ choice }) => choice));
  for (const [at, candidate] of candidates.entries()) {
    const synth = synthesisChoice(entries, candidate);
    const input = {
      name: 'compare',
      source: 'builtin',
      args: {
        question: plan.question,
        // No labels: the script names each role's model as the run resolves it, which a swap on the plan card changes.
        branches: plan.branches.map(({ key, context }) => ({ key, context })),
      },
      agents: {
        ...Object.fromEntries(plan.branches.map(({ key, choice }) => [key, roleOverride(choice)])),
        synth: roleOverride(synth),
      },
    };
    if (signal?.aborted) throw new MultiModelError('refused', 'The turn was stopped before the plan was shown', 409);
    try {
      const proposal = await workflows.run(workflowCaller, input);
      return {
        status: 'proposed', engine: 'workflow', shape: 'script', runId: proposal.runId,
        planRevision: proposal.status === 'proposed' ? proposal.planRevision : proposal.revision,
        threads: plan.branches.map(({ key, choice, context }) => ({ key, label: labelOf(choice), context })),
        next: COMPARE_NEXT_HINT,
      };
    } catch (error) {
      const refusal = workflows.refusal(error);
      if (!refusal) throw error;
      const owners = (refusal.problems ?? []).map((problem) => problemOwner(problem, plan.branches));
      // A synthesis model whose runtime cannot run here gives way to the next candidate.
      if (owners.length > 0 && owners.every((owner) => owner === SYNTHESIS) && at < candidates.length - 1) continue;
      const lines = (refusal.problems ?? []).map((problem, index) => `${owners[index] ?? problem.path}: ${problem.message}. ${problem.fix}`);
      const code = owners.some((owner) => owner !== null) ? 'model_unavailable' : refusal.code === 'invalid' || refusal.code === 'script_invalid' ? 'invalid' : 'refused';
      const failure = new MultiModelError(code, lines.length > 0 ? lines.join('\n') : refusal.message, code === 'invalid' ? 400 : 409);
      throw code === 'refused' ? failure : withReadyList(failure);
    }
  }
  throw withReadyList(new MultiModelError('model_unavailable', 'No ready model can write the synthesis', 409));
}

/** Handler of list_ready_models. Read-only. */
export async function listReadyModelsTool(
  caller: MultiModelToolCaller,
  port: Pick<MultiModelToolPort, 'listReadyModels'> | null = configuredPort,
): Promise<MichiToolResult> {
  if (!port) return errorResult(UNAVAILABLE_RESULT);
  try {
    return jsonResult(await port.listReadyModels(caller));
  } catch (error) {
    return toolError(error);
  }
}
