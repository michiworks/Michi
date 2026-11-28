import type { AgentRunDtoV1 } from 'michi-shared';

/** Computed by the host from the Run's lease. Worker-submitted results cannot supply a commit. */
export type RunGitHandoff =
  | { status: 'ready'; commitId: string }
  | { status: 'no_changes' | 'applied' | 'discarded' }
  | { status: 'review_only' | 'unavailable'; reason: string; worktreePath?: string };

export type ResolveRunGitHandoff = (run: AgentRunDtoV1) => Promise<RunGitHandoff | null>;

interface HandoffRecipient {
  ownerUserId: string;
  workspaceId: string;
  parentNodeId?: string | null;
  parentRunId?: string | null;
}

/** A Watch may include another chat's Runs. Check the actual recipient for each member. */
export function parentGitHandoff(run: AgentRunDtoV1, recipient: HandoffRecipient, resolve?: ResolveRunGitHandoff) {
  if (!resolve || run.ownerUserId !== recipient.ownerUserId || run.workspaceId !== recipient.workspaceId) return null;
  const parent = recipient.parentNodeId
    ? !run.parentRunId && run.parentNodeId === recipient.parentNodeId
    : recipient.parentRunId && run.parentRunId === recipient.parentRunId;
  return parent ? resolve(run) : null;
}

export function describeGitHandoff(handoff: RunGitHandoff): string {
  switch (handoff.status) {
    case 'ready': return `Review with git show ${handoff.commitId}. To integrate the changes, use git cherry-pick ${handoff.commitId} in the checkout where you are assembling the work.`;
    case 'no_changes': return 'The Run made no Git changes.';
    case 'applied': return 'The Run’s changes were already applied.';
    case 'discarded': return 'The Run’s changes were discarded.';
    default: return [handoff.reason, handoff.worktreePath && `Worktree for inspection: ${handoff.worktreePath}`].filter(Boolean).join('\n');
  }
}
