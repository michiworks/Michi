/**
 * The step ledger: what each step of a plan v2 run is doing and what holds
 * it (StepRecord), the one source the view, the step inspection and the
 * agent's pane tools read, so the card and the agent give the same answer.
 * Pure: the run's plan and state, what the kernel, admission and the chat
 * hub know (passed in as narrow interfaces), and the time.
 */
import { classifyRuntimeError, ReportedRuntimeError, type RuntimeErrorCategory } from 'michi-runtime';
import {
  ellipsize,
  formatBudgetTokens,
  GRAPH_LIMITS,
  joinAnd,
  type BlockedBy,
  type BlockedKind,
  type ErrorKind,
  type GraphPhase,
  type GraphSegmentKind,
  type GraphStepStatus,
  type GraphTokens,
  type PlanV2,
  type PlanV2Lane,
  type StepRecord,
} from 'michi-shared';
import type { RunStateV2, StepStateV2 } from '../types';

/** A plan v2 run as the ledger reads it. */
export interface GraphRunInput {
  id: string;
  plan: PlanV2;
  state: RunStateV2;
}

/** A tool call of the in-flight turn as its frames told it. */
export interface StepLiveTool {
  /** The tool call's id, as its persisted copy (the assistant message's toolCalls) has it. */
  id: string;
  title: string;
  status: string;
  startedAt?: number;
  endedAt?: number;
  /** The permission request that names this call, until it resolves: the call waits for the user's approval. */
  approvalRequestId?: number;
}

/** What the kernel's live activity knows of a step's in-flight turn. */
export interface StepLiveActivity {
  /** "Running rg -n …", "Writing the answer". */
  now?: string;
  /** The end of what the turn streamed so far. */
  excerpt?: string;
  currentTool?: string;
  toolCount?: number;
  /** The title of a tool call that started and has not ended. */
  openTool?: string;
  /** The calls in flight and the latest ended ones, at most 30: before a call is persisted (it waits on an approval), only here. */
  tools?: StepLiveTool[];
  /** observedAt (else arrival) of the turn's last frame other than a heartbeat. */
  lastEventAt?: number;
  /** The turn's usage_summary, once one arrived. */
  usage?: GraphTokens;
  /** onWaitingForParent: the turn waits for the lane's previous turn to end before it opens the session. */
  waitingForParent?: boolean;
}

/** Turn slots in use against their caps, and the checkout's write lock (graph/admission.ts). */
export interface LedgerAdmission {
  run: { used: number; limit: number };
  runtime(runtimeId: string): { used: number; limit: number };
  /** Who holds the write lock of the run's checkout. */
  heldBy(): { runId: string; stepId: string } | null;
}

/** What the ledger knows from outside the run's state. */
export interface LedgerLive {
  activity(stepId: string): StepLiveActivity | undefined;
  /** chat.holdsSession: a turn of the user's holds the node's session. */
  holdsSession(nodeId: string): boolean;
  /** The approval mirror's title for the request the step's turn waits on. */
  approvalTitle(stepId: string): string | undefined;
  admission: LedgerAdmission;
  /** Turns the run started (store.countTurns). */
  turnsUsed: number;
  /** The runtime's label from the registry, the model's from its catalog. */
  labels(lane: PlanV2Lane): { runtimeLabel: string; modelLabel: string };
}

/** The hub's copy of the run: the approvals it hosts, the fallback for a title the mirror no longer has. */
export interface LedgerHubRun {
  approvals?: ReadonlyArray<{ id: string; nodeId?: string; title: string }>;
}

const TERMINAL: ReadonlySet<GraphStepStatus> = new Set(['completed', 'failed', 'stopped', 'skipped', 'cancelled', 'interrupted']);
const IN_FLIGHT: ReadonlySet<GraphStepStatus> = new Set(['queued', 'running', 'waiting']);
/** What the user can act on: a chain follows these first. */
const NEEDS_YOU: ReadonlySet<BlockedKind> = new Set(['approval', 'question', 'run_paused', 'stalled']);
/** What only the user can do: a chain that ends at one of these needs them (BlockedBy.needsYou). */
const ONLY_YOU: ReadonlySet<BlockedKind> = new Set(['approval', 'question', 'run_paused']);
const CHAIN_DEPTH = 12;
const STALL_MS = 5 * 60_000;
const STALL_IN_TOOL_MS = 15 * 60_000;
/** Runtime failures that a process ending causes, among the transient ones. */
const PROCESS_EXIT = /\bexited\b|crash/i;

const EMPTY_STEP: StepStateV2 = { status: 'pending', attempt: 0, attempts: [], activeMs: 0, waitingMs: 0, segments: [] };

function stepState(state: RunStateV2, stepId: string): StepStateV2 {
  return state.steps[stepId] ?? EMPTY_STEP;
}

function block(kind: BlockedKind, text: string, refs: string[] = []): BlockedBy {
  return { kind, text: ellipsize(text, GRAPH_LIMITS.blockedText), refs };
}

/** The step's label, else its lane's label when it is the lane's only step, else its id. */
export function stepName(plan: PlanV2, stepId: string): string {
  const step = plan.steps.find((candidate) => candidate.id === stepId);
  if (!step) return stepId;
  if (step.label) return step.label;
  const lane = plan.lanes.find((candidate) => candidate.key === step.lane);
  return lane && plan.steps.filter((candidate) => candidate.lane === lane.key).length === 1 ? lane.label : step.id;
}

function definedOnly<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

/**
 * A running step that has shown nothing for 5 minutes (15 while a tool call
 * is open): since when it counts as stalled, and what to say. Time spent
 * waiting on the user does not count, nor does a paused run.
 */
export function stalledOf(
  step: Pick<StepStateV2, 'status' | 'activeSince' | 'startedAt'>,
  activity: StepLiveActivity | undefined,
  phase: GraphPhase,
  now: number,
): { since: number; text: string } | null {
  if (step.status !== 'running' || phase === 'paused') return null;
  const last = Math.max(activity?.lastEventAt ?? 0, step.activeSince ?? step.startedAt ?? 0);
  const after = activity?.openTool ? STALL_IN_TOOL_MS : STALL_MS;
  if (last === 0 || now - last <= after) return null;
  const minutes = Math.floor((now - last) / 60_000);
  return {
    since: last + after,
    text: activity?.openTool ? `has been running ${activity.openTool} for ${minutes} min without output` : `has had no output for ${minutes} min`,
  };
}

function pausedText(state: RunStateV2): string {
  const { limitTokens, usedTokens } = state.budget;
  return state.pauseReason === 'budget' && limitTokens !== null
    ? `waits for you to continue: the token budget is used up (${formatBudgetTokens(usedTokens)} of ${formatBudgetTokens(limitTokens)})`
    : 'waits for you to resume the run';
}

/**
 * What holds one step that has not ended, by the first rule that applies:
 * waiting on the user's approval or answer; the run paused or pausing;
 * queued behind a turn in its branch; pending on the step before it in its
 * lane, its inputs or their quorum, admission, the write lock or the turn
 * budget. A running step has none unless it stalled. Nothing holds a step
 * of a run that is neither running nor paused. Without `root` and `needsYou` (blockedChain).
 */
export function blockedByOf(run: GraphRunInput, live: LedgerLive, hubRun: LedgerHubRun | null, stepId: string, now: number): BlockedBy | undefined {
  const { plan, state } = run;
  const step = plan.steps.find((candidate) => candidate.id === stepId);
  const lane = step && plan.lanes.find((candidate) => candidate.key === step.lane);
  if (!step || !lane || (state.phase !== 'running' && state.phase !== 'paused')) return undefined;
  const current = stepState(state, stepId);
  if (TERMINAL.has(current.status)) return undefined;
  const name = (id: string) => stepName(plan, id);

  // Before the pause: a turn in flight runs to its end when the run pauses, so a waiting step still waits on the user.
  if (current.status === 'running') {
    const stalled = stalledOf(current, live.activity(stepId), state.phase, now);
    return stalled ? block('stalled', stalled.text) : undefined;
  }
  if (current.status === 'waiting') {
    const reason = current.waitingReason;
    if (reason?.kind === 'question') return block('question', 'waits for your answer in its branch');
    const hosted = hubRun?.approvals?.find((approval) => approval.nodeId === stepId);
    const title = live.approvalTitle(stepId) ?? hosted?.title ?? (reason?.kind === 'approval' ? reason.title : undefined);
    const approvalId = (reason?.kind === 'approval' ? reason.approvalId : undefined) ?? hosted?.id;
    return block('approval', title?.trim() ? `waits for your approval of ${title.replace(/\s+/g, ' ').trim()}` : 'waits for your approval',
      approvalId ? [approvalId] : []);
  }
  if (state.phase === 'paused' || state.pauseRequested) return block('run_paused', pausedText(state));
  if (current.status === 'queued') {
    const childNodeId = state.lanes[lane.key]?.childNodeId;
    if (childNodeId && live.holdsSession(childNodeId)) return block('lane_busy_user', `waits for your turn in ${lane.label} to end`);
    if (live.activity(stepId)?.waitingForParent) return block('runtime_cleanup', `waits for the previous turn in ${lane.label} to end`);
    return block('starting', 'is starting');
  }

  const index = plan.steps.indexOf(step);
  const previous = plan.steps.slice(0, index).reverse().find((candidate) => candidate.lane === step.lane);
  if (previous && !TERMINAL.has(stepState(state, previous.id).status)) return block('lane_order', `waits for ${name(previous.id)}`, [previous.id]);
  const n = step.inputs.length;
  if (n > 0) {
    const statuses = step.inputs.map((input) => stepState(state, input.step).status);
    const completed = statuses.filter((status) => status === 'completed').length;
    const open = step.inputs.filter((_, position) => !TERMINAL.has(statuses[position])).map((input) => input.step);
    if (open.length > 0) {
      const names = joinAnd(open.map(name));
      if (completed < step.minInputs) return { ...block('inputs', `waits for ${names} (${completed}/${n} inputs)`, open), completed };
      const deadline = (current.quorumReachedAt ?? now) + step.quorumWaitMin * 60_000;
      if (now < deadline) {
        const minutes = Math.ceil((deadline - now) / 60_000);
        return { ...block('quorum_wait', `has ${completed}/${n} inputs and waits up to ${minutes} more min for ${names}`, open), completed };
      }
    }
  }
  const { admission } = live;
  if (admission.run.used >= admission.run.limit) {
    return block('admission_run', `waits for a free turn: ${admission.run.used} turns of this run are running`);
  }
  const slots = admission.runtime(lane.runtime);
  if (slots.used >= slots.limit) {
    return block('admission_runtime', `waits for a free ${live.labels(lane).runtimeLabel} turn (${slots.used}/${slots.limit} in use)`);
  }
  const holder = lane.access === 'write' ? admission.heldBy() : null;
  if (holder && !(holder.runId === run.id && holder.stepId === stepId)) {
    return holder.runId === run.id
      ? block('write_lock', `waits for the checkout's write lock, held by ${name(holder.stepId)}`, [holder.stepId])
      : block('write_lock', `waits for the checkout's write lock, held by step ${holder.stepId} of run ${holder.runId}`);
  }
  if (live.turnsUsed >= GRAPH_LIMITS.turns) return block('turn_budget', `cannot start: the run has used all ${GRAPH_LIMITS.turns} turns`);
  return undefined;
}

/** Whether following `id` leads to something the user can act on. */
function leadsToYou(id: string, blocked: ReadonlyMap<string, BlockedBy | undefined>, seen: ReadonlySet<string>): boolean {
  const found = blocked.get(id);
  if (!found || seen.has(id)) return false;
  if (NEEDS_YOU.has(found.kind)) return true;
  const next = new Set(seen).add(id);
  return found.refs.some((ref) => leadsToYou(ref, blocked, next));
}

/**
 * The chain from a step to what holds it, following refs to steps that are
 * themselves held, those that lead to the user first, at most 12 deep and
 * never twice through a step: "revise waits for Reviewer C; Reviewer C waits
 * for your approval of gh pr view 123". A chain too long for 200 characters
 * keeps its first and last links. `needsYou` when it ends at an approval, a
 * question or a paused run.
 */
export function blockedChain(
  stepId: string,
  blocked: ReadonlyMap<string, BlockedBy | undefined>,
  name: (stepId: string) => string,
): Pick<BlockedBy, 'root' | 'needsYou'> | undefined {
  const links: string[] = [];
  const seen = new Set<string>();
  let id: string | undefined = stepId;
  let end: BlockedBy | undefined;
  while (id !== undefined && links.length < CHAIN_DEPTH) {
    const found = blocked.get(id);
    if (!found) break;
    seen.add(id);
    const held = found.refs.filter((ref) => blocked.get(ref) && !seen.has(ref));
    const next: string | undefined = held.find((ref) => leadsToYou(ref, blocked, seen)) ?? held[0];
    if (next === undefined) end = found;
    links.push(next === undefined ? `${name(id)} ${found.text}` : `${name(id)} waits for ${name(next)}`);
    id = next;
  }
  if (links.length === 0) return undefined;
  const chain = links.join('; ');
  const root = ellipsize(chain.length > GRAPH_LIMITS.blockedText && links.length > 2 ? `${links[0]}; …; ${links[links.length - 1]}` : chain,
    GRAPH_LIMITS.blockedText);
  return end && ONLY_YOU.has(end.kind) ? { root, needsYou: true } : { root };
}

/**
 * Why a step's turn failed, from the runtime_error's category when it gave
 * one, else from the message (classifyRuntimeError). A transient failure
 * from a process ending is a crash.
 */
export function classifyStepError(failure: { message: string; category?: RuntimeErrorCategory }): ErrorKind {
  const { category, message } = classifyRuntimeError(new ReportedRuntimeError({ error: failure.message, category: failure.category }));
  if (category === 'capacity') return 'rate_limit';
  if (category === 'auth') return 'auth';
  if (category === 'transient' && PROCESS_EXIT.test(message)) return 'crash';
  return 'runtime_error';
}

/** Each step's wave: 1 + the highest wave of what it waits for (its inputs and the step before it in its lane). */
export function waveOf(plan: Pick<PlanV2, 'steps'>): Record<string, number> {
  const byId = new Map(plan.steps.map((step) => [step.id, step]));
  const previous = new Map<string, string>();
  const last = new Map<string, string>();
  for (const step of plan.steps) {
    const before = last.get(step.lane);
    if (before !== undefined) previous.set(step.id, before);
    last.set(step.lane, step.id);
  }
  const waves: Record<string, number> = {};
  const visiting = new Set<string>();
  const wave = (id: string): number => {
    if (waves[id] !== undefined) return waves[id];
    const step = byId.get(id);
    // validatePlanV2 rejects cycles; one in a stored plan adds nothing.
    if (!step || visiting.has(id)) return 0;
    visiting.add(id);
    const before = previous.get(id);
    const waits = [...step.inputs.map((input) => input.step), ...(before !== undefined ? [before] : [])];
    waves[id] = 1 + Math.max(0, ...waits.map(wave));
    visiting.delete(id);
    return waves[id];
  };
  for (const step of plan.steps) wave(step.id);
  return waves;
}

/** Since when an open segment of these kinds lasts; Infinity when none is open. */
function openSince(record: StepRecord, kinds: readonly GraphSegmentKind[]): number {
  const open = [...record.segments].reverse().find((segment) => segment.to === undefined && kinds.includes(segment.k));
  return open?.from ?? Infinity;
}

function needsYouOrder(record: StepRecord, phase: GraphPhase): { order: number; since: number } | null {
  const kind = record.blockedBy?.kind;
  if (kind === 'approval' || kind === 'question') return { order: 0, since: openSince(record, [kind]) };
  if (kind === 'run_paused') return { order: 1, since: openSince(record, ['paused']) };
  if ((phase === 'failed' || phase === 'interrupted') && (record.status === 'failed' || record.status === 'interrupted')) {
    return { order: 2, since: record.endedAt ?? Infinity };
  }
  if (kind === 'stalled') return { order: 3, since: record.stalledSince ?? Infinity };
  return null;
}

/**
 * The steps that need the user, ranked from 1: an approval or question,
 * then a paused run's steps, then the failed steps of a run Retry can
 * continue, then stalled steps; within each, the longest waiting first.
 */
export function needsYouRank(records: readonly StepRecord[], phase: GraphPhase): Map<string, number> {
  const ranked = records.flatMap((record, index) => {
    const order = needsYouOrder(record, phase);
    return order ? [{ stepId: record.stepId, index, ...order }] : [];
  });
  ranked.sort((a, b) => a.order - b.order || a.since - b.since || a.index - b.index);
  return new Map(ranked.map((entry, position) => [entry.stepId, position + 1]));
}

/** Every step's record, in plan order. */
export function buildStepRecords(record: GraphRunInput, live: LedgerLive, hubRun: LedgerHubRun | null, now: number): StepRecord[] {
  const { plan, state } = record;
  const waves = waveOf(plan);
  const blocked = new Map(plan.steps.map((step) => [step.id, blockedByOf(record, live, hubRun, step.id, now)]));
  const name = (id: string) => stepName(plan, id);
  const records = plan.steps.flatMap((step): StepRecord[] => {
    const lane = plan.lanes.find((candidate) => candidate.key === step.lane);
    if (!lane) return [];
    const current = stepState(state, step.id);
    const activity = IN_FLIGHT.has(current.status) ? live.activity(step.id) : undefined;
    const found = blocked.get(step.id);
    const chain = found && blockedChain(step.id, blocked, name);
    const { runtimeLabel, modelLabel } = live.labels(lane);
    return [definedOnly<StepRecord>({
      stepId: step.id,
      lane: lane.key,
      laneLabel: lane.label,
      label: step.label,
      wave: waves[step.id] ?? 1,
      status: current.status,
      blockedBy: found && (chain ? { ...found, ...chain } : found),
      runtimeId: lane.runtime,
      providerId: lane.provider ?? null,
      modelId: lane.model ?? null,
      effort: lane.effort ?? null,
      runtimeLabel,
      modelLabel,
      access: lane.access,
      context: lane.context,
      inputs: step.inputs.map((input) => input.step),
      minInputs: step.minInputs,
      inputsReceived: (current.inputsReceived ?? []).slice(0, GRAPH_LIMITS.inputs),
      prompt: step.prompt,
      output: activity?.excerpt ?? current.excerpt,
      childNodeId: state.lanes[lane.key]?.childNodeId ?? null,
      turnId: current.turnId,
      currentTool: activity?.currentTool,
      statusMessage: activity?.now,
      toolCount: activity?.toolCount,
      activeMs: current.activeMs + (current.activeSince !== undefined ? Math.max(0, now - current.activeSince) : 0),
      waitingMs: current.waitingMs + (current.waitingSince !== undefined ? Math.max(0, now - current.waitingSince) : 0),
      queuedAt: current.queuedAt,
      startedAt: current.startedAt,
      endedAt: current.endedAt,
      lastEventAt: activity?.lastEventAt,
      stalledSince: stalledOf(current, activity, state.phase, now)?.since,
      segments: current.segments.slice(-GRAPH_LIMITS.segments),
      errorKind: current.errorKind,
      error: current.error,
      notice: current.notice,
      tokens: current.tokens ?? activity?.usage,
      attempt: current.attempt,
      attemptsCount: current.attempts.length,
      skippedByUser: current.skippedByUser ? true : undefined,
    })];
  });
  const ranks = needsYouRank(records, state.phase);
  return records.map((entry) => (ranks.has(entry.stepId) ? { ...entry, needsYouRank: ranks.get(entry.stepId) } : entry));
}
