import { useMemo } from 'react';
import type { MultiModelContext, WorkflowRunDtoV1 } from 'michi-shared';
import type { AgentResourceIdentity } from '../../../state/agentIdentity';
import { useOptionalWorkflowDomain, workflowRunKey, type WorkflowPendingKind } from '../../../state/workflowDomain';
import {
  editComparePlan,
  replaceCompareBranch,
  retryWorkflowScriptStep,
  stopWorkflowScriptStep,
} from '../../../services/api/workflowScripts';
import { useWorkflowPlanCommands } from '../workflows/useWorkflowPlanCommands';
import { compareRetryKey, compareStopKey } from './compareRun';
import type { MultiModelCommands } from './useMultiModelCommands';

/** The compare skin's commands: the multi-model card's, and a branch's context before Start. */
export interface CompareCommands extends MultiModelCommands {
  context(key: string, context: MultiModelContext): void;
}

/**
 * The multi-model card's commands for a Compare on the workflow engine,
 * through the script workflow's own: Start at the plan revision the card
 * shows (a revised plan is read again), Cancel, every plan edit (add,
 * remove, a model swap, a branch's context) as the Compare's plan edit over
 * that revision, Stop all as the run's stop action, a row's Stop and Retry
 * as its step's (by the effect key the step's node carries), Replace model
 * after Start as the Compare's replace, approvals through the run. Null
 * without a workflow domain.
 */
export function useCompareCommands(identity: AgentResourceIdentity, planRevision: number): CompareCommands | null {
  const domain = useOptionalWorkflowDomain();
  const plan = useWorkflowPlanCommands(identity);
  return useMemo(() => {
    if (!domain || !plan) return null;
    const { backendConnectionId: conn, id } = identity;
    const perform = (kind: WorkflowPendingKind, call: () => Promise<WorkflowRunDtoV1>) => { void domain.perform(identity, kind, call); };
    const current = () => domain.store.getState().runs[workflowRunKey(identity)]?.value;
    const step = (key: string, find: typeof compareRetryKey, command: typeof retryWorkflowScriptStep) => {
      const run = current();
      const effectKey = run ? find(run, key) : undefined;
      if (effectKey) perform('step', () => command(conn, id, effectKey));
    };
    return {
      edit: (edit) => {
        // A removed branch leaves the plan: there is nothing to restore.
        if (edit.op === 'restore') return;
        perform('edit', () => editComparePlan(conn, id, planRevision, edit));
      },
      context: (key, context) => perform('edit', () => editComparePlan(conn, id, planRevision, { op: 'context', key, context })),
      start: () => {
        void plan.start(planRevision).then((result) => {
          if (result === 'revision_mismatch') domain.load(identity).catch(() => {});
        });
      },
      cancel: plan.cancel,
      stop: () => { void domain.act(identity, 'stop'); },
      stopThread: (key) => step(key, compareStopKey, stopWorkflowScriptStep),
      retryThread: (key) => step(key, compareRetryKey, retryWorkflowScriptStep),
      replaceThread: (key, pick) => perform('thread', () => replaceCompareBranch(conn, id, key, pick)),
      answer: (approvalId, optionId) => { void domain.answer(identity, approvalId, optionId); },
      // The workflow engine retries a step, not the run: the compare skin's Retry is on its rows.
      retryRun: () => {},
    };
  }, [domain, plan, identity, planRevision]);
}
