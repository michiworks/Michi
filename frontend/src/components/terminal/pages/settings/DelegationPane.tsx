import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChoiceRows, useChoiceEntrance } from './SettingsMotion';
import { SummaryBar, SummaryGround } from './SettingsSummary';
import { usageParts } from './delegationUsage';
import { ModelAvatar } from '../../multiModel/ModelAvatar';
import { REASONING_LABELS, type PaneMenuAnchor } from '../../PaneComposerToolbarLeft';
import { RuntimeTargetButton, targetBinding, targetEffort, targetSummary } from './RuntimeTarget';
import { lastInputWasKeyboard } from '../../../../lib/inputModality';
import { DUR, EASE } from '../../../../motion/tokens';
import { motion, AnimatePresence } from 'motion/react';
import { folderWithin, normalizeWritableFolder, WRITABLE_FOLDER_LIMITS } from 'michi-shared';
import type { ChatNodeState } from '../../../../state/chatTypes';
import { useChatProjects, useChatStore, useStructuralSelector } from '../../../../state/chatStore';
import { requestChatDraft } from '../../../../state/chatDraftRequests';
import { isLocalConnectionId, LOCAL_BACKEND_CONNECTION_ID, projectConnectionId } from '../../../../config/backendConnections';
import { useRuntimeCatalog } from '../../../../hooks/useRuntimeCatalog';
import { modelDisplayLabel } from '../../../../lib/modelLabel';
import { isImeComposing } from '../../../../lib/ime';
import { usePrefs } from '../../../../state/prefs';
import type { AgentStatus } from '../../../../services/api';
import {
  DELEGATION_ACCESS, DELEGATION_LIMITS, DELEGATION_SCOPES, delegationAccessAvailable, delegationAccessTakesFolders, deleteDelegationPolicy, fetchDelegationView,
  saveDelegationPolicy,
  type DelegationAccess, type DelegationPolicyV1, type DelegationProfileV1, type DelegationScope, type DelegationScopeRef, type DelegationViewV1,
} from '../../../../services/api/delegationPolicies';
import { delegationViewKey, forgetDelegationViews, peekDelegationView, rememberDelegationView } from './delegationViewCache';
import { ACCESS_HELP, ACCESS_ICON, ACCESS_LABEL, FULL_ACCESS_NOTE, NATIVE_MODES, SCOPE_LABEL, accessSummary, tierLabel } from '../../delegation/delegationPresentation';
import { resolveComposerModel } from '../../composerReasoning';
import { ComposerModelPicker } from '../../ComposerModelPicker';
import { runtimeName } from '../../workflows/RuntimeDot';
import { AccessReachFigure, BoltIcon, ChevronLeftIcon, ChevronRightIcon, CloseIcon, CpuIcon, EditIcon, PlusIcon, QuoteIcon, ShieldIcon, SubagentIcon } from '../../icons';
import { InlineRenameInput } from '../../../ui/InlineRenameInput';
import { HoverTip } from '../../../ui/Popover';
import { BusyLabel, Button, Checkbox, Switch } from '../../../ui/controls';
import { confirmDialog } from '../../../ui/ConfirmDialog';
import { Segmented } from '../../../ui/Segmented';
import { Radio } from './controls';
import { findRowButton, HistoryEmpty, HistoryGroup } from './HistoryList';
import { SettingsSkeleton, SettingsErrorRow } from './SettingsStatus';
import { SettingsFormFooter, SettingsNavRow, SettingsRow, SettingsSection } from './SettingsSection';
import { useSettingsEntrance, useSettingsBack, useSettingsHeaderAction, useSettingsPageTitle, useSettingsPhone } from './settingsPhone';
import { uiOnlyRefusalMessage } from './uiOnlyRefusal';
import { useServerPrefSwitch } from './useServerPrefSwitch';
import {
  draftProblems, EMPTY_DRAFT, LIMITS, limitsLine, newRoute, routeIsLimited, routeProblems, routeTaskClass, sameBody, toBody, toDraft,
  type Draft, type LimitKey, type RouteEntry,
} from './delegationDraft';
import './history.css';
import './delegationSettings.css';

/**
 * Settings › Agents: whether chats may hand work out at all (Use agents) and
 * whether a workflow waits for Start; then, while it is on, the delegation
 * policy of one scope (your defaults,
 * the active workspace, the focused chat). The page lists its routes, each a
 * kind of task and the runtime and model it goes to; a route, the limits and
 * the notes for the agent open as levels of the page, as a skill does in
 * Settings › Skills. A chat follows its own policy, else its workspace's,
 * else your defaults; a scope without one shows the policy it follows.
 * Use these routes turns a workspace's or a chat's policy off and on, keeping
 * its routes, and saves at once; turning a followed policy off saves a copy
 * of it here. Your defaults have it only while they are saved as off.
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

/** The last 7 days of a route's Runs, one bar a day, and their number. */
function Usage({ counts }: { counts: readonly number[] }) {
  const total = counts.reduce((sum, count) => sum + count, 0);
  const most = Math.max(1, ...counts);
  const words = total ? `${total} ${total === 1 ? 'run' : 'runs'} in the last 7 days` : 'No runs in the last 7 days';
  return <span className="delegation-usage" data-none={total ? undefined : ''} role="img" aria-label={words} title={words}>
    <span className="delegation-usage__bars" aria-hidden="true">{counts.map((count, day) => <i key={day} style={{ '--h': count ? Math.max(3, Math.round(count / most * 18)) : 2 } as React.CSSProperties} />)}</span>
    <b aria-hidden="true">{total || '—'}</b>
  </span>;
}

function SaveFooter({ show, children }: { show: boolean; children: React.ReactNode }) {
  return <AnimatePresence initial={false}>{show && <motion.div className="settings-form-footer"
    initial={lastInputWasKeyboard() ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: DUR.brief, ease: EASE.out }}>
    {children}
  </motion.div>}</AnimatePresence>;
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
  const summary = `${targetSummary(profile, runtime, model)} · ${accessSummary(route.access, routeIsLimited(route) ? route.writable : undefined)}`;
  const Access = ACCESS_ICON[route.access];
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
      <span className="delegation-route__runs" title={summary} aria-hidden="true">
        {profile.runtimeId && <ModelAvatar runtimeId={profile.runtimeId} label={runtime} small />}
        <span className="delegation-route__model">{profile.modelId ? model : `${runtime} · ${model}`}</span>
        {profile.reasoning && <span className="delegation-route__effort">· {REASONING_LABELS[profile.reasoning] ?? profile.reasoning}</span>}
        {profile.serviceTier && <BoltIcon size="sm" />}
      </span>
      <span id={summaryId} className="sr-only">{summary}</span>
    </span>
    {counts ? <Usage counts={counts} /> : <span />}
  </li>;
}

/**
 * A level of the page: Back above its title, Escape and the phone's header
 * Back return to the list. A route's level draws its own head (RouteHead),
 * which takes the title's place and its focus.
 */
function Level({ entrance, backLabel, title, kind, head, onBack, footer, children }: {
  entrance: boolean;
  backLabel: string;
  title?: string;
  kind?: React.ReactNode;
  head?: React.ReactNode;
  onBack: () => void;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  const enter = useSettingsEntrance(entrance);
  const phone = useSettingsPhone();
  const heading = useRef<HTMLHeadingElement>(null);
  useSettingsBack(onBack);
  useSettingsPageTitle(true);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  return <div className="settings-history__detail delegation-level" data-entrance={enter || undefined}
    onKeyDown={(event) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.stopPropagation(); onBack(); } }}>
    {!phone && <button type="button" className="settings-history__back" onClick={onBack}><ChevronLeftIcon aria-hidden="true" />{backLabel}</button>}
    {head ?? <>
      <h1 ref={heading} tabIndex={-1} className="terminal-settings-heading">{title}</h1>
      <p className="settings-history__detail-kind">{kind}</p>
    </>}
    {children}
    {footer}
  </div>;
}

/**
 * A route's head: its name, renamed in place, the task class the agent asks
 * for, and its last 7 days of Runs. A new route opens with its name to type.
 */
function RouteHead({ route, counts, invalid, onRename }: {
  route: RouteEntry;
  counts?: readonly number[];
  invalid: boolean;
  onRename: (label: string) => void;
}) {
  const label = route.label.trim();
  const [renaming, setRenaming] = useState(!label);
  const heading = useRef<HTMLHeadingElement>(null);
  const task = routeTaskClass(route);
  // The level opens on its heading, as Level's own does.
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  return <div className="delegation-head">
    <div className="delegation-head__name">
      {renaming
        ? <InlineRenameInput className="ui-input delegation-head__input" aria-label="Name" aria-invalid={invalid || undefined} value={route.label}
          placeholder="Quick research" spellCheck={false} autoComplete="off" maxLength={L.taskClass} autoFocus
          onCommit={onRename} onEnd={() => { setRenaming(false); requestAnimationFrame(() => heading.current?.focus({ preventScroll: true })); }} />
        : <>
          <h1 ref={heading} tabIndex={-1} className="terminal-settings-heading" data-placeholder={label ? undefined : ''} onClick={() => setRenaming(true)}>{label || 'New route'}</h1>
          <HoverTip label="Rename"><button type="button" className="t-icon-btn delegation-head__rename" aria-label="Rename" onClick={() => setRenaming(true)}><EditIcon size="sm" /></button></HoverTip>
        </>}
      {task && <code className="delegation-head__task" title="The name the agent asks for">{task}</code>}
    </div>
    {counts && <Usage counts={counts} />}
  </div>;
}

/** The folders a route's Runs may write: each as a chip, then one to add. */
function FoldersField({ folders, onChange }: { folders: string[]; onChange: (folders: string[]) => void }) {
  const [input, setInput] = useState('');
  const [problem, setProblem] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const id = useId();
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
  return <div className="delegation-folders">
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
      <input id={id} ref={inputRef} className="ui-input" aria-label="Folders" placeholder="docs/" spellCheck={false} autoComplete="off" value={input}
        aria-invalid={!!problem} aria-describedby={problem ? `${id}-problem` : undefined}
        onChange={(event) => { setInput(event.target.value); setProblem(''); }}
        onKeyDown={(event) => { if (event.key === 'Enter' && !isImeComposing(event)) { event.preventDefault(); add(); } }} />
      <Button disabled={!input.trim()} onClick={add}>Add folder</Button>
    </div>
    {problem && <p id={`${id}-problem`} className="delegation-problems" role="alert">{problem}</p>}
  </div>;
}

const NEEDS_GIT = 'Needs a Git repository.';
/** On a route that has Git worktree, in a workspace without Git: what its Runs do there. */
const NEEDS_GIT_SAVED = 'Not a Git repository: runs on this route stay read-only here.';

/**
 * A route's access: the four tiers as a ladder, lowest first, each with its
 * reach drawn (AccessReachFigure) and said in one line. A route's tier is a
 * ceiling, so the rows under the chosen one are marked as within it. Under
 * the chosen row: Limit to folders for the two tiers folders narrow, and for
 * Full access what still asks. Git worktree in a workspace known to have no
 * Git stays in its place, greyed, with the reason; a route that had it when
 * its level opened can keep it.
 */
function AccessLadder({ route, labelledBy, workspaceIsGit, onChange }: {
  route: RouteEntry;
  labelledBy: string;
  /** Absent where the page cannot tell (your defaults, an older backend): every tier is on offer. */
  workspaceIsGit?: boolean;
  onChange: (next: RouteEntry) => void;
}) {
  const choice = useChoiceEntrance();
  // The tier the route had when its level opened stays selectable, whatever this workspace can run.
  const [opened] = useState(route.access);
  const limited = routeIsLimited(route);
  const detail = (access: DelegationAccess) => {
    if (access === 'full') return <p className="settings-row__note delegation-access__note"><ShieldIcon size="sm" /><span>{FULL_ACCESS_NOTE}</span></p>;
    if (!delegationAccessTakesFolders(access)) return undefined;
    return <div className="delegation-limit">
      <label className="delegation-limit__toggle">
        <Checkbox checked={route.limited} onChange={(on) => { choice.mark(); onChange({ ...route, limited: on }); }} />
        <span className="settings-row__label">Limit to folders</span>
      </label>
      <ChoiceRows pointer={choice.pointer}>{route.limited && <FoldersField folders={route.writable} onChange={(writable) => onChange({ ...route, writable })} />}</ChoiceRows>
    </div>;
  };
  return <Radio className="delegation-access" labelledBy={labelledBy} value={route.access} onChange={(access) => onChange({ ...route, access })}
    opts={DELEGATION_ACCESS.map((access) => {
      const selected = access === route.access;
      const unavailable = workspaceIsGit !== undefined && !delegationAccessAvailable(access, workspaceIsGit);
      return {
        value: access,
        label: ACCESS_LABEL[access],
        description: unavailable ? (selected ? NEEDS_GIT_SAVED : NEEDS_GIT) : ACCESS_HELP[access],
        figure: <AccessReachFigure className="delegation-access__figure" tier={access} narrowed={selected && limited} />,
        unavailable,
        disabled: unavailable && access !== opened,
        detail: unavailable ? undefined : detail(access),
      };
    })} />;
}

/** One step of a route's line: its glyph on the line and its name, then its control. */
function Step({ icon, label, labelId, htmlFor, children }: { icon: React.ReactNode; label: string; labelId?: string; htmlFor?: string; children: React.ReactNode }) {
  const name = <><span className="delegation-step__node" aria-hidden="true">{icon}</span>{label}</>;
  return <div className="delegation-step">
    {htmlFor ? <label className="delegation-step__label" htmlFor={htmlFor}>{name}</label> : <span className="delegation-step__label" id={labelId}>{name}</span>}
    <div className="delegation-step__body">{children}</div>
  </div>;
}

/**
 * One route's level under its head: when the agent picks it, what it runs on
 * and what it may touch, as three steps on one line. What it runs on is the
 * chip of its row, which opens the composer's model picker; a pick there
 * changes the page's draft, which Save keeps.
 */
function RouteEditor({ route, agentStatus, connectionId, workspaceIsGit, onChange }: {
  route: RouteEntry;
  agentStatus: AgentStatus | null;
  connectionId: string;
  workspaceIsGit?: boolean;
  onChange: (next: RouteEntry) => void;
}) {
  const { profile } = route;
  const [menu, setMenu] = useState<PaneMenuAnchor | null>(null);
  const catalog = useRuntimeCatalog({ enabled: !!profile.runtimeId, pickerOpen: !!menu, connectionId, runtime: profile.runtimeId, provider: profile.providerId });
  const binding = targetBinding(profile);
  const tiers = resolveComposerModel(binding, agentStatus, catalog.models, catalog.providers)?.serviceTiers ?? [];
  const ids = { when: useId(), runsOn: useId(), access: useId() };
  const setProfile = (patch: Partial<DelegationProfileV1>) => onChange({ ...route, profile: { ...profile, ...patch } });
  const tierMissing = !!profile.serviceTier && !catalog.loading && !catalog.error && !tiers.some((tier) => tier.id === profile.serviceTier);
  const model = profile.modelId ? modelDisplayLabel(profile.runtimeId, profile.modelId, catalog.models) : 'Default model';
  return <div className="delegation-flow">
    <Step icon={<QuoteIcon size="sm" />} label="When" htmlFor={ids.when}>
      <textarea id={ids.when} className="ui-input delegation-when" aria-describedby={`${ids.when}-count`} value={route.when} maxLength={L.when}
        placeholder="One clear question, answered from the code. Nothing to change." onChange={(event) => onChange({ ...route, when: event.target.value })} />
      <span id={`${ids.when}-count`} className="delegation-when__count">{route.when.length}/{L.when}</span>
    </Step>
    <Step icon={<CpuIcon size="sm" />} label="Runs on" labelId={ids.runsOn}>
      <RuntimeTargetButton target={profile} model={model} effort={targetEffort(profile, catalog)} open={!!menu} labelledBy={ids.runsOn}
        emptyLabel="Pick a runtime" onToggle={(anchor) => setMenu((open) => open ? null : anchor)} />
      {tierMissing && <p className="settings-row__note">{tierLabel(profile.serviceTier!)} is not listed for this model.{' '}
        <button type="button" className="settings-row__link" onClick={() => setProfile({ serviceTier: undefined })}>Turn it off</button></p>}
      <AnimatePresence>{menu && (
        <ComposerModelPicker anchor={menu} connectionId={connectionId} agentStatus={agentStatus} resolvedBinding={binding} catalogCapabilities={catalog.capabilities}
          providerModels={catalog.models} providers={catalog.providers} modelsLoading={catalog.loading} modelsWaiting={catalog.waiting} modelsError={catalog.error}
          onRetryModels={() => catalog.retry?.()} onClose={() => setMenu(null)}
          // A model belongs to one runtime: switching starts from the new runtime's defaults, keeping the speed.
          onSwitchRuntime={(runtimeId) => onChange({ ...route, profile: { runtimeId, ...(profile.serviceTier ? { serviceTier: profile.serviceTier } : {}) } })}
          onSaveProvider={(providerId) => setProfile({ providerId: providerId || undefined, modelId: undefined, reasoning: undefined })}
          onSaveModel={(modelId) => setProfile({ modelId: modelId || undefined, reasoning: undefined })}
          onSaveReasoning={(reasoning) => setProfile({ reasoning: reasoning as DelegationProfileV1['reasoning'] })}
          serviceTier={profile.serviceTier ?? null} onSaveServiceTier={(serviceTier) => setProfile({ serviceTier: serviceTier ?? undefined })} />
      )}</AnimatePresence>
    </Step>
    <Step icon={<ShieldIcon size="sm" />} label="Access" labelId={ids.access}>
      <AccessLadder route={route} labelledBy={ids.access} workspaceIsGit={workspaceIsGit} onChange={onChange} />
    </Step>
  </div>;
}

/** A problem of the route's name, which its field shows as invalid. */
const hasNameProblem = (problems: readonly string[]) => problems.some((line) => line.startsWith('Name') || line.startsWith('Give each route'));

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

function PolicyEditor({ connectionId, scopeRef, appliesTo, askAgent, onLevel }: {
  connectionId: string;
  scopeRef: DelegationScopeRef;
  /** The scope picker, shown above the list, with the on/off row under it. */
  appliesTo: (followsNote: string | null, toggle?: React.ReactNode) => React.ReactNode;
  /** Continue in a chat, whose agent proposes the policy; absent where no chat can take it. */
  askAgent?: (change: boolean) => void;
  /** Says whether a level of the page is open, which takes the whole page. */
  onLevel: (open: boolean) => void;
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
    const view: DelegationViewV1 = {
      saved: next, usage: ready.usage, inherited: ready.inherited,
      ...(ready.workspaceIsGit === undefined ? {} : { workspaceIsGit: ready.workspaceIsGit }),
    };
    forgetDelegationViews(connectionId, cacheKey);
    rememberDelegationView(cacheKey, connectionId, view);
    setLoad({ status: 'ready', ...view });
  };
  const atMost = !!draft && draft.routes.length >= L.rules;
  const openNew = useCallback(() => setLevel({ kind: 'new', route: newRoute() }), []);
  useSettingsHeaderAction(ready && !level && !inherited && draft && !atMost ? 'Add route' : null, openNew, { icon: PlusIcon });
  // An opened level, and the list it returns to, start at their top.
  const levelKey = level ? `${level.kind}:${level.kind === 'route' ? level.key : ''}` : null;
  const levelOpen = level !== null;
  // Before paint, so a level never shows under the page's switches.
  useLayoutEffect(() => {
    if (!levelOpen) return;
    onLevel(true);
    return () => onLevel(false);
  }, [levelOpen, onLevel]);
  useLayoutEffect(() => { root.current?.closest('.terminal-settings-content')?.scrollTo?.({ top: 0 }); }, [levelKey]);

  if (!ready) {
    return <div className="delegation-settings" ref={root}>{appliesTo(null)}<SettingsSection title="Routes">
      {load.status === 'loading' ? <SettingsSkeleton /> : <SettingsErrorRow message="Couldn’t load the policy." onRetry={reload} />}
    </SettingsSection></div>;
  }

  // Your defaults reach every workspace: whether one has Git is said only for a workspace or a chat.
  const workspaceIsGit = scope === 'user' ? undefined : ready.workspaceIsGit;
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
    if (!confirmed && !await confirmDialog({ title: 'Delete this policy?', message: `${AFTER_DELETE[scope]} This can’t be undone.`, confirmLabel: 'Delete policy' })) return;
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
  const footer = <SaveFooter show={dirty || problems.length > 0 || !!error}>
    <Button variant="primary" disabled={!dirty} busy={busy === 'save'} busyLabel="Saving…" aria-disabled={!!busy || undefined}
      onClick={idle(() => { if (draft) void save(draft); })}>Save</Button>
    <Button variant="ghost" aria-disabled={!!busy || undefined} onClick={idle(discard)}>{saved ? 'Discard' : 'Cancel'}</Button>
    {problemList}{errorNote}
  </SaveFooter>;
  // The routes on the page are off: the draft's, or those this scope follows.
  const off = draft ? !draft.enabled : inherited?.policy.enabled === false;
  const content = (body: React.ReactNode) => <div className="delegation-settings" data-off={off || undefined} ref={root}>{body}</div>;

  if (level?.kind === 'route' && draft) {
    const route = draft.routes.find((entry) => entry.key === level.key);
    if (route) {
      const counts = usage ? usage.byTaskClass[route.taskClass] ?? [0, 0, 0, 0, 0, 0, 0] : undefined;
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
      // As on the list, Save and Cancel show once there is something to keep.
      return content(<Level entrance backLabel="Agents" onBack={() => toList(routeTaskClass(route))}
        head={<RouteHead route={route} counts={counts} invalid={hasNameProblem(problems)} onRename={(label) => setRoute({ ...route, label })} />}
        footer={<SaveFooter show={dirty || problems.length > 0 || !!error}>
          <Button variant="primary" disabled={!dirty} busy={busy === 'save'} busyLabel="Saving…" aria-disabled={!!busy || undefined}
            onClick={idle(() => { void save(draft).then((ok) => { if (ok) toList(routeTaskClass(route)); }); })}>Save</Button>
          <Button variant="ghost" aria-disabled={!!busy || undefined} onClick={idle(cancel)}>Cancel</Button>
          {problemList}{errorNote}
        </SaveFooter>}>
        <RouteEditor route={route} agentStatus={agentStatus} connectionId={connectionId} workspaceIsGit={workspaceIsGit} onChange={setRoute} />
        <div className="settings-section__block delegation-route-delete">
          <button type="button" className="settings-row__link delegation-delete" aria-disabled={!!busy || undefined} onClick={idle(() => { void removeRoute(); })}>
            <BusyLabel busy={busy === 'delete'} label="Deleting…">Delete route…</BusyLabel>
          </button>
        </div>
      </Level>);
    }
  }
  if (level?.kind === 'new') {
    const base = draft ?? EMPTY_DRAFT();
    const next = { ...base, routes: [...base.routes, level.route] };
    const own = routeProblems(next, level.route);
    const setNew = (route: RouteEntry) => setLevel({ kind: 'new', route });
    return content(<Level entrance backLabel="Agents" onBack={() => { setProblems([]); toList(); }}
      head={<RouteHead route={level.route} invalid={hasNameProblem(problems.length ? own : [])} onRename={(label) => setNew({ ...level.route, label })} />}
      footer={<SettingsFormFooter>
        <Button variant="primary" busy={busy === 'save'} busyLabel="Adding…" aria-disabled={!!busy || undefined}
          onClick={idle(() => { void save(next).then((ok) => { if (ok) toList(routeTaskClass(level.route)); }); })}>Add route</Button>
        <Button variant="ghost" aria-disabled={!!busy || undefined} onClick={idle(() => { setProblems([]); toList(); })}>Cancel</Button>
        {problemList}{errorNote}
      </SettingsFormFooter>}>
      <RouteEditor route={level.route} agentStatus={agentStatus} connectionId={connectionId} workspaceIsGit={workspaceIsGit} onChange={setNew} />
    </Level>);
  }
  if (level?.kind === 'limits' && draft) {
    return content(<Level entrance backLabel="Agents" title="Limits" kind={`Each agent these routes start · ${SCOPE_LABEL[scope]}`} onBack={() => toList()} footer={footer}>
      <LimitsEditor draft={draft} onChange={(key, value) => update({ ...draft, limits: { ...draft.limits, [key]: value } })} />
    </Level>);
  }
  if (level?.kind === 'notes' && draft) {
    return content(<Level entrance backLabel="Agents" title="Notes for the agent" kind="Sent with the routes: how to tell one kind of task from another." onBack={() => toList()} footer={footer}>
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
  const runs = usageParts(shown.routes, usage);
  // Your defaults turn off with Use agents; a policy saved as off before that can still be turned on here.
  const toggle = (scope !== 'user' || saved?.enabled === false) && <SettingsRow label="Use these routes" description={shown.enabled ? undefined : 'Routes are kept; tasks stay with the chat’s agent.'}
    control={<Switch aria-label="Use these routes" on={shown.enabled} busy={busy === 'toggle'} aria-disabled={!!busy || undefined}
      onChange={(on) => { if (!busy) void setEnabled(on); }} />} />;
  return content(<>
    {runs && <SummaryGround label="Runs by route" count={runs.total} unit={`${runs.total === 1 ? 'run' : 'runs'} in 7 days`}><SummaryBar parts={runs.parts} /></SummaryGround>}
    {appliesTo(followsNote, toggle)}
    <HistoryGroup title="Routes" count={shown.routes.length}
      footer={<p className="delegation-routes__foot">Anything else stays with the chat’s agent.</p>}>
      {shown.routes.map((route) => <RouteRow key={route.key} route={route} connectionId={connectionId} counts={usage?.byTaskClass[route.taskClass] ?? (usage ? [0, 0, 0, 0, 0, 0, 0] : undefined)}
        onOpen={draft ? () => setLevel({ kind: 'route', key: route.key, before: route }) : undefined} />)}
      {offerAgent && <li className="delegation-routes__agent"><button type="button" onClick={idle(() => askAgent(true))}>Change with agent<ChevronRightIcon size={14} aria-hidden="true" /></button></li>}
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

/** The page's two switches. They stay mounted while a level is open, so a save on its way keeps its answer. */
function AgentSwitches({ hidden }: { hidden: boolean }) {
  const { prefs } = usePrefs();
  const { busy, toggle, saveError } = useServerPrefSwitch<'enableAgentRuns' | 'workflowsNeedApproval'>();
  const choice = useChoiceEntrance();
  const off = !prefs.enableAgentRuns;
  if (hidden) return null;
  return <SettingsSection title="Agents">
    <SettingsRow label="Use agents" description="When off, running agents finish and no new ones start."
      control={<Switch on={prefs.enableAgentRuns} busy={busy === 'enableAgentRuns'} aria-label="Use agents"
        onChange={(on) => { choice.mark(); void toggle('enableAgentRuns', on); }} />}>
      {saveError('enableAgentRuns')}
    </SettingsRow>
    <SettingsRow label="Ask before multi-step work" description="Each workflow waits for Start, except ones you trust."
      disabled={off} reason={<ChoiceRows pointer={choice.pointer}>{off && 'Needs Use agents'}</ChoiceRows>}
      control={<Switch on={prefs.workflowsNeedApproval} busy={busy === 'workflowsNeedApproval'} aria-label="Ask before multi-step work"
        disabled={off} onChange={(on) => void toggle('workflowsNeedApproval', on)} />}>
      {saveError('workflowsNeedApproval')}
    </SettingsRow>
  </SettingsSection>;
}

export function DelegationPane() {
  const { prefs } = usePrefs();
  const [levelOpen, setLevelOpen] = useState(false);
  return <>
    <AgentSwitches hidden={levelOpen} />
    {/* Off, the backend answers the policy's routes 404: nothing of it is read or shown. */}
    {prefs.enableAgentRuns && <ScopedPolicy onLevel={setLevelOpen} />}
  </>;
}

/** The policy of the scope picked under Applies to. */
function ScopedPolicy({ onLevel }: { onLevel: (open: boolean) => void }) {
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
  const where = scope === 'workspace' ? activeProject?.name : scope === 'chat' ? chatTitle : 'Every chat without its own routes';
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
    appliesTo={appliesTo} askAgent={askAgent} onLevel={onLevel} />;
}
