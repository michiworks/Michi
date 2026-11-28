import { requestAgentOwnerOrNull } from '../agentOwner';
import { callerWorkflowLibrary } from './callerLibrary';
import { scriptWorkflowsFeature } from './featureGate';
import { listWorkflowTemplates } from './library';
import { isWorkflowTrusted } from './trust';

/** The chat that calls list_workflows: its owner and workspace, from the session binding. */
export interface ListWorkflowsCaller {
  ownerUserId: string | null | undefined;
  workspaceId: string | null | undefined;
}

/**
 * list_workflows (agents/builtinTools.ts), on every runtime: the templates
 * `/name` and run_workflow reach from this chat, one per name (the repo's
 * wins over the personal one, which wins over Michi's), with whether the user
 * trusted the file as it is now. Offered only while Settings › Experimental ›
 * Workflows is on; a session that kept it from before answers that it is off.
 */
export function listWorkflowsTool(caller: ListWorkflowsCaller): { content: Array<{ type: 'text'; text: string }>; isError?: boolean } {
  const fail = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true });
  if (!scriptWorkflowsFeature.isEnabled()) return fail('Workflows are off: Settings › Experimental › Workflows turns them on.');
  const owner = requestAgentOwnerOrNull(caller.ownerUserId);
  if (!owner) return fail('This conversation has no user, so it has no workflows.');
  const { roots, trust } = callerWorkflowLibrary(owner, caller.workspaceId);
  const workflows = listWorkflowTemplates(roots)
    .filter((template) => !template.shadowedBy)
    .map((template) => ({
      name: template.name,
      source: template.source,
      whenToUse: template.whenToUse ?? template.description ?? '',
      trusted: isWorkflowTrusted(trust, template),
    }));
  return { content: [{ type: 'text' as const, text: JSON.stringify({ workflows }) }] };
}
