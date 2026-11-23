/**
 * What RunKernel (kernel.ts) asks of a plan's shape. A multi-model plan (v1:
 * rows, review rounds, a synthesis) implements it in orchestrator.ts; a
 * workflow plan (v2: lanes, steps, a finish) in graphScheduler.ts. The kernel
 * keeps the turns, locks, live frames and mirrored approvals; the shape
 * keeps where a turn's step lives in the run's state and what to do next.
 */
import type { WorkflowRunDtoV1 } from 'michi-shared';
import type { Effects, LiveSlot, TurnRef } from '../kernel';
import type { AnyRunRecord } from '../store';
import type { PlanTurnOutcome } from '../turnRunner';

/** A request of a turn opened (`waiting`) or resolved; `kind` null is a permission request. */
export interface TurnWait {
  waiting: boolean;
  kind: 'question' | null;
  resolvedRequestId?: number;
}

/**
 * stale: an older attempt's turn, or a replaced branch's (only its turn row
 * is closed); recorded: the step keeps its state; applied: the outcome was
 * applied (its live activity and mirrored approval go, and the run schedules).
 */
export type SettleResult = 'stale' | 'recorded' | 'applied';

/** What the kernel knows live of a run, for its view. */
export interface KernelLive {
  slot(slot: string): Readonly<LiveSlot> | undefined;
  /** store.openTurns(runId).length > 0. */
  settling: boolean;
}

/** One lane's branch, current and earlier (v1: a row's), for reconcileChildren. */
export interface LaneBranches {
  readonly childNodeId: string | null;
  readonly previousChildNodeIds: string[];
  /** The current branch was rolled back: the lane has none. */
  dropChild(): void;
}

export type RunViewPatch = Partial<Pick<WorkflowRunDtoV1,
  'name' | 'description' | 'status' | 'statusDetail' | 'result' | 'nodes' | 'startedAt' | 'endedAt' | 'usage' | 'interrupted' | 'multiModel' | 'multiModelGraph'>>;

export interface ShapeAdapter<R extends AnyRunRecord = AnyRunRecord> {
  /** The workflow node a turn's approvals attach to; null for a turn whose frames the kernel does not read (v1's caller turns). */
  leafId(key: string | null, step: number): string | null;
  /** The turn began; false when it is no longer its step's current one or the step is not queued. */
  onBegan(record: R, ref: TurnRef, assistantId: string | undefined): boolean | void;
  /** A request of the turn opened or resolved (RunKernel.approvalWait does the mirror and the notice); false when nothing changed. */
  onWaiting(record: R, ref: TurnRef, wait: TurnWait): boolean | void;
  /** The turn ended: close its row (RunKernel.closeTurn) and apply the outcome when it is still current. Starts nothing. */
  onSettled(record: R, ref: TurnRef, outcome: PlanTurnOutcome): SettleResult;
  /** Start what the run can do next, or finish it; the kernel calls it after an applied settle. */
  schedule(record: R, fx: Effects): void;
  /** The workflow run fields the run owns, every key present so a commit overwrites what recovery wrote; `hubRun` is the hub's copy before it. */
  viewPatch(record: R, live: KernelLive, hubRun: WorkflowRunDtoV1): RunViewPatch;
  lanesOf(record: R): LaneBranches[];
  /** A branch the run created without recording it (a crash in between), titled for one of its lanes: that lane, else null. */
  assignStray(record: R, title: string | null): LaneBranches | null;
}
