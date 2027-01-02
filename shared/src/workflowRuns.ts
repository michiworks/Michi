/**
 * Workflow runs: long-running, multi-agent workflows an agent launches in the
 * background (Claude Code dynamic Workflows, Kiro CLI `_kiro/workflow/*`),
 * and multi-model runs Michi itself drives (runtime 'michi', multiModel.ts).
 *
 * They never enter the chat turn queue. The backend folds each runtime's
 * native events into one `WorkflowRunDtoV1` snapshot, persists it and pushes
 * the whole snapshot on every change (`revision` orders them), so clients
 * keep the newest revision and need no event replay.
 */

import { parseMultiModelRunView, trimMultiModelRunView, type MultiModelRunView } from "./multiModel";
import { parseBackgroundTasksUpdate, type BackgroundTasksUpdateV1 } from "./backgroundTasks";
import { parseSubagentEnds, type SubagentEnd } from "./subagents";
import { clampText } from "./text";
import { clampWorkflowResult } from "./workflowResultClamp";
import { parseWorkflowRunPatch, type WorkflowRunPatchV1 } from "./workflowRunPatch";
import { parseWorkflowScriptPlanView, type WorkflowScriptPlanViewV1 } from "./workflowScript";

export type WorkflowRuntime = "claude" | "kiro" | "michi";
export type WorkflowRunStatus = "running" | "paused" | "completed" | "failed" | "cancelled";
export type WorkflowNodeStatus = "queued" | "running" | "paused" | "completed" | "failed" | "cancelled" | "skipped";
/**
 * phase/agent: Claude. step/parallel/loop/group/watch: Kiro node types
 * (`watch` polls an external system without a model; `branch` is kept for
 * stored runs).
 */
export type WorkflowNodeKind = "phase" | "agent" | "step" | "parallel" | "loop" | "branch" | "group" | "watch";
/** What a node is to its run: containers hold other nodes, work nodes are counted as progress, a wait node is neither. */
const WORKFLOW_NODE_ROLE: Readonly<Record<WorkflowNodeKind, "container" | "work" | "wait">> = {
  phase: "container", parallel: "container", loop: "container", branch: "container", group: "container",
  agent: "work", step: "work",
  watch: "wait",
};
export type WorkflowAction = "stop" | "pause" | "resume" | "retry";

export interface WorkflowUsage {
  totalTokens?: number;
  toolUses?: number;
  durationMs?: number;
  /** Kiro credits the node (or the whole run) spent. */
  credits?: number;
}

/** A loop's budget and exit rule (Kiro repeat). */
export interface WorkflowLoopDto {
  maxIterations?: number;
  /** What the runtime does when the budget runs out. */
  onMaxIterations?: "abort" | "continue" | "pause";
  /** The exit rule as a line, e.g. `review.json verdict = "APPROVED"`. */
  until?: string;
}

/** An earlier iteration of a step inside a loop; the node holds the latest. */
export interface WorkflowNodeRoundDto {
  iteration: number;
  status: WorkflowNodeStatus;
  /** The script effect for this iteration, for step retry. */
  effectKey?: string;
  result?: string;
  error?: string;
  startedAt?: number;
  endedAt?: number;
  credits?: number;
}

/** A watch node's polling. */
export interface WorkflowWatchDto {
  polls: number;
  lastPollAt: number;
  lastOutcome: "idle" | "new-activity" | "terminal-state";
  /** What it waits for, in words (a script's waitFor, U5): "a new reviewer comment on CR-100000001". */
  label?: string;
  /** Where that is, e.g. the CR. */
  link?: string;
  nextCheckAt?: number;
  /** When it stops waiting; pushed back by the time checks were paused (Authentication expired). */
  giveUpAt?: number;
}

/** Where a script step's own conversation is (U2): its branch thread, or its Agent Run. */
export type WorkflowNodeOpenDto = { thread: string } | { run: string };

/** Who needs to answer a workflow approval: a tool use (absent means this), a gate's question, a spent budget, a replay that went another way. */
export type WorkflowApprovalKind = "tool" | "question" | "budget" | "diverged";

/** What a run's writing steps changed in their worktrees, once it ended (U12). */
export interface WorkflowChangesDto {
  /** Mirrors agent_runs.apply_status: pending until Apply or Discard; conflict when some were left out. */
  status: "pending" | "applied" | "discarded" | "conflict";
  worktrees: number;
  /** Changed files, the first WORKFLOW_LIMITS.changedFiles. */
  files: WorkflowChangedFileDto[];
  /** The files left out of `files`. */
  moreFiles?: { count: number; added: number; removed: number };
  /** The steps whose changes did not apply, one by one, with their files. */
  conflicts?: WorkflowChangeConflictDto[];
}

export interface WorkflowChangedFileDto {
  path: string;
  added: number;
  removed: number;
}

export interface WorkflowChangeConflictDto {
  agentRunId: string;
  nodeId?: string;
  files: string[];
}

/** Who started a script run (U10): the user, or an agent on its own; `recipe` when it ran a saved template. */
export interface WorkflowStartedByDto {
  by: "user" | "agent";
  recipe?: string;
  /** The starting agent's model, for "Opus 5.5 started your /compare-abc". */
  model?: string;
}

/** A script run that can be saved as a template once it ended (U13). */
export interface WorkflowSaveDto {
  /** The name it saves as: `meta.name`. */
  name: string;
  /** Saving this name hides the built-in template; it never changes that template. */
  hides?: "builtin";
  /** Set once saved (and so trusted). */
  saved?: { source: "repo" | "personal" };
}

export interface WorkflowNodeDto {
  id: string;
  /** The script effect for this step's latest iteration, for step retry. */
  effectKey?: string;
  /** Containing node (Claude phase, Kiro parallel/loop). */
  parentId?: string;
  kind: WorkflowNodeKind;
  title: string;
  status: WorkflowNodeStatus;
  agentName?: string;
  /** The runtime the step runs on (script runs, U1), e.g. "codex". */
  runtime?: string;
  model?: string;
  /** Where the step's own conversation opens (script runs, U2). */
  open?: WorkflowNodeOpenDto;
  /** The plan step this node belongs to, 1 first: its place in a script's `meta.phases`. */
  phaseIndex?: number;
  iteration?: number;
  attempt?: number;
  /** What the node's agent was asked (preview). */
  prompt?: string;
  /** Latest in-flight tool or step message. */
  currentTool?: string;
  /** Latest reported tool purpose or progress line (e.g. Kiro step send_message). */
  statusMessage?: string;
  /** What the node returned (captured output / result preview). */
  result?: string;
  error?: string;
  startedAt?: number;
  endedAt?: number;
  usage?: WorkflowUsage;
  /** Tool calls the node's agent made, when the runtime reports them. */
  toolCount?: number;
  /** Loop budget and exit rule (loop nodes). */
  loop?: WorkflowLoopDto;
  /** Earlier iterations, oldest first (steps inside a loop). */
  rounds?: WorkflowNodeRoundDto[];
  /** Polling state (watch nodes). */
  watch?: WorkflowWatchDto;
  /** Files the node declared (artifact name → path). */
  artifacts?: Record<string, string>;
  /** The step asked the user something and waits for an answer. */
  needsInput?: true;
  /** Proposed by a plan update that is not applied yet. */
  planned?: true;
}

/** Parent node id ("" = top level) → status → leaves left out of `nodes`. */
export type WorkflowOmittedLeaves = Record<string, Partial<Record<WorkflowNodeStatus, number>>>;

/** A tool approval a workflow step is waiting on. */
export interface WorkflowApprovalOption {
  optionId: string;
  name: string;
  kind?: string;
}

export interface WorkflowApprovalDto {
  id: string;
  /** The step/agent that asked, when the runtime says. */
  nodeId?: string;
  /**
   * `session`: the runtime does not say who asked (Claude background work
   * while the chat is idle). The request shows on every running workflow of
   * the chat; answering it on one answers it on all.
   */
  scope?: 'session';
  /** What is asked (U3, U4); absent: a tool use. The options answer it either way. */
  kind?: WorkflowApprovalKind;
  title: string;
  detail?: string;
  options: WorkflowApprovalOption[];
  requestedAt: number;
}

export interface WorkflowLogEntry {
  at: number;
  text: string;
  nodeId?: string;
  severity?: "info" | "success" | "warning" | "error";
}

export interface WorkflowRunDtoV1 {
  version: 1;
  /** Michi id: stable per runtime + native id. */
  id: string;
  runtime: WorkflowRuntime;
  /** Claude task id / Kiro workflow id. */
  nativeId: string;
  workspaceId: string;
  /** Chat node whose agent launched the run. */
  nodeId: string | null;
  /** The launching tool call (Claude `Workflow`, Kiro `Run Workflow`). */
  parentToolCallId: string | null;
  name: string;
  description?: string;
  /** Claude workflow script / Kiro inputs (JSON), truncated. */
  definition?: string;
  status: WorkflowRunStatus;
  /** Pause reason, failure reason or the runtime's own status line. */
  statusDetail?: string;
  /**
   * Set only while cancelled: Michi ended the run because what drove it went
   * away (Michi restarted, or the runtime session or process that ran it
   * ended). Kiro keeps workflow state and may resume such a run.
   */
  interrupted?: true;
  /** The run's final report. */
  result?: string;
  nodes: WorkflowNodeDto[];
  /**
   * Agents/steps left out of `nodes` to stay within WORKFLOW_LIMITS.nodes,
   * counted by status per parent node id ("" = top level). Progress counts
   * them; they have no detail.
   */
  omittedLeaves?: WorkflowOmittedLeaves;
  /**
   * Kiro: omitted node id → its parent id ("" = top level), so later frames
   * naming an omitted node (a resent plan, a restart) are recognized.
   * At most WORKFLOW_LIMITS.omittedIds.
   */
  omittedLeafIds?: Record<string, string>;
  /** Step messages and notable transitions, newest last. */
  log: WorkflowLogEntry[];
  usage?: WorkflowUsage;
  /** Controls the runtime accepts for this run right now. */
  actions: WorkflowAction[];
  /** Tool approvals steps are waiting on; answered through the run. */
  approvals?: WorkflowApprovalDto[];
  startedAt: number;
  updatedAt: number;
  endedAt?: number;
  /** Increments on every change; clients keep the highest. */
  revision: number;
  /**
   * Detail was trimmed for a bulk snapshot; `GET /workflow-runs/:id` has the
   * full run at the same revision, which clients prefer.
   */
  partial?: true;
  /** runtime 'michi' only: the multi-model run view both cards render (shared/src/multiModel.ts). */
  multiModel?: MultiModelRunView;
  // A script run's (runtime 'michi', shared/src/workflowScript.ts). Clients that do not know them ignore them.
  /** The runtimes its steps use, first use first (U1). */
  runtimes?: string[];
  /** Its hard ceilings (U9). */
  limits?: { tokens: number };
  startedBy?: WorkflowStartedByDto;
  /** How this run differs from the recipe it ran, one line each (U19): "This run allows up to 5 rounds instead of 3". */
  overrides?: string[];
  changes?: WorkflowChangesDto;
  save?: WorkflowSaveDto;
  /** A script run's plan: what the plan card shows before Start; marks the run as a script run for good. */
  scriptPlan?: WorkflowScriptPlanViewV1;
}

/**
 * Background subagents a live agent process still tracks, per chat node:
 * running after their turn ended, or finished and not yet reported by a
 * turn. A persisted background entry without an outcome that is missing
 * here ran in a process that has ended (restart, Stop, model switch,
 * crash, session release), so its completion will never arrive.
 */
export interface BackgroundSubagentsUpdateV1 {
  /**
   * The subscription's first update: `nodes` lists every node that has
   * any; nodes it omits have none. Later updates change only the nodes
   * they name.
   */
  snapshot: boolean;
  /** Node id → subagent session ids; an empty list means none. */
  nodes: Record<string, string[]>;
}

export const BACKGROUND_SUBAGENT_LIMITS = {
  nodes: 500,
  idsPerNode: 100,
  idLength: 200,
} as const;

/**
 * Background subagents of one chat node that ended without a turn
 * reporting them: the agent process that ran them ended first, or they
 * finished while idle and that process ended before a turn reported it.
 * The backend has already recorded each end on the node's stored rosters
 * (endBackgroundSubagents); clients apply the same to the node they hold.
 */
export interface BackgroundSubagentsEndedV1 {
  nodeId: string;
  subagents: SubagentEnd[];
}

/**
 * The workflow-runs feed also carries `background_subagents`,
 * `background_subagents_ended` and `background_tasks` (backends from
 * before them never send them; old clients ignore them), and
 * `workflow_run_patch` to subscribers that ask for it (`patches=1`).
 */
export interface WorkflowRunSseEnvelopeV1 {
  version: 1;
  event: "workflow_run" | "workflow_run_patch" | "heartbeat" | "background_subagents" | "background_subagents_ended" | "background_tasks";
  run: WorkflowRunDtoV1 | null;
  /** `workflow_run_patch`: a change against the run this feed sent last (subscribers that ask for them). */
  patch?: WorkflowRunPatchV1;
  backgroundSubagents?: BackgroundSubagentsUpdateV1;
  backgroundSubagentsEnded?: BackgroundSubagentsEndedV1;
  /** `background_tasks`: chats' background commands (backgroundTasks.ts). */
  backgroundTasks?: BackgroundTasksUpdateV1;
  emittedAt: number;
}

export const WORKFLOW_LIMITS = {
  nodes: 200,
  /** Omitted node ids a Kiro run remembers; past it, new nodes are not shown. */
  omittedIds: 1_000,
  log: 80,
  definition: 12_000,
  prompt: 4_000,
  /** A step's or an agent's result. */
  result: 8_000,
  /**
   * The run's own result: written once, when it ends; cut by structure
   * (clampWorkflowResult). Room for a long report, and still within
   * snapshotBytes beside node skeletons.
   */
  runResult: 128_000,
  error: 2_000,
  title: 300,
  line: 400,
  approvals: 20,
  /** Earlier iterations kept per node (the newest ones). */
  rounds: 20,
  /** Result/error text kept per earlier iteration. */
  roundText: 1_000,
  artifacts: 12,
  /** A script run's runtimes, override lines, changed files and conflicts listed. */
  runtimes: 12,
  overrides: 8,
  changedFiles: 50,
  conflicts: 50,
  /** Serialized snapshot budget; larger runs drop node detail first. */
  snapshotBytes: 256_000,
} as const;

export const WORKFLOW_TERMINAL_STATUSES: ReadonlySet<WorkflowRunStatus> = new Set(["completed", "failed", "cancelled"]);

export function isWorkflowRunTerminal(status: WorkflowRunStatus): boolean {
  return WORKFLOW_TERMINAL_STATUSES.has(status);
}

export function isWorkflowContainerNode(node: Pick<WorkflowNodeDto, "kind">): boolean {
  return WORKFLOW_NODE_ROLE[node.kind] === "container";
}

/** Agents and steps: the nodes a run's progress counts. */
export function isWorkflowWorkNode(node: Pick<WorkflowNodeDto, "kind">): boolean {
  return WORKFLOW_NODE_ROLE[node.kind] === "work";
}

/**
 * What an open node becomes when its run ends with `run`: running and paused
 * work completes with a completed run and stops otherwise; queued work is
 * skipped unless the run completed. Undefined: the node keeps its status.
 */
export function settledWorkflowNodeStatus(node: WorkflowNodeStatus, run: WorkflowRunStatus): WorkflowNodeStatus | undefined {
  if (node === "running" || node === "paused") return run === "completed" ? "completed" : "cancelled";
  if (node === "queued" && run !== "completed") return "skipped";
  return undefined;
}

/**
 * Close the nodes still open when a run ends. Work that stopped ends at `now`
 * unless it already has an end; skipped work never started, so it has none.
 */
export function settleWorkflowNodes<T extends WorkflowNodeDto>(nodes: readonly T[], run: WorkflowRunStatus, now: number): T[] {
  return nodes.map((node) => {
    const status = settledWorkflowNodeStatus(node.status, run);
    if (!status) return node;
    return status === "skipped" ? { ...node, status } : { ...node, status, currentTool: undefined, endedAt: node.endedAt ?? now };
  });
}

/** Still driven by a runtime (running or paused): it may wait on the user. */
export function isWorkflowRunOpen(run: Pick<WorkflowRunDtoV1, "status">): boolean {
  return !isWorkflowRunTerminal(run.status);
}

/** A proposed multi-model or script plan waits for Start: open (the feed holds it) but not running work. */
export function isWorkflowRunAwaitingStart(run: Pick<WorkflowRunDtoV1, "runtime" | "multiModel" | "scriptPlan">): boolean {
  return run.runtime === "michi" && (run.multiModel?.phase === "proposed" || run.scriptPlan?.phase === "proposed");
}

/** A script workflow's run (Settings › Agents › Use agents): runtime 'michi' with a script plan. */
export function isWorkflowScriptRun(run: Pick<WorkflowRunDtoV1, "runtime" | "scriptPlan">): boolean {
  return run.runtime === "michi" && run.scriptPlan !== undefined;
}

/** Open and not awaiting Start: what running counts, badges and sidebar indicators show. */
export function isWorkflowRunActive(run: Pick<WorkflowRunDtoV1, "status" | "runtime" | "multiModel" | "scriptPlan">): boolean {
  return isWorkflowRunOpen(run) && !isWorkflowRunAwaitingStart(run);
}

export const clampWorkflowText = clampText;

// ---- Parsing (untrusted JSON from the network or the database) ----------

const RUN_STATUSES = new Set<WorkflowRunStatus>(["running", "paused", "completed", "failed", "cancelled"]);
const NODE_STATUSES = new Set<WorkflowNodeStatus>(["queued", "running", "paused", "completed", "failed", "cancelled", "skipped"]);
const NODE_KINDS = new Set(Object.keys(WORKFLOW_NODE_ROLE) as WorkflowNodeKind[]);
const LOOP_ON_MAX = new Set(["abort", "continue", "pause"]);
const WATCH_OUTCOMES = new Set(["idle", "new-activity", "terminal-state"]);
export const WORKFLOW_ACTIONS: readonly WorkflowAction[] = ["stop", "pause", "resume", "retry"];
const ACTIONS: ReadonlySet<WorkflowAction> = new Set(WORKFLOW_ACTIONS);
const SEVERITIES = new Set(["info", "success", "warning", "error"]);
const APPROVAL_KINDS: ReadonlySet<WorkflowApprovalKind> = new Set(["tool", "question", "budget", "diverged"]);
const CHANGES_STATUSES = new Set(["pending", "applied", "discarded", "conflict"]);

export function isWorkflowAction(value: unknown): value is WorkflowAction {
  return ACTIONS.has(value as WorkflowAction);
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseUsage(value: unknown): WorkflowUsage | undefined {
  const raw = record(value);
  if (!raw) return undefined;
  const usage: WorkflowUsage = {};
  if (num(raw.totalTokens) !== undefined) usage.totalTokens = num(raw.totalTokens);
  if (num(raw.toolUses) !== undefined) usage.toolUses = num(raw.toolUses);
  if (num(raw.durationMs) !== undefined) usage.durationMs = num(raw.durationMs);
  if (num(raw.credits) !== undefined) usage.credits = num(raw.credits);
  return Object.keys(usage).length > 0 ? usage : undefined;
}

function parseLoop(value: unknown): WorkflowLoopDto | undefined {
  const raw = record(value);
  if (!raw) return undefined;
  const loop: WorkflowLoopDto = {};
  if (num(raw.maxIterations) !== undefined) loop.maxIterations = num(raw.maxIterations);
  if (LOOP_ON_MAX.has(raw.onMaxIterations as string)) loop.onMaxIterations = raw.onMaxIterations as WorkflowLoopDto["onMaxIterations"];
  const until = clampWorkflowText(raw.until, WORKFLOW_LIMITS.line);
  if (until) loop.until = until;
  return Object.keys(loop).length > 0 ? loop : undefined;
}

function parseRounds(value: unknown): WorkflowNodeRoundDto[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rounds = value.flatMap((item): WorkflowNodeRoundDto[] => {
    const raw = record(item);
    const iteration = num(raw?.iteration);
    if (!raw || iteration === undefined) return [];
    const round: WorkflowNodeRoundDto = {
      iteration,
      status: NODE_STATUSES.has(raw.status as WorkflowNodeStatus) ? raw.status as WorkflowNodeStatus : "completed",
    };
    const effectKey = shortId(raw.effectKey);
    if (effectKey) round.effectKey = effectKey;
    const result = clampWorkflowText(raw.result, WORKFLOW_LIMITS.roundText);
    if (result) round.result = result;
    const error = clampWorkflowText(raw.error, WORKFLOW_LIMITS.roundText);
    if (error) round.error = error;
    for (const key of ["startedAt", "endedAt", "credits"] as const) {
      if (num(raw[key]) !== undefined) round[key] = num(raw[key]);
    }
    return [round];
  }).slice(-WORKFLOW_LIMITS.rounds);
  return rounds.length > 0 ? rounds : undefined;
}

function parseWatch(value: unknown): WorkflowWatchDto | undefined {
  const raw = record(value);
  const polls = num(raw?.polls);
  const lastPollAt = num(raw?.lastPollAt);
  if (!raw || polls === undefined || lastPollAt === undefined || !WATCH_OUTCOMES.has(raw.lastOutcome as string)) return undefined;
  const watch: WorkflowWatchDto = { polls, lastPollAt, lastOutcome: raw.lastOutcome as WorkflowWatchDto["lastOutcome"] };
  const label = clampWorkflowText(raw.label, WORKFLOW_LIMITS.line);
  if (label) watch.label = label;
  const link = httpLink(raw.link);
  if (link) watch.link = link;
  for (const key of ["nextCheckAt", "giveUpAt"] as const) {
    if (num(raw[key]) !== undefined) watch[key] = num(raw[key]);
  }
  return watch;
}

/** An http(s) URL a card may link to; anything else (javascript:, data:) is dropped. */
function httpLink(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > WORKFLOW_LIMITS.line) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? value : undefined;
  } catch {
    return undefined;
  }
}

function parseNodeOpen(value: unknown): WorkflowNodeOpenDto | undefined {
  const raw = record(value);
  const thread = shortId(raw?.thread);
  if (thread) return { thread };
  const run = shortId(raw?.run);
  return run ? { run } : undefined;
}

/** An id or runtime id: a non-empty string no longer than a title. */
function shortId(value: unknown): string | undefined {
  const text = str(value);
  return text && text.length <= WORKFLOW_LIMITS.title ? text : undefined;
}

function parseArtifacts(value: unknown): Record<string, string> | undefined {
  const raw = record(value);
  if (!raw) return undefined;
  const entries = Object.entries(raw).flatMap(([key, path]): Array<[string, string]> => {
    const name = clampWorkflowText(key, WORKFLOW_LIMITS.title);
    const file = clampWorkflowText(path, WORKFLOW_LIMITS.line);
    return name && file ? [[name, file]] : [];
  }).slice(0, WORKFLOW_LIMITS.artifacts);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function parseNode(value: unknown): WorkflowNodeDto | null {
  const raw = record(value);
  const id = str(raw?.id);
  if (!raw || !id) return null;
  const node: WorkflowNodeDto = {
    id,
    kind: NODE_KINDS.has(raw.kind as WorkflowNodeKind) ? raw.kind as WorkflowNodeKind : "step",
    title: clampWorkflowText(raw.title, WORKFLOW_LIMITS.title) ?? id,
    status: NODE_STATUSES.has(raw.status as WorkflowNodeStatus) ? raw.status as WorkflowNodeStatus : "queued",
  };
  if (str(raw.parentId)) node.parentId = str(raw.parentId);
  const effectKey = shortId(raw.effectKey);
  if (effectKey) node.effectKey = effectKey;
  for (const key of ["agentName", "model"] as const) {
    const text = clampWorkflowText(raw[key], WORKFLOW_LIMITS.title);
    if (text) node[key] = text;
  }
  const runtime = shortId(raw.runtime);
  if (runtime) node.runtime = runtime;
  const open = parseNodeOpen(raw.open);
  if (open) node.open = open;
  if (Number.isSafeInteger(raw.phaseIndex) && (raw.phaseIndex as number) >= 1) node.phaseIndex = raw.phaseIndex as number;
  for (const key of ["currentTool", "statusMessage"] as const) {
    const text = clampWorkflowText(raw[key], WORKFLOW_LIMITS.line);
    if (text) node[key] = text;
  }
  const prompt = clampWorkflowText(raw.prompt, WORKFLOW_LIMITS.prompt);
  if (prompt) node.prompt = prompt;
  const result = clampWorkflowText(raw.result, WORKFLOW_LIMITS.result);
  if (result) node.result = result;
  const error = clampWorkflowText(raw.error, WORKFLOW_LIMITS.error);
  if (error) node.error = error;
  for (const key of ["iteration", "attempt", "startedAt", "endedAt", "toolCount"] as const) {
    if (num(raw[key]) !== undefined) node[key] = num(raw[key]);
  }
  const usage = parseUsage(raw.usage);
  if (usage) node.usage = usage;
  const loop = parseLoop(raw.loop);
  if (loop) node.loop = loop;
  const rounds = parseRounds(raw.rounds);
  if (rounds) node.rounds = rounds;
  const watch = parseWatch(raw.watch);
  if (watch) node.watch = watch;
  const artifacts = parseArtifacts(raw.artifacts);
  if (artifacts) node.artifacts = artifacts;
  if (raw.needsInput === true) node.needsInput = true;
  if (raw.planned === true) node.planned = true;
  return node;
}

function parseLog(value: unknown): WorkflowLogEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): WorkflowLogEntry[] => {
    const raw = record(item);
    const text = clampWorkflowText(raw?.text, WORKFLOW_LIMITS.line);
    const at = num(raw?.at);
    if (!raw || !text || at === undefined) return [];
    return [{
      at,
      text,
      ...(str(raw.nodeId) ? { nodeId: str(raw.nodeId) } : {}),
      ...(SEVERITIES.has(raw.severity as string) ? { severity: raw.severity as WorkflowLogEntry["severity"] } : {}),
    }];
  }).slice(-WORKFLOW_LIMITS.log);
}

function parseApprovals(value: unknown): WorkflowApprovalDto[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): WorkflowApprovalDto[] => {
    const raw = record(item);
    const id = str(raw?.id);
    const requestedAt = num(raw?.requestedAt);
    if (!raw || !id || requestedAt === undefined || !Array.isArray(raw.options)) return [];
    const options = raw.options.flatMap((option): WorkflowApprovalOption[] => {
      const o = record(option);
      const optionId = str(o?.optionId);
      if (!o || !optionId) return [];
      return [{ optionId, name: clampWorkflowText(o.name, WORKFLOW_LIMITS.title) ?? optionId, ...(str(o.kind) ? { kind: str(o.kind) } : {}) }];
    });
    if (options.length === 0) return [];
    return [{
      id,
      title: clampWorkflowText(raw.title, WORKFLOW_LIMITS.title) ?? 'Approve tool use?',
      options,
      requestedAt,
      ...(str(raw.nodeId) ? { nodeId: str(raw.nodeId) } : {}),
      ...(raw.scope === 'session' ? { scope: 'session' as const } : {}),
      ...(APPROVAL_KINDS.has(raw.kind as WorkflowApprovalKind) ? { kind: raw.kind as WorkflowApprovalKind } : {}),
      ...(clampWorkflowText(raw.detail, WORKFLOW_LIMITS.prompt) ? { detail: clampWorkflowText(raw.detail, WORKFLOW_LIMITS.prompt) } : {}),
    }];
  }).slice(0, WORKFLOW_LIMITS.approvals);
}

/** Validate an untrusted run snapshot; null when unusable. */
export function parseWorkflowRunDto(value: unknown): WorkflowRunDtoV1 | null {
  const raw = record(value);
  if (!raw || raw.version !== 1) return null;
  const id = str(raw.id);
  const nativeId = str(raw.nativeId);
  const workspaceId = str(raw.workspaceId);
  const runtime = raw.runtime === "claude" || raw.runtime === "kiro" || raw.runtime === "michi" ? raw.runtime : null;
  const startedAt = num(raw.startedAt);
  if (!id || !nativeId || !workspaceId || !runtime || startedAt === undefined) return null;
  const nodes = Array.isArray(raw.nodes)
    ? raw.nodes.flatMap((item) => { const node = parseNode(item); return node ? [node] : []; }).slice(0, WORKFLOW_LIMITS.nodes)
    : [];
  const run: WorkflowRunDtoV1 = {
    version: 1,
    id,
    runtime,
    nativeId,
    workspaceId,
    nodeId: str(raw.nodeId) ?? null,
    parentToolCallId: str(raw.parentToolCallId) ?? null,
    name: clampWorkflowText(raw.name, WORKFLOW_LIMITS.title) ?? "Workflow",
    status: RUN_STATUSES.has(raw.status as WorkflowRunStatus) ? raw.status as WorkflowRunStatus : "running",
    nodes,
    log: parseLog(raw.log),
    actions: Array.isArray(raw.actions) ? raw.actions.filter(isWorkflowAction) : [],
    startedAt,
    updatedAt: num(raw.updatedAt) ?? startedAt,
    revision: num(raw.revision) ?? 0,
  };
  const description = clampWorkflowText(raw.description, WORKFLOW_LIMITS.line);
  if (description) run.description = description;
  const definition = clampWorkflowText(raw.definition, WORKFLOW_LIMITS.definition);
  if (definition) run.definition = definition;
  const statusDetail = clampWorkflowText(raw.statusDetail, WORKFLOW_LIMITS.line);
  if (statusDetail) run.statusDetail = statusDetail;
  if (raw.interrupted === true && run.status === "cancelled") run.interrupted = true;
  const result = typeof raw.result === "string" ? clampWorkflowResult(raw.result, WORKFLOW_LIMITS.runResult) : undefined;
  if (result) run.result = result;
  const usage = parseUsage(raw.usage);
  if (usage) run.usage = usage;
  if (num(raw.endedAt) !== undefined) run.endedAt = num(raw.endedAt);
  const approvals = parseApprovals(raw.approvals);
  if (approvals.length > 0) run.approvals = approvals;
  if (runtime === "michi") {
    // A michi run without a valid view (a retired workflow plan's, plan v2) still parses, as a workflow run.
    const view = parseMultiModelRunView(raw.multiModel);
    if (view) run.multiModel = view;
  }
  const omittedLeaves = parseOmittedLeaves(raw.omittedLeaves);
  if (omittedLeaves) run.omittedLeaves = omittedLeaves;
  const omittedIds = record(raw.omittedLeafIds);
  if (omittedIds) {
    const ids = Object.entries(omittedIds)
      .filter((entry): entry is [string, string] => entry[0].length > 0 && entry[0].length <= WORKFLOW_LIMITS.title
        && typeof entry[1] === "string" && entry[1].length <= WORKFLOW_LIMITS.title)
      .slice(0, WORKFLOW_LIMITS.omittedIds);
    if (ids.length > 0) run.omittedLeafIds = Object.fromEntries(ids);
  }
  if (raw.partial === true) run.partial = true;
  if (runtime === "michi") Object.assign(run, parseScriptRunFields(raw));
  return run;
}

/** A script run's own fields (runtimes, limits, startedBy, overrides, changes, save); each one dropped when malformed. */
function parseScriptRunFields(raw: Record<string, unknown>): Partial<WorkflowRunDtoV1> {
  const out: Partial<WorkflowRunDtoV1> = {};
  if (Array.isArray(raw.runtimes)) {
    const runtimes = [...new Set(raw.runtimes.flatMap((id) => shortId(id) ?? []))].slice(0, WORKFLOW_LIMITS.runtimes);
    if (runtimes.length > 0) out.runtimes = runtimes;
  }
  const tokens = num(record(raw.limits)?.tokens);
  if (tokens !== undefined && tokens > 0) out.limits = { tokens };
  const startedBy = record(raw.startedBy);
  if (startedBy && (startedBy.by === "user" || startedBy.by === "agent")) {
    const recipe = clampWorkflowText(startedBy.recipe, WORKFLOW_LIMITS.title);
    const model = clampWorkflowText(startedBy.model, WORKFLOW_LIMITS.title);
    out.startedBy = { by: startedBy.by, ...(recipe ? { recipe } : {}), ...(model ? { model } : {}) };
  }
  if (Array.isArray(raw.overrides)) {
    const overrides = raw.overrides.flatMap((line) => clampWorkflowText(line, WORKFLOW_LIMITS.line) ?? []).slice(0, WORKFLOW_LIMITS.overrides);
    if (overrides.length > 0) out.overrides = overrides;
  }
  const changes = parseChanges(raw.changes);
  if (changes) out.changes = changes;
  const save = record(raw.save);
  const saveName = clampWorkflowText(save?.name, WORKFLOW_LIMITS.title);
  if (save && saveName) {
    const source = record(save.saved)?.source;
    out.save = { name: saveName, ...(save.hides === "builtin" ? { hides: "builtin" } : {}),
      ...(source === "repo" || source === "personal" ? { saved: { source } } : {}) };
  }
  // A run has one view for good: a script plan beside a multi-model view, or a retired workflow plan's, is dropped.
  const scriptPlan = raw.multiModel == null && raw.multiModelGraph == null ? parseWorkflowScriptPlanView(raw.scriptPlan) : null;
  if (scriptPlan) out.scriptPlan = scriptPlan;
  return out;
}

function count(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : undefined;
}

function parseChanges(value: unknown): WorkflowChangesDto | undefined {
  const raw = record(value);
  const worktrees = count(raw?.worktrees);
  if (!raw || !CHANGES_STATUSES.has(raw.status as string) || worktrees === undefined || !Array.isArray(raw.files)) return undefined;
  const path = (item: unknown) => clampWorkflowText(item, WORKFLOW_LIMITS.line);
  const files = raw.files.flatMap((item): WorkflowChangedFileDto[] => {
    const file = record(item);
    const filePath = path(file?.path);
    const added = count(file?.added);
    const removed = count(file?.removed);
    return filePath && added !== undefined && removed !== undefined ? [{ path: filePath, added, removed }] : [];
  }).slice(0, WORKFLOW_LIMITS.changedFiles);
  const changes: WorkflowChangesDto = { status: raw.status as WorkflowChangesDto["status"], worktrees, files };
  const more = record(raw.moreFiles);
  const moreCount = count(more?.count);
  const moreAdded = count(more?.added);
  const moreRemoved = count(more?.removed);
  if (moreCount && moreAdded !== undefined && moreRemoved !== undefined) changes.moreFiles = { count: moreCount, added: moreAdded, removed: moreRemoved };
  if (Array.isArray(raw.conflicts)) {
    const conflicts = raw.conflicts.flatMap((item): WorkflowChangeConflictDto[] => {
      const conflict = record(item);
      const agentRunId = shortId(conflict?.agentRunId);
      if (!conflict || !agentRunId || !Array.isArray(conflict.files)) return [];
      const nodeId = shortId(conflict.nodeId);
      const conflictFiles = conflict.files.flatMap((file) => path(file) ?? []).slice(0, WORKFLOW_LIMITS.changedFiles);
      return [{ agentRunId, ...(nodeId ? { nodeId } : {}), files: conflictFiles }];
    }).slice(0, WORKFLOW_LIMITS.conflicts);
    if (conflicts.length > 0) changes.conflicts = conflicts;
  }
  return changes;
}

function parseOmittedLeaves(value: unknown): WorkflowOmittedLeaves | undefined {
  const raw = record(value);
  if (!raw) return undefined;
  const out: WorkflowOmittedLeaves = {};
  for (const [parentId, counts] of Object.entries(raw).slice(0, WORKFLOW_LIMITS.nodes)) {
    const byStatus = record(counts);
    if (!byStatus || parentId.length > WORKFLOW_LIMITS.title) continue;
    const kept: Partial<Record<WorkflowNodeStatus, number>> = {};
    for (const [status, count] of Object.entries(byStatus)) {
      if (NODE_STATUSES.has(status as WorkflowNodeStatus) && Number.isInteger(count) && (count as number) > 0) {
        kept[status as WorkflowNodeStatus] = count as number;
      }
    }
    if (Object.keys(kept).length > 0) out[parentId] = kept;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Leaves omitted under `parentId` ("" = top level), or under every parent when absent, by status. */
export function omittedLeafCounts(
  run: Pick<WorkflowRunDtoV1, "omittedLeaves">,
  parentId?: string,
): Partial<Record<WorkflowNodeStatus, number>> {
  const groups = parentId === undefined ? Object.values(run.omittedLeaves ?? {}) : [run.omittedLeaves?.[parentId] ?? {}];
  const out: Partial<Record<WorkflowNodeStatus, number>> = {};
  for (const counts of groups) {
    for (const [status, count] of Object.entries(counts) as Array<[WorkflowNodeStatus, number]>) out[status] = (out[status] ?? 0) + count;
  }
  return out;
}

/** Null when malformed; ids and nodes beyond BACKGROUND_SUBAGENT_LIMITS are dropped. */
export function parseBackgroundSubagentsUpdate(value: unknown): BackgroundSubagentsUpdateV1 | null {
  const raw = record(value);
  const nodes = record(raw?.nodes);
  if (!raw || !nodes || typeof raw.snapshot !== "boolean") return null;
  const valid = (id: unknown): id is string => typeof id === "string" && id.length > 0 && id.length <= BACKGROUND_SUBAGENT_LIMITS.idLength;
  const out: Record<string, string[]> = {};
  let count = 0;
  for (const [nodeId, ids] of Object.entries(nodes)) {
    if (count >= BACKGROUND_SUBAGENT_LIMITS.nodes) break;
    if (!valid(nodeId) || !Array.isArray(ids)) continue;
    out[nodeId] = [...new Set(ids.filter(valid))].slice(0, BACKGROUND_SUBAGENT_LIMITS.idsPerNode);
    count += 1;
  }
  return { snapshot: raw.snapshot, nodes: out };
}

/** Null when malformed or empty; ends beyond SUBAGENT_END_LIMITS are dropped. */
export function parseBackgroundSubagentsEnded(value: unknown): BackgroundSubagentsEndedV1 | null {
  const raw = record(value);
  const nodeId = str(raw?.nodeId);
  if (!raw || !nodeId || nodeId.length > BACKGROUND_SUBAGENT_LIMITS.idLength) return null;
  const subagents = Array.isArray(raw.subagents) ? parseSubagentEnds(raw.subagents) : [];
  return subagents.length > 0 ? { nodeId, subagents } : null;
}

export function parseWorkflowRunSseEnvelope(value: unknown): WorkflowRunSseEnvelopeV1 | null {
  const raw = record(value);
  if (!raw || raw.version !== 1) return null;
  if (raw.event === "heartbeat") return { version: 1, event: "heartbeat", run: null, emittedAt: num(raw.emittedAt) ?? Date.now() };
  if (raw.event === "background_subagents") {
    const backgroundSubagents = parseBackgroundSubagentsUpdate(raw.backgroundSubagents);
    return backgroundSubagents
      ? { version: 1, event: "background_subagents", run: null, backgroundSubagents, emittedAt: num(raw.emittedAt) ?? Date.now() }
      : null;
  }
  if (raw.event === "background_subagents_ended") {
    const backgroundSubagentsEnded = parseBackgroundSubagentsEnded(raw.backgroundSubagentsEnded);
    return backgroundSubagentsEnded
      ? { version: 1, event: "background_subagents_ended", run: null, backgroundSubagentsEnded, emittedAt: num(raw.emittedAt) ?? Date.now() }
      : null;
  }
  if (raw.event === "background_tasks") {
    const backgroundTasks = parseBackgroundTasksUpdate(raw.backgroundTasks);
    return backgroundTasks
      ? { version: 1, event: "background_tasks", run: null, backgroundTasks, emittedAt: num(raw.emittedAt) ?? Date.now() }
      : null;
  }
  if (raw.event === "workflow_run_patch") {
    const patch = parseWorkflowRunPatch(raw.patch);
    return patch ? { version: 1, event: "workflow_run_patch", run: null, patch, emittedAt: num(raw.emittedAt) ?? Date.now() } : null;
  }
  if (raw.event !== "workflow_run") return null;
  const run = parseWorkflowRunDto(raw.run);
  return run ? { version: 1, event: "workflow_run", run, emittedAt: num(raw.emittedAt) ?? Date.now() } : null;
}

function clampOptional(value: string | undefined, max: number): string | undefined {
  return value === undefined ? undefined : clampWorkflowText(value, max);
}

/** One trimming pass: every text field clamped to `max`, the log cut to `logEntries`. */
function trimWorkflowRun(run: WorkflowRunDtoV1, max: number, logEntries: number): WorkflowRunDtoV1 {
  const clampNode = (node: WorkflowNodeDto): WorkflowNodeDto => {
    const out: WorkflowNodeDto = { ...node, title: clampWorkflowText(node.title, Math.max(max, 80)) ?? node.id };
    for (const key of ["prompt", "currentTool", "statusMessage", "result", "error"] as const) {
      const value = max === 0 ? undefined : clampOptional(node[key], max);
      if (value === undefined) delete out[key];
      else out[key] = value;
    }
    if (node.rounds) {
      // Earlier iterations keep their status and times; their text goes first.
      const roundMax = Math.min(max, WORKFLOW_LIMITS.roundText);
      out.rounds = node.rounds.map((round) => {
        const { result, error, ...rest } = round;
        const kept: WorkflowNodeRoundDto = { ...rest };
        const text = roundMax === 0 ? undefined : clampOptional(result, roundMax);
        if (text !== undefined) kept.result = text;
        const failure = roundMax === 0 ? undefined : clampOptional(error, roundMax);
        if (failure !== undefined) kept.error = failure;
        return kept;
      });
    }
    return out;
  };
  const out: WorkflowRunDtoV1 = {
    ...run,
    nodes: run.nodes.map(clampNode),
    log: logEntries === 0 ? [] : run.log.slice(-logEntries).map((entry) => ({ ...entry, text: clampWorkflowText(entry.text, Math.max(max, 80)) ?? "" })),
  };
  const setText = (key: "definition" | "statusDetail" | "result", value: string | undefined) => {
    if (value === undefined) delete out[key];
    else out[key] = value;
  };
  setText("definition", max === 0 ? undefined : clampOptional(run.definition, max * 2));
  setText("statusDetail", clampOptional(run.statusDetail, Math.max(max, WORKFLOW_LIMITS.line)));
  // The run's own result is the last text to go: whole until node text is dropped.
  setText("result", max === 0 ? clampWorkflowResult(run.result, 400) : run.result);
  // Approvals are never trimmed: the user must see the whole request they
  // allow. They are already bounded (WORKFLOW_LIMITS.approvals × prompt).
  if (out.multiModel) out.multiModel = trimMultiModelRunView(out.multiModel, max);
  if (max === 0) dropPlanScripts(out);
  return out;
}

/** A script plan without its script text: View script reads the run whole. */
function dropPlanScripts(run: WorkflowRunDtoV1): void {
  if (!run.scriptPlan?.script && !run.scriptPlan?.proposedScript) return;
  const plan = { ...run.scriptPlan };
  delete plan.script;
  delete plan.proposedScript;
  run.scriptPlan = plan;
}

/**
 * Keep a snapshot near `maxBytes` (WORKFLOW_LIMITS.snapshotBytes by
 * default, counted in UTF-16 units) so one huge run cannot flood a stream.
 * Text detail is trimmed in steps, then dropped, the run's own result
 * last; nodes, statuses and pending approvals (whole) are always kept, so
 * progress, controls and what the user is asked to allow stay correct. A run whose skeleton alone is
 * larger is returned as that skeleton. Returns `run` itself when it fits.
 */
export function boundWorkflowRun(
  run: WorkflowRunDtoV1,
  maxBytes: number = WORKFLOW_LIMITS.snapshotBytes,
  /** Size of a snapshot; UTF-16 units by default (pass a byte count for wire budgets). */
  measure: (run: WorkflowRunDtoV1) => number = (value) => JSON.stringify(value).length,
): WorkflowRunDtoV1 {
  if (measure(run) <= maxBytes) return run;
  let trimmed = run;
  for (const [max, logEntries] of [[1_000, 20], [200, 10], [60, 3], [0, 0]] as const) {
    trimmed = trimWorkflowRun(trimmed, max, logEntries);
    if (measure(trimmed) <= maxBytes) return trimmed;
  }
  // Only node skeletons are left; that is the smallest correct snapshot.
  return trimmed;
}

/** Characters of its result a run summary keeps: enough for a card's first view. */
const SUMMARY_RESULT = 1_200;

/**
 * A finished run as a bulk snapshot sends it when it is large, marked
 * `partial` (`GET /workflow-runs/:id` has the rest): what its cards show
 * before they are read in full. Nodes keep their place, status, times,
 * model and usage, and a failure its first line; the result is a preview
 * cut by structure; the script and the log are left to the full copy.
 */
export function summarizeWorkflowRun(run: WorkflowRunDtoV1): WorkflowRunDtoV1 {
  const nodes = run.nodes.map((node) => {
    const out: WorkflowNodeDto = { ...node };
    for (const key of ["prompt", "result", "statusMessage", "currentTool", "error"] as const) delete out[key];
    const failure = clampWorkflowText(node.error?.split("\n", 1)[0], WORKFLOW_LIMITS.line);
    if (failure) out.error = failure;
    if (node.rounds) {
      out.rounds = node.rounds.map((round) => {
        const kept: WorkflowNodeRoundDto = { ...round };
        delete kept.result;
        delete kept.error;
        return kept;
      });
    }
    return out;
  });
  const out: WorkflowRunDtoV1 = { ...run, nodes, log: [], partial: true };
  delete out.definition;
  delete out.result;
  const preview = clampWorkflowResult(run.result, SUMMARY_RESULT);
  if (preview) out.result = preview;
  dropPlanScripts(out);
  return out;
}

/** Progress counts over the leaf nodes that do work (agents/steps), omitted ones included. */
export function workflowProgress(run: Pick<WorkflowRunDtoV1, "nodes" | "omittedLeaves">): { done: number; total: number; running: number; failed: number } {
  const leaves = run.nodes.filter(isWorkflowWorkNode);
  const omitted = omittedLeafCounts(run);
  const count = (status: WorkflowNodeStatus) => leaves.filter((node) => node.status === status).length + (omitted[status] ?? 0);
  return {
    total: leaves.length + Object.values(omitted).reduce((sum, value) => sum + value, 0),
    done: count("completed") + count("skipped"),
    running: count("running"),
    failed: count("failed"),
  };
}
