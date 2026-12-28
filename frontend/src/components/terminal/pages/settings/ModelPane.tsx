import { ChoiceRows, SettingsNote, SettingsEditor, SettingsStatusLabel, useChoiceEntrance } from './SettingsMotion';
import { API_BASE_URL } from '../../../../config/env';
import { CrewMemorySettings } from '../../CrewMemoryControl';
import { useCrewIntegration } from '../../CrewIntegrationStatus';
import { usePermissionPreferences } from '../../../../hooks/usePermissionPreferences';
import { workspaceBackendApiBase } from '../../../../config/backendConnections';
import { toast } from 'sonner';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useChatStore } from '../../../../state/chatStore';
import { usePrefs } from '../../../../state/prefs';
import {
  clearProviderKey,
  saveAgentOptions,
  saveProviderKey,
  saveWebSearchKey,
  clearWebSearchKey,
  verifyProviderKey,
  type AgentProviderInfo,
  type AgentStatus,
  type WebSearchProviderInfo,
} from '../../../../services/api';
import { Button, Switch } from '../../../ui/controls';
import { confirmDialog } from '../../../ui/ConfirmDialog';
import {
  providerRequiresUserKey,
  verifyModelFor,
} from '../../../../lib/providerCapabilities';
import { useRuntimeCatalog } from '../../../../hooks/useRuntimeCatalog';
import { useDefaultBindingPicker } from '../../../../hooks/useDefaultBindingPicker';
import { AnimatePresence } from 'motion/react';
import { ComposerModelPicker } from '../../ComposerModelPicker';
import { effortFraction, resolveComposerReasoning } from '../../composerReasoning';
import { modelDisplayLabel } from '../../../../lib/modelLabel';
import type { PaneMenuAnchor } from '../../PaneComposerToolbarLeft';
import { RuntimeTargetButton, type RuntimeTarget } from './RuntimeTarget';
import { useKeyEditor } from '../../../../hooks/useKeyEditor';
import { filterVisibleRuntimes } from '../../../../lib/runtimeVisibility';
import { CustomEndpointRows } from './CustomEndpointRows';
import { BedrockConfigPanel } from './BedrockConfigPanel';
import { approveForMeRuntimeIds, declaredFullAccess, displayedPermissionChoice, ORDERED_PERMISSION_CHOICES, supportsChatYolo, TRUST_WITHOUT_SANDBOX_DESCRIPTION, type DeclaredFullAccess } from '../../../../lib/chatPermissionModes';
import { chatPermissionChoiceParts, type ChatPermissionChoice, DICTATION_AUTO_LANGUAGES, DICTATION_LANGUAGES, isDictationLanguage, runtimeShortLabel } from 'michi-shared';
import { SettingsRow, SettingsSection } from './SettingsSection';
import { UserInstructionsRow } from './UserInstructionsSection';
import { ClaudeSubagentSection } from './ClaudeSubagentSection';
import { useFocusAfterChange } from './useFocusAfterChange';
import { isImeComposing } from '../../../../lib/ime';
import { SettingsErrorRow, SettingsSkeleton } from './SettingsStatus';
import { Segmented } from '../../../ui/Segmented';
import type { RadioOption } from './controls';

export function ModelPane({
  activeProjectId,
}: {
  activeProjectId: string | null;
}) {
  const { agentStatus, refreshAgentStatus } = useChatStore();
  // The same provider id can now have a different private catalog, including
  // after replacing only its key. Drop the row's previous catalog on save.
  const [endpointRevision, setEndpointRevision] = useState(0);

  // Refetch agent status when this pane opens — `agentStatus` is fetched once
  // at chatStore mount, so without this the picker would show stale capabilities
  // after backend-side changes (e.g. runtime added, reasoning levels changed).
  useEffect(() => {
    refreshAgentStatus();
  }, [refreshAgentStatus]);

  const choice = useChoiceEntrance();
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
        {(showRuntimePicker || showProviderPicker || showProviderModels || showReasoning) && agentStatus && (
          <NewChatsRow key={JSON.stringify([provider?.customEndpoint?.baseUrl, endpointRevision])}
            onChoice={choice.mark} status={agentStatus} onChanged={refreshAgentStatus} />
        )}

        {crew && !showRuntimePicker && <SettingsRow label="Runtime" status={agentStatus.label} />}

        <ChoiceRows pointer={choice.pointer}>{agentStatus?.capabilities.nativeResume && agentStatus.nativeResumeByRuntime && (
          <NativeSessionToggle key={`${agentStatus.runtime}-resume`} status={agentStatus} preference="nativeResumeByRuntime" label="Native Resume" onChanged={refreshAgentStatus} />
        )}</ChoiceRows>

        <ChoiceRows pointer={choice.pointer}>{agentStatus?.capabilityDescriptor?.sessionFork.availability === 'native' && agentStatus.nativeForkByRuntime && (
          <NativeSessionToggle key={`${agentStatus.runtime}-fork`} status={agentStatus} preference="nativeForkByRuntime" label="Native Fork" onChanged={refreshAgentStatus} />
        )}</ChoiceRows>

        {agentStatus && (agentStatus.workflowRuntimes ?? []).filter((runtimeId) => runtimeId === agentStatus.runtime).map((runtimeId) => (
          <WorkflowsToggle key={`${runtimeId}-workflows`} status={agentStatus} runtimeId={runtimeId} onChanged={refreshAgentStatus} />
        ))}

        <ChoiceRows pointer={choice.pointer}>{showApiKeys && agentStatus && provider && providerRequiresUserKey(provider) && (
          provider.customEndpoint
            ? <CustomEndpointRows key={JSON.stringify([apiBase, provider.customEndpoint, agentStatus.model])}
              provider={provider} model={agentStatus.model} onChanged={() => {
                setEndpointRevision(revision => revision + 1);
                refreshAgentStatus();
              }} />
            : <ProviderKeyControls key={provider.id} provider={provider} status={agentStatus} onChanged={refreshAgentStatus} />
        )}</ChoiceRows>

        <ChoiceRows pointer={choice.pointer}>{agentStatus?.runtime === 'claude' && <ClaudePromptCacheRow />}</ChoiceRows>
        <ChoiceRows pointer={choice.pointer}>{showKiroSidecarTitles && <KiroSidecarTitleToggle />}</ChoiceRows>
      </SettingsSection>}
      <ChoiceRows pointer={choice.pointer}>{showApiKeys && provider?.id === 'amazon-bedrock' && <BedrockConfigPanel provider={provider} onChanged={refreshAgentStatus} />}</ChoiceRows>
      <ChoiceRows pointer={choice.pointer}>{crew && <SettingsSection title="Crew">{crewApp}<CrewMemorySettings apiBase={apiBase} /></SettingsSection>}</ChoiceRows>
      {agentStatus && <WebSearchControls status={agentStatus} onChanged={refreshAgentStatus} />}

      {/* What every chat does: your instructions, follow-ups and its permissions. */}
      <SettingsSection title="Chats">
        <UserInstructionsRow />
        <FollowUpsRow />
        <DictationLanguageRow />
        <PermissionRows apiBase={activeProjectId ? workspaceBackendApiBase(activeProjectId) : undefined}
          runtimeIds={[...(agentStatus ? [agentStatus.runtime] : []), ...visibleRuntimes.map((runtime) => runtime.id)]}
          approveRuntimeIds={approveForMeRuntimeIds(agentStatus)} fullAccess={declaredFullAccess(agentStatus)} />
      </SettingsSection>

      {showClaudeSubagentSettings && <ClaudeSubagentSection />}

    </div>
  );
}

/**
 * What new chats start on: the runtime, provider, model and effort, in the
 * chip Delegation's routes use, which opens the composer's model picker over
 * the same defaults Home's composer saves (useDefaultBindingPicker).
 */
function NewChatsRow({ status, onChoice, onChanged }: {
  status: AgentStatus;
  onChoice: () => void;
  onChanged: () => void;
}) {
  const labelId = useId();
  const [menu, setMenu] = useState<PaneMenuAnchor | null>(null);
  const caps = status.capabilities;
  const catalog = useRuntimeCatalog({
    enabled: !!(caps.models || caps.providerModels || caps.reasoning),
    pickerOpen: !!menu,
    runtime: status.runtime,
    provider: status.provider,
    revalidateKey: !!menu,
  });
  const { picker, switchRuntime, saveDefault } = useDefaultBindingPicker({
    agentStatus: status, refreshAgentStatus: onChanged, connectionId: undefined, menuOpen: !!menu,
    catalog: { models: catalog.models, loading: catalog.loading, error: catalog.error, retry: catalog.retry },
  });
  const { binding } = picker;
  const shownCaps = picker.capabilities ?? (binding.runtime === status.runtime ? caps : null);
  const hasModel = !!(shownCaps?.models || shownCaps?.providerModels || binding.model);
  const effort = resolveComposerReasoning(binding, status, picker.capabilities, picker.models, picker.providers);
  const target = {
    runtimeId: binding.runtime, providerId: binding.provider, modelId: binding.model,
    ...(effort.adjustable && effort.value && { reasoning: effort.value as RuntimeTarget['reasoning'] }),
  };
  return (
    <SettingsRow label="New chats" labelId={labelId}
      control={<RuntimeTargetButton target={target} model={hasModel ? modelDisplayLabel(binding.runtime, binding.model, picker.models) : ''}
        effort={effort.adjustable ? effortFraction(effort.levels, effort.value) : undefined} open={!!menu} labelledBy={labelId}
        emptyLabel="Pick a runtime" align="end" onToggle={(anchor) => setMenu((open) => open ? null : anchor)} />}>
      <AnimatePresence>{menu && (
        <ComposerModelPicker anchor={menu} connectionId={undefined} agentStatus={status} resolvedBinding={binding} catalogCapabilities={picker.capabilities}
          providerModels={picker.models} providers={picker.providers} modelsLoading={picker.loading} modelsError={picker.error}
          onRetryModels={picker.retry} onClose={() => setMenu(null)}
          onSwitchRuntime={(runtime) => { onChoice(); switchRuntime(runtime); }}
          onSaveProvider={(provider) => { onChoice(); return saveDefault({ provider }); }}
          onSaveModel={(model) => saveDefault({ model })}
          onSaveReasoning={(reasoning) => saveDefault({ reasoning })} />
      )}</AnimatePresence>
    </SettingsRow>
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
      <SettingsNote failed>{error && <p role="alert" className="settings-row__note">{error}</p>}</SettingsNote>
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
      description="Applies to new chats."
      control={<Switch on={enabled} busy={saving} onChange={(value) => void save(value)} aria-label={`Workflows for ${label}`} />}>
      <SettingsNote failed>{error && <p role="alert" className="settings-row__note">{error}</p>}</SettingsNote>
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
  const choice = useChoiceEntrance();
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
    choice.mark();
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
          disabled={savingProvider} aria-busy={savingProvider || undefined}
          onChange={(event) => void updateProvider(event.target.value)}
        >
          <option value="">Disabled</option>
          {providers.map((provider) => (
            <option key={provider.id} value={provider.id}>
              {provider.label}{provider.hasKey ? '' : ' (key required)'}
            </option>
          ))}
        </select>}>
        <SettingsNote failed>{providerError && <p role="alert" className="settings-row__note">{providerError}</p>}</SettingsNote>
      </SettingsRow>
      <ChoiceRows pointer={choice.pointer} identity={selectedId}>{selected && <WebSearchKeyControls key={selected.id} provider={selected} onChanged={onChanged} />}</ChoiceRows>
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
      title: `Clear the saved ${provider.label} API key?`,
      message: 'It is deleted from Michi. To use it again, you have to paste it again.',
      confirmLabel: 'Clear',
    }))) return;
    await editor.clear();
  };

  return (
    <SettingsRow label={`${provider.label} API key`} description={provider.description}
      tip="Searches run from the backend using this key."
      control={<>
        <SettingsStatusLabel kind={hasKey ? 'saved' : 'required'}><span className="settings-key-status" data-tone={hasKey ? 'ok' : 'warn'}>
          <span className="settings-key-status__dot" aria-hidden="true" />{hasKey ? 'Key saved' : 'Key required'}
        </span></SettingsStatusLabel>
        {hasKey && !replacing && <><Button onClick={() => setReplacing(true)}>Replace…</Button>
          <Button variant="ghost" onClick={() => void clearKey()}>Clear</Button></>}
      </>}>
      <SettingsEditor>{(!hasKey || replacing) && <div className="settings-key-editor">
        <KeyField aria-label={`${provider.label} API key`} value={keyDraft} placeholder={provider.keyLabel}
          onChange={(event) => editor.setDraft(event.target.value)} onSave={() => void save()} />
        <Button variant="primary" disabled={!keyDraft.trim()} busy={saving} onClick={() => void save()}>Save key</Button>
        {replacing && <Button variant="ghost" disabled={saving} onClick={() => { editor.reset(); setReplacing(false); }}>Cancel</Button>}
      </div>}</SettingsEditor>
      <a className="settings-row__link" href={provider.keyUrl} target="_blank" rel="noopener noreferrer">Open {provider.label} key console ↗</a>
      <SettingsNote failed>{error && <p role="alert" className="settings-row__note">{error}</p>}</SettingsNote>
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
      title: `Clear the saved ${provider.label} API key?`,
      message: 'It is deleted from Michi. To use it again, you have to paste it again.',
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
        {/* Words beside the buttons: a status, not a control. */}
        <SettingsStatusLabel kind={hasKey ? 'saved' : 'required'}><span className="settings-key-status" data-tone={hasKey ? 'ok' : 'warn'}>
          <span className="settings-key-status__dot" aria-hidden="true" />
          {hasKey ? 'Key saved' : 'Key required'}
        </span></SettingsStatusLabel>
        {hasKey && !replacing && <>
          <Button disabled={editor.verifying} onClick={verifyKey}>{verifyLabel}</Button>
          <Button ref={replaceRef} onClick={() => { editor.reset(); setReplacing(true); }}>Replace…</Button>
          <Button variant="ghost" onClick={() => void clearKey()}>Clear</Button>
        </>}

      </>}>
      <SettingsEditor>{editing && (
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
      )}</SettingsEditor>
      <SettingsNote failed={verifyResult?.ok === false}>{verifyResult && (
        <p role={verifyResult.ok ? 'status' : 'alert'} className="settings-row__note" data-tone={verifyResult.ok ? 'ok' : undefined}>
          {verifyResult.ok
            ? `Verified ${provider.label}${verifyResult.model ? ` / ${verifyResult.model}` : ''}${verifyResult.latencyMs ? ` in ${verifyResult.latencyMs}ms` : ''}.`
            : verifyResult.error ?? 'Verification failed.'}
        </p>
      )}</SettingsNote>
      <SettingsNote failed>{editor.error && <p role="alert" className="settings-row__note">{editor.error}</p>}</SettingsNote>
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
      <SettingsRow label="Explore further"
        control={<Segmented label="Explore further" opts={FOLLOW_UP_COUNTS} value={String(count)} onChange={choose} />} />
      <SettingsRow disabled={count === 0} label="Expand on phone"
          control={<Switch disabled={count === 0} on={prefs.expandFollowUpsOnPhone} onChange={(v) => setPref('expandFollowUpsOnPhone', v)} aria-label="Expand follow-ups on phone" />} />
    </>
  );
}

/**
 * Composer dictation's language (owner 2026-12-03): automatic by default, which
 * identifies among five languages; one fixed language is faster.
 */
function DictationLanguageRow() {
  const { prefs, setPref } = usePrefs();
  return (
    <SettingsRow label="Dictation language"
      description={prefs.dictationLanguage === 'auto' && `Detects ${DICTATION_AUTO_LANGUAGES.map(dictationLanguageLabel).join(', ')}. One language is faster.`}
      control={<select className="ui-select settings-row__select" aria-label="Dictation language"
        value={prefs.dictationLanguage}
        onChange={(event) => { if (isDictationLanguage(event.target.value)) setPref('dictationLanguage', event.target.value); }}>
        <option value="auto">Automatic</option>
        {DICTATION_LANGUAGES.map((language) => (
          <option key={language.code} value={language.code}>{'note' in language ? `${language.label} · ${language.note}` : language.label}</option>
        ))}
      </select>} />
  );
}

function dictationLanguageLabel(code: string): string {
  return DICTATION_LANGUAGES.find((language) => language.code === code)?.label ?? code;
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
const CLAUDE_YOLO_RESTART_NOTE = 'Turning YOLO on or off restarts Claude chats; their running workflows stop.';

/** "Kiro", "Kiro and Pi", "Kiro, Crew and Pi". */
const listText = (items: readonly string[]) => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

/**
 * The permission rows of Settings › Runtime & model › Chats. The YOLO restart
 * note sits under the mode while YOLO is the mode, so it is on screen both
 * after choosing YOLO and before leaving it, whether by the mode or by the
 * switch above it.
 */
function PermissionRows({ apiBase, runtimeIds, approveRuntimeIds, fullAccess }: { apiBase?: string; runtimeIds: readonly string[]; approveRuntimeIds: readonly string[]; fullAccess: DeclaredFullAccess }) {
  const claudeAvailable = runtimeIds.includes('claude');
  const choice = useChoiceEntrance();
  const permissions = usePermissionPreferences(apiBase);
  const supportsYolo = runtimeIds.some((id) => supportsChatYolo(id, fullAccess));
  const [saving, setSaving] = useState(false);
  const save = async (global: boolean, choice = permissions.choice) => {
    setSaving(true);
    const { mode, approveForMe } = chatPermissionChoiceParts(choice);
    try { await permissions.save({ global, mode, ...(approveForMe ? { approveForMe } : {}) }); }
    catch (error) { toast.error(error instanceof Error ? error.message : 'Failed to save permission settings'); }
    finally { setSaving(false); }
  };
  // Runs inherit the spawning chat's mode within their own access (backend/src/docs/permissions.md).
  const trustOnly = supportsYolo ? [...new Set(runtimeIds.filter((id) => !supportsChatYolo(id, fullAccess)).map((id) => runtimeShortLabel(id) ?? id))] : [];
  const modesNote = `Changes apply to the next turn. Agent Runs follow the chat’s mode within their own access.${trustOnly.length > 0 ? ` ${listText(trustOnly)} run YOLO as Trust.` : ''}`;
  return <>
    <SettingsRow label="Use global permissions"
      control={<Switch on={permissions.global} busy={saving || permissions.loading}
        onChange={(global) => { if (!saving && !permissions.loading) { choice.mark(); void save(global); } }} aria-label="Use global permissions" />}>
      {permissions.error && <SettingsErrorRow message={permissions.error} onRetry={() => void permissions.retry()} />}
    </SettingsRow>
    <GlobalPermissionModeRow inactive={!permissions.global} choice={permissions.choice} disabled={saving || permissions.loading}
      runtimeIds={runtimeIds} approveRuntimeIds={approveRuntimeIds} fullAccess={fullAccess} note={modesNote}
      restartNote={claudeAvailable ? CLAUDE_YOLO_RESTART_NOTE : undefined}
      onChange={(choice) => { void save(true, choice); }} />
  </>;
}

/**
 * The mode every chat uses while permissions are global. It offers what the
 * Composer chip offers for these runtimes: YOLO where one of them supports it,
 * Approve for me where one of them has it, and shows a saved choice the way
 * the runtimes run it (YOLO as Trust, Approve for me as Ask).
 */
function GlobalPermissionModeRow({ inactive, choice, disabled, runtimeIds, approveRuntimeIds, fullAccess, note, restartNote, onChange }: {
  inactive: boolean;
  choice: ChatPermissionChoice;
  disabled: boolean;
  runtimeIds: readonly string[];
  approveRuntimeIds: readonly string[];
  /** What runtimes that say report about YOLO (declaredFullAccess). */
  fullAccess: DeclaredFullAccess;
  /** How the modes run on these runtimes, behind the row's "?". */
  note: string;
  /** Under the row while YOLO is the mode: what turning it on or off restarts. */
  restartNote?: string;
  onChange: (choice: ChatPermissionChoice) => void;
}) {
  const selectId = useId();
  const supportsYolo = runtimeIds.some((id) => supportsChatYolo(id, fullAccess));
  const supportsApprove = runtimeIds.some((id) => approveRuntimeIds.includes(id));
  const shown = displayedPermissionChoice(choice, supportsYolo, supportsApprove);
  const choices = ORDERED_PERMISSION_CHOICES.filter((option) =>
    (supportsYolo || option.mode !== 'yolo') && (supportsApprove || option.mode !== 'approve'));
  const current = choices.find((option) => option.mode === shown) ?? choices[0];
  const description = current.mode === 'trust' && !supportsYolo ? TRUST_WITHOUT_SANDBOX_DESCRIPTION
    : current.mode === 'approve' && runtimeIds.some((id) => !approveRuntimeIds.includes(id)) ? `${current.description} Other runtimes use Ask.`
      : current.description;
  // A select, as the approved mock has it: YOLO is one deliberate choice away, not one click on a segment.
  return (
    <SettingsRow label="Permission mode" labelFor={selectId} disabled={inactive} reason={inactive && 'Set in each chat'}
      description={!inactive && description} tip={inactive ? undefined : note}
      control={<select
        id={selectId}
        aria-label="Permission mode"
        className="ui-select settings-row__select"
        value={current.mode}
        disabled={inactive || disabled}
        onChange={(event) => onChange(event.target.value as ChatPermissionChoice)}
      >
        {choices.map((option) => <option key={option.mode} value={option.mode}>{option.label}</option>)}
      </select>}>
      {restartNote && !inactive && current.mode === 'yolo' && <p className="settings-row__note">{restartNote}</p>}
    </SettingsRow>
  );
}
