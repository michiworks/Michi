import { useMemo } from 'react';
import { isWorkflowRunTerminal, type WorkflowRunDtoV1 } from 'michi-shared';
import type { AgentResourceIdentity } from '../../../state/agentIdentity';
import { useRefetchPartialWorkflowRun, useWorkflowRun, type LocatedWorkflowRun, type WorkflowPendingKind } from '../../../state/workflowDomain';
import { compareRunModel } from './compareRun';
import { MultiModelRunCard, type DrawerFocus } from './MultiModelRunCard';
import { useCompareCommands } from './useCompareCommands';

/**
 * The compare skin: a Compare that runs on the script workflow engine,
 * drawn as today's multi-model card (compareRunModel's view of the run),
 * with a Synthesis row of its own and the controls the workflow engine has
 * for it: before Start, Cancel, Start and the plan's edits (Remove, Add
 * model, a model swap, a branch's context); after it, Stop all, a branch's
 * Stop and Replace model, a failed row's Retry.
 * The reply, the workflow receipt and the Background work drawer all show
 * such a run this way, never as a generic workflow card.
 */
export function CompareRunCard({ run, identity, pending, error, readOnly, onOpenDrawer, inDrawer }: {
  run: WorkflowRunDtoV1;
  identity: AgentResourceIdentity;
  pending?: WorkflowPendingKind;
  error?: string;
  readOnly?: boolean;
  inDrawer?: boolean;
  onOpenDrawer?: (focus?: DrawerFocus) => void;
}) {
  const model = useMemo(() => compareRunModel(run), [run]);
  const commands = useCompareCommands(identity, model?.planRevision ?? 0);
  const compare = useMemo(() => (model
    ? {
      commands,
      synthesis: model.synthesis,
      retryable: model.retryable,
      stoppable: model.stoppable,
      replaceable: model.replaceable,
      unavailable: model.unavailable,
      permission: model.permission,
    }
    : null), [model, commands]);
  if (!model || !compare) return null;
  return (
    <MultiModelRunCard run={model.run} identity={identity} pending={pending} error={error} readOnly={readOnly} onOpenDrawer={onOpenDrawer} compare={compare} inDrawer={inDrawer} />
  );
}

/** A trimmed snapshot of the run is read whole, as the in-chat receipts do. */
function WholeRun({ identity, resource }: { identity: AgentResourceIdentity; resource: LocatedWorkflowRun }) {
  useRefetchPartialWorkflowRun(identity, resource);
  return null;
}

/** The Background work drawer's item for such a run: the compare skin in the drawer's row. */
export function CompareWorkCard({ runKey, rowKey }: { runKey: string; rowKey: string }) {
  const { resource, pending, error } = useWorkflowRun(runKey);
  const connection = resource?.backendConnectionId;
  const id = resource?.value.id;
  const identity = useMemo(() => (connection !== undefined && id ? { backendConnectionId: connection, id } : null), [connection, id]);
  if (!resource || !identity) return null;
  return (
    <div data-testid="background-workflow-row" data-background-work-key={rowKey} data-run-key={runKey} data-active={isWorkflowRunTerminal(resource.value.status) ? undefined : 'true'}>
      <WholeRun identity={identity} resource={resource} />
      <CompareRunCard run={resource.value} identity={identity} pending={pending} error={error} inDrawer />
    </div>
  );
}
