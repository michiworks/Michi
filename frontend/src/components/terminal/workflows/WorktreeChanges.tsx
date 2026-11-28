import React from 'react';
import { plural, type WorkflowChangesDto } from 'michi-shared';
import './workflowScript.css';

/**
 * What a script run's writing steps changed in their worktrees, once it
 * ended (U12): the files with their added and removed lines, and one Apply
 * that puts every worktree into this checkout together. A step whose
 * changes conflict is listed with its files and left out; the rest still go
 * in. Review diff opens the changes; Discard drops the worktrees. The chat
 * card says it in one line (`compact`); the drawer card and the pane show
 * the box. Without a command the box still shows what changed.
 */

export interface WorktreeChangeCommands {
  apply?: () => void;
  discard?: () => void;
  reviewDiff?: () => void;
}

function fileCount(changes: WorkflowChangesDto): number {
  return changes.files.length + (changes.moreFiles?.count ?? 0);
}

/** "14 files in 14 worktrees". */
function filesIn(changes: WorkflowChangesDto): string {
  return `${plural(fileCount(changes), 'file')} in ${plural(changes.worktrees, 'worktree')}`;
}

/** The chat card's line: what changed and whether it is in this checkout. */
export function worktreeChangesLine(changes: WorkflowChangesDto): string {
  const conflicts = changes.conflicts?.length ?? 0;
  switch (changes.status) {
    case 'pending': return `${plural(fileCount(changes), 'file')} changed in ${plural(changes.worktrees, 'worktree')} · not applied yet`;
    case 'applied': return `Applied ${plural(fileCount(changes), 'file')} to this checkout`;
    case 'discarded': return `Discarded the changes in ${plural(changes.worktrees, 'worktree')}`;
    case 'conflict': return `Applied to this checkout · ${plural(conflicts, 'step')} left out with conflicts`;
  }
}

function heading(changes: WorkflowChangesDto): string {
  switch (changes.status) {
    case 'pending': return `Changes · ${filesIn(changes)} · not applied`;
    case 'applied': return `Applied · ${plural(fileCount(changes), 'file')} in this checkout`;
    case 'discarded': return `Discarded · ${filesIn(changes)}`;
    case 'conflict': return `Applied, except ${plural(changes.conflicts?.length ?? 0, 'conflict')}`;
  }
}

export function WorktreeChanges({ changes, commands, pending, stepName }: {
  changes: WorkflowChangesDto;
  commands?: WorktreeChangeCommands;
  /** apply or discard in flight. */
  pending?: 'apply' | 'discard';
  /** A conflict's step by its node id, for "migrate invoice.ts: src/billing/invoice.ts". */
  stepName?: (nodeId: string) => string | undefined;
}) {
  const busy = !!pending;
  const open = changes.status === 'pending';
  const hasActions = !!commands && (open ? !!(commands.apply || commands.discard || commands.reviewDiff) : !!commands.reviewDiff && changes.status !== 'discarded');
  return (
    <section className="wf-changes" data-testid="workflow-changes" data-status={changes.status} aria-label="Changes from this workflow">
      <div className="wf-changes-head">{heading(changes)}</div>
      {changes.files.length > 0 && (
        <ul className="wf-changes-files" aria-label="Changed files">
          {changes.files.map((file) => (
            <li key={file.path}>
              <span className="wf-changes-path" title={file.path}>{file.path}</span>
              <span className="wf-changes-add">+{file.added}</span>
              <span className="wf-changes-del">−{file.removed}</span>
            </li>
          ))}
          {changes.moreFiles && (
            <li>
              <span className="wf-changes-path wf-changes-more">{changes.moreFiles.count} more</span>
              <span className="wf-changes-add">+{changes.moreFiles.added}</span>
              <span className="wf-changes-del">−{changes.moreFiles.removed}</span>
            </li>
          )}
        </ul>
      )}
      {changes.conflicts && changes.conflicts.length > 0 && (
        <ul className="wf-changes-conflicts" aria-label="Left out with conflicts" data-testid="workflow-change-conflicts">
          {changes.conflicts.map((conflict) => (
            <li key={conflict.agentRunId}>
              <span className="wf-changes-conflict-step">{(conflict.nodeId && stepName?.(conflict.nodeId)) ?? conflict.agentRunId}</span>
              <span className="wf-changes-conflict-files">{conflict.files.join(', ') || 'conflicting changes'}</span>
            </li>
          ))}
        </ul>
      )}
      {open && (
        <p className="wf-changes-note">
          Apply puts all {plural(changes.worktrees, 'worktree')} into this checkout together. A step that conflicts is listed and left out; the rest still go in.
        </p>
      )}
      {changes.status === 'conflict' && (
        <p className="wf-changes-note">The steps above stay in their worktrees. Resolve them by hand, or review the diff.</p>
      )}
      {hasActions && commands && (
        <div className="wf-changes-actions">
          {open && commands.apply && (
            <button type="button" className="workflow-card-btn" data-variant="go" disabled={busy} aria-busy={pending === 'apply' || undefined} onClick={commands.apply}>
              {pending === 'apply' ? 'Applying…' : 'Apply to this checkout'}
            </button>
          )}
          {commands.reviewDiff && <button type="button" className="workflow-card-btn" disabled={busy} onClick={commands.reviewDiff}>Review diff</button>}
          {open && commands.discard && (
            <button type="button" className="workflow-card-btn" data-variant="reject" disabled={busy} aria-busy={pending === 'discard' || undefined} onClick={commands.discard}>
              {pending === 'discard' ? 'Discarding…' : 'Discard'}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
