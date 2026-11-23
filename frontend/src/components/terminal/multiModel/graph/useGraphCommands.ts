import { useMemo } from 'react';
import type { WorkflowRunDtoV1 } from 'michi-shared';
import { useOptionalWorkflowDomain, type WorkflowPendingKind } from '../../../../state/workflowDomain';
import type { AgentResourceIdentity } from '../../../../state/agentIdentity';
import { HttpResponseError } from '../../../../services/api/httpError';
import {
  cancelMultiModelRun,
  continueMultiModelBudget,
  discardPresetDraft,
  retryMultiModelRun,
  savePresetDraft,
  skipMultiModelStep,
  startMultiModelRunV2,
  stopMultiModelRun,
  type MultiModelStartV2,
} from '../../../../services/api/multiModelRuns';

export interface GraphCommands {
  /**
   * Start at the revision the card shows. 'revision_mismatch': the agent
   * revised the plan since, and the run did not start.
   */
  start(start: MultiModelStartV2): Promise<'sent' | 'revision_mismatch'>;
  cancel(): void;
  stop(): void;
  /** The run's Retry: its unfinished steps run again. */
  retry(): void;
  skipStep(stepId: string): void;
  continueBudget(): void;
  answer(approvalId: string, optionId: string): void;
  /** The save card's answer to the run's preset draft `draftRevision`. */
  savePreset(draftRevision: number): void;
  discardPreset(draftRevision: number): void;
}

function isRevisionMismatch(error: unknown): boolean {
  return error instanceof HttpResponseError && error.status === 409 && error.code === 'revision_mismatch';
}

/**
 * A workflow plan's commands for its cards, through the workflow domain
 * (pending, then the answered run or its error); null without a domain or
 * a run.
 */
export function useGraphCommands(identity: AgentResourceIdentity | null): GraphCommands | null {
  const domain = useOptionalWorkflowDomain();
  const conn = identity?.backendConnectionId;
  const id = identity?.id;
  return useMemo(() => {
    if (!domain || conn === undefined || id === undefined) return null;
    const resource = { backendConnectionId: conn, id };
    const perform = (kind: WorkflowPendingKind, call: () => Promise<WorkflowRunDtoV1>) => { void domain.perform(resource, kind, call); };
    return {
      start: async (start) => {
        let mismatch = false;
        await domain.perform(resource, 'start', () => startMultiModelRunV2(conn, id, start).catch((error: unknown) => {
          mismatch = isRevisionMismatch(error);
          throw error;
        }));
        return mismatch ? 'revision_mismatch' : 'sent';
      },
      cancel: () => perform('cancel', () => cancelMultiModelRun(conn, id)),
      stop: () => perform('stop', () => stopMultiModelRun(conn, id)),
      retry: () => perform('retry', () => retryMultiModelRun(conn, id)),
      skipStep: (stepId) => perform('step', () => skipMultiModelStep(conn, id, stepId)),
      continueBudget: () => perform('budget', () => continueMultiModelBudget(conn, id)),
      answer: (approvalId, optionId) => { void domain.answer(resource, approvalId, optionId); },
      savePreset: (draftRevision) => perform('save', () => savePresetDraft(conn, id, draftRevision)),
      discardPreset: (draftRevision) => perform('discard', () => discardPresetDraft(conn, id, draftRevision)),
    };
  }, [domain, conn, id]);
}
