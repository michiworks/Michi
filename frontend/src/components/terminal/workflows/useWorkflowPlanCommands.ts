import { useMemo } from 'react';
import { replaceWorkflowRole } from 'michi-shared';
import type { AgentResourceIdentity } from '../../../state/agentIdentity';
import { useOptionalWorkflowDomain, workflowRunKey } from '../../../state/workflowDomain';
import type { WorkflowPlanCommands } from './WorkflowPlanCard';

/**
 * A script plan's commands on /workflow-scripts/:runId: Start at the
 * revision the card shows, Cancel, and a model swap as Michi's own edit of
 * the script's meta (the role's runtime and model rewritten in place, U15),
 * sent over the same revision. The plan card uses them all; the compare
 * skin only Start and Cancel (its plan edits are the Compare's own route).
 */
export function useWorkflowPlanCommands(identity: AgentResourceIdentity): WorkflowPlanCommands | null {
  const domain = useOptionalWorkflowDomain();
  return useMemo(() => (domain ? {
    start: (expectedRevision) => domain.start(identity, expectedRevision),
    cancel: () => { void domain.cancel(identity); },
    replaceRole: (role, pick) => {
      const plan = domain.store.getState().runs[workflowRunKey(identity)]?.value.scriptPlan;
      const script = plan?.script ? replaceWorkflowRole(plan.script, role, pick) : null;
      if (!plan || !script) {
        void domain.perform(identity, 'edit', () => Promise.reject(new Error(`Michi couldn’t change ${role} in this script. Ask the agent to change it.`)));
        return;
      }
      void domain.edit(identity, script, plan.planRevision);
    },
  } : null), [domain, identity]);
}
