import React, { useCallback, useEffect, useId, useState } from 'react';
import { shortRuntimeLabel } from 'michi-shared';
import type { ChatNodeState } from '../../../../state/chatTypes';
import { useChatProjects, useChatStore, useStructuralSelector } from '../../../../state/chatStore';
import { LOCAL_BACKEND_CONNECTION_ID, projectConnectionId } from '../../../../config/backendConnections';
import { useRuntimeCatalog } from '../../../../hooks/useRuntimeCatalog';
import { filterAvailableRuntimes } from '../../../../lib/runtimeVisibility';
import { modelDisplayLabel } from '../../../../lib/modelLabel';
import type { AgentStatus } from '../../../../services/api';
import {
  DELEGATION_ACCESS, DELEGATION_LIMITS, DELEGATION_SCOPES, PROFILE_NAME, TASK_CLASS, deleteDelegationPolicy, fetchDelegationPolicy, saveDelegationPolicy,
  type DelegationAccess, type DelegationLimitsV1, type DelegationPolicyBodyV1, type DelegationPolicyV1, type DelegationProfileV1,
  type DelegationRuleV1, type DelegationScope, type DelegationScopeRef,
} from '../../../../services/api/delegationPolicies';
import { ACCESS_LABEL, NATIVE_MODES, SCOPE_LABEL, minutes, tierLabel } from '../../delegation/delegationPresentation';
import { resolveComposerModel, resolveComposerReasoning } from '../../composerReasoning';
import { REASONING_LABELS } from '../../PaneComposerToolbarLeft';
import { Button } from '../../../ui/controls';
import { confirmDialog } from '../../../ui/ConfirmDialog';
import { Radio, Segmented } from './controls';
import { SettingsRow, SettingsSection } from './SettingsSection';
import './delegationSettings.css';

/**
 * Settings › Delegation: the delegation policy of one scope (your defaults,
 * the active workspace, the focused chat), edited as a whole and saved over
 * the revision it was read at. A chat follows its own policy, else its
 * workspace's, else your defaults.
 */

interface ProfileEntry { key: number; name: string; profile: DelegationProfileV1 }
/** A rule names its profile by the entry's key while editing, so renaming the profile never moves a rule. */
interface RuleEntry { key: number; rule: Omit<DelegationRuleV1, 'profile'>; profileKey: number | null }
type LimitKey = keyof DelegationLimitsV1;
interface Draft {
  nativeSubagents: DelegationPolicyBodyV1['nativeSubagents'];
  profiles: ProfileEntry[];
  rules: RuleEntry[];
  /** As typed: minutes for the wall time. */
  limits: Record<LimitKey, string>;
  /** The limits as read, kept while their fields are untouched (a wall time need not be whole minutes). */
  readLimits: DelegationLimitsV1;
  guidance: string;
}

const L = DELEGATION_LIMITS;
const LIMITS: ReadonlyArray<{ key: LimitKey; label: string; perUnit: number; min: number; max: number }> = [
  { key: 'maxConcurrentPerChat', label: 'Runs at once per chat', perUnit: 1, min: 1, max: L.maxConcurrentPerChat },
  { key: 'maxWallTimeMs', label: 'Minutes per run', perUnit: 60_000, min: L.minWallTimeMs / 60_000, max: L.maxWallTimeMs / 60_000 },
  { key: 'maxAttempts', label: 'Attempts per run', perUnit: 1, min: 1, max: L.maxAttempts },
  { key: 'maxTokens', label: 'Tokens per run', perUnit: 1, min: L.minTokens, max: L.maxTokens },
];

let nextKey = 0;
const newKey = () => (nextKey += 1);

const shownLimit = (limit: typeof LIMITS[number], value: number) => (limit.perUnit === 1 ? String(value) : minutes(value));

function toDraft(policy: DelegationPolicyBodyV1): Draft {
  const profiles = Object.entries(policy.profiles).map(([name, profile]) => ({ key: newKey(), name, profile }));
  return {
    nativeSubagents: policy.nativeSubagents,
    profiles,
    rules: policy.rules.map(({ profile, ...rule }) => ({ key: newKey(), rule, profileKey: profiles.find((entry) => entry.name === profile)?.key ?? null })),
    limits: Object.fromEntries(LIMITS.map((limit) => {
      const value = policy.limits?.[limit.key];
      return [limit.key, value ? shownLimit(limit, value) : ''];
    })) as Record<LimitKey, string>,
    readLimits: policy.limits ?? {},
    guidance: policy.guidance ?? '',
  };
}

const EMPTY_DRAFT = (): Draft => toDraft({ nativeSubagents: 'prompt', profiles: {}, rules: [] });

/** A limit as typed: none when empty, a number when whole and in range, else null. */
function typedLimit(draft: Draft, limit: typeof LIMITS[number]): number | undefined | null {
  const typed = draft.limits[limit.key].trim();
  if (!typed) return undefined;
  const read = draft.readLimits[limit.key];
  if (read && typed === shownLimit(limit, read)) return read;
  const value = /^\d+$/.test(typed) ? Number(typed) : NaN;
  return value >= limit.min && value <= limit.max ? value * limit.perUnit : null;
}

function toBody(draft: Draft): DelegationPolicyBodyV1 {
  const limits: DelegationLimitsV1 = {};
  for (const limit of LIMITS) {
    const value = typedLimit(draft, limit);
    if (value) limits[limit.key] = value;
  }
  const guidance = draft.guidance.trim();
  return {
    nativeSubagents: draft.nativeSubagents,
    profiles: Object.fromEntries(draft.profiles.map(({ name, profile }) => [name.trim(), profile])),
    rules: draft.rules.map(({ rule, profileKey }) => {
      const when = rule.when?.trim();
      const profile = draft.profiles.find((entry) => entry.key === profileKey)?.name.trim() ?? '';
      return { taskClass: rule.taskClass.trim(), profile, access: rule.access, ...(when ? { when } : {}) };
    }),
    ...(Object.keys(limits).length ? { limits } : {}),
    ...(guidance ? { guidance } : {}),
  };
}

/** Why the draft can't be saved, one sentence each; the backend checks the rest and says what it found. */
function draftProblems(draft: Draft): string[] {
  const problems: string[] = [];
  const names = draft.profiles.map(({ name }) => name.trim());
  if (names.length === 0) problems.push('Add a profile.');
  if (names.some((name) => !PROFILE_NAME.test(name))) problems.push('Name each profile in lowercase letters, digits, - and _, starting with a letter.');
  else if (new Set(names).size !== names.length) problems.push('Give each profile its own name.');
  for (const { name, profile } of draft.profiles) if (name.trim() && !profile.runtimeId) problems.push(`Pick a runtime for ${name.trim()}.`);
  const tasks = draft.rules.map(({ rule }) => rule.taskClass.trim());
  if (tasks.length === 0) problems.push('Add a rule.');
  if (tasks.some((task) => !TASK_CLASS.test(task))) problems.push('Write each task in lowercase snake_case, such as simple_research.');
  else if (new Set(tasks).size !== tasks.length) problems.push('Give each rule its own task.');
  for (const { rule, profileKey } of draft.rules) {
    if (rule.taskClass.trim() && !draft.profiles.some((entry) => entry.key === profileKey)) problems.push(`Pick a profile for ${rule.taskClass.trim()}.`);
  }
  for (const limit of LIMITS) {
    if (typedLimit(draft, limit) === null) problems.push(`${limit.label}: a whole number from ${limit.min.toLocaleString('en-US')} to ${limit.max.toLocaleString('en-US')}, or empty for none.`);
  }
  return problems;
}

const sameBody = (a: DelegationPolicyBodyV1, b: DelegationPolicyBodyV1) => JSON.stringify(a) === JSON.stringify(b);

function Field({ label, wide, children }: { label: string; wide?: boolean; children: (id: string) => React.ReactNode }) {
  const id = useId();
  return <div className="delegation-field" data-wide={wide ? '' : undefined}><label className="delegation-field__label" htmlFor={id}>{label}</label>{children(id)}</div>;
}

/** A profile with `patch` applied; an emptied field is left out, so the runtime's default applies. */
function patched(profile: DelegationProfileV1, patch: Partial<DelegationProfileV1>): DelegationProfileV1 {
  const next = { ...profile, ...patch };
  const out: DelegationProfileV1 = { runtimeId: next.runtimeId };
  if (next.providerId) out.providerId = next.providerId;
  if (next.modelId) out.modelId = next.modelId;
  if (next.reasoning) out.reasoning = next.reasoning;
  if (next.serviceTier) out.serviceTier = next.serviceTier;
  return out;
}

function ProfileEditor({ entry, agentStatus, connectionId, onChange, onRemove }: {
  entry: ProfileEntry;
  agentStatus: AgentStatus | null;
  connectionId: string;
  onChange: (next: Pick<ProfileEntry, 'name' | 'profile'>) => void;
  onRemove: () => void;
}) {
  const { profile } = entry;
  const catalog = useRuntimeCatalog({ enabled: !!profile.runtimeId, connectionId, runtime: profile.runtimeId, provider: profile.providerId });
  const binding = { runtime: profile.runtimeId, provider: profile.providerId, model: profile.modelId, reasoning: profile.reasoning, source: 'global' as const };
  const reasoning = resolveComposerReasoning(binding, agentStatus, catalog.capabilities, catalog.models, catalog.providers);
  const tiers = resolveComposerModel(binding, agentStatus, catalog.models, catalog.providers)?.serviceTiers ?? [];
  const runtimes = filterAvailableRuntimes(agentStatus?.availableRuntimes ?? []);
  const set = (patch: Partial<DelegationProfileV1>) => onChange({ name: entry.name, profile: patched(profile, patch) });
  const tierMissing = !!profile.serviceTier && !catalog.loading && !catalog.error && !tiers.some((tier) => tier.id === profile.serviceTier);
  const name = entry.name.trim();
  return (
    <div className="delegation-item" role="group" aria-label={name ? `Profile ${name}` : 'New profile'}>
      <div className="delegation-item__fields">
        <Field label="Name">{(id) => (
          <input id={id} className="ui-input" value={entry.name} placeholder="codex-quick" spellCheck={false} autoComplete="off" maxLength={L.name}
            onChange={(event) => onChange({ name: event.target.value, profile })} />
        )}</Field>
        {/* A model belongs to one runtime: switching starts from the new runtime's defaults, keeping the speed. */}
        <Field label="Runtime">{(id) => (
          <select id={id} className="ui-select" value={profile.runtimeId}
            onChange={(event) => onChange({ name: entry.name, profile: patched({ runtimeId: event.target.value }, { serviceTier: profile.serviceTier }) })}>
            <option value="" disabled>Pick one</option>
            {profile.runtimeId && !runtimes.some((runtime) => runtime.id === profile.runtimeId) && <option value={profile.runtimeId}>{profile.runtimeId}</option>}
            {runtimes.map((runtime) => <option key={runtime.id} value={runtime.id}>{shortRuntimeLabel(runtime.label)}</option>)}
          </select>
        )}</Field>
        {(catalog.providers.length > 1 || !!profile.providerId) && <Field label="Provider">{(id) => (
          <select id={id} className="ui-select" value={profile.providerId ?? ''} onChange={(event) => set({ providerId: event.target.value, modelId: undefined, reasoning: undefined })}>
            <option value="">Default</option>
            {profile.providerId && !catalog.providers.some((provider) => provider.id === profile.providerId) && <option value={profile.providerId}>{profile.providerId}</option>}
            {catalog.providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.label}</option>)}
          </select>
        )}</Field>}
        {profile.runtimeId && <Field label="Model">{(id) => (
          <select id={id} className="ui-select" value={profile.modelId ?? ''} onChange={(event) => set({ modelId: event.target.value, reasoning: undefined })}>
            <option value="">Default</option>
            {profile.modelId && !catalog.models.some((model) => model.id === profile.modelId)
              && <option value={profile.modelId}>{modelDisplayLabel(profile.runtimeId, profile.modelId, catalog.models)}</option>}
            {catalog.models.map((model) => <option key={model.id} value={model.id}>{model.label || model.id}</option>)}
          </select>
        )}</Field>}
        {(reasoning.levels.length > 0 || !!profile.reasoning) && <Field label="Reasoning">{(id) => (
          <select id={id} className="ui-select" value={profile.reasoning ?? ''} onChange={(event) => set({ reasoning: event.target.value as DelegationProfileV1['reasoning'] })}>
            <option value="">Default</option>
            {profile.reasoning && !reasoning.levels.includes(profile.reasoning) && <option value={profile.reasoning}>{REASONING_LABELS[profile.reasoning] ?? profile.reasoning}</option>}
            {reasoning.levels.map((level) => <option key={level} value={level}>{REASONING_LABELS[level] ?? level}</option>)}
          </select>
        )}</Field>}
        {(tiers.length > 0 || !!profile.serviceTier) && <Field label="Speed">{(id) => (
          <select id={id} className="ui-select" value={profile.serviceTier ?? ''} onChange={(event) => set({ serviceTier: event.target.value })}>
            <option value="">Standard</option>
            {tierMissing && <option value={profile.serviceTier}>{tierLabel(profile.serviceTier!)}</option>}
            {tiers.map((tier) => <option key={tier.id} value={tier.id}>{tier.name}</option>)}
          </select>
        )}</Field>}
      </div>
      {tierMissing && <p className="settings-row__note" role="status">{tierLabel(profile.serviceTier!)} is not listed for this model.</p>}
      <div className="delegation-item__actions">
        <Button size="sm" variant="ghost" onClick={onRemove}>Remove profile</Button>
      </div>
    </div>
  );
}

function RuleEditor({ entry, profiles, onChange, onRemove }: {
  entry: RuleEntry;
  profiles: readonly ProfileEntry[];
  onChange: (next: Pick<RuleEntry, 'rule' | 'profileKey'>) => void;
  onRemove: () => void;
}) {
  const { rule, profileKey } = entry;
  const set = (patch: Partial<RuleEntry['rule']>) => onChange({ rule: { ...rule, ...patch }, profileKey });
  const task = rule.taskClass.trim();
  return (
    <div className="delegation-item" role="group" aria-label={task ? `Rule ${task}` : 'New rule'}>
      <div className="delegation-item__fields">
        <Field label="Task">{(id) => (
          <input id={id} className="ui-input" value={rule.taskClass} placeholder="simple_research" spellCheck={false} autoComplete="off" maxLength={L.taskClass}
            onChange={(event) => set({ taskClass: event.target.value })} />
        )}</Field>
        <Field label="Profile">{(id) => (
          <select id={id} className="ui-select" value={profiles.some((profile) => profile.key === profileKey) ? String(profileKey) : ''}
            onChange={(event) => onChange({ rule, profileKey: Number(event.target.value) })}>
            <option value="" disabled>Pick one</option>
            {profiles.map((profile) => <option key={profile.key} value={profile.key}>{profile.name.trim() || 'Unnamed'}</option>)}
          </select>
        )}</Field>
        <Field label="Access">{(id) => (
          <select id={id} className="ui-select" value={rule.access} onChange={(event) => set({ access: event.target.value as DelegationAccess })}>
            {DELEGATION_ACCESS.map((access) => <option key={access} value={access}>{ACCESS_LABEL[access]}</option>)}
          </select>
        )}</Field>
        <Field label="When" wide>{(id) => (
          <input id={id} className="ui-input" value={rule.when ?? ''} placeholder="Optional" maxLength={L.when}
            onChange={(event) => set({ when: event.target.value })} />
        )}</Field>
      </div>
      <div className="delegation-item__actions">
        <Button size="sm" variant="ghost" onClick={onRemove}>Remove rule</Button>
      </div>
    </div>
  );
}

type Load = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; saved: DelegationPolicyV1 | null };
const CHANGED = 'It changed somewhere else since you opened it.';

function PolicyEditor({ connectionId, scopeRef }: { connectionId: string; scopeRef: DelegationScopeRef }) {
  const { agentStatus } = useChatProjects();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [nonce, setNonce] = useState(0);
  // Null while nothing is saved here and no policy is being made.
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [error, setError] = useState<{ message: string; changed?: boolean } | null>(null);
  const guidanceId = useId();
  const { scope, workspaceId, nodeId } = scopeRef;
  useEffect(() => {
    const controller = new AbortController();
    setLoad({ status: 'loading' });
    fetchDelegationPolicy(connectionId, { scope, workspaceId, nodeId }, controller.signal).then((saved) => {
      setLoad({ status: 'ready', saved });
      setDraft(saved ? toDraft(saved) : null);
      setError(null);
      setProblems([]);
    }, () => { if (!controller.signal.aborted) setLoad({ status: 'failed' }); });
    return () => controller.abort();
  }, [connectionId, scope, workspaceId, nodeId, nonce]);
  const reload = useCallback(() => setNonce((value) => value + 1), []);

  if (load.status === 'loading') return <p className="settings-section__status" role="status">Loading…</p>;
  if (load.status === 'failed') {
    return <div className="settings-section__block delegation-empty">
      <p className="settings-section__error" role="alert">Couldn’t load the policy.</p>
      <Button size="sm" onClick={reload}>Retry</Button>
    </div>;
  }
  const { saved } = load;
  if (!draft) {
    return (
      <SettingsSection title="Policy" aside="Not set">
        <div className="settings-section__block delegation-empty">
          <p className="settings-section__status">No delegation policy here yet.</p>
          <Button size="sm" onClick={() => setDraft(EMPTY_DRAFT())}>Create policy</Button>
        </div>
      </SettingsSection>
    );
  }

  const body = toBody(draft);
  const dirty = !saved || !sameBody(body, toBody(toDraft(saved)));
  const update = (patch: Partial<Draft>) => { setDraft({ ...draft, ...patch }); setProblems([]); };
  // One request at a time: the other actions wait (aria-disabled) while a save or delete is in flight.
  const idle = (action: () => void) => () => { if (!busy) action(); };

  const save = async () => {
    const found = draftProblems(draft);
    setProblems(found);
    if (found.length > 0) return;
    setBusy('save');
    setError(null);
    try {
      const result = await saveDelegationPolicy(connectionId, scopeRef, body, saved?.revision ?? null);
      if (result.ok) {
        setLoad({ status: 'ready', saved: result.value });
        setDraft(toDraft(result.value));
      } else if ('problems' in result.refusal) setProblems(result.refusal.problems);
      else setError({ message: CHANGED, changed: true });
    } catch {
      setError({ message: 'Could not save. Try again.' });
    } finally {
      setBusy(null);
    }
  };
  const remove = async (revision: number) => {
    const ok = await confirmDialog({
      title: 'Delete this policy?',
      message: `${SCOPE_LABEL[scope]} stops using it. You can't undo this.`,
      confirmLabel: 'Delete policy',
    });
    if (!ok) return;
    setBusy('delete');
    setError(null);
    try {
      const result = await deleteDelegationPolicy(connectionId, scopeRef, revision);
      if (result.ok) {
        setLoad({ status: 'ready', saved: null });
        setDraft(null);
      } else setError({ message: CHANGED, changed: true });
    } catch {
      setError({ message: 'Could not delete. Try again.' });
    } finally {
      setBusy(null);
    }
  };

  return <>
    <SettingsSection title="Claude subagents">
      <div className="settings-section__block">
        <Radio label="Claude subagents" opts={NATIVE_MODES} value={draft.nativeSubagents} onChange={(nativeSubagents) => update({ nativeSubagents })} />
      </div>
    </SettingsSection>
    <SettingsSection title="Profiles">
      {draft.profiles.map((entry) => (
        <ProfileEditor key={entry.key} entry={entry} agentStatus={agentStatus} connectionId={connectionId}
          onChange={(next) => update({ profiles: draft.profiles.map((item) => item.key === entry.key ? { ...item, ...next } : item) })}
          onRemove={() => update({ profiles: draft.profiles.filter((item) => item.key !== entry.key) })} />
      ))}
      <div className="settings-section__block">
        <Button size="sm" disabled={draft.profiles.length >= L.profiles}
          onClick={() => update({ profiles: [...draft.profiles, { key: newKey(), name: '', profile: { runtimeId: '' } }] })}>Add profile</Button>
      </div>
    </SettingsSection>
    <SettingsSection title="Rules">
      {draft.rules.map((entry) => (
        <RuleEditor key={entry.key} entry={entry} profiles={draft.profiles}
          onChange={(next) => update({ rules: draft.rules.map((item) => item.key === entry.key ? { ...item, ...next } : item) })}
          onRemove={() => update({ rules: draft.rules.filter((item) => item.key !== entry.key) })} />
      ))}
      <div className="settings-section__block">
        <Button size="sm" disabled={draft.profiles.length === 0 || draft.rules.length >= L.rules}
          onClick={() => update({ rules: [...draft.rules, { key: newKey(), rule: { taskClass: '', access: 'read_only' }, profileKey: draft.profiles[0].key }] })}>
          Add rule
        </Button>
      </div>
    </SettingsSection>
    <SettingsSection title="Limits">
      {LIMITS.map(({ key, label }) => (
        <SettingsRow key={key} label={label} control={(
          <input className="ui-input delegation-limit" inputMode="numeric" aria-label={label} placeholder="No limit" value={draft.limits[key]}
            onChange={(event) => update({ limits: { ...draft.limits, [key]: event.target.value } })} />
        )} />
      ))}
    </SettingsSection>
    <SettingsSection title="Guidance">
      <div className="settings-section__block">
        <label className="sr-only" htmlFor={guidanceId}>Guidance</label>
        <textarea id={guidanceId} className="ui-input delegation-guidance" rows={3} maxLength={L.guidance} value={draft.guidance}
          placeholder="How to tell simple research from simple execution"
          onChange={(event) => update({ guidance: event.target.value })} />
      </div>
    </SettingsSection>
    <div className="settings-section__block delegation-actions">
      <Button variant="primary" disabled={!dirty} busy={busy === 'save'} busyLabel="Saving…" aria-disabled={!!busy || undefined}
        onClick={idle(() => { void save(); })}>Save policy</Button>
      {saved && dirty && <Button variant="ghost" aria-disabled={!!busy || undefined} onClick={idle(() => setDraft(toDraft(saved)))}>Discard changes</Button>}
      <span className="delegation-actions__state">{saved ? `Version ${saved.revision}` : 'Not saved'}</span>
      {saved
        ? <Button danger busy={busy === 'delete'} busyLabel="Deleting…" aria-disabled={!!busy || undefined}
          onClick={idle(() => { void remove(saved.revision); })}>Delete policy</Button>
        : <Button variant="ghost" aria-disabled={!!busy || undefined} onClick={idle(() => setDraft(null))}>Cancel</Button>}
    </div>
    {problems.length > 0 && <div className="settings-row__note delegation-problems" role="alert">{problems.map((problem) => <p key={problem}>{problem}</p>)}</div>}
    {error && <p className="settings-row__note" role="alert">
      {error.message}{error.changed && <> <button type="button" className="settings-row__link" onClick={reload}>Reload</button></>}
    </p>}
  </>;
}

export function DelegationPane() {
  const { activeProject } = useChatProjects();
  const { focusedNodeId } = useChatStore();
  const projectId = activeProject?.id ?? null;
  const chatTitle = useStructuralSelector(useCallback((nodes: Record<string, ChatNodeState>) => {
    const node = focusedNodeId ? nodes[focusedNodeId] : undefined;
    return node && node.projectId === projectId ? node.title || 'Untitled' : null;
  }, [focusedNodeId, projectId]));
  const scopes = DELEGATION_SCOPES.filter((scope) => scope === 'user' || (scope === 'workspace' ? !!projectId : chatTitle !== null));
  const [picked, setPicked] = useState<DelegationScope>('user');
  const scope = scopes.includes(picked) ? picked : 'user';
  const scopeRef: DelegationScopeRef = {
    scope,
    workspaceId: scope === 'user' ? null : projectId,
    nodeId: scope === 'chat' ? focusedNodeId : null,
  };
  const connectionId = activeProject ? projectConnectionId(activeProject) : LOCAL_BACKEND_CONNECTION_ID;
  const where = scope === 'workspace' ? activeProject?.name : scope === 'chat' ? chatTitle : 'Every chat, unless its workspace or the chat has its own.';
  return <>
    <SettingsSection title="Applies to">
      <SettingsRow label="Applies to" description={where}
        control={scopes.length > 1 && <Segmented label="Applies to" opts={scopes.map((value) => ({ value, label: SCOPE_LABEL[value] }))} value={scope} onChange={setPicked} />} />
    </SettingsSection>
    <PolicyEditor key={`${connectionId}:${scope}:${scopeRef.workspaceId}:${scopeRef.nodeId}`} connectionId={connectionId} scopeRef={scopeRef} />
  </>;
}
