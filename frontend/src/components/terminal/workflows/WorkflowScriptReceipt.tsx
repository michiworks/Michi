import React, { useCallback, useEffect, useMemo } from 'react';
import { isWorkflowRunTerminal } from 'michi-shared';
import type { ToolCallState } from '../../../state/chatTypes';
import type { AgentResourceIdentity } from '../../../state/agentIdentity';
import { useOptionalWorkflowDomain, useRefetchPartialWorkflowRun, useWorkflowRun, workflowRunKey } from '../../../state/workflowDomain';
import { useWorkflowScriptsAvailability } from '../../../state/workflowScriptsAvailability';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../../config/backendConnections';
import { openWorkflowRunDrawer, type WorkflowRunFocus } from '../backgroundWork/backgroundWorkEvents';
import { CompareRunCard } from '../multiModel/CompareRunCard';
import { isCompareScriptRun } from '../multiModel/compareRun';
import { FinishedRunLine } from './MessageWorkflowRuns';
import { GonePlanLine, WorkflowPlanCard } from './WorkflowPlanCard';
import { WorkflowRunCard } from './WorkflowRunCard';
import { scriptToolResult } from './scriptToolResult';
import { useWorkflowPlanCommands } from './useWorkflowPlanCommands';
import './WorkflowRunCard.css';
import './WorkflowPlanCard.css';

/**
 * Under a reply: the card of each script workflow its propose_workflow or
 * run_workflow calls made. A proposal shows the plan card until Start, then
 * the run card in its place; a trusted recipe run_workflow started shows the
 * run card at once. A run that has ended is one line (FinishedRunLine) in
 * the card's place. A plan the agent revised in place since is one line
 * here; the reply that proposed the revision has the card. A Compare that
 * runs on the workflow engine (its plan's card 'compare') shows the compare
 * skin in every phase instead. The card stands for the call, which has no
 * tool row of its own (withoutWorkflowCardCalls). A backend without script workflows (GET
 * /workflows unknown there) shows none.
 */

/** One script run's card, subscribed to its own run. `revision`: the plan revision this reply proposed. */
const ConnectedScriptRunCard = React.memo(function ConnectedScriptRunCard({ identity, revision, readOnly }: {
  identity: AgentResourceIdentity;
  revision?: number;
  readOnly?: boolean;
}) {
  const domain = useOptionalWorkflowDomain();
  const runKey = workflowRunKey(identity);
  const { resource, pending, error } = useWorkflowRun(runKey);
  const availability = useWorkflowScriptsAvailability(identity.backendConnectionId);
  useRefetchPartialWorkflowRun(identity, resource);
  const commands = useWorkflowPlanCommands(identity);
  const present = !!resource;
  // The feed's first snapshot may leave out a run that ended long ago.
  useEffect(() => { if (!present) domain?.load(identity).catch(() => {}); }, [present, domain, identity]);
  // Start refused a stale revision (revision_mismatch): the card shows the revised plan.
  const refresh = useCallback(() => { domain?.load(identity).catch(() => {}); }, [domain, identity]);
  const ownerNodeId = resource?.value.nodeId;
  const onOpen = useMemo(() => (ownerNodeId ? () => openWorkflowRunDrawer(ownerNodeId, runKey) : undefined), [ownerNodeId, runKey]);
  const onOpenRow = useMemo(() => (ownerNodeId ? (focus?: WorkflowRunFocus) => openWorkflowRunDrawer(ownerNodeId, runKey, focus) : undefined), [ownerNodeId, runKey]);
  const run = resource?.value;
  const plan = run?.scriptPlan;
  if (!run || !plan || availability === 'missing') return null;
  let card: React.ReactNode;
  // An earlier reply's plan stays one line in every phase: only the reply with the newest revision has the card.
  if (revision !== undefined && revision < plan.planRevision) card = <GonePlanLine name={run.name} says={`revised below, version ${plan.planRevision}`} testId="workflow-plan-revised" />;
  else if (isCompareScriptRun(run)) card = <CompareRunCard run={run} identity={identity} pending={pending} error={error} readOnly={readOnly} onOpenDrawer={onOpenRow} />;
  else if (plan.phase !== 'started') card = <WorkflowPlanCard run={run} identity={identity} commands={commands} pending={pending} error={error} readOnly={readOnly} onRefresh={refresh} />;
  // A finished run is one line, which also says when a command on it (Apply) failed.
  else if (isWorkflowRunTerminal(run.status)) card = <FinishedRunLine run={run} identity={readOnly ? undefined : identity} pending={pending} error={error} onOpen={onOpen} />;
  else card = <WorkflowRunCard run={run} identity={readOnly ? undefined : identity} error={error} onOpen={onOpen} />;
  return <div className="wf-receipt-card" data-run-id={run.id}>{card}</div>;
});

export function WorkflowScriptReceipt({ tools, backendConnectionId, readOnly }: {
  tools: readonly ToolCallState[];
  backendConnectionId?: string;
  readOnly?: boolean;
}) {
  // Every tool event replaces `tools`; the identities change only with the runs, so each card's memo holds.
  const results = useMemo(() => tools.flatMap((tool) => scriptToolResult(tool) ?? []), [tools]);
  const key = useMemo(() => {
    const latest = new Map<string, number>();
    for (const result of results) latest.set(result.runId, Math.max(latest.get(result.runId) ?? 0, result.status === 'workflow_proposed' ? result.revision : 0));
    return JSON.stringify([...latest]);
  }, [results]);
  const runs = useMemo(() => {
    const conn = backendConnectionId ?? LOCAL_BACKEND_CONNECTION_ID;
    return (JSON.parse(key) as Array<[string, number]>).map(([id, revision]) => ({
      identity: { backendConnectionId: conn, id } as AgentResourceIdentity,
      // A run started without a plan card has no revision to fold by.
      revision: revision > 0 ? revision : undefined,
    }));
  }, [key, backendConnectionId]);
  if (runs.length === 0) return null;
  return <>{runs.map(({ identity, revision }) => <ConnectedScriptRunCard key={identity.id} identity={identity} revision={revision} readOnly={readOnly} />)}</>;
}
