/**
 * Admission of a workflow run's steps (design §3.2): at most 4 turns of a run
 * in flight, at most 2 of them on one runtime, and one write step at a time
 * per checkout across every run of the process. The checkout is a lane's
 * session cwd (workspaceSessionCwd, as childThreads opens it).
 *
 * A run's own counts come from its state (its steps in flight), so they
 * cannot drift from it. The write locks live here: one is taken when a
 * write step is admitted, and only `settleAdmission` gives it back, which
 * the kernel's settle hook calls after every commit of the run. A lock
 * whose step is no longer in flight goes then, however the step ended: its
 * turn settled, it ended before its turn began, its branch did not open, it
 * was skipped or stopped, or recovery interrupted it. So does every lock of
 * a run that ended.
 */
import type { LedgerAdmission } from './stepLedger';

export const ADMISSION_LIMITS = { run: 4, runtime: 2 } as const;

/** A new branch holds the open queue until its first turn began, or this long (its turn may wait behind another). */
export const HOLD_UNTIL_BEGAN_MS = 60_000;

export interface AdmittedStep {
  stepId: string;
  runtimeId: string;
  write: boolean;
}

export type AdmissionRefusal = 'admission_run' | 'admission_runtime' | 'write_lock';

interface WriteLock {
  runId: string;
  stepId: string;
}

/** checkout → the write step holding it. */
const writeLocks = new Map<string, WriteLock>();

function runtimeCounts(inFlight: readonly AdmittedStep[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const step of inFlight) counts.set(step.runtimeId, (counts.get(step.runtimeId) ?? 0) + 1);
  return counts;
}

/**
 * Admits `step` of the run (taking the checkout's write lock for a write
 * step) unless the run, the step's runtime or the checkout is full; then
 * says which. `inFlight`: the run's steps in flight now, in its state.
 */
export function admit(runId: string, checkout: string, inFlight: readonly AdmittedStep[], step: AdmittedStep): AdmissionRefusal | null {
  if (inFlight.length >= ADMISSION_LIMITS.run) return 'admission_run';
  if ((runtimeCounts(inFlight).get(step.runtimeId) ?? 0) >= ADMISSION_LIMITS.runtime) return 'admission_runtime';
  if (step.write) {
    const holder = writeLocks.get(checkout);
    // The run's own lock passes on once its step left flight, before the commit that settles it.
    const free = !holder || (holder.runId === runId && (holder.stepId === step.stepId || !inFlight.some((other) => other.stepId === holder.stepId)));
    if (!free) return 'write_lock';
    writeLocks.set(checkout, { runId, stepId: step.stepId });
  }
  return null;
}

/** Gives back the run's write locks whose step is not in `inFlight` (every one, once the run ended); returns the checkouts it freed. */
export function settleAdmission(runId: string, inFlight: ReadonlySet<string>): string[] {
  const freed: string[] = [];
  for (const [checkout, holder] of writeLocks) {
    if (holder.runId !== runId || inFlight.has(holder.stepId)) continue;
    writeLocks.delete(checkout);
    freed.push(checkout);
  }
  return freed;
}

export function heldBy(checkout: string): { runId: string; stepId: string } | null {
  const holder = writeLocks.get(checkout);
  return holder ? { ...holder } : null;
}

/** What the step ledger reads of admission. */
export function admissionLedger(checkout: string, inFlight: readonly AdmittedStep[]): LedgerAdmission {
  const counts = runtimeCounts(inFlight);
  return {
    run: { used: inFlight.length, limit: ADMISSION_LIMITS.run },
    runtime: (runtimeId) => ({ used: counts.get(runtimeId) ?? 0, limit: ADMISSION_LIMITS.runtime }),
    heldBy: () => heldBy(checkout),
  };
}

/** Resolves once `began` did, or after `ms`, whichever comes first. */
export function holdUntilBegan(began: Promise<void>, ms = HOLD_UNTIL_BEGAN_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const lapse = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
  return Promise.race([began, lapse]).finally(() => clearTimeout(timer));
}
