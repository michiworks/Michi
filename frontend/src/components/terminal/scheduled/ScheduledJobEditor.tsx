import React from 'react';
import { AnimatePresence } from 'motion/react';
import { changeRuntimeProfile } from '../../../lib/runtimeProfile';
import { modelDisplayLabel } from '../../../lib/modelLabel';
import type { ResolvedNodeBinding } from '../../../state/nodeBindingResolution';
import { ComposerModelPicker } from '../ComposerModelPicker';
import { effortFraction, resolveComposerReasoning } from '../composerReasoning';
import type { PaneMenuAnchor } from '../PaneComposerToolbarLeft';
import { RuntimeTargetButton, type RuntimeTarget } from '../pages/settings/RuntimeTarget';
import type {
  ChatPermissionMode,
  ScheduledJobDto,
  ScheduledJobInput,
  ScheduledJobSessionMode,
  ScheduledJobVisibility,
  ScheduledJobRunMode,
} from 'michi-shared';
import { UNATTENDED_JOB_FIELDS, SCHEDULED_JOB_DEFAULTS, SCHEDULED_JOB_LIMITS, SCHEDULED_ONLY_KEPT_DAYS, SCHEDULED_ONLY_RETENTION } from 'michi-shared';
import { ModalShell } from '../../ui/ModalShell';
import { Button, Checkbox } from '../../ui/controls';
import { Radio } from '../pages/settings/controls';
import { createScheduledJob, previewScheduledJobSchedule, updateScheduledJob } from '../../../services/api/scheduledJobs';
import { applyWorkspaceCommands, fetchPersistenceCapabilities, supportsWorkspaceWrites } from '../../../services/api/persistence';
import { serializeWorkspaceRow } from '../../../state/workspacePersistenceRows';
import type { Project } from '../../../state/chatTypes';
import { PERMISSION_CHOICES } from '../ComposerPermissionControl';
import { catalogKey, useRuntimeProfileChoices } from '../agents/AgentRuntimeProfileFields';
import { useRuntimeFieldCatalog } from '../agents/useRuntimeFieldCatalog';
import {
  SCHEDULE_MODE_LABELS,
  WEEKDAY_LABELS,
  defaultScheduleDraft,
  draftToSchedule,
  formatDateTime,
  scheduleToDraft,
  timeZoneOptions,
  type ScheduleDraft,
  type ScheduleMode,
} from './scheduleModel';
import { backendConnectionIdForWorkspace, isLocalConnectionId, projectConnectionId } from '../../../config/backendConnections';
import { useBackendConnections } from '../../../state/useBackendConnections';
import { workspaceMachineLabel } from '../../WorkspaceLocation';

export interface JobFormValue {
  name: string;
  workspaceId: string;
  prompt: string;
  schedule: ScheduleDraft;
  runtimeId: string;
  providerId: string;
  modelId: string;
  reasoning: string;
  permissionMode: ChatPermissionMode;
  sessionMode: ScheduledJobSessionMode;
  visibility: ScheduledJobVisibility;
  runMode: ScheduledJobRunMode;
  notify: boolean;
  timeoutMinutes: number;
}

const MIN_TIMEOUT_MINUTES = SCHEDULED_JOB_LIMITS.minTimeoutSeconds / 60;
const MAX_TIMEOUT_MINUTES = SCHEDULED_JOB_LIMITS.maxTimeoutSeconds / 60;

export function formValueFromJob(job: ScheduledJobDto | null, defaults: { workspaceId: string; sessionMode?: ScheduledJobSessionMode }): JobFormValue {
  if (!job) {
    return {
      name: '',
      workspaceId: defaults.workspaceId,
      prompt: '',
      schedule: defaultScheduleDraft(),
      runtimeId: '',
      providerId: '',
      modelId: '',
      reasoning: '',
      permissionMode: SCHEDULED_JOB_DEFAULTS.permissionMode,
      sessionMode: defaults.sessionMode ?? SCHEDULED_JOB_DEFAULTS.sessionMode,
      visibility: SCHEDULED_JOB_DEFAULTS.visibility,
      runMode: SCHEDULED_JOB_DEFAULTS.runMode,
      notify: SCHEDULED_JOB_DEFAULTS.notify,
      timeoutMinutes: SCHEDULED_JOB_DEFAULTS.timeoutSeconds / 60,
    };
  }
  return {
    name: job.name,
    workspaceId: job.workspaceId,
    prompt: job.prompt,
    schedule: scheduleToDraft(job.schedule),
    runtimeId: job.runtimeId ?? '',
    providerId: job.providerId ?? '',
    modelId: job.modelId ?? '',
    reasoning: job.reasoning ?? '',
    permissionMode: job.permissionMode,
    sessionMode: job.sessionMode,
    visibility: job.visibility ?? 'workspace',
    runMode: job.runMode ?? 'interactive',
    notify: job.notify,
    timeoutMinutes: Math.round(job.timeoutSeconds / 60),
  };
}

export function changeJobRunMode(value: JobFormValue, runMode: ScheduledJobRunMode): JobFormValue {
  return { ...value, ...(runMode === 'unattended' ? UNATTENDED_JOB_FIELDS : {}), runMode };
}

export function validateJobForm(value: JobFormValue): { input?: ScheduledJobInput; errors: Partial<Record<'name' | 'workspaceId' | 'prompt' | 'schedule' | 'timeout', string>> } {
  const errors: Partial<Record<'name' | 'workspaceId' | 'prompt' | 'schedule' | 'timeout', string>> = {};
  if (!value.name.trim()) errors.name = 'Give the job a name';
  if (!value.workspaceId) errors.workspaceId = 'Pick a workspace';
  if (!value.prompt.trim()) errors.prompt = 'Write the prompt to run';
  const compiled = draftToSchedule(value.schedule);
  if (compiled.error) errors.schedule = compiled.error;
  const timeout = Math.round(Number(value.timeoutMinutes));
  if (!Number.isFinite(timeout) || timeout < MIN_TIMEOUT_MINUTES || timeout > MAX_TIMEOUT_MINUTES) {
    errors.timeout = `Between ${MIN_TIMEOUT_MINUTES} and ${MAX_TIMEOUT_MINUTES} minutes`;
  }
  if (Object.keys(errors).length > 0 || !compiled.schedule) return { errors };
  return {
    errors,
    input: {
      name: value.name.trim(),
      workspaceId: value.workspaceId,
      prompt: value.prompt.trim(),
      schedule: compiled.schedule,
      runtimeId: value.runtimeId || null,
      providerId: value.runtimeId ? value.providerId || null : null,
      modelId: value.runtimeId ? value.modelId || null : null,
      reasoning: value.runtimeId ? value.reasoning || null : null,
      permissionMode: value.permissionMode,
      sessionMode: value.sessionMode,
      visibility: value.visibility,
      runMode: value.runMode,
      ...(value.runMode === 'unattended' ? UNATTENDED_JOB_FIELDS : {}),
      notify: value.notify,
      timeoutSeconds: timeout * 60,
    },
  };
}

const MODES: ScheduleMode[] = ['interval', 'daily', 'weekdays', 'weekly', 'once', 'cron'];

const errorId = (fieldId: string) => `${fieldId}-error`;

/** aria-invalid and aria-describedby for a control while its field's error line, errorId(fieldId), shows `error`. */
const invalidProps = (fieldId: string, error: string | undefined) =>
  error ? { 'aria-invalid': true, 'aria-describedby': errorId(fieldId) } as const : {};

function Field({ label, htmlFor, error, hint, children }: {
  label: string;
  htmlFor?: string;
  error?: string;
  hint?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="sched-field">
      <label className="sched-field-label" htmlFor={htmlFor}>{label}</label>
      {children}
      {error
        ? <p className="sched-field-error" id={htmlFor && errorId(htmlFor)} role="alert">{error}</p>
        : hint ? <p className="sched-field-hint">{hint}</p> : null}
    </div>
  );
}

/** Read by the machine that will run the job. */
function SchedulePreview({ draft, connectionId }: { draft: ScheduleDraft; connectionId: string }) {
  const compiled = draftToSchedule(draft);
  const key = compiled.schedule ? JSON.stringify(compiled.schedule) : '';
  const [preview, setPreview] = React.useState<{ key: string; runs: number[]; error?: string } | null>(null);
  React.useEffect(() => {
    if (!compiled.schedule) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      previewScheduledJobSchedule(compiled.schedule!, controller.signal, connectionId)
        .then((result) => setPreview({ key, runs: result.nextRuns, error: result.valid ? undefined : result.error }))
        .catch(() => { /* preview is advisory */ });
    }, 250);
    return () => { controller.abort(); window.clearTimeout(timer); };
    // `key` captures the compiled schedule.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, connectionId]);
  if (compiled.error) return <p className="sched-field-hint">{compiled.error}</p>;
  if (!preview || preview.key !== key) return <p className="sched-field-hint">&nbsp;</p>;
  if (preview.error) return <p className="sched-field-error" role="alert">{preview.error}</p>;
  return (
    <p className="sched-field-hint" aria-live="polite">
      {preview.runs.length === 0 ? 'No upcoming runs' : `Next: ${preview.runs.map((run) => formatDateTime(run)).join(' · ')}`}
    </p>
  );
}

function ScheduleFields({ draft, connectionId, onChange, error }: { draft: ScheduleDraft; connectionId: string; onChange: (next: ScheduleDraft) => void; error?: string }) {
  const set = <K extends keyof ScheduleDraft>(key: K, next: ScheduleDraft[K]) => onChange({ ...draft, [key]: next });
  const zones = React.useMemo(() => timeZoneOptions(draft.timezone), [draft.timezone]);
  const usesZone = draft.mode !== 'interval' && draft.mode !== 'once';
  // A weekly job with a time but no day fails on its days (draftToSchedule
  // checks the time first); any other error is about the mode's own input.
  const daysError = draft.mode === 'weekly' && draft.time !== '' && draft.weekdays.length === 0 ? error : undefined;
  const inputError = invalidProps('sched-schedule', daysError ? undefined : error);
  return (
    <div className="sched-field">
      <label className="sched-field-label" htmlFor="sched-mode">Schedule</label>
      <select id="sched-mode" className="ui-select" value={draft.mode}
        onChange={(event) => set('mode', event.target.value as ScheduleMode)}>
        {MODES.map((mode) => <option key={mode} value={mode}>{SCHEDULE_MODE_LABELS[mode]}</option>)}
      </select>
      <div className="sched-schedule-body">
        {draft.mode === 'interval' && (
          <div className="sched-inline">
            <span>Every</span>
            <input className="ui-input sched-number" type="number" min={1} aria-label="Interval" {...inputError}
              value={draft.intervalValue} onChange={(event) => set('intervalValue', Number(event.target.value))} />
            <select className="ui-select sched-auto" aria-label="Interval unit" value={draft.intervalUnit}
              onChange={(event) => set('intervalUnit', event.target.value as ScheduleDraft['intervalUnit'])}>
              {draft.intervalUnit === 'seconds' && <option value="seconds">seconds</option>}
              <option value="minutes">minutes</option>
              <option value="hours">hours</option>
              <option value="days">days</option>
            </select>
          </div>
        )}
        {draft.mode === 'weekly' && (
          <div className="sched-days" role="group" aria-label="Days of the week"
            aria-describedby={daysError && errorId('sched-schedule')}>
            {WEEKDAY_LABELS.map((label, day) => {
              const on = draft.weekdays.includes(day);
              return (
                <button key={label} type="button" className="sched-day" aria-pressed={on}
                  onClick={() => set('weekdays', on ? draft.weekdays.filter((value) => value !== day) : [...draft.weekdays, day])}>
                  {label}
                </button>
              );
            })}
          </div>
        )}
        {(draft.mode === 'daily' || draft.mode === 'weekdays' || draft.mode === 'weekly') && (
          <div className="sched-inline">
            <span>at</span>
            <input className="ui-input sched-auto" type="time" aria-label="Time of day" {...inputError} value={draft.time}
              onChange={(event) => set('time', event.target.value)} />
          </div>
        )}
        {draft.mode === 'once' && (
          <input className="ui-input" type="datetime-local" aria-label="Run at" {...inputError} value={draft.onceAt}
            onChange={(event) => set('onceAt', event.target.value)} />
        )}
        {draft.mode === 'cron' && (
          <input className="ui-input sched-mono" aria-label="Cron expression" placeholder="0 9 * * 1-5" spellCheck={false} {...inputError}
            value={draft.cron} onChange={(event) => set('cron', event.target.value)} />
        )}
        {usesZone && (
          <select className="ui-select" aria-label="Timezone" value={draft.timezone}
            onChange={(event) => set('timezone', event.target.value)}>
            {zones.map((zone) => <option key={zone} value={zone}>{zone}</option>)}
          </select>
        )}
      </div>
      {error ? <p className="sched-field-error" id={errorId('sched-schedule')} role="alert">{error}</p> : <SchedulePreview draft={draft} connectionId={connectionId} />}
      {draft.mode === 'cron' && (
        <p className="sched-field-hint">minute hour day-of-month month day-of-week</p>
      )}
    </div>
  );
}

/**
 * What the job runs on: Settings' default on the machine that runs it, or a
 * runtime, provider, model and reasoning of its own. Its own is the chip of
 * Settings › Runtime & model › New chats, which opens the composer's model
 * picker; a pick changes the form, which Save keeps.
 */
function AgentFields({ value, onChange }: { value: JobFormValue; onChange: (next: JobFormValue) => void }) {
  // The agents offered are those of the machine that runs the job.
  const connectionId = backendConnectionIdForWorkspace(value.workspaceId);
  const catalog = useRuntimeFieldCatalog(connectionId);
  const { providers, models, retry } = useRuntimeProfileChoices(value, catalog);
  const modelsError = retry ? catalog?.errorsFor?.[catalogKey(value.runtimeId, value.providerId)] ?? 'Unable to load runtime options' : null;
  const status = catalog?.status ?? null;
  const labelId = React.useId();
  const [menu, setMenu] = React.useState<PaneMenuAnchor | null>(null);
  const custom = !!value.runtimeId;
  const capabilities = catalog?.capabilitiesFor?.[value.runtimeId] ?? null;
  const binding: ResolvedNodeBinding = {
    runtime: value.runtimeId as ResolvedNodeBinding['runtime'],
    provider: value.providerId || undefined,
    model: value.modelId || undefined,
    reasoning: (value.reasoning || undefined) as ResolvedNodeBinding['reasoning'],
    source: 'global',
  };
  const effort = resolveComposerReasoning(binding, status, capabilities, models ?? [], providers ?? []);
  const target: RuntimeTarget = {
    runtimeId: value.runtimeId, providerId: binding.provider, modelId: binding.model,
    ...(effort.adjustable && effort.value && { reasoning: effort.value as RuntimeTarget['reasoning'] }),
  };
  // Custom starts from what Settings runs on that machine now, so choosing it changes nothing until a pick.
  const chooseCustom = () => {
    if (custom || !status) return;
    onChange({ ...value, runtimeId: status.runtime, providerId: status.provider ?? '', modelId: status.model ?? '', reasoning: status.reasoning ?? '' });
  };
  return (
    <div className="sched-grid">
      <Field label="Agent" htmlFor="sched-runtime">
        <select id="sched-runtime" className="ui-select" value={custom ? 'custom' : 'default'}
          onChange={(event) => { if (event.target.value === 'custom') chooseCustom(); else onChange({ ...value, runtimeId: '', providerId: '', modelId: '', reasoning: '' }); }}>
          <option value="default">Default from Settings</option>
          <option value="custom" disabled={!custom && !status}>Custom</option>
        </select>
      </Field>
      {custom && (
        <div className="sched-field sched-field--target">
          <span className="sched-field-label" id={labelId}>Runs on</span>
          <RuntimeTargetButton target={target} model={modelDisplayLabel(value.runtimeId, binding.model, models ?? [])}
            effort={effort.adjustable ? effortFraction(effort.levels, effort.value) : undefined} open={!!menu} labelledBy={labelId}
            emptyLabel="Pick a runtime" onToggle={(anchor) => setMenu((open) => open ? null : anchor)} />
          <AnimatePresence>{menu && (
            <ComposerModelPicker anchor={menu} connectionId={connectionId} agentStatus={status} resolvedBinding={binding} catalogCapabilities={capabilities}
              providerModels={models ?? []} providers={providers ?? []} modelsLoading={models === undefined && !retry} modelsError={modelsError}
              onRetryModels={() => retry?.()} onClose={() => setMenu(null)}
              // A model belongs to one runtime: switching starts from the new runtime's defaults.
              onSwitchRuntime={(runtimeId) => onChange(changeRuntimeProfile(value, 'runtimeId', runtimeId))}
              onSaveProvider={(providerId) => onChange(changeRuntimeProfile(value, 'providerId', providerId))}
              onSaveModel={(modelId) => onChange(changeRuntimeProfile(value, 'modelId', modelId))}
              onSaveReasoning={(reasoning) => onChange({ ...value, reasoning })} />
          )}</AnimatePresence>
        </div>
      )}
    </div>
  );
}

function ChoiceList<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string; description: string }>;
  onChange: (next: T) => void;
}) {
  return (
    <div className="sched-field">
      <span className="sched-field-label">{label}</span>
      <Radio label={label} opts={options} value={value} onChange={onChange} />
    </div>
  );
}

const RUN_MODE_OPTIONS: ReadonlyArray<{ value: ScheduledJobRunMode; label: string; description: string }> = [
  { value: 'interactive', label: 'Interactive', description: 'Can ask you for input and approvals.' },
  { value: 'unattended', label: 'Unattended', description: 'Questions and approvals are refused.' },
];

const SESSION_OPTIONS: ReadonlyArray<{ value: ScheduledJobSessionMode; label: string; description: string }> = [
  { value: 'fresh', label: 'New thread each run', description: 'Every run starts clean in its own thread.' },
  { value: 'persistent', label: 'One ongoing thread', description: 'Runs add to the same conversation, so the agent remembers earlier results.' },
];

const VISIBILITY_OPTIONS: ReadonlyArray<{ value: ScheduledJobVisibility; label: string; description: string }> = [
  { value: 'workspace', label: 'In the workspace', description: 'Each run’s thread appears among the workspace’s conversations.' },
  {
    value: 'scheduled',
    label: 'Only in Scheduled',
    description: `Open runs from this job, read-only. Michi keeps the latest ${SCHEDULED_ONLY_RETENTION.maxRuns} from the past `
      + `${SCHEDULED_ONLY_KEPT_DAYS} days (always the latest ${SCHEDULED_ONLY_RETENTION.minRuns}); move one to the workspace to keep it or reply.`,
  },
];

export function ScheduledJobEditor({ job, initial, projects, defaultWorkspaceId, onClose, onSaved }: {
  /** Job being edited; null creates a new job. */
  job: ScheduledJobDto | null;
  /** Prefill for a new job (duplicate). */
  initial?: JobFormValue;
  projects: Project[];
  defaultWorkspaceId: string;
  onClose: () => void;
  onSaved: (job: ScheduledJobDto) => void;
}) {
  const [value, setValue] = React.useState<JobFormValue>(() => initial ?? formValueFromJob(job, { workspaceId: defaultWorkspaceId }));
  const [errors, setErrors] = React.useState<ReturnType<typeof validateJobForm>['errors']>({});
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const connections = useBackendConnections();
  const connectionId = backendConnectionIdForWorkspace(value.workspaceId);
  // Workspaces are grouped by machine once there is more than one.
  const machines = React.useMemo(() => {
    const byMachine = new Map<string, Project[]>();
    for (const project of projects) {
      const machine = projectConnectionId(project);
      byMachine.set(machine, [...(byMachine.get(machine) ?? []), project]);
    }
    // This computer first.
    return [...byMachine.entries()].sort(([a], [b]) => Number(!isLocalConnectionId(a)) - Number(!isLocalConnectionId(b)));
  }, [projects]);
  // Another machine has its own agents: the job falls back to that machine's default.
  const chooseWorkspace = (workspaceId: string) => setValue(backendConnectionIdForWorkspace(workspaceId) === connectionId
    ? { ...value, workspaceId }
    : { ...value, workspaceId, runtimeId: '', providerId: '', modelId: '', reasoning: '' });
  const permissionOptions = React.useMemo(
    () => PERMISSION_CHOICES.map((choice) => ({ value: choice.mode, label: choice.label, description: choice.description })),
    [],
  );

  const save = async () => {
    const result = validateJobForm(value);
    setErrors(result.errors);
    if (!result.input) return;
    const input = result.input;
    setSaving(true);
    setSaveError(null);
    const submit = () => (job ? updateScheduledJob(job.id, input) : createScheduledJob(input));
    try {
      let saved: ScheduledJobDto;
      try {
        saved = await submit();
      } catch (reason) {
        // A workspace with no threads yet may exist only in this window.
        // Store its row (the same command the window itself would send),
        // then retry once.
        const project = projects.find((candidate) => candidate.id === input.workspaceId);
        if (!project || !(reason instanceof Error) || !/Workspace not found/.test(reason.message)) throw reason;
        const capabilities = await fetchPersistenceCapabilities(projectConnectionId(project), { configureTransport: false }).catch(() => null);
        await applyWorkspaceCommands(project.id, `sched-ws-${project.id}-${Date.now()}`, [
          { type: supportsWorkspaceWrites(capabilities) ? 'workspace.create' : 'workspace.upsert', payload: serializeWorkspaceRow(project) },
        ]);
        saved = await submit();
      }
      onSaved(saved);
    } catch (reason) {
      setSaveError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  };

  return (
    // A window: the model picker it opens sits over it.
    <ModalShell open onClose={onClose} title={job ? 'Edit scheduled job' : 'New scheduled job'} width={640} maxHeight="min(88vh, 860px)" layer="window">
      <form className="sched-editor" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <div className="sched-editor-scroll term-scrollbar">
          <Field label="Name" htmlFor="sched-name" error={errors.name}>
            <input id="sched-name" className="ui-input" autoFocus maxLength={SCHEDULED_JOB_LIMITS.name} {...invalidProps('sched-name', errors.name)}
              placeholder="Morning briefing" value={value.name} onChange={(event) => setValue({ ...value, name: event.target.value })} />
          </Field>
          <Field label="Workspace" htmlFor="sched-workspace" error={errors.workspaceId}
            hint="The agent works in this workspace’s folder.">
            <select id="sched-workspace" className="ui-select" value={value.workspaceId} {...invalidProps('sched-workspace', errors.workspaceId)}
              onChange={(event) => chooseWorkspace(event.target.value)}>
              {!value.workspaceId && <option value="">Choose a workspace…</option>}
              {machines.length > 1
                ? machines.map(([machine, list]) => (
                  <optgroup key={machine} label={workspaceMachineLabel(machine, connections)}>
                    {list.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                  </optgroup>
                ))
                : projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
          </Field>
          <Field label="Prompt" htmlFor="sched-prompt" error={errors.prompt}>
            <textarea id="sched-prompt" className="ui-input sched-textarea" rows={6} maxLength={SCHEDULED_JOB_LIMITS.prompt} {...invalidProps('sched-prompt', errors.prompt)}
              placeholder="Summarize what changed in this repository since yesterday and flag anything risky."
              value={value.prompt} onChange={(event) => setValue({ ...value, prompt: event.target.value })} />
          </Field>
          <ScheduleFields draft={value.schedule} connectionId={connectionId} error={errors.schedule}
            onChange={(schedule) => { setValue({ ...value, schedule }); setErrors((current) => ({ ...current, schedule: undefined })); }} />
          <p className="sched-field-hint sched-catchup">If Michi is off or asleep at run time, the job runs once when it is back.</p>
          <AgentFields value={value} onChange={setValue} />
          <ChoiceList label="Run mode" value={value.runMode} options={RUN_MODE_OPTIONS}
            onChange={(mode) => setValue(changeJobRunMode(value, mode))} />
          {value.runMode === 'unattended' ? (
            <p className="sched-field-hint">Trust · New thread each run · Only in Scheduled</p>
          ) : (
            <>
              <ChoiceList label="Permissions" value={value.permissionMode} options={permissionOptions}
                onChange={(permissionMode) => setValue({ ...value, permissionMode })} />
              <ChoiceList label="Thread" value={value.sessionMode} options={SESSION_OPTIONS}
                onChange={(sessionMode) => setValue({ ...value, sessionMode })} />
              <ChoiceList label="Runs show" value={value.visibility} options={VISIBILITY_OPTIONS}
                onChange={(visibility) => setValue({ ...value, visibility })} />
            </>
          )}
          <div className="sched-grid">
            <Field label="Time limit (minutes)" htmlFor="sched-timeout" error={errors.timeout}>
              <input id="sched-timeout" className="ui-input" type="number" min={MIN_TIMEOUT_MINUTES} max={MAX_TIMEOUT_MINUTES} value={value.timeoutMinutes}
                {...invalidProps('sched-timeout', errors.timeout)}
                onChange={(event) => setValue({ ...value, timeoutMinutes: Number(event.target.value) })} />
            </Field>
            <div className="sched-field">
              <span className="sched-field-label">Notifications</span>
              <label className="sched-toggle">
                <Checkbox checked={value.notify} onChange={(notify) => setValue({ ...value, notify })} />
                <span>Notify me when a run finishes</span>
              </label>
            </div>
          </div>
        </div>
        <footer className="sched-editor-footer">
          {saveError ? <p className="sched-field-error" role="alert">{saveError}</p> : <span />}
          <div className="sched-editor-actions">
            <Button variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
            <Button busy={saving} busyLabel="Saving…" variant="primary" type="submit">{job ? 'Save changes' : 'Create job'}</Button>
          </div>
        </footer>
      </form>
    </ModalShell>
  );
}
