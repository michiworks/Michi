/**
 * The workflow library a chat reaches: its workspace's (when it is the
 * owner's own), its owner's and Michi's, with the owner's trust of them.
 * list_workflows lists it, and `/name` and run_workflow run the template that
 * wins a name there (repo over personal over built-in), the one the / menu
 * lists.
 */
import { WORKFLOW_SCRIPT_SOURCES } from 'michi-shared';
import { workspaceOwnerMatches } from '../agentOwner';
import { getWorkspace } from '../dbRepository';
import type { WorkflowTemplateSource } from './executors';
import { readWorkflowTemplate, workflowLibraryRoots, type WorkflowLibraryRoots, type WorkflowTemplateFile } from './library';
import type { WorkflowRecipe } from './service';
import { isWorkflowTrusted, listWorkflowTrust, trustFor, type WorkflowTrustRecord } from './trust';

export interface CallerWorkflowLibrary {
  roots: WorkflowLibraryRoots;
  /** The chat's workspace when it is the owner's; null leaves the repo source out. */
  workspaceId: string | null;
  trust: WorkflowTrustRecord[];
}

export function callerWorkflowLibrary(ownerUserId: string, workspaceId: string | null | undefined): CallerWorkflowLibrary {
  const workspace = workspaceId ? getWorkspace(workspaceId, ownerUserId) : null;
  const own = workspace && workspaceOwnerMatches(workspace.owner_user_id ?? null, ownerUserId) ? workspace : null;
  return { roots: workflowLibraryRoots(own, ownerUserId), workspaceId: own?.id ?? null, trust: listWorkflowTrust(ownerUserId, own?.id ?? null) };
}

/** The template that runs by `name` in this library, with whether its current version is trusted; null when no source has it. */
export function findWorkflowTemplate(library: CallerWorkflowLibrary, name: string): (WorkflowTemplateFile & { trusted: boolean }) | null {
  for (const source of WORKFLOW_SCRIPT_SOURCES) {
    const template = readWorkflowTemplate(library.roots, source, name);
    if (template) return { ...template, trusted: isWorkflowTrusted(library.trust, template) };
  }
  return null;
}

/** workflow(name) in a run: the template that wins the name in the library of the run's owner and workspace, as /name finds it. */
export const callerWorkflowTemplates: WorkflowTemplateSource = {
  read: async (run, name) => {
    const template = findWorkflowTemplate(callerWorkflowLibrary(run.ownerUserId, run.workspaceId), name);
    return template ? { source: template.script, librarySource: template.source, sha256: template.sha256 } : null;
  },
};

/** run_workflow and /name: the template that wins `name` in the chat's library, with whether this version is trusted; null when none has it. */
export function callerWorkflowRecipe(ownerUserId: string, workspaceId: string, name: string): WorkflowRecipe | null {
  const library = callerWorkflowLibrary(ownerUserId, workspaceId);
  const template = findWorkflowTemplate(library, name);
  if (!template) return null;
  const changed = !template.trusted && !!trustFor(library.trust, template);
  return { name: template.name, source: template.source, script: template.script, trusted: template.trusted, sha256: template.sha256, ...(changed ? { changed } : {}) };
}
