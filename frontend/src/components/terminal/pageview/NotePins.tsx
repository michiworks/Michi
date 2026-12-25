/**
 * Pinned notes drawn on a saved page's file (docs/features/unified-pages.md,
 * "Pinned notes"): a pin per open spot, counting its notes; the spot's thread
 * opened from its pin, where a note is answered, marked done, edited or
 * deleted; the field a new pin's first note is written in; and, over a
 * Markdown selection, the button that pins a note to it. A pin is dashed
 * where the file changed and its spot was found by a close match.
 *
 * On a page a Bot made (pageBot.ts) a pin is its face while it has the note,
 * and `1/3` once it changed the place: the thread is then the versions, laid
 * under the place so that what is tried is in sight.
 */
import { Fragment, useEffect, useRef, useState } from 'react';
import { BOT_HUES, noteAnchorKey, type NoteAnchor, type PageBlock } from 'michi-shared';
import type { PageApplyResult } from '../../../state/pages/usePage';
import { PopoverSurface } from '../../ui/Popover';
import { BottomSheet } from '../../ui/BottomSheet';
import { CloseIcon, PinIcon } from '../icons';
import { NoteField, NoteRuns } from './NoteItems';
import { BotHolds, heldState, heldWords, NoteStandingRow } from './BotNotes';
import { NOTE_FAILURE, noteActions, tellBot } from './PageNotes';
import { hasNote, type PageBot } from './pageBot';
import type { EditVersions } from './useEditPreview';
import { VersionMark, VersionPicker, versionWords } from './VersionPicker';
import { addNote, isAgentNote, noteText, spotLabel, type NoteSpot, type NoteWrite } from './noteModel';
import type { SpotPlace, SpotPlaces } from './useNoteSpots';

export interface PinDraft { anchor: NoteAnchor; at: { x: number; y: number } }

const NO_NOTES: readonly PageBlock[] = [];
const BUBBLE_WIDTH = 300;
const BUBBLE_HEIGHT = 260;

/** A bubble beside a point of the window, kept inside it. */
function bubbleAt(x: number, y: number): { left: number; top: number } {
  let left = x + 16;
  if (left + BUBBLE_WIDTH > window.innerWidth - 8) left = Math.max(8, x - 16 - BUBBLE_WIDTH);
  const top = Math.max(8, Math.min(y - 14, window.innerHeight - BUBBLE_HEIGHT - 8));
  return { left, top };
}

const VERSIONS_WIDTH = 340;

/** Under the changed place, else over it, so that what is tried stays in sight. */
function versionsAt({ box, x, y }: SpotPlace, body: DOMRect): { left: number; top?: number; bottom?: number } {
  const place = box ?? { left: x, right: x, top: y, bottom: y };
  const left = Math.max(8, Math.min(body.left + place.left, window.innerWidth - VERSIONS_WIDTH - 8));
  const below = window.innerHeight - (body.top + place.bottom) - 20, above = body.top + place.top - 20;
  if (below >= BUBBLE_HEIGHT || below >= above) return { left, top: Math.min(body.top + place.bottom + 12, window.innerHeight - BUBBLE_HEIGHT - 8) };
  return { left, bottom: Math.min(window.innerHeight - (body.top + place.top) + 12, window.innerHeight - BUBBLE_HEIGHT - 8) };
}

/** Closes on a press outside `inside` (and outside any pin), or on Esc. */
function useDismiss(open: boolean, inside: React.RefObject<HTMLElement | null>, close: (byKey: boolean) => void) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target && (inside.current?.contains(target) || (target instanceof Element && target.closest('.pv-pin, .ui-overlay-surface[role="tooltip"]')))) return;
      closeRef.current(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      closeRef.current(true);
    };
    document.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onPointer, true); window.removeEventListener('keydown', onKey); };
  }, [open, inside]);
}

export function NotePins({ spots, places, body, active, onActive, draft, onDraftDone, selection, onPinSelection, readOnly, conversationTitle, write, phone = false, bot = null, notes = NO_NOTES, versions, onAdded }: {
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
  /** The Bot that made the page, where notes are said to it. */
  bot?: PageBot | null;
  /** All the page's notes: a changed place names the comment it was changed for, which is done. */
  notes?: readonly PageBlock[];
  versions?: EditVersions;
  /** A note was saved here. */
  onAdded?: (text: string, anchor: NoteAnchor) => void;
}) {
  const threadRef = useRef<HTMLDivElement>(null);
  const draftRef = useRef<HTMLDivElement>(null);
  const pinsRef = useRef<HTMLDivElement>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const activeSpot = active ? spots.find((spot) => spot.key === active) ?? null : null;
  const activePlace = activeSpot ? places?.get(activeSpot.key) : undefined;
  /** The versions take focus as they open, so it goes back to their mark. */
  const closeThread = (refocus: boolean) => {
    if (refocus && activeSpot?.edits) [...pinsRef.current?.querySelectorAll<HTMLElement>('.pv-pin') ?? []].find((pin) => pin.dataset.spot === activeSpot.key)?.focus({ preventScroll: true });
    onActive(null);
  };
  // A phone's sheets close themselves, on Esc, Back and a tap on their scrim.
  useDismiss(!!activeSpot && !phone, threadRef, (byKey) => closeThread(byKey));
  useDismiss(!!draft && !phone, draftRef, () => onDraftDone(null));
  useEffect(() => { setFailure(null); }, [active, draft]);
  // A spot whose last note was marked done or deleted has no thread left. A spot just added may not be in the page yet.
  const hadSpotRef = useRef(false);
  useEffect(() => {
    if (active && !activeSpot && hadSpotRef.current) onActive(null);
    hadSpotRef.current = !!activeSpot;
  }, [active, activeSpot, onActive]);

  const box = body?.getBoundingClientRect();
  const actions = readOnly ? {} : { ...noteActions(write, setFailure), fixed: (note: PageBlock) => hasNote(bot, note.id) };
  const words = bot ? { placeholder: tellBot(bot), submitLabel: 'Send' } : null;
  const standing = bot ? (note: PageBlock) => <NoteStandingRow bot={bot} note={note} readOnly={readOnly} /> : undefined;
  // Trying a version may move the place it is tried on: its versions stay under the pointer.
  const versionsRef = useRef<{ key: string; at: ReturnType<typeof versionsAt> } | null>(null);
  if (!activeSpot?.edits) versionsRef.current = null;
  else if (versionsRef.current?.key !== activeSpot.key && box && activePlace && activePlace.fit !== 'lost') {
    versionsRef.current = { key: activeSpot.key, at: versionsAt(activePlace, box) };
  }
  const versionsOpenAt = versionsRef.current?.at;
  // A sheet drops away after it closes: it keeps showing what it showed.
  const lastSpotRef = useRef<NoteSpot | null>(null);
  if (activeSpot) lastSpotRef.current = activeSpot;
  const threadSpot = activeSpot ?? lastSpotRef.current;
  const lastDraftRef = useRef<PinDraft | null>(null);
  if (draft) lastDraftRef.current = draft;
  const draftShown = draft ?? lastDraftRef.current;

  const reply = (spot: NoteSpot) => !readOnly && (
    <div className="pv-bubble__add">
      <NoteField label="Reply" placeholder="Reply…" {...words} failure={failure}
        onSubmit={async (text) => {
          const result = await write(addNote(text, spot.anchor));
          setFailure(result === 'ok' ? null : NOTE_FAILURE[result]);
          if (result === 'ok') onAdded?.(text, spot.anchor);
          return result === 'ok';
        }} />
    </div>
  );

  const thread = (spot: NoteSpot, changed: boolean) => (
    <>
      <header className="pv-bubble__head">
        <PinIcon size="sm" />
        <span className="pv-bubble__where">{spotLabel(spot.anchor)}</span>
        <button type="button" className="t-icon-btn" aria-label="Close" onClick={() => onActive(null)}><CloseIcon size="sm" /></button>
      </header>
      {changed && <p className="pv-bubble__changed">The file changed here since these notes.</p>}
      <div className="pv-bubble__body term-scrollbar">
        <NoteRuns notes={spot.notes} conversationTitle={conversationTitle} actions={actions} extra={standing} />
      </div>
      {reply(spot)}
    </>
  );

  /** A changed place: the comment, its versions, what is still being worked on, and one more thing to say. */
  const changedPlace = (spot: NoteSpot, edits: NonNullable<NoteSpot['edits']>) => {
    const said = edits.map((edit) => { const note = notes.find((one) => one.id === edit.noteId); return note ? noteText(note) : ''; });
    return (
      <>
        {edits.map((edit, i) => (
          <Fragment key={edit.id}>
            {(i === 0 || said[i] !== said[i - 1]) && (
              <header className="pv-bubble__head">
                <span className="pv-bubble__where" title={said[i]}>{said[i] || spotLabel(spot.anchor)}</span>
                {i === 0 && <button type="button" className="t-icon-btn" aria-label="Close" onClick={() => closeThread(true)}><CloseIcon size="sm" /></button>}
              </header>
            )}
            {versions && <VersionPicker edit={edit} label={said[i] || spotLabel(spot.anchor)} versions={versions} autoFocus={!phone && i === edits.length - 1} />}
          </Fragment>
        ))}
        {spot.notes.length > 0 && <NoteRuns notes={spot.notes} conversationTitle={conversationTitle} actions={actions} extra={standing} />}
        {reply(spot)}
      </>
    );
  };

  const draftBody = (shown: PinDraft) => (
    <>
      <header className="pv-bubble__head">
        <PinIcon size="sm" />
        <span className="pv-bubble__where">{spotLabel(shown.anchor)}</span>
        <button type="button" className="t-icon-btn" aria-label="Cancel" onClick={() => onDraftDone(null)}><CloseIcon size="sm" /></button>
      </header>
      <div className="pv-bubble__add">
        <NoteField label="Note" placeholder="Add a note here…" {...words} autoFocus failure={failure} onCancel={() => onDraftDone(null)}
          onSubmit={async (text) => {
            const result = await write(addNote(text, shown.anchor));
            setFailure(result === 'ok' ? null : NOTE_FAILURE[result]);
            if (result === 'ok') {
              onAdded?.(text, shown.anchor);
              // Said to a Bot, it is off the person's hands: its pin says the rest.
              onDraftDone(bot ? null : noteAnchorKey(shown.anchor));
            }
            return result === 'ok';
          }} />
      </div>
    </>
  );

  return (
    <>
      <div className="pv-pins" ref={pinsRef}>
        {spots.map((spot) => {
          const place = places?.get(spot.key);
          if (!place || place.fit === 'lost' || !place.shown) return null;
          const count = spot.notes.length;
          const edit = spot.edits?.at(-1);
          const held = heldState(bot, spot.notes);
          const label = [
            ...(edit ? [`${versionWords(edit)} on ${spotLabel(spot.anchor)}`] : []),
            ...(count ? [`${count} ${count === 1 ? 'note' : 'notes'}${edit ? '' : ` on ${spotLabel(spot.anchor)}`}${place.fit === 'changed' ? ' (the file changed here)' : ''}`] : []),
            ...(bot && held ? [heldWords(bot, held)] : []),
          ].join(', ');
          // Wider than a count, and at a corner or in the margin, it would be cut off by the page's edge.
          const room = !box || !(edit || held) ? 0 : edit ? (count ? 48 : 26) : spot.anchor.kind === 'text' ? 32 : 60;
          const at = { left: room ? Math.min(place.x, box!.width - room) : place.x, top: edit ? Math.max(place.y, 16) : place.y };
          return (
            <button key={spot.key} type="button" className="pv-pin" data-kind={spot.anchor.kind} data-fit={place.fit}
              data-spot={spot.key} data-edit={edit ? '' : undefined} data-held={held ? '' : undefined} data-hue={bot && (edit || held) ? (bot.builtin ? 'ink' : bot.hue % BOT_HUES) : undefined}
              data-agent={(!edit && isAgentNote(spot.notes.at(-1) as PageBlock)) || undefined} aria-pressed={active === spot.key} aria-label={label} title={label}
              style={at} onClick={() => (active === spot.key ? closeThread(false) : onActive(spot.key))}>
              {edit && <span className="pv-pin__version"><VersionMark edit={edit} /></span>}
              {bot && held ? <span className="pv-pin__held"><BotHolds bot={bot} state={held} />{count > 1 && count}</span> : count > 0 && <span className="pv-pin__count">{count}</span>}
            </button>
          );
        })}
      </div>

      {phone ? (
        <>
          <BottomSheet open={!!activeSpot} onClose={() => onActive(null)} aria-label={threadSpot ? `${threadSpot.edits ? 'Versions of' : 'Notes on'} ${spotLabel(threadSpot.anchor)}` : 'Notes'}>
            {threadSpot && <div className="pv-bubble pv-sheet">{threadSpot.edits ? changedPlace(threadSpot, threadSpot.edits) : thread(threadSpot, activePlace?.fit === 'changed')}</div>}
          </BottomSheet>
          <BottomSheet open={!!draft} onClose={() => onDraftDone(null)} aria-label="Pin a note">
            {draftShown && <div className="pv-bubble pv-sheet">{draftBody(draftShown)}</div>}
          </BottomSheet>
        </>
      ) : (
        <>
          {activeSpot?.edits && versionsOpenAt && (
            <PopoverSurface ref={threadRef} {...versionsOpenAt} width={VERSIONS_WIDTH} maxHeight="min(420px, calc(100vh - 16px))" role="dialog"
              aria-label={`Versions of ${spotLabel(activeSpot.anchor)}`} escapeLayer="over" className="pv-bubble pv-bubble--versions">
              {changedPlace(activeSpot, activeSpot.edits)}
            </PopoverSurface>
          )}
          {activeSpot && !activeSpot.edits && activePlace && activePlace.fit !== 'lost' && box && (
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
