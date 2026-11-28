/**
 * `propose_workflow` (Settings › Experimental › Workflows): a chat agent
 * proposes a workflow script; Michi checks it (services/workflows/scriptMeta.ts)
 * and shows a plan card in the chat, which the user starts. A script with
 * problems is answered with each one's path and fix, and nothing is created.
 * `run_workflow` runs a saved template by name (and `/name` has the agent
 * call it): a trusted recipe starts at once, any other shows its plan card
 * (design §9, services/workflows/directRun.ts).
 *
 * This module imports no database and no service: the script workflow
 * service reaches it through WorkflowScriptToolPort, configured once at boot
 * (server.ts), as multiModelTool.ts does for multi-model plans.
 */
import type { WorkflowScriptProblem, WorkflowScriptProposalV1, WorkflowScriptStartedV1 } from 'michi-shared';

export const PROPOSE_WORKFLOW_TOOL = 'propose_workflow';
export const RUN_WORKFLOW_TOOL = 'run_workflow';

export interface WorkflowScriptToolCaller {
  ownerUserId: string;
  workspaceId: string | null;
  nodeId: string | null;
  turnId: string | null;
  isAgentRun: boolean;
}

/** A refusal the agent reads: what is wrong, and for a script, each problem's path and fix. */
export interface WorkflowScriptToolError {
  code: string;
  message: string;
  problems?: WorkflowScriptProblem[];
}

export interface WorkflowScriptToolPort {
  propose(caller: WorkflowScriptToolCaller, args: unknown): Promise<WorkflowScriptProposalV1>;
  /** run_workflow: the saved template `args.name` of the chat's library, started when trusted, else on its plan card. */
  run(caller: WorkflowScriptToolCaller, args: unknown): Promise<WorkflowScriptProposalV1 | WorkflowScriptStartedV1>;
  /** The refusal an error is, or null for a backend fault. */
  refusal(error: unknown): WorkflowScriptToolError | null;
}

interface MichiToolResult {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

let configuredPort: WorkflowScriptToolPort | null = null;

/** Wired once at boot (server.ts). Tests pass a port explicitly instead. */
export function configureWorkflowScriptTools(port: WorkflowScriptToolPort | null): void {
  configuredPort = port;
}

/** The port boot wired, null before: propose_multi_model_plan proposes Compare through it too (multiModelTool.ts). */
export function configuredWorkflowScriptTools(): WorkflowScriptToolPort | null {
  return configuredPort;
}

function text(value: unknown, isError = false): MichiToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }], ...(isError ? { isError: true } : {}) };
}

async function answer(port: WorkflowScriptToolPort | null, call: (port: WorkflowScriptToolPort) => Promise<WorkflowScriptProposalV1 | WorkflowScriptStartedV1>): Promise<MichiToolResult> {
  if (!port) return text({ status: 'error', code: 'unavailable', message: 'Workflows are not available in this Michi backend.' }, true);
  try {
    return text(await call(port));
  } catch (error) {
    const refusal = port.refusal(error);
    if (!refusal) throw error;
    return text({ status: 'error', ...refusal }, true);
  }
}

/** Handler of propose_workflow: creates (or revises) the proposed run and returns at once; the user starts it. */
export function proposeWorkflowTool(
  caller: WorkflowScriptToolCaller,
  args: unknown,
  port: WorkflowScriptToolPort | null = configuredPort,
): Promise<MichiToolResult> {
  return answer(port, (configured) => configured.propose(caller, args));
}

/** Handler of run_workflow: a saved template by name, started at once when trusted, else on its plan card. */
export function runWorkflowTool(
  caller: WorkflowScriptToolCaller,
  args: unknown,
  port: WorkflowScriptToolPort | null = configuredPort,
): Promise<MichiToolResult> {
  return answer(port, (configured) => configured.run(caller, args));
}
