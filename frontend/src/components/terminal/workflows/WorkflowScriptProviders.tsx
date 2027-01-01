import React, { useMemo } from 'react';
import type { WorkflowTemplateSummaryV1 } from 'michi-shared';
import { backendConnectionIdForWorkspace, LOCAL_BACKEND_CONNECTION_ID } from '../../../config/backendConnections';
import { getWorkflowTemplate, listWorkflowTemplates } from '../../../services/api/workflowScripts';
import { useOptionalChatActions } from '../../../state/chatStore';
import { useOptionalWorkflowDomain, workflowRunKey } from '../../../state/workflowDomain';
import { noteWorkflowScriptsAnswer } from '../../../state/workflowScriptsAvailability';
import {
  WorkflowLibraryContext,
  WorkflowScriptCommandsContext,
  type WorkflowLibraryEntry,
  type WorkflowLibrarySource,
  type WorkflowScriptCommandSource,
} from './workflowScriptCommands';

/**
 * The script-workflow commands the cards offer (WorkflowScriptCommandsContext)
 * and Settings › Workflows' library (WorkflowLibraryContext), carried out
 * through the workflow domain: Save as /name (POST /workflows/save), Apply
 * and Discard of an ended run's worktrees, a wait's Check now and Stop
 * waiting, Review diff opening the Review pane on this checkout; the
 * library's list, the script to review, trust and revoke.
 */

function connectionOf(workspaceId: string | null): string {
  return workspaceId ? backendConnectionIdForWorkspace(workspaceId) : LOCAL_BACKEND_CONNECTION_ID;
}

/** A template as the library page lists it. */
function libraryEntry(template: WorkflowTemplateSummaryV1): WorkflowLibraryEntry {
  return {
    name: template.name,
    description: template.description ?? template.whenToUse ?? '',
    ...(template.whenToUse ? { whenToUse: template.whenToUse } : {}),
    relPath: template.relPath,
    source: template.source,
    ...(template.shadowedBy ? { shadowed: true } : {}),
    trust: template.trusted ? 'trusted' : template.trust ? 'changed' : 'untrusted',
    ...(template.trust ? { trustId: template.trust.id } : {}),
    sha256: template.sha256,
    ...(template.shape ? { shape: template.shape } : {}),
  };
}

/**
 * The whole file as a unified diff of additions. The backend keeps only the
 * trusted version's sha256, not its text, so a changed file is reviewed whole.
 */
export function wholeScriptDiff(relPath: string, script: string): string {
  const lines = script.replace(/\n$/, '').split('\n');
  return [`--- /dev/null`, `+++ b/${relPath}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)].join('\n');
}

export function WorkflowScriptProviders({ children }: { children: React.ReactNode }) {
  const domain = useOptionalWorkflowDomain();
  const chat = useOptionalChatActions();
  const openReviewPane = chat?.openReviewPane;

  const commands = useMemo<WorkflowScriptCommandSource | null>(() => {
    if (!domain) return null;
    const openReview = openReviewPane ? () => { openReviewPane(); } : undefined;
    return {
      commandsFor: (identity) => ({
        save: (source) => {
          const run = domain.store.getState().runs[workflowRunKey(identity)]?.value;
          if (run?.save) void domain.save(identity, { workspaceId: run.workspaceId, name: run.save.name, source });
        },
        apply: () => { void domain.changes(identity, 'apply'); },
        discard: () => { void domain.changes(identity, 'discard'); },
        // The Review pane reads this window's own checkout, where Apply puts the changes.
        ...(openReview && identity.backendConnectionId === LOCAL_BACKEND_CONNECTION_ID ? { reviewDiff: openReview } : {}),
        checkWait: (nodeId) => { void domain.wait(identity, 'check_wait', nodeId); },
        stopWait: (nodeId) => { void domain.wait(identity, 'stop_wait', nodeId); },
      }),
    };
  }, [domain, openReviewPane]);

  const library = useMemo<WorkflowLibrarySource | null>(() => {
    if (!domain) return null;
    return {
      list: async (workspaceId) => {
        const connectionId = connectionOf(workspaceId);
        try {
          const templates = await listWorkflowTemplates(connectionId, workspaceId);
          if (!templates) throw new Error('This backend did not answer with its workflows');
          return templates.map(libraryEntry);
        } catch (error) {
          noteWorkflowScriptsAnswer(connectionId, error);
          throw error;
        }
      },
      review: async (entry, workspaceId) => {
        const template = await getWorkflowTemplate(connectionOf(workspaceId), entry.source, entry.name, workspaceId);
        return { diff: wholeScriptDiff(template.relPath, template.script), sha256: template.sha256, whole: true };
      },
      trust: (entry, workspaceId, sha256) => domain.trust(connectionOf(workspaceId), workspaceId, { source: entry.source, name: entry.name, sha256 }),
      revoke: async (entry, workspaceId) => {
        if (entry.trustId) await domain.revoke(connectionOf(workspaceId), entry.trustId);
      },
    };
  }, [domain]);

  return (
    <WorkflowScriptCommandsContext.Provider value={commands}>
      <WorkflowLibraryContext.Provider value={library}>{children}</WorkflowLibraryContext.Provider>
    </WorkflowScriptCommandsContext.Provider>
  );
}
