import React from 'react';
import { AnimatePresence } from 'motion/react';
import { changeRuntimeProfile } from '../../../lib/runtimeProfile';
import { modelDisplayLabel } from '../../../lib/modelLabel';
import type { ResolvedNodeBinding } from '../../../state/nodeBindingResolution';
import { ComposerModelPicker } from '../ComposerModelPicker';
import { effortFraction, resolveComposerReasoning } from '../composerReasoning';
import type { PaneMenuAnchor } from '../PaneComposerToolbarLeft';
import { TargetParts, targetSummary, type RuntimeTarget } from '../pages/settings/RuntimeTarget';
import { runtimeName } from '../workflows/RuntimeDot';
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
import { MenuField } from '../../ui/FormRows';
import { HoverTip } from '../../ui/Popover';
import { Segmented } from '../../ui/Segmented';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { createScheduledJob, previewScheduledJobSchedule, updateScheduledJob } from '../../../services/api/scheduledJobs';
import { applyWorkspaceCommands, fetchPersistenceCapabilities, supportsWorkspaceWrites } from '../../../services/api/persistence';
import { serializeWorkspaceRow } from '../../../state/workspacePersistenceRows';
import type { Project } from '../../../state/chatTypes';
import { PERMISSION_CHOICES } from '../ComposerPermissionControl';
import { catalogKey, useRuntimeProfileChoices } from '../agents/AgentRuntimeProfileFields';
import { useRuntimeFieldCatalog } from '../agents/useRuntimeFieldCatalog';
import {
  DAY_LETTER,
  DAY_NAME,
  WEEK_ORDER,
  defaultScheduleDraft,
  draftToSchedule,
  formatUpcomingRuns,
  normalizeTime,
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

const MODES: ReadonlyArray<{ value: ScheduleMode; label: string }> = [
  { value: 'days', label: 'Days' },
  { value: 'interval', label: 'Interval' },
  { value: 'once', label: 'Once' },
  { value: 'cron', label: 'Cron' },
];

const errorId = (fieldId: string) => `${fieldId}-error`;

/** aria-invalid and aria-describedby for a control while its field's error line, errorId(fieldId), shows `error`. */
const invalidProps = (fieldId: string, error: string | undefined) =>
  error ? { 'aria-invalid': true, 'aria-describedby': errorId(fieldId) } as const : {};

function FieldError({ fieldId, error }: { fieldId: string; error?: string }) {
  return error ? <p className="sched-field-error" id={errorId(fieldId)} role="alert">{error}</p> : null;
}

const CATCH_UP = 'If Michi is off or asleep at run time, the job runs once when it is back.';

/** The coming runs, read by the machine that will run the job. */
function SchedulePreview({ draft, connectionId, phone }: { draft: ScheduleDraft; connectionId: string; phone: boolean }) {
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
  const current = preview?.key === key ? preview : null;
  // Days run at one time and Once runs once: the next run says it all.
  const several = draft.mode === 'interval' || draft.mode === 'cron';
  if (!compiled.error && current?.error) return <p className="sched-field-error" role="alert">{current.error}</p>;
  return <>
    <HoverTip label={CATCH_UP} disabled={phone}>
      <p className="sched-coming" data-several={several || undefined} aria-live="polite">
        {compiled.error ?? (!current ? null : current.runs.length === 0 ? 'No upcoming runs'
          : <>Next <span>{formatUpcomingRuns(several ? current.runs : current.runs.slice(0, 1))}</span></>)}
      </p>
    </HoverTip>
    {/* A phone has no hover; a screen reader reads it here either way. */}
    <p className={phone ? 'sched-field-hint' : 'sr-only'}>{CATCH_UP}</p>
  </>;
}

/** The time a job runs at, in 24 hours as Michi writes times; a phone's own control has its wheel. */
function TimeField({ phone, value, onChange, ...aria }: {
  phone: boolean;
  value: string;
  onChange: (next: string) => void;
} & Pick<React.AriaAttributes, 'aria-invalid' | 'aria-describedby'>) {
  return (
    <input className="ui-input sched-time" type={phone ? 'time' : 'text'} aria-label="Time of day" placeholder={phone ? undefined : 'HH:MM'}
      autoComplete="off" maxLength={5} {...aria} value={value} onChange={(event) => onChange(event.target.value)}
      onBlur={() => { const time = normalizeTime(value); if (time && time !== value) onChange(time); }} />
  );
}

function ScheduleFields({ draft, connectionId, onChange, error }: { draft: ScheduleDraft; connectionId: string; onChange: (next: ScheduleDraft) => void; error?: string }) {
  const set = <K extends keyof ScheduleDraft>(key: K, next: ScheduleDraft[K]) => onChange({ ...draft, [key]: next });
  const phone = usePhoneLayout();
  const zones = React.useMemo(() => timeZoneOptions(draft.timezone), [draft.timezone]);
  // A job with a time but no day fails on its days (draftToSchedule checks
  // the time first); any other error is about the mode's own input.
  const daysError = draft.mode === 'days' && normalizeTime(draft.time) && draft.weekdays.length === 0 ? error : undefined;
  const inputError = invalidProps('sched-schedule', daysError ? undefined : error);
  // About 420 zones: a native list finds one by typing.
  const zone = (
    <select className="ui-select sched-zone" aria-label="Timezone" value={draft.timezone}
      onChange={(event) => set('timezone', event.target.value)}>
      {zones.map((name) => <option key={name} value={name}>{name}</option>)}
    </select>
  );
  return (
    <div className="sched-block sched-timing">
      <Segmented label="Schedule" opts={MODES} value={draft.mode} onChange={(mode) => set('mode', mode)} />
      {draft.mode === 'days' && <>
        <div className="sched-days" role="group" aria-label="Days of the week" aria-describedby={daysError && errorId('sched-schedule')}>
          {WEEK_ORDER.map((day) => {
            const on = draft.weekdays.includes(day);
            return (
              <button key={day} type="button" className="sched-day" aria-label={DAY_NAME[day]} aria-pressed={on}
                onClick={() => set('weekdays', on ? draft.weekdays.filter((value) => value !== day) : [...draft.weekdays, day])}>
                {DAY_LETTER[day]}
              </button>
            );
          })}
        </div>
        <div className="sched-inline">
          <TimeField phone={phone} value={draft.time} onChange={(time) => set('time', time)} {...inputError} />
          {zone}
        </div>
      </>}
      {draft.mode === 'interval' && (
        <div className="sched-inline">
          <span>Every</span>
          <input className="ui-input sched-number" type="number" min={1} aria-label="Interval" {...inputError}
            value={draft.intervalValue} onChange={(event) => set('intervalValue', Number(event.target.value))} />
          <select className="ui-select sched-unit" aria-label="Interval unit" value={draft.intervalUnit}
            onChange={(event) => set('intervalUnit', event.target.value as ScheduleDraft['intervalUnit'])}>
            {draft.intervalUnit === 'seconds' && <option value="seconds">seconds</option>}
            <option value="minutes">minutes</option>
            <option value="hours">hours</option>
            <option value="days">days</option>
          </select>
        </div>
      )}
      {draft.mode === 'once' && (
        <input className="ui-input" type="datetime-local" aria-label="Run at" {...inputError} value={draft.onceAt}
          onChange={(event) => set('onceAt', event.target.value)} />
      )}
      {draft.mode === 'cron' && <>
        <div className="sched-inline">
          <input className="ui-input sched-mono" aria-label="Cron expression" placeholder="0 9 * * 1-5" spellCheck={false} {...inputError}
            value={draft.cron} onChange={(event) => set('cron', event.target.value)} />
          {zone}
        </div>
        <p className="sched-field-hint">minute hour day-of-month month day-of-week</p>
      </>}
      {error ? <FieldError fieldId="sched-schedule" error={error} /> : <SchedulePreview draft={draft} connectionId={connectionId} phone={phone} />}
    </div>
  );
}

/** One setting: its name, its value at the row's end, and under them what is wrong with it. */
function SettingRow({ label, labelId, htmlFor, error, children }: {
  label: string;
  /** Set for a value a <label> cannot name (a menu). */
  labelId?: string;
  htmlFor?: string;
  error?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="sched-setting">
      {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span id={labelId}>{label}</span>}
      {children}
      {error}
    </div>
  );
}

/** A setting picked from a menu, which says what each choice means. */
function ChoiceRow<T extends string>({ label, value, options, disabled, onChange }: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string; description: string }>;
  disabled?: boolean;
  onChange: (next: T) => void;
}) {
  const labelId = React.useId();
  return (
    <SettingRow label={label} labelId={labelId}>
      <MenuField quiet label={label} labelId={labelId} value={value} options={options} disabled={disabled}
        onChange={(next) => onChange(next as T)} />
    </SettingRow>
  );
}

/**
 * What the job runs on: Settings' default on the machine that runs it, or a
 * runtime, provider, model and reasoning of its own, drawn as New chats'
 * chip draws them. Choosing a model opens the composer's model picker on the
 * row; a pick changes the form, which Save keeps.
 */
function AgentRow({ value, onChange }: { value: JobFormValue; onChange: (next: JobFormValue) => void }) {
  // The agents offered are those of the machine that runs the job.
  const connectionId = backendConnectionIdForWorkspace(value.workspaceId);
  const catalog = useRuntimeFieldCatalog(connectionId);
  const { providers, models, retry } = useRuntimeProfileChoices(value, catalog);
  const modelsError = retry ? catalog?.errorsFor?.[catalogKey(value.runtimeId, value.providerId)] ?? 'Unable to load runtime options' : null;
  const status = catalog?.status ?? null;
  const labelId = React.useId();
  const button = React.useRef<HTMLButtonElement>(null);
  const [picker, setPicker] = React.useState<PaneMenuAnchor | null>(null);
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
  const runtime = custom ? runtimeName(value.runtimeId) : '';
  const model = custom ? modelDisplayLabel(value.runtimeId, binding.model, models ?? []) : '';
  const summary = targetSummary(target, runtime, model);
  const chooseModel = () => {
    // Starts from what Settings runs on that machine now, so opening the picker changes nothing until a pick.
    if (!custom) {
      if (!status) return;
      onChange({ ...value, runtimeId: status.runtime, providerId: status.provider ?? '', modelId: status.model ?? '', reasoning: status.reasoning ?? '' });
    }
    const trigger = button.current!;
    const rect = trigger.getBoundingClientRect();
    setPicker({ x: rect.right, y: rect.bottom + 6, anchorBottom: rect.top - 6, preferBelow: true, align: 'end', trigger });
  };
  return <>
    {/* The picker leaves presses on its trigger alone, and this one opens a menu: it takes the picker's place. */}
    <div onClickCapture={() => setPicker(null)}>
      <SettingRow label="Runs on" labelId={labelId}>
        <MenuField quiet buttonRef={button} label="Runs on" labelId={labelId} value={custom ? 'own' : 'default'}
          options={[{ value: 'default', label: 'Default from Settings' }, ...(custom ? [{ value: 'own', label: summary }] : [])]}
          current={custom ? <>
            <span className="sched-target" aria-hidden>
              <TargetParts profile={target} runtime={runtime} model={model} effort={effort.adjustable ? effortFraction(effort.levels, effort.value) : undefined} level />
            </span>
            <span className="sr-only">{summary}</span>
          </> : undefined}
          onChange={(next) => { if (next === 'default') onChange({ ...value, runtimeId: '', providerId: '', modelId: '', reasoning: '' }); }}
          extra={[{ id: 'choose', label: <span className="michi-menu-label">Choose a model…</span>, icon: <span aria-hidden className="ui-form-menu-mark" />,
            dividerBefore: true, disabled: !custom && !status, onSelect: chooseModel }]} />
      </SettingRow>
    </div>
    <AnimatePresence>{picker && (
      <ComposerModelPicker anchor={picker} connectionId={connectionId} agentStatus={status} resolvedBinding={binding} catalogCapabilities={capabilities}
        providerModels={models ?? []} providers={providers ?? []} modelsLoading={models === undefined && !retry} modelsError={modelsError}
        onRetryModels={() => retry?.()} onClose={() => setPicker(null)}
        // A model belongs to one runtime: switching starts from the new runtime's defaults.
        onSwitchRuntime={(runtimeId) => onChange(changeRuntimeProfile(value, 'runtimeId', runtimeId))}
        onSaveProvider={(providerId) => onChange(changeRuntimeProfile(value, 'providerId', providerId))}
        onSaveModel={(modelId) => onChange(changeRuntimeProfile(value, 'modelId', modelId))}
        onSaveReasoning={(reasoning) => onChange({ ...value, reasoning })} />
    )}</AnimatePresence>
  </>;
}

const RUN_MODE_OPTIONS: ReadonlyArray<{ value: ScheduledJobRunMode; label: string; description: string }> = [
  { value: 'interactive', label: 'Interactive', description: 'Can ask you for input and approvals.' },
  { value: 'unattended', label: 'Unattended', description: 'Questions and approvals are refused.' },
];

const PERMISSION_OPTIONS = PERMISSION_CHOICES.map((choice) => ({ value: choice.mode, label: choice.label, description: choice.description }));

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
  const workspaceOptions = machines.flatMap(([machine, list]) => list.map((project) => ({
    value: project.id, label: project.name, group: machines.length > 1 ? workspaceMachineLabel(machine, connections) : undefined,
  })));
  const workspaceLabelId = React.useId();
  const unattended = value.runMode === 'unattended';
  // What Unattended fixes stays in view, and cannot be changed.
  const fixed = unattended ? UNATTENDED_JOB_FIELDS : value;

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
    <ModalShell open onClose={onClose} title={job ? 'Edit scheduled job' : 'New scheduled job'} width={980} maxHeight="min(88vh, 660px)" layer="window">
      <form className="sched-editor" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <div className="sched-editor-body term-scrollbar">
          <div className="sched-editor-main">
            <input id="sched-name" className="ui-input sched-name" aria-label="Name" autoFocus maxLength={SCHEDULED_JOB_LIMITS.name} {...invalidProps('sched-name', errors.name)}
              placeholder="Morning briefing" value={value.name} onChange={(event) => setValue({ ...value, name: event.target.value })} />
            <FieldError fieldId="sched-name" error={errors.name} />
            <textarea id="sched-prompt" className="ui-input sched-prompt term-scrollbar" aria-label="Prompt" maxLength={SCHEDULED_JOB_LIMITS.prompt} {...invalidProps('sched-prompt', errors.prompt)}
              placeholder="Summarize what changed in this repository since yesterday and flag anything risky."
              value={value.prompt} onChange={(event) => setValue({ ...value, prompt: event.target.value })} />
            <FieldError fieldId="sched-prompt" error={errors.prompt} />
          </div>
          <div className="sched-editor-side term-scrollbar">
            <ScheduleFields draft={value.schedule} connectionId={connectionId} error={errors.schedule}
              onChange={(schedule) => { setValue({ ...value, schedule }); setErrors((current) => ({ ...current, schedule: undefined })); }} />
            <div className="sched-block sched-settings">
              <SettingRow label="Workspace" labelId={workspaceLabelId} error={<FieldError fieldId="sched-workspace" error={errors.workspaceId} />}>
                <MenuField quiet label="Workspace" labelId={workspaceLabelId} value={value.workspaceId} options={workspaceOptions}
                  placeholder="Choose a workspace…" onChange={chooseWorkspace} {...invalidProps('sched-workspace', errors.workspaceId)} />
              </SettingRow>
              <AgentRow value={value} onChange={setValue} />
              <ChoiceRow label="Run mode" value={value.runMode} options={RUN_MODE_OPTIONS}
                onChange={(mode) => setValue(changeJobRunMode(value, mode))} />
              <ChoiceRow label="Permissions" value={fixed.permissionMode} options={PERMISSION_OPTIONS} disabled={unattended}
                onChange={(permissionMode) => setValue({ ...value, permissionMode })} />
              <ChoiceRow label="Thread" value={fixed.sessionMode} options={SESSION_OPTIONS} disabled={unattended}
                onChange={(sessionMode) => setValue({ ...value, sessionMode })} />
              <ChoiceRow label="Runs show" value={fixed.visibility} options={VISIBILITY_OPTIONS} disabled={unattended}
                onChange={(visibility) => setValue({ ...value, visibility })} />
              <SettingRow label="Time limit" htmlFor="sched-timeout" error={<FieldError fieldId="sched-timeout" error={errors.timeout} />}>
                <span className="sched-inline">
                  <input id="sched-timeout" className="ui-input sched-number" type="number" aria-label="Time limit (minutes)" min={MIN_TIMEOUT_MINUTES} max={MAX_TIMEOUT_MINUTES}
                    value={value.timeoutMinutes} {...invalidProps('sched-timeout', errors.timeout)}
                    onChange={(event) => setValue({ ...value, timeoutMinutes: Number(event.target.value) })} />
                  <span>min</span>
                </span>
              </SettingRow>
              <label className="sched-setting sched-notify">
                <span>Notify</span>
                <Checkbox aria-label="Notify me when a run finishes" checked={value.notify} onChange={(notify) => setValue({ ...value, notify })} />
              </label>
            </div>
          </div>
        </div>
        <footer className="sched-editor-footer">
          {saveError ? <p className="sched-field-error" role="alert">{saveError}</p> : <span />}
          <div className="sched-editor-actions">
            <Button variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
            <Button busy={saving} busyLabel="Saving…" variant="primary" type="submit">{job ? 'Save' : 'Create job'}</Button>
          </div>
        </footer>
      </form>
    </ModalShell>
  );
}
