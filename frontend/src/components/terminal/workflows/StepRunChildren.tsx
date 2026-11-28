import { useEffect, useState } from 'react';
import type { RunSummaryV1, WorkflowNodeDto, WorkflowRunDtoV1 } from 'michi-shared';
import { backendConnectionIdForWorkspace } from '../../../config/backendConnections';
import { serverEntityId } from '../../../config/backendIdentity';
import { useOptionalRunsDomain, useRunChildren } from '../../../state/runsDomain';
import { NestedRunRow } from '../backgroundWork/RunChildren';

export function useCardRuns(run: WorkflowRunDtoV1 | null) {
  const subscribe = useOptionalRunsDomain()?.subscribeWorkspace;
  const workspaceId = run?.workspaceId;
  useEffect(() => workspaceId ? subscribe?.(workspaceId) : undefined, [subscribe, workspaceId]);
  return useRunChildren(run?.id, workspaceId);
}

export function threadRunId(branches: readonly RunSummaryV1[], nodeId: string | null) {
  if (!nodeId) return undefined;
  const id = serverEntityId(nodeId);
  return branches.find((run) => run.executor === 'thread' && run.nodeId && serverEntityId(run.nodeId) === id)?.id;
}

export function workflowStepRunId(workflowId: string, node: WorkflowNodeDto, steps: readonly RunSummaryV1[]) {
  if (node.open && 'run' in node.open) return node.open.run;
  if (node.effectKey?.startsWith('say|')) return `say:${workflowId}:${node.effectKey}`;
  return node.open ? threadRunId(steps, node.open.thread) : undefined;
}

export function StepRunChildren({ runId, workspaceId, step }: { runId: string; workspaceId: string; step?: string }) {
  const children = useRunChildren(runId, workspaceId);
  const [expanded, setExpanded] = useState<string | null>(null);
  if (!children.length) return null;
  return (
    <div data-card-click="ignore" className="workflow-step-runs">
      {step && <div className="workflow-run-card__step">{step}</div>}
      <ul aria-label={step ? `Runs under ${step}` : 'Branch runs'}>
        {children.map((run) => (
          <NestedRunRow key={run.id} run={run} depth={0} rowKey={run.id} expanded={expanded === run.id}
            backendConnectionId={backendConnectionIdForWorkspace(workspaceId)} onToggle={(id) => setExpanded((current) => current === id ? null : id)} />
        ))}
      </ul>
    </div>
  );
}
