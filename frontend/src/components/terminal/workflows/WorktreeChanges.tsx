import { BusyLabel, Button } from '../../ui/controls';
import { plural, type WorkflowChangesDto } from 'michi-shared';
import { confirmDialog } from '../../ui/ConfirmDialog';
import '../backgroundWork/workControls.css';
import './workflowScript.css';

/**
 * What a script run's writing steps changed in their worktrees, once it
 * ended (U12): the files with their added and removed lines, and one Apply
 * that puts every worktree into this checkout together. A step whose
 * changes conflict is listed with its files and left out; the rest still go
 * in. Review diff opens the changes; Discard drops the worktrees. A finished
 * run's row in the chat says it in a few words (`worktreeChangesLine`) and
 * opens to the same files and commands (`inChat`: no box, and no heading, as
 * the row says it); the drawer card and the pane show the box. Without a
 * command the files still show.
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

/** The chat row's words after the run's name: what changed and whether it is in this checkout. */
export function worktreeChangesLine(changes: WorkflowChangesDto): string {
  const files = plural(fileCount(changes), 'file');
  switch (changes.status) {
    case 'pending': return `${files}, not applied yet`;
    case 'applied': return `${files}, applied`;
    case 'discarded': return `${files}, discarded`;
    case 'conflict': return `applied, ${plural(changes.conflicts?.length ?? 0, 'step')} left out with conflicts`;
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

/** One command: the drawer's card button, or the conversation's own. */
function Action({ inChat, look, busy = false, busyLabel, disabled, onClick, children }: {
  inChat: boolean;
  look?: 'go' | 'reject';
  busy?: boolean;
  busyLabel?: string;
  disabled: boolean;
  onClick: () => void;
  children: string;
}) {
  if (inChat) {
    return (
      <Button size="decision" variant={look === 'go' ? 'primary' : look === 'reject' ? 'ghost' : 'secondary'} busy={busy} busyLabel={busyLabel} disabled={disabled && !busy} onClick={onClick}>
        {children}
      </Button>
    );
  }
  return (
    <button type="button" className="workflow-card-btn" data-variant={look} disabled={disabled} aria-busy={busy || undefined} onClick={onClick}>
      {busyLabel ? <BusyLabel busy={busy} label={busyLabel}>{children}</BusyLabel> : children}
    </button>
  );
}

export function WorktreeChanges({ changes, commands, pending, stepName, inChat = false }: {
  changes: WorkflowChangesDto;
  commands?: WorktreeChangeCommands;
  /** apply or discard in flight. */
  pending?: 'apply' | 'discard';
  /** A conflict's step by its node id, for "migrate invoice.ts: src/billing/invoice.ts". */
  stepName?: (nodeId: string) => string | undefined;
  /** In an opened row of the conversation: its look, and no words the row already says. */
  inChat?: boolean;
}) {
  const busy = !!pending;
  const open = changes.status === 'pending';
  const hasActions = !!commands && (open ? !!(commands.apply || commands.discard || commands.reviewDiff) : !!commands.reviewDiff && changes.status !== 'discarded');
  const discard = async () => {
    if (await confirmDialog({
      title: 'Discard the changes?',
      message: `Deletes the ${plural(changes.worktrees, 'worktree')} and ${changes.worktrees === 1 ? 'its' : 'their'} changes. This can’t be undone.`,
      confirmLabel: `Discard ${plural(fileCount(changes), 'file')}`,
    })) commands?.discard?.();
  };
  return (
    <section className={inChat ? 'wf-changes wf-changes--chat' : 'wf-changes'} data-testid="workflow-changes" data-status={changes.status} aria-label="Changes from this workflow">
      {!inChat && <div className="wf-changes-head">{heading(changes)}</div>}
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
          {inChat ? 'A step that conflicts is left out and listed here.'
            : `Apply puts all ${plural(changes.worktrees, 'worktree')} into this checkout together. A step that conflicts is listed and left out; the rest still go in.`}
        </p>
      )}
      {changes.status === 'conflict' && (
        <p className="wf-changes-note">The steps above stay in their worktrees. Resolve them by hand, or review the diff.</p>
      )}
      {hasActions && commands && (
        <div className="wf-changes-actions">
          {open && commands.apply && (
            <Action inChat={inChat} look="go" busy={pending === 'apply'} busyLabel="Applying…" disabled={busy} onClick={commands.apply}>Apply to this checkout</Action>
          )}
          {commands.reviewDiff && <Action inChat={inChat} disabled={busy} onClick={commands.reviewDiff}>Review diff</Action>}
          {open && commands.discard && (
            <Action inChat={inChat} look="reject" busy={pending === 'discard'} busyLabel="Discarding…" disabled={busy} onClick={() => { void discard(); }}>Discard…</Action>
          )}
        </div>
      )}
    </section>
  );
}
