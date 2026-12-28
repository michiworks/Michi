import { useSettingsSave } from '../../pages/settings/useSettingsSave';
import { ChoiceRows, useChoiceEntrance } from '../../pages/settings/SettingsMotion';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { WarningIcon } from '../../icons';
import { toast } from 'sonner';
import {
  META_AGENT_DEFAULT_FIRST_RUN_DAYS,
  META_AGENT_FIRST_RUN_DAYS,
  MICHI_AGENT_RUNTIMES,
  type MetaAgentFirstRunDays,
  type MetaAgentSettings as Settings,
  type MetaAgentSettingsPatch,
} from 'michi-shared';
import { FOLLOW_GLOBAL_PATCH, type MetaAgentInfo } from '../../../../services/api/metaAgent';
import type { AgentStatus } from '../../../../services/api/agentRuntime';
import {
  metaAgentGuardFailures,
  refreshMetaAgent,
  retryMetaAgentGuard,
  saveMetaAgentSettings,
  useMetaAgent,
} from '../../../../state/metaAgent/useMetaAgent';
import type { ResolvedNodeBinding } from '../../../../state/nodeBindingResolution';
import { useRuntimeCatalog } from '../../../../hooks/useRuntimeCatalog';
import { useLocalAgentStatus } from '../../../../hooks/useLocalAgentStatus';
import { effortFraction, resolveComposerModel, resolveComposerReasoning } from '../../composerReasoning';
import { modelDisplayLabel } from '../../../../lib/modelLabel';
import type { PaneMenuAnchor } from '../../PaneComposerToolbarLeft';
import { ComposerModelPicker } from '../../ComposerModelPicker';
import { RuntimeTargetButton, type RuntimeTarget } from '../../pages/settings/RuntimeTarget';
import { Button, Switch } from '../../../ui/controls';
import { MetaAgentGuardAlert } from './MetaAgentGuardAlert';
import { META_AGENT_PAGE_POLL_MS, useMetaAgentOverview } from '../../../../state/metaAgent/useMetaAgentOverview';
import { metaAgentStatus, upkeepRetryHelps } from '../../../../state/metaAgent/metaAgentStatus';
import { retryStoppedMetaAgent } from '../../../../state/metaAgent/metaAgentUpdate';
import { useCompanionName } from '../../../../state/companion/companionName';
import { UPKEEP_HEADLINE } from '../../scheduled/metaAgent/metaAgentCopy';
import { metaAgentRuntimeLabel, runtimeUnavailableText } from './runtimeCopy';
import { SettingsEmpty, SettingsErrorRow, SettingsSkeleton } from '../../pages/settings/SettingsStatus';
import { SettingsRow } from '../../pages/settings/SettingsSection';
import { BACKGROUND_WORK_LABEL } from '../../rail/settingsPages';
import { smoothScrollBehavior } from '../../../../hooks/useReducedMotion';
import './metaAgentSettings.css';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../../../config/backendConnections';

type FormPart = 'runtime' | 'pages';

/**
 * Settings › <name> › Pages (Pages upkeep; Settings › Meta agent before v2):
 * whether the background upkeep writes the workspace homes and the Pages
 * Home, and how far back it first reads a workspace. What it runs on is
 * Background work (BackgroundWorkSettings, under Model); turning <name> off
 * stops it.
 */
export function PagesUpkeepSettings() {
  return <MetaAgentLoader part="pages" />;
}

/**
 * Settings › <name> › Model › Background work: what check-ins and Pages
 * upkeep run on (the Meta agent record): the conversations' settings, or a
 * runtime, model and reasoning of their own. Conversations never use it.
 */
export function BackgroundWorkSettings() {
  return <MetaAgentLoader part="runtime" />;
}

function MetaAgentLoader({ part }: { part: FormPart }) {
  const { status, info, error } = useMetaAgent();
  if (info) return <MetaAgentForm info={info} part={part} />;
  if (status === 'loading') return <SettingsSkeleton rows={part === 'runtime' ? 1 : 3} />;
  if (part === 'runtime') return <SettingsRow label={BACKGROUND_WORK_LABEL} disabled status="Unavailable"
    control={<select aria-label={BACKGROUND_WORK_LABEL} className="ui-select meta-runtime-select" disabled><option>Unavailable</option></select>} />;
  if (status === 'error') return <SettingsErrorRow message={`Couldn’t load Pages upkeep${error ? `: ${error}` : ''}.`} onRetry={() => { void refreshMetaAgent(); }} />;
  return <SettingsEmpty size="inline">This Michi backend does not run Pages upkeep yet.</SettingsEmpty>;
}

function MetaAgentForm({ info, part }: { info: MetaAgentInfo; part: FormPart }) {
  const name = useCompanionName();
  const agentStatus = useLocalAgentStatus();
  const { pending, save: enqueue } = useSettingsSave();
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const choiceRef = useRef<HTMLSelectElement>(null);
  const choiceId = useId();
  const firstReadId = useId();

  const { settings, resolved } = info;
  const choice = useChoiceEntrance();
  const custom = settings.runtimeId !== null;
  const firstRunDays = settings.firstRunDays ?? META_AGENT_DEFAULT_FIRST_RUN_DAYS;
  const failures = metaAgentGuardFailures(info);

  const save = (field: string, patch: MetaAgentSettingsPatch) => enqueue(field, async () => {
    setError(null);
    try {
      await saveMetaAgentSettings(patch);
    } catch (err) {
      if (mounted.current) setError(err instanceof Error && err.message ? err.message : 'Couldn’t save the setting');
    }
  });
  const runtimeAvailable = (id: string) => agentStatus?.availableRuntimes.find((runtime) => runtime.id === id)?.available !== false;
  // Custom starts from what background work runs on now, so choosing it changes nothing until a
  // runtime is picked; when that runtime cannot run it, it starts from the first one that can.
  const chooseCustom = () => {
    if (custom) return;
    choice.mark();
    if (info.availability.available) {
      void save('choice', { runtimeId: resolved.runtimeId, providerId: resolved.providerId, modelId: resolved.modelId, reasoning: resolved.reasoning });
      return;
    }
    const fallback = MICHI_AGENT_RUNTIMES.find((id) => id !== resolved.runtimeId && runtimeAvailable(id));
    if (fallback) void save('choice', { runtimeId: fallback, providerId: null, modelId: null, reasoning: null });
  };
  const chooseFollow = () => { if (custom) { choice.mark(); void save('choice', FOLLOW_GLOBAL_PATCH); } };
  const changeRuntime = () => {
    choiceRef.current?.scrollIntoView?.({ behavior: smoothScrollBehavior(), block: 'center' });
    choiceRef.current?.focus({ preventScroll: true });
  };
  const errorNote = error && <p className="settings-row__note" role="alert">{error}</p>;

  if (part === 'runtime') return (
    <>
      <MetaAgentGuardAlert failures={failures} onRetry={retryMetaAgentGuard} onChangeRuntime={changeRuntime} />
      <StoppedAlert info={info} onChangeRuntime={changeRuntime} />
      <SettingsRow label={BACKGROUND_WORK_LABEL} labelFor={choiceId} tip="Your own chats use Settings › Runtime & model."
        control={(
          <select ref={choiceRef} id={choiceId} className="ui-select settings-row__select meta-runtime-select" value={custom ? 'custom' : 'same'} aria-busy={pending.has('choice')} disabled={pending.size > 0}
            onChange={(event) => { if (event.target.value === 'custom') chooseCustom(); else chooseFollow(); }}>
            <option value="same">Same as conversations</option>
            <option value="custom">Custom</option>
          </select>
        )}>
        {!custom && !info.availability.available && (
          <p className="settings-row__note meta-set__warning" role="status"><WarningIcon size="sm" className="t-notice-icon" aria-hidden />
            {info.availability.reason ?? `${name} cannot run on ${metaAgentRuntimeLabel(resolved.runtimeId)}.`}
            {!custom && <>{' '}<button type="button" className="settings-row__link" disabled={pending.size > 0} onClick={chooseCustom}>Use a custom runtime</button></>}
          </p>
        )}
        {errorNote}
      </SettingsRow>
      <ChoiceRows pointer={choice.pointer}>{custom && <CustomRuntime settings={settings} resolved={resolved} agentStatus={agentStatus} onSave={save} />}</ChoiceRows>
      <BackgroundSpeed settings={settings} resolved={resolved} pending={pending} onSave={save} />
    </>
  );

  return (
    <>
      <SettingsRow label="Keep workspace overviews up to date"
        control={<Switch on={settings.writeWorkspaceHomes !== false} busy={pending.has('writeWorkspaceHomes')} aria-label="Keep workspace overviews up to date"
          onChange={(on) => { void save('writeWorkspaceHomes', { writeWorkspaceHomes: on }); }} />} />
      <SettingsRow label="Keep the summary in Pages up to date"
        control={<Switch on={settings.maintainSpacesHome !== false} busy={pending.has('maintainSpacesHome')} aria-label="Keep the summary in Pages up to date"
          onChange={(on) => { void save('maintainSpacesHome', { maintainSpacesHome: on }); }} />} />
      <SettingsRow label="First read" labelFor={firstReadId}
        tip={`How far back it reads a workspace the first time, up to 1,000 conversations; a change applies to workspaces it reads after it. It never reads scheduled-job output, your conversation with ${name}, or archived and deleted conversations.`}
        control={(
          <select id={firstReadId} className="ui-select settings-row__select meta-runtime-select" value={firstRunDays} disabled={pending.has('firstRunDays')} aria-busy={pending.has('firstRunDays') || undefined}
            onChange={(event) => { void save('firstRunDays', { firstRunDays: Number(event.target.value) as MetaAgentFirstRunDays }); }}>
            {META_AGENT_FIRST_RUN_DAYS.map((days) => <option key={days} value={days}>{days} days</option>)}
          </select>
        )}>
        {errorNote}
      </SettingsRow>
    </>
  );
}

function BackgroundSpeed({ settings, resolved, pending, onSave }: {
  settings: Settings;
  resolved: MetaAgentInfo['resolved'];
  pending: ReadonlySet<string>;
  onSave: (field: string, patch: MetaAgentSettingsPatch) => void;
}) {
  const catalog = useRuntimeCatalog({ enabled: true, connectionId: LOCAL_BACKEND_CONNECTION_ID,
    runtime: resolved.runtimeId, provider: resolved.providerId });
  const model = resolveComposerModel({ runtime: resolved.runtimeId, provider: resolved.providerId ?? undefined,
    model: resolved.modelId ?? undefined, reasoning: resolved.reasoning ?? undefined, source: 'global' }, null, catalog.models, catalog.providers);
  // A tier the model does not offer shows no row; the saved choice returns with a model that offers it.
  return <>
    {(model?.serviceTiers ?? []).map((tier) => (
      <SettingsRow key={tier.id} label={tier.name} className="meta-runtime-tier"
        control={<Switch on={settings.serviceTier === tier.id} busy={pending.has(tier.id)} disabled={pending.size > 0 && !pending.has(tier.id)} aria-label={`Background work ${tier.name}`}
          onChange={(on) => onSave(tier.id, { serviceTier: on ? tier.id : null })} />} />
    ))}
  </>;
}

/** A custom runtime that can't run: why, in plain words, and how to install it behind a link. */
function UnavailableHint({ id, reason }: { id: string; reason: string | undefined }) {
  const [open, setOpen] = useState(false);
  const { text, install, detail } = runtimeUnavailableText(id, reason);
  const more = install.length > 0 || detail !== null;
  return (
    <p className="settings-row__note meta-set__warning"><WarningIcon size="sm" className="t-notice-icon" aria-hidden />
      {text}
      {more && (
        <>
          {' '}
          <button type="button" className="settings-row__link" aria-expanded={open} onClick={() => setOpen(!open)}>
            {install.length ? 'How to install' : 'Details'}
          </button>
        </>
      )}
      {open && install.length > 0 && (
        <span className="meta-set__install">
          Run {install.length > 1 ? 'one of these' : 'this'} in a terminal, then reopen Settings:
          {install.map((command) => <code key={command}>{command}</code>)}
        </span>
      )}
      {open && !install.length && detail && <span className="meta-set__install">{detail}</span>}
    </p>
  );
}

/**
 * Background work's own runtime, provider, model and reasoning, under Custom:
 * one row whose chip opens the composer's model picker, as Settings › Runtime
 * & model › New chats does. Only the runtimes background work runs on are offered.
 */
function CustomRuntime({ settings, resolved, agentStatus, onSave }: {
  settings: Settings;
  /** What the record resolves to now: the model and reasoning a "Default" field runs on. */
  resolved: MetaAgentInfo['resolved'];
  agentStatus: AgentStatus | null;
  onSave: (field: string, patch: MetaAgentSettingsPatch) => Promise<void>;
}) {
  const runtimeId = settings.runtimeId ?? '';
  const labelId = useId();
  const [menu, setMenu] = useState<PaneMenuAnchor | null>(null);
  const catalog = useRuntimeCatalog({ enabled: true, pickerOpen: !!menu, connectionId: LOCAL_BACKEND_CONNECTION_ID, runtime: runtimeId, provider: settings.providerId });
  // A field left at Default runs on what the record resolves to, read from the same runtime only.
  const sameRuntime = resolved.runtimeId === runtimeId;
  const binding: ResolvedNodeBinding = {
    runtime: runtimeId,
    provider: settings.providerId ?? (sameRuntime ? resolved.providerId ?? undefined : undefined),
    model: settings.modelId ?? (sameRuntime ? resolved.modelId ?? undefined : undefined),
    reasoning: settings.reasoning ?? (sameRuntime ? resolved.reasoning ?? undefined : undefined),
    source: 'global',
  };
  const effortFor = (model: ResolvedNodeBinding['model']) => resolveComposerReasoning(
    { ...binding, model }, agentStatus, catalog.capabilities, catalog.models, catalog.providers);
  const effort = effortFor(binding.model);
  // The picker lists only the runtimes background work runs on; one that can't run now is left out.
  const pickerStatus = useMemo(() => agentStatus && {
    ...agentStatus,
    availableRuntimes: agentStatus.availableRuntimes.filter((runtime) => (MICHI_AGENT_RUNTIMES as readonly string[]).includes(runtime.id)),
  }, [agentStatus]);
  const runtimeOption = agentStatus?.availableRuntimes.find((runtime) => runtime.id === runtimeId);
  const target: RuntimeTarget = {
    runtimeId, providerId: binding.provider, modelId: binding.model,
    ...(effort.adjustable && effort.value && { reasoning: effort.value as RuntimeTarget['reasoning'] }),
  };

  // A reasoning level the new model does not offer goes back to the model's default.
  const saveModel = (next: string | null) => {
    const levels = effortFor(next ?? undefined);
    const drop = settings.reasoning !== null && levels.known && catalog.models.length > 0 && !levels.levels.includes(settings.reasoning);
    return onSave('modelId', drop ? { modelId: next, reasoning: null } : { modelId: next });
  };

  return (
    <SettingsRow label="Runs on" labelId={labelId}
      control={<RuntimeTargetButton target={target} model={modelDisplayLabel(runtimeId, binding.model, catalog.models)}
        effort={effort.adjustable ? effortFraction(effort.levels, effort.value) : undefined} open={!!menu} labelledBy={labelId}
        emptyLabel="Pick a runtime" align="end" onToggle={(anchor) => setMenu((open) => open ? null : anchor)} />}>
      {runtimeOption?.available === false && <UnavailableHint id={runtimeId} reason={runtimeOption.unavailableReason} />}
      <AnimatePresence>{menu && (
        <ComposerModelPicker anchor={menu} connectionId={LOCAL_BACKEND_CONNECTION_ID} agentStatus={pickerStatus} resolvedBinding={binding} catalogCapabilities={catalog.capabilities}
          providerModels={catalog.models} providers={catalog.providers} modelsLoading={catalog.loading} modelsWaiting={catalog.waiting} modelsError={catalog.error}
          onRetryModels={() => catalog.retry?.()} onClose={() => setMenu(null)}
          // A model belongs to one runtime: switching starts from the new runtime's defaults.
          onSwitchRuntime={(next) => next === runtimeId ? undefined : onSave('runtimeId', { runtimeId: next, providerId: null, modelId: null, reasoning: null })}
          onSaveProvider={(providerId) => onSave('providerId', { providerId: providerId || null, modelId: null, reasoning: null })}
          onSaveModel={(modelId) => saveModel(modelId || null)}
          onSaveReasoning={(reasoning) => onSave('reasoning', { reasoning })} />
      )}</AnimatePresence>
    </SettingsRow>
  );
}

const sentence = (text: string) => (/[.!?…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

/**
 * The rail's Settings dot when nothing else on this page explains it: errors
 * stopped background maintenance, or the overview says the runtime cannot run
 * it. A failed tool check and an unavailable runtime have their own blocks.
 */
function StoppedAlert({ info, onChangeRuntime }: { info: MetaAgentInfo; onChangeRuntime: () => void }) {
  const { status: infoStatus } = useMetaAgent();
  const load = useMetaAgentOverview(META_AGENT_PAGE_POLL_MS);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  if (load.kind !== 'ready') return null;
  const status = metaAgentStatus({ info, infoStatus, overview: load.overview, runtimeLabel: metaAgentRuntimeLabel });
  if (status.kind !== 'stopped' && !(status.kind === 'unsupported' && info.availability.available)) return null;
  // Same path as Scheduled › Pages upkeep's Retry: resume what stopped, then run one round now.
  const retry = () => {
    setBusy(true);
    retryStoppedMetaAgent(LOCAL_BACKEND_CONNECTION_ID)
      .catch((reason: unknown) => { toast.error(reason instanceof Error && reason.message ? reason.message : 'Couldn’t retry Pages upkeep'); })
      .finally(() => { if (mounted.current) setBusy(false); });
  };
  const stop = status.kind === 'stopped' ? status.stop : null;
  // A workspace-data stop is not the runtime's doing, and a retry repeats it until Michi restarts.
  const retryHelps = upkeepRetryHelps(stop);
  const then = !retryHelps ? 'Retrying won’t help. Michi tries again after its next restart.'
    // The backend tries a sign-in stop again on its own (maintenanceCoordinator.ts SIGN_IN_RETRY_MS).
    : stop?.reason === 'signed-out' ? 'It tries again every hour, or press Retry once sign-in works.'
    : 'Pages won’t update in the background until it runs again.';
  return (
    <div className="meta-set__alert" role="alert">
      <WarningIcon className="meta-set__alert-icon" size="lg" aria-hidden="true" />
      <div className="meta-set__alert-body">
        <b>{status.kind === 'stopped' ? UPKEEP_HEADLINE.stopped : UPKEEP_HEADLINE.unsupported}</b>
        <p>{sentence(status.reason ?? 'The reason is unknown')} {then}</p>
        {status.stop?.detail && <p className="meta-set__alert-detail">{status.stop.detail}</p>}
      </div>
      {retryHelps && (
        <div className="meta-set__alert-actions">
          {status.kind === 'stopped' && (
            <Button busy={busy} busyLabel="Retrying…" variant="primary" size="sm" onClick={retry}>Retry</Button>
          )}
          <Button size="sm" onClick={onChangeRuntime}>Change runtime</Button>
        </div>
      )}
    </div>
  );
}
