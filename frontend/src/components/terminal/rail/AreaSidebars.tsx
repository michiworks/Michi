import { signInWords } from '../scheduled/jobRowNote';
import { SPINNER_DELAY_MS } from '../../../motion/tokens';
import { GlyphSwap } from '../agentBlockMotion';
import React, { useMemo } from 'react';
import { useChatProjects } from '../../../state/chatStore';
import { useScheduledJobs } from '../scheduled/useScheduledJobs';
import { remoteConnectionIdsOf } from '../../../config/backendConnections';
import { entityConnectionId } from '../../../config/backendIdentity';
import { useVisibleRemoteRecoveryIssues } from '../../../state/remoteRecovery';
import { useBackendConnections } from '../../../state/useBackendConnections';
import { remoteMachineName } from '../../WorkspaceLocation';
import { describeSchedule, NEEDS_YOU_LABEL, needsYouReason, RUN_STATUS_LABELS, runStatusTone } from '../scheduled/scheduleModel';
import { Button } from '../../ui/controls';
import { useMetaAgentOverview } from '../../../state/metaAgent/useMetaAgentOverview';
import { SidebarScroller } from '../SidebarScroller';
import { ClockIcon, SpinnerIcon } from '../icons';
import { SkeletonList, useElapsed } from '../../ui/Loading';

export function ScheduledJobGlyph({ runId }: { runId?: string | null }) {
  const [initialRun] = React.useState(runId);
  const elapsed = useElapsed(runId && initialRun !== runId ? SPINNER_DELAY_MS : null, runId);
  const running = !!runId && (initialRun === runId || elapsed);
  return <GlyphSwap glyph={running ? 'running' : 'idle'} justify="center">
    {running ? <SpinnerIcon className="area-side__spin" /> : <ClockIcon />}
  </GlyphSwap>;
}

function rowKeys(action: () => void) {
  return (event: React.KeyboardEvent) => {
    if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault();
    action();
  };
}

/**
 * Scheduled area sidebar: every ordinary job. Pages upkeep's per-workspace
 * managed maintenance jobs run when conversations go quiet, not on a
 * schedule, so they are not listed (Q8).
 */
export function ScheduledSidebar({ selectedJobId, onSelectJob, onNavigate }: {
  selectedJobId: string | null;
  onSelectJob: (jobId: string) => void;
  /** After a row opened its page in the main column. */
  onNavigate?: () => void;
}) {
  const descriptionId = React.useId();
  const { projects } = useChatProjects();
  const remoteConnectionIds = useMemo(() => remoteConnectionIdsOf(projects.filter((project) => !project.deletedAt && !project.system)), [projects]);
  const { jobs, loading, error, unavailable, refresh } = useScheduledJobs(remoteConnectionIds);
  const connections = useBackendConnections();
  const recoveryIssues = useVisibleRemoteRecoveryIssues();
  const overview = useMetaAgentOverview();
  const names = useMemo(() => new Map(projects.map((project) => [project.id, project.name] as const)), [projects]);
  const managed = overview.kind === 'ready' ? overview.overview.managedJobIds : undefined;
  // An unreachable machine's jobs are not listed from what it last showed.
  const sorted = useMemo(() => {
    const hidden = new Set(managed ?? []);
    const offline = new Set(recoveryIssues.map((issue) => issue.connectionId));
    return jobs.filter((job) => !hidden.has(job.id) && !offline.has(entityConnectionId(job.id))).sort((a, b) => a.name.localeCompare(b.name));
  }, [jobs, managed, recoveryIssues]);
  // A failed refresh keeps the jobs already listed; the Scheduled page says why.
  const failed = !!error && !unavailable;
  const empty = !loading && !failed && !unavailable && sorted.length === 0;
  return (
    <div className="area-side scheduled-side" aria-label="Scheduled jobs">
      <SidebarScroller className="area-side__grow">
        <div className="area-side__section">Scheduled</div>
        {loading && jobs.length === 0 && <SkeletonList variant="side" label="Loading jobs…" />}
        {unavailable && <div className="area-side__note">This Michi server does not run scheduled jobs.</div>}
        {failed && (
          <div className="area-side__note" data-state="failed" role="status">
            <span>Couldn’t load jobs.</span>
            <Button size="sm" variant="ghost" onClick={() => { void refresh(); }}>Retry</Button>
          </div>
        )}
        {empty && <div className="area-side__note" data-state="empty">No scheduled jobs yet.</div>}
        {sorted.map((job) => {
          const current = job.id === selectedJobId;
          const select = () => { onSelectJob(job.id); onNavigate?.(); };
          const paused = !job.enabled || job.autoPaused;
          // The glyph already spins for a run in progress; the word is for the last finished one (a word, not a dot alone: UX-ST-07).
          const lastFailed = !job.activeRunId && runStatusTone(job.lastStatus) === 'error';
          const signIn = lastFailed ? signInWords(job, null) : null;
          // A failed last run is named by what it asks of the user (owner 2026-12-23); opening the job says how it failed.
          const needsYou = lastFailed && !signIn;
          return (
            <div className="area-side__item" key={job.id}>
              <div className="area-side__row is-strong" role="button" tabIndex={0} aria-current={current ? 'true' : undefined} onClick={select} onKeyDown={rowKeys(select)}
                data-paused={paused ? '' : undefined} aria-label={job.name} aria-describedby={`${descriptionId}-${job.id}`}>
                <ScheduledJobGlyph runId={job.activeRunId} />
                <span className="area-side__text">
                  <span className="area-side__label">{job.name}</span>
                  <span className="area-side__sub" id={`${descriptionId}-${job.id}`}>
                    {lastFailed && job.lastStatus && <>
                      <span className="scheduled-side__failed" data-sign-in={signIn ? '' : undefined} data-needs-you={needsYou ? '' : undefined}>
                        {signIn ?? (needsYou ? <>{NEEDS_YOU_LABEL}<span className="sr-only">: {needsYouReason(job.lastStatus)}</span></> : RUN_STATUS_LABELS[job.lastStatus])}
                      </span>{' · '}
                    </>}
                    {[paused ? 'Paused' : describeSchedule(job.schedule), names.get(job.workspaceId), remoteMachineName(entityConnectionId(job.id), connections)].filter(Boolean).join(' · ')}
                  </span>
                </span>
              </div>
            </div>
          );
        })}
      </SidebarScroller>
    </div>
  );
}
