import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { AnimatePresence, useIsPresent } from 'motion/react';
import type { ReviewDraftRecord } from 'michi-shared';
import type { PendingComment } from '../../state/chatTypes';
import { DRAFT_SOURCE, replyQuoteKey } from '../../state/replyQuotes';
import { isImeComposing } from '../../lib/ime';
import { keyboardInsetOf } from '../../hooks/useKeyboardInset';
import { useBackLayer } from '../../lib/backStack';
import { useFresh } from '../../motion/useFresh';
import { PopoverSurface } from '../ui/Popover';
import { useAnchoredPosition } from '../ui/useAnchoredPosition';
import { CtxRemoveButton, oneLine, sourceMeta } from './ContextItem';
import { ChatIcon, CloseIcon, EditIcon, ReplyIcon } from './icons';
import { focusPaneComposer } from './paneFocus';
import { REVIEW_KIND_LABEL, ReviewDraftGlyph, reviewDraftText, reviewDraftTitle, reviewDraftTone, reviewDraftWhere } from './review/reviewDraftMeta';

/**
 * What travels with the next send, as one row of chips in the composer
 * (.t-ctx-tray in index.css): each pending comment, then the quote. A chip
 * is an attachment's height and shows the start of what it carries (a
 * comment's passage and the person's note, the quote's passage); about three
 * fit across the composer and the rest scroll sideways, so the composer
 * never grows past this one row. A chip opens the full list as a card above
 * the composer, where a note is edited and a passage read whole.
 *
 * Review drafts (state/reviewDrafts.ts) come first, one chip each: the kind's
 * glyph in the tone of where it goes (review service accent, Michi the comment tone,
 * local the digest tone), its `file:line`, its words; × takes one back. They
 * go out with the tray's own Send (reviewSend), not with the message.
 */

/** The quote's key among the tray's items; comments go by their ids. */
const QUOTE = 'quote';
/** The card's distance from the composer under it and from the pane's top. */
const GAP = 8;
const PAD = 8;
/** Short of this room above the composer, the card scrolls inside this height. */
const MIN_CARD_HEIGHT = 160;
/** Lines one wheel notch scrolls when the wheel counts in lines (WheelEvent.DOM_DELTA_LINE). */
const LINE_PX = 16;

export interface ContextTrayProps {
  comments: readonly PendingComment[];
  quotedText: string | null;
  /** The file the quote came from, when it came from one. */
  quoteMeta: string | null;
  /** The reader's quoteMaxLines pref, for the quote's row in the card. */
  quoteMaxLines: number;
  /** A quote has no timestamp: it is new when it appears after the composer mounted. */
  afterMount: RefObject<boolean>;
  onEditComment: (commentId: string, body: string) => void;
  onRemoveComment: (commentId: string) => void;
  onDismissQuote: () => void;
  /** The chat's live review drafts, oldest first. */
  reviewDrafts?: readonly ReviewDraftRecord[];
  onRemoveReviewDraft?: (draftId: string) => void;
  /** The review drafts' one Send, at the tray's end while there are any. */
  reviewSend?: ReactNode;
}

const NO_REVIEW_DRAFTS: readonly ReviewDraftRecord[] = [];

export function ContextTray({
  comments,
  quotedText,
  quoteMeta,
  quoteMaxLines,
  afterMount,
  onEditComment,
  onRemoveComment,
  onDismissQuote,
  reviewDrafts = NO_REVIEW_DRAFTS,
  onRemoveReviewDraft,
  reviewSend,
}: ContextTrayProps) {
  const [tray, setTray] = useState<HTMLDivElement | null>(null);
  const rowRef = useRef<HTMLOListElement>(null);
  const [card, setCard] = useState<{ key: string; editing: boolean } | null>(null);
  const openKey = card?.key;
  const cardId = useId();
  const keys = [...reviewDrafts.map((d) => d.id), ...comments.map((c) => c.id)];
  if (quotedText) keys.push(QUOTE);
  const reviewCount = reviewDrafts.length;
  const count = keys.length;
  const edges = useOverflowEdges(rowRef, keys.join('\n'));
  useWheelScrollsRow(rowRef, count > 0);

  // Everything was sent or removed: the card goes with the tray.
  useEffect(() => { if (count === 0) setCard(null); }, [count]);

  // A chip removed from the row hands the keyboard to the chip that took its
  // place, in the commit that removes it (ST-10).
  const refocusRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    const index = refocusRef.current;
    if (index === null) return;
    refocusRef.current = null;
    const chips = chipButtons(rowRef.current);
    chips[Math.min(index, chips.length - 1)]?.focus();
  });

  const removeChip = (index: number, remove: () => void) => {
    // The last chip takes the tray with it: the composer is what is left.
    if (count === 1) focusPaneComposer(tray);
    else refocusRef.current = index;
    remove();
  };

  const closeCard = (refocus = true) => {
    if (refocus) {
      const chip = chipButtons(rowRef.current).find((button) => button.closest('[data-ctx-key]')?.getAttribute('data-ctx-key') === openKey)
        ?? chipButtons(rowRef.current)[0];
      if (chip) chip.focus({ preventScroll: true });
      else focusPaneComposer(tray);
    }
    setCard(null);
  };

  const removeInCard = (remove: () => void) => {
    if (count === 1) {
      focusPaneComposer(tray);
      setCard(null);
    }
    remove();
  };

  if (count === 0) return null;
  // Comments open straight into their editor. A quote opens its passage.
  const openItem = (key: string) => setCard({ key, editing: key !== QUOTE });
  const toggle = (key: string) => {
    if (openKey === key) closeCard();
    else openItem(key);
  };

  return (
    <div
      ref={setTray}
      className={`t-ctx-tray${reviewSend && reviewCount > 0 ? ' has-review-send' : ''}`}
      role="group"
      aria-label="Sent with your message"
      data-overflow={edges || undefined}
    >
      <ol ref={rowRef} className="t-ctx-tray-row">
        {reviewDrafts.map((d, i) => (
          <ReviewTrayChip
            key={d.id}
            draft={d}
            onRemove={onRemoveReviewDraft ? () => removeChip(i, () => onRemoveReviewDraft(d.id)) : undefined}
          />
        ))}
        {comments.map((c, i) => (
          <CommentTrayChip
            key={c.id}
            comment={c}
            open={openKey === c.id}
            cardId={cardId}
            onOpen={() => toggle(c.id)}
            onRemove={() => removeChip(reviewCount + i, () => onRemoveComment(c.id))}
          />
        ))}
        {quotedText && (
          <QuoteTrayChip
            key={QUOTE}
            text={quotedText}
            meta={quoteMeta}
            afterMount={afterMount}
            open={openKey === QUOTE}
            cardId={cardId}
            onOpen={() => toggle(QUOTE)}
            onRemove={() => removeChip(reviewCount + comments.length, onDismissQuote)}
          />
        )}
      </ol>
      {reviewSend && reviewCount > 0 && <div className="t-ctx-tray-send">{reviewSend}</div>}
      <AnimatePresence>
        {card && (
          <ContextCard
            key="card"
            id={cardId}
            tray={tray}
            target={card.key}
            editing={card.editing}
            onStartEdit={openItem}
            onFinishEdit={(id) => setCard((current) => current?.key === id ? { key: id, editing: false } : current)}
            comments={comments}
            quotedText={quotedText}
            quoteMeta={quoteMeta}
            quoteMaxLines={quoteMaxLines}
            onEditComment={onEditComment}
            onRemoveComment={(id) => removeInCard(() => onRemoveComment(id))}
            onDismissQuote={() => removeInCard(onDismissQuote)}
            onClose={closeCard}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

/**
 * What a comment's controls are named by: the person's note, or the passage
 * when they left none. Comments carry no number (the list's order and count
 * say it, and the agent reads them without one).
 */
function commentName(comment: PendingComment): string {
  return oneLine(comment.body) || oneLine(comment.quotedText);
}

/** The row's chip buttons, in order: each chip's opener, or a review chip's ×. */
function chipButtons(row: HTMLElement | null): HTMLButtonElement[] {
  return row ? [...row.querySelectorAll<HTMLButtonElement>('.t-ctx-chip-open, .t-ctx-chip.is-review .t-ctx-chip-x')] : [];
}

/**
 * Which ends of the row have chips scrolled past them ("start", "end", both
 * or neither), so the row fades out where there is more to see.
 */
function useOverflowEdges(rowRef: RefObject<HTMLElement | null>, contentKey: string): string {
  const [edges, setEdges] = useState('');
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const measure = () => {
      const max = row.scrollWidth - row.clientWidth;
      const next = [row.scrollLeft > 1 && 'start', row.scrollLeft < max - 1 && 'end'].filter(Boolean).join(' ');
      setEdges((current) => (current === next ? current : next));
    };
    measure();
    row.addEventListener('scroll', measure, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(row);
    return () => {
      row.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  }, [rowRef, contentKey]);
  return edges;
}

/**
 * A mouse wheel turns the row while it has chips out of view; a trackpad's
 * sideways swipe and Shift+wheel already do. At either end the wheel goes
 * back to whatever it scrolled before.
 */
function useWheelScrollsRow(rowRef: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    const row = rowRef.current;
    if (!row || !active) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      const max = row.scrollWidth - row.clientWidth;
      if (max <= 0) return;
      const step = event.deltaMode === 1 ? event.deltaY * LINE_PX : event.deltaY;
      const next = Math.max(0, Math.min(max, row.scrollLeft + step));
      if (next === row.scrollLeft) return;
      event.preventDefault();
      row.scrollLeft = next;
    };
    row.addEventListener('wheel', onWheel, { passive: false });
    return () => row.removeEventListener('wheel', onWheel);
  }, [rowRef, active]);
}

/** One chip: opens the card on its item; its × (a hover reveal) removes the item. */
function TrayChip({ itemKey, kind, fresh, open, cardId, label, title, mark, head, text, removeLabel, onOpen, onRemove }: {
  itemKey: string;
  kind: 'comment' | 'quote';
  fresh: boolean;
  open: boolean;
  cardId: string;
  label: string;
  title: string;
  /** Its kind, in its colour: a comment's speech bubble, a quote's arrow. */
  mark: ReactNode;
  head: ReactNode;
  text: string;
  removeLabel: string;
  onOpen: () => void;
  onRemove: () => void;
}) {
  return (
    <li
      className={`t-ctx-chip is-${kind} t-reveal-host${open ? ' is-open' : ''}`}
      data-ctx-key={itemKey}
      data-reply-key={replyQuoteKey(DRAFT_SOURCE, itemKey)}
      data-fresh={fresh || undefined}
      title={title}
    >
      <button
        type="button"
        className="t-ctx-chip-open"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? cardId : undefined}
        onClick={onOpen}
      >
        <span className="t-ctx-chip-head">
          <span className="t-ctx-chip-mark" aria-hidden>{mark}</span>
          {head}
        </span>
        <span className="t-ctx-chip-text">{text}</span>
      </button>
      <button type="button" className="t-ctx-chip-x t-reveal" aria-label={removeLabel} onClick={onRemove}>
        <CloseIcon size="sm" />
      </button>
    </li>
  );
}

/**
 * A review draft: its glyph in the tone of where it goes, where it sits and
 * its words, the rest in its tooltip. Nothing to open; × takes it back,
 * except while its write may have landed (sending, unknown).
 */
function ReviewTrayChip({ draft, onRemove }: { draft: ReviewDraftRecord; onRemove?: () => void }) {
  const fresh = useFresh(draft.createdAt);
  const where = reviewDraftWhere(draft);
  const text = reviewDraftText(draft);
  const held = draft.state === 'sending' || draft.state === 'unknown';
  return (
    <li
      className="t-ctx-chip is-review t-reveal-host"
      data-ctx-key={draft.id}
      data-tone={reviewDraftTone(draft.kind)}
      data-state={draft.state}
      data-fresh={fresh || undefined}
      aria-busy={draft.state === 'sending' || undefined}
      title={reviewDraftTitle(draft)}
    >
      <span className="t-ctx-chip-body">
        <span className="t-ctx-chip-head">
          <span className="t-ctx-chip-mark" aria-hidden><ReviewDraftGlyph kind={draft.kind} size="md" /></span>
          {where && <span className="t-ctx-chip-excerpt">{where}</span>}
        </span>
        <span className="t-ctx-chip-text">{text}</span>
      </span>
      {onRemove && (
        <button
          type="button"
          className="t-ctx-chip-x t-reveal"
          aria-label={`Remove ${REVIEW_KIND_LABEL[draft.kind]}${text === REVIEW_KIND_LABEL[draft.kind] ? '' : `: ${text}`}`}
          aria-disabled={held || undefined}
          onClick={held ? undefined : onRemove}
        >
          <CloseIcon size="sm" />
        </button>
      )}
    </li>
  );
}

function CommentTrayChip({ comment, open, cardId, onOpen, onRemove }: {
  comment: PendingComment;
  open: boolean;
  cardId: string;
  onOpen: () => void;
  onRemove: () => void;
}) {
  const fresh = useFresh(comment.createdAt);
  const note = oneLine(comment.body);
  const named = commentName(comment);
  return (
    <TrayChip
      itemKey={comment.id}
      kind="comment"
      fresh={fresh}
      open={open}
      cardId={cardId}
      label={`Comment: ${named}`}
      title={`Edit comment\n"${comment.quotedText}"\n\n${comment.body}`}
      mark={<ChatIcon size="md" />}
      head={<>
        <span className="t-ctx-chip-excerpt">{oneLine(comment.quotedText)}</span>
        <span className="t-reply-card-pencil t-reveal" aria-hidden><EditIcon size="sm" /></span>
      </>}
      text={note}
      removeLabel={`Remove comment: ${named}`}
      onOpen={onOpen}
      onRemove={onRemove}
    />
  );
}

function QuoteTrayChip({ text, meta, afterMount, open, cardId, onOpen, onRemove }: {
  text: string;
  meta: string | null;
  afterMount: RefObject<boolean>;
  open: boolean;
  cardId: string;
  onOpen: () => void;
  onRemove: () => void;
}) {
  const [fresh] = useState(() => afterMount.current);
  const passage = oneLine(text);
  return (
    <TrayChip
      itemKey={QUOTE}
      kind="quote"
      fresh={fresh}
      open={open}
      cardId={cardId}
      label={`Quote: ${passage}`}
      title={text}
      mark={<ReplyIcon size="md" />}
      head={<span className="t-ctx-chip-label">{meta ? `Replying to · ${meta}` : 'Replying to'}</span>}
      text={passage}
      removeLabel="Dismiss quote"
      onOpen={onOpen}
      onRemove={onRemove}
    />
  );
}

interface CardPlace { left: number; bottom: number; width: number; maxHeight: number }

/**
 * The tray's items in full, in a card over the transcript above the
 * composer, as wide as the composer: the comments with their
 * editable notes, then the quote. It opens on the chip's item, and closes on
 * Esc, a press outside it, its ×, or the phone's Back, handing the keyboard
 * back to the chip.
 */
function ContextCard({
  id,
  tray,
  target,
  editing,
  onStartEdit,
  onFinishEdit,
  comments,
  quotedText,
  quoteMeta,
  quoteMaxLines,
  onEditComment,
  onRemoveComment,
  onDismissQuote,
  onClose,
}: {
  id: string;
  tray: HTMLDivElement | null;
  target: string;
  editing: boolean;
  onStartEdit: (id: string) => void;
  onFinishEdit: (id: string) => void;
  comments: readonly PendingComment[];
  quotedText: string | null;
  quoteMeta: string | null;
  quoteMaxLines: number;
  onEditComment: (commentId: string, body: string) => void;
  onRemoveComment: (commentId: string) => void;
  onDismissQuote: () => void;
  onClose: (refocus?: boolean) => void;
}) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const sinkRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CardPlace | null>(null);
  // Inside the tray's <AnimatePresence> a closed card fades out for a moment;
  // meanwhile it stays put and takes no keys or presses.
  const present = useIsPresent();
  const presentRef = useRef(present);
  presentRef.current = present;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useBackLayer(present, { back: () => onCloseRef.current() });
  const anchor = tray?.closest<HTMLElement>('.terminal-composer') ?? tray;

  useAnchoredPosition({
    anchor,
    surfaceRef,
    measure: () => {
      if (!presentRef.current || !anchor) return;
      if (!anchor.isConnected) { onCloseRef.current(false); return; }
      const rect = anchor.getBoundingClientRect();
      // iOS lays its keyboard over the page and pans the page only as far as
      // it judges the focused note needs, which can leave the note under the
      // keyboard. The card keeps to what the visual viewport shows instead.
      const viewport = window.visualViewport;
      const covered = viewport ? keyboardInsetOf(viewport) : 0;
      const top = Math.max(
        PAD,
        (anchor.closest('.terminal-pane')?.getBoundingClientRect().top ?? 0) + PAD,
        (viewport?.offsetTop ?? 0) + PAD,
      );
      const bottom = Math.max(window.innerHeight - rect.top, covered) + GAP;
      const width = Math.min(rect.width, window.innerWidth - PAD * 2);
      const next: CardPlace = {
        left: Math.max(PAD, Math.min(window.innerWidth - width - PAD, rect.left)),
        bottom,
        width,
        maxHeight: Math.max(MIN_CARD_HEIGHT, window.innerHeight - bottom - top),
      };
      setPlace((current) => (current
        && current.left === next.left && current.bottom === next.bottom
        && current.width === next.width && current.maxHeight === next.maxHeight ? current : next));
    },
  });

  // Opens on the chip's item: in view, and its note ready to edit. It waits
  // for the placement above, because nothing inside a card still hidden
  // (below) can take the keyboard.
  const placed = place !== null && present;
  useEffect(() => {
    if (!placed) return;
    const row = [...(surfaceRef.current?.querySelectorAll<HTMLElement>('[data-ctx-key]') ?? [])]
      .find((el) => el.getAttribute('data-ctx-key') === target);
    row?.scrollIntoView?.({ block: 'nearest' });
    if (target === QUOTE || !row) sinkRef.current?.focus({ preventScroll: true });
  }, [target, placed]);

  // A card the keyboard shortened keeps the note being edited in view.
  const maxHeight = place?.maxHeight;
  useLayoutEffect(() => {
    const field = document.activeElement;
    if (!(field instanceof HTMLTextAreaElement) || !surfaceRef.current?.contains(field)) return;
    field.closest<HTMLElement>('[data-ctx-key]')?.scrollIntoView?.({ block: 'nearest' });
  }, [maxHeight]);

  useEffect(() => {
    if (!present) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isImeComposing(event)) return;
      // A note being edited takes its own Esc (it cancels the edit); the card stays.
      const from = event.target instanceof Element ? event.target : null;
      if (from?.closest('.t-ctx-edit') && surfaceRef.current?.contains(from)) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };
    const onPointer = (event: PointerEvent) => {
      const node = event.target as Node | null;
      if (node && (surfaceRef.current?.contains(node) || tray?.contains(node))) return;
      // Focus inside goes back to the chip first, so a note being edited
      // saves; the press then puts it where it lands.
      onCloseRef.current(!!surfaceRef.current?.contains(document.activeElement));
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPointer, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPointer, true);
    };
  }, [present, tray]);

  // A removed row's × goes with it: the keyboard waits at the card's top.
  const removing = (remove: () => void) => () => {
    sinkRef.current?.focus({ preventScroll: true });
    remove();
  };

  const n = comments.length;
  const counted = n === 1 ? '1 comment' : `${n} comments`;
  const summary = n === 0 ? 'Quote' : quotedText ? `${counted} and a quote` : counted;

  return (
    <PopoverSurface
      ref={surfaceRef}
      role="dialog"
      aria-label="Sent with your message"
      escapeLayer="over"
      className="t-ctx-card"
      left={place?.left ?? 0}
      bottom={place?.bottom ?? 0}
      width={place?.width}
      maxHeight={place?.maxHeight}
      style={place ? undefined : { visibility: 'hidden' }}
      onMouseDown={(event) => {
        // Each button moves focus on click. An earlier blur would collapse the
        // field and move the button away from the pointer before mouseup.
        if (editing && event.button === 0 && event.target instanceof Element && event.target.closest('button')) {
          event.preventDefault();
        }
      }}
    >
      {/* The composer's own click handling leaves this alone (ComposerShell):
          it is the composer's pre-blocks, floated out. */}
      <div id={id} className="t-ctx-card-body" data-composer-pre-block>
        <div ref={sinkRef} tabIndex={-1} className="t-ctx-card-sink" />
        <header className="t-ctx-card-head">
          <p className="t-ctx-cap">{summary} · sent with your message</p>
          <button type="button" className="t-ctx-btn t-ctx-card-close" aria-label="Close" onClick={() => onClose()}>
            <CloseIcon size="sm" />
          </button>
        </header>
        {n > 0 && (
          <ol className="t-ctx-rows">
            {comments.map((c) => (
              <PendingCommentRow
                key={c.id}
                comment={c}
                target={c.id === target}
                editing={placed && editing && c.id === target}
                onStartEdit={() => onStartEdit(c.id)}
                onFinishEdit={() => onFinishEdit(c.id)}
                onEdit={(body) => onEditComment(c.id, body)}
                onRemove={removing(() => onRemoveComment(c.id))}
              />
            ))}
          </ol>
        )}
        {quotedText && (
          <div className="t-ctx is-quote t-reveal-host" data-ctx-key={QUOTE} data-target={target === QUOTE || undefined}>
            <span className="t-ctx-mark" title="Replying to this passage">
              <ReplyIcon size="md" />
              <span className="sr-only">Replying to selection</span>
            </span>
            <div className="t-ctx-line">
              <span className="t-ctx-excerpt is-clamped" style={{ WebkitLineClamp: Math.max(1, quoteMaxLines) }}>
                {oneLine(quotedText)}
              </span>
              {quoteMeta && <span className="t-ctx-meta">{quoteMeta}</span>}
            </div>
            <CtxRemoveButton label="Dismiss quote" onClick={removing(onDismissQuote)} />
          </div>
        )}
      </div>
    </PopoverSurface>
  );
}

/**
 * A pending comment's whole row opens its field. The remove button is a sibling.
 */
function PendingCommentRow({ comment, target, editing, onStartEdit, onFinishEdit, onEdit, onRemove }: {
  comment: PendingComment;
  target: boolean;
  editing: boolean;
  onStartEdit: () => void;
  onFinishEdit: () => void;
  onEdit: (body: string) => void;
  onRemove: () => void;
}) {
  const { quotedText, body, source } = comment;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // Closed from the keyboard (⌘↵ or Esc), the field hands focus to the note
  // it replaced, in the commit that removes it (ST-10). A blur commit leaves
  // focus where it went.
  const editRef = useRef<HTMLButtonElement>(null);
  const keyClosedRef = useRef(false);
  useLayoutEffect(() => {
    const field = textareaRef.current;
    if (field) {
      field.focus({ preventScroll: true });
      field.setSelectionRange(field.value.length, field.value.length);
    } else if (keyClosedRef.current) {
      keyClosedRef.current = false;
      editRef.current?.focus({ preventScroll: true });
    }
  }, [editing]);
  const meta = sourceMeta(source, false);

  const save = (value: string) => {
    const trimmed = value.trim();
    if (trimmed && trimmed !== body) onEdit(trimmed);
  };

  const passage = <>
    <span className="t-ctx-mark" aria-hidden><ChatIcon size="md" /></span>
    <span className="t-ctx-line">
      <span className="t-ctx-excerpt">{oneLine(quotedText)}</span>
      {meta && <span className="t-ctx-meta">{meta}</span>}
      {!editing && <span className="t-reply-card-pencil t-reveal" aria-hidden><EditIcon /></span>}
    </span>
  </>;

  return (
    <li
      className="t-ctx is-comment t-reveal-host"
      data-ctx-key={comment.id}
      data-target={target || undefined}
      title={`"${quotedText}"\n\n${body}`}
    >
      {editing ? (
        <>
          {passage}
          <textarea
            ref={textareaRef}
            className="t-ctx-edit"
            aria-label="Edit comment"
            defaultValue={body}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return;
              const submit = event.key === 'Enter' && (event.metaKey || event.ctrlKey);
              if (!submit && event.key !== 'Escape') return;
              event.preventDefault();
              keyClosedRef.current = true;
              if (submit) save(event.currentTarget.value);
              onFinishEdit();
            }}
            onBlur={(event) => {
              if (keyClosedRef.current) return;
              save(event.currentTarget.value);
              onFinishEdit();
            }}
            rows={2}
          />
        </>
      ) : (
        <button
          ref={editRef}
          type="button"
          className="t-ctx-row-edit"
          aria-label={`Edit comment: ${commentName(comment)}`}
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            onStartEdit();
          }}
        >
          {passage}
          <span className="t-ctx-note">{body.trim()}</span>
        </button>
      )}
      <CtxRemoveButton label={`Remove comment: ${commentName(comment)}`} onClick={onRemove} />
    </li>
  );
}
