/**
 * Internal plan and state of a multi-model run (multi_model_runs.plan_json /
 * state_json). The UI never reads these; it reads the MultiModelRunView the
 * orchestrator derives from them (shared/src/multiModel.ts).
 *
 * Turn ids are deterministic per node: `mm-<uuid>-<key>-g<generation>-s<step>-a<attempt>`
 * for steps, `mm-<uuid>-syn-a<attempt>` for the synthesis and
 * `mm-<uuid>-add<n>-a<attempt>` for addenda (`uuid` is the native id without
 * `mm_`). Restarting from durable state returns the same turn; a retry mints
 * a new attempt, and a replaced child a new generation, since ChatHub rejects
 * a durable turn id reused on another node.
 */
import type {
  ChatPermissionMode,
  ErrorKind,
  GraphInputReceipt,
  GraphPhase,
  GraphPresetDraftAnswer,
  GraphPresetDraftStatus,
  GraphSegment,
  GraphStepStatus,
  GraphTokens,
  MultiModelContext,
  MultiModelPermissionMode,
  MultiModelStepStatus,
  MultiModelSynthesisStatus,
  PresetBody,
} from 'michi-shared';

export interface MultiModelModelChoice {
  runtimeId: string;
  providerId: string | null;
  modelId: string | null;
  reasoning: string | null;
  runtimeLabel: string;
  modelLabel: string;
}

export interface MultiModelThreadPlan extends MultiModelModelChoice {
  key: string;
  context: MultiModelContext;
  prompt: string;
  removed: boolean;
  addedByUser: boolean;
}

export interface MultiModelPlan {
  version: 1;
  /** ≤ 120 chars. */
  title: string;
  /** ≤ 400 chars. */
  askPreview: string;
  reviewRounds: 0 | 1 | 2;
  /** Prompt and context for a row the user adds (tool sharedPrompt/sharedContext; default threads[0]). */
  sharedPrompt: string;
  sharedContext: MultiModelContext;
  /** ≤ 8 rows, ≤ 5 live. */
  threads: MultiModelThreadPlan[];
  /** Next user-added row key: "a1", "a2", … */
  nextAddedKey: number;
  caller: { runtimeId: string; runtimeLabel: string; modelLabel: string };
}

export interface MultiModelStepState {
  status: MultiModelStepStatus;
  turnId: string | null;
  attempt: number;
  startedAt: number | null;
  endedAt: number | null;
  summary: string | null;
  excerpt: string | null;
  error: string | null;
  totalTokens: number | null;
  /** What the user should know though the step did not fail: an approval the runtime denied unanswered. Absent in older rows. */
  notice?: string | null;
}

export interface MultiModelThreadState {
  key: string;
  /** Minted ('n-' + uuid) and persisted BEFORE createChild is called, so a crash can never leave an unrecorded child. */
  childNodeId: string | null;
  previousChildNodeIds: string[];
  /** previousChildNodeIds.length: the turn-id generation of the current child. */
  generation: number;
  /** 1 + reviewRounds once started. */
  steps: MultiModelStepState[];
  stopRequested: boolean;
  late: boolean;
  /** The addendum turn that attempted to report this thread's late answer (any outcome); null = not yet attempted. */
  addendumTurnId: string | null;
}

export interface MultiModelSynthesisState {
  status: MultiModelSynthesisStatus;
  turnId: string | null;
  attempt: number;
  startedAt: number | null;
  endedAt: number | null;
  summary: string | null;
  error: string | null;
  messageId: string | null;
  totalTokens: number | null;
}

export interface MultiModelAddendumState {
  turnId: string;
  keys: string[];
  status: MultiModelSynthesisStatus;
  attempt: number;
  error: string | null;
  messageId: string | null;
}

export interface MultiModelRunState {
  version: 1;
  /** 0 = answer, 1..reviewRounds = review round, reviewRounds + 1 = synthesis. */
  currentStep: number;
  /** The caller's mode at the last child creation (read fresh before each createChild). */
  permissionMode: MultiModelPermissionMode;
  approveForMe: boolean;
  threads: Record<string, MultiModelThreadState>;
  synthesis: MultiModelSynthesisState;
  addenda: MultiModelAddendumState[];
  cancelRequested: boolean;
  statusDetail: string | null;
}

// ---- Plan v2 (workflow plans, shared/src/multiModelGraph.ts) -------------

/**
 * State of a plan v2 run (state_json version 2). A paused run is stored with
 * status 'running' and phase 'paused', so the open-run queries keep it.
 * Turn ids: `mm-<uuid>-w-<lane>-g<generation>-<stepId>-a<attempt>` for steps,
 * `mm-<uuid>-fin-a<attempt>` for the finish; a turn's step is its row's
 * thread_key, never parsed from the id.
 */
export interface RunStateV2 {
  version: 2;
  phase: GraphPhase;
  pauseReason?: 'budget';
  /** No new turns start; the run pauses once its running turns end. */
  pauseRequested?: boolean;
  /** Snapshot at Start; restore[] undoes what seeding the lanes changed. */
  autonomy?: {
    mode: ChatPermissionMode;
    approveForMe: boolean;
    confirmedAt: number;
    restore: Array<{
      nodeId: string;
      prior: { mode: string | null; approveForMe: boolean };
      seeded: { mode: string; approveForMe: boolean };
      created: boolean;
      done?: boolean;
    }>;
  };
  budget: { limitTokens: number | null; usedTokens: number; extensions: number; unknownSteps: string[] };
  lanes: Record<string, { childNodeId?: string; generation: number; previousChildNodeIds: string[] }>;
  steps: Record<string, StepStateV2>;
  /** `nonce`: its turn's, as a step keeps its own. */
  finish: { status: GraphStepStatus; turnId?: string; attempt: number; startedAt?: number; endedAt?: number; error?: string; nonce?: string };
  cancelRequested?: boolean;
  statusDetail?: string;
  /** A workflow preset the agent drafted from this run, for the user to save or discard. */
  presetDraft?: PresetDraftState;
}

export interface PresetDraftState {
  /** One more for each draft proposed from the run; Save and Discard name the one they answer. */
  revision: number;
  status: GraphPresetDraftStatus;
  preset: PresetBody;
  /** The preset of that name saving overwrites: its scope, and its revision when drafted. */
  overwrites?: { workspaceId: string | null; revision: number };
  /** What the save card calls each slot's runtime and model. */
  slotLabels: Record<string, { runtimeLabel: string; modelLabel: string }>;
  /** The run's drafts the user answered, this one too once answered, the latest last (at most GRAPH_LIMITS.presetAnswers). */
  answered?: GraphPresetDraftAnswer[];
}

export interface StepStateV2 {
  status: GraphStepStatus;
  turnId?: string;
  attempt: number;
  /** At most GRAPH_LIMITS.attempts. */
  attempts: Array<{
    attempt: number;
    turnId: string;
    outcome: string;
    errorKind?: ErrorKind;
    error?: string;
    startedAt?: number;
    endedAt?: number;
    tokens?: GraphTokens;
  }>;
  queuedAt?: number;
  startedAt?: number;
  endedAt?: number;
  /** Time running, not waiting on the user and not paused; the timeout counts this. */
  activeMs: number;
  activeSince?: number;
  waitingMs: number;
  waitingSince?: number;
  waitingReason?: { kind: 'approval'; title: string; approvalId: string } | { kind: 'question' };
  /** When minInputs of its inputs had completed: quorumWaitMin counts from here. */
  quorumReachedAt?: number;
  inputsReceived?: GraphInputReceipt[];
  /** The nonce of its turn's input blocks, so the prompt text can be rebuilt. */
  nonce?: string;
  excerpt?: string;
  error?: string;
  errorKind?: ErrorKind;
  tokens?: GraphTokens;
  notice?: string;
  /** Set before the cancel, so the turn's settle does not overwrite the skip. */
  skippedByUser?: boolean;
  /** At most GRAPH_LIMITS.segments. */
  segments: GraphSegment[];
}
