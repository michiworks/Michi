/**
 * A saved page's notes as a list (docs/features/unified-pages.md, "Pinned
 * notes"), opened from the viewer's Notes button over the file, which it never
 * pushes aside. Newest first with the field on top; the three latest open
 * notes show and the rest fold into Earlier; notes whose spot the file no
 * longer has, and done notes, fold into their own rows. A pinned note names
 * its spot, and the name takes you there. Notes belong to the page; the file
 * itself never changes.
 */
import { useMemo, useState } from 'react';
import { noteAnchorKey, type PageBlock } from 'michi-shared';
import type { PageApplyResult } from '../../../state/pages/usePage';
import { CloseIcon, ChevronRightIcon, NoteIcon, PinIcon } from '../icons';
import { HoverTip } from '../../ui/Popover';
import { NoteField, NoteRuns, type NoteActions } from './NoteItems';
import { addNote, editNote, isDone, markDone, noteAnchor, removeNote, spotLabel, type NoteWrite } from './noteModel';
import type { SpotPlaces } from './useNoteSpots';

/** Open notes shown before the rest fold into Earlier. */
const LATEST = 3;

export const NOTE_FAILURE: Record<Exclude<PageApplyResult, 'ok'>, string> = {
  stale: 'The page kept changing while your note was saved. Your text is kept.',
  gone: 'This page or note is no longer available.',
  failed: 'Couldn’t save the note. Your text is kept.',
};

/** Done, Edit and Delete for notes, through `write`; `onFailure` hears how a refused change ended. */
export function noteActions(write: (change: NoteWrite) => Promise<PageApplyResult>, onFailure: (message: string | null) => void): Required<NoteActions> {
  const run = async (change: NoteWrite) => {
    const result = await write(change);
    onFailure(result === 'ok' ? null : NOTE_FAILURE[result]);
    return result === 'ok';
  };
  return {
    onDone: (note, done) => { void run(markDone(note.id, done)); },
    onEdit: (note, text) => run(editNote(note.id, text)),
    onDelete: (note) => { void run(removeNote(note.id)); },
  };
}

export function PageNotes({ id, notes, readOnly, pinnable, places, conversationTitle, write, onReveal, onRepin, onClose, sheet = false }: {
  /** The list's id, which the viewer's Notes button controls. */
  id: string;
  notes: readonly PageBlock[];
  readOnly: boolean;
  /** Whether this file takes pins here (its kind, and the backend). */
  pinnable: boolean;
  places: SpotPlaces | null;
  conversationTitle: (nodeId: string) => string | undefined;
  write: (change: NoteWrite) => Promise<PageApplyResult>;
  onReveal: (key: string) => void;
  /** Pins the notes of a spot the file lost to a new one; absent where notes cannot be pinned. */
  onRepin?: (key: string) => void;
  onClose: () => void;
  /** Inside a phone's bottom sheet, which is the dialog itself. */
  sheet?: boolean;
}) {
  const [earlier, setEarlier] = useState(false);
  const [showLost, setShowLost] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const actions = useMemo(() => (readOnly ? {} : noteActions(write, setFailure)), [readOnly, write]);

  const newest = useMemo(() => [...notes].reverse(), [notes]);
  const lostKey = (note: PageBlock) => {
    const anchor = noteAnchor(note);
    return anchor && places?.get(noteAnchorKey(anchor))?.fit === 'lost' ? noteAnchorKey(anchor) : null;
  };
  const open = newest.filter((note) => !isDone(note) && !lostKey(note));
  const lost = newest.filter((note) => !isDone(note) && lostKey(note));
  const done = newest.filter(isDone);
  const shown = earlier ? open : open.slice(0, LATEST);

  const where = (note: PageBlock) => {
    const anchor = noteAnchor(note);
    if (!anchor) return null;
    const key = noteAnchorKey(anchor);
    const lost = lostKey(note);
    if (lost && onRepin && !readOnly) {
      return (
        <span className="pv-where__row">
          <span className="pv-where" data-lost="">{spotLabel(anchor)}</span>
          <button type="button" className="pv-repin" onClick={() => onRepin(lost)}><PinIcon size="sm" />Pin again</button>
        </span>
      );
    }
    if (lost || isDone(note)) return <span className="pv-where" data-lost={lost ? '' : undefined}>{spotLabel(anchor)}</span>;
    return <button type="button" className="pv-where" onClick={() => onReveal(key)}>{spotLabel(anchor)}</button>;
  };

  return (
    <div id={id} className="pv-list" data-sheet={sheet || undefined} {...(sheet ? {} : { role: 'dialog', 'aria-label': 'Notes' })}>
      <header className="pv-list__head">
        <h2 className="pv-list__title">Notes</h2>
        <span className="pv-count" data-zero={open.length + lost.length === 0 || undefined}>{open.length + lost.length}</span>
        <HoverTip label="Close notes">
          <button type="button" className="t-icon-btn pv-list__close" aria-label="Close notes" onClick={onClose}><CloseIcon size="sm" /></button>
        </HoverTip>
      </header>
      {!readOnly && (
        <div className="pv-list__add">
          <NoteField label="Add a note" placeholder="Add a note to the page…" failure={failure}
            onSubmit={async (text) => {
              const result = await write(addNote(text));
              setFailure(result === 'ok' ? null : NOTE_FAILURE[result]);
              if (result === 'ok') setEarlier(false);
              return result === 'ok';
            }} />
        </div>
      )}
      <div className="pv-list__body term-scrollbar">
        {notes.length === 0 ? (
          <div className="pv-list__empty">
            <NoteIcon size={26} />
            <p>{readOnly ? 'This page has no notes.' : pinnable ? 'Pin a note on the file, or add one to the page. The file itself is not changed.' : 'Notes you add stay on this page. The file itself is not changed.'}</p>
          </div>
        ) : (
          <>
            {open.length === 0 && <p className="pv-list__none">Nothing open.</p>}
            <NoteRuns notes={shown} conversationTitle={conversationTitle} actions={actions} extra={where} />
            {open.length > LATEST && (
              <Fold open={earlier} onToggle={() => setEarlier((on) => !on)} label={earlier ? 'Show fewer' : `Earlier · ${open.length - LATEST}`} />
            )}
            {lost.length > 0 && (
              <>
                <Fold open={showLost} onToggle={() => setShowLost((on) => !on)} label={`Spot not found · ${lost.length}`}
                  title="The file changed, and these notes’ spots are no longer in it." />
                {showLost && <NoteRuns notes={lost} conversationTitle={conversationTitle} actions={actions} extra={where} />}
              </>
            )}
            {done.length > 0 && (
              <>
                <Fold open={showDone} onToggle={() => setShowDone((on) => !on)} label={`Done · ${done.length}`} />
                {showDone && <NoteRuns notes={done} conversationTitle={conversationTitle} actions={actions} extra={where} done />}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Fold({ open, onToggle, label, title }: { open: boolean; onToggle: () => void; label: string; title?: string }) {
  return (
    <button type="button" className="pv-fold" aria-expanded={open} title={title} onClick={onToggle}>
      <ChevronRightIcon size="sm" />{label}
    </button>
  );
}
