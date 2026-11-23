import {
  chatPermissionChoiceParts,
  formatBudgetTokens,
  type ChatPermissionChoice,
  type ErrorKind,
  type GraphAccess,
  type GraphStepStatus,
  type MultiModelGraphLaneView,
  type MultiModelGraphStepView,
  type MultiModelGraphView,
  type StepRecord,
  type WorkflowRunDtoV1,
} from 'michi-shared';
import { formatDuration, permissionText } from '../multiModelPresentation';

/**
 * Pure presentation of a workflow plan (MultiModelGraphView) for its cards
 * and the step drawer. What the backend's step ledger decides (waves, the
 * needs-you order, blockedBy, stalls, error kinds) is shown as it comes,
 * never worked out again here.
 */

/** The run's workflow plan view; undefined without one, and for a version this build cannot show (UnsupportedPlanCard's). */
export function graphViewOf(run: Pick<WorkflowRunDtoV1, 'multiModelGraph'>): MultiModelGraphView | undefined {
  const view = run.multiModelGraph;
  return view && !('unsupported' in view) ? view : undefined;
}

/** The statuses a step ends in. */
export const GRAPH_STEP_ENDED: ReadonlySet<GraphStepStatus> = new Set(['completed', 'failed', 'stopped', 'skipped', 'cancelled', 'interrupted']);

/**
 * The step's name as the backend's blockedBy texts say it: its label, else
 * its lane's label when it is the lane's only step, else its id.
 */
export function stepName(view: Pick<MultiModelGraphView, 'lanes' | 'steps'>, stepId: string): string {
  const step = view.steps.find((candidate) => candidate.id === stepId);
  if (!step) return stepId;
  if (step.label) return step.label;
  const lane = view.lanes.find((candidate) => candidate.key === step.lane);
  return lane && view.steps.filter((candidate) => candidate.lane === lane.key).length === 1 ? lane.label : step.id;
}

/** What runs a lane: "Codex · GPT-6.1 Sol · high". */
export function laneLabel(lane: Pick<MultiModelGraphLaneView, 'runtimeLabel' | 'modelLabel' | 'effort'>): string {
  return [lane.runtimeLabel, lane.modelLabel, lane.effort].filter(Boolean).join(' · ');
}

export interface AccessBadge {
  text: string;
  title: string;
  tone: 'ro' | 'rw';
}

const ACCESS_BADGE: Record<GraphAccess, AccessBadge> = {
  'read-only': { text: 'Read-only', title: "Reads the checkout and its inputs; can't edit files or send anything", tone: 'ro' },
  write: { text: 'Writes', title: "May edit files in this chat's checkout", tone: 'rw' },
};

export function accessBadge(access: GraphAccess): AccessBadge {
  return ACCESS_BADGE[access];
}

export type StepChipTone = 'done' | 'run' | 'need' | 'fail' | 'stop' | 'skip' | 'idle';

export interface StepChip {
  /** The status in words, for the chip's label: "Done", "Needs you", … */
  word: string;
  tone: StepChipTone;
  /** After the name: ✓ done, … running, ! needs you, ✕ failed, – skipped. */
  mark?: string;
}

const STATUS_WORD: Record<GraphStepStatus, string> = {
  pending: 'Waiting',
  queued: 'Queued',
  running: 'Running',
  waiting: 'Needs you',
  completed: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
  skipped: 'Skipped',
  cancelled: 'Cancelled',
  interrupted: 'Interrupted',
};

const STATUS_CHIP: Record<GraphStepStatus, Omit<StepChip, 'word'>> = {
  pending: { tone: 'idle' },
  queued: { tone: 'idle' },
  running: { tone: 'run', mark: '…' },
  waiting: { tone: 'need', mark: '!' },
  completed: { tone: 'done', mark: '✓' },
  failed: { tone: 'fail', mark: '✕' },
  stopped: { tone: 'stop' },
  skipped: { tone: 'skip', mark: '–' },
  cancelled: { tone: 'stop' },
  interrupted: { tone: 'stop' },
};

/** A status in words ("Done", "Failed"); a status this build does not know as written. */
export function stepStatusWord(status: string): string {
  return Object.hasOwn(STATUS_WORD, status) ? STATUS_WORD[status as GraphStepStatus] : status;
}

/** A step's chip in the lanes: its status, or Needs you while the backend ranks it among what needs the user. */
export function stepChip(step: Pick<MultiModelGraphStepView, 'status' | 'needsYouRank'>): StepChip {
  if (step.needsYouRank !== undefined && !GRAPH_STEP_ENDED.has(step.status)) return { word: 'Needs you', tone: 'need', mark: '!' };
  return { word: STATUS_WORD[step.status], ...STATUS_CHIP[step.status] };
}

const ERROR_KIND_LABEL: Record<ErrorKind, string> = {
  timeout: 'Timed out',
  rate_limit: 'Rate limited',
  auth: 'Sign-in needed',
  cancelled: 'Cancelled',
  skipped: 'Skipped',
  stopped: 'Stopped',
  crash: 'The agent process ended',
  runtime_error: 'Runtime error',
  interrupted: 'Interrupted',
  branch_gone: 'Branch deleted',
  upstream_missing: 'No input arrived',
};

/** Why a step ended without an answer, as the backend classified it (best effort). */
export function errorKindLabel(kind: ErrorKind): string {
  return ERROR_KIND_LABEL[kind];
}

/** A permission choice as the cards say it: "Ask", "Ask · Approve for me", "Trust", "YOLO". */
export function autonomyText(choice: ChatPermissionChoice): string {
  const { mode, approveForMe } = chatPermissionChoiceParts(choice);
  return permissionText({ permissionMode: mode, approveForMe: approveForMe || undefined });
}

/** How many of its inputs a step that waits on them has, as the backend counted them; undefined when it waits on something else. */
export function inputsProgress(record: Pick<StepRecord, 'blockedBy' | 'inputs'>): { done: number; of: number } | undefined {
  const held = record.blockedBy;
  if ((held?.kind !== 'inputs' && held?.kind !== 'quorum_wait') || held.completed === undefined) return undefined;
  return { done: held.completed, of: record.inputs.length };
}

/** The run is paused, or pausing: running turns finish, then it pauses. */
export function isPausing(view: Pick<MultiModelGraphView, 'phase' | 'pauseRequested'>): boolean {
  return view.phase === 'paused' || !!view.pauseRequested;
}

/** Why the run pauses, from the view: a pause holds the run, also where it holds no step but the finish. */
export function pauseText(view: Pick<MultiModelGraphView, 'pauseReason' | 'budget'>): string {
  const { limitTokens, usedTokens } = view.budget;
  return view.pauseReason === 'budget' && limitTokens !== null
    ? `The token budget is used up (${formatBudgetTokens(usedTokens)} of ${formatBudgetTokens(limitTokens)})`
    : 'The run is paused';
}

/** The steps in the backend's waves, lowest first, each in plan order. */
export function stepsByWave(view: Pick<MultiModelGraphView, 'steps'>): Array<{ wave: number; steps: MultiModelGraphStepView[] }> {
  const waves = new Map<number, MultiModelGraphStepView[]>();
  for (const step of view.steps) waves.set(step.wave, [...(waves.get(step.wave) ?? []), step]);
  return [...waves].sort(([a], [b]) => a - b).map(([wave, steps]) => ({ wave, steps }));
}

/** How long a step ran, or has run so far; undefined before it began. */
export function stepElapsed(step: { startedAt?: number; endedAt?: number }, now: number): string | undefined {
  return step.startedAt === undefined ? undefined : formatDuration(Math.max(0, (step.endedAt ?? now) - step.startedAt));
}
