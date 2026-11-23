import React, { useEffect, useState } from 'react';
import { isWorkflowRunTerminal } from 'michi-shared';
import { useOptionalChatProjects } from '../../../../state/chatStore';
import { useWorkflowRun } from '../../../../state/workflowDomain';
import { isCallerReadOnly, useCallerPlace } from '../../backgroundWork/MultiModelWorkCard';
import { FullRun } from '../../backgroundWork/WorkflowWorkCard';
import { GraphProgressCard } from './GraphProgressCard';
import { GraphTimelineDrawer } from './GraphTimeline';
import { graphViewOf } from './graphPresentation';
import { StepDrawer } from './StepDrawer';
import './graph.css';

/**
 * A workflow plan's run in the Background work drawer: its progress card,
 * read-only where the caller is (an archived or Scheduled-only thread), with
 * its step drawer and timeline layered over the drawer. A request that names
 * a step (a lane's Open plan) opens its drawer. While a layer is open Escape
 * is the layer's, and a branch opened from the card closes the drawer, which
 * is modal.
 */

type Layer = { kind: 'step'; stepId: string; open: boolean } | { kind: 'timeline'; open: boolean };

export const GraphWorkCard = React.memo(function GraphWorkCard({ runKey, rowKey, expanded, focus, onClose, onMenuOpenChange }: {
  runKey: string;
  rowKey: string;
  /** The drawer's expanded item: the run's full copy is kept loaded. */
  expanded: boolean;
  /** What the open request names; `seq` is its requestSeq, so a new request opens it again while the card stays mounted. */
  focus?: { stepId: string; seq: number };
  /** Closes the drawer in one frame, once a branch opened from the card shows (TR-39). */
  onClose: () => void;
  /** A layer opened or closed: Escape belongs to it, not to the drawer, while it is open. */
  onMenuOpenChange?: (open: boolean) => void;
}) {
  const { resource, pending, error } = useWorkflowRun(runKey);
  const chatProjects = useOptionalChatProjects();
  const run = resource?.value;
  const view = run ? graphViewOf(run) : undefined;
  const callerPlace = useCallerPlace(view?.callerNodeId);
  const [layer, setLayer] = useState<Layer | null>(null);
  const [appliedFocus, setAppliedFocus] = useState<number | null>(null);
  if (focus && focus.seq !== appliedFocus) {
    setAppliedFocus(focus.seq);
    setLayer({ kind: 'step', stepId: focus.stepId, open: true });
  }
  const layerOpen = !!layer?.open;
  useEffect(() => {
    if (!layerOpen || !onMenuOpenChange) return;
    onMenuOpenChange(true);
    return () => onMenuOpenChange(false);
  }, [layerOpen, onMenuOpenChange]);
  if (!resource || !run || !view) return null;

  const identity = { backendConnectionId: resource.backendConnectionId, id: run.id };
  const closeLayer = () => setLayer((current) => current && { ...current, open: false });
  return (
    <div className="gwork" data-testid="background-workflow-row" data-background-work-key={rowKey} data-run-key={runKey} data-active={isWorkflowRunTerminal(run.status) ? undefined : 'true'}>
      {(expanded || layerOpen) && <FullRun identity={identity} />}
      <GraphProgressCard
        run={run}
        identity={identity}
        pending={pending}
        error={error}
        readOnly={isCallerReadOnly(view.callerNodeId, callerPlace, chatProjects?.projects)}
        onOpenTimeline={() => setLayer({ kind: 'timeline', open: true })}
        onOpenStep={(stepId) => setLayer({ kind: 'step', stepId, open: true })}
        onOpenedPane={onClose}
      />
      {layer?.kind === 'step' && (
        <StepDrawer run={run} identity={identity} stepId={layer.stepId} open={layer.open} onClose={closeLayer} onOpenedPane={onClose} />
      )}
      {layer?.kind === 'timeline' && <GraphTimelineDrawer run={run} open={layer.open} onClose={closeLayer} />}
    </div>
  );
});
