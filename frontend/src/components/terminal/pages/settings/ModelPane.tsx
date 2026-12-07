import { API_BASE_URL } from '../../../../config/env';
import { CrewMemorySettings } from '../../CrewMemoryControl';
import { useCrewIntegration } from '../../CrewIntegrationStatus';
import { usePermissionPreferences } from '../../../../hooks/usePermissionPreferences';
import { workspaceBackendApiBase } from '../../../../config/backendConnections';
import { toast } from 'sonner';
import { APPROVE_FOR_ME_CHOICE, PERMISSION_CHOICES } from '../../ComposerPermissionControl';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useChatStore } from '../../../../state/chatStore';
import { usePrefs } from '../../../../state/prefs';
import {
  clearProviderKey,
  saveAgentOptions,
  saveProviderEndpoint,
  saveProviderKey,
  saveWebSearchKey,
  clearWebSearchKey,
  verifyProviderKey,
  type AgentProviderInfo,
  type AgentReasoning,
  type AgentStatus,
  type WebSearchProviderInfo,
} from '../../../../services/api';
import { Button, Switch } from '../../../ui/controls';
import { confirmDialog } from '../../../ui/ConfirmDialog';
import {
  providerModelLocked,
  providerOptionSuffix,
  providerRequiresUserKey,
  shouldPromptForProviderKey,
  verifyModelFor,
} from '../../../../lib/providerCapabilities';
import { useAgentModelCatalog } from '../../../../hooks/useAgentModelCatalog';
import { useWarmRuntimeCatalogs } from '../../../../hooks/useRuntimeCatalog';
import { useKeyEditor } from '../../../../hooks/useKeyEditor';
import { filterVisibleRuntimes } from '../../../../lib/runtimeVisibility';
import { BedrockConfigPanel } from './BedrockConfigPanel';
import { approveForMeRuntimeIds, supportsChatYolo } from '../../../../lib/chatPermissionModes';
import { resolveReasoningOptions, chatPermissionChoiceParts, type ChatPermissionChoice } from 'michi-shared';
import { SettingsRow, SettingsSection } from './SettingsSection';
import { UserInstructionsRow } from './UserInstructionsSection';
import { ClaudeSubagentSection } from './ClaudeSubagentSection';
import { ModelCombobox } from './ModelCombobox';
import { useFocusAfterChange } from './useFocusAfterChange';
import { isImeComposing } from '../../../../lib/ime';
import { SettingsErrorRow, SettingsSkeleton } from './SettingsStatus';
import { SEGMENTED_MAX, Segmented } from '../../../ui/Segmented';
import type { RadioOption } from './controls';
import { useSettingsLayout } from './settingsPhone';
import { REASONING_LABELS } from '../../PaneComposerToolbarLeft';

export function ModelPane({
  activeProjectId,
}: {
  activeProjectId: string | null;
}) {
  const { agentStatus, refreshAgentStatus } = useChatStore();

  // Refetch agent status when this pane opens — `agentStatus` is fetched once
  // at chatStore mount, so without this the picker would show stale capabilities
  // after backend-side changes (e.g. runtime added, reasoning levels changed).
  useEffect(() => {
    refreshAgentStatus();
  }, [refreshAgentStatus]);

  const caps = agentStatus?.capabilities;
  const visibleRuntimes = useMemo(
    () => filterVisibleRuntimes(agentStatus?.availableRuntimes ?? []),
    [agentStatus?.availableRuntimes],
  );
  const showRuntimePicker = visibleRuntimes.length > 1
    || (visibleRuntimes.length === 1 && visibleRuntimes[0].id !== agentStatus?.runtime);
  const showProviderPicker = (agentStatus?.providers?.length ?? 0) > 0;
  const showProviderModels = !!caps?.models;
  const showReasoning = !!caps?.reasoning;
  const showApiKeys = !!caps?.apiKeys;
  const showKiroSidecarTitles = agentStatus?.runtime === 'kiro'
    && agentStatus.availableRuntimes.some((runtime) => runtime.id === 'kiro' && runtime.available);
  const showClaudeSubagentSettings = agentStatus?.runtime === 'claude'
    || !!agentStatus?.availableRuntimes.some((runtime) => runtime.id === 'claude' && runtime.available);

  const provider = agentStatus?.providers?.find((item) => item.id === agentStatus.provider);
  const catalog = useAgentModelCatalog({ enabled: showProviderModels, runtime: agentStatus?.runtime, provider: agentStatus?.provider });
  // The other runtimes' catalogs, under the provider status will name once
  // one is picked, so a switch shows its models and effort without loading.
  useWarmRuntimeCatalogs({
    enabled: showRuntimePicker,
    targets: visibleRuntimes.filter(({ id, available }) => available && id !== agentStatus?.runtime).map(({ id, defaultProvider }) => ({
      runtime: id, provider: defaultProvider ?? agentStatus?.providerByRuntime?.[id] ?? agentStatus?.provider,
    })),
  });
  const reasoning = resolveReasoningOptions(caps, catalog.models.find((model) => model.id === agentStatus?.model), provider, agentStatus?.reasoning);
  const crew = agentStatus?.runtime === 'crew';
  const apiBase = activeProjectId ? workspaceBackendApiBase(activeProjectId) : API_BASE_URL;
  const crewStatus = useCrewIntegration(apiBase, crew);
  // An outdated Crew App is a row of the Crew section: its versions on one line, what to do behind ?.
  const crewApp = crew && crewStatus?.updateRequired && <SettingsRow label="Crew App"
    description={`Installed ${crewStatus.installedVersion ?? 'unknown'} · needs ${crewStatus.expectedVersion}`}
    tip="Open Crew Apps and sync michi-crew-runtime. For a custom or temporary source, refresh it with the compatibility helper first, then complete any launch approval or Gateway restart Crew asks for."
    status={<span className="settings-row__status--warn" role="status">Update needed</span>} />;
  const hasModelRows = showRuntimePicker || crew || showProviderPicker || showProviderModels || showReasoning || showKiroSidecarTitles
    || agentStatus?.runtime === 'claude' || (caps?.nativeResume && agentStatus?.nativeResumeByRuntime)
    || (agentStatus?.capabilityDescriptor?.sessionFork.availability === 'native' && agentStatus.nativeForkByRuntime)
    || agentStatus?.workflowRuntimes?.includes(agentStatus.runtime);
  return (
    <div className="model-pane">
      {!agentStatus && <SettingsSkeleton rows={1} />}
      {hasModelRows && <SettingsSection title="Model">
        {showRuntimePicker && agentStatus && (
          <RuntimePicker
            status={agentStatus}
            runtimes={visibleRuntimes}
            onChanged={refreshAgentStatus}
          />
        )}

        {crew && !showRuntimePicker && <SettingsRow label="Runtime" status={agentStatus.label} />}
        {showProviderPicker && agentStatus && (
          <ProviderPicker
            status={agentStatus}
            onChanged={refreshAgentStatus}
          />
        )}

        {showProviderModels && agentStatus && (
          <ProviderModelPicker catalog={catalog}
            status={agentStatus}
            onChanged={refreshAgentStatus}
          />
        )}

        {showReasoning && agentStatus && (
          <ReasoningPicker levels={reasoning.levels} value={reasoning.value}
            status={agentStatus}
            onChanged={refreshAgentStatus}
          />
        )}

        {agentStatus?.capabilities.nativeResume && agentStatus.nativeResumeByRuntime && (
          <NativeSessionToggle key={`${agentStatus.runtime}-resume`} status={agentStatus} preference="nativeResumeByRuntime" label="Native Resume" onChanged={refreshAgentStatus} />
        )}

        {agentStatus?.capabilityDescriptor?.sessionFork.availability === 'native' && agentStatus.nativeForkByRuntime && (
          <NativeSessionToggle key={`${agentStatus.runtime}-fork`} status={agentStatus} preference="nativeForkByRuntime" label="Native Fork" onChanged={refreshAgentStatus} />
        )}

        {agentStatus && (agentStatus.workflowRuntimes ?? []).filter((runtimeId) => runtimeId === agentStatus.runtime).map((runtimeId) => (
          <WorkflowsToggle key={`${runtimeId}-workflows`} status={agentStatus} runtimeId={runtimeId} onChanged={refreshAgentStatus} />
        ))}

        {showApiKeys && provider?.customEndpoint && (
          <ProviderEndpointRow key={`${provider.id}-endpoint`} provider={provider}
            onChanged={() => { refreshAgentStatus(); catalog.retry(); }} />
        )}

        {showApiKeys && agentStatus && provider && providerRequiresUserKey(provider) && (
          <ProviderKeyControls key={provider.id} provider={provider} status={agentStatus} onChanged={refreshAgentStatus} />
        )}

        {agentStatus?.runtime === 'claude' && <ClaudePromptCacheRow />}
        {showKiroSidecarTitles && <KiroSidecarTitleToggle />}
      </SettingsSection>}
      {showApiKeys && provider?.id === 'amazon-bedrock' && <BedrockConfigPanel provider={provider} onChanged={refreshAgentStatus} />}
      {crew && <SettingsSection title="Crew">{crewApp}<CrewMemorySettings apiBase={apiBase} /></SettingsSection>}
      {agentStatus && <WebSearchControls status={agentStatus} onChanged={refreshAgentStatus} />}

      {/* What every chat does: your instructions, follow-ups and its permissions. */}
      <SettingsSection title="Chats">
        <UserInstructionsRow />
        <FollowUpsRow />
        <PermissionRows apiBase={activeProjectId ? workspaceBackendApiBase(activeProjectId) : undefined}
          runtimeIds={[...(agentStatus ? [agentStatus.runtime] : []), ...visibleRuntimes.map((runtime) => runtime.id)]}
          approveRuntimeIds={approveForMeRuntimeIds(agentStatus)} />
      </SettingsSection>

      {showClaudeSubagentSettings && <ClaudeSubagentSection />}

    </div>
  );
}

function NativeSessionToggle({ status, preference, label, onChanged }: {
  status: AgentStatus;
  preference: 'nativeResumeByRuntime' | 'nativeForkByRuntime';
  label: string;
  onChanged: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(status[preference]?.[status.runtime] !== false);
  useEffect(() => { setEnabled(status[preference]?.[status.runtime] !== false); }, [status, preference]);

  const save = async (value: boolean) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const result = await saveAgentOptions(preference === 'nativeResumeByRuntime'
        ? { nativeResumeByRuntime: { [status.runtime]: value } }
        : { nativeForkByRuntime: { [status.runtime]: value } });
      if (!result.ok) { setError(result.error); return; }
      setEnabled(value);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Unable to save ${label}`);
    } finally { setSaving(false); }
  };

  return (
    <SettingsRow label={`${label} (${status.label})`}
      control={<Switch on={enabled} busy={saving} onChange={(value) => void save(value)} aria-label={`${label} for ${status.label}`} />}>
      {error && <p role="alert" className="settings-row__note">{error}</p>}
    </SettingsRow>
  );
}

/**
 * Kiro CLI workflows are opt-in: a workflow runs long, multi-agent work in
 * the background. Applies to sessions opened after the change.
 */
function WorkflowsToggle({ status, runtimeId, onChanged }: { status: AgentStatus; runtimeId: string; onChanged: () => void }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(status.workflowsByRuntime?.[runtimeId] === true);
  useEffect(() => { setEnabled(status.workflowsByRuntime?.[runtimeId] === true); }, [status, runtimeId]);
  const label = status.availableRuntimes.find((runtime) => runtime.id === runtimeId)?.label ?? runtimeId;

  const save = async (value: boolean) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const result = await saveAgentOptions({ workflowsByRuntime: { [runtimeId]: value } });
      if (!result.ok) { setError(result.error); return; }
      setEnabled(value);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save Workflows');
    } finally { setSaving(false); }
  };

  return (
    <SettingsRow label={`Workflows (${label})`}
      description="Applies to new chats." tip="Progress appears under the message that launched the workflow."
      control={<Switch on={enabled} busy={saving} onChange={(value) => void save(value)} aria-label={`Workflows for ${label}`} />}>
      {error && <p role="alert" className="settings-row__note">{error}</p>}
    </SettingsRow>
  );
}

function RuntimePicker({
  status,
  runtimes,
  onChanged,
}: {
  status: AgentStatus;
  runtimes: AgentStatus['availableRuntimes'];
  onChanged: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The pick stays in the select while it saves and status reloads, rather
  // than the select springing back to the old runtime. The status after the
  // save is the saved state, whichever runtime it names.
  const [pick, setPick] = useState<{ runtime: string; savedWith?: AgentStatus }>();
  const statusRef = useRef(status);
  statusRef.current = status;
  const holdsPick = !!pick && (pick.savedWith === undefined || pick.savedWith === status);
  useEffect(() => {
    if (pick && !holdsPick) setPick(undefined);
  }, [pick, holdsPick]);
  const selectId = useId();
  const selectedRuntime = runtimes.some((runtime) => runtime.id === status.runtime)
    ? status.runtime
    : '';
  return (
    <SettingsRow label="Runtime" labelFor={selectId}
      description="Applies to new chats."
      control={<select
        id={selectId}
        className="ui-select settings-row__select"
        aria-label="Runtime"
        value={holdsPick ? pick.runtime : selectedRuntime}
        disabled={saving}
        onChange={async (e) => {
          const next = e.target.value;
          setPick({ runtime: next });
          setSaving(true);
          setError(null);
          const result = await saveAgentOptions({ runtime: next })
            .catch((err: unknown) => ({ ok: false as const, error: err instanceof Error ? err.message : 'Unable to save runtime' }));
          setSaving(false);
          if (!result.ok) {
            setError(result.error);
            setPick(undefined);
          } else setPick((current) => current?.runtime === next ? { ...current, savedWith: statusRef.current } : current);
          onChanged();
        }}
      >
        {selectedRuntime === '' && (
          <option value="" disabled>Select an available runtime</option>
        )}
        {runtimes.map((r) => (
          <option key={r.id} value={r.id} disabled={!r.available}>
            {r.label}{!r.available ? ' (unavailable)' : ''}
          </option>
        ))}
      </select>}>
      {error && <p role="alert" className="settings-row__note">{error}</p>}
    </SettingsRow>
  );
}

function ProviderPicker({
  status,
  onChanged,
}: {
  status: AgentStatus;
  onChanged: () => void;
}) {
  const providers = status.providers ?? [];
  const provider = providers.find((item) => item.id === status.provider);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectId = useId();
  return (
    <SettingsRow label="Provider" labelFor={selectId}
      tip="Switching provider also selects its default model."
      status={provider && providerOptionSuffix(provider).slice(3)}
      control={<select
        id={selectId}
        className="ui-select settings-row__select"
        value={status.provider ?? ''}
        disabled={saving}
        onChange={async (e) => {
          const nextId = e.target.value;
          const provider = providers.find((p) => p.id === nextId);
          if (!provider) return;
          setSaving(true);
          setError(null);
          // Switching provider also resets the model to that provider's default.
          const result = await saveAgentOptions({
            provider: provider.id,
            model: provider.defaultModel,
            expectedRuntime: status.runtime,
          });
          setSaving(false);
          if (!result.ok) setError(result.error);
          // Missing-key providers reopen ApiKeyGate so the user gets the
          // setup window. Providers that already have a key refresh silently
          // so the modal does not cover Settings for a no-op switch.
          if (typeof window !== 'undefined' && !shouldPromptForProviderKey(provider)) {
            window.dispatchEvent(
              new CustomEvent('michi:reload-agent-status', { detail: { silent: true } }),
            );
          } else {
            onChanged();
          }
        }}
      >
        {providers.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
      </select>}>
      {error && <p role="alert" className="settings-row__note">{error}</p>}
    </SettingsRow>
  );
}

function ProviderModelPicker({
  catalog,
  status,
  onChanged,
}: {
  catalog: ReturnType<typeof useAgentModelCatalog>;
  status: AgentStatus;
  onChanged: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const labelId = useId();
  const triggerId = useId();
  const activeProvider = (status.providers ?? []).find((p) => p.id === status.provider);
  const locked = activeProvider ? providerModelLocked(activeProvider) : false;
  const { models, loading, error: loadError, retry } = catalog;

  const save = async (model: string) => {
    setSaving(true);
    setSaveError(null);
    try {
      const result = await saveAgentOptions({ model, expectedRuntime: status.runtime });
      if (!result.ok) setSaveError(result.error);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save model');
    } finally {
      setSaving(false);
    }
    onChanged();
  };

  return (
    <SettingsRow label="Model" labelId={labelId}
      description={locked ? 'Model is managed by this built-in provider.' : undefined}
      control={locked ? <span className="settings-row__state">{models.find((model) => model.id === status.model)?.label ?? status.model ?? activeProvider?.defaultModel}</span> : <ModelCombobox
        // A new catalog closes the list and drops its filter.
        key={`${status.runtime}:${status.provider ?? ''}`}
        id={triggerId}
        labelId={labelId}
        value={loading || loadError || !models.length ? undefined : status.model}
        models={models}
        // Pi lists every model its provider offers, often hundreds.
        searchable={status.runtime === 'pi' || models.length > 7}
        disabled={loading || !!loadError || !models.length}
        busy={saving || (loading && !loadError)}
        placeholder={loadError ? 'Unavailable' : loading ? 'Loading…' : 'No models available'}
        onSelect={(model) => void save(model)}
      />}>
      {!locked && loadError && <SettingsErrorRow message={loading ? 'Couldn’t load models. Retrying…' : 'Couldn’t load models.'} onRetry={retry} />}
      {saveError && <p role="alert" className="settings-row__note">{saveError}</p>}
    </SettingsRow>
  );
}

function ReasoningPicker({
  levels, value,
  status,
  onChanged,
}: {
  levels: AgentReasoning[];
  value?: AgentReasoning;
  status: AgentStatus;
  onChanged: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectId = useId();
  const save = async (reasoning: AgentReasoning) => {
    setSaving(true);
    setError(null);
    const result = await saveAgentOptions({ reasoning, expectedRuntime: status.runtime });
    setSaving(false);
    if (!result.ok) setError(result.error);
    onChanged();
  };
  const phone = useSettingsLayout() === 'phone';
  if (!levels.length) return <SettingsRow label="Reasoning effort" status="Set by the model" />;
  // A few levels read side by side in the window; a phone, or a longer list, uses a select (five
  // segments do not fit a phone's row).
  const segmented = !phone && levels.length <= SEGMENTED_MAX;
  return (
    <SettingsRow label="Reasoning effort" labelFor={segmented ? undefined : selectId}
      description="Some providers ignore it."
      control={segmented
        ? <Segmented label="Reasoning effort" value={value ?? levels[0]} disabled={saving} onChange={(level) => void save(level)}
          opts={levels.map((level) => ({ value: level, label: REASONING_LABELS[level] ?? level }))} />
        : <select
          id={selectId}
          className="ui-select settings-row__select"
          value={value}
          disabled={saving}
          onChange={(e) => void save(e.target.value as AgentReasoning)}
        >
          {levels.map((level) => (
            <option key={level} value={level}>{REASONING_LABELS[level] ?? level}</option>
          ))}
        </select>}>
      {error && <p role="alert" className="settings-row__note">{error}</p>}
    </SettingsRow>
  );
}

function WebSearchControls({
  status,
  onChanged,
}: {
  status: AgentStatus;
  onChanged: () => void;
}) {
  const providers = status.webSearchProviders ?? [];
  const [savingProvider, setSavingProvider] = useState(false);
  const [providerError, setProviderError] = useState<string | null>(null);

  // Old deployments do not return this field. Hiding the entire group makes
  // the Settings page backwards-compatible with those remote backends.
  if (providers.length === 0) return null;

  const selectedId = status.webSearchProvider ?? '';
  const selected = providers.find((provider) => provider.id === selectedId);

  const updateProvider = async (value: string) => {
    if (savingProvider) return;
    setSavingProvider(true);
    setProviderError(null);
    try {
      const result = await saveAgentOptions({ webSearchProvider: value || null });
      if (!result.ok) setProviderError(result.error);
      onChanged();
    } catch (error: any) {
      setProviderError(error?.message ?? 'Unable to update web search');
    } finally {
      setSavingProvider(false);
    }
  };

  return (
    <SettingsSection title="Web search">
      <SettingsRow label="Search provider"
        description="Applies to new chats."
        control={<select
          className="ui-select settings-row__select"
          aria-label="Web search provider"
          value={selectedId}
          disabled={savingProvider}
          onChange={(event) => void updateProvider(event.target.value)}
        >
          <option value="">Disabled</option>
          {providers.map((provider) => (
            <option key={provider.id} value={provider.id}>
              {provider.label}{provider.hasKey ? '' : ' (key required)'}
            </option>
          ))}
        </select>}>
        {providerError && <p role="alert" className="settings-row__note">{providerError}</p>}
      </SettingsRow>
      {selected && <WebSearchKeyControls key={selected.id} provider={selected} onChanged={onChanged} />}
    </SettingsSection>
  );
}

function WebSearchKeyControls({
  provider,
  onChanged,
}: {
  provider: WebSearchProviderInfo;
  onChanged: () => void;
}) {
  const editor = useKeyEditor({
    save: (key) => saveWebSearchKey(provider.id, key),
    clear: () => clearWebSearchKey(provider.id),
    onChanged,
  });
  const { draft: keyDraft, saving, error } = editor;
  const hasKey = provider.hasKey;
  const [replacing, setReplacing] = useState(false);
  const save = async () => { if (await editor.save()) setReplacing(false); };

  const clearKey = async () => {
    if (!hasKey) return;
    if (!(await confirmDialog({
      title: 'Clear search API key',
      message: `Clear the saved ${provider.label} API key?`,
      confirmLabel: 'Clear',
    }))) return;
    await editor.clear();
  };

  return (
    <SettingsRow label={`${provider.label} API key`} description={provider.description}
      tip="Searches run from the backend using this key."
      control={<>
        <span className="settings-key-status" data-tone={hasKey ? 'ok' : 'warn'}>
          <span className="settings-key-status__dot" aria-hidden="true" />{hasKey ? 'Key saved' : 'Key required'}
        </span>
        {hasKey && !replacing && <><Button onClick={() => setReplacing(true)}>Replace…</Button>
          <Button variant="ghost" onClick={() => void clearKey()}>Clear</Button></>}
      </>}>
      {(!hasKey || replacing) && <div className="settings-key-editor">
        <KeyField aria-label={`${provider.label} API key`} value={keyDraft} placeholder={provider.keyLabel}
          onChange={(event) => editor.setDraft(event.target.value)} onSave={() => void save()} />
        <Button variant="primary" disabled={!keyDraft.trim()} busy={saving} onClick={() => void save()}>Save key</Button>
        {replacing && <Button variant="ghost" disabled={saving} onClick={() => { editor.reset(); setReplacing(false); }}>Cancel</Button>}
      </div>}
      <a className="settings-row__link" href={provider.keyUrl} target="_blank" rel="noopener noreferrer">Open {provider.label} key console ↗</a>
      {error && <p role="alert" className="settings-row__note">{error}</p>}
    </SettingsRow>
  );
}

/** An API key field; Enter saves. */
function KeyField({ onSave, ...props }: Omit<React.ComponentProps<'input'>, 'type' | 'className'> & { onSave: () => void }) {
  return (
    <input
      {...props}
      className="ui-input"
      type="password"
      autoComplete="off"
      spellCheck={false}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !isImeComposing(e)) {
          e.preventDefault();
          onSave();
        }
      }}
    />
  );
}

/** Base URL of a provider whose endpoint the user chooses (OpenAI-compatible). */
function ProviderEndpointRow({ provider, onChanged }: { provider: AgentProviderInfo; onChanged: () => void }) {
  const saved = provider.customEndpoint?.baseUrl ?? '';
  const fromEnv = !!provider.customEndpoint?.fromEnv;
  const [draft, setDraft] = useState(saved);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();
  useEffect(() => { setDraft(saved); }, [saved]);

  const save = async () => {
    if (saving || draft.trim() === saved) return;
    setSaving(true);
    setError(null);
    try {
      const result = await saveProviderEndpoint(provider.id, draft.trim());
      if (!result.ok) { setError(result.error); return; }
      setDraft(result.baseUrl ?? '');
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save base URL');
    } finally { setSaving(false); }
  };

  return (
    <SettingsRow label="Base URL" labelFor={fromEnv ? undefined : inputId} disabled={fromEnv}
      description="The endpoint's OpenAI-compatible root, the part before /chat/completions."
      reason={fromEnv ? 'Set by OPENAI_COMPATIBLE_BASE_URL.' : undefined}
      control={!fromEnv && <Button variant="primary" disabled={draft.trim() === saved} busy={saving} busyLabel="Saving…"
        onClick={() => void save()}>Save URL</Button>}>
      <input id={inputId} className="ui-input" type="url" inputMode="url" autoComplete="off" spellCheck={false}
        disabled={fromEnv} value={fromEnv ? saved : draft} placeholder="https://api.example.com/v1"
        onChange={(event) => { setDraft(event.target.value); setError(null); }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !isImeComposing(event)) { event.preventDefault(); void save(); }
        }} />
      {error && <p role="alert" className="settings-row__note">{error}</p>}
    </SettingsRow>
  );
}

function ProviderKeyControls({
  provider,
  status,
  onChanged,
}: {
  provider: AgentProviderInfo;
  status: AgentStatus;
  onChanged: () => void;
}) {
  const editor = useKeyEditor({
    save: (key) => saveProviderKey(provider.id, key),
    clear: () => clearProviderKey(provider.id),
    verify: (key) => verifyProviderKey(provider.id, { key, model: verifyModelFor(provider, status) }),
    onChanged,
  });
  const [replacing, setReplacing] = useState(false);
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLButtonElement>(null);

  const hasKey = !!provider.hasKey;
  // A saved key is a status; the field appears only to add or replace one.
  const editing = !hasKey || replacing;
  const canVerifyKey = hasKey || !!editor.draft.trim();

  // Replace… and Clear give way to the field, Cancel and a saved key to Replace….
  useFocusAfterChange(editing, (now) => now ? inputRef.current : replaceRef.current);

  const saveKey = async () => {
    if (await editor.save()) setReplacing(false);
  };

  const verifyKey = () => {
    if (canVerifyKey) void editor.verify();
  };

  const clearKey = async () => {
    if (!hasKey) return;
    if (!(await confirmDialog({
      title: 'Clear API key',
      message: `Clear the saved ${provider.label} API key?`,
      confirmLabel: 'Clear',
    }))) return;
    await editor.clear();
  };

  const keyConsole = provider.keyUrl ? (
    <a className="settings-row__link" href={provider.keyUrl} target="_blank" rel="noopener noreferrer">
      Open {provider.label} key console ↗
    </a>
  ) : null;
  const verifyLabel = editor.verifying ? 'Verifying…' : 'Verify';
  const { verifyResult } = editor;

  return (
    <SettingsRow label={`${provider.label} API key`} labelFor={editing ? inputId : undefined}
      description={hasKey ? keyConsole : <>Add a key to use {provider.label}.{keyConsole && <> {keyConsole}</>}</>}
      control={<>
        {/* Same box as the buttons beside it: a status, not a control. */}
        <span className="settings-key-status" data-tone={hasKey ? 'ok' : 'warn'}>
          <span className="settings-key-status__dot" aria-hidden="true" />
          {hasKey ? 'Key saved' : 'Key required'}
        </span>
        {hasKey && !replacing && <>
          <Button disabled={editor.verifying} onClick={verifyKey}>{verifyLabel}</Button>
          <Button ref={replaceRef} onClick={() => { editor.reset(); setReplacing(true); }}>Replace…</Button>
          <Button variant="ghost" onClick={() => void clearKey()}>Clear</Button>
        </>}

      </>}>
      {editing && (
        <div className="settings-key-editor">
          <KeyField
            ref={inputRef}
            id={inputId}
            value={editor.draft}
            placeholder={provider.keyLabel || 'API key'}
            onChange={(e) => editor.setDraft(e.target.value)}
            onSave={() => void saveKey()}
          />
          <Button disabled={!editor.draft.trim() || editor.verifying} onClick={verifyKey}>{verifyLabel}</Button>
          <Button variant="primary" disabled={!editor.draft.trim()} busy={editor.saving} busyLabel="Saving…" onClick={() => void saveKey()}>
            Save key
          </Button>
        {hasKey && replacing && (
          <Button variant="ghost" aria-disabled={editor.saving || undefined}
            onClick={() => { if (editor.saving) return; editor.reset(); setReplacing(false); }}>Cancel</Button>
        )}
        </div>
      )}
      {verifyResult && (
        <p role={verifyResult.ok ? 'status' : 'alert'} className="settings-row__note" data-tone={verifyResult.ok ? 'ok' : undefined}>
          {verifyResult.ok
            ? `Verified ${provider.label}${verifyResult.model ? ` / ${verifyResult.model}` : ''}${verifyResult.latencyMs ? ` in ${verifyResult.latencyMs}ms` : ''}.`
            : verifyResult.error ?? 'Verification failed.'}
        </p>
      )}
      {editor.error && <p role="alert" className="settings-row__note">{editor.error}</p>}
    </SettingsRow>
  );
}

function KiroSidecarTitleToggle() {
  const { prefs, setPref } = usePrefs();
  const enabled = prefs.enableKiroSidecarTitles;
  return (

      <SettingsRow label="Generate Kiro titles in background"
        tip="Kiro uses a separate request that may finish after the reply."
        control={<Switch on={enabled} onChange={(value) => setPref('enableKiroSidecarTitles', value)} aria-label="Generate Kiro titles in background" />} />
  );
}

const FOLLOW_UP_COUNTS = ['0', '1', '2', '3'] as const;

/** 0 turns follow-ups off (new turns no longer ask for them); 1–3 is how many show. */
function FollowUpsRow() {
  const { prefs, setPref } = usePrefs();
  const count = prefs.enableFollowUps ? prefs.followUpCount : 0;
  const choose = (value: string) => {
    const n = Number(value);
    setPref('enableFollowUps', n > 0);
    if (n > 0) setPref('followUpCount', n);
  };
  return (
    <>
      <SettingsRow label="Follow-up questions"
        control={<Segmented label="Follow-up questions" opts={FOLLOW_UP_COUNTS} value={String(count)} onChange={choose} />} />
      <SettingsRow disabled={count === 0} label="Expand on phone"
          control={<Switch disabled={count === 0} on={prefs.expandFollowUpsOnPhone} onChange={(v) => setPref('expandFollowUpsOnPhone', v)} aria-label="Expand follow-ups on phone" />} />
    </>
  );
}

const CLAUDE_PROMPT_CACHE_OPTIONS: ReadonlyArray<RadioOption<'1h' | '5m'>> = [
  { value: '1h', label: '1 hour' },
  { value: '5m', label: '5 minutes' },
];

/** What a Claude chat's process asks for when it starts (backend agents/michiClaudeOptions.ts); a running one keeps its own. */
function ClaudePromptCacheRow() {
  const { prefs, setPref } = usePrefs();
  return (
    <SettingsRow label="Prompt cache"
      description="One-hour cache writes cost more." tip="Replies within this interval start sooner."
      control={<Segmented label="Claude prompt cache" value={prefs.claudePromptCacheTtl} opts={CLAUDE_PROMPT_CACHE_OPTIONS}
        onChange={(ttl) => setPref('claudePromptCacheTtl', ttl)} />} />
  );
}

/**
 * Settings apply to Claude chats in every workspace, including ones this
 * window does not follow, so the restart note is static rather than tied to
 * workflows seen running here.
 */
const CLAUDE_YOLO_RESTART_NOTE = 'Moving a Claude chat into or out of YOLO restarts it on its next message, which stops any workflow it is running.';

/**
 * The permission rows of Settings › Runtime & model › Chats. Each note sits
 * under the control it is about: the YOLO restart under the switch that can
 * cross it, how the modes run under the mode, which shows only while
 * permissions are global.
 */
function PermissionRows({ apiBase, runtimeIds, approveRuntimeIds }: { apiBase?: string; runtimeIds: readonly string[]; approveRuntimeIds: readonly string[] }) {
  const claudeAvailable = runtimeIds.includes('claude');
  const permissions = usePermissionPreferences(apiBase);
  const supportsYolo = runtimeIds.some(supportsChatYolo);
  const [saving, setSaving] = useState(false);
  const save = async (global: boolean, choice = permissions.choice) => {
    setSaving(true);
    const { mode, approveForMe } = chatPermissionChoiceParts(choice);
    try { await permissions.save({ global, mode, ...(approveForMe ? { approveForMe } : {}) }); }
    catch (error) { toast.error(error instanceof Error ? error.message : 'Failed to save permission settings'); }
    finally { setSaving(false); }
  };
  const modesNote = `${supportsYolo
    ? 'Changes apply to the next turn. Trust keeps native sandbox limits; YOLO uses full access where supported. Kiro, Crew and Pi use Trust for YOLO. Agent Runs use their own permissions.'
    : 'Changes apply to the next turn. Ask requests approval; Trust approves tools automatically. Agent Runs use their own permissions.'}${approveRuntimeIds.length > 0 ? ' Approve for me runs edits inside the workspace without asking (Kiro V3 and Pi; Kiro V3 also read-only shell and its classifier\'s picks); other runtimes use Ask.' : ''}`;
  return <>
    <SettingsRow label="Use global permissions"
      description={permissions.global ? undefined : 'Choose permissions in each chat’s composer.'}
      control={<Switch on={permissions.global} busy={saving || permissions.loading}
        onChange={(global) => { if (!saving && !permissions.loading) void save(global); }} aria-label="Use global permissions" />}>
      {/* Turning global permissions on or off can also cross YOLO. */}
      {claudeAvailable && permissions.global && permissions.choice === 'yolo' && <p className="settings-row__note">{CLAUDE_YOLO_RESTART_NOTE}</p>}
      {permissions.error && <SettingsErrorRow message={permissions.error} onRetry={() => void permissions.retry()} />}
    </SettingsRow>
    <GlobalPermissionModeRow inactive={!permissions.global} choice={permissions.choice} disabled={saving || permissions.loading}
      runtimeIds={runtimeIds} approveRuntimeIds={approveRuntimeIds} note={modesNote}
      onChange={(choice) => { void save(true, choice); }} />
  </>;
}

/** The Composer chip's choices, in its order: Approve for me is a kind of Ask. */
const GLOBAL_PERMISSION_CHOICES = [PERMISSION_CHOICES[0], APPROVE_FOR_ME_CHOICE, ...PERMISSION_CHOICES.slice(1)];

/**
 * The mode every chat uses while permissions are global. It offers what the
 * Composer chip offers for these runtimes: YOLO where one of them supports it,
 * Approve for me where one of them has it, and shows a saved choice the way
 * the runtimes run it (YOLO as Trust, Approve for me as Ask).
 */
function GlobalPermissionModeRow({ inactive, choice, disabled, runtimeIds, approveRuntimeIds, note, onChange }: {
  inactive: boolean;
  choice: ChatPermissionChoice;
  disabled: boolean;
  runtimeIds: readonly string[];
  approveRuntimeIds: readonly string[];
  /** How the modes run on these runtimes, under the row. */
  note: string;
  onChange: (choice: ChatPermissionChoice) => void;
}) {
  const selectId = useId();
  const supportsYolo = runtimeIds.some(supportsChatYolo);
  const supportsApprove = runtimeIds.some((id) => approveRuntimeIds.includes(id));
  const shown: ChatPermissionChoice = choice === 'yolo' && !supportsYolo ? 'trust'
    : choice === 'approve' && !supportsApprove ? 'ask' : choice;
  const choices = GLOBAL_PERMISSION_CHOICES.filter((option) =>
    (supportsYolo || option.mode !== 'yolo') && (supportsApprove || option.mode !== 'approve'));
  const current = choices.find((option) => option.mode === shown) ?? choices[0];
  const description = current.mode === 'trust' && !supportsYolo ? 'Approve tool requests automatically.'
    : current.mode === 'approve' && runtimeIds.some((id) => !approveRuntimeIds.includes(id)) ? `${current.description} Other runtimes use Ask.`
      : current.description;
  // A select, as the approved mock has it: YOLO is one deliberate choice away, not one click on a segment.
  return (
    <SettingsRow label="Permission mode" labelFor={selectId} disabled={inactive} description={description} tip={note}
      control={<select
        id={selectId}
        aria-label="Permission mode"
        className="ui-select settings-row__select"
        value={current.mode}
        disabled={inactive || disabled}
        onChange={(event) => onChange(event.target.value as ChatPermissionChoice)}
      >
        {choices.map((option) => <option key={option.mode} value={option.mode}>{option.label}</option>)}
      </select>} />
  );
}
