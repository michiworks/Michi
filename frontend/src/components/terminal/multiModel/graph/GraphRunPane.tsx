import { useMemo } from 'react';
import type { WorkflowRunDtoV1 } from 'michi-shared';
import { backendConnectionIdForWorkspace } from '../../../../config/backendConnections';
import type { WorkflowPendingKind } from '../../../../state/workflowDomain';
import { CloseIcon, ForkIcon } from '../../icons';
import { GraphProgressCard } from './GraphProgressCard';
import { GraphTimeline } from './GraphTimeline';
import { graphViewOf } from './graphPresentation';
import './graph.css';

/**
 * A workflow plan's run as a workflow-run pane: its timeline, then its
 * progress card, which acts through the workflow domain as the in-chat card
 * does. Nothing without the plan view (graphRunPaneRouter routes by it).
 */
export function GraphRunPane({ run, pending, error, onClose, onOpenParent }: {
  run: WorkflowRunDtoV1;
  pending?: WorkflowPendingKind;
  error?: string;
  onClose: () => void;
  onOpenParent?: () => void;
}) {
  // The workflow domain places a run's workspace on its backend the same way.
  const backendConnectionId = backendConnectionIdForWorkspace(run.workspaceId);
  const identity = useMemo(() => ({ backendConnectionId, id: run.id }), [backendConnectionId, run.id]);
  const view = graphViewOf(run);
  if (!view) return null;
  return (
    <section className="gpane" data-testid="graph-run-pane" aria-label={`Workflow ${view.title}`}>
      <header className="gpane-head">
        <span className="ic"><ForkIcon /></span>
        <span className="t">{view.title}</span>
        {onOpenParent && <button type="button" className="gpane-btn" onClick={onOpenParent}>↰ Open chat</button>}
        <button type="button" className="gpane-btn" aria-label="Close workflow pane" onClick={onClose}><CloseIcon /></button>
      </header>
      <div className="gpane-body term-scrollbar">
        <GraphTimeline view={view} />
        <GraphProgressCard run={run} identity={identity} pending={pending} error={error} />
      </div>
    </section>
  );
}
