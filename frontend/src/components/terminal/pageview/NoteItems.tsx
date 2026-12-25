/**
 * The pieces a saved page's notes are drawn with, in the Notes list and in a
 * spot's thread (docs/features/unified-pages.md, "Pinned notes"): runs of
 * notes under their writer's name, each with Done, Edit and Delete on hover
 * or focus, and the field a note is written in.
 */
import { useEffect, useRef, useState } from 'react';
import type { PageBlock } from 'michi-shared';
import MarkdownContent from '../../MarkdownContent';
import { TERM_PROSE_CLASS, UNTRUSTED_MARKDOWN } from '../../markdownProse';
import { relativeTime } from '../../../lib/relativeTime';
import { isImeComposing } from '../../../lib/ime';
import { HoverTip } from '../../ui/Popover';
import { ArrowUpIcon, CheckIcon, EditIcon, TrashIcon, UndoIcon } from '../icons';
import { isAgentNote, isMarkdownNote, noteRuns, noteText, noteTime } from './noteModel';

export interface NoteActions {
  /** Absent where the page cannot be written. */
  onDone?: (note: PageBlock, done: boolean) => void;
  onEdit?: (note: PageBlock, text: string) => Promise<boolean>;
  /** A note whose words were already read keeps them. */
  fixed?: (note: PageBlock) => boolean;
  onDelete?: (note: PageBlock) => void;
}

/** Notes, newest first, in runs under one name; `extra` adds to a note's row (where it is pinned). */
export function NoteRuns({ notes, conversationTitle, actions, done = false, extra }: {
  notes: readonly PageBlock[];
  conversationTitle: (nodeId: string) => string | undefined;
  actions: NoteActions;
  done?: boolean;
  extra?: (note: PageBlock) => React.ReactNode;
}) {
  return (
    <>
      {noteRuns(notes).map((run) => {
        const at = noteTime(run.notes[0]!);
        const name = run.nodeId === undefined ? 'You' : (conversationTitle(run.nodeId)?.trim() || 'A conversation');
        return (
          <section key={run.notes[0]!.id} className="pv-run" data-done={done || undefined}>
            <div className="pv-run__meta">
              <span className="pv-run__avatar" data-agent={run.agent || undefined} aria-hidden="true">{run.agent ? '✦' : 'Y'}</span>
              <span className="pv-run__name">{name}</span>
              {at !== undefined && <time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()}>{relativeTime(at)}</time>}
            </div>
            {run.notes.map((note) => <NoteRow key={note.id} note={note} actions={actions} done={done} extra={extra?.(note)} />)}
          </section>
        );
      })}
    </>
  );
}

function NoteRow({ note, actions, done, extra }: { note: PageBlock; actions: NoteActions; done: boolean; extra: React.ReactNode }) {
  const [editing, setEditing] = useState(false);
  const markdown = isMarkdownNote(note);
  const canEdit = !!actions.onEdit && markdown && !isAgentNote(note) && !done && !actions.fixed?.(note);
  if (editing && actions.onEdit) {
    return (
      <div className="pv-note" data-note-id={note.id} data-editing="">
        <NoteField label="Edit note" initial={noteText(note)} submitLabel="Save" autoFocus
          onSubmit={async (text) => { const saved = await actions.onEdit!(note, text); if (saved) setEditing(false); return saved; }}
          onCancel={() => setEditing(false)} />
      </div>
    );
  }
  return (
    <div className="pv-note" data-note-id={note.id}>
      <MarkdownContent text={noteText(note)} className={`${TERM_PROSE_CLASS} pv-note__text`} features={UNTRUSTED_MARKDOWN} />
      {extra}
      <span className="pv-note__actions">
        {actions.onDone && markdown && (
          <HoverTip label={done ? 'Open again' : 'Done'}>
            <button type="button" className="t-icon-btn" aria-label={done ? 'Open again' : 'Mark done'} onClick={() => actions.onDone!(note, !done)}>
              {done ? <UndoIcon size="sm" /> : <CheckIcon size="sm" />}
            </button>
          </HoverTip>
        )}
        {canEdit && (
          <HoverTip label="Edit">
            <button type="button" className="t-icon-btn" aria-label="Edit note" onClick={() => setEditing(true)}><EditIcon size="sm" /></button>
          </HoverTip>
        )}
        {actions.onDelete && (
          <HoverTip label="Delete">
            <button type="button" className="t-icon-btn" aria-label="Delete note" onClick={() => actions.onDelete!(note)}><TrashIcon size="sm" /></button>
          </HoverTip>
        )}
      </span>
    </div>
  );
}

/**
 * The field a note is written in: Enter saves, Shift+Enter starts a line, Esc
 * cancels where `onCancel` is given. The text stays while it saves and when
 * saving fails; `onSubmit` says whether it was saved.
 */
export function NoteField({ label, placeholder, initial = '', submitLabel = 'Add note', autoFocus = false, failure, onSubmit, onCancel }: {
  label: string;
  placeholder?: string;
  initial?: string;
  submitLabel?: string;
  autoFocus?: boolean;
  failure?: string | null;
  onSubmit: (text: string) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const savingRef = useRef(false);
  useEffect(() => {
    const element = field.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 140)}px`;
  }, [text]);
  useEffect(() => {
    if (autoFocus) field.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  const submit = async () => {
    const value = text.trim();
    if (!value || savingRef.current) return;
    savingRef.current = true;
    setBusy(true);
    const saved = await onSubmit(value).catch(() => false);
    savingRef.current = false;
    setBusy(false);
    if (saved && !initial) setText('');
  };

  return (
    <form className="pv-field" aria-busy={busy || undefined} data-has={text.trim() ? '' : undefined}
      onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <textarea ref={field} className="pv-field__input" rows={1} value={text} readOnly={busy} aria-label={label}
        placeholder={placeholder} aria-invalid={failure ? true : undefined}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (isImeComposing(event)) return;
          if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void submit(); }
          if (event.key === 'Escape' && onCancel) { event.preventDefault(); event.stopPropagation(); onCancel(); }
        }} />
      <HoverTip label={submitLabel} kbd="↵">
        <button type="submit" className="pv-field__send" aria-label={submitLabel} disabled={!text.trim() || busy}>
          {initial ? <CheckIcon size="sm" /> : <ArrowUpIcon size="sm" />}
        </button>
      </HoverTip>
      {failure && <p className="pv-field__failure" role="alert">{failure}</p>}
    </form>
  );
}
