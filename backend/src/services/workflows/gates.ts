/**
 * What a script run asks the user (U3, U4), as workflow approvals with a
 * `kind`, so the card, Today and notifications show them as they show a
 * tool approval:
 *
 *  - question: gate(question, { options }) and a loop that ran out of rounds;
 *  - budget: the run reached its tokens or time limit (+50% and continue, or Stop);
 *  - diverged: a replay asked for other steps than its log (Run the new steps, or Stop).
 *
 * The hub keeps an approval only while the run is live in this process; a
 * restart asks again (service.ts re-raises them when it resumes the run).
 */
import { createHash } from 'node:crypto';
import type { WorkflowApprovalDto, WorkflowApprovalKind } from 'michi-shared';
import type { WorkflowRunHub } from '../workflowRunHub';

export type RunApprovalHub = Pick<WorkflowRunHub, 'requestApproval' | 'withdrawApproval'>;

export interface RunApproval {
  /** Stable for what is asked, so asking again after a restart names the same approval. */
  id: string;
  kind: Exclude<WorkflowApprovalKind, 'tool'>;
  nodeId?: string;
  title: string;
  detail?: string;
  /** Option ids → their names, in order; the first is the card's primary button. */
  options: Array<{ optionId: string; name: string; kind?: string }>;
}

export const BUDGET_OPTIONS = [
  { optionId: 'extend', name: '+50% and continue', kind: 'allow_once' },
  { optionId: 'stop', name: 'Stop', kind: 'reject_once' },
] as const;

export const DIVERGED_OPTIONS = [
  { optionId: 'run_new', name: 'Run the new steps', kind: 'allow_once' },
  { optionId: 'stop', name: 'Stop', kind: 'reject_once' },
] as const;

export function approvalId(runId: string, what: string): string {
  return `wfa_${createHash('sha256').update(`${runId}\u0000${what}`).digest('hex').slice(0, 20)}`;
}

/** A gate's options as approval options: o1, o2, … in the script's order. */
export function gateOptions(options: readonly string[]): RunApproval['options'] {
  return options.map((name, index) => ({ optionId: `o${index + 1}`, name: name.slice(0, 120) }));
}

/**
 * Raises an approval on the run's card; resolves with the option id the
 * user chose, or null when it lapsed (the run ended, or the hub could not
 * hold it). `signal` withdraws it.
 */
export function askOnRun(hub: RunApprovalHub, owner: { ownerUserId: string; nativeId: string }, approval: RunApproval,
  signal?: AbortSignal): Promise<string | null> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(null);
    const dto: Omit<WorkflowApprovalDto, 'requestedAt'> = {
      id: approval.id, kind: approval.kind, title: approval.title, options: approval.options.map((option) => ({ ...option })),
      ...(approval.nodeId ? { nodeId: approval.nodeId } : {}),
      ...(approval.detail ? { detail: approval.detail } : {}),
    };
    const onAbort = () => {
      hub.withdrawApproval(owner.ownerUserId, 'michi', owner.nativeId, approval.id);
      resolve(null);
    };
    const held = hub.requestApproval(owner.ownerUserId, 'michi', owner.nativeId, dto, (optionId) => {
      signal?.removeEventListener('abort', onAbort);
      resolve(optionId);
    });
    if (!held) return resolve(null);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
