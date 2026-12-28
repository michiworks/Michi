import { useMemo } from 'react';
import { isWorkflowRunTerminal, type WorkflowAction } from 'michi-shared';
import { useOptionalChatProjects } from '../../../state/chatStore';
import { useOptionalWorkflowDomain, useWorkflowRun, type LocatedWorkflowRun } from '../../../state/workflowDomain';
import { useWorkflowScriptCommands } from '../workflows/workflowScriptCommands';
import { useMultiModelCommands } from '../multiModel/useMultiModelCommands';
import { runActions } from '../multiModel/multiModelPresentation';
import { isCallerReadOnly, useCallerPlace } from './MultiModelWorkCard';

/** What the person can do with a workflow or multi-model run, from its card in the list or from inside it. */
export function useWorkflowControls(located: LocatedWorkflowRun, runKey: string) {
  const { pending, error } = useWorkflowRun(runKey);
  const domain = useOptionalWorkflowDomain();
  const { backendConnectionId, value: run } = located;
  const identity = useMemo(() => ({ backendConnectionId, id: run.id }), [backendConnectionId, run.id]);
  const script = useWorkflowScriptCommands(run.scriptPlan ? identity : null);
  const multi = useMultiModelCommands(run.multiModel ? identity : null);
  const place = useCallerPlace(run.multiModel?.callerNodeId);
  const projects = useOptionalChatProjects()?.projects;
  const act = domain ? (action: WorkflowAction) => { void domain.act(identity, action); } : undefined;
  const answer = domain ? (approvalId: string, optionId: string) => { void domain.answer(identity, approvalId, optionId); } : undefined;
  return { identity, run, pending, error, script, act, answer, retry: retryOf() };

  /** Runs the failed part again, where the run can: its failed step, the run itself, or its failed branches. */
  function retryOf(): (() => void) | undefined {
    const failed = run.nodes.find((node) => node.status === 'failed' && node.kind !== 'phase');
    const { retryStep } = script;
    if (failed && retryStep) return () => retryStep(failed.id);
    if (act && isWorkflowRunTerminal(run.status) && run.actions.includes('retry')) return () => act('retry');
    if (!run.multiModel || !multi || isCallerReadOnly(run.multiModel.callerNodeId, place, projects)) return undefined;
    const again = runActions(run.multiModel, { busy: !!pending }).retry;
    return again && !again.disabled ? multi.retryRun : undefined;
  }
}
