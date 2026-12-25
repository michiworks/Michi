import { useEffect, useId, useRef, useState } from 'react';
import { ChatIcon, CheckIcon, ChevronRightIcon, ClockIcon, CloseIcon, EditIcon, MoreIcon, PlayIcon, StopIcon, TrashIcon } from '../icons';
import type { ScheduledJobDto, ScheduledJobRunDto } from 'michi-shared';
import { ModalShell } from '../../ui/ModalShell';
import { Button, Switch } from '../../ui/controls';
import { AskBar } from '../AskBar';
import { FoldLine } from '../FoldLine';
import { listScheduledJobRuns } from '../../../services/api/scheduledJobs';
import { PERMISSION_CHOICES } from '../ComposerPermissionControl';
import { SCHEDULED_ONLY_KEPT_DAYS, SCHEDULED_ONLY_RETENTION } from 'michi-shared';
import { TrashIconButton } from '../pages/TrashControls';
import { useRuntimeLabel } from '../../../state/skillCatalog';
import { useScheduledJobRead } from '../../../state/scheduledRunNotice';
import {
  RUN_STATUS_LABELS,
  describeSchedule,
  formatDateTime,
  formatDuration,
  relativeTime,
  runStatusTone,
} from './scheduleModel';

/**
 * A run's status in the shapes of the status family (ST-19), so it reads
 * without colour (UX-ST-07): a dot, the failure's ×, a hollow ring for a
 * skipped run, the stopped square for cancellation or interruption.
 * A run that started late wears a ring around its mark.
 *
 * `summary` is the list's one mark for a job's last run (owner
 * 2026-12-23): a muted ✓ for a run that went well, an amber dot for one that
 * failed, beside the words "Needs you". A job's own runs (its detail, a run's
 * page, the row's strip of recent runs) keep the dot and the ×.
 */
export function StatusDot({ status, skipped = false, late = false, summary = false }: {
  status: ScheduledJobRunDto['status'] | null; skipped?: boolean; late?: boolean; summary?: boolean;
}) {
  const tone = skipped ? 'muted' : runStatusTone(status);
  const failed = tone === 'error';
  const stopped = status === 'cancelled' || status === 'interrupted';
  const done = summary && tone === 'ok';
  const mark = skipped ? 'skipped' : failed ? (summary ? 'needs-you' : 'failed') : stopped ? 'stopped' : done ? 'done' : undefined;
  return (
    <span className={tone === 'active' ? 'sched-status-dot term-dot-i--run' : 'sched-status-dot'} data-tone={tone} data-mark={mark}
      data-late={late || undefined} aria-hidden="true">
      {failed && !summary && <CloseIcon size={8} />}
      {stopped && !skipped && <StopIcon size={11} filled />}
      {done && <CheckIcon size="sm" />}
    </span>
  );
}

const RUN_BLOCKED_HINT = 'Confirm the previous execution has stopped first';

/** What an open job shows and does, in the dialog and in the cell alike. */
interface JobDetailProps {
  job: ScheduledJobDto;
  workspaceName: string;
  /** The backend skips the job's runs until the workspace is unarchived. */
  workspaceArchived?: boolean;
  now: number;
  busy: boolean;
  runBlocked?: boolean;
  onClose: () => void;
  onEdit: () => void;
  onRunNow: () => void;
  onCancelRun: () => void;
  onOpenRun: (run: ScheduledJobRunDto) => void;
}

/** The job's runs, read again when one starts or ends. */
function useJobRuns(job: ScheduledJobDto) {
  return useScheduledJobRead(job.id, job.id, listScheduledJobRuns, 'Could not load runs', {
    refreshKey: `${job.activeRunId ?? ''}:${job.lastRunAt ?? ''}`,
  });
}

/** Why the job has no next run, or null when it has one. */
function noNextRun(job: ScheduledJobDto, workspaceArchived: boolean): string | null {
  if (workspaceArchived && job.enabled && !job.autoPaused) return 'Workspace archived';
  if (job.nextRunAt) return null;
  return job.autoPaused ? 'Paused after repeated failures' : job.enabled ? 'No upcoming run' : 'Paused';
}

/** The runs, each with its result, and the note on how long Scheduled-only runs are kept. */
function JobRuns({ job, runs, error, now, onOpenRun }: {
  job: ScheduledJobDto;
  runs: ScheduledJobRunDto[] | null | undefined;
  error: string | null | undefined;
  now: number;
  onOpenRun: (run: ScheduledJobRunDto) => void;
}) {
  return (
    <>
      <h3>Runs <span>{runs ? runs.length : ''}</span></h3>
      {error && <p className="sched-detail-error" role="alert">{error}</p>}
      {!runs && !error && <div className="sched-loading" role="status" aria-label="Loading runs"><span /><span /></div>}
      {runs && runs.length === 0 && <p className="sched-detail-empty">No runs yet. Use Run now to try it.</p>}
      {runs && runs.length > 0 && (
        <ul className="sched-runs">
          {runs.map((run) => (
            <li key={run.id}>
              <button type="button" className="sched-run" disabled={!run.nodeId} onClick={() => onOpenRun(run)}
                aria-label={`${RUN_STATUS_LABELS[run.status]} run from ${formatDateTime(run.startedAt, now)}${run.nodeId ? run.scheduledOnly ? ', open run' : ', open thread' : ''}`}>
                <StatusDot status={run.status} />
                <span className="sched-run-main">
                  <span className="sched-run-title">
                    {RUN_STATUS_LABELS[run.status]}
                    <span className="sched-run-meta">
                      {formatDateTime(run.startedAt, now)} · {formatDuration(run.startedAt, run.finishedAt, now)}{run.trigger === 'manual' ? ' · manual' : ''}
                    </span>
                  </span>
                  {(run.summary || run.error) && <span className="sched-run-summary">{run.status === 'succeeded' ? run.summary : run.error ?? run.summary}</span>}
                </span>
                {run.nodeId && <span className="sched-run-open"><ChatIcon aria-hidden="true" /><ChevronRightIcon aria-hidden="true" /></span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {job.visibility === 'scheduled' && (
        <p className="sched-detail-note">
          Runs open here, read-only. Michi keeps the latest {SCHEDULED_ONLY_RETENTION.maxRuns} runs from the past {SCHEDULED_ONLY_KEPT_DAYS} days,
          and always the latest {SCHEDULED_ONLY_RETENTION.minRuns}.
        </p>
      )}
    </>
  );
}

/** The job's settings, as the rows of the Details list. */
function JobSettings({ job, workspaceName }: { job: ScheduledJobDto; workspaceName: string }) {
  const runtime = useRuntimeLabel(job.workspaceId, job.runtimeId ?? undefined);
  const permission = PERMISSION_CHOICES.find((choice) => choice.mode === job.permissionMode)?.label ?? job.permissionMode;
  return (
    <>
      <dt>Workspace</dt><dd>{workspaceName}</dd>
      <dt>Agent</dt><dd>{runtime ? [runtime, job.modelId].filter(Boolean).join(' · ') : 'Default from Settings'}</dd>
      <dt>Run mode</dt><dd>{job.runMode === 'unattended' ? 'Unattended' : 'Interactive'}</dd>
      <dt>Permissions</dt><dd>{permission}</dd>
      <dt>Thread</dt><dd>{job.sessionMode === 'persistent' ? 'One ongoing thread' : 'New thread each run'}</dd>
      <dt>Runs show</dt><dd>{job.visibility === 'scheduled' ? 'Only in Scheduled' : 'In the workspace'}</dd>
      <dt>Notify</dt><dd>{job.notify ? 'When a run finishes' : 'Off'}</dd>
    </>
  );
}

/**
 * The job in a dialog over the Scheduled page: what a page too narrow for the
 * cell beside its list shows (Scheduled.tsx JOB_CELL_MIN_PAGE_WIDTH).
 */
export function ScheduledJobDetail({ job, workspaceName, workspaceArchived = false, now, busy, runBlocked = false, onClose, onEdit, onRunNow, onCancelRun, onDelete, onOpenRun }: JobDetailProps & {
  onDelete: () => void;
}) {
  const { data: runs, error } = useJobRuns(job);
  const next = noNextRun(job, workspaceArchived)
    ?? `${formatDateTime(job.nextRunAt!, now)} (${relativeTime(job.nextRunAt!, now)})`;
  // The job's settings and prompt wait under one line, below what it did.
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = useId();
  return (
    <ModalShell open onClose={onClose} title="Scheduled job" width={600} maxHeight="min(86vh, 820px)">
      <div className="sched-detail">
        <div className="sched-detail-scroll term-scrollbar">
          <div className="sched-detail-eyebrow"><ClockIcon aria-hidden="true" />{describeSchedule(job.schedule)}</div>
          <h2>{job.name}</h2>
          <dl>
            <dt>Next run</dt><dd>{next}</dd>
          </dl>
          {job.lastError && <p className="sched-detail-error" role="status">{job.lastError}</p>}
          <JobRuns job={job} runs={runs} error={error} now={now} onOpenRun={onOpenRun} />
          <div className="sched-detail-more">
            <FoldLine className="sched-detail-fold" lead={null} open={detailsOpen} onToggle={() => setDetailsOpen((open) => !open)}
              controls={detailsOpen ? detailsId : undefined}>
              Details
            </FoldLine>
            {detailsOpen && (
              <div id={detailsId}>
                <dl><JobSettings job={job} workspaceName={workspaceName} /></dl>
                <h3>Prompt</h3>
                <p className="sched-detail-prompt">{job.prompt}</p>
              </div>
            )}
          </div>
        </div>
        <footer>
          <div className="sched-detail-actions">
            {job.activeRunId
              ? <Button onClick={onCancelRun} disabled={busy}><StopIcon aria-hidden="true" />Stop run</Button>
              : <Button variant="primary" onClick={onRunNow} disabled={busy || runBlocked} title={runBlocked ? RUN_BLOCKED_HINT : undefined}><PlayIcon aria-hidden="true" />Run now</Button>}
            <Button onClick={onEdit} disabled={busy}><EditIcon aria-hidden="true" />Edit</Button>
          </div>
          <TrashIconButton icon={TrashIcon} tooltip="Delete job" aria-label={`Delete ${job.name}`} className="trash-danger" disabled={busy} onClick={onDelete} />
        </footer>
      </div>
    </ModalShell>
  );
}

/**
 * The job in a cell (owner 2026-12-23): beside the list on the desktop
 * (`layout: 'cell'`), in the list's place on a phone (`'page'`) and while a
 * desktop page is too narrow for both (`'solo'`, Scheduled.tsx). Top to
 * bottom: the icon row, the name, one line of when, the prompt, the runs, a
 * Details fold, and at the bottom the one line that asks Michi for a change.
 * The desktop's icon row is pencil, run, switch, ⋯ and close, at the top
 * right. A phone has the top bar's back for close, so its row is run, Edit,
 * switch and ⋯, under the prompt. Delete is in ⋯ (ScheduledJobMenu).
 */
export function ScheduledJobCell({ job, layout, workspaceName, workspaceArchived = false, now, busy, runBlocked = false, menuOpen, onClose, onEdit, onRunNow, onCancelRun, onToggle, onMenu, onOpenRun, onAsk }: JobDetailProps & {
  layout: 'cell' | 'solo' | 'page';
  menuOpen: boolean;
  onToggle: (enabled: boolean) => void;
  onMenu: (anchor: HTMLButtonElement) => void;
  /** Takes the line said at the bottom. Absent: no line (Michi is off, or the job is another machine's). */
  onAsk?: (text: string) => void;
}) {
  const { data: runs, error } = useJobRuns(job);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = useId();
  const cell = useRef<HTMLElement>(null);
  // The cell takes focus when a job opens in it, as the dialog did: Esc then closes it, and Tab starts at its actions.
  useEffect(() => { cell.current?.focus({ preventScroll: true }); }, [job.id]);
  const active = job.enabled && !job.autoPaused;
  const none = noNextRun(job, workspaceArchived);
  const when = none ?? (job.nextRunAt! <= now ? 'due now' : relativeTime(job.nextRunAt!, now));

  const edit = <TrashIconButton icon={EditIcon} tooltip="Edit" aria-label="Edit" disabled={busy} onClick={onEdit} />;
  const run = job.activeRunId
    ? <TrashIconButton icon={StopIcon} tooltip="Stop run" aria-label="Stop run" disabled={busy} onClick={onCancelRun} />
    : <TrashIconButton icon={PlayIcon} tooltip="Run now" blockedReason={runBlocked ? RUN_BLOCKED_HINT : undefined}
      aria-label="Run now" disabled={busy} onClick={onRunNow} />;
  const toggle = (
    <span className="sched-switch">
      <Switch on={active} disabled={busy} onChange={onToggle} aria-label={active ? 'Pause job' : 'Resume job'} />
    </span>
  );
  const more = <TrashIconButton icon={MoreIcon} tooltip="More actions" aria-label="More actions"
    aria-haspopup="menu" aria-expanded={menuOpen} disabled={busy} onClick={(event) => onMenu(event.currentTarget)} />;

  return (
    <section ref={cell} className="sched-cell sched-detail" data-layout={layout} data-ask-bar={onAsk ? '' : undefined} aria-label="Scheduled job" tabIndex={-1}>
      {layout !== 'page' && (
        <div className="sched-cell-head">
          {edit}{run}{toggle}{more}
          <TrashIconButton icon={CloseIcon} tooltip="Close" aria-label="Close" onClick={onClose} />
        </div>
      )}
      <div className="sched-cell-scroll term-scrollbar">
        <div className="sched-cell-body">
          <h2>{job.name}</h2>
          <p className="sched-cell-when">
            <span>{describeSchedule(job.schedule)}</span><span aria-hidden="true"> · </span><span>{when}</span>
          </p>
          <p className="sched-cell-prompt">{job.prompt}</p>
          {layout === 'page' && <div className="sched-cell-actions">{run}{edit}{toggle}{more}</div>}
          {job.lastError && <p className="sched-detail-error sched-cell-error" role="status">{job.lastError}</p>}
          <JobRuns job={job} runs={runs} error={error} now={now} onOpenRun={onOpenRun} />
          <div className="sched-detail-more">
            <FoldLine className="sched-detail-fold" lead={null} open={detailsOpen} onToggle={() => setDetailsOpen((open) => !open)}
              controls={detailsOpen ? detailsId : undefined}>
              Details
            </FoldLine>
            {detailsOpen && (
              <dl id={detailsId}>
                {/* The line of when says how soon; the date is here. */}
                {!none && <><dt>Next run</dt><dd>{formatDateTime(job.nextRunAt!, now)}</dd></>}
                <JobSettings job={job} workspaceName={workspaceName} />
              </dl>
            )}
          </div>
        </div>
        {/* Last in the scroller's flow: it sticks to the bottom and the job scrolls under it (askBar.css). */}
        {onAsk && <AskBar className="sched-cell-ask" hint="Change when or what" label="Change when or what" onSend={onAsk} />}
      </div>
    </section>
  );
}
