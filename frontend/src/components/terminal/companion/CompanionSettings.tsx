import { onCompanionMemoryChanged } from '../../../state/memory/memoryNotifications';
import React, { Fragment, useCallback, useEffect, useId, useRef, useState } from 'react';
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
  type CompanionWatch,
  type CompanionWatchTeamDto,
} from 'michi-shared';
import { useRuntimeCatalog } from '../../../hooks/useRuntimeCatalog';
import { isImeComposing } from '../../../lib/ime';
import { SettingsEmpty, SettingsSkeleton } from '../pages/settings/SettingsStatus';
import { LongTextSetting } from '../pages/settings/LongTextSetting';
import type { AssistantInfo } from '../../../services/api/assistant';
import {
  CompanionApiError,
  addCompanionGoal,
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
import { CloseIcon, UsersIcon } from '../icons';
import { WorkingNotesDialog, WorkingNotesLevel, WorkingNotesMeter } from './WorkingNotesEditor';
import { PAGES_UPKEEP_TITLE } from '../rail/settingsPages';
import { BackgroundWorkSettings, PagesUpkeepSettings, useLocalAgentStatus } from '../settings/metaAgent/MetaAgentSettings';
import { metaAgentRuntimeLabel } from '../settings/metaAgent/runtimeCopy';
import './companion.css';

const SOURCE_NAME: Record<CompanionSourceStatus['kind'], string> = {
  michi: 'Michi conversations', cr: 'Code reviews', pipeline: 'Pipelines', email: 'Email', calendar: 'Calendar',
};

const SUBTYPE_LABEL: Readonly<Record<CompanionItemSubtype, string>> = {
  michi_waiting: 'Conversations waiting on you',
  michi_stalled: 'Stalled conversations',
  michi_done: 'Finished conversations',
  michi_scheduled_failed: 'Failed scheduled jobs',
  cr_needs_attention: 'CRs that need changes',
  cr_approved: 'Approved CRs',
  cr_merged: 'Merged CRs',
  cr_stale: 'CRs without reviews',
  cr_unpublished: 'Unpublished CR revisions',
  cr_review_requested: 'Reviews requested from you',
  cr_watched: 'CRs by people you watch',
  cr_review_stale: 'Reviews still waiting on you',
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

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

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
  return <Button size="sm" aria-expanded={open} aria-label={open ? `Done editing ${label}` : `Edit ${label}`} onClick={onToggle}>{open ? 'Done' : 'Edit'}</Button>;
}

/**
 * Model: conversations run on Settings › Runtime & model (and the composer's
 * pick), shown here only; Background work, what check-ins and Pages upkeep
 * run on, is the one model setting of the agent's own (D8).
 */
function ModelSection({ snapshot }: { snapshot: CompanionSnapshot }) {
  const agentStatus = useLocalAgentStatus();
  const openSettingsPage = useOpenSettingsPage();
  const assistant: AssistantInfo | null = snapshot.conversation?.assistant ?? null;
  const runs = assistant ? assistant.conversation ?? assistant.settings : null;
  const runtimeId = runs?.runtimeId ?? agentStatus?.runtime ?? '';
  const catalog = useRuntimeCatalog({ enabled: !!runtimeId, connectionId: 'local', runtime: runtimeId, provider: runs?.providerId ?? null });
  const runsOn = runtimeId
    ? `${metaAgentRuntimeLabel(runtimeId)} · ${runs?.modelId ? modelDisplayLabel(runtimeId, runs.modelId, catalog.models) : 'default model'}`
    : null;
  return (
    <SettingsSection title="Model">
      <SettingsNavRow label="Conversations" value={runsOn ?? "Runtime & model"} onOpen={() => openSettingsPage('runtime')} />
      <BackgroundWorkSettings />
    </SettingsSection>
  );
}

/** The goals, under Instructions › Goals' Edit: Keep, Edit and Remove each, and Add. */
function GoalsEditor({ goals, name }: { goals: readonly CompanionGoalDto[]; name: string }) {
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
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
                <input className="ui-input" value={editing.text} maxLength={COMPANION_LIMITS.maxGoalChars} aria-label="Goal" style={{ flex: 1 }}
                  onChange={(event) => setEditing({ id: goal.id, text: event.target.value })}
                  onKeyDown={(event) => { if (isImeComposing(event)) return; if (event.key === 'Enter' && editing.text.trim()) void save(goal.id, editing.text); if (event.key === 'Escape') setEditing(null); }} />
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
                <Button size="sm" variant="ghost" aria-label={`Edit goal: ${goal.text}`} onClick={() => setEditing({ id: goal.id, text: goal.text })}>Edit</Button>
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
    <SettingsNavRow label="Memory" description={state} value={count === undefined ? "Settings › Memory" : `Michi only · ${count}`}
      onOpen={() => count === undefined ? openSettingsPage('memory') : openSettingsPage('memory', 'Michi only')} />
  );
}

function SettingsBody({ snapshot, name }: { snapshot: CompanionSnapshot; name: string }) {
  const { settings, status } = snapshot;
  const [error, setError] = useState<string | null>(null);
  const [notesOpen, setNotesOpen] = useState(false);
  const [rulesError, setRulesError] = useState<string | null>(null);
  const phone = useSettingsPhone();
  // Which options and editors are open in place under their rows.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const nameId = useId();
  const crAliasId = useId();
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
  // A source's state shows under its name only when it isn't working ("Auth expired — refresh your credentials").
  const sourceProblem = (kind: CompanionSourceStatus['kind']) => {
    const source = status.sources.find((entry) => entry.kind === kind);
    if (!source || !settings.sources[kind].enabled || source.state === 'ok' || source.state === 'disabled' || source.state === 'pending') return undefined;
    return <span className="companion-source-problem"><span aria-hidden="true">⚠ </span>{source.detail ?? 'Unavailable'}</span>;
  };
  const sourceSwitch = (kind: CompanionSourceStatus['kind']) => (
    <Switch on={settings.sources[kind].enabled} aria-label={SOURCE_NAME[kind]}
      onChange={(on) => { void patch({ sources: { [kind]: { enabled: on } } as NonNullable<CompanionSettingsPatch['sources']> }); }} />
  );
  const optionsToggle = (key: string, label: string) => (
    <button type="button" className="settings-row__link" aria-expanded={isOpen(key)} aria-label={`${label} options`} onClick={() => toggle(key)}>Options</button>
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
  const closeNotes = useCallback(() => setNotesOpen(false), []);
  if (phone && notesOpen) return <WorkingNotesLevel {...notesProps} onClose={closeNotes} />;

  return (
    <>
      <SettingsSection title={name}>
        {/* The switch that turns it on and off comes first, by its name, as a page's main switch does
            (Bluetooth, Wi-Fi): off also hides its button and ⌘J, and the off notice and palette say "Turn Michi on". */}
        <SettingsRow label={name} status={on ? line.text : 'Off'}
          description={on
            ? 'Check-ins, Pages upkeep and checks of your sources.'
            : "Off · changes below apply when it's on"}
          control={<Switch on={on} aria-label={name} onChange={(next) => { void patch({ paused: !next }); }} />} />
        <SettingsRow label="Name" labelFor={nameId}
          control={<TextField id={nameId} value={settings.displayName} maxLength={40} label="Name"
            onCommit={(next) => { if (next) void patch({ displayName: next }); }} />} />
        <SettingsRow label="Auto-continue your chats"
          control={<Switch on={settings.autoContinueChats} aria-label="Auto-continue your chats"
            onChange={(next) => { void patch({ autoContinueChats: next }); }} />} />
        {/* What it remembers is about it as a whole, not an instruction. */}
        <MemoryRow count={snapshot.companionMemoryCount} />
        {error && <p className="settings-section__status" role="alert">{error}</p>}
      </SettingsSection>

      <ModelSection snapshot={snapshot} />

      <SettingsSection title="Watching">
        <SettingsRow label="Michi conversations" description={sourceProblem('michi')} control={sourceSwitch('michi')} />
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

      <SettingsSection title="Instructions">
        <LongTextSetting label="Your rules" value={snapshot.rules} maxLength={COMPANION_LIMITS.maxRulesChars}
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
          control={<Button size="sm" aria-label="Open working notes" onClick={() => setNotesOpen(true)}>Edit</Button>} />
        <SettingsRow label="Goals" description={goals.length === 0 ? 'None' : count(goals.length, 'goal')}
          control={<EditToggle open={isOpen('goals')} label="goals" onToggle={() => toggle('goals')} />}>
          {isOpen('goals') && <GoalsEditor goals={goals} name={name} />}
        </SettingsRow>
      </SettingsSection>

      <PagesSection />
      {!phone && <WorkingNotesDialog {...notesProps} open={notesOpen} onClose={closeNotes} />}
    </>
  );
}

/** Settings › <name> › Pages: what was Settings › Meta agent (DESIGN-v2 §1.5, item 7). */
function PagesSection() {
  return (
    <SettingsSection title={PAGES_UPKEEP_TITLE}>
      <PagesUpkeepSettings />
      <HomeRecommendationsRow />
    </SettingsSection>
  );
}

const NOTIFY_LABEL: Readonly<Record<CompanionSeverity, string>> = { digest: 'Today', now: 'Notify', silent: 'Quiet' };
const NOTIFY_ORDER: readonly CompanionSeverity[] = ['digest', 'now', 'silent'];

type WatchTeams = ReadonlyMap<string, CompanionWatchTeamDto>;
const withTeams = (teams: WatchTeams, list: readonly CompanionWatchTeamDto[]): WatchTeams => new Map([...teams, ...list.map((team) => [team.entry.toLowerCase(), team] as const)]);

/** One author or reviewer: you, an alias, or a team with how many are in it, as Michi last looked it up. */
function RuleEntry({ entry, teams }: { entry: string; teams: WatchTeams }) {
  const kind = companionRuleEntryKind(entry);
  if (kind === 'me' || kind === 'alias') return <>{companionRuleEntryLabel(entry)}</>;
  const team = teams.get(entry.toLowerCase());
  return (
    <span className="companion-rule-team" title={team ? [team.team, team.source].filter(Boolean).join(' · ') : undefined}>
      <UsersIcon aria-hidden="true" size={12} />
      {companionRuleEntryLabel(entry)}
      {team && <span className="companion-rule-count">{team.members}</span>}
    </span>
  );
}

/** Whose CRs, for whom: `demo-team 51 → alexdemo`; nobody named is Anyone. */
function RuleWho({ watch, teams }: { watch: CompanionWatch; teams: WatchTeams }) {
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

/**
 * The CR rules (`cr.author` and `cr.rule` watches): one line each, whose CRs
 * and for whom, their packages, how loud it is and who added it. One
 * sentence adds a rule, and clicking a rule edits its sentence: Michi turns
 * it into the rule (POST /companion/watches/parse) and says what it could
 * not read. Saves the whole watch list, so pipeline watches stay as they are.
 */
function RulesWatch({ watches, name, onSave }: {
  watches: readonly CompanionWatch[];
  name: string;
  /** Saves the list; false when it was not saved (the section's error says why). */
  onSave(watches: CompanionSettingsPatch['watches']): Promise<boolean>;
}) {
  const rules = watches.filter((watch) => watch.kind === 'cr.author' || watch.kind === 'cr.rule');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [teams, setTeams] = useState<WatchTeams>(new Map());
  const editField = useRef<HTMLInputElement>(null);
  const editingId = editing?.id ?? null;
  useEffect(() => {
    let live = true;
    void fetchCompanionWatchTeams().then((list) => { if (live) setTeams((current) => withTeams(current, list)); }).catch(() => {});
    return () => { live = false; };
  }, []);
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
  const read = async (sentence: string, ask: string): Promise<CompanionWatch | string | null> => {
    try {
      const parsed = await parseCompanionWatch(sentence);
      setTeams((current) => withTeams(current, parsed.teams));
      return parsed.watch;
    } catch (failure) {
      if (failure instanceof CompanionApiError && failure.code === 'no_structured_model') {
        requestMichiSend(ask);
        return null;
      }
      return failure instanceof Error ? failure.message : 'Michi could not read that as a rule';
    }
  };
  const add = async () => {
    const sentence = text.trim();
    if (!sentence || reading || busy) return;
    setReading(true);
    setError(null);
    try {
      const watch = await read(sentence, `Watch these code reviews: ${sentence}`);
      if (watch === null) {
        setText('');
        return;
      }
      if (typeof watch === 'string') {
        setError(watch);
        return;
      }
      if (await save([...watches.filter((entry) => entry.id !== watch.id), watch])) setText('');
    } finally {
      setReading(false);
    }
  };
  const saveEdit = async () => {
    const sentence = editing?.text.trim();
    const before = rules.find((entry) => entry.id === editing?.id);
    if (!sentence || !before || reading || busy) return;
    setReading(true);
    setEditError(null);
    try {
      const watch = await read(sentence, `Change the code review rule ${before.id} (${companionWatchLabel(before)}) to: ${sentence}`);
      if (watch === null) {
        setEditing(null);
        return;
      }
      if (typeof watch === 'string') {
        setEditError(watch);
        return;
      }
      // How loud it was stays, unless the sentence says otherwise.
      const changed = { ...watch, notify: watch.notify === 'digest' ? before.notify : watch.notify };
      const next = watches.filter((entry) => entry.id !== changed.id || entry.id === before.id).map((entry) => (entry.id === before.id ? changed : entry));
      if (await save(next)) setEditing(null);
    } finally {
      setReading(false);
    }
  };
  const addKey = (event: React.KeyboardEvent) => {
    if (isImeComposing(event) || event.key !== 'Enter') return;
    event.preventDefault();
    void add();
  };
  const editKey = (event: React.KeyboardEvent) => {
    if (isImeComposing(event)) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      void saveEdit();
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
      {rules.length > 0 && (
        <ul className="companion-settings-list" aria-label="Code review rules">
          {rules.map((watch) => (editing?.id === watch.id ? (
            <Fragment key={watch.id}>
              <li>
                <input ref={editField} className="ui-input" value={editing.text} maxLength={400} aria-label={`Edit the rule ${companionWatchLabel(watch)}`}
                  style={{ flex: 1, minWidth: 120 }} disabled={reading} onChange={(event) => setEditing({ id: watch.id, text: event.target.value })} onKeyDown={editKey} />
                <Button size="sm" disabled={reading || busy || !editing.text.trim()} aria-busy={reading || undefined} onClick={() => { void saveEdit(); }}>
                  {reading ? 'Saving…' : 'Save'}
                </Button>
                <button type="button" className="t-icon-btn" aria-label="Cancel editing" onClick={() => { setEditing(null); setEditError(null); }}>
                  <CloseIcon aria-hidden="true" />
                </button>
              </li>
              {editError && <li><p className="settings-row__note" role="alert">{editError}</p></li>}
            </Fragment>
          ) : (
            <li key={watch.id}>
              <button type="button" className="companion-settings-inline companion-watch-who companion-rule-text" title={watch.note ?? undefined}
                aria-label={`Edit the rule ${companionWatchLabel(watch)}`} disabled={busy || reading}
                onClick={() => { setEditing({ id: watch.id, text: watch.note ?? companionWatchLabel(watch) }); setEditError(null); }}>
                <RuleWho watch={watch} teams={teams} />
                {watch.packages.map((pkg) => <span key={pkg} className="companion-tag">{pkg}</span>)}
                {watch.origin === 'agent' && <span className="companion-tag" data-tone="wait">{name}</span>}
              </button>
              <select className="ui-select" aria-label={`How ${companionWatchLabel(watch)} reach you`} value={watch.notify} disabled={busy}
                onChange={(event) => {
                  const notify = event.target.value as CompanionSeverity;
                  void save(watches.map((entry) => (entry.id === watch.id ? { ...entry, notify } : entry)));
                }}>
                {NOTIFY_ORDER.map((level) => <option key={level} value={level}>{NOTIFY_LABEL[level]}</option>)}
              </select>
              <button type="button" className="t-icon-btn" aria-label={`Stop watching ${companionWatchLabel(watch)}`} disabled={busy}
                onClick={() => { void save(watches.filter((entry) => entry.id !== watch.id)); }}>
                <CloseIcon aria-hidden="true" />
              </button>
            </li>
          )))}
        </ul>
      )}
      <div className="companion-settings-actions">
        <input className="ui-input" value={text} placeholder="Whose CRs, to whom, which packages" maxLength={400} aria-label="Describe CRs to watch"
          style={{ flex: 1, minWidth: 160 }} onChange={(event) => { setText(event.target.value); setError(null); }} onKeyDown={addKey} />
        <Button size="sm" disabled={busy || reading || !text.trim()} aria-busy={reading || undefined} onClick={() => { void add(); }}>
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
 * work and Pages, which do not need it, show.
 */
export default function CompanionSettings() {
  const { availability, snapshot } = useCompanion();
  const name = useCompanionName();
  useEffect(() => { void loadCompanion(); }, []);
  return snapshot ? <SettingsBody snapshot={snapshot} name={name} /> : (
    <>
      {availability === 'unavailable'
        ? <SettingsEmpty size="inline">{`${name}’s check-ins aren’t available on this backend.`}</SettingsEmpty>
        : <SettingsSkeleton rows={4} />}
      <SettingsSection title="Model"><BackgroundWorkSettings /></SettingsSection>
      <PagesSection />
    </>
  );
}
