import type { RoutineReport, ScheduledJobRunTrigger } from 'michi-shared';
import type { JobUpdate, ScheduledJobRecord, ScheduledJobRunRecord } from './repository';
import type { ScheduledRunOutcome } from './scheduler';

/** Optional policy for a class of jobs; admission and execution fencing stay in the scheduler. */
export interface ScheduledRunPolicy {
  owns(job: ScheduledJobRecord): boolean;
  held(job: ScheduledJobRecord): boolean;
  prepare(job: ScheduledJobRecord): ScheduledJobRecord;
  nextRunAt(job: ScheduledJobRecord, now: number, trigger: ScheduledJobRunTrigger): number | null | undefined;
  settle(outcome: ScheduledRunOutcome): ScheduledRunOutcome;
  /** Called in the run receipt's transaction. */
  finished(job: ScheduledJobRecord, run: ScheduledJobRunRecord, now: number,
    report?: RoutineReport, errorCode?: string): JobUpdate;
  skipped(job: ScheduledJobRecord, at: number): void;
  tick(now: number): Promise<void>;
}
