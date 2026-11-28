import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { folderWithin, normalizeWritableFolder, shortRuntimeLabel, WRITABLE_FOLDER_LIMITS } from 'michi-shared';
import type { ChatNodeState } from '../../../../state/chatTypes';
import { useChatProjects, useChatStore, useStructuralSelector } from '../../../../state/chatStore';
import { requestChatDraft } from '../../../../state/chatDraftRequests';
import { isLocalConnectionId, LOCAL_BACKEND_CONNECTION_ID, projectConnectionId } from '../../../../config/backendConnections';
import { useRuntimeCatalog } from '../../../../hooks/useRuntimeCatalog';
import { filterAvailableRuntimes } from '../../../../lib/runtimeVisibility';
import { modelDisplayLabel } from '../../../../lib/modelLabel';
import { isImeComposing } from '../../../../lib/ime';
import type { AgentStatus } from '../../../../services/api';
import {
  DELEGATION_ACCESS, DELEGATION_LIMITS, DELEGATION_SCOPES, deleteDelegationPolicy, fetchDelegationView, saveDelegationPolicy,
  type DelegationPolicyV1, type DelegationProfileV1, type DelegationScope, type DelegationScopeRef, type DelegationViewV1,
} from '../../../../services/api/delegationPolicies';
import { delegationViewKey, forgetDelegationViews, peekDelegationView, rememberDelegationView } from './delegationViewCache';
import { ACCESS_LABEL, NATIVE_MODES, SCOPE_LABEL, tierLabel } from '../../delegation/delegationPresentation';
import { resolveComposerModel, resolveComposerReasoning } from '../../composerReasoning';
import { REASONING_LABELS } from '../../PaneComposerToolbarLeft';
import { RuntimeDot, runtimeName } from '../../workflows/RuntimeDot';
import { BranchIcon, ChevronLeftIcon, CloseIcon, EyeIcon, FolderIcon, GaugeIcon, PlusIcon, SubagentIcon } from '../../icons';
import { HoverTip } from '../../../ui/Popover';
import { Button, Switch } from '../../../ui/controls';
import { confirmDialog } from '../../../ui/ConfirmDialog';
import { SEGMENTED_MAX, Segmented } from '../../../ui/Segmented';
import { Radio } from './controls';
import { findRowButton, HistoryEmpty, HistoryGroup } from './HistoryList';
import { SettingsSkeleton, SettingsErrorRow } from './SettingsStatus';
import { SettingsFormFooter, SettingsNavRow, SettingsRow, SettingsSection } from './SettingsSection';
import { useSettingsBack, useSettingsHeaderAction, useSettingsPageTitle, useSettingsPhone } from './settingsPhone';
import { uiOnlyRefusalMessage } from './uiOnlyRefusal';
import {
  draftProblems, EMPTY_DRAFT, LIMITS, limitsLine, newRoute, routeProblems, routeTaskClass, sameBody, toBody, toDraft,
  type Draft, type LimitKey, type RouteEntry,
} from './delegationDraft';
import './history.css';
import './delegationSettings.css';

/**
 * Settings › Delegation: the delegation policy of one scope (your defaults,
 * the active workspace, the focused chat). The page lists its routes, each a
 * kind of task and the runtime and model it goes to; a route, the limits and
 * the notes for the agent open as levels of the page, as a skill does in
 * Settings › Skills. A chat follows its own policy, else its workspace's,
 * else your defaults; a scope without one shows the policy it follows.
 * Delegate tasks turns the scope's policy off and on, keeping its routes,
 * and saves at once; turning a followed policy off saves a copy of it here.
 */

const L = DELEGATION_LIMITS;
const CHANGED = 'It changed somewhere else since you opened it.';

const FOLLOWS: Record<DelegationScope, string> = { user: 'Follows your defaults.', workspace: 'Follows this workspace’s policy.', chat: 'Follows this chat’s policy.' };
/** What deleting a scope's policy leaves its chats with. */
const AFTER_DELETE: Record<DelegationScope, string> = {
  user: 'Chats stop delegating, unless their workspace or the chat has a policy of its own.',
  workspace: 'Chats here go back to your defaults.',
  chat: 'This chat goes back to its workspace’s policy, or your defaults.',
};
/** Who the words left in a chat's composer ask the agent to set delegation up for (its propose_delegation_policy scope). */
const AGENT_TARGET: Record<DelegationScope, string> = { user: 'every workspace', workspace: 'this workspace', chat: 'this chat' };

const NATIVE_OPTIONS = NATIVE_MODES.map(({ value, label }) => ({ value, label }));
const nativeDescription = (mode: Draft['nativeSubagents']) => NATIVE_MODES.find((option) => option.value === mode)?.description;

/** Bars of a reasoning level, out of four. */
const REASONING_BARS: Record<string, number> = { minimal: 1, low: 1, medium: 2, high: 3, xhigh: 4, max: 4 };

function ReasoningMeter({ level }: { level: string }) {
  const on = REASONING_BARS[level] ?? 2;
  return <span className="delegation-meter" aria-hidden="true">{[1, 2, 3, 4].map((bar) => <i key={bar} data-on={bar <= on || undefined} />)}</span>;
}

/** The last 7 days of a route's Runs, one bar a day, and their number. */
function Usage({ counts }: { counts: readonly number[] }) {
  const total = counts.reduce((sum, count) => sum + count, 0);
  const most = Math.max(1, ...counts);
  const words = total ? `${total} ${total === 1 ? 'run' : 'runs'} in the last 7 days` : 'No runs in the last 7 days';
  return <span className="delegation-usage" data-none={total ? undefined : ''} role="img" aria-label={words} title={words}>
    <span className="delegation-usage__bars" aria-hidden="true">{counts.map((count, day) => <i key={day} style={{ '--h': count ? Math.max(3, Math.round(count / most * 14)) : 1 } as React.CSSProperties} />)}</span>
    <b aria-hidden="true">{total || '—'}</b>
  </span>;
}

/** A route in the list: its kind of task, where it goes, and how often it went there. */
function RouteRow({ route, connectionId, counts, onOpen }: {
  route: RouteEntry;
  connectionId: string;
  counts?: readonly number[];
  /** Absent while the routes are another scope's. */
  onOpen?: () => void;
}) {
  const { profile } = route;
  const catalog = useRuntimeCatalog({ enabled: !!profile.runtimeId && !!profile.modelId, connectionId, runtime: profile.runtimeId, provider: profile.providerId });
  const summaryId = useId();
  const label = route.label.trim() || 'Untitled route';
  const runtime = profile.runtimeId ? runtimeName(profile.runtimeId) : 'No runtime';
  const model = profile.modelId ? modelDisplayLabel(profile.runtimeId, profile.modelId, catalog.models) : 'Default model';
  const summary = [`${runtime} ${model}`, profile.reasoning && (REASONING_LABELS[profile.reasoning] ?? profile.reasoning), profile.serviceTier && tierLabel(profile.serviceTier), ACCESS_LABEL[route.access]]
    .filter(Boolean).join(' · ');
  const Access = { read: EyeIcon, scoped_write: FolderIcon, write: BranchIcon }[route.access];
  const text = <>
    <span className="settings-history__title">{label}</span>
    {route.when.trim() && <span className="settings-history__meta"><span>{route.when.trim()}</span></span>}
  </>;
  return <li className="settings-history__row delegation-route" data-history-key={routeTaskClass(route)} data-static={onOpen ? undefined : ''}>
    <span className="settings-history__lead"><span className="settings-history__kind" data-access={route.access} aria-hidden="true"><Access /></span></span>
    {onOpen
      ? <button type="button" className="settings-history__open" data-history-open={routeTaskClass(route)} aria-label={label} aria-describedby={summaryId} onClick={onOpen}>{text}</button>
      : <div className="settings-history__open">{text}</div>}
    <span className="delegation-route__target">
      <span className="delegation-route__arrow" aria-hidden="true">→</span>
      <span className="delegation-chip" title={summary} aria-hidden="true">
        {profile.runtimeId && <RuntimeDot runtimeId={profile.runtimeId} />}
        <span className="delegation-chip__runtime">{runtime}</span>
        <span className="delegation-chip__model">{model}</span>
        {profile.reasoning && <ReasoningMeter level={profile.reasoning} />}
        {profile.serviceTier && <GaugeIcon size="sm" />}
      </span>
      <span id={summaryId} className="sr-only">{summary}</span>
    </span>
    {counts ? <Usage counts={counts} /> : <span />}
  </li>;
}

/** A level of the page: Back above its title, Escape and the phone's header Back return to the list. */
function Level({ backLabel, title, kind, onBack, footer, children }: {
  backLabel: string;
  title: string;
  kind: React.ReactNode;
  onBack: () => void;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  const phone = useSettingsPhone();
  const heading = useRef<HTMLHeadingElement>(null);
  useSettingsBack(onBack);
  useSettingsPageTitle(true);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  return <div className="settings-history__detail delegation-level"
    onKeyDown={(event) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.stopPropagation(); onBack(); } }}>
    {!phone && <button type="button" className="settings-history__back" onClick={onBack}><ChevronLeftIcon aria-hidden="true" />{backLabel}</button>}
    <h1 ref={heading} tabIndex={-1} className="terminal-settings-heading">{title}</h1>
    <p className="settings-history__detail-kind">{kind}</p>
    {children}
    {footer}
  </div>;
}

/** A field over the width of the page: name, what it is for, then the control. */
function Field({ label, help, children }: { label: string; help: React.ReactNode; children: (id: string, describedBy: string) => React.ReactNode }) {
  const id = useId();
  return <div className="delegation-field">
    <label className="settings-row__label" htmlFor={id}>{label}</label>
    <p className="settings-row__desc" id={`${id}-help`}>{help}</p>
    {children(id, `${id}-help`)}
  </div>;
}

function FoldersField({ folders, onChange }: { folders: string[]; onChange: (folders: string[]) => void }) {
  const [input, setInput] = useState('');
  const [problem, setProblem] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const add = () => {
    const result = normalizeWritableFolder(input);
    if (!result.ok) {
      // The shared message is written for agents; shown here it reads as a sentence.
      setProblem(`${result.message.charAt(0).toUpperCase()}${result.message.slice(1)}.`);
      return;
    }
    const { folder } = result;
    const parent = folders.find((listed) => folderWithin(folder, listed));
    if (parent) {
      setProblem(parent === folder ? `${folder} is already listed.` : `${parent} already includes ${folder}.`);
      return;
    }
    const kept = folders.filter((listed) => !folderWithin(listed, folder));
    if (kept.length >= WRITABLE_FOLDER_LIMITS.folders) {
      setProblem(`Use at most ${WRITABLE_FOLDER_LIMITS.folders} folders.`);
      return;
    }
    onChange([...kept, folder]);
    setInput('');
    setProblem('');
    inputRef.current?.focus();
  };
  return <Field label="Folders" help="Enter paths relative to the workspace.">{(id, help) => <>
    {folders.length > 0 && <div className="delegation-folder-list">{folders.map((folder) => (
      <span className="delegation-chip delegation-folder" key={folder}>
        <span className="delegation-chip__model" title={folder}>{folder}</span>
        <HoverTip label={`Remove ${folder}`}>
          <button type="button" className="t-icon-btn" aria-label={`Remove ${folder}`} onClick={() => {
            onChange(folders.filter((listed) => listed !== folder));
            setProblem('');
            inputRef.current?.focus();
          }}><CloseIcon size="sm" /></button>
        </HoverTip>
      </span>
    ))}</div>}
    <div className="delegation-folder-input">
      <input id={id} ref={inputRef} className="ui-input" placeholder="docs/" spellCheck={false} autoComplete="off" value={input}
        aria-invalid={!!problem} aria-describedby={problem ? `${help} ${id}-problem` : help}
        onChange={(event) => { setInput(event.target.value); setProblem(''); }}
        onKeyDown={(event) => { if (event.key === 'Enter' && !isImeComposing(event)) { event.preventDefault(); add(); } }} />
      <Button disabled={!input.trim()} onClick={add}>Add folder</Button>
    </div>
    {problem && <p id={`${id}-problem`} className="delegation-problems" role="alert">{problem}</p>}
  </>}</Field>;
}

/** One route's level: what it is called, when the agent picks it, what it runs on and what it may touch. */
function RouteEditor({ route, agentStatus, connectionId, problems, onChange }: {
  route: RouteEntry;
  agentStatus: AgentStatus | null;
  connectionId: string;
  problems: readonly string[];
  onChange: (next: RouteEntry) => void;
}) {
  const { profile } = route;
  const catalog = useRuntimeCatalog({ enabled: !!profile.runtimeId, connectionId, runtime: profile.runtimeId, provider: profile.providerId });
  const binding = { runtime: profile.runtimeId, provider: profile.providerId, model: profile.modelId, reasoning: profile.reasoning, source: 'global' as const };
  const reasoning = resolveComposerReasoning(binding, agentStatus, catalog.capabilities, catalog.models, catalog.providers);
  const tiers = resolveComposerModel(binding, agentStatus, catalog.models, catalog.providers)?.serviceTiers ?? [];
  const runtimes = filterAvailableRuntimes(agentStatus?.availableRuntimes ?? []);
  const ids = { runtime: useId(), provider: useId(), model: useId(), reasoning: useId(), speed: useId() };
  const setProfile = (patch: Partial<DelegationProfileV1>) => onChange({ ...route, profile: { ...profile, ...patch } });
  const tierMissing = !!profile.serviceTier && !catalog.loading && !catalog.error && !tiers.some((tier) => tier.id === profile.serviceTier);
  const task = routeTaskClass(route);
  const nameProblem = problems.find((line) => line.startsWith('Name') || line.startsWith('Give each route'));
  // A level the catalog doesn't list stays choosable, so the control shows what is saved.
  const levels = profile.reasoning && !reasoning.levels.includes(profile.reasoning) ? [...reasoning.levels, profile.reasoning] : reasoning.levels;
  const levelOptions = [{ value: '', label: 'Default' }, ...levels.map((level) => ({ value: level, label: REASONING_LABELS[level] ?? level }))];
  const tierOptions = [...tiers.map((tier) => ({ value: tier.id, label: tier.name })), ...(tierMissing ? [{ value: profile.serviceTier!, label: tierLabel(profile.serviceTier!) }] : [])];
  return <>
    <div className="settings-section"><div className="settings-section__body">
      <Field label="Name" help={task ? <>Saved as <code>{task}</code></> : 'What kind of task this is, in a few words.'}>{(id, help) => (
        <input id={id} className="ui-input" aria-describedby={help} aria-invalid={!!nameProblem} value={route.label} placeholder="Quick research"
          spellCheck={false} autoComplete="off" maxLength={L.taskClass} onChange={(event) => onChange({ ...route, label: event.target.value })} />
      )}</Field>
      <Field label="When" help="The agent reads this to pick the route.">{(id, help) => (
        <textarea id={id} className="ui-input" aria-describedby={help} rows={2} value={route.when} placeholder="Optional" maxLength={L.when}
          onChange={(event) => onChange({ ...route, when: event.target.value })} />
      )}</Field>
    </div></div>
    <SettingsSection title="Runs on">
      {/* A model belongs to one runtime: switching starts from the new runtime's defaults, keeping the speed. */}
      <SettingsRow label="Runtime" labelFor={ids.runtime} control={(
        <select id={ids.runtime} className="ui-select settings-row__select" value={profile.runtimeId}
          onChange={(event) => onChange({ ...route, profile: { runtimeId: event.target.value, ...(profile.serviceTier ? { serviceTier: profile.serviceTier } : {}) } })}>
          <option value="" disabled>Pick one</option>
          {profile.runtimeId && !runtimes.some((runtime) => runtime.id === profile.runtimeId) && <option value={profile.runtimeId}>{profile.runtimeId}</option>}
          {runtimes.map((runtime) => <option key={runtime.id} value={runtime.id}>{shortRuntimeLabel(runtime.label)}</option>)}
        </select>
      )} />
      {(catalog.providers.length > 1 || !!profile.providerId) && <SettingsRow label="Provider" labelFor={ids.provider} control={(
        <select id={ids.provider} className="ui-select settings-row__select" value={profile.providerId ?? ''}
          onChange={(event) => setProfile({ providerId: event.target.value || undefined, modelId: undefined, reasoning: undefined })}>
          <option value="">Default</option>
          {profile.providerId && !catalog.providers.some((provider) => provider.id === profile.providerId) && <option value={profile.providerId}>{profile.providerId}</option>}
          {catalog.providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.label}</option>)}
        </select>
      )} />}
      {(catalog.models.length > 0 || !!profile.modelId) && <SettingsRow label="Model" labelFor={ids.model} control={(
        <select id={ids.model} className="ui-select settings-row__select" value={profile.modelId ?? ''}
          onChange={(event) => setProfile({ modelId: event.target.value || undefined, reasoning: undefined })}>
          <option value="">Default</option>
          {profile.modelId && !catalog.models.some((model) => model.id === profile.modelId)
            && <option value={profile.modelId}>{modelDisplayLabel(profile.runtimeId, profile.modelId, catalog.models)}</option>}
          {catalog.models.map((model) => <option key={model.id} value={model.id}>{model.label || model.id}</option>)}
        </select>
      )} />}
      {levels.length > 0 && <SettingsRow label="Reasoning effort" labelFor={levelOptions.length > SEGMENTED_MAX ? ids.reasoning : undefined} control={levelOptions.length > SEGMENTED_MAX
        ? <select id={ids.reasoning} className="ui-select settings-row__select" value={profile.reasoning ?? ''}
          onChange={(event) => setProfile({ reasoning: (event.target.value || undefined) as DelegationProfileV1['reasoning'] })}>
          {levelOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        : <Segmented label="Reasoning effort" opts={levelOptions} value={profile.reasoning ?? ''}
          onChange={(value) => setProfile({ reasoning: (value || undefined) as DelegationProfileV1['reasoning'] })} />} />}
      {tierOptions.length === 1
        ? <SettingsRow label={tierOptions[0].label} reason={tierMissing ? `${tierOptions[0].label} is not listed for this model.` : undefined}
          control={<Switch aria-label={tierOptions[0].label} on={profile.serviceTier === tierOptions[0].value}
            onChange={(on) => setProfile({ serviceTier: on ? tierOptions[0].value : undefined })} />} />
        : tierOptions.length > 1 && <SettingsRow label="Speed" labelFor={ids.speed} reason={tierMissing ? `${tierLabel(profile.serviceTier!)} is not listed for this model.` : undefined} control={(
          <select id={ids.speed} className="ui-select settings-row__select" value={profile.serviceTier ?? ''} onChange={(event) => setProfile({ serviceTier: event.target.value || undefined })}>
            <option value="">Standard</option>
            {tierOptions.map((tier) => <option key={tier.value} value={tier.value}>{tier.label}</option>)}
          </select>
        )} />}
    </SettingsSection>
    <SettingsSection title="Access">
      <div className="settings-section__block">
        <Radio label="Access" value={route.access} onChange={(access) => onChange({ ...route, access })}
          opts={DELEGATION_ACCESS.map((access) => ({ value: access, label: ACCESS_LABEL[access], description: ACCESS_HELP[access] }))} />
      </div>
      {route.access === 'scoped_write' && <FoldersField folders={route.writable} onChange={(writable) => onChange({ ...route, writable })} />}
    </SettingsSection>
  </>;
}

const ACCESS_HELP: Record<RouteEntry['access'], string> = {
  read: 'Reads the workspace and answers. Changes no files.',
  scoped_write: 'Writes only in these folders: in a worktree with Git, in place without.',
  write: 'Edits in a Git worktree of its own; you apply its changes. Without Git, edits in place.',
};

function LimitsEditor({ draft, onChange }: { draft: Draft; onChange: (key: LimitKey, value: number | undefined) => void }) {
  const baseId = useId();
  return <div className="settings-section"><div className="settings-section__body">
    {LIMITS.map((limit) => {
      const id = `${baseId}-${limit.key}`;
      const value = draft.limits[limit.key];
      // A saved value between the choices stays one of them.
      const choices = value && !limit.presets.includes(value) ? [...limit.presets, value].sort((a, b) => a - b) : limit.presets;
      return <SettingsRow key={limit.key} label={limit.label} labelFor={id} description={limit.description} control={(
        <select id={id} className="ui-select settings-row__select" value={value ?? ''} onChange={(event) => onChange(limit.key, event.target.value ? Number(event.target.value) : undefined)}>
          {choices.map((choice) => <option key={choice} value={choice}>{limit.format(choice)}</option>)}
          <option value="">No limit</option>
        </select>
      )} />;
    })}
  </div></div>;
}

type Load =
  | { status: 'loading' }
  | { status: 'failed' }
  | ({ status: 'ready' } & DelegationViewV1);

type Level =
  | { kind: 'route'; key: number; before: RouteEntry }
  | { kind: 'new'; route: RouteEntry }
  | { kind: 'limits' }
  | { kind: 'notes' };

function PolicyEditor({ connectionId, scopeRef, appliesTo, askAgent }: {
  connectionId: string;
  scopeRef: DelegationScopeRef;
  /** The scope picker, shown above the list, with the on/off row under it. */
  appliesTo: (followsNote: string | null, toggle?: React.ReactNode) => React.ReactNode;
  /** Continue in a chat, whose agent proposes the policy; absent where no chat can take it. */
  askAgent?: (change: boolean) => void;
}) {
  const { agentStatus } = useChatProjects();
  const cacheKey = delegationViewKey(connectionId, scopeRef);
  // The view read last time shows at once; the read below replaces it.
  const [load, setLoad] = useState<Load>(() => {
    const cached = peekDelegationView(cacheKey);
    return cached ? { status: 'ready', ...cached } : { status: 'loading' };
  });
  const [nonce, setNonce] = useState(0);
  // Null while nothing is saved here and no policy is being made.
  const [draft, setDraft] = useState<Draft | null>(() => {
    const saved = peekDelegationView(cacheKey)?.saved;
    return saved ? toDraft(saved) : null;
  });
  const [level, setLevel] = useState<Level | null>(null);
  const [busy, setBusy] = useState<'save' | 'delete' | 'toggle' | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [error, setError] = useState<{ message: string; changed?: boolean } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const notesId = useId();
  const { scope, workspaceId, nodeId } = scopeRef;
  // What the page shows when a read lands, which keeps edits made meanwhile.
  const shownRef = useRef({ load, draft });
  useLayoutEffect(() => { shownRef.current = { load, draft }; });
  // Reload asks for the scope as it is now, edits or not.
  const forced = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    const key = delegationViewKey(connectionId, { scope, workspaceId, nodeId });
    const replace = forced.current || shownRef.current.load.status !== 'ready';
    forced.current = false;
    if (replace) setLoad({ status: 'loading' });
    fetchDelegationView(connectionId, { scope, workspaceId, nodeId }, controller.signal).then((view) => {
      if (controller.signal.aborted) return;
      rememberDelegationView(key, connectionId, view);
      const shown = shownRef.current;
      const before = shown.load.status === 'ready' ? shown.load.saved : null;
      const edited = !replace && !!shown.draft && (!before || !sameBody(toBody(shown.draft), toBody(toDraft(before))));
      // Edits over a revision changed elsewhere keep it: their save says so.
      if (edited && before?.revision !== view.saved?.revision) return;
      setLoad({ status: 'ready', ...view });
      if (edited) return;
      setDraft(view.saved ? toDraft(view.saved) : null);
      setError(null);
      setProblems([]);
    }, () => { if (!controller.signal.aborted && shownRef.current.load.status !== 'ready') setLoad({ status: 'failed' }); });
    return () => controller.abort();
  }, [connectionId, scope, workspaceId, nodeId, nonce]);
  const reload = useCallback(() => { forced.current = true; setNonce((value) => value + 1); }, []);

  const ready = load.status === 'ready' ? load : null;
  const saved = ready?.saved ?? null;
  const inherited = ready && !saved && !draft ? ready.inherited : null;
  // Runs under the routes shown: this scope's, or those of the scope it follows.
  const usage = inherited ? inherited.usage : ready?.usage ?? null;
  /** A write here landed: what the page shows, and the view to show next time. */
  const settle = (next: DelegationPolicyV1) => {
    if (!ready) return;
    const view: DelegationViewV1 = { saved: next, usage: ready.usage, inherited: ready.inherited };
    forgetDelegationViews(connectionId, cacheKey);
    rememberDelegationView(cacheKey, connectionId, view);
    setLoad({ status: 'ready', ...view });
  };
  const atMost = !!draft && draft.routes.length >= L.rules;
  const openNew = useCallback(() => setLevel({ kind: 'new', route: newRoute() }), []);
  useSettingsHeaderAction(ready && !level && !inherited && !atMost ? 'Add route' : null, openNew, { short: 'Add', icon: PlusIcon });
  // An opened level, and the list it returns to, start at their top.
  const levelKey = level ? `${level.kind}:${level.kind === 'route' ? level.key : ''}` : null;
  useLayoutEffect(() => { root.current?.closest('.terminal-settings-content')?.scrollTo?.({ top: 0 }); }, [levelKey]);

  if (!ready) {
    return <div ref={root}>{appliesTo(null)}<SettingsSection title="Routes">
      {load.status === 'loading' ? <SettingsSkeleton /> : <SettingsErrorRow message="Couldn’t load the policy." onRetry={reload} />}
    </SettingsSection></div>;
  }

  const dirty = !!draft && (!saved || !sameBody(toBody(draft), toBody(toDraft(saved))));
  const update = (next: Draft) => { setDraft(next); setProblems([]); };
  // One request at a time: the other actions wait (aria-disabled) while a save or delete is in flight.
  const idle = (action: () => void) => () => { if (!busy) action(); };
  // Workflows is on at that backend, and it did not take the change as the Michi app's.
  const refusedMessage = () => uiOnlyRefusalMessage({ remote: !isLocalConnectionId(connectionId) });
  const focusRow = (task: string | null) => requestAnimationFrame(() => {
    const target = findRowButton(root.current, task);
    target?.scrollIntoView?.({ block: 'nearest' });
    target?.focus({ preventScroll: true });
  });
  const toList = (task: string | null = null) => { setLevel(null); focusRow(task); };

  /** Saves `next` over the revision read; true once it is saved. */
  const save = async (next: Draft): Promise<boolean> => {
    const found = draftProblems(next);
    setProblems(found);
    if (found.length > 0) return false;
    setBusy('save');
    setError(null);
    try {
      const result = await saveDelegationPolicy(connectionId, scopeRef, toBody(next), saved?.revision ?? null);
      if (result.ok) {
        settle(result.value);
        setDraft(toDraft(result.value));
        return true;
      }
      if ('problems' in result.refusal) setProblems(result.refusal.problems);
      else if ('uiOnly' in result.refusal) setError({ message: refusedMessage() });
      else setError({ message: CHANGED, changed: true });
    } catch {
      setError({ message: 'Could not save. Try again.' });
    } finally {
      setBusy(null);
    }
    return false;
  };
  /**
   * Turns this scope's policy on or off at once, leaving the page's other
   * edits unsaved; a scope that follows another's saves a copy of it, so
   * the change stays here.
   */
  const setEnabled = async (on: boolean) => {
    const base = saved ?? ready.inherited?.policy;
    if (!base || (draft && !saved)) { if (draft) update({ ...draft, enabled: on }); return; }
    setBusy('toggle');
    setError(null);
    try {
      const result = await saveDelegationPolicy(connectionId, scopeRef, toBody({ ...toDraft(base), enabled: on }), saved?.revision ?? null);
      if (result.ok) {
        settle(result.value);
        setDraft((current) => current ? { ...current, enabled: on } : toDraft(result.value));
      } else if ('problems' in result.refusal) setProblems(result.refusal.problems);
      else if ('uiOnly' in result.refusal) setError({ message: refusedMessage() });
      else setError({ message: CHANGED, changed: true });
    } catch {
      setError({ message: 'Could not save. Try again.' });
    } finally {
      setBusy(null);
    }
  };
  /** Deletes this scope's policy, once confirmed unless the caller asked already. */
  const removePolicy = async (confirmed = false) => {
    if (!saved) return;
    if (!confirmed && !await confirmDialog({ title: 'Delete this policy?', message: `${AFTER_DELETE[scope]} You can't undo this.`, confirmLabel: 'Delete policy' })) return;
    setBusy('delete');
    setError(null);
    try {
      const result = await deleteDelegationPolicy(connectionId, scopeRef, saved.revision);
      if (result.ok) {
        forgetDelegationViews(connectionId);
        setLevel(null);
        reload();
      } else if ('uiOnly' in result.refusal) setError({ message: refusedMessage() });
      else setError({ message: CHANGED, changed: true });
    } catch {
      setError({ message: 'Could not delete. Try again.' });
    } finally {
      setBusy(null);
    }
  };
  const discard = () => { setDraft(saved ? toDraft(saved) : null); setProblems([]); setError(null); };

  const problemList = problems.length > 0 && <div className="delegation-problems" role="alert">{problems.map((line) => <p key={line}>{line}</p>)}</div>;
  const errorNote = error && <p className="settings-row__note" role="alert">
    {error.message}{error.changed && <> <button type="button" className="settings-row__link" onClick={reload}>Reload</button></>}
  </p>;
  const footer = (dirty || problems.length > 0 || !!error) && <SettingsFormFooter>
    <Button variant="primary" disabled={!dirty} busy={busy === 'save'} busyLabel="Saving…" aria-disabled={!!busy || undefined}
      onClick={idle(() => { if (draft) void save(draft); })}>Save</Button>
    <Button variant="ghost" aria-disabled={!!busy || undefined} onClick={idle(discard)}>{saved ? 'Discard' : 'Cancel'}</Button>
    {problemList}{errorNote}
  </SettingsFormFooter>;
  // The routes on the page are off: the draft's, or those this scope follows.
  const off = draft ? !draft.enabled : inherited?.policy.enabled === false;
  const content = (body: React.ReactNode) => <div className="delegation-settings" data-off={off || undefined} ref={root}>{body}</div>;

  if (level?.kind === 'route' && draft) {
    const route = draft.routes.find((entry) => entry.key === level.key);
    if (route) {
      const counts = usage?.byTaskClass[route.taskClass];
      const runs = counts ? counts.reduce((sum, count) => sum + count, 0) : null;
      const setRoute = (next: RouteEntry) => update({ ...draft, routes: draft.routes.map((entry) => entry.key === route.key ? next : entry) });
      const cancel = () => {
        update({ ...draft, routes: draft.routes.map((entry) => entry.key === route.key ? level.before : entry) });
        toList(routeTaskClass(level.before));
      };
      const removeRoute = async () => {
        const last = draft.routes.length === 1;
        const ok = await confirmDialog({
          title: 'Delete this route?',
          message: last ? `It is the only route, so the policy goes too. ${AFTER_DELETE[scope]}` : `${route.label.trim() || 'It'} stops taking tasks.`,
          confirmLabel: 'Delete route',
        });
        if (!ok) return;
        if (last) { if (saved) await removePolicy(true); else { discard(); toList(); } return; }
        if (await save({ ...draft, routes: draft.routes.filter((entry) => entry.key !== route.key) })) toList();
      };
      return content(<Level backLabel="Delegation" title={route.label.trim() || 'Untitled route'} onBack={() => toList(routeTaskClass(route))}
        kind={<>{SCOPE_LABEL[scope]}{runs !== null && <> · {runs ? `${runs} ${runs === 1 ? 'run' : 'runs'} in the last 7 days` : 'No runs in the last 7 days'}</>}</>}
        footer={<SettingsFormFooter>
          <Button variant="primary" disabled={!dirty} busy={busy === 'save'} busyLabel="Saving…" aria-disabled={!!busy || undefined}
            onClick={idle(() => { void save(draft).then((ok) => { if (ok) toList(routeTaskClass(route)); }); })}>Save</Button>
          <Button variant="ghost" aria-disabled={!!busy || undefined} onClick={idle(cancel)}>Cancel</Button>
          {problemList}{errorNote}
          <span className="delegation-footer__end">
            <Button danger busy={busy === 'delete'} busyLabel="Deleting…" aria-disabled={!!busy || undefined} onClick={idle(() => { void removeRoute(); })}>Delete…</Button>
          </span>
        </SettingsFormFooter>}>
        <RouteEditor route={route} agentStatus={agentStatus} connectionId={connectionId} problems={problems} onChange={setRoute} />
      </Level>);
    }
  }
  if (level?.kind === 'new') {
    const base = draft ?? EMPTY_DRAFT();
    const next = { ...base, routes: [...base.routes, level.route] };
    const own = routeProblems(next, level.route);
    return content(<Level backLabel="Delegation" title="New route" kind={SCOPE_LABEL[scope]} onBack={() => { setProblems([]); toList(); }}
      footer={<SettingsFormFooter>
        <Button variant="primary" busy={busy === 'save'} busyLabel="Adding…" aria-disabled={!!busy || undefined}
          onClick={idle(() => { void save(next).then((ok) => { if (ok) toList(routeTaskClass(level.route)); }); })}>Add route</Button>
        <Button variant="ghost" aria-disabled={!!busy || undefined} onClick={idle(() => { setProblems([]); toList(); })}>Cancel</Button>
        {problemList}{errorNote}
      </SettingsFormFooter>}>
      <RouteEditor route={level.route} agentStatus={agentStatus} connectionId={connectionId} problems={problems.length ? own : []}
        onChange={(route) => setLevel({ kind: 'new', route })} />
    </Level>);
  }
  if (level?.kind === 'limits' && draft) {
    return content(<Level backLabel="Delegation" title="Limits" kind={`Each Run these routes start · ${SCOPE_LABEL[scope]}`} onBack={() => toList()} footer={footer}>
      <LimitsEditor draft={draft} onChange={(key, value) => update({ ...draft, limits: { ...draft.limits, [key]: value } })} />
    </Level>);
  }
  if (level?.kind === 'notes' && draft) {
    return content(<Level backLabel="Delegation" title="Notes for the agent" kind="Sent with the routes: how to tell one kind of task from another." onBack={() => toList()} footer={footer}>
      <label className="sr-only" htmlFor={notesId}>Notes for the agent</label>
      <textarea id={notesId} className="ui-input delegation-notes" rows={8} maxLength={L.guidance} value={draft.guidance} autoFocus
        placeholder="Simple research is one question answered from the code; a small change is a few lines with a test."
        onChange={(event) => update({ ...draft, guidance: event.target.value })} />
    </Level>);
  }

  const shown = draft ?? (inherited ? toDraft(inherited.policy) : null);
  const followsNote = !draft && inherited ? FOLLOWS[inherited.scope] : null;
  if (!shown) {
    return content(<>
      {appliesTo(null)}
      <HistoryEmpty icon={SubagentIcon} title="No routes"
        action={<div className="delegation-start">
          <Button onClick={openNew}><PlusIcon aria-hidden="true" />Add route</Button>
          {askAgent && <Button onClick={() => askAgent(false)}>Create with agent</Button>}
        </div>}>Tasks stay with the chat’s agent.</HistoryEmpty>
    </>);
  }
  const offerAgent = !!askAgent && !!saved && !dirty;
  const toggle = <SettingsRow label="Delegate tasks" description={shown.enabled ? undefined : 'Routes are kept; tasks stay with the chat’s agent.'}
    control={<Switch aria-label="Delegate tasks" on={shown.enabled} busy={busy === 'toggle'} aria-disabled={!!busy || undefined}
      onChange={(on) => { if (!busy) void setEnabled(on); }} />} />;
  return content(<>
    {appliesTo(followsNote, toggle)}
    <HistoryGroup title="Routes" count={shown.routes.length}
      footer={<p className="delegation-routes__foot">Anything else stays with the chat’s agent.
        {offerAgent && <> <button type="button" className="settings-row__link" onClick={idle(() => askAgent(true))}>Change with agent</button></>}</p>}>
      {shown.routes.map((route) => <RouteRow key={route.key} route={route} connectionId={connectionId} counts={usage?.byTaskClass[route.taskClass] ?? (usage ? [0, 0, 0, 0, 0, 0, 0] : undefined)}
        onOpen={draft ? () => setLevel({ kind: 'route', key: route.key, before: route }) : undefined} />)}
    </HistoryGroup>
    {inherited ? <SettingsSection title={SCOPE_LABEL[scope]}>
      <SettingsRow label={`Different routes for ${AGENT_TARGET[scope]}`} description={`Starts from a copy of ${SCOPE_LABEL[inherited.scope].toLowerCase()}.`}
        control={<div className="delegation-start">
          <Button size="sm" onClick={() => update(toDraft(inherited.policy))}>Customize</Button>
          {askAgent && <Button size="sm" onClick={() => askAgent(false)}>Ask agent</Button>}
        </div>} />
    </SettingsSection> : draft && <SettingsSection title="Policy" className="delegation-policy">
      <SettingsRow label="Built-in subagents" description={nativeDescription(draft.nativeSubagents)}
        control={<Segmented label="Built-in subagents" opts={NATIVE_OPTIONS} value={draft.nativeSubagents} onChange={(nativeSubagents) => update({ ...draft, nativeSubagents })} />} />
      <SettingsNavRow label="Limits" value={limitsLine(draft.limits)} onOpen={() => setLevel({ kind: 'limits' })} />
      <SettingsNavRow label="Notes for the agent" value={draft.guidance.trim() || 'None'} onOpen={() => setLevel({ kind: 'notes' })} />
      {saved && <div className="settings-section__block">
        <button type="button" className="settings-row__link delegation-delete" aria-disabled={!!busy || undefined} onClick={idle(() => { void removePolicy(); })}>Delete this policy…</button>
      </div>}
    </SettingsSection>}
    {footer}
  </>);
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
  // This chat's agent, or a new chat's in this workspace, proposes it; the card it shows saves it.
  const askAgent = activeProject ? (change: boolean) => requestChatDraft({
    text: `${change ? 'Change' : 'Set up'} delegation for ${AGENT_TARGET[scope]}: `,
    nodeId: scope === 'chat' ? focusedNodeId : null,
  }) : undefined;
  const appliesTo = (follows: string | null, toggle?: React.ReactNode) => <SettingsSection title="Applies to">
    <SettingsRow label="Applies to" className="delegation-scope"
      description={<span title={where ?? undefined}>{follows && scope !== 'user' ? `${where} · ${follows}` : where}</span>}
      control={scopes.length > 1 && <Segmented label="Applies to" opts={scopes.map((value) => ({ value, label: SCOPE_LABEL[value] }))} value={scope} onChange={setPicked} />} />
    {toggle}
  </SettingsSection>;
  return <PolicyEditor key={`${connectionId}:${scope}:${scopeRef.workspaceId}:${scopeRef.nodeId}`} connectionId={connectionId} scopeRef={scopeRef}
    appliesTo={appliesTo} askAgent={askAgent} />;
}
