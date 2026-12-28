import { useMemo } from 'react';
import { isWorkflowRunTerminal, type WorkflowRunDtoV1 } from 'michi-shared';
import type { AgentResourceIdentity } from '../../../state/agentIdentity';
import { useWorkflowRun, type WorkflowPendingKind } from '../../../state/workflowDomain';
import { compareRunModel } from './compareRun';
import { MultiModelRunCard } from './MultiModelRunCard';
import type { DrawerFocus } from './multiModelCardParts';
import { useCompareCommands } from './useCompareCommands';

/**
 * The compare skin: a Compare that runs on the script workflow engine,
 * drawn as the multi-model card (compareRunModel's view of the run), with a
 * synthesis on a model of its own and the controls the workflow engine has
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
      synthesisText: model.synthesisText,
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

/** Such a run inside the Background work drawer: the compare skin without its frame and heading, which the page has. */
export function CompareWorkCard({ runKey }: { runKey: string }) {
  const { resource, pending, error } = useWorkflowRun(runKey);
  const connection = resource?.backendConnectionId;
  const id = resource?.value.id;
  const identity = useMemo(() => (connection !== undefined && id ? { backendConnectionId: connection, id } : null), [connection, id]);
  if (!resource || !identity) return null;
  return (
    <div data-testid="background-workflow-row" data-run-key={runKey} data-active={isWorkflowRunTerminal(resource.value.status) ? undefined : 'true'}>
      <CompareRunCard run={resource.value} identity={identity} pending={pending} error={error} inDrawer />
    </div>
  );
}
