import { useMemorySettingsRefresh } from '../../../../state/memory/learningStatus';
import { useSettingsResourceKey } from './useSettingsResourceKey';
import { writeResource } from '../../../../state/pages/resourceCache';
import { useCachedRead } from '../../../../state/cachedRead';
import { SettingsWait, SettingsNote } from './SettingsMotion';
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { plural, type MemoryMode, type MemoryRecord } from 'michi-shared';
import type { PageId } from '../../../../state/commands';
import { API_BASE_URL } from '../../../../config/env';
import { relativeTime } from '../../../../lib/relativeTime';
import {
  fetchMemorySettings,
  isMemoryUnavailable,
  resetMemories,
  saveMemorySettings,
  setMemoryExtractionPaused,
  type MemoryExtractionStatus,
} from '../../../../services/api/memories';
import { confirmDialog } from '../../../ui/ConfirmDialog';
import { Button, Switch } from '../../../ui/controls';
import { findRowButton } from './HistoryList';
import { MemoryGuesses } from './MemoryGuesses';
import { findTopic, shelvesOf, topicKey, topicOf, topicParts } from './memoryLibrary';
import { SummaryBar, SummaryGround } from './SettingsSummary';
import { useMemoryLearningRead } from './useMemoryLearningRead';
import { ErrorDetails } from '../../../ui/ErrorDetails';
import { ALL_MEMORIES, MemoryDetailLevel, MemoryManageLevel, memoryRowKey, MemoryTopicLevel, topicTitle, type MemoryFilter, type MemoryLevel } from './MemoryLevels';
import { useSettingsTarget } from './settingsPhone';
import { SettingsNavRow, SettingsRow, SettingsSection } from './SettingsSection';
import { errorText, useMemoryContext, useMemoryLibrary, useMemoryProfile } from './useMemoryLibrary';
import './history.css';
import { SettingsSkeleton, SettingsErrorRow } from './SettingsStatus';
import './memory.css';

/**
 * Settings › Memory, a page few people need: Your memories, drawn as how
 * many there are and what they are about, then memory on or off, Learn from
 * conversations (automatic memory, off until turned on) and Delete all, then Guesses (patterns Michi noticed, for the user to confirm)
 * while there is one.
 * Your memories opens as levels of the page (MemoryLevels): the memories by
 * where they apply and by topic, a topic with its summary from About the
 * user, and one memory. Nothing here waits for the user: agents and
 * automatic memory save without asking. Everything is on this machine's
 * backend; a workspace on another machine keeps its memories there.
 */

function updatedText(updatedAt: number): string {
  const ago = relativeTime(updatedAt);
  return ago === 'now' ? 'Updated just now' : ago === 'yesterday' ? 'Updated yesterday' : `Updated ${ago} ago`;
}

const MANAGE_KEY = 'manage';

export function MemoryPane({ onNav }: { onNav?: (page: PageId) => void }) {
  const context = useMemoryContext(onNav);
  const settingsKey = useSettingsResourceKey('memory-settings', API_BASE_URL);
  const allMemoriesKey = useSettingsResourceKey('memory-library', API_BASE_URL, 'all');
  const companionMemoriesKey = useSettingsResourceKey('memory-library', API_BASE_URL, 'companion');
  const read = useCachedRead(settingsKey, async () => {
    try { return { available: true, mode: (await fetchMemorySettings()).mode }; }
    catch (error) { if (isMemoryUnavailable(error)) return { available: false, mode: null }; throw error; }
  });
  useMemorySettingsRefresh(() => { void read.refresh(); });
  const [pendingMode, setPendingMode] = useState<MemoryMode | null>(null);
  const settings = { status: read.data ? (read.data.available ? 'ready' : 'unavailable') : read.status, mode: pendingMode ?? read.data?.mode, error: read.error };
  const [modeSaving, setModeSaving] = useState(false);
  const [modeError, setModeError] = useState<string | null>(null);
  // Goes up once every memory was deleted: the memories and About the user are read again.
  const [resets, setResets] = useState(0);
  const initialCompanion = useSettingsTarget() === 'Michi only';
  const [filter, setFilter] = useState<MemoryFilter>(initialCompanion ? 'companion' : ALL_MEMORIES);
  const library = useMemoryLibrary(resets, filter === 'companion' ? 'companion' : 'all');
  const profile = useMemoryProfile(resets);
  const shelves = useMemo(() => shelvesOf(library.records), [library.records]);
  const [level, setLevel] = useState<MemoryLevel | null>(initialCompanion ? { kind: 'manage', back: true } : null);
  const [query, setQuery] = useState('');
  const root = useRef<HTMLDivElement>(null);

  // An opened level starts at its top; Back returns focus to the row it was opened from.
  const levelKey = level ? (level.kind === 'memory' ? memoryRowKey.memory(level.id) : level.kind === 'topic' ? memoryRowKey.topic(level.key) : MANAGE_KEY) : null;
  useLayoutEffect(() => {
    if (levelKey) root.current?.closest('.terminal-settings-content')?.scrollTo?.({ top: 0 });
  }, [levelKey]);
  const focusRow = (key: string) => requestAnimationFrame(() => {
    const target = key === MANAGE_KEY ? root.current?.querySelector<HTMLButtonElement>('.settings-nav-row__button') : findRowButton(root.current, key);
    target?.scrollIntoView?.({ block: 'nearest' });
    target?.focus({ preventScroll: true });
  });
  const toManage = (focus?: string) => {
    setLevel({ kind: 'manage', back: true });
    if (focus) focusRow(focus);
  };
  const backFromMemory = (record: MemoryRecord, from: string | null) => {
    if (from && findTopic(shelves, from)) {
      setLevel({ kind: 'topic', key: from, back: true });
      focusRow(memoryRowKey.memory(record.id));
    } else {
      toManage(query.trim() ? memoryRowKey.memory(record.id) : memoryRowKey.topic(topicKey(record.scope, topicOf(record))));
    }
  };

  // On is 'auto'. Only an older backend still answers 'explicit', which is on too.
  const turn = async (on: boolean) => {
    const mode: MemoryMode = on ? 'auto' : 'off';
    if (modeSaving || mode === settings.mode) return;
    setModeSaving(true);
    setModeError(null);
    setPendingMode(mode);
    try {
      const saved = await saveMemorySettings(mode);
      writeResource(settingsKey, { available: true, mode: saved.mode });
    } catch (error) {
      setModeError(`Couldn’t turn memory ${on ? 'on' : 'off'}: ${errorText(error)}`);
    } finally {
      setPendingMode(null);
      setModeSaving(false);
    }
  };

  if (settings.status === 'loading') return <SettingsSkeleton rows={4} />;
  if (settings.status === 'unavailable') {
    return <SettingsSection title="Memory" intro="This Michi backend doesn’t support Memory yet. Its settings appear here once it does." />;
  }
  if (settings.status === 'error' || !settings.mode) {
    return (
      <SettingsSection title="Memory">
        <SettingsErrorRow message={`Couldn’t load Memory${settings.error ? `: ${settings.error}` : ''}.`} onRetry={read.refresh} />
      </SettingsSection>
    );
  }
  const on = settings.mode !== 'off';
  const levelPage = (body: React.ReactNode) => <div className="settings-history memory-settings" ref={root}>{body}</div>;

  // A memory or topic gone meanwhile (deleted or moved elsewhere) shows Your memories.
  if (level?.kind === 'memory') {
    const record = library.records.find((candidate) => candidate.id === level.id);
    const from = level.from ? findTopic(shelves, level.from) : null;
    if (record) {
      return levelPage(<MemoryDetailLevel key={record.id} record={record} library={library} context={context}
        backLabel={from ? topicTitle(from) : 'Your memories'}
        onBack={() => backFromMemory(record, level.from)}
        onDeleted={() => { if (from) setLevel({ kind: 'topic', key: from.key, back: true }); else toManage(); }} />);
    }
  }
  if (level?.kind === 'topic') {
    const topic = findTopic(shelves, level.key);
    if (topic) {
      return levelPage(<MemoryTopicLevel entrance={!level.back} key={topic.key} topic={topic} library={library} profile={profile} context={context} memoryOn={on}
        onBack={() => toManage(memoryRowKey.topic(topic.key))}
        onOpenMemory={(id) => setLevel({ kind: 'memory', id, from: topic.key })}
        onDeleted={() => toManage()} />);
    }
  }
  if (level) {
    return levelPage(<MemoryManageLevel onTurnOn={() => { void turn(true); }} modeSaving={modeSaving} modeError={modeError} library={library} profile={profile} context={context} memoryOn={on}
      entrance={level.kind === 'manage' && !level.back} query={query} onQuery={setQuery} filter={filter} onFilter={setFilter}
      onBack={() => { setLevel(null); setFilter(ALL_MEMORIES); setQuery(''); focusRow(MANAGE_KEY); }}
      onOpenTopic={(key) => setLevel({ kind: 'topic', key })}
      onOpenMemory={(id) => setLevel({ kind: 'memory', id, from: null })} />);
  }

  const topics = shelves.reduce((sum, shelf) => sum + shelf.topics.filter((topic) => topic.name).length, 0);
  const count = library.records.length;
  const openManage = () => setLevel({ kind: 'manage' });
  const memories = library.status === 'ready' && count > 0
    ? <SummaryGround joined label="Your memories" count={count} unit={`${count === 1 ? 'memory' : 'memories'}${topics ? ` · ${plural(topics, 'topic')}` : ''}`} onOpen={openManage}>
      <SummaryBar parts={topicParts(library.records)} />
    </SummaryGround>
    : <SettingsSection title="Your memories" className="settings-summary" joined>
      {library.status === 'loading' ? <SettingsSkeleton rows={1} /> : library.status === 'error'
        ? <SettingsErrorRow message={`Couldn’t load your memories: ${library.error}.`} onRetry={library.reload} />
        : <SettingsNavRow label="Your memories" value="Nothing yet." onOpen={openManage} />}
    </SettingsSection>;
  return (
    <div ref={root}>
      {memories}
      <SettingsSection title="Memory">
        <SettingsRow label="Use memory"
          tip="Turning it off keeps saved memories and chat history. To keep one chat out of memory, start a temporary chat from Home."
          control={<Switch on={on} busy={modeSaving} aria-label="Use memory" onChange={(next) => { void turn(next); }} />}>
          {modeSaving && <SettingsWait busy label="Saving…" />}
          <SettingsNote failed>{modeError && <p className="settings-row__note" role="alert">{modeError}</p>}</SettingsNote>
        </SettingsRow>
        <LearnFromConversations memoryOn={on} />
        <DeleteAllMemories onDeleted={() => {
          const empty = { records: [], truncated: false };
          writeResource(allMemoriesKey, empty);
          writeResource(companionMemoriesKey, empty);
          setResets((count) => count + 1);
        }} />
      </SettingsSection>
      <MemoryGuesses memoryOn={on} reloadKey={resets} onMemoriesChanged={() => { void library.reload(); }} />
    </div>
  );
}

/** Deletes every memory and the profile (POST /api/memories/reset), after the user confirms. */
function DeleteAllMemories({ onDeleted }: { onDeleted: () => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const run = async () => {
    if (busy) return;
    setNote(null);
    const confirmed = await confirmDialog({
      title: 'Delete all memories?',
      message: 'This deletes every saved memory, including the ones you added yourself, and About the user. Your conversations stay, but memory won’t bring them up again or learn from what they already say.\n\nThis can’t be undone.',
      confirmLabel: 'Delete all memories',
      danger: true,
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      const { removed } = await resetMemories();
      setNote({ tone: 'ok', text: removed === 1 ? 'Deleted 1 memory.' : `Deleted ${removed} memories.` });
      onDeleted();
    } catch (error) {
      setNote({ tone: 'error', text: `Couldn’t delete your memories: ${errorText(error, 'unknown error')}` });
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsRow label="Delete all memories"
      control={<Button busy={busy} busyLabel="Deleting…" size="sm" danger onClick={() => { void run(); }}>Delete all…</Button>}>
      <SettingsNote failed={note?.tone === 'error'}>{note && <p className="settings-row__note" role={note.tone === 'error' ? 'alert' : 'status'} data-tone={note.tone === 'ok' ? 'ok' : undefined}>{note.text}</p>}</SettingsNote>
    </SettingsRow>
  );
}

// ── Learn from conversations: automatic memory ─────────────────────────────

/**
 * What automatic memory is doing, under "Learn from conversations" while it
 * is on, and whether its switch can act. Backends without `state` fall back
 * to `paused`. Turning Michi off does not pause it: only this switch does.
 */
function learningView(status: MemoryExtractionStatus): { on: boolean; supported: boolean; line: string | null } {
  if (status.supported === false || status.state === 'unsupported') {
    return { on: false, supported: false, line: 'This backend can’t read conversations in the background.' };
  }
  const last = status.lastRunAt ? ` · last run ${updatedText(status.lastRunAt).replace('Updated ', '')}` : '';
  switch (status.state ?? (status.paused ? 'paused' : 'running')) {
    case 'paused': return { on: false, supported: true, line: null };
    case 'stopped': return { on: true, supported: true, line: 'Stopped after repeated failures' };
    case 'budget_exhausted': return { on: true, supported: true, line: 'Daily limit reached · resumes tomorrow' };
    case 'waiting': return { on: true, supported: true, line: `Waiting: new conversations are queued${last}` };
    case 'idle': return { on: true, supported: true, line: `Up to date${last}` };
    default: return { on: true, supported: true, line: `Running${last}` };
  }
}

/**
 * Learn from conversations (automatic memory, Q28): off until the user turns
 * it on here. On reads finished conversations in the background and saves
 * what they say about you; off pauses that, and agents still save what you
 * ask them to.
 */
function LearnFromConversations({ memoryOn }: { memoryOn: boolean }) {
  const { key, data, status: readStatus, error, refresh: load } = useMemoryLearningRead();
  const state = { value: data?.value, status: data && !data.value ? 'unavailable' : readStatus, error };
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // A stopped one starts again the same way: resume.
  const turn = async (on: boolean) => {
    setBusy(true);
    setActionError(null);
    try {
      const value = await setMemoryExtractionPaused(!on);
      if (value) writeResource(key, { value });
      else await load();
    } catch (error) {
      setActionError(`Couldn’t turn learning from conversations ${on ? 'on' : 'off'}: ${errorText(error, 'unknown error')}`);
    } finally {
      setBusy(false);
    }
  };

  const tip = 'In the background, agents read your finished conversations and save what they say about you. Off: they save only what you ask them to.';
  if (!memoryOn) return <SettingsRow label="Learn from conversations" disabled reason="Needs Use memory"
    control={<Switch on={state.value ? learningView(state.value).on : false} disabled aria-label="Learn from conversations" onChange={turn} />} />;
  if (state.status === 'unavailable') {
    return <SettingsRow label="Learn from conversations" tip={tip} description="This Michi backend can’t save memories in the background yet." />;
  }
  if (state.status !== 'ready' || !state.value) {
    return state.status === 'loading' ? <SettingsSkeleton rows={1} />
      : <SettingsErrorRow message={`Couldn’t read learning status${state.error ? `: ${state.error}` : ''}.`} onRetry={load} />;
  }
  const status = state.value;
  const view = learningView(status);
  // Stopped: one line says so, with the way on beside the switch and what went wrong under Details.
  const stopped = status.state === 'stopped';
  const why = [status.stateReason, status.lastError && `Last error: ${status.lastError}`].filter(Boolean).join('\n');
  return (
    <SettingsRow label="Learn from conversations" tip={tip} description={stopped ? <span className="memory-stopped">{view.line}</span> : view.line}
      control={view.supported && <>
        {stopped && <Button disabled={busy} onClick={() => { void turn(true); }}>Try again</Button>}
        <Switch on={view.on} busy={busy} aria-label="Learn from conversations" onChange={(next) => { void turn(next); }} />
      </>}>
      {stopped && why && <ErrorDetails className="memory-why" text={why} />}
      {view.on && !stopped && status.stateReason && <p className="settings-row__note">{status.stateReason}</p>}
      {view.on && !stopped && status.lastError && <p className="settings-row__note" role="alert">Last error: {status.lastError}</p>}
      {actionError && <p className="settings-row__note" role="alert">{actionError}</p>}
    </SettingsRow>
  );
}
