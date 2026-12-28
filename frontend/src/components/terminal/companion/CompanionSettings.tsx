import { onCompanionMemoryChanged } from '../../../state/memory/memoryNotifications';
import React, { Fragment, Suspense, useCallback, useEffect, useId, useRef, useState } from 'react';
import { deferredComponent } from '../../deferredComponent';
import { LoadingNote } from '../../ui/Loading';
import {
  COMPANION_LIMITS,
  companionAgo,
  companionRuleEntryKind,
  companionRuleEntryLabel,
  companionStatusLine,
  type CompanionGoalDto,
  type CompanionItemSubtype,
  type CompanionSeverity,
  type CompanionSourceStatus,
  type CompanionStatusLine,
  type CompanionStatusTone,
  type CompanionRuleReadDto,
  type CompanionWatch,
  type CompanionWatchParseDto,
  type CompanionWatchRelation,
  type CompanionWatchTeamDto,
} from 'michi-shared';
import { useRuntimeCatalog } from '../../../hooks/useRuntimeCatalog';
import { useBackendScope } from '../../../hooks/useBackendScope';
import { useWidthSettle } from '../../../motion/useWidthSettle';
import { SPINNER_DELAY_MS } from '../../../motion/tokens';
import { useElapsed } from '../../ui/Loading';
import { LabelSwap } from '../agentBlockMotion';
import { DisclosureChevron, timeDisclosureTurn } from '../primitives';
import { RollingCount } from '../content/db/views/RowBits';
import { isImeComposing } from '../../../lib/ime';
import { SettingsEmpty, SettingsSkeleton } from '../pages/settings/SettingsStatus';
import { LongTextSetting } from '../pages/settings/LongTextSetting';
import type { AssistantInfo } from '../../../services/api/assistant';
import {
  CompanionApiError,
  addCompanionGoal,
  fetchCompanionWatchReads,
  fetchCompanionWatchTeams,
  parseCompanionWatch,
  patchCompanionSettings,
  removeCompanionGoal,
  saveCompanionNotes,
  saveCompanionRules,
  undoCompanionDemotion,
  updateCompanionGoal,
  type CompanionSettingsPatch,
  type CompanionSnapshot,
} from '../../../services/api/companion';
import { requestMichiSend } from '../../../state/chatDraftRequests';
import { useCompanionName } from '../../../state/companion/companionName';
import {
  adoptCompanionSnapshot,
  loadCompanion,
  scheduleCompanionRefresh,
  updateCompanionSnapshot,
  useCompanion,
} from '../../../state/companion/companionStore';
import { companionPipelineWatchLine, companionWatchLabel } from '../../../state/companion/companionView';
import { useEditedText } from './useEditedText';
import { useMemoryLearning } from '../../../state/memory/learningStatus';
import { Button, Switch } from '../../ui/controls';
import { modelDisplayLabel } from '../../../lib/modelLabel';
import { HomeRecommendationsRow } from '../pages/settings/HomeRecommendationsRow';
import { SettingsNavRow, SettingsRow, SettingsSection } from '../pages/settings/SettingsSection';
import { useOpenSettingsPage, useSettingsPhone } from '../pages/settings/settingsPhone';
import { HoverTip } from '../../ui/Popover';
import { CalendarIcon, CloseIcon, FileCodeIcon, HashIcon, MailIcon, MessageSquareTextIcon, PullRequestIcon, SlidersIcon, UsersIcon, WarningIcon, WorkflowIcon } from '../icons';
import { InfoTip } from '../../ui/InfoTip';
import { CompanionFace, type CompanionFaceState } from './CompanionGlyph';
import { CompanionScriptDetails } from './CompanionScriptDetails';
import { WorkingNotesDialog, WorkingNotesLevel, WorkingNotesMeter } from './WorkingNotesEditor';
import { PAGES_UPKEEP_TITLE } from '../rail/settingsPages';
import { useLocalAgentStatus } from '../../../hooks/useLocalAgentStatus';
import { BackgroundWorkSettings, PagesUpkeepSettings } from '../settings/metaAgent/MetaAgentSettings';
import { metaAgentRuntimeLabel } from '../settings/metaAgent/runtimeCopy';
import './companion.css';

const SOURCE_NAME: Record<CompanionSourceStatus['kind'], string> = {
  michi: 'Michi conversations', cr: 'Code reviews', pipeline: 'Pipelines', email: 'Email', calendar: 'Calendar',
};

const SUBTYPE_LABEL: Readonly<Record<CompanionItemSubtype, string>> = {
  michi_waiting: 'Conversations that need you',
  michi_stalled: 'Stalled conversations',
  michi_done: 'Finished conversations',
  michi_scheduled_failed: 'Failed scheduled jobs',
  cr_needs_attention: 'CRs that need changes',
  cr_approved: 'Approved CRs',
  cr_merged: 'Merged CRs',
  cr_stale: 'CRs without reviews',
  cr_unpublished: 'Unpublished CR revisions',
  cr_review_requested: 'Reviews requested from you',
  cr_watched: 'CRs you watch',
  cr_review_stale: 'Reviews that still need you',
  pipeline_blocked: 'Blocked pipelines',
  pipeline_recovered: 'Recovered pipelines',
  email_unread: 'Unread email',
  meeting_soon: 'Upcoming meetings',
  calendar_conflict: 'Meeting conflicts',
  system_auth: 'Auth sign-in',
  system_source_error: 'Source problems',
  reminder_due: 'Reminders',
};

function errorText(error: unknown, fallback = 'unknown error'): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function SavingSwitch({ on, label, save }: { on: boolean; label: string; save(on: boolean): Promise<unknown> }) {
  const [pending, setPending] = useState(false);
  const slow = useElapsed(pending ? SPINNER_DELAY_MS : null);
  return <span className="companion-saving-switch" aria-busy={pending} data-slow={slow || undefined}>
    <Switch on={on} aria-label={label} busy={pending} onChange={next => {
      setPending(true);
      void save(next).finally(() => setPending(false));
    }} />
  </span>;
}

/** A text setting committed on blur or Enter. */
function TextField({ id, value, placeholder, maxLength, label, onCommit, width = 220 }: {
  id?: string; value: string; placeholder?: string; maxLength: number; label: string; width?: number; onCommit(value: string): void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => { if (draft.trim() !== value.trim()) onCommit(draft.trim()); };
  return (
    <input id={id} className="ui-input" value={draft} placeholder={placeholder} maxLength={maxLength} aria-label={label} style={{ width }}
      onChange={(event) => setDraft(event.target.value)} onBlur={commit}
      onKeyDown={(event) => { if (isImeComposing(event)) return; if (event.key === 'Enter') { event.preventDefault(); commit(); } }} />
  );
}

/** "Edit" beside a row whose editor opens in place under it; "Done" closes it. */
function EditToggle({ open, label, onToggle }: { open: boolean; label: string; onToggle(): void }) {
  return <Button size="sm" aria-expanded={open} aria-label={open ? `Done editing ${label}` : `Edit ${label}`} onClickCapture={timeDisclosureTurn} onClick={onToggle}><DisclosureChevron open={open} />{open ? 'Done' : 'Edit'}</Button>;
}

/**
 * Model: conversations run on Settings › Runtime & model, shown here and
 * opened from here (the panel's composer has no model picker, owner
 * 2026-12-20); Background work, what check-ins and Pages upkeep run on, is
 * the one model setting of the agent's own (D8).
 */
let lastRuntime: { scope: string; runtime: string } | undefined;

function ConversationsRow({ snapshot }: { snapshot: CompanionSnapshot }) {
  const scope = useBackendScope('local').key;
  const agentStatus = useLocalAgentStatus();
  const openSettingsPage = useOpenSettingsPage();
  const assistant: AssistantInfo | null = snapshot.conversation?.assistant ?? null;
  const runs = assistant ? assistant.conversation ?? assistant.settings : null;
  const runtimeId = runs?.runtimeId ?? agentStatus?.runtime ?? (lastRuntime?.scope === scope ? lastRuntime.runtime : '');
  useEffect(() => {
    if (agentStatus?.runtime) lastRuntime = { scope, runtime: agentStatus.runtime };
  }, [scope, agentStatus]);
  const catalog = useRuntimeCatalog({ enabled: !!runtimeId, connectionId: 'local', runtime: runtimeId, provider: runs?.providerId ?? null });
  const runsOn = runtimeId
    ? `${metaAgentRuntimeLabel(runtimeId)} · ${runs?.modelId ? modelDisplayLabel(runtimeId, runs.modelId, catalog.models) : 'default model'}`
    : null;
  const valueRef = useRef<HTMLSpanElement>(null);
  const arrival = runtimeId ? 'known' : 'waiting';
  useWidthSettle(valueRef, arrival);
  return <SettingsNavRow label="Conversations" onOpen={() => openSettingsPage('runtime')}
    value={<span ref={valueRef} className="companion-model-value"><LabelSwap k={arrival}>{runsOn ?? 'Runtime & model'}</LabelSwap></span>} />;
}

function ModelSection({ snapshot, loading, arrive }: { snapshot: CompanionSnapshot | null; loading: boolean; arrive: boolean }) {
  return (
    <SettingsSection title="Model" className={arrive ? 'companion-model-arrived' : undefined}>
      {snapshot ? <ConversationsRow snapshot={snapshot} /> : loading && <SettingsSkeleton rows={1} />}
      <BackgroundWorkSettings />
    </SettingsSection>
  );
}

/** The goals, under Instructions › Goals' Edit: Keep, Edit and Remove each, and Add. */
function GoalsEditor({ goals, name }: { goals: readonly CompanionGoalDto[]; name: string }) {
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<{ id: string; text: string; height: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<void>) => {
    setError(null);
    try { await action(); } catch (cause) { setError(errorText(cause, 'Couldn’t save the goal')); }
  };
  const replace = (goal: CompanionGoalDto) => updateCompanionSnapshot((snapshot) => ({
    ...snapshot, goals: snapshot.goals.map((entry) => (entry.id === goal.id ? goal : entry)),
  }));
  const add = () => run(async () => {
    const goal = await addCompanionGoal(text.trim());
    updateCompanionSnapshot((snapshot) => ({ ...snapshot, goals: [...snapshot.goals, goal] }));
    setText('');
  });
  const save = (id: string, next: string) => run(async () => {
    replace(await updateCompanionGoal(id, next.trim()));
    setEditing(null);
  });
  // Keep: the same text saved by the user makes it the user's (DESIGN-v2 §8.1 #19), so the conversation reads it again.
  const keep = (goal: CompanionGoalDto) => run(async () => {
    const kept = await updateCompanionGoal(goal.id, goal.text);
    replace({ ...kept, textOrigin: kept.textOrigin ?? 'user' });
  });
  const remove = (id: string) => run(async () => {
    await removeCompanionGoal(id);
    updateCompanionSnapshot((snapshot) => ({ ...snapshot, goals: snapshot.goals.filter((entry) => entry.id !== id) }));
  });
  return (
    <div className="companion-settings-editor">
      <ul className="companion-settings-list companion-goals">
        {goals.map((goal) => (
          <li key={goal.id}>
            {editing?.id === goal.id ? (
              <>
                <textarea autoFocus rows={1} className="ui-input companion-inline-field" value={editing.text} maxLength={COMPANION_LIMITS.maxGoalChars} aria-label="Goal" style={{ flex: 1, height: editing.height }}
                  onChange={(event) => setEditing({ ...editing, text: event.target.value })}
                  onKeyDown={(event) => { if (isImeComposing(event)) return; if (event.key === 'Enter') { event.preventDefault(); if (editing.text.trim()) void save(goal.id, editing.text); } if (event.key === 'Escape') setEditing(null); }} />
                <Button size="sm" disabled={!editing.text.trim()} onClick={() => { void save(goal.id, editing.text); }}>Save</Button>
                <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
              </>
            ) : (
              <>
                <span>
                  {goal.text}
                  {goal.textOrigin === 'checkin' && <span className="companion-settings-muted"> · Written by {name}</span>}
                  {goal.progress && <span className="companion-settings-muted"> · {goal.progress}{goal.progressAt ? ` (${companionAgo(goal.progressAt, Date.now())})` : ''}</span>}
                </span>
                {goal.textOrigin === 'checkin' && (
                  <Button size="sm" variant="ghost" aria-label={`Keep goal: ${goal.text}`} onClick={() => { void keep(goal); }}>Keep</Button>
                )}
                <Button size="sm" variant="ghost" aria-label={`Edit goal: ${goal.text}`} onClick={event => setEditing({ id: goal.id, text: goal.text, height: event.currentTarget.parentElement!.firstElementChild!.getBoundingClientRect().height })}>Edit</Button>
                <Button size="sm" variant="ghost" danger aria-label={`Remove goal: ${goal.text}`} onClick={() => { void remove(goal.id); }}>Remove</Button>
              </>
            )}
          </li>
        ))}
      </ul>
      {goals.some((goal) => goal.textOrigin === 'checkin') && (
        <p className="companion-settings-muted">
          {`Your conversation with ${name} doesn’t read a goal ${name} wrote until you keep or edit it.`}
        </p>
      )}
      {goals.length < COMPANION_LIMITS.maxGoals && (
        <div className="companion-settings-actions">
          <input className="ui-input" value={text} maxLength={COMPANION_LIMITS.maxGoalChars} placeholder="Add a goal" aria-label="New goal" style={{ flex: 1 }}
            onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (isImeComposing(event)) return; if (event.key === 'Enter' && text.trim()) void add(); }} />
          <Button size="sm" disabled={!text.trim()} onClick={() => { void add(); }}>Add</Button>
        </div>
      )}
      {error && <p className="settings-row__note" role="alert">{error}</p>}
    </div>
  );
}

/** Settings › <name> › Memory: Settings › Memory as it is, and the way there. */
function MemoryRow({ count }: { count?: number }) {
  const memory = useMemoryLearning();
  const hasCompanionMemory = count !== undefined;
  useEffect(() => hasCompanionMemory ? onCompanionMemoryChanged(() => scheduleCompanionRefresh()) : undefined, [hasCompanionMemory]);
  const openSettingsPage = useOpenSettingsPage();
  const state = memory === null ? null : !memory.memoryOn ? 'Off' : `Learn from conversations: ${memory.learning ? 'On' : 'Off'}`;
  return (
    <SettingsNavRow label="Memory" description={state} value={count === undefined ? "Settings › Memory" : <>Michi only · <RollingCount value={count} /></>}
      onOpen={() => count === undefined ? openSettingsPage('memory') : openSettingsPage('memory', 'Michi only')} />
  );
}

const FACE_FOR: Readonly<Record<CompanionStatusTone, CompanionFaceState>> = { ok: 'idle', working: 'working', warn: 'failed', off: 'off' };

/**
 * The page's first row, drawn large: the face, what it is doing now, when it
 * last checked, and the switch that turns it on and off. The row's name (what
 * a search result finds it by) is the agent's own, which the page's title shows.
 */
function CompanionHero({ name, on, line, lastCheckAt, control }: { name: string; on: boolean; line: CompanionStatusLine; lastCheckAt: number | null; control: React.ReactNode }) {
  const state = !on ? 'Off' : line.tone === 'ok' ? 'Watching' : line.text;
  return (
    <div className="settings-row companion-hero" data-tone={on ? line.tone : 'off'}>
      <span className="companion-hero__face"><CompanionFace size={30} state={FACE_FOR[on ? line.tone : 'off']} /></span>
      <div className="settings-row__text">
        <span className="settings-row__label companion-hero__name">{name}</span>
        <div className="settings-row__head"><strong className="companion-hero__state">{state}</strong><InfoTip text="Check-ins, Pages upkeep and checks of your sources." /></div>
        <div className="settings-row__desc">{!on ? 'Changes below apply when it’s on.' : lastCheckAt === null ? 'Not checked yet' : `Checked ${companionAgo(lastCheckAt, Date.now())}`}</div>
      </div>
      <div className="settings-row__control">{control}</div>
    </div>
  );
}

/** One source it watches, on a ground of its own: icon, name, what is wrong with it, its options and its switch. */
function SourceTile({ icon, label, problem, control }: { icon: React.ReactNode; label: string; problem?: React.ReactNode; control: React.ReactNode }) {
  return (
    <div className="settings-row companion-tile">
      <span className="companion-tile__icon" aria-hidden="true">{icon}</span>
      <div className="settings-row__text">
        <div className="settings-row__label">{label}</div>
        {problem && <div className="settings-row__desc">{problem}</div>}
      </div>
      <div className="settings-row__control">{control}</div>
    </div>
  );
}

function SettingsBody({ snapshot, name, unavailable }: { snapshot: CompanionSnapshot | null; name: string; unavailable: boolean }) {
  const loading = !snapshot && !unavailable;
  const wasLoading = useRef(loading);
  const arrive = !!snapshot && wasLoading.current;
  useEffect(() => { wasLoading.current = loading; }, [loading]);
  const sectionClass = arrive ? 'companion-section-arrived' : undefined;
  const [notesEntrance, setNotesEntrance] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notesOpen, setNotesOpen] = useState(false);
  const [rulesError, setRulesError] = useState<string | null>(null);
  const phone = useSettingsPhone();
  // Which options and editors are open in place under their rows.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const nameId = useId();
  const crAliasId = useId();
  const optionsId = useId();
  const isOpen = (key: string) => open.has(key);
  const toggle = (key: string) => setOpen((current) => {
    const next = new Set(current);
    if (!next.delete(key)) next.add(key);
    return next;
  });

  /** The snapshot the change came to, or null when it was not saved (the error says why). */
  const patch = async (next: CompanionSettingsPatch): Promise<CompanionSnapshot | null> => {
    setError(null);
    try {
      const saved = await patchCompanionSettings(next);
      adoptCompanionSnapshot(saved);
      return saved;
    } catch (cause) {
      setError(errorText(cause, 'Couldn’t save the setting'));
      return null;
    }
  };
  const closeNotes = useCallback(() => setNotesOpen(false), []);
  if (!snapshot) return <>
    {loading ? <SettingsSection title={name}><SettingsSkeleton rows={4} /></SettingsSection>
      : <SettingsEmpty size="inline">{`${name}’s check-ins aren’t available on this backend.`}</SettingsEmpty>}
    <ModelSection key="model" snapshot={null} loading={loading} arrive={false} />
    {loading && <SettingsSection title="Watching"><SettingsSkeleton rows={5} /></SettingsSection>}
    {loading && <SettingsSection title="Instructions"><SettingsSkeleton rows={3} /></SettingsSection>}
    <PagesSection key="pages" />
  </>;
  const { settings, status } = snapshot;
  // A source's state shows under its name only when it isn't working ("Auth expired — refresh your credentials").
  const sourceProblem = (kind: CompanionSourceStatus['kind']) => {
    const source = status.sources.find((entry) => entry.kind === kind);
    if (!source || !settings.sources[kind].enabled || source.state === 'ok' || source.state === 'disabled' || source.state === 'pending') return undefined;
    return <span className="companion-source-problem"><WarningIcon size="sm" className="t-notice-icon" aria-hidden />{source.detail ?? 'Unavailable'}</span>;
  };
  const sourceSwitch = (kind: CompanionSourceStatus['kind']) => (
    <SavingSwitch on={settings.sources[kind].enabled} label={SOURCE_NAME[kind]}
      save={(on) => patch({ sources: { [kind]: { enabled: on } } as NonNullable<CompanionSettingsPatch['sources']> })} />
  );
  const optionsToggle = (key: string, label: string) => (
    <HoverTip label="Options"><button type="button" className="t-icon-btn companion-tile__options" aria-expanded={isOpen(key)} aria-controls={isOpen(key) ? `${optionsId}-${key}` : undefined}
      aria-label={`${label} options`} onClick={() => toggle(key)}><SlidersIcon aria-hidden="true" /></button></HoverTip>
  );
  const saveNotes = async (notes: string): Promise<string> => {
    const saved = await saveCompanionNotes(notes);
    // The user wrote them: from now on the conversation reads them (DESIGN-v2 §2.8 T1).
    updateCompanionSnapshot((current) => ({
      ...current, notes: saved.notes, notesRevision: saved.notesRevision ?? current.notesRevision + 1, notesOrigin: 'user',
    }));
    return saved.notes;
  };
  // Off is Pause Michi until resumed (Q30): its settings stay shown and editable, and apply once it is on (Q33).
  const on = !settings.paused;
  const line = companionStatusLine(snapshot, Date.now());
  const checkinNotes = snapshot.notesOrigin === 'checkin' && snapshot.notes.trim() !== '';
  const goals = snapshot.goals;
  const notesProps = { notes: snapshot.notes, byCheckin: checkinNotes, name, onSave: saveNotes };
  if (phone && notesOpen) return <WorkingNotesLevel entrance={notesEntrance} {...notesProps} onClose={closeNotes} />;

  return (
    <>
      <SettingsSection joined title={name} className={sectionClass}>
        {/* The switch that turns it on and off comes first, by its name, as a page's main switch does
            (Bluetooth, Wi-Fi): off also hides its button and ⌘J, and the off notice and palette say "Turn Michi on". */}
        <CompanionHero name={name} on={on} line={line} lastCheckAt={status.lastCheckAt}
          control={<SavingSwitch on={on} label={name} save={(next) => patch({ paused: !next })} />} />
      </SettingsSection>
      <section className={`settings-section${sectionClass ? ` ${sectionClass}` : ''}`} aria-label={`${name} settings`}><div className="settings-section__body">
        <SettingsRow label="Name" labelFor={nameId}
          control={<TextField id={nameId} value={settings.displayName} maxLength={40} label="Name"
            onCommit={(next) => { if (next) void patch({ displayName: next }); }} />} />
        <SettingsRow label="Auto-continue your chats"
          control={<SavingSwitch on={settings.autoContinueChats} label="Auto-continue your chats"
            save={(next) => patch({ autoContinueChats: next })} />} />
        {/* What it remembers is about it as a whole, not an instruction. */}
        <MemoryRow count={snapshot.companionMemoryCount} />
        {error && <p className="settings-section__status" role="alert">{error}</p>}
      </div></section>

      <ModelSection key="model" snapshot={snapshot} arrive={arrive} loading={false} />

      <SettingsSection title="Watching" className={`companion-watching${sectionClass ? ` ${sectionClass}` : ''}`}>
        <SourceTile icon={<MessageSquareTextIcon />} label="Michi conversations" problem={sourceProblem('michi')} control={sourceSwitch('michi')} />
        {snapshot.demotedSubtypes.length > 0 && (
          <SettingsRow label="Quieter after your feedback">
            <ul className="companion-settings-list">
              {snapshot.demotedSubtypes.map((subtype) => (
                <li key={subtype}>
                  <span>{SUBTYPE_LABEL[subtype] ?? subtype}</span>
                  <Button size="sm" variant="ghost" aria-label={`Undo: ${SUBTYPE_LABEL[subtype] ?? subtype}`} onClick={() => {
                    undoCompanionDemotion(subtype).then(() => {
                      updateCompanionSnapshot((current) => ({ ...current, demotedSubtypes: current.demotedSubtypes.filter((entry) => entry !== subtype) }));
                      scheduleCompanionRefresh();
                    }, (cause: unknown) => setError(errorText(cause, 'Couldn’t undo that')));
                  }}>Undo</Button>
                </li>
              ))}
            </ul>
          </SettingsRow>
        )}
      </SettingsSection>

      <SettingsSection title="Instructions" className={sectionClass}>
        <LongTextSetting disclosureChevron label="Your rules" value={snapshot.rules} maxLength={COMPANION_LIMITS.maxRulesChars}
          placeholder="For example: Don’t tell me about merged CRs. Mention pipeline Foo only if prod is blocked."
          changedNote="Your rules changed while you were editing (an applied suggestion, or another window). Save replaces them with your text."
          error={rulesError}
          onSave={async (rules) => {
            setRulesError(null);
            try {
              const saved = await saveCompanionRules(rules);
              updateCompanionSnapshot((current) => ({ ...current, rules: saved }));
              return saved;
            } catch (cause) {
              setRulesError(errorText(cause, 'Couldn’t save your rules'));
              return null;
            }
          }} />
        {/* The whole row opens the notes, full screen on a phone and in a large window on a desktop. */}
        <SettingsRow label="Working notes" className="companion-notes-row"
          description={<>
            {checkinNotes && <span className="companion-settings-preview">{`${name} wrote`}</span>}
            {snapshot.notes ? <WorkingNotesMeter notes={snapshot.notes} /> : 'None'}
          </>}
          control={<Button size="sm" aria-label="Open working notes" onClick={event => { setNotesEntrance(event.detail > 0); setNotesOpen(true); }}>Edit</Button>} />
        <SettingsRow label="Goals" description={goals.length === 0 ? 'None' : <><RollingCount value={goals.length} /> {goals.length === 1 ? 'goal' : 'goals'}</>}
          control={<EditToggle open={isOpen('goals')} label="goals" onToggle={() => toggle('goals')} />}>
          {isOpen('goals') && <GoalsEditor goals={goals} name={name} />}
        </SettingsRow>
      </SettingsSection>

      <PagesSection key="pages" />
      {!phone && <WorkingNotesDialog {...notesProps} open={notesOpen} onClose={closeNotes} />}
    </>
  );
}

const LOADING_COMPONENTS = <LoadingNote label="Loading components…" />;
/** The component library, loaded when its row opens. */
const ComponentsSettings = deferredComponent<object>(() => import('../spaces/components/ComponentsSettings').then(module => ({ default: module.ComponentsSettings })), LOADING_COMPONENTS);

/**
 * Settings › <name> › Pages: what was Settings › Meta agent (DESIGN-v2 §1.5, item 7), and the
 * component library, which the Pages sidebar's "Pages settings" used to hold (owner 2026-12-23).
 */
function PagesSection() {
  const [components, setComponents] = useState(false);
  return (
    <SettingsSection title={PAGES_UPKEEP_TITLE}>
      <PagesUpkeepSettings />
      <HomeRecommendationsRow />
      <SettingsRow label="Components"
        control={<Button size="sm" aria-expanded={components} aria-label={components ? 'Close components' : 'Browse components'} onClickCapture={timeDisclosureTurn} onClick={() => setComponents((open) => !open)}><DisclosureChevron open={components} />{components ? 'Done' : 'Browse'}</Button>}>
        {components && <Suspense fallback={LOADING_COMPONENTS}><ComponentsSettings /></Suspense>}
      </SettingsRow>
    </SettingsSection>
  );
}

const NOTIFY_LABEL: Readonly<Record<CompanionSeverity, string>> = { digest: 'Today', now: 'Notify', silent: 'Quiet' };
const NOTIFY_ORDER: readonly CompanionSeverity[] = ['digest', 'now', 'silent'];

type WatchTeams = ReadonlyMap<string, CompanionWatchTeamDto>;
let cachedTeams: { scope: string; teams: WatchTeams } | undefined;
const withTeams = (teams: WatchTeams, list: readonly CompanionWatchTeamDto[]): WatchTeams => new Map([...teams, ...list.map((team) => [team.entry.toLowerCase(), team] as const)]);

/** One author or reviewer: you, an alias, or a team with how many are in it, as Michi last looked it up. */
function RuleEntry({ entry, teams }: { entry: string; teams: WatchTeams }) {
  const kind = companionRuleEntryKind(entry);
  const team = teams.get(entry.toLowerCase());
  const teamRef = useRef<HTMLSpanElement>(null);
  const startedWithoutCount = useRef(!team);
  useWidthSettle(teamRef, team ? 'known' : 'waiting');
  if (kind === 'me' || kind === 'alias') return <>{companionRuleEntryLabel(entry)}</>;
  return (
    <span ref={teamRef} className="companion-rule-team" title={team ? [team.team, team.source].filter(Boolean).join(' · ') : undefined}>
      <UsersIcon aria-hidden="true" size={12} />
      {companionRuleEntryLabel(entry)}
      {team && <span className="companion-rule-count" data-arrive={startedWithoutCount.current || undefined}>{team.members}</span>}
    </span>
  );
}

/** Whose CRs, for whom: `demo-team 51 → alexdemo`; nobody named is Anyone; a channel's: `# demo-dev`. */
function RuleWho({ watch, teams }: { watch: CompanionWatch; teams: WatchTeams }) {
  if (watch.kind === 'cr.script') {
    return <><span className="companion-rule-team"><FileCodeIcon aria-hidden="true" size={12} />{companionWatchLabel(watch)}</span><span className="companion-tag">script</span></>;
  }
  if (watch.kind === 'cr.channel') {
    return <span className="companion-rule-line"><span className="companion-rule-team"><HashIcon aria-hidden="true" size={12} />{watch.subject}</span></span>;
  }
  const authors = watch.kind === 'cr.author' ? [watch.subject] : watch.authors ?? [];
  const reviewers = watch.kind === 'cr.author' ? [] : watch.reviewers ?? [];
  const list = (entries: readonly string[]) => entries.map((entry, index) => (
    <Fragment key={entry}>
      {index > 0 && (entries.length > 2 ? ', ' : <span className="companion-settings-muted"> or </span>)}
      <RuleEntry entry={entry} teams={teams} />
    </Fragment>
  ));
  return (
    <span className="companion-rule-line">
      {authors.length > 0 ? <span>{list(authors)}</span> : <span className="companion-settings-muted">Anyone</span>}
      {reviewers.length > 0 && <><span className="companion-settings-muted" aria-hidden="true">→</span><span>{list(reviewers)}</span></>}
    </span>
  );
}

function RuleRead({ read }: { read?: CompanionRuleReadDto }) {
  if (!read) return null;
  if (read.error !== null) return <p className="settings-row__note companion-rule-read" data-error>Couldn’t read · {read.error} · kept {read.count ?? 0} CRs</p>;
  if (read.at === null || read.count === null) return null;
  return <p className="settings-row__note companion-rule-read">{companionAgo(read.at, Date.now())} · {read.count} CRs</p>;
}

/**
 * The CR rules (`cr.author`, `cr.rule`, `cr.channel` and `cr.script`
 * watches): one line each, whose CRs and for whom (or which Slack channel or
 * script), their packages, how loud it is and who added it; a channel's and
 * a script's line says its last read. One sentence adds a rule, and clicking
 * a rule edits its sentence: Michi turns it into the rule (POST
 * /companion/watches/parse) and says what it could not read. A script draft
 * is never saved until Approve (owner, 2026-12-01). Saves the whole watch
 * list, so pipeline watches stay as they are.
 */
function RulesWatch({ watches, name, lastPolledAt, onSave }: {
  watches: readonly CompanionWatch[];
  name: string;
  lastPolledAt: number | null;
  /** Saves the list; false when it was not saved (the section's error says why). */
  onSave(watches: CompanionSettingsPatch['watches']): Promise<boolean>;
}) {
  const rules = watches.filter((watch) => watch.kind !== 'pipeline');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; text: string; height: number } | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ watch: CompanionWatch; beforeId?: string; count?: number } | null>(null);
  const [reads, setReads] = useState<CompanionRuleReadDto[]>([]);
  const scope = useBackendScope('local').key;
  const [teams, setTeams] = useState<WatchTeams>(() => cachedTeams?.scope === scope ? cachedTeams.teams : new Map());
  const editField = useRef<HTMLTextAreaElement>(null);
  const editingId = editing?.id ?? null;
  useEffect(() => {
    let live = true;
    void fetchCompanionWatchReads().then((next) => { if (live) setReads(next); }).catch(() => {});
    return () => { live = false; };
  }, [scope, lastPolledAt]);
  useEffect(() => {
    let live = true;
    void fetchCompanionWatchTeams().then((list) => {
      if (!live) return;
      const teams = withTeams(new Map(), list);
      cachedTeams = { scope, teams };
      setTeams(teams);
    }).catch(() => {});
    return () => { live = false; };
  }, [scope]);
  useEffect(() => {
    if (editingId !== null) editField.current?.focus();
  }, [editingId]);
  const save = async (next: CompanionSettingsPatch['watches']) => {
    setBusy(true);
    try {
      return await onSave(next);
    } finally {
      setBusy(false);
    }
  };
  /**
   * The sentence as a rule, or why Michi could not read it. A background model
   * without a structured call (Kiro, Crew) cannot read it here: Michi's own
   * conversation gets `ask` instead (Settings closes, the Michi panel sends it),
   * and its companion_edit_watch makes the rule.
   */
  const read = async (sentence: string, ask: string): Promise<CompanionWatchParseDto | string | null> => {
    try {
      const parsed = await parseCompanionWatch(sentence);
      const nextTeams = withTeams(cachedTeams?.scope === scope ? cachedTeams.teams : teams, parsed.teams);
      cachedTeams = { scope, teams: nextTeams };
      setTeams(nextTeams);
      return parsed;
    } catch (failure) {
      if (failure instanceof CompanionApiError && failure.code === 'no_structured_model') {
        requestMichiSend(ask);
        return null;
      }
      return failure instanceof Error ? failure.message : 'Michi could not read that as a rule';
    }
  };
  const saveWatch = (watch: CompanionWatch, beforeId?: string) => {
    if (!watches.some((entry) => entry.id === beforeId)) return save([...watches.filter((entry) => entry.id !== watch.id), watch]);
    const next = watches.filter((entry) => entry.id !== watch.id || entry.id === beforeId);
    return save(next.map((entry) => entry.id === beforeId ? watch : entry));
  };
  const submit = async (before?: CompanionWatch) => {
    const sentence = (before ? editing?.text : text)?.trim();
    if (!sentence || reading || busy || draft) return;
    const report = before ? setEditError : setError;
    const finish = () => before ? setEditing(null) : setText('');
    setReading(true);
    report(null);
    try {
      const ask = before ? `Change the code review rule ${before.id} (${companionWatchLabel(before)}) to: ${sentence}` : `Watch these code reviews: ${sentence}`;
      const parsed = await read(sentence, ask);
      if (parsed === null) return finish();
      if (typeof parsed === 'string') return report(parsed);
      const watch = before && parsed.watch.notify === 'digest' ? { ...parsed.watch, notify: before.notify } : parsed.watch;
      if (watch.kind === 'cr.script') {
        setDraft({ watch, beforeId: before?.id, count: parsed.found?.count });
        finish();
      } else if (await saveWatch(watch, before?.id)) finish();
    } finally {
      setReading(false);
    }
  };
  const addKey = (event: React.KeyboardEvent) => {
    if (isImeComposing(event) || event.key !== 'Enter') return;
    event.preventDefault();
    void submit();
  };
  const editKey = (event: React.KeyboardEvent, watch: CompanionWatch) => {
    if (isImeComposing(event)) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      void submit(watch);
    } else if (event.key === 'Escape') {
      // Cancels the edit, not Settings (ModalShell closes on a window-level Escape).
      event.preventDefault();
      event.stopPropagation();
      setEditing(null);
      setEditError(null);
    }
  };
  return (
    <div className="companion-settings-editor" aria-busy={busy || reading || undefined}>
      <span className="companion-settings-muted companion-settings-subhead">Rules</span>
      {(rules.length > 0 || draft) && (
        <ul className="companion-settings-list" aria-label="Code review rules">
          {rules.map((watch) => (editing?.id === watch.id ? (
            <Fragment key={watch.id}>
              <li>
                <textarea ref={editField} rows={1} className="ui-input companion-inline-field" value={editing.text} maxLength={400} aria-label={`Edit the rule ${companionWatchLabel(watch)}`}
                  style={{ flex: 1, minWidth: 120, height: editing.height }} disabled={reading} onChange={(event) => setEditing({ ...editing, text: event.target.value })} onKeyDown={(event) => editKey(event, watch)} />
                <Button busy={reading} busyLabel="Saving…" size="sm" disabled={busy || !editing.text.trim()} aria-busy={reading || undefined} onClick={() => { void submit(watch); }}>
                  Save
                </Button>
                <button type="button" className="t-icon-btn" aria-label="Cancel editing" onClick={() => { setEditing(null); setEditError(null); }}>
                  <CloseIcon aria-hidden="true" />
                </button>
              </li>
              {editError && <li><p className="settings-row__note" role="alert">{editError}</p></li>}
            </Fragment>
          ) : (
            <li className="companion-rule-row" key={watch.id}>
              <button type="button" className="companion-settings-inline companion-watch-who companion-rule-text" title={watch.note ?? undefined}
                aria-label={`Edit the rule ${companionWatchLabel(watch)}`} disabled={busy || reading || !!draft}
                onClick={event => { setEditing({ id: watch.id, text: watch.note ?? companionWatchLabel(watch), height: event.currentTarget.offsetHeight }); setEditError(null); }}>
                <RuleWho watch={watch} teams={teams} />
                {watch.packages.map((pkg) => <span key={pkg} className="companion-tag">{pkg}</span>)}
                {watch.origin === 'agent' && <span className="companion-tag" data-tone="wait">{name}</span>}
              </button>
              {watch.kind === 'cr.script' && (
                <select className="ui-select" aria-label={`How CRs from ${companionWatchLabel(watch)} relate to you`} value={watch.relation ?? 'watching'} disabled={busy || reading}
                  onChange={(event) => {
                    const relation = event.target.value as CompanionWatchRelation;
                    void save(watches.map((entry) => entry.id === watch.id ? { ...entry, relation } : entry));
                  }}>
                  <option value="watching">Watching</option>
                  <option value="asks">Asks you</option>
                </select>
              )}
              <select className="ui-select" aria-label={`How ${companionWatchLabel(watch)} reach you`} value={watch.notify} disabled={busy || reading}
                onChange={(event) => {
                  const notify = event.target.value as CompanionSeverity;
                  void save(watches.map((entry) => (entry.id === watch.id ? { ...entry, notify } : entry)));
                }}>
                {NOTIFY_ORDER.map((level) => <option key={level} value={level}>{NOTIFY_LABEL[level]}</option>)}
              </select>
              <button type="button" className="t-icon-btn" aria-label={`Stop watching ${companionWatchLabel(watch)}`} disabled={busy || reading}
                onClick={() => { void save(watches.filter((entry) => entry.id !== watch.id)); }}>
                <CloseIcon aria-hidden="true" />
              </button>
              {(watch.kind === 'cr.script' || watch.kind === 'cr.channel') && <RuleRead read={reads.find((read) => read.watchId === watch.id)} />}
            </li>
          )))}
          {draft && (
            <li className="companion-script-approval">
              <strong>{companionWatchLabel(draft.watch)}</strong>
              <CompanionScriptDetails script={draft.watch.script ?? ''} />
              {draft.count !== undefined && <p className="settings-row__note">{draft.count === 0 ? 'Found no CRs now' : `Found ${draft.count} CRs now`}</p>}
              <div className="companion-settings-actions">
                <Button size="sm" variant="primary" disabled={busy} onClick={async () => { if (await saveWatch(draft.watch, draft.beforeId)) setDraft(null); }}>Approve</Button>
                <Button size="sm" disabled={busy} onClick={() => setDraft(null)}>Cancel</Button>
              </div>
            </li>
          )}
        </ul>
      )}
      <div className="companion-settings-actions">
        <input className="ui-input" value={text} placeholder="Whose CRs, which packages, a #channel, or where to look" maxLength={400} aria-label="Describe CRs to watch"
          style={{ flex: 1, minWidth: 160 }} onChange={(event) => { setText(event.target.value); setError(null); }} onKeyDown={addKey} />
        <Button size="sm" disabled={busy || reading || !!draft || !text.trim()} aria-busy={reading || undefined} onClick={() => { void submit(); }}>
          {reading && !editing ? 'Adding…' : 'Add'}
        </Button>
      </div>
      {error && <p className="settings-row__note" role="alert">{error}</p>}
    </div>
  );
}

/** The pipelines watched besides favorites, one per line, and what is watched in all. */
function PipelineWatch({ watch, includeFavorites, onSave }: {
  watch: readonly string[];
  /** The user's favorite pipelines are watched too (the switch above the list). */
  includeFavorites: boolean;
  /** Saves the list: the list as saved, or null when it was not (the error says why). */
  onSave(watch: string[]): Promise<readonly string[] | null>;
}) {
  const joined = watch.join('\n');
  // An applied "watch this pipeline" suggestion must not wipe a list the user is typing.
  const draft = useEditedText(joined);
  const [saving, setSaving] = useState(false);
  const names = [...new Set(draft.text.split(/[\n,]/).map((name) => name.trim()).filter(Boolean))];
  const tooMany = names.length > COMPANION_LIMITS.maxPipelineWatch;
  const save = async () => {
    const shown = draft.text;
    setSaving(true);
    try {
      const stored = await onSave(names);
      if (stored !== null) draft.saved(shown, stored.join('\n'));
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <textarea className="ui-input companion-settings-textarea" style={{ minHeight: 64 }} value={draft.text} aria-label="Pipelines to watch"
        placeholder="Pipeline names to watch, one per line" onChange={(event) => draft.change(event.target.value)} />
      {draft.changedElsewhere && (
        <p className="settings-section__status" role="status">
          The watched pipelines changed while you were editing. Save replaces them with your list; Discard loads the new one.
        </p>
      )}
      <div className="companion-settings-actions">
        <Button size="sm" variant="primary" disabled={saving || tooMany || !draft.edited || draft.text === joined} onClick={() => { void save(); }}>Save</Button>
        {draft.edited && <Button size="sm" variant="ghost" disabled={saving} onClick={draft.discard}>Discard</Button>}
        <span className="companion-settings-muted">
          {tooMany ? `At most ${COMPANION_LIMITS.maxPipelineWatch} pipelines` : companionPipelineWatchLine(includeFavorites, names.length)}
        </span>
      </div>
    </>
  );
}

/**
 * Settings › <name> (DESIGN-v2 §1.5; the reorganised page of 2026-11-12), in
 * order: <name> (Name, and the switch that turns it on and off); Model
 * (conversations, Background work); Watching (its sources, and the kinds
 * your feedback quieted); Instructions (rules,
 * working notes, goals, Memory); Pages (Pages upkeep). Activity is in the
 * panel's ⋯ menu (Q31). Without the agent's snapshot only Model's Background
 * work and Pages remain live while skeletons reserve the snapshot rows.
 */
export default function CompanionSettings() {
  const { availability, snapshot } = useCompanion();
  const name = useCompanionName();
  useEffect(() => { void loadCompanion(); }, []);
  return <SettingsBody snapshot={snapshot} name={name} unavailable={availability === 'unavailable'} />;
}
