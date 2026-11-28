/**
 * Pinned notes drawn on a saved page's file (docs/features/unified-pages.md,
 * "Pinned notes"): a pin per open spot, counting its notes; the spot's thread
 * opened from its pin, where a note is answered, marked done, edited or
 * deleted; the field a new pin's first note is written in; and, over a
 * Markdown selection, the button that pins a note to it. A pin is dashed
 * where the file changed and its spot was found by a close match.
 */
import { useEffect, useRef, useState } from 'react';
import { noteAnchorKey, type NoteAnchor, type PageBlock } from 'michi-shared';
import type { PageApplyResult } from '../../../state/pages/usePage';
import { PopoverSurface } from '../../ui/Popover';
import { BottomSheet } from '../../ui/BottomSheet';
import { CloseIcon, PinIcon } from '../icons';
import { NoteField, NoteRuns } from './NoteItems';
import { NOTE_FAILURE, noteActions } from './PageNotes';
import { addNote, isAgentNote, spotLabel, type NoteSpot, type NoteWrite } from './noteModel';
import type { SpotPlaces } from './useNoteSpots';

export interface PinDraft { anchor: NoteAnchor; at: { x: number; y: number } }

const BUBBLE_WIDTH = 300;
const BUBBLE_HEIGHT = 260;

/** A bubble beside a point of the window, kept inside it. */
function bubbleAt(x: number, y: number): { left: number; top: number } {
  let left = x + 16;
  if (left + BUBBLE_WIDTH > window.innerWidth - 8) left = Math.max(8, x - 16 - BUBBLE_WIDTH);
  const top = Math.max(8, Math.min(y - 14, window.innerHeight - BUBBLE_HEIGHT - 8));
  return { left, top };
}

/** Closes on a press outside `inside` (and outside any pin), or on Esc. */
function useDismiss(open: boolean, inside: React.RefObject<HTMLElement | null>, close: () => void) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target && (inside.current?.contains(target) || (target instanceof Element && target.closest('.pv-pin, .ui-overlay-surface[role="tooltip"]')))) return;
      closeRef.current();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      closeRef.current();
    };
    document.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onPointer, true); window.removeEventListener('keydown', onKey); };
  }, [open, inside]);
}

export function NotePins({ spots, places, body, active, onActive, draft, onDraftDone, selection, onPinSelection, readOnly, conversationTitle, write, phone = false }: {
  spots: readonly NoteSpot[];
  places: SpotPlaces | null;
  body: HTMLElement | null;
  active: string | null;
  onActive: (key: string | null) => void;
  draft: PinDraft | null;
  onDraftDone: (key: string | null) => void;
  /** A Markdown selection that can take a note: where its button goes. */
  selection: { x: number; y: number } | null;
  onPinSelection: () => void;
  readOnly: boolean;
  conversationTitle: (nodeId: string) => string | undefined;
  write: (change: NoteWrite) => Promise<PageApplyResult>;
  /** A phone: the thread and a new pin's note rise in bottom sheets. */
  phone?: boolean;
}) {
  const threadRef = useRef<HTMLDivElement>(null);
  const draftRef = useRef<HTMLDivElement>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const activeSpot = active ? spots.find((spot) => spot.key === active) ?? null : null;
  const activePlace = activeSpot ? places?.get(activeSpot.key) : undefined;
  // A phone's sheets close themselves, on Esc, Back and a tap on their scrim.
  useDismiss(!!activeSpot && !phone, threadRef, () => onActive(null));
  useDismiss(!!draft && !phone, draftRef, () => onDraftDone(null));
  useEffect(() => { setFailure(null); }, [active, draft]);
  // A spot whose last note was marked done or deleted has no thread left. A spot just added may not be in the page yet.
  const hadSpotRef = useRef(false);
  useEffect(() => {
    if (active && !activeSpot && hadSpotRef.current) onActive(null);
    hadSpotRef.current = !!activeSpot;
  }, [active, activeSpot, onActive]);

  const box = body?.getBoundingClientRect();
  const actions = readOnly ? {} : noteActions(write, setFailure);
  // A sheet drops away after it closes: it keeps showing what it showed.
  const lastSpotRef = useRef<NoteSpot | null>(null);
  if (activeSpot) lastSpotRef.current = activeSpot;
  const threadSpot = activeSpot ?? lastSpotRef.current;
  const lastDraftRef = useRef<PinDraft | null>(null);
  if (draft) lastDraftRef.current = draft;
  const draftShown = draft ?? lastDraftRef.current;

  const thread = (spot: NoteSpot, changed: boolean) => (
    <>
      <header className="pv-bubble__head">
        <PinIcon size="sm" />
        <span className="pv-bubble__where">{spotLabel(spot.anchor)}</span>
        <button type="button" className="t-icon-btn" aria-label="Close" onClick={() => onActive(null)}><CloseIcon size="sm" /></button>
      </header>
      {changed && <p className="pv-bubble__changed">The file changed here since these notes.</p>}
      <div className="pv-bubble__body term-scrollbar">
        <NoteRuns notes={spot.notes} conversationTitle={conversationTitle} actions={actions} />
      </div>
      {!readOnly && (
        <div className="pv-bubble__add">
          <NoteField label="Reply" placeholder="Reply…" failure={failure}
            onSubmit={async (text) => {
              const result = await write(addNote(text, spot.anchor));
              setFailure(result === 'ok' ? null : NOTE_FAILURE[result]);
              return result === 'ok';
            }} />
        </div>
      )}
    </>
  );

  const draftBody = (shown: PinDraft) => (
    <>
      <header className="pv-bubble__head">
        <PinIcon size="sm" />
        <span className="pv-bubble__where">{spotLabel(shown.anchor)}</span>
        <button type="button" className="t-icon-btn" aria-label="Cancel" onClick={() => onDraftDone(null)}><CloseIcon size="sm" /></button>
      </header>
      <div className="pv-bubble__add">
        <NoteField label="Note" placeholder="Add a note here…" autoFocus failure={failure} onCancel={() => onDraftDone(null)}
          onSubmit={async (text) => {
            const result = await write(addNote(text, shown.anchor));
            setFailure(result === 'ok' ? null : NOTE_FAILURE[result]);
            if (result === 'ok') onDraftDone(noteAnchorKey(shown.anchor));
            return result === 'ok';
          }} />
      </div>
    </>
  );

  return (
    <>
      <div className="pv-pins">
        {spots.map((spot) => {
          const place = places?.get(spot.key);
          if (!place || place.fit === 'lost' || !place.shown) return null;
          const count = spot.notes.length;
          const label = `${count} ${count === 1 ? 'note' : 'notes'} on ${spotLabel(spot.anchor)}${place.fit === 'changed' ? ' (the file changed here)' : ''}`;
          return (
            <button key={spot.key} type="button" className="pv-pin" data-kind={spot.anchor.kind} data-fit={place.fit}
              data-agent={isAgentNote(spot.notes.at(-1) as PageBlock) || undefined} aria-pressed={active === spot.key} aria-label={label} title={label}
              style={{ left: place.x, top: place.y }} onClick={() => onActive(active === spot.key ? null : spot.key)}>
              {count}
            </button>
          );
        })}
      </div>

      {phone ? (
        <>
          <BottomSheet open={!!activeSpot} onClose={() => onActive(null)} aria-label={threadSpot ? `Notes on ${spotLabel(threadSpot.anchor)}` : 'Notes'}>
            {threadSpot && <div className="pv-bubble pv-sheet">{thread(threadSpot, activePlace?.fit === 'changed')}</div>}
          </BottomSheet>
          <BottomSheet open={!!draft} onClose={() => onDraftDone(null)} aria-label="Pin a note">
            {draftShown && <div className="pv-bubble pv-sheet">{draftBody(draftShown)}</div>}
          </BottomSheet>
        </>
      ) : (
        <>
          {activeSpot && activePlace && activePlace.fit !== 'lost' && box && (
            <PopoverSurface ref={threadRef} {...bubbleAt(box.left + activePlace.x, box.top + activePlace.y)} width={BUBBLE_WIDTH}
              maxHeight="min(420px, calc(100vh - 16px))" role="dialog" aria-label={`Notes on ${spotLabel(activeSpot.anchor)}`} escapeLayer="over" className="pv-bubble">
              {thread(activeSpot, activePlace.fit === 'changed')}
            </PopoverSurface>
          )}
          {draft && (
            <PopoverSurface ref={draftRef} {...bubbleAt(draft.at.x, draft.at.y)} width={BUBBLE_WIDTH} role="dialog"
              aria-label="Pin a note" escapeLayer="over" className="pv-bubble">
              {draftBody(draft)}
            </PopoverSurface>
          )}
        </>
      )}

      {selection && !draft && (
        <PopoverSurface left={Math.min(selection.x, window.innerWidth - 96)} top={Math.min(selection.y + 8, window.innerHeight - 40)}
          className="pv-selnote" role="toolbar" aria-label="Selection">
          <button type="button" className="pv-selnote__btn" onMouseDown={(event) => event.preventDefault()} onClick={onPinSelection}>
            <PinIcon size="sm" />Note
          </button>
        </PopoverSurface>
      )}
    </>
  );
}
