import { plural } from 'michi-shared';
import { ErrorDetails } from '../../ui/ErrorDetails';
import { ChangeCounts, RunChanges } from '../agentRuns/AgentRunControls';
import type { LocatedAgentRun } from '../agentRuns/agentRunSelectors';
import { hasWorktreeChanges, useRunChanges } from '../agentRuns/runChanges';

/** What a finished Run changed in its worktree, to read: the agent that started it brings the changes in. */
export function RunChangesSection({ resource }: { resource: LocatedAgentRun }) {
  return hasWorktreeChanges(resource) ? <Changes resource={resource} /> : null;
}

function Changes({ resource }: { resource: LocatedAgentRun }) {
  const entry = useRunChanges(resource);
  if (entry?.status === 'error') return <div role="alert" className="bgw-error">Couldn’t read the changes<ErrorDetails text={entry.error} /></div>;
  if (entry?.status !== 'ready') return null;
  const { value } = entry;
  if (value.files.length === 0) return null;
  return (
    <section className="bgw-changes" data-testid="background-work-changes" data-status={value.status} aria-label="Changes">
      <h3 className="bgw-section__title">Changes <span>{plural(value.files.length, 'file')} <ChangeCounts value={value} /></span></h3>
      <RunChanges value={value} />
    </section>
  );
}
