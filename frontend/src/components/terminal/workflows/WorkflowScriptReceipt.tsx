import React, { useCallback, useEffect, useMemo } from 'react';
import { parseWorkflowScriptToolResult, type WorkflowScriptToolResult } from 'michi-shared';
import type { ToolCallState } from '../../../state/chatTypes';
import type { AgentResourceIdentity } from '../../../state/agentIdentity';
import { useOptionalWorkflowDomain, useRefetchPartialWorkflowRun, useWorkflowRun, workflowRunKey } from '../../../state/workflowDomain';
import { useWorkflowScriptsAvailability } from '../../../state/workflowScriptsAvailability';
import { michiToolNamed, normalizeToolResultEnvelope } from '../../../lib/turnPageReceipt';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../../config/backendConnections';
import { openWorkflowRunDrawer, type WorkflowRunFocus } from '../backgroundWork/backgroundWorkEvents';
import { WorkflowIcon } from '../icons';
import { CompareRunCard } from '../multiModel/CompareRunCard';
import { isCompareScriptRun } from '../multiModel/compareRun';
import { WorkflowPlanCard } from './WorkflowPlanCard';
import { WorkflowRunCard } from './WorkflowRunCard';
import { useWorkflowPlanCommands } from './useWorkflowPlanCommands';
import './WorkflowRunCard.css';
import './WorkflowPlanCard.css';

/**
 * Under a reply: the card of each script workflow its propose_workflow or
 * run_workflow calls made. A proposal shows the plan card until Start, then
 * the run card in its place; a trusted recipe run_workflow started shows the
 * run card at once. A plan the agent revised in place since is one line
 * here; the reply that proposed the revision has the card. A Compare that
 * runs on the workflow engine (its plan's card 'compare') shows the compare
 * skin in every phase instead. Known by the call's output (JSON first), as
 * the multi-model receipt is. A backend without script workflows (GET
 * /workflows unknown there) shows none.
 */

const TOOL_NAMES = ['propose_workflow', 'run_workflow', 'michi_call_tool'] as const;

/** The script results among a reply's completed calls, in call order. */
function scriptResults(tools: readonly ToolCallState[]): WorkflowScriptToolResult[] {
  return tools.flatMap((tool) => {
    if (tool.status !== 'completed' || !michiToolNamed(tool, TOOL_NAMES)) return [];
    const values = normalizeToolResultEnvelope(tool.output);
    for (let i = values.length - 1; i >= 0; i -= 1) {
      const result = parseWorkflowScriptToolResult(values[i]);
      if (result) return [result];
    }
    return [];
  });
}

/** A plan the agent revised in place after this reply proposed it. */
function RevisedPlanLine({ name, revision }: { name: string; revision: number }) {
  return (
    <article className="workflow-run-card wf-plan-card wf-plan-card--gone" data-testid="workflow-plan-revised" aria-label={`Workflow plan ${name}, revised below`}>
      <span className="workflow-run-card__eyebrow"><WorkflowIcon size="sm" className="workflow-run-card__icon" />Workflow plan</span>
      <span className="wf-plan-title-inline">{name}</span>
      <span className="wf-plan-gone">Plan revised below (version {revision})</span>
    </article>
  );
}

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
  if (revision !== undefined && revision < plan.planRevision) card = <RevisedPlanLine name={run.name} revision={plan.planRevision} />;
  else if (isCompareScriptRun(run)) card = <CompareRunCard run={run} identity={identity} pending={pending} error={error} readOnly={readOnly} onOpenDrawer={onOpenRow} />;
  else if (plan.phase !== 'started') card = <WorkflowPlanCard run={run} identity={identity} commands={commands} pending={pending} error={error} readOnly={readOnly} onRefresh={refresh} />;
  else {
    card = (
      <WorkflowRunCard
        run={run}
        pending={pending}
        error={error}
        onOpen={onOpen}
        onAnswer={domain && !readOnly ? (approvalId, optionId) => { void domain.answer(identity, approvalId, optionId); } : undefined}
      />
    );
  }
  return <div className="wf-receipt-card" data-run-id={run.id}>{card}</div>;
});

export function WorkflowScriptReceipt({ tools, backendConnectionId, readOnly }: {
  tools: readonly ToolCallState[];
  backendConnectionId?: string;
  readOnly?: boolean;
}) {
  // Every tool event replaces `tools`; the identities change only with the runs, so each card's memo holds.
  const results = useMemo(() => scriptResults(tools), [tools]);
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
