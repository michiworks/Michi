import { CommentEditorSwap } from './CommentEditorSwap';
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type JSX, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence } from 'motion/react';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { prefersReducedMotion } from '../../hooks/useReducedMotion';
import { relativeTime } from '../../lib/relativeTime';
import { isFresh } from '../../motion/useFresh';
import { EASE } from '../../motion/tokens';
import type { ChatNodeState } from '../../state/chatTypes';
import type { ReplyQuote } from '../../state/replyQuotes';
import { BranchTitle, BranchStatusLabel } from './BranchAnchorRow';
import { ArrowUpRightIcon, BranchIcon, ChatIcon, EditIcon, ReplyIcon } from './icons';
import { ReplyCardEditor, ReplyEditSheet, ReplyQuoteEditContext, type ReplyQuoteEdit } from './ReplyQuoteEdit';
import { isImeComposing } from '../../lib/ime';
import { blockRect, passageBlock } from './passageBlock';

export interface BranchQuoteAnchor {
  childNodeId: string;
  title: string;
  automaticallyNamed?: boolean;
  /** When the branch was made. */
  createdAt: number;
  status: ChatNodeState['status'];
  /** What the user asked in the branch: its first message. */
  question?: string;
  /** The reply to that question, once it has finished. */
  reply?: string;
  onOpen: () => void;
}

/** Branches shown with their question and reply; any more get one line each. */
const EXPANDED_BRANCHES = 2;

/**
 * One branch as a footnote to the passage: its title, then what was asked in
 * it and what it answered. A quiet branch shows its age, a running or failed
 * one its state. The whole section opens the branch.
 */
function BranchCardItem({ anchor, compact, onOpen }: {
  anchor: BranchQuoteAnchor;
  compact: boolean;
  onOpen: () => void;
}) {
  const stateId = useId();
  const exchangeId = useId();
  const exchange = !compact && (anchor.question || anchor.reply || anchor.status === 'streaming');
  return (
    <button
      type="button"
      className={`t-branch-card-item${compact ? ' is-compact' : ''}`}
      aria-label={`Open branch: ${anchor.title}`}
      aria-describedby={exchange ? `${stateId} ${exchangeId}` : stateId}
      onClick={onOpen}
    >
      <span className="t-branch-card-head">
        <BranchIcon className="t-branch-card-glyph" />
        <span className="t-branch-card-title"><BranchTitle title={anchor.title} automatic={anchor.automaticallyNamed} /></span>
        <span className="t-branch-card-state" id={stateId}>
          {anchor.status === 'idle'
            ? <span className="t-branch-card-time">{relativeTime(anchor.createdAt)}</span>
            : <BranchStatusLabel status={anchor.status} size="sm" />}
        </span>
        <ArrowUpRightIcon className="t-branch-card-open" />
      </span>
      {exchange && (
        <span className="t-branch-card-exchange" id={exchangeId}>
          {anchor.question && (
            <>
              <span className="t-branch-card-who">you</span>
              <span className="t-branch-card-question">{anchor.question}</span>
            </>
          )}
          {anchor.reply ? (
            <>
              <span className="t-branch-card-who">michi</span>
              <span className="t-branch-card-reply">{anchor.reply}</span>
            </>
          ) : anchor.status === 'streaming' && (
            <>
              <span className="t-branch-card-who">michi</span>
              <span className="t-branch-card-typing">
                <span className="sr-only">Writing a reply</span>
                <span aria-hidden className="typing-dot" />
                <span aria-hidden className="typing-dot" style={{ animationDelay: '.15s' }} />
                <span aria-hidden className="typing-dot" style={{ animationDelay: '.3s' }} />
              </span>
            </>
          )}
        </span>
      )}
    </button>
  );
}

/**
 * A comment or a quote on the passage, after its branches: what the user
 * wrote about it. Its row in the message or the composer lights up while the
 * card is open. One still in the composer can be changed: the whole row is
 * its Edit button (a pencil shows on hover), and opens its editor in place.
 */
function ReplyCardItem({ reply, edit, editing, onEdit, onDone }: {
  reply: ReplyQuote;
  /** The pane's edits; without them every row only reads. */
  edit: ReplyQuoteEdit | null;
  editing: boolean;
  onEdit: () => void;
  onDone: () => void;
}) {
  const quote = reply.kind === 'quote';
  const time = reply.pending ? 'Not sent' : reply.at === undefined ? null : relativeTime(reply.at);
  const editable = !!edit && !!reply.draft && !editing;
  const editRef = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(editing);
  useLayoutEffect(() => {
    // Back from the editor, the keyboard stays on the row, in the commit that removes the field (ST-10).
    if (wasEditing.current && !editing) editRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  return (
    <div className={`t-reply-card-item${quote ? ' is-quote' : ''}${editable ? ' is-editable t-reveal-host' : ''}`}>
      {editable && (
        <button
          ref={editRef}
          type="button"
          className="t-reply-card-edit"
          aria-label={quote ? 'Edit quote' : 'Edit comment'}
          onClick={onEdit}
        />
      )}
      <span className="t-branch-card-head">
        <span className="t-branch-card-glyph" aria-hidden>{quote ? <ReplyIcon size="md" /> : <ChatIcon size="md" />}</span>
        <span className="t-branch-card-title">{quote ? 'Quote' : 'Comment'}</span>
        {time && <span className="t-branch-card-state"><span className="t-branch-card-time">{time}</span></span>}
        {editable && <span className="t-reply-card-pencil t-reveal" aria-hidden><EditIcon /></span>}
      </span>
      <CommentEditorSwap editing={editing}>
        {editing && edit ? <ReplyCardEditor reply={reply} edit={edit} onDone={onDone} /> : reply.note && (
          <span className="t-branch-card-exchange">
            <span className="t-branch-card-who">you</span>
            <span className="t-branch-card-question">{reply.note}</span>
          </span>
        )}
      </CommentEditorSwap>
    </div>
  );
}

interface BranchQuoteUnderlineProps {
  /** All branch children whose quotedText matches the wrapped text. Render an entry per anchor in the hover card. */
  anchors: BranchQuoteAnchor[];
  /** Comments and quotes on the wrapped text, listed after the branches. */
  replies?: readonly ReplyQuote[];
  /** The mark keys of the passages it covers (data-quote-keys), where a jump to a passage looks for it. */
  markKeys?: readonly string[];
  children: ReactNode;
}

const NO_REPLIES: readonly ReplyQuote[] = [];

const CARD_WIDTH = 364; // = the width of .t-branch-card in index.css
const CARD_GAP = 6;
const VIEWPORT_MARGIN = 8;
const ESTIMATED_CARD_HEIGHT = 120; // until the open card has been measured
const CLOSE_DELAY_MS = 100;

function cardLabel(branches: number, replies: number): string {
  if (replies === 0) return branches === 1 ? 'Branch from this passage' : `${branches} branches from this passage`;
  if (branches === 0) return replies === 1 ? 'Reply to this passage' : `${replies} replies to this passage`;
  return `${branches + replies} items on this passage`;
}

/** Where the card opens, and the box the pointer may cross to reach it. */
interface CardPlace {
  top: number;
  /** The block the card sits beside; null when it sits by the passage. */
  block: DOMRect | null;
}

/**
 * Below the passage's block, or above it when the viewport has no room below,
 * so the card covers none of it. A block too tall for either keeps the card
 * by the passage.
 */
function placeCard(passage: DOMRect, block: DOMRect | null, height: number): CardPlace {
  if (block) {
    if (block.bottom + CARD_GAP + height <= window.innerHeight - VIEWPORT_MARGIN) return { top: block.bottom + CARD_GAP, block };
    if (block.top - CARD_GAP - height >= VIEWPORT_MARGIN) return { top: block.top - CARD_GAP - height, block };
  }
  return {
    top: passage.bottom + CARD_GAP + height > window.innerHeight
      ? Math.max(VIEWPORT_MARGIN, passage.top - height - CARD_GAP)
      : passage.bottom + CARD_GAP,
    block: null,
  };
}

function inside(r: DOMRect | null | undefined, x: number, y: number, pad = 0): boolean {
  return !!r && r.width > 0 && x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
}

/** Hides the card that is open, so moving between passages never shows two. */
let hideOpenCard: (() => void) | null = null;

const DRAW_MS = 240;
/**
 * The underline sits below the text's own box (text-underline-offset), out of
 * reach of a mask. Inline padding reaches it without moving a line.
 */
const DRAW_ROOM = 8;
const DRAW_STYLES = ['padding-bottom', 'mask-image', 'mask-repeat', 'mask-position', 'mask-size'];
/** Branches whose underline has drawn once: a remounted passage never redraws. */
const drawnBranches = new Set<string>();

/**
 * Draws the underline of a branch just made from this passage from the left,
 * on every line at once: one mask layer keeps the text whole, a second one
 * widens across the band under it. Returns a cancel that settles it.
 */
function drawUnderline(span: HTMLElement): () => void {
  const style = span.style;
  const settle = () => { for (const name of DRAW_STYLES) style.removeProperty(name); };
  // Text layer: the text's box, cut above the underline where a large font
  // puts it inside that box. The baseline comes from a probe removed before paint.
  const line = span.getClientRects()[0];
  const probe = document.createElement('span');
  probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
  span.insertBefore(probe, span.firstChild);
  const baseline = probe.getBoundingClientRect().bottom;
  probe.remove();
  const offset = parseFloat(getComputedStyle(span).textUnderlineOffset) || 0;
  const cut = line && baseline > 0 ? Math.max(0, line.bottom - baseline - offset + 0.5) : 0;
  const text = `100% calc(100% - ${DRAW_ROOM + cut}px)`;
  style.setProperty('padding-bottom', `${DRAW_ROOM}px`);
  style.setProperty('mask-image', 'linear-gradient(#000, #000), linear-gradient(#000, #000)');
  style.setProperty('mask-repeat', 'no-repeat');
  style.setProperty('mask-position', '0 0, 0 0');
  style.setProperty('mask-size', `${text}, 100% 100%`);
  const draw = span.animate(
    [{ maskSize: `${text}, 0% 100%` }, { maskSize: `${text}, 100% 100%` }],
    { duration: DRAW_MS, easing: `cubic-bezier(${EASE.out.join(', ')})` },
  );
  draw.onfinish = settle;
  return () => { draw.onfinish = null; draw.cancel(); settle(); };
}

/**
 * A dotted underline over a passage that child branches quoted. Hovering it,
 * focusing it or tapping it opens a card listing those branches; the card
 * stays while the pointer or focus is on it. Enter or Space moves the focus
 * into the card, Esc closes it.
 *
 * A passage only comments and quotes are on takes their tone. Hovering or
 * tapping it shows the card; it is a control only when one of them is still
 * in the composer, which the card edits in place (on a phone, in the sheet
 * comments are written in). Sent ones only read: their rows in the messages
 * say the same to the keyboard and screen readers.
 */
export function BranchQuoteUnderline({ anchors, replies = NO_REPLIES, markKeys, children }: BranchQuoteUnderlineProps): JSX.Element {
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [block, setBlock] = useState<DOMRect | null>(null);
  const [cardHeight, setCardHeight] = useState(ESTIMATED_CARD_HEIGHT);
  const spanRef = useRef<HTMLSpanElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | null>(null);
  const focusCardRef = useRef(false);
  const refocusRef = useRef(false);
  const cardId = useId();
  const placeRef = useRef<CardPlace | null>(null);
  const edit = useContext(ReplyQuoteEditContext);
  const phone = usePhoneLayout();
  // The reply whose editor is open in the card; on a phone, the one in the sheet.
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [sheetReply, setSheetReply] = useState<ReplyQuote | null>(null);
  const editingRef = useRef(false);
  editingRef.current = editingKey !== null;
  // Decided once, per branch: only a branch made just now draws its underline,
  // and only the first time. Hydrated passages, and passages re-parsed because
  // another branch quoted the same message, show theirs settled.
  const [drawFor] = useState(() => anchors.flatMap((anchor) =>
    isFresh(anchor.createdAt) && !drawnBranches.has(anchor.childNodeId) ? [anchor.childNodeId] : []));

  useLayoutEffect(() => {
    if (drawFor.length === 0) return undefined;
    for (const id of drawFor) drawnBranches.add(id);
    const span = spanRef.current;
    if (!span || typeof span.animate !== 'function') return undefined;
    if (prefersReducedMotion()) return undefined;
    return drawUnderline(span);
  }, [drawFor]);

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const hide = useCallback(() => {
    cancelClose();
    setOpen(false);
    setEditingKey(null);
  }, [cancelClose]);

  const show = useCallback(() => {
    cancelClose();
    if (hideOpenCard !== hide) {
      hideOpenCard?.();
      hideOpenCard = hide;
    }
    const span = spanRef.current;
    if (span) {
      setRect(span.getBoundingClientRect());
      const elements = passageBlock(span);
      setBlock(elements ? blockRect(elements) : null);
    }
    setOpen(true);
  }, [cancelClose, hide]);

  const scheduleHide = useCallback(() => {
    // An open editor keeps the card while the pointer or the focus wanders.
    if (editingRef.current) return;
    cancelClose();
    closeTimerRef.current = window.setTimeout(hide, CLOSE_DELAY_MS);
  }, [cancelClose, hide]);

  useEffect(() => cancelClose, [cancelClose]);

  useEffect(() => {
    if (!open) return undefined;
    let frame: number | null = null;
    let scroller: Element | null = null;
    const track = () => {
      frame = null;
      const span = spanRef.current;
      if (!span?.isConnected) {
        hide();
        return;
      }
      const next = span.getBoundingClientRect();
      const clip = scroller?.getBoundingClientRect();
      // Scrolled out of its pane: the card would point at nothing.
      if (clip && (next.bottom <= clip.top || next.top >= clip.bottom)) {
        hide();
        return;
      }
      setRect(next);
      const elements = passageBlock(span);
      setBlock(elements ? blockRect(elements) : null);
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(track);
    };
    const onScroll = (event: Event) => {
      // Other panes scroll too (a streaming reply follows its tail); only the
      // passage's own scrollers move it.
      const target = event.target;
      const span = spanRef.current;
      if (!span || !(target instanceof Node) || !target.contains(span)) return;
      if (target instanceof Element) scroller = target;
      schedule();
    };
    // A card beside the block is reached across the block: the pointer keeps
    // it while it stays on the block, the gap or the card.
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      const place = placeRef.current;
      if (!place?.block || spanRef.current?.matches(':hover')) return;
      const { clientX: x, clientY: y } = event;
      if (inside(cardRef.current?.getBoundingClientRect(), x, y, CARD_GAP)) return;
      if (inside(place.block, x, y, CARD_GAP)) cancelClose();
      else scheduleHide();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && (spanRef.current?.contains(target) || cardRef.current?.contains(target))) return;
      hide();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      // The card is an Esc layer ("over"), so the page's own Esc yields to it.
      if (event.key !== 'Escape' || event.defaultPrevented || isImeComposing(event)) return;
      const focusInCard = !!cardRef.current?.contains(document.activeElement);
      hide();
      if (focusInCard && spanRef.current) {
        // Back on the passage, without opening the card again.
        refocusRef.current = true;
        spanRef.current.focus();
        refocusRef.current = false;
      }
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', schedule);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('keydown', onKeyDown);
      if (hideOpenCard === hide) hideOpenCard = null;
    };
  }, [open, hide, cancelClose, scheduleHide]);

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!open || !card) return;
    if (card.offsetHeight > 0) setCardHeight(card.offsetHeight);
    if (focusCardRef.current) {
      focusCardRef.current = false;
      card.querySelector<HTMLButtonElement>('button')?.focus();
    }
  }, [open, anchors, editingKey]);

  const editReply = (reply: ReplyQuote) => {
    if (!phone) {
      setEditingKey(reply.key);
      return;
    }
    hide();
    setSheetReply(reply);
  };
  const closeSheet = useCallback(() => setSheetReply(null), []);

  // The rows of the comments and quotes on it light up while the card or the sheet is open.
  const replyKeys = replies.map((r) => r.key).join('\n');
  const lit = open || sheetReply !== null;
  useEffect(() => {
    if (!lit || !replyKeys) return undefined;
    const scope = spanRef.current?.closest('.terminal-pane') ?? document;
    const keys = new Set(replyKeys.split('\n'));
    const rows = [...scope.querySelectorAll('[data-reply-key]')].filter((row) => keys.has(row.getAttribute('data-reply-key') ?? ''));
    for (const row of rows) row.setAttribute('data-lit', '');
    return () => { for (const row of rows) row.removeAttribute('data-lit'); };
  }, [lit, replyKeys]);

  const branches = anchors.length > 0;
  // A passage is a control when its card has something to open or to edit.
  const interactive = branches || (!!edit && replies.some((r) => r.draft));
  const replyTone = replies.some((r) => r.kind === 'comment') ? '' : ' is-quote';

  const place = open && rect ? placeCard(rect, block, cardHeight) : null;
  placeRef.current = place;

  const leavesCard = (next: EventTarget | null) => {
    const node = next instanceof Node ? next : null;
    return !cardRef.current?.contains(node) && !spanRef.current?.contains(node);
  };

  return (
    <>
      <span
        ref={spanRef}
        className={branches ? 't-branch-anchor-underline' : `t-reply-quote-mark${replyTone}`}
        role={interactive ? 'button' : undefined}
        tabIndex={interactive ? 0 : undefined}
        aria-expanded={interactive ? open : undefined}
        aria-controls={interactive && open ? cardId : undefined}
        data-open={!branches && lit ? '' : undefined}
        data-quote-keys={markKeys?.join(' ')}
        // Touch has no hover: a tap opens the card (onClick) and a tap
        // elsewhere closes it.
        onPointerEnter={(event) => { if (event.pointerType !== 'touch') show(); }}
        onPointerLeave={(event) => {
          if (event.pointerType === 'touch') return;
          // Still on the block on its way to the card beside it.
          if (inside(placeRef.current?.block, event.clientX, event.clientY)) return;
          scheduleHide();
        }}
        onClick={show}
        onFocus={interactive ? () => { if (!refocusRef.current) show(); } : undefined}
        onBlur={interactive ? (event) => { if (leavesCard(event.relatedTarget)) scheduleHide(); } : undefined}
        onKeyDown={!interactive ? undefined : (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          const firstItem = cardRef.current?.querySelector<HTMLButtonElement>('button');
          if (open && firstItem) {
            firstItem.focus();
          } else {
            focusCardRef.current = true;
            show();
          }
        }}
      >
        {children}
      </span>
      {place && rect && createPortal(
        <div
          ref={cardRef}
          id={cardId}
          role="group"
          aria-label={cardLabel(anchors.length, replies.length)}
          data-escape-layer="over"
          className="t-branch-card"
          style={{
            left: Math.min(
              Math.max(VIEWPORT_MARGIN, rect.left),
              Math.max(VIEWPORT_MARGIN, window.innerWidth - Math.min(CARD_WIDTH, window.innerWidth - 2 * VIEWPORT_MARGIN) - VIEWPORT_MARGIN),
            ),
            top: place.top,
          }}
          onPointerEnter={cancelClose}
          onPointerLeave={(event) => { if (event.pointerType !== 'touch') scheduleHide(); }}
          onFocus={cancelClose}
          onBlur={(event) => { if (leavesCard(event.relatedTarget)) scheduleHide(); }}
        >
          {anchors.map((a, i) => (
            <BranchCardItem
              key={a.childNodeId}
              anchor={a}
              compact={i >= EXPANDED_BRANCHES}
              onOpen={() => {
                hide();
                a.onOpen();
              }}
            />
          ))}
          {replies.map((r) => (
            <ReplyCardItem
              key={r.key}
              reply={r}
              edit={edit}
              editing={editingKey === r.key}
              onEdit={() => editReply(r)}
              onDone={() => setEditingKey(null)}
            />
          ))}
        </div>,
        document.body,
      )}
      <AnimatePresence>
        {sheetReply && edit && <ReplyEditSheet key={sheetReply.key} reply={sheetReply} edit={edit} onClose={closeSheet} />}
      </AnimatePresence>
    </>
  );
}
