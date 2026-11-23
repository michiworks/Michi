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
 */
import type {
  GraphAccess, MultiModelContext, MultiModelGraphProposalResult, MultiModelProposalResult, PlanV2Finish, PresetDraftProposalResult, ReadyModelsDto,
} from 'michi-shared';
import type {
  GraphRunInspection,
  GraphRunReader,
  GraphWaitRequest,
  GraphWaitResult,
  StepPartRead,
} from '../services/multiModel/graph/graphObservation';
import type { StepPart } from '../services/multiModel/graph/stepInspection';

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
  | 'limit' | 'duplicate_model' | 'model_unavailable' | 'caller_unavailable' | 'refused' | 'invalid'
  | 'plan_invalid' | 'lane_runtime_refused' | 'revision_mismatch' | 'too_many_attempts' | 'preset_not_found';

/** Defined here (not in the orchestrator) so this module needs only shared types; orchestrator.ts re-exports it. */
export class MultiModelError extends Error {
  /** A workflow plan's error names the field (`path`) and how to fix it. */
  constructor(readonly code: MultiModelErrorCode, message: string, readonly status: 400 | 404 | 409,
    readonly field?: { path: string; fix: string }) {
    super(message);
  }
}

/**
 * propose_multi_model_plan's result for a workflow plan (plan v2): what the
 * receipt parses (shared parseMultiModelProposalResult; `revision` is the
 * planRevision, and a proposal revised in place keeps its runId), and for
 * the agent the plan as Michi normalized it, compact and as prose.
 */
export interface GraphProposalToolResult extends MultiModelGraphProposalResult {
  lanes: Array<{ key: string; label: string; runtime: string; model?: string; access: GraphAccess; context: MultiModelContext }>;
  steps: Array<{ id: string; lane: string; inputs: string[]; wave: number }>;
  finish: PlanV2Finish;
  plan: string;
  next: string;
}

/** propose_multi_model_plan's result for a preset draft: what the receipt parses, and for the agent what saving replaces. */
export interface PresetDraftToolResult extends PresetDraftProposalResult {
  /** The preset of the draft's name that saving overwrites, at its version now. */
  overwrites?: { name: string; revision: number };
  next: string;
}

type ProposeResult = MultiModelProposalResult | GraphProposalToolResult | PresetDraftToolResult;

export interface MultiModelToolPort {
  propose(caller: MultiModelToolCaller, args: unknown, opts?: { signal?: AbortSignal }): Promise<ProposeResult>;
  listReadyModels(caller: MultiModelToolCaller): Promise<ReadyModelsDto>;
  // The pane tools' reads of a workflow plan's run (workflowRunId); see graph/graphObservation.ts.
  /** The run as its card shows it; with stepId, that step in full. */
  inspectRun(reader: GraphRunReader, runId: string, stepId?: string): GraphRunInspection;
  /** One page of a step's part, from `cursor` (a page's nextCursor). */
  readStepPart(reader: GraphRunReader, runId: string, stepId: string, part: StepPart, cursor?: string, limitBytes?: number): StepPartRead;
  /** Resolves once the run meets request.until, or after request.timeoutMs. */
  waitRun(reader: GraphRunReader, runId: string, request: GraphWaitRequest): Promise<GraphWaitResult>;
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

/** The port the pane tools read workflow plans' runs through; null when multi-model plans are not wired. */
export function multiModelToolPort(): MultiModelToolPort | null {
  return configuredPort;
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

function errorResult(value: { status: 'error'; code: string; message: string; path?: string; fix?: string }): MichiToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }], isError: true };
}

function jsonResult(value: ProposeResult | ReadyModelsDto): MichiToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] };
}

/** The abort of this call's own signal, as opposed to a backend fault that happened while it was aborted. */
function isAbortOf(error: unknown, signal?: AbortSignal): boolean {
  if (!signal?.aborted) return false;
  return error === signal.reason || (error as { name?: unknown } | null)?.name === 'AbortError';
}

/** A MultiModelError is the agent's to read; anything else is a backend fault for the generic error path. */
function toolError(error: unknown, signal?: AbortSignal): MichiToolResult {
  if (error instanceof MultiModelError) return errorResult({ status: 'error', code: error.code, message: error.message, ...error.field });
  if (isAbortOf(error, signal)) return errorResult(CANCELLED_RESULT);
  throw error;
}

/** Handler of propose_multi_model_plan: creates the proposed run and returns at once; the user starts it. */
export async function proposeMultiModelPlanTool(
  caller: MultiModelToolCaller,
  args: unknown,
  opts: { signal?: AbortSignal } = {},
  port: Pick<MultiModelToolPort, 'propose'> | null = configuredPort,
): Promise<MichiToolResult> {
  if (!port) return errorResult(UNAVAILABLE_RESULT);
  if (opts.signal?.aborted) return errorResult(CANCELLED_RESULT);
  try {
    return jsonResult(await port.propose(caller, args, { signal: opts.signal }));
  } catch (error) {
    return toolError(error, opts.signal);
  }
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
