import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { COMPANION_LIMITS } from 'michi-shared';
import { isImeComposing } from '../../../lib/ime';
import { notesDayLabel, notesGroups, notesLines, withLineBody, withoutLines, type NotesGroup, type NotesLine } from '../../../state/companion/notesLines';
import { Button } from '../../ui/controls';
import { InfoTip } from '../../ui/InfoTip';
import { ModalShell } from '../../ui/ModalShell';
import { CheckIcon, CloseIcon, NoteIcon, TrashIcon } from '../icons';
import { Segmented } from '../../ui/Segmented';
import { useSettingsBack, useSettingsHeaderAction, useSettingsPageTitle } from '../pages/settings/settingsPhone';
import { useEditedText } from './useEditedText';
// Its heading and status line are the settings page's (terminal-settings-heading, settings-section__status).
import '../pages/Settings.css';
import './workingNotes.css';

type View = 'list' | 'text';

export interface WorkingNotesProps {
  notes: string;
  /** A check-in wrote them last: the user's conversation reads them once they keep or edit them. */
  byCheckin: boolean;
  /** The agent's name. */
  name: string;
  /** Saves the whole text and resolves to it as stored; rejects when it was not saved. */
  onSave(text: string): Promise<string>;
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Couldn’t save the notes';
}

/** Newest day full accent, older days fading toward the line colour. */
function dayMix(groups: readonly NotesGroup[], group: NotesGroup): string {
  const days = groups.filter((each) => each.kind === 'day');
  const at = days.indexOf(group);
  return `${days.length < 2 ? 100 : Math.round(100 - (65 * at) / (days.length - 1))}%`;
}

function segmentStyle(groups: readonly NotesGroup[], group: NotesGroup, width: string): React.CSSProperties {
  return { width, '--notes-mix': dayMix(groups, group) } as React.CSSProperties;
}

/** How much of the notes' room each day takes, with a mark where Michi starts condensing them. */
export function WorkingNotesMeter({ notes }: { notes: string }) {
  const groups = useMemo(() => notesGroups(notesLines(notes), new Date()), [notes]);
  if (!notes.length) return null;
  const max = COMPANION_LIMITS.maxNotesChars;
  const soft = COMPANION_LIMITS.notesSoftChars;
  const level = notes.length > max * 0.95 ? 'full' : notes.length > soft ? 'long' : undefined;
  return (
    <div className="notes-meter" data-level={level}>
      <div className="notes-meter__bar" aria-hidden="true">
        {groups.map((group) => (
          <span key={group.key} className="notes-meter__seg" data-kind={group.kind} style={segmentStyle(groups, group, `${(100 * group.chars) / max}%`)} />
        ))}
        <i className="notes-meter__soft" style={{ left: `${(100 * soft) / max}%` }} />
      </div>
      <span className="notes-meter__count">{notes.length} / {max}</span>
    </div>
  );
}

/** One entry: its time, what it says (click to edit in place), and × to delete it. */
function NoteEntry({ line, onEdit, onDelete }: { line: NotesLine; onEdit(body: string): void; onDelete(): void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(line.body);
  const area = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  useLayoutEffect(() => {
    const field = area.current;
    if (!editing || !field) return;
    field.style.height = `${field.scrollHeight}px`;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, [editing]);
  const open = () => { done.current = false; setText(line.body); setEditing(true); };
  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    setEditing(false);
    if (commit && text.trim() !== line.body) onEdit(text);
  };
  return (
    <li className="notes-entry">
      <span className="notes-entry__time">{line.time ?? ''}</span>
      {editing
        ? <textarea ref={area} className="ui-input notes-entry__field" value={text} aria-label="Edit note"
            onChange={(event) => { setText(event.target.value); event.target.style.height = 'auto'; event.target.style.height = `${event.target.scrollHeight}px`; }}
            onBlur={() => finish(true)}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return;
              if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); finish(true); }
              if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); }
            }} />
        : <button type="button" className="notes-entry__text" onClick={open}><span className="notes-entry__clamp">{line.body}</span></button>}
      <button type="button" className="t-icon-btn t-rest-ink notes-entry__delete" aria-label="Delete note" onClick={onDelete}>
        <CloseIcon size="sm" />
      </button>
    </li>
  );
}

/**
 * Michi's working notes, whole: a list of their entries by day (each deleted
 * or edited on its own, and saved at once with an Undo), or the text itself
 * (Save or Discard; leaving the text view or the editor saves what was typed).
 * Edits in the list land on the notes as they are now, so a check-in that
 * saved meanwhile keeps its lines.
 */
function NotesEditor({ notes, byCheckin, name, onSave, layout }: WorkingNotesProps & { layout: 'phone' | 'window' }) {
  const [view, setView] = useState<View>('list');
  const [busy, setBusy] = useState(false);
  const draft = useEditedText(notes);
  const now = new Date();
  const groups = useMemo(() => notesGroups(notesLines(notes), new Date()), [notes]);
  const list = useRef<HTMLDivElement>(null);

  const save = async (text: string): Promise<string | null> => {
    try {
      return await onSave(text);
    } catch (cause) {
      toast.error(errorText(cause));
      return null;
    }
  };
  /** A list edit: saved at once; a delete offers Undo, which puts the text back as it was. */
  const apply = async (next: string | null, undo?: string) => {
    if (next === null || next === notes) return;
    const before = notes;
    const stored = await save(next);
    if (stored !== null && undo) toast(undo, { action: { label: 'Undo', onClick: () => { void save(before); } } });
  };
  const saveText = async (): Promise<boolean> => {
    const shown = draft.text;
    setBusy(true);
    try {
      const stored = await save(shown);
      if (stored !== null) draft.saved(shown, stored);
      return stored !== null;
    } finally {
      setBusy(false);
    }
  };
  const textEdited = draft.edited && draft.text !== notes;

  // Closing the editor keeps what was typed, as a Settings field does on blur.
  const pending = useRef<{ text: string | null; save: (text: string) => Promise<string | null> }>({ text: null, save });
  pending.current = { text: textEdited ? draft.text : null, save };
  useEffect(() => () => { if (pending.current.text !== null) void pending.current.save(pending.current.text); }, []);

  const switchView = (next: View) => {
    if (next === view) return;
    if (next === 'list' && textEdited) {
      void saveText().then((saved) => { if (saved) setView('list'); });
      return;
    }
    setView(next);
  };
  useSettingsHeaderAction(layout === 'phone' && view === 'text' && textEdited ? 'Save' : null, () => { void saveText(); });

  const jump = (key: string) => {
    list.current?.querySelector(`[data-group="${key}"]`)?.scrollIntoView({ block: 'start' });
  };
  const empty = notes.trim() === '';

  return (
    <div className="notes-editor" data-layout={layout} data-view={view}
      onKeyDown={(event) => {
        if (view === 'text' && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
          event.preventDefault();
          if (textEdited && !busy) void saveText();
        }
      }}>
      <div className="notes-editor__tools">
        <Segmented<View> label="View" value={view} onChange={switchView} opts={[{ value: 'list', label: 'List' }, { value: 'text', label: 'Text' }]} />
        {byCheckin && !draft.edited && (
          <span className="notes-editor__who">
            {`${name} wrote`}
            <InfoTip text={`Your conversation with ${name} reads them once you keep or edit them.`} />
            <Button size="sm" onClick={() => { void save(notes); }}><CheckIcon size="sm" />Keep</Button>
          </span>
        )}
      </div>
      <WorkingNotesMeter notes={view === 'text' ? draft.text : notes} />

      {view === 'list' ? (
        <div className="notes-editor__body">
          {layout === 'window' && !empty && (
            <nav className="notes-editor__rail" aria-label="Days">
              {groups.map((group) => {
                const most = Math.max(...groups.map((each) => each.chars));
                return (
                  <button key={group.key} type="button" className="notes-editor__day" onClick={() => jump(group.key)}>
                    <span className="notes-editor__day-label">{notesDayLabel(group, now)}</span>
                    <span className="notes-editor__day-bar" aria-hidden="true">
                      <i data-kind={group.kind} style={segmentStyle(groups, group, `${(100 * group.chars) / most}%`)} />
                    </span>
                  </button>
                );
              })}
            </nav>
          )}
          <div className="notes-editor__list term-scrollbar" ref={list}>
            {empty ? (
              <div className="notes-editor__empty">
                <NoteIcon size={30} aria-hidden="true" />
                <p>No notes yet.</p>
                <Button size="sm" onClick={() => setView('text')}>Write notes</Button>
              </div>
            ) : groups.map((group) => {
              const label = notesDayLabel(group, now);
              return (
                <section key={group.key} className="notes-editor__group" data-group={group.key} aria-label={label}>
                  <div className="notes-editor__group-head">
                    <span className="notes-editor__dot" data-kind={group.kind} style={segmentStyle(groups, group, '8px')} aria-hidden="true" />
                    <h3>{label}</h3>
                    <span className="notes-editor__chars">{group.chars}</span>
                    <button type="button" className="t-icon-btn t-rest-ink" aria-label={`Delete ${label}`}
                      onClick={() => { void apply(withoutLines(notes, group.lines), `Deleted ${label}`); }}>
                      <TrashIcon size="sm" />
                    </button>
                  </div>
                  <ul>
                    {group.lines.map((line) => (
                      <NoteEntry key={`${line.start}:${line.raw}`} line={line}
                        onEdit={(body) => { void apply(withLineBody(notes, line, body)); }}
                        onDelete={() => { void apply(withoutLines(notes, [line]), 'Deleted a note'); }} />
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="notes-editor__text">
          <textarea className="ui-input notes-editor__field term-scrollbar" value={draft.text} maxLength={COMPANION_LIMITS.maxNotesChars}
            aria-label="Working notes" placeholder="No notes yet." onChange={(event) => draft.change(event.target.value)} />
          {draft.changedElsewhere && (
            <p className="settings-section__status" role="status">
              {`${name} updated these notes while you were editing. Save replaces them with your text; Discard loads the new version.`}
            </p>
          )}
        </div>
      )}

      <div className="notes-editor__foot">
        {!empty && <Button size="sm" variant="ghost" danger disabled={busy} onClick={() => { draft.discard(); void apply('', 'Cleared the notes'); }}>Clear all</Button>}
        <span className="notes-editor__grow" />
        {view === 'text' && draft.edited && <Button size="sm" variant="ghost" disabled={busy} onClick={draft.discard}>Discard</Button>}
        {view === 'text' && layout === 'window' && (
          <Button size="sm" variant="primary" disabled={busy || !textEdited} onClick={() => { void saveText(); }}>Save</Button>
        )}
      </div>
    </div>
  );
}

/** Desktop: the notes in a large window over Settings, the days down its side. */
export function WorkingNotesDialog({ open, onClose, ...props }: WorkingNotesProps & { open: boolean; onClose(): void }) {
  return (
    <ModalShell open={open} onClose={onClose} title="Working notes" width={960} maxHeight="min(86vh, 860px)">
      {open && <NotesEditor {...props} layout="window" />}
    </ModalShell>
  );
}

/** Phone: the notes as a level of Settings › <name>, the whole screen; the header's Back closes it. */
export function WorkingNotesLevel({ onClose, ...props }: WorkingNotesProps & { onClose(): void }) {
  useSettingsBack(onClose);
  useSettingsPageTitle(true);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  return (
    <div className="notes-level" onKeyDown={(event) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.stopPropagation(); onClose(); } }}>
      <h1 ref={heading} tabIndex={-1} className="terminal-settings-heading">Working notes</h1>
      <NotesEditor {...props} layout="phone" />
    </div>
  );
}
