import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { focusPaneComposer } from './paneFocus';
import { useUnsent } from '../../state/unsent';
import { lazy, Suspense, useState, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, type KeyboardEvent, type SetStateAction } from 'react';
import { animate, motion, type AnimationPlaybackControls } from 'motion/react';
import { formFieldValueText, type UserInputApproval } from 'michi-shared';
import type { UserInputRequest } from '../../state/chatTypes';
import type { UserInputAnswer } from '../../services/chatStreamEvents';
import { usePrefs } from '../../state/prefs';
import { prefersReducedMotion } from '../../hooks/useReducedMotion';
import { DUR, EASE } from '../../motion/tokens';
import { useFresh } from '../../motion/useFresh';
import { useApprovalArm } from './approvalArm';
import { approvalChoices, permissionWeightLook } from './permissionCopy';
import { isImeComposing } from '../../lib/ime';
import MarkdownContent from '../MarkdownContent';
import { INHERIT_PROSE_STYLE, TERM_PROSE_CLASS, UNTRUSTED_MARKDOWN } from '../markdownProse';
import { CardBody, CardHead, QaRow } from './chatBlocks/ChatBlockCard';
import { CHAT_BLOCK_STRINGS } from './chatBlocks/chatBlockLocale';
import { ApprovalBody, ApprovalTitle, drawsApproval } from './chatBlocks/ApprovalBody';
import { ApprovalTextDiff } from './chatBlocks/ApprovalTextDiff';
import { Button } from '../ui/controls';
import { QuestionContext } from './chatBlocks/QuestionContext';
import { askOf, recommendedOf } from './chatBlocks/questionText';
import { tileStyle } from './chatBlocks/cardTiles';
import { InlineMarkdownParagraphs } from './content/page/blocks/text';
import { answerOf, blankValue, isMissing, type FieldRaw } from './content/page/vendor-blocks/src/desk/blocks/catalog/interactive/fieldValues';
import './ChatBlocksView.css';
import './UserInputBanner.css';

/** A question's form field (a number, a slider, a time...): Mantine, loaded the first time a card has one. */
const AskFieldControl = lazy(() => import('./AskFieldControl'));
/** Arrows move between option tiles in reading order. */
const MOVE_KEYS: Readonly<Record<string, 1 | -1>> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };

/**
 * What sending an answer returns. A promise that rejects or resolves `false`
 * means it did not land: the card takes input again at once. Without one the
 * card falls back to a timeout.
 */
type AnswerResult = void | boolean | PromiseLike<unknown>;

interface UserInputBannerProps {
  /** The conversation that asks: what is picked and typed stays with it until it is sent. */
  nodeId?: string;
  userInput: UserInputRequest;
  onSubmit: (answers: UserInputAnswer[]) => AnswerResult;
  onSkip: () => AnswerResult;
  readOnly?: boolean;
}

export interface QuestionDetail {
  label?: string;
  value: string;
  /** The value was wrapped in “…”: a quoted text such as a prompt. */
  quoted?: boolean;
  /** `before → after`: what a change replaces (`value` is then the new value). */
  before?: string;
}

/** `“old” → “new”` (quoted texts may contain arrows) or `old → new`. */
const QUOTED_CHANGE = /^“([\s\S]*)” → “([\s\S]*)”$/;
const CHANGE_ARROW = ' → ';

/** `Label: value`, `Label：value` or `Label → value`, with a short label. */
const DETAIL_LINE = /^([^\s:：→“”"][^:：→“”"]{0,39}?)(?::\s+|：\s*|\s+→\s+)(\S[\s\S]*)$/;
const QUOTED = /^“([\s\S]*)”$/;
const CODE_FENCE_LINE = /^[ \t]{0,3}(?:`{3,}|~{3,})/m;
const QUESTION_MARKDOWN = { ...UNTRUSTED_MARKDOWN, literalHtml: true };

function detailOf(label: string, value: string): QuestionDetail {
  const quotedChange = QUOTED_CHANGE.exec(value);
  if (quotedChange) return { label, before: quotedChange[1], value: quotedChange[2], quoted: true };
  const parts = value.split(CHANGE_ARROW);
  if (parts.length === 2 && parts[0].trim() && parts[1].trim()) return { label, before: parts[0], value: parts[1] };
  const quoted = QUOTED.exec(value);
  return quoted ? { label, value: quoted[1], quoted: true } : { label, value };
}

/** A quoted text (or a change of one) that closes on the line it opens. */
function closesOnItsLine(value: string): boolean {
  return QUOTED.test(value) || QUOTED_CHANGE.test(value);
}

/**
 * A question written as a title line followed by one fact per line, at least
 * one of them `Label: value` (approval questions, such as scheduled jobs).
 * The last fact may be a quoted text over several lines, blank ones included
 * (a scheduled job's full prompt): it opens with “ and runs to the closing ”
 * that ends the question. Returns null for any other shape, including text
 * separated by a blank line (a message to approve, see sendMessageOf).
 */
export function questionLayout(text: string): { title: string; details: QuestionDetail[] } | null {
  const raw = text.split('\n');
  const lines = raw.map((line) => line.trim());
  if (lines.length < 2 || !lines[0]) return null;
  const details: QuestionDetail[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) return null;
    // Code (including `key: value` inside it) belongs to the Markdown body,
    // not the approval's label/value list. Quoted prompts are consumed below.
    if (CODE_FENCE_LINE.test(line)) return null;
    const match = DETAIL_LINE.exec(line);
    if (!match) {
      details.push({ value: line });
      continue;
    }
    const label = match[1].trim();
    const rest = i + 1 < lines.length && match[2].startsWith('“')
      ? [match[2], ...raw.slice(i + 1).map((l) => l.replace(/\s+$/, ''))].join('\n').trimEnd()
      : null;
    // A quoted text that does not close on its line, or that holds a blank
    // line, takes the rest of the question; its own indentation stays.
    if (rest !== null && rest.endsWith('”') && (!closesOnItsLine(match[2]) || lines.slice(i + 1).some((l) => !l))) {
      const block = detailOf(label, rest);
      if (block.quoted) {
        details.push(block);
        break;
      }
    }
    details.push(detailOf(label, match[2]));
  }
  if (!details.some((detail) => detail.label)) return null;
  return { title: lines[0], details };
}

/** A long text shows this many lines until the user opens it. */
const CLAMP_LINES = 6;
/** Texts with more lines, or more characters, than this start collapsed. */
const CLAMP_CHARS = 360;

/** A scheduled job's prompt, on the card that approves it, shows half of that (owner 2027-01-01). */
const BRIEF_LINES = 3;
const BLANK_LINES = /\n(?:[^\S\n]*\n)+/g;

function isLongText(text: string, lines: number): boolean {
  return text.length > CLAMP_CHARS * (lines / CLAMP_LINES) || text.split('\n').length > lines;
}

/**
 * A fact's value. A long one (a full prompt) starts collapsed to a few lines
 * with a toggle under it; the toggle goes away when the text already fits.
 * `brief` shuts it to fewer lines and spends none of them on blank ones;
 * opened, the text is as written.
 * `onResize` tells the card its height changed.
 */
function DetailText({ text, className, as: Tag = 'span', brief = false, focusable, onResize }: {
  text: string;
  className: string;
  as?: 'span' | 'del' | 'ins';
  brief?: boolean;
  focusable: boolean;
  onResize?: () => void;
}) {
  const lines = brief ? BRIEF_LINES : CLAMP_LINES;
  const long = isLongText(text, lines);
  const shut = brief ? text.replace(BLANK_LINES, '\n') : text;
  const [open, setOpen] = useState(false);
  const [fits, setFits] = useState(false);
  const ref = useRef<HTMLElement | null>(null);
  const mounted = useRef(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!long || open || !el) return;
    const measure = () => {
      if (el.clientHeight > 0) setFits(el.scrollHeight <= el.clientHeight + 1);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [long, open]);

  useLayoutEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    onResize?.();
  }, [open, fits, onResize]);

  if (!long) return <Tag className={className}>{text}</Tag>;
  const lineCount = text.split('\n').length;
  return (
    <span className="ask-clamp">
      <Tag
        ref={(el: HTMLElement | null) => { ref.current = el; }}
        className={`${className} ask-clamp-text${open ? '' : ' is-clamped'}`}
        style={open ? undefined : { WebkitLineClamp: lines, lineClamp: lines }}
      >
        {open ? text : shut}
      </Tag>
      {(open || !fits || shut !== text) && (
        <button
          type="button"
          className="ask-clamp-toggle"
          aria-expanded={open}
          tabIndex={focusable ? 0 : -1}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? 'Show less' : lineCount > 1 ? `Show all ${lineCount} lines` : 'Show all'}
        </button>
      )}
    </span>
  );
}

/** Beyond this many characters a change stacks its two values instead of one line. */
const INLINE_CHANGE_MAX = 56;

/**
 * A changed fact: the old value struck through and quiet, the new one in full.
 * Short values read on one line (`hourly → daily`); long facts stack as Was / Now.
 * Quoted text changes use ApprovalTextDiff.
 */
function ChangeValue({ before, after, focusable, onResize }: {
  before: string;
  after: string;
  focusable: boolean;
  onResize?: () => void;
}) {
  const stacked = before.length + after.length > INLINE_CHANGE_MAX;
  if (!stacked) {
    return (
      <span className="ask-card-detail-value ask-change">
        <del className="ask-change-before">{before}</del>
        <span className="ask-change-arrow" aria-hidden>→</span>
        <ins className="ask-change-after">{after}</ins>
      </span>
    );
  }
  return (
    <span className="ask-card-detail-value ask-change is-stacked">
      <span className="ask-change-row">
        <span className="ask-change-tag">Was</span>
        <DetailText as="del" className="ask-change-before" text={before} focusable={focusable} onResize={onResize} />
      </span>
      <span className="ask-change-row">
        <span className="ask-change-tag">Now</span>
        <DetailText as="ins" className="ask-change-after" text={after} focusable={focusable} onResize={onResize} />
      </span>
    </span>
  );
}

const SEND_MSG_HEADER = 'Send msg';
/** The first line of Michi's own send-to-thread approval (backend threadMessageTool.ts). */
const SEND_MSG_LINE = /^Send this message to "(.+)"(?: in (.+))?\?$/;

interface SendMessageApproval {
  /** `Send this message to "<title>"[ in <workspace>]?` */
  title: string;
  /** The approval's one-line notes (how the target runs, why it asks), one a line. */
  notes: string;
  to: string;
  where?: string;
  /** The message as it will be sent. */
  message: string;
}

/**
 * Michi's own approval of a message to another thread (send_to_thread,
 * threadMessageTool.ts): its "Send msg" header, `Send this message to
 * "<title>"[ in <workspace>]?`, its notes, a blank line and the message as it
 * will be sent. Only that question is a message: any other question with
 * blank lines reads as a question.
 */
function sendMessageOf(text: string, header?: string): SendMessageApproval | null {
  if (header !== SEND_MSG_HEADER) return null;
  const at = text.indexOf('\n\n');
  if (at < 0) return null;
  const [first = '', ...notes] = text.slice(0, at).split('\n');
  const match = SEND_MSG_LINE.exec(first.trim());
  const message = text.slice(at + 2);
  if (!match || !message.trim()) return null;
  return {
    title: first.trim(),
    notes: notes.map((line) => line.trim()).filter(Boolean).join('\n'),
    to: match[1],
    ...(match[2] ? { where: match[2] } : {}),
    message,
  };
}

/** A question longer than this with no ask to lead with reads as prose, not as a title. */
const PROSE_MIN_CHARS = 120;

/** How a question reads, first match wins (see QuestionBody). */
type QuestionShape =
  | { kind: 'facts'; title: string; details: QuestionDetail[] }
  | ({ kind: 'message' } & SendMessageApproval)
  | { kind: 'markdown' }
  | { kind: 'ask'; ask: string; context: string }
  | { kind: 'prose' }
  | { kind: 'title' };

function questionShapeOf(text: string, header?: string): QuestionShape {
  const layout = questionLayout(text);
  if (layout) return { kind: 'facts', ...layout };
  const message = sendMessageOf(text, header);
  if (message) return { kind: 'message', ...message };
  if (CODE_FENCE_LINE.test(text)) return { kind: 'markdown' };
  const split = askOf(text);
  if (split) return { kind: 'ask', ...split };
  return { kind: text.trim().length > PROSE_MIN_CHARS ? 'prose' : 'title' };
}

/** What names a question's options to assistive tech: its title line or ask, else the question. */
function questionName(text: string, shape: QuestionShape): string {
  switch (shape.kind) {
    case 'facts':
    case 'message': return shape.title;
    case 'ask': return shape.ask;
    default: return text;
  }
}

/** How a question's title reads: bold where it is one, as prose or Markdown where the whole question stands there. */
const TITLE_CLASS: Partial<Record<QuestionShape['kind'], string>> = { markdown: 'ask-card-qtext ask-card-qmarkdown', prose: 'ask-card-qprose' };

/**
 * What a question's card is headed with: an approval's title line, a long
 * question's ask, else the whole question (fenced code as Markdown, a long
 * text with no ask as prose).
 */
function QuestionTitle({ text, shape }: { text: string; shape: QuestionShape }) {
  switch (shape.kind) {
    case 'facts':
    case 'message': return shape.title;
    case 'markdown': return <MarkdownContent text={text} className={TERM_PROSE_CLASS} style={INHERIT_PROSE_STYLE} features={QUESTION_MARKDOWN} />;
    default: return <InlineMarkdownParagraphs text={shape.kind === 'ask' ? shape.ask : text} />;
  }
}

/** What a question says under its title: an approval's facts, the whole message Michi asks to send, a long question's context. */
function QuestionBody({ shape, focusable, onResize }: {
  shape: QuestionShape;
  focusable: boolean;
  onResize?: () => void;
}) {
  switch (shape.kind) {
    case 'facts': return (
      <div className="ask-card-details">
        {shape.details.map((detail, i) => detail.label ? detail.quoted && detail.before !== undefined ? (
          <div key={i} className="ask-card-detail is-diff">
            <ApprovalTextDiff label={detail.label} before={detail.before} after={detail.value} />
          </div>
        ) : (
          <div key={i} className={`ask-card-detail${detail.quoted ? ' is-quoted' : ''}`}>
            <span className="ask-card-detail-label">{detail.label}</span>
            {detail.before === undefined ? (
              <DetailText className="ask-card-detail-value" text={detail.value} focusable={focusable} onResize={onResize} />
            ) : (
              <ChangeValue
                before={detail.before}
                after={detail.value}
                focusable={focusable}
                onResize={onResize}
              />
            )}
          </div>
        ) : (
          <div key={i} className="ask-card-detail is-note">{detail.value}</div>
        ))}
      </div>
    );
    case 'message': return (
      <>
        {shape.notes && <QuestionContext text={shape.notes} focusable={focusable} onResize={onResize} />}
        {/* What the user approves is exactly what the other thread gets: never folded. */}
        <div className="ask-card-msg">
          <div className="ask-card-msg-to">To <b>{shape.to}</b>{shape.where && <> in {shape.where}</>}</div>
          <div className="ask-card-msg-body">
            <MarkdownContent text={shape.message} className={TERM_PROSE_CLASS} style={INHERIT_PROSE_STYLE} features={QUESTION_MARKDOWN} />
          </div>
        </div>
      </>
    );
    case 'ask': return <QuestionContext text={shape.context} focusable={focusable} onResize={onResize} />;
    default: return null;
  }
}

/** The question, on the chat cards' head (CardHead). */
function QuestionHead({ text, shape }: { text: string; shape: QuestionShape }) {
  return <CardHead waiting title={<QuestionTitle text={text} shape={shape} />} titleClass={TITLE_CLASS[shape.kind] ?? 'ask-card-qtitle'} />;
}

/**
 * A button label that keeps its width when it changes (ST-13): every label
 * the button can show sits in one grid cell, the others unseen and unread.
 */
function KeptLabel({ label, labels }: { label: string; labels: readonly string[] }) {
  return (
    <span className="ask-card-btn-label">
      {[...new Set([label, ...labels])].map((each) => (
        <span key={each} data-on={each === label ? '' : undefined} aria-hidden={each === label ? undefined : true}>{each}</span>
      ))}
    </span>
  );
}

const SENDING_LABEL = 'Sending…';
const SKIPPING_LABEL = 'Skipping…';

/** Delay between picking a single-select option and auto-advancing to the next question. */
const ADVANCE_MS = 320;
/** Horizontal gap between questions in the sliding track. Must match `.ask-track` CSS. */
const TRACK_GAP = 28;

// --- Answered → receipt hand-off ---------------------------------------------
// Answering does not wait for anything: the answer is sent at once and the live
// card marks it (the chosen options take an accent fill, the others fade). The
// receipt replaces the card when the store resolves the request, which is a
// different component (MessageBlock swaps them), so the live card leaves a
// hand-off behind: its height, when the answer was sent, and a frozen copy of
// itself taken as it unmounts. The receipt (in the same commit) finishes the
// marking on that copy, fades it out and collapses from the card's height,
// instead of popping in as if a new question had arrived. Receipts with no
// fresh hand-off (history, remounts, answered elsewhere) render settled.
//
// The copy is visual only: inert, aria-hidden, without labels, and its text
// is drawn as generated content (UserInputBanner.css), so text lookups (find
// in page, Testing Library, Playwright getByText) see the receipt alone.

/** The live card's entrance curve (was `ask-card-in`). */
const ASK_EASE = EASE.out;
/** Strength of the chosen option's accent fill (the alert bar's 12% tint). */
const FILL_OPACITY = 0.12;
/** The chosen option fills over 120ms while the others fade over 100ms. */
const FILL_S = 0.12;
/** The receipt takes over this long after the answer was sent. */
const MARK_S = 0.14;
/** The receipt: the card collapses over 220ms, the old content leaves over 80ms. */
const COLLAPSE_S = 0.22;
const GHOST_OUT_S = 0.08;
const RECEIPT_IN_S = 0.16;
/** Without a send result to wait on, give the card back after this long. */
const ANSWER_REVERT_MS = 3000;
/** How long after sending a receipt may still take over from the live card. */
const HANDOFF_TTL_MS = 10_000;
/** The copy is taken in the commit that mounts the receipt; older ones are stale. */
const GHOST_FRESH_MS = 250;
const GHOST_TEXT_ATTR = 'data-ask-ghost-text';
/** Attributes that would make the copy findable by label, placeholder, id or test id. */
const GHOST_STRIPPED_ATTRS = ['id', 'aria-live', 'aria-label', 'aria-labelledby', 'aria-describedby', 'title', 'placeholder', 'data-testid'];

interface AskHandoff {
  /** Live card's border-box height when the answer was sent. */
  height: number;
  sentAt: number;
  /** Frozen copy of the live card, taken as it unmounted. */
  ghost?: HTMLElement;
  capturedAt?: number;
}

const handoffs = new Map<string, AskHandoff>();

/** One conversation's request: the pane it sits in (`[data-node-id]`) plus the request. */
function handoffKey(el: Element, userInput: Pick<UserInputRequest, 'requestId' | 'interactionId'>): string {
  const scope = el.closest('[data-node-id]')?.getAttribute('data-node-id') ?? '';
  return `${scope}|${userInput.interactionId ?? `request:${userInput.requestId}`}`;
}

function recordHandoff(key: string, height: number) {
  const now = Date.now();
  for (const [k, entry] of handoffs) if (now - entry.sentAt > HANDOFF_TTL_MS) handoffs.delete(k);
  if (height > 0) handoffs.set(key, { height, sentAt: now });
  else handoffs.delete(key);
}

/** A copy of the live card that can sit over the receipt without being a live layer or findable text. */
function freezeCard(card: HTMLElement, height: number): HTMLElement {
  // motion runs the fades on WAAPI and writes the inline value only when an
  // animation finishes; commit what is on screen so the copy starts from it.
  if (typeof card.getAnimations === 'function') {
    for (const animation of card.getAnimations({ subtree: true })) {
      try { animation.commitStyles(); } catch { /* target not rendered */ }
    }
  }
  const look = getComputedStyle(card);
  const ghost = card.cloneNode(true) as HTMLElement;
  // Not an `.ask-card`: lookups for the live card in tests
  // must not find it. Its own box comes from the card's computed style.
  ghost.className = 'ask-card-ghost';
  ghost.setAttribute('aria-hidden', 'true');
  ghost.setAttribute('inert', '');
  ghost.removeAttribute('data-answering');
  for (const attr of GHOST_STRIPPED_ATTRS) {
    ghost.removeAttribute(attr);
    for (const el of ghost.querySelectorAll(`[${attr}]`)) el.removeAttribute(attr);
  }
  const walker = document.createTreeWalker(ghost, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node as Text);
  for (const text of texts) {
    if (!text.data.trim()) continue;
    const drawn = document.createElement('span');
    drawn.setAttribute(GHOST_TEXT_ATTR, text.data);
    text.replaceWith(drawn);
  }
  Object.assign(ghost.style, {
    position: 'absolute', top: '0', left: '0', right: '0', height: `${height}px`, margin: '0',
    boxSizing: 'border-box', overflow: 'hidden', zIndex: '1', pointerEvents: 'none',
    display: look.display, flexDirection: look.flexDirection, gap: look.gap, padding: look.padding,
    borderRadius: look.borderRadius, backgroundColor: look.backgroundColor,
    opacity: '1', transform: 'none', animation: 'none', boxShadow: 'none',
  });
  return ghost;
}

function captureGhost(key: string, card: HTMLElement) {
  const entry = handoffs.get(key);
  if (!entry) return;
  entry.ghost = freezeCard(card, entry.height);
  entry.capturedAt = Date.now();
  // Unclaimed (the card left for another reason): let the copy go.
  setTimeout(() => { if (handoffs.get(key) === entry) handoffs.delete(key); }, GHOST_FRESH_MS);
}

interface HandoffClaim {
  entry: AskHandoff & { ghost: HTMLElement };
  /** Seconds of the live card's marking still to play. */
  delay: number;
}

/**
 * Take this receipt's hand-off. Only the first claimant gets it; a stale one
 * (sent too long ago, or copied in an earlier commit because the card left
 * for another reason) is dropped with its copy.
 */
function takeHandoff(key: string): HandoffClaim | null {
  const entry = handoffs.get(key);
  if (!entry) return null;
  handoffs.delete(key);
  const now = Date.now();
  const { ghost, capturedAt } = entry;
  if (!ghost || capturedAt === undefined || now - capturedAt > GHOST_FRESH_MS || now - entry.sentAt > HANDOFF_TTL_MS) return null;
  return { entry: { ...entry, ghost }, delay: Math.max(0, MARK_S - (now - entry.sentAt) / 1000) };
}

/**
 * The hand-off itself, on the receipt's settled DOM. Returns its cleanup.
 * Under reduced motion the card takes the receipt's height at once and the
 * copy leaves with the live card: only the receipt's fade remains.
 */
function playHandoff(card: HTMLElement, { entry, delay }: HandoffClaim): () => void {
  const { ghost } = entry;
  const body = card.querySelector<HTMLElement>('.ask-card-body');
  if (prefersReducedMotion()) {
    if (!body) return () => {};
    body.style.opacity = '0';
    const reveal = animate(body, { opacity: [0, 1] }, { duration: RECEIPT_IN_S, ease: EASE.out });
    void reveal.then(() => { body.style.opacity = ''; });
    return () => {
      reveal.stop();
      body.style.opacity = '';
    };
  }
  const settledHeight = card.offsetHeight;
  Object.assign(card.style, { position: 'relative', isolation: 'isolate', height: `${entry.height}px` });
  if (body) body.style.opacity = '0';
  card.appendChild(ghost);

  const runs: AnimationPlaybackControls[] = [];
  const fills = ghost.querySelectorAll<HTMLElement>('[data-ask-fill]');
  const fades = ghost.querySelectorAll<HTMLElement>('[data-ask-fade]');
  if (delay > 0 && fills.length) runs.push(animate(fills, { opacity: FILL_OPACITY }, { duration: delay, ease: EASE.out }));
  if (delay > 0 && fades.length) runs.push(animate(fades, { opacity: 0 }, { duration: Math.min(delay, DUR.soft), ease: 'linear' }));
  const out = animate(ghost, { opacity: 0 }, { duration: GHOST_OUT_S, delay, ease: 'linear' });
  void out.then(() => ghost.remove());
  const collapse = animate(card, { height: [`${entry.height}px`, `${settledHeight}px`] }, { duration: COLLAPSE_S, delay, ease: EASE.drawer });
  void collapse.then(() => { card.style.height = ''; });
  runs.push(out, collapse);
  if (body) {
    const reveal = animate(body, { opacity: [0, 1], y: [3, 0] },
      { duration: RECEIPT_IN_S, delay: delay + GHOST_OUT_S, ease: EASE.out });
    void reveal.then(() => { body.style.opacity = ''; body.style.transform = ''; });
    runs.push(reveal);
  }
  return () => {
    for (const run of runs) run.stop();
    ghost.remove();
    Object.assign(card.style, { position: '', isolation: '', height: '' });
    if (body) Object.assign(body.style, { opacity: '', transform: '' });
  };
}

/**
 * Sending a live card's answer (see the hand-off notes above). `sending`
 * (what was sent: an answer, a skip, an approval's choice) holds from sending
 * until the receipt replaces the card; the ref also stops a second send from
 * Enter or a double click in between. A send that reports failure gives the
 * card back at once; with no result to wait on, a timeout does.
 * `onGone` runs once the card is gone and its answer landed: a card left
 * while its answer is on its way waits for the outcome, and a failed send
 * does not call it.
 */
function useAnswerSender<Kind extends string>(userInput: UserInputRequest, onGone?: () => void) {
  const phone = usePhoneLayout();
  const [sending, setSending] = useState<Kind | null>(null);
  const answeringRef = useRef(false);
  const attemptRef = useRef(0);
  const inFlightRef = useRef(false);
  const fallbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sentKeyRef = useRef<string | null>(null);
  const cardElRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useCallback((el: HTMLDivElement | null) => {
    cardElRef.current = el;
    if (!el) return;
    return () => {
      cardElRef.current = null;
      if (sentKeyRef.current) captureGhost(sentKeyRef.current, el);
    };
  }, []);

  const goneRef = useRef(false);
  const onGoneRef = useRef(onGone);
  useLayoutEffect(() => { onGoneRef.current = onGone; });
  useEffect(() => {
    goneRef.current = false;
    return () => {
      goneRef.current = true;
      if (fallbackTimer.current) clearTimeout(fallbackTimer.current);
      if (answeringRef.current && !inFlightRef.current) onGoneRef.current?.();
    };
  }, []);

  /** Give the card back after attempt `attempt` did not land (ignored once a newer one started). */
  const releaseAnswer = (attempt: number) => {
    if (attempt !== attemptRef.current) return;
    if (fallbackTimer.current) clearTimeout(fallbackTimer.current);
    fallbackTimer.current = null;
    answeringRef.current = false;
    setSending(null);
  };

  const armFallback = (attempt: number) => {
    if (fallbackTimer.current) clearTimeout(fallbackTimer.current);
    fallbackTimer.current = setTimeout(() => {
      fallbackTimer.current = null;
      if (!inFlightRef.current) releaseAnswer(attempt);
    }, ANSWER_REVERT_MS);
  };

  /** Mark the card as answered, leave the receipt its hand-off, and send. */
  const sendAnswer = (kind: Kind, send: () => AnswerResult) => {
    const attempt = ++attemptRef.current;
    answeringRef.current = true;
    setSending(kind);
    const card = cardElRef.current;
    const key = card ? handoffKey(card, userInput) : null;
    sentKeyRef.current = key;
    if (key) recordHandoff(key, card?.offsetHeight ?? 0);
    armFallback(attempt);
    if (!phone && card?.contains(document.activeElement)) focusPaneComposer(card);
    const result = send();
    if (!result || typeof result !== 'object' || typeof result.then !== 'function') return;
    inFlightRef.current = true;
    result.then(
      (outcome) => {
        inFlightRef.current = false;
        if (outcome === false) releaseAnswer(attempt);
        else if (goneRef.current) onGoneRef.current?.();
        else armFallback(attempt); // landed: the receipt should replace the card shortly
      },
      () => {
        inFlightRef.current = false;
        releaseAnswer(attempt);
      },
    );
  };

  return { sending, answeringRef, cardRef, sendAnswer };
}

/** A chosen option hosts its fill behind its own content. */
const FILL_HOST = { position: 'relative', isolation: 'isolate' } as const;

/** The chosen option's accent fill, laid under its content while answering. */
function AnswerFill() {
  return (
    <motion.span
      aria-hidden
      data-ask-fill=""
      style={{ position: 'absolute', inset: 0, zIndex: -1, borderRadius: 'inherit', background: 'var(--term-accent)', pointerEvents: 'none' }}
      initial={{ opacity: 0 }}
      animate={{ opacity: FILL_OPACITY }}
      transition={{ duration: FILL_S, ease: EASE.out }}
    />
  );
}

/** What a question was answered with: the matching answer by id, then by question, then by place. */
function answerFor(userInput: UserInputRequest, q: UserInputRequest['questions'][number], i: number): string {
  const { answers } = userInput;
  return (answers.find(answer => q.id && answer.id === q.id) ?? answers.find(answer => answer.question === q.question) ?? answers[i])?.answer ?? '';
}

/** An answer that is one of the question's options, as the card showed it: without its Recommended mark. */
function shownAnswer(q: UserInputRequest['questions'][number], answer: string): string {
  return q.options.some((option) => option.label === answer) ? recommendedOf(answer).label : answer;
}

/**
 * Each question as the chat cards' answered row (QaRow): a muted check, the
 * question → the answer in full. Nothing answered (skipped, the turn ended,
 * answered in the chat) says so in muted words, after a muted mark. A long
 * question without a header goes by its ask. What is stored of a question has
 * no time, so the row shows none.
 */
function ReceiptBody({ userInput, answeredInChat = false }: { userInput: UserInputRequest; answeredInChat?: boolean }) {
  const { questions, answers } = userInput;
  return questions.map((q, i) => {
    const answer = answers.length ? shownAnswer(q, answerFor(userInput, q, i)) : '';
    const inChat = answeredInChat && !answers.length;
    const quiet = answer ? null
      : !answers.length && userInput.interrupted ? 'Not answered before the turn ended'
        : inChat ? CHAT_BLOCK_STRINGS.answeredInChat : CHAT_BLOCK_STRINGS.skipped;
    // An approval goes by what it acted on; declining it takes the quiet mark, as nothing happened.
    const question = q.approval?.subject || q.header || askOf(q.question)?.ask || q.question;
    const declined = !!q.approval && answer === q.approval.decline;
    return <QaRow key={q.id ?? i} question={question} answer={quiet ?? answer} quiet={!!quiet} mark={inChat ? 'chat' : quiet || declined ? 'none' : 'done'} />;
  });
}

export function ResolvedUserInput({ userInput, answeredInChat = false }: { userInput: UserInputRequest; answeredInChat?: boolean }) {
  const cardRef = useRef<HTMLDivElement>(null);
  /** The claim, once taken: StrictMode re-runs the effect on the same mount. */
  const claimRef = useRef<HandoffClaim | null | undefined>(undefined);
  const { requestId, interactionId } = userInput;

  // Layout effect: the copy is taken while the live card unmounts in this same
  // commit, and the hand-off must be in place before the first paint. Mount
  // only: later renders of the same receipt never replay it.
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    if (claimRef.current === undefined) claimRef.current = takeHandoff(handoffKey(card, { requestId, interactionId }));
    return claimRef.current ? playHandoff(card, claimRef.current) : undefined;
  }, [requestId, interactionId]);

  return (
    <div className="ask-frame">
      <div ref={cardRef} className="ask-card chat-ground ask-resolved">
        <div className="ask-card-body"><ReceiptBody userInput={userInput} answeredInChat={answeredInChat} /></div>
      </div>
    </div>
  );
}

/** A request that is one of Michi's own approvals: one question whose approval names two of its options. */
function approvalOf(userInput: Pick<UserInputRequest, 'questions'>): UserInputApproval | undefined {
  return userInput.questions.length === 1 ? userInput.questions[0].approval : undefined;
}

/**
 * The live card for a request: an approval answers with one press of the
 * choice itself, any other question takes its answers and then Send.
 */
export default function UserInputBanner(props: UserInputBannerProps) {
  const approval = approvalOf(props.userInput);
  if (approval && !props.userInput.resolved) return <ApprovalAsk {...props} approval={approval} />;
  return <QuestionAsk {...props} />;
}

/**
 * Michi's own approval of one action. Its choices are the buttons, in the
 * permission slot's order and weights, on the desktop and the phone (owner
 * 2026-12-23, permissionCopy approvalChoices): the approving one as the
 * primary (danger for a delete), the decline beside it, then any other
 * (send, and stop asking) as small words. None takes the focus.
 * Another message in the chat still answers it as it answers any question
 * (Answered in chat).
 */
function ApprovalAsk({ userInput, onSubmit, readOnly = false, approval }: UserInputBannerProps & { approval: UserInputApproval }) {
  const question = userInput.questions[0];
  const shape = useMemo(() => questionShapeOf(question.question, question.header), [question.question, question.header]);
  const { sending, answeringRef, cardRef, sendAnswer } = useAnswerSender<string>(userInput);
  const enter = useFresh(userInput.receivedAt);
  // A card that was already there when it mounted (hydrated) answers at once.
  const mayAnswer = useApprovalArm(userInput.interactionId ?? userInput.requestId, enter);
  const busy = sending !== null ? true : undefined;
  // Only a scheduled job's approval states facts.
  const states = !!approval.facts?.length;
  const others = question.options.map((option) => option.label).filter((label) => label !== approval.approve && label !== approval.decline);
  const choices = approvalChoices(approval, others).map(({ label, weight }) => {
    const look = permissionWeightLook(weight);
    return { label, variant: look.variant, className: `ask-approval-choice ${look.className}` };
  });

  const choose = (label: string, event: React.MouseEvent) => {
    // Only a single click answers, and not one that lands as the card arrives.
    if (readOnly || answeringRef.current || !mayAnswer(event)) return;
    sendAnswer(label, () => onSubmit([{ ...(question.id !== undefined ? { id: question.id } : {}), question: question.question, answer: label }]));
  };

  return (
    <div className="ask-frame">
      <motion.div
        ref={cardRef}
        className={`ask-card chat-ground ask-approval${states ? ' ask-approval--facts' : ''}`}
        data-answering={busy ? 'true' : undefined}
        initial={enter ? { opacity: 0, y: 6 } : false}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: DUR.decay, ease: ASK_EASE }}
      >
        {drawsApproval(approval)
          ? <CardHead waiting title={<ApprovalTitle approval={approval} />} titleClass="ask-card-qtitle" />
          : <QuestionHead text={question.question} shape={shape} />}
        <CardBody>
          {drawsApproval(approval)
            ? <ApprovalBody approval={approval} folded={approval.body && <DetailText className="ask-card-detail-value" text={approval.body.text} brief={states} focusable />} />
            : <QuestionBody shape={shape} focusable />}
          {!readOnly && (
            <div className="ask-card-footer">
              {approval.note && drawsApproval(approval) && <span className="ask-approval-note" title={approval.note}>{approval.note}</span>}
              <div className="ask-card-actions" role="group" aria-label={approval.subject ? `${approval.verb ?? 'Approve'} ${approval.subject}` : questionName(question.question, shape)}>
                {choices.map(({ label, variant, className }) => {
                  const approving = label === approval.approve;
                  return (
                    <Button
                      key={label}
                      variant={variant}
                      danger={approving && approval.danger}
                      size="decision"
                      className={className}
                      busy={sending === label}
                      busyLabel={`${label}…`}
                      aria-disabled={busy}
                      data-ask-fade={busy && sending !== label ? '' : undefined}
                      onClick={(event) => choose(label, event)}
                    >
                      {label}
                    </Button>
                  );
                })}
              </div>
            </div>
          )}
        </CardBody>
      </motion.div>
    </div>
  );
}

/** What a question card holds before it is sent, by question. */
interface UnsentAnswers {
  currentIdx: number;
  selections: Map<number, Set<string>>;
  otherTexts: Map<number, string>;
  /** Single-select questions whose Other text is kept but not chosen (an option was picked after it). */
  otherOff: Set<number>;
  answered: Set<number>;
  /** What each field question's control holds; a question not yet touched holds its field's start value. */
  fieldRaws: Map<number, FieldRaw>;
}

const noAnswersYet = (): UnsentAnswers => ({
  currentIdx: 0, selections: new Map(), otherTexts: new Map(), otherOff: new Set(), answered: new Set(), fieldRaws: new Map(),
});

function QuestionAsk({ nodeId, userInput, onSubmit, onSkip, readOnly = false }: UserInputBannerProps) {
  const { questions } = userInput;
  const { prefs } = usePrefs();
  const isMultiQuestion = questions.length > 1;
  const shapes = useMemo(() => questions.map((question) => questionShapeOf(question.question, question.header)), [questions]);
  const [unsent, setUnsent] = useUnsent<UnsentAnswers>(nodeId, `question ${userInput.interactionId ?? userInput.requestId}`, noAnswersYet);
  const { currentIdx, selections, otherTexts, otherOff, answered, fieldRaws } = unsent;
  const { setCurrentIdx, setSelections, setOtherTexts, setOtherOff, setAnswered, setFieldRaws } = useMemo(() => {
    const setter = <K extends keyof UnsentAnswers>(key: K) => (next: SetStateAction<UnsentAnswers[K]>) =>
      setUnsent((was) => ({ ...was, [key]: typeof next === 'function' ? next(was[key]) : next }));
    return {
      setCurrentIdx: setter('currentIdx'), setSelections: setter('selections'), setOtherTexts: setter('otherTexts'),
      setOtherOff: setter('otherOff'), setAnswered: setter('answered'), setFieldRaws: setter('fieldRaws'),
    };
  }, [setUnsent]);

  // --- sliding-track measurements (horizontal slide, viewport height follows) ---
  const viewportRef = useRef<HTMLDivElement>(null);
  const questionRefs = useRef<(HTMLDivElement | null)[]>([]);
  const measuredRef = useRef(false);
  const advanceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusAfterStep = useRef(false);
  const [qWidth, setQWidth] = useState<number | undefined>(undefined);
  const [viewH, setViewH] = useState<number | undefined>(undefined);
  /** Bumped when a question's own content changes height (a long fact opened or closed). */
  const [contentTick, bumpContent] = useReducer((n: number) => n + 1, 0);
  const [slideAnim, setSlideAnim] = useState(false);

  const { sending, answeringRef, cardRef, sendAnswer } = useAnswerSender<'submit' | 'skip'>(userInput, () => setUnsent(undefined));
  const answering = sending !== null;
  // Sent, its answers are the receipt's; a failed send gives the card back with them (releaseAnswer).
  const { resolved } = userInput;
  useEffect(() => { if (resolved) setUnsent(undefined); }, [resolved, setUnsent]);

  // Only a request that just arrived plays its entrance; hydrated ones (no
  // stamp) and remounts render settled.
  const enter = useFresh(userInput.receivedAt);

  const safeIdx = Math.min(currentIdx, Math.max(questions.length - 1, 0));

  // Deterministic X offset: every question is locked to the viewport width, so
  // the active question sits at idx * (width + gap). Computed at render time —
  // no DOM reads, so it can never go stale (a previous version measured
  // offsetLeft inside a ResizeObserver callback whose closure captured the
  // mount-time step index; the height transition itself fired the observer and
  // snapped the track back to question 1 while question 2 held the opacity).
  const trackX = qWidth && qWidth > 0 ? safeIdx * (qWidth + TRACK_GAP) : 0;

  // Lock each question to the viewport width. Panes are user-resizable, so a
  // ResizeObserver (not window resize) keeps the track aligned. Only react to
  // WIDTH changes: our own height animation resizes the viewport too, and
  // responding to that would loop.
  useLayoutEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const measure = () => setQWidth(vp.clientWidth > 2 ? vp.clientWidth - 2 : undefined);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    let lastW = vp.clientWidth;
    const ro = new ResizeObserver(() => {
      if (vp.clientWidth === lastW) return;
      lastW = vp.clientWidth;
      measure();
    });
    ro.observe(vp);
    return () => ro.disconnect();
  }, []);

  // Measure the active question's height whenever the step, the locked width,
  // or content that can change wrapping or height does. Runs after commit, so the
  // width lock is already applied to the DOM.
  useLayoutEffect(() => {
    const item = questionRefs.current[safeIdx];
    if (!item) return;
    if (focusAfterStep.current) {
      focusAfterStep.current = false;
      (item.querySelector<HTMLElement>('.ask-card-options') ?? item).focus();
    }
    setViewH(item.offsetHeight + 2);
    if (!measuredRef.current) {
      measuredRef.current = true;
      const reduce = prefersReducedMotion(prefs.reduceMotion);
      // Enable transitions only after the first paint-ready measure so the
      // initial layout doesn't animate from empty.
      if (!reduce) setSlideAnim(true);
    }
  }, [safeIdx, qWidth, questions, selections, otherTexts, fieldRaws, contentTick]);

  // Fields and Markdown can grow after their lazy content loads, and the
  // tiles reflow where the card's width crosses a column step: follow the
  // active question's height. The question's height is its content's; the
  // viewport's own does not feed back.
  useLayoutEffect(() => {
    const item = questionRefs.current[safeIdx];
    if (!item || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setViewH(item.offsetHeight + 2));
    ro.observe(item);
    return () => ro.disconnect();
  }, [safeIdx]);

  useEffect(() => () => {
    if (advanceTimer.current) clearTimeout(advanceTimer.current);
  }, []);

  const q = questions[safeIdx];

  const currentSelections = selections.get(safeIdx) ?? new Set<string>();

  const markAnswered = useCallback((idx: number) => {
    setAnswered(prev => {
      const next = new Set(prev);
      next.add(idx);
      return next;
    });
  }, [setAnswered]);

  const goToStep = useCallback((next: number) => {
    if (answeringRef.current) return;
    if (advanceTimer.current) clearTimeout(advanceTimer.current);
    setCurrentIdx(Math.min(Math.max(next, 0), questions.length - 1));
  }, [questions.length, answeringRef, setCurrentIdx]);

  // In a single-select question Other and the listed options are mutually
  // exclusive. Picking an option turns Other off but keeps its text, so
  // clicking or typing in Other chooses it again (and drops the pick). A
  // multiSelect question may combine them.
  const chooseOther = useCallback((idx: number) => {
    // The pick may still be waiting to advance; choosing Other replaces it.
    if (advanceTimer.current) clearTimeout(advanceTimer.current);
    setOtherOff(prev => {
      if (!prev.has(idx)) return prev;
      const next = new Set(prev);
      next.delete(idx);
      return next;
    });
    setSelections(prev => {
      if (!prev.get(idx)?.size) return prev;
      const next = new Map(prev);
      next.delete(idx);
      return next;
    });
  }, [setOtherOff, setSelections]);

  const toggleOption = useCallback((label: string) => {
    if (readOnly || !q || answeringRef.current) return;
    if (!q.multiSelect) {
      setOtherOff(prev => {
        if (prev.has(safeIdx)) return prev;
        const next = new Set(prev);
        next.add(safeIdx);
        return next;
      });
    }
    setSelections(prev => {
      const next = new Map(prev);
      const set = new Set(prev.get(safeIdx) ?? []);
      if (q.multiSelect) {
        if (set.has(label)) set.delete(label);
        else set.add(label);
      } else {
        set.clear();
        set.add(label);
      }
      next.set(safeIdx, set);
      return next;
    });
    markAnswered(safeIdx);
    // Single-select: slide to the next question after a beat (AICSS behavior).
    if (!q.multiSelect && safeIdx < questions.length - 1) {
      if (advanceTimer.current) clearTimeout(advanceTimer.current);
      advanceTimer.current = setTimeout(() => {
        focusAfterStep.current = !!viewportRef.current?.contains(document.activeElement);
        setCurrentIdx(idx => Math.min(idx + 1, questions.length - 1));
      }, ADVANCE_MS);
    }
  }, [safeIdx, q, questions.length, readOnly, markAnswered, answeringRef, setOtherOff, setSelections, setCurrentIdx]);

  const setOtherText = useCallback((text: string) => {
    if (answeringRef.current) return;
    setOtherTexts(prev => {
      const next = new Map(prev);
      next.set(safeIdx, text);
      return next;
    });
    if (!text.trim()) return;
    if (!q?.multiSelect) chooseOther(safeIdx);
    markAnswered(safeIdx);
  }, [safeIdx, q, chooseOther, markAnswered, answeringRef, setOtherTexts]);

  /** Other's text, when it is part of question `idx`'s answer. */
  const otherAnswer = (idx: number): string => (otherOff.has(idx) ? '' : (otherTexts.get(idx) ?? '').trim());

  const fieldRaw = (idx: number): FieldRaw => {
    const field = questions[idx]?.field;
    return fieldRaws.has(idx) ? fieldRaws.get(idx)! : field ? blankValue(field) : null;
  };

  const setFieldRaw = (idx: number, value: FieldRaw) => {
    if (readOnly || answeringRef.current) return;
    setFieldRaws(prev => new Map(prev).set(idx, value));
    markAnswered(idx);
  };

  /** A field question that cannot be sent yet: required, and empty. */
  const fieldMissing = (idx: number): boolean => {
    const field = questions[idx]?.field;
    return !!field && isMissing(field, answerOf(field, fieldRaw(idx)));
  };

  const buildAnswer = (idx: number): string => {
    const field = questions[idx]?.field;
    if (field) return formFieldValueText(field, answerOf(field, fieldRaw(idx)));
    const sel = selections.get(idx) ?? new Set<string>();
    const other = otherAnswer(idx);
    const parts = [...sel];
    if (other) parts.push(other);
    return parts.join(', ');
  };

  const handleSubmit = () => {
    if (answeringRef.current) return;
    if (advanceTimer.current) clearTimeout(advanceTimer.current);
    markAnswered(safeIdx);
    const answers: UserInputAnswer[] = questions.map((question, idx) => ({
      ...(question.id !== undefined ? { id: question.id } : {}),
      question: question.question,
      answer: buildAnswer(idx),
      ...(question.field ? { value: answerOf(question.field, fieldRaw(idx)) } : {}),
    }));
    sendAnswer('submit', () => onSubmit(answers));
  };

  const handleSkip = () => {
    if (answeringRef.current) return;
    if (advanceTimer.current) clearTimeout(advanceTimer.current);
    sendAnswer('skip', onSkip);
  };

  if (userInput.resolved) {
    return <ResolvedUserInput userInput={userInput} />;
  }
  if (!q) return null;

  const isLastQuestion = safeIdx === questions.length - 1;
  // A field question is ready once nothing required is missing: an optional one may go empty.
  const hasSelection = q.field ? !fieldMissing(safeIdx) : currentSelections.size > 0 || otherAnswer(safeIdx).length > 0;
  const requiredFieldMissing = questions.some((_, idx) => fieldMissing(idx));
  /** While the answer is on its way, the controls say so to AT (they ignore input). */
  const busy = answering ? true : undefined;
  const skipLabel = isMultiQuestion ? 'Skip all' : 'Skip';
  const primaryLabel = !isLastQuestion ? 'Next'
    : isMultiQuestion ? 'Send all'
    : q.multiSelect && currentSelections.size > 0 ? `Send (${currentSelections.size})` : 'Send';
  // Every label the primary can show here, the widest count included, so it keeps one width.
  const primaryLabels = [
    ...(isMultiQuestion ? ['Next', 'Send all'] : q.multiSelect ? ['Send', `Send (${q.options.length})`] : ['Send']),
    SENDING_LABEL,
  ];

  const handleOptionKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (readOnly || answeringRef.current || event.defaultPrevented || event.repeat
      || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || isImeComposing(event)
      || (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]'))) return;

    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-ask-choice]'));
    if (/^[1-9]$/.test(event.key)) {
      const index = Number(event.key) - 1;
      if (!rows[index]) return;
      event.preventDefault();
      event.stopPropagation();
      if (q.options[index]) {
        toggleOption(q.options[index].label);
        // Keyboard picks wait for Next, so focus cannot slide into an inert question.
        if (advanceTimer.current) clearTimeout(advanceTimer.current);
      } else if (!q.multiSelect && (otherTexts.get(safeIdx) ?? '').trim()) {
        chooseOther(safeIdx);
      }
      rows[index].focus();
    } else if (MOVE_KEYS[event.key]) {
      // Tiles wrap into columns, so every arrow walks them in reading order.
      event.preventDefault();
      event.stopPropagation();
      const step = MOVE_KEYS[event.key];
      const at = rows.indexOf(document.activeElement as HTMLElement);
      const next = at < 0 ? (step > 0 ? 0 : rows.length - 1)
        : (at + step + rows.length) % rows.length;
      rows[next]?.focus();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      const primary = event.currentTarget.closest('.ask-card')?.querySelector<HTMLButtonElement>('.ask-card-submit');
      if (primary && !primary.disabled) {
        focusAfterStep.current = !isLastQuestion;
        primary.click();
      }
    }
  };

  return (
    <div className="ask-frame">
      <motion.div
        ref={cardRef}
        className="ask-card chat-ground ask-question-card"
        data-answering={answering ? 'true' : undefined}
        initial={enter ? { opacity: 0, y: 6 } : false}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: DUR.decay, ease: ASK_EASE }}
      >
        <div
          ref={viewportRef}
          className="ask-viewport"
          style={viewH != null ? { height: viewH } : undefined}
          data-animate={slideAnim ? 'true' : undefined}
          aria-live="polite"
        >
          <div
            className="ask-track"
            style={{ transform: `translate3d(${-trackX}px, 0, 0)` }}
            data-animate={slideAnim ? 'true' : undefined}
          >
            {questions.map((question, qi) => {
              const active = qi === safeIdx;
              const qSelections = selections.get(qi) ?? new Set<string>();
              const qOther = otherTexts.get(qi) ?? '';
              /** Other is part of the answer (its text may be kept while it is off). */
              const otherOn = otherAnswer(qi).length > 0;
              /** Square boxes say that several can be picked. */
              const kind = question.multiSelect ? 'checkbox' : 'radio';
              return (
                <div
                  key={qi}
                  ref={(el) => { questionRefs.current[qi] = el; }}
                  className="ask-question"
                  style={qWidth ? { width: qWidth } : undefined}
                  data-active={active ? 'true' : undefined}
                  aria-hidden={active ? undefined : true}
                  inert={active ? undefined : true}
                  tabIndex={-1}
                >
                  <QuestionHead text={question.question} shape={shapes[qi]} />
                  <CardBody>
                    <QuestionBody shape={shapes[qi]} focusable={active} onResize={bumpContent} />
                    {question.field ? (
                      // Sending tints the field as it tints a chosen option.
                      <div className="ask-card-field" style={answering ? { ...FILL_HOST, pointerEvents: 'none' } : undefined}>
                        {answering && <AnswerFill />}
                        <Suspense fallback={<div className="ask-card-field-pending" aria-hidden />}>
                          <AskFieldControl
                            field={question.field}
                            value={fieldRaw(qi)}
                            onChange={(value) => { if (active) setFieldRaw(qi, value); }}
                            disabled={readOnly || !active}
                            onEnter={() => {
                              if (!isLastQuestion) { if (!fieldMissing(qi)) goToStep(safeIdx + 1); } else if (!requiredFieldMissing) handleSubmit();
                            }}
                          />
                        </Suspense>
                      </div>
                    ) : (
                      <div
                        className="ask-card-options t-cb-tiles"
                        role={question.multiSelect ? 'group' : 'radiogroup'}
                        aria-label={questionName(question.question, shapes[qi])}
                        aria-description={question.multiSelect ? CHAT_BLOCK_STRINGS.pickAny : undefined}
                        style={tileStyle(question.options.length + 1)}
                        tabIndex={active && !readOnly ? 0 : -1}
                        onKeyDown={(event) => { if (active) handleOptionKey(event); }}
                      >
                        {question.options.map((opt) => {
                          const chosen = qSelections.has(opt.label);
                          const fading = answering && !chosen;
                          // Shown without its Recommended mark; the answer sent is the label as written.
                          const shown = recommendedOf(opt.label);
                          return (
                            <motion.button
                              key={opt.label}
                              type="button"
                              role={question.multiSelect ? 'checkbox' : 'radio'}
                              aria-checked={chosen}
                              tabIndex={active ? 0 : -1}
                              className="t-cb-opt ask-card-opt"
                              data-on={chosen ? '' : undefined}
                              data-ask-choice=""
                              onClick={() => { if (active) toggleOption(opt.label); }}
                              disabled={readOnly}
                              aria-disabled={busy}
                              data-ask-fade={fading ? '' : undefined}
                              style={answering ? (chosen ? FILL_HOST : { pointerEvents: 'none' }) : undefined}
                              initial={false}
                              animate={{ opacity: fading ? 0 : 1 }}
                              transition={{ duration: DUR.soft, ease: 'linear' }}
                            >
                              {answering && chosen && <AnswerFill />}
                              <span className="t-cb-ind" data-kind={kind} aria-hidden="true" />
                              <span className="t-cb-opt__text">
                                <span>
                                  <span className="ask-card-opt-name"><InlineMarkdownParagraphs text={shown.label} /></span>
                                  {shown.recommended && <span className="t-cb-rec">{CHAT_BLOCK_STRINGS.recommended}</span>}
                                </span>
                                {opt.description && <span className="t-cb-opt__desc ask-card-opt-desc"><InlineMarkdownParagraphs text={opt.description} /></span>}
                              </span>
                            </motion.button>
                          );
                        })}
                        <motion.div
                          className="t-cb-opt t-cb-own ask-card-opt-other"
                          data-on={otherOn ? '' : undefined}
                          onClick={(e) => {
                            if (!active) return;
                            (e.currentTarget.querySelector('input') as HTMLInputElement | null)?.focus();
                            if (!readOnly && !answeringRef.current && !question.multiSelect && qOther.trim()) chooseOther(qi);
                          }}
                          data-ask-fade={answering && !otherOn ? '' : undefined}
                          style={answering ? (otherOn ? FILL_HOST : { pointerEvents: 'none' }) : undefined}
                          initial={false}
                          animate={{ opacity: answering && !otherOn ? 0 : 1 }}
                          transition={{ duration: DUR.soft, ease: 'linear' }}
                        >
                          {answering && otherOn && <AnswerFill />}
                          {/* With no options there is nothing to pick between: only the box to type in. */}
                          {question.options.length > 0 && <span className="t-cb-ind" data-kind={kind} aria-hidden="true" />}
                          <input
                            type="text"
                            className="t-cb-own__input"
                            // With no options this is the whole answer, not an alternative.
                            placeholder={question.options.length ? 'Other…' : 'Type your answer…'}
                            aria-label={question.options.length ? 'Other' : 'Answer'}
                            data-ask-choice=""
                            value={qOther}
                            tabIndex={active ? 0 : -1}
                            onChange={(e) => { if (active) setOtherText(e.target.value); }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !e.shiftKey && !isImeComposing(e)) {
                                e.preventDefault();
                                if (isLastQuestion) handleSubmit();
                                else {
                                  focusAfterStep.current = true;
                                  goToStep(safeIdx + 1);
                                }
                              }
                            }}
                            disabled={readOnly}
                            aria-disabled={busy}
                          />
                        </motion.div>
                      </div>
                    )}
                  </CardBody>
                </div>
              );
            })}
          </div>
        </div>

        {!readOnly && (
          <CardBody>
            <div className="ask-card-footer">
              {isMultiQuestion && (
                <div className="ask-card-steps">
                  <span className="ask-card-count">{safeIdx + 1} / {questions.length}</span>
                  <button type="button" className="t-icon-btn ask-nav-arrow" aria-label="Previous question" aria-disabled={busy}
                    onClick={() => goToStep(safeIdx - 1)} disabled={safeIdx === 0}>‹</button>
                  <button type="button" className="t-icon-btn ask-nav-arrow" aria-label="Next question" aria-disabled={busy}
                    onClick={() => goToStep(safeIdx + 1)} disabled={isLastQuestion}>›</button>
                </div>
              )}
              <div className="ask-card-actions">
                <button type="button" className="ui-btn ui-btn--ghost ui-btn--decision ask-card-skip" onClick={handleSkip} aria-disabled={busy} aria-busy={busy}>
                  <KeptLabel label={sending === 'skip' ? SKIPPING_LABEL : skipLabel} labels={[skipLabel, SKIPPING_LABEL]} />
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn--primary ui-btn--decision ask-card-submit"
                  aria-disabled={busy}
                  aria-busy={busy}
                  onClick={isLastQuestion ? handleSubmit : () => goToStep(safeIdx + 1)}
                  disabled={isLastQuestion ? (!hasSelection && !answered.size) || requiredFieldMissing : !hasSelection}
                >
                  <KeptLabel label={sending === 'submit' ? SENDING_LABEL : primaryLabel} labels={primaryLabels} />
                </button>
              </div>
            </div>
          </CardBody>
        )}
      </motion.div>
    </div>
  );
}
