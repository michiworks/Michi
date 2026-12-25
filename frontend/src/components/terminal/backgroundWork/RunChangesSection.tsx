import { plural } from 'michi-shared';
import { confirmDialog } from '../../ui/ConfirmDialog';
import { Button } from '../../ui/controls';
import { ErrorDetails } from '../../ui/ErrorDetails';
import { ChangeCounts, RunChanges } from '../agentRuns/AgentRunControls';
import type { LocatedAgentRun } from '../agentRuns/agentRunSelectors';
import { changesWait, hasWorktreeChanges, settleRunChanges, useRunChanges } from '../agentRuns/runChanges';

/** What a finished Run changed in its worktree, with Apply and Discard while that is still to decide. */
export function RunChangesSection({ resource }: { resource: LocatedAgentRun }) {
  return hasWorktreeChanges(resource) ? <Changes resource={resource} /> : null;
}

function Changes({ resource }: { resource: LocatedAgentRun }) {
  const entry = useRunChanges(resource);
  if (entry?.status === 'error') return <div role="alert" className="bgw-error">Couldn’t read the changes<ErrorDetails text={entry.error} /></div>;
  if (entry?.status !== 'ready') return null;
  const { value, settling, error } = entry;
  if (value.files.length === 0) return null;
  const files = plural(value.files.length, 'file');
  const discard = async () => {
    if (await confirmDialog({
      title: 'Discard the changes?', message: 'Deletes the worktree and its changes. This can’t be undone.', confirmLabel: `Discard ${files}`,
    })) await settleRunChanges(resource, 'discard');
  };
  return (
    <section className="bgw-changes" data-testid="background-work-changes" data-status={value.status} aria-label="Changes">
      <h3 className="bgw-section__title">Changes <span>{files} <ChangeCounts value={value} /></span></h3>
      <RunChanges value={value} />
      {error && <div role="alert" className="bgw-error">{error}</div>}
      {changesWait(entry) && (
        <div className="bgw-changes__acts">
          <Button size="decision" variant="primary" busy={settling === 'apply'} busyLabel="Applying…" disabled={settling === 'discard'} onClick={() => { void settleRunChanges(resource, 'apply'); }}>Apply</Button>
          <Button size="decision" variant="ghost" busy={settling === 'discard'} busyLabel="Discarding…" disabled={settling === 'apply'} onClick={() => { void discard(); }}>Discard</Button>
        </div>
      )}
    </section>
  );
}
