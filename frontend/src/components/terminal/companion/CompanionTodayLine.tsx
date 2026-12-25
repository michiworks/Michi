import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { CompanionItemDto } from 'michi-shared';
import { ArrowLeftIcon, ArrowRightIcon, CheckIcon } from '../icons';
import { Button } from '../../ui/controls';
import { TopbarIconButton } from '../TopbarIconButton';
import { useMinuteClock } from '../content/home/useMinuteClock';
import { useChatPanes, useOptionalStructuralSelector } from '../../../state/chatStore';
import type { ChatNodeState } from '../../../state/chatTypes';
import { actOnCompanionItem, companionIsOff, useCompanion } from '../../../state/companion/companionStore';
import { companionTodayWaitingRows } from '../../../state/companion/companionToday';
import {
  companionTodayItemAnswer,
  companionTodayLinePlace,
  companionTodaySteps,
  leaveCompanionTodayItem,
  setCompanionTodayLineNote,
  useCompanionTodayLine,
  type CompanionTodayLineOpen,
} from '../../../state/companion/companionTodayLine';
import { restoreCompanionRow } from './CompanionItemRow';
import { useItemsStillWaiting } from './CompanionToday';
import { useOpenCompanionItem } from './useOpenCompanionItem';
import './companionTodayLine.css';

const NO_ITEMS: readonly CompanionItemDto[] = [];

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'unknown error';
}

/**
 * The line over an item opened from Today's Needs you (owner 2026-12-23: one
 * at a time, with no page of its own). It says where the item stands
 * ("2 of 4", Today's own count and order), steps to the one before or after
 * through the path a row's click takes, and has Reviewed: the row's Done, then
 * the next item, leaving "Reviewed <title> · Undo". An approval or a question
 * answered in the item's conversation moves on the same way and leaves
 * "Answered <title>", which nothing takes back. After the last item only that
 * note is left. Closing the item's conversation, or opening another in its
 * place, removes the line; a reload does too (nothing here is stored).
 *
 * `narrow` is the open path's own argument (the phone layout, where the
 * panel lies over the page); the line itself is the same on both.
 */
export function CompanionTodayLine({ narrow }: { narrow: boolean }) {
  const companion = useCompanion();
  const { snapshot } = companion;
  const { open, note } = useCompanionTodayLine();
  const openItem = useOpenCompanionItem(narrow);
  const clock = useMinuteClock(true);
  // As Today lists them: without the waits this window saw answered, in its order.
  const waiting = useItemsStillWaiting(snapshot?.items ?? NO_ITEMS);
  const name = snapshot?.settings.displayName ?? '';
  const steps = useMemo(() => companionTodaySteps(companionTodayWaitingRows(waiting, name, clock)), [waiting, name, clock]);
  const place = companionTodayLinePlace(steps, open?.item.id);
  const counted = place !== null;
  const index = place?.index ?? -1;
  const title = place ? steps[place.index].title : null;

  // Its own Reviewed or Undo is on its way: the item is off the list or not back yet, and the line stays.
  const acting = useRef(false);
  const [busy, setBusy] = useState(false);

  // Where the open item stood and what its row called it, for the moment it leaves the list.
  const known = useRef<{ id: string; index: number; title: string } | null>(null);
  useEffect(() => {
    if (open && title !== null) known.current = { id: open.item.id, index, title };
  }, [open, index, title]);

  // The open item's approval or question, answered in its conversation (read from the nodes, as Today does).
  const selectAnswer = useCallback((nodes: Record<string, ChatNodeState>) => companionTodayItemAnswer(open?.item, nodes), [open]);
  const answer = useOptionalStructuralSelector(selectAnswer);

  useEffect(() => {
    if (!open || counted || acting.current) return;
    // The last one, reviewed or answered: its note stays where it is.
    if (note?.id === open.item.id) return;
    const was = known.current?.id === open.item.id ? known.current : null;
    if (answer === 'answered' && was) {
      setCompanionTodayLineNote({ word: 'Answered', id: open.item.id, title: was.title });
      // What followed it now stands where it stood.
      const next = steps[was.index];
      if (next) openItem(next.item);
      return;
    }
    // Not one of Needs you's (a row from another group), or gone from it some other way.
    leaveCompanionTodayItem();
  }, [open, counted, note, answer, steps, openItem]);

  // Leaving the item: its conversation's pane closed, or another conversation took its place.
  const { openPanes, paneItems = {} } = useChatPanes();
  const conversations = useMemo(() => openPanes.filter((id) => paneItems[id]?.kind !== 'browser'), [openPanes, paneItems]);
  const arrived = useRef<CompanionTodayLineOpen | null>(null);
  useEffect(() => {
    if (!open?.nodeId) { arrived.current = null; return; }
    const here = conversations.includes(open.nodeId);
    // Its conversation can take a moment to open (another workspace, a chat this window has not loaded).
    if (arrived.current !== open) { arrived.current = here ? open : null; return; }
    if (!here) leaveCompanionTodayItem();
  }, [open, conversations]);

  const act = async (run: () => Promise<void>, subject: string) => {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    try {
      await run();
    } catch (error) {
      toast.error(`Couldn’t update “${subject}”: ${errorText(error)}`);
    } finally {
      acting.current = false;
      setBusy(false);
    }
  };
  const review = () => {
    if (!open || !place || title === null) return;
    const { item } = steps[place.index];
    const next = place.next;
    void act(async () => {
      // A row's Done (CompanionItemRow useEntryActions): the same action, once.
      await actOnCompanionItem(item.id, { action: 'dismiss', version: item.version });
      setCompanionTodayLineNote({ word: 'Reviewed', id: item.id, version: item.version, title });
      if (next) openItem(next.item);
    }, title);
  };
  const undo = () => {
    if (!note || note.word !== 'Reviewed') return;
    void act(async () => {
      await restoreCompanionRow(note.id, note.version);
      setCompanionTodayLineNote(null);
    }, note.title);
  };

  // Keep tracking a pane closed while Michi is off, so resuming cannot bring its old line back.
  if (companionIsOff(companion) || (!note && !place)) return null;
  return (
    <div className="companion-today-line" role="group" aria-label="Needs you, one at a time" data-companion-today-line="">
      {place && (
        <>
          <TopbarIconButton className="companion-today-line__step" label="Previous" tooltip="Previous" disabled={!place.previous}
            onClick={() => { if (place.previous) openItem(place.previous.item); }}>
            <ArrowLeftIcon aria-hidden="true" />
          </TopbarIconButton>
          <span className="companion-today-line__count">{place.index + 1} of {place.count}</span>
          <TopbarIconButton className="companion-today-line__step" label="Next" tooltip="Next" disabled={!place.next}
            onClick={() => { if (place.next) openItem(place.next.item); }}>
            <ArrowRightIcon aria-hidden="true" />
          </TopbarIconButton>
          <Button size="sm" className="companion-today-line__reviewed" busy={busy} onClick={review}>Reviewed</Button>
        </>
      )}
      {note && (
        <span className="companion-today-line__note">
          <CheckIcon aria-hidden="true" />
          <span className="companion-today-line__said" title={`${note.word} ${note.title}`}>
            <span className="companion-today-line__word">{note.word} </span>
            <span className="companion-today-line__title">{note.title}</span>
          </span>
          {note.word === 'Reviewed' && (
            <>
              <span aria-hidden="true">·</span>
              <Button variant="ghost" size="sm" className="companion-today-line__undo" busy={busy} onClick={undo}>Undo</Button>
            </>
          )}
        </span>
      )}
    </div>
  );
}
