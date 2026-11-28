/**
 * Workflow plans (plan v2) were retired with the script workflows
 * (workflowScript.ts): nothing proposes or runs one any more. What stays is
 * the plan's shape, which a saved workflow preset holds (multiModelPreset.ts)
 * until the backend converts it into a workflow template
 * (services/workflows/presetConversion.ts), and the token counts a
 * multi-model run's live activity reports.
 */
import type { MultiModelContext } from './multiModel';

export type GraphAccess = 'read-only' | 'write';

export interface GraphTokens {
  total?: number;
  input?: number;
  output?: number;
  credits?: number;
}

export const GRAPH_LIMITS = {
  lanes: 6,
  title: 120,
  label: 80,
  presetArgs: 8,
  presetHint: 120,
  presetWhenToUse: 400,
} as const;

const LANE_KEY = /^[a-z][a-z0-9-]{0,15}$/;

/** Lowercase letters, digits and '-', starting with a letter, at most 16 characters; not 'lane' or 'lane-…'. */
export function isGraphLaneKey(value: unknown): value is string {
  return typeof value === 'string' && LANE_KEY.test(value) && value !== 'lane' && !value.startsWith('lane-');
}

// ---- Plan ---------------------------------------------------------------

export interface PlanV2Lane {
  key: string;
  label: string;
  runtime: string;
  provider?: string;
  model?: string;
  effort?: string;
  context: MultiModelContext;
  access: GraphAccess;
}

export interface PlanV2Input {
  step: string;
  select: 'final';
}

export interface PlanV2Step {
  id: string;
  lane: string;
  label?: string;
  prompt: string;
  inputs: PlanV2Input[];
  /** Inputs that must complete; once they have, the rest get quorumWaitMin to finish. */
  minInputs: number;
  quorumWaitMin: number;
  /** Minutes of active time (not waiting on the user, not paused) before the step is stopped. */
  timeoutMin: number;
}

export type PlanV2Finish = { kind: 'synthesize'; from?: string[] } | { kind: 'deliver'; step: string };

export interface PlanV2 {
  version: 2;
  title: string;
  /** What the user asked for. */
  task: string;
  lanes: PlanV2Lane[];
  steps: PlanV2Step[];
  finish: PlanV2Finish;
  limits: { budgetTokens?: number };
  presetRef?: { name: string; revision: number };
  /** 1, and one more for each revision the agent proposes in place. */
  planRevision: number;
}
