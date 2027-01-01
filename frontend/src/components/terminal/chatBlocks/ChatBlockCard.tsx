import React, { useId } from 'react';
import { motion, type TargetAndTransition } from 'motion/react';
import { DUR, EASE } from '../../../motion/tokens';
import { useHeightSettle } from '../../../motion/useHeightSettle';
import { Button } from '../../ui/controls';
import { HoverTip } from '../../ui/Popover';
import { formatMessageTime } from '../../../lib/messageTime';
import { ChatIcon, StepMarkIcon } from '../icons';
import { WorkRow } from '../WorkRow';
import { CHAT_BLOCK_STRINGS, type ChatBlockStrings } from './chatBlockLocale';
import type { ChatBlockAnswer, ChatCardPhase } from './useChatBlockAnswer';

const RECEIPT_FADE: TargetAndTransition = { opacity: [0, 1], transition: { duration: DUR.enter, ease: EASE.out } };
const SETTLED = { opacity: 1 };

export function CardHandoff({ phase, loading, children }: { phase: ChatCardPhase; loading: boolean; children: React.ReactNode }) {
  const frame = React.useRef<HTMLDivElement>(null);
  const keyboard = React.useRef(false);
  const interactive = (phase === 'waiting' || phase === 'send-failed') && !loading;
  const ended = phase === 'submitted' || phase === 'answered-in-chat' || phase === 'pending' || phase === 'skipped';
  const [previous, setPrevious] = React.useState(interactive);
  const [handoffs, setHandoffs] = React.useState(0);
  if (previous !== interactive) {
    setPrevious(interactive);
    if (previous && ended && !keyboard.current) setHandoffs(handoffs + 1);
  }
  useHeightSettle(frame, String(handoffs));
  const arriving = ended && handoffs > 0 && !keyboard.current;
  return <motion.div ref={frame} initial={false} animate={arriving ? RECEIPT_FADE : SETTLED}
    data-card-handoff={arriving ? '' : undefined}
    onKeyDownCapture={event => { if (event.key === 'Enter' || event.key === ' ') keyboard.current = true; }}
    onPointerDownCapture={() => { keyboard.current = false; }}>
    {children}
  </motion.div>;
}

/**
 * The pieces every chat card is drawn from (owner 2026-12-24): the raised
 * ground (`.chat-ground`) with no frame; a card that waits on the person
 * opens with its title, and what it holds starts at the same edge: the whole
 * card waits, so no mark says so (owner 2027-01-01); an answered, skipped or answered-in-chat card is
 * one row of the same family (WorkRow: a mark, the question → what was
 * answered, the time), a submitted form that row with its answers under it.
 * The card is as wide as the reply; what it holds is laid out by the card's
 * own width (ChatBlocksView.css). Focus moves to the root when an answer
 * settles.
 */
export function CardRoot({ answer, label, labelledBy, describedBy, row, bare, children }: {
  answer: Pick<ChatBlockAnswer, 'phase' | 'busy' | 'rootRef'>;
  /** The card's name when no title on it names it. */
  label?: string;
  labelledBy?: string;
  /** What it says about its answer (the time it was submitted, "Skipped"): read with its name when focus lands on it. */
  describedBy?: string;
  /** A one-row record (answered, skipped, answered in chat, or loading); `stack`, that row with a list under it. */
  row?: boolean | 'stack';
  /** No ground of its own: next-step buttons stand in the reply. */
  bare?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      ref={answer.rootRef}
      className={bare ? 't-cb-card' : 't-cb-card chat-ground'}
      data-phase={answer.phase}
      data-row={row === 'stack' ? 'stack' : row ? '' : undefined}
      data-busy={answer.busy ?? undefined}
      role="group"
      aria-labelledby={labelledBy}
      aria-label={labelledBy ? undefined : label}
      aria-describedby={describedBy}
      aria-busy={answer.busy ? true : undefined}
      tabIndex={-1}
    >
      {children}
    </div>
  );
}

/**
 * The head of a card that has not ended: its title, read after "Needs you"
 * where it waits on the person. A mark stands before it where the card is not
 * simply waiting: a hollow ring where it cannot be answered, the waiting mark
 * on an answer that did not go out (`unsent`). The ask card draws the same
 * one, with a class of its own for a question too long to be a title.
 */
export function CardHead({ waiting, unsent, title, titleId, titleClass = 't-cb-title' }: { waiting: boolean; unsent?: boolean; title: React.ReactNode; titleId?: string; titleClass?: string }) {
  if (waiting && !unsent) {
    return (
      <div className="t-cb-ask">
        <span className="sr-only">{CHAT_BLOCK_STRINGS.needsYou}: </span>
        <span className={titleClass} id={titleId}>{title}</span>
      </div>
    );
  }
  return (
    <WorkRow className="t-cb-head" mark={waiting ? 'waiting' : null} glyph={<StepMarkIcon size="lg" filled={false} />}
      spoken={waiting ? CHAT_BLOCK_STRINGS.needsYou : undefined}>
      <span className={titleClass} id={titleId}>{title}</span>
    </WorkRow>
  );
}

/** What a card holds, from its title's words on; past a mark, at the ground's edge on a narrow card. */
export function CardBody({ children }: { children: React.ReactNode }) {
  return <div className="t-cb-in">{children}</div>;
}

/** When it was submitted, the whole date on hover. */
function SubmittedTime({ at, id, s }: { at: number; id?: string; s: ChatBlockStrings }) {
  const when = new Date(at);
  return (
    <span id={id}>
      <span className="sr-only">{s.submitted} </span>
      <time dateTime={when.toISOString()} title={when.toLocaleString()}>{formatMessageTime(at)}</time>
    </span>
  );
}

/** What a card that ended without an answer of its own says: nothing for a submitted one, the rest in words. */
function endedText(phase: ChatCardPhase, s: ChatBlockStrings): string | undefined {
  return phase === 'skipped' ? s.skipped : phase === 'answered-in-chat' ? s.answeredInChat : undefined;
}

/**
 * A question → its answer, as one row of the ground: a muted check, or for
 * what has no answer a muted dot (the chat's icon where it was answered
 * there) and quiet words. Both wrap, so nothing is cut. The ask card's
 * receipt is these rows too.
 */
export function QaRow({ question, questionId, answerId, answer, detail, quiet, mark, end }: {
  /** None for next-step buttons: the reply's lead-in asks what they answer. */
  question?: string;
  questionId?: string;
  answerId?: string;
  answer?: React.ReactNode;
  /** The answer as it was written, where the row shows it shorter. */
  detail?: string;
  quiet?: boolean;
  /** Null: nothing is known yet. */
  mark: 'done' | 'none' | 'chat' | null;
  end?: React.ReactNode;
}) {
  return (
    <WorkRow className="t-cb-head t-cb-qa" mark={mark === 'done' ? 'done' : mark === 'none' ? 'stopped' : null}
      glyph={mark === 'chat' ? <ChatIcon size="lg" /> : null} spoken="" end={end}>
      {question && <span className="t-cb-row__q" id={questionId}>{question}</span>}
      {question && answer !== undefined && <span className="t-cb-row__sep" aria-hidden="true"> → </span>}
      {answer !== undefined && <span className="t-cb-row__a" data-quiet={quiet ? '' : undefined} id={answerId} title={detail}>{answer}</span>}
    </WorkRow>
  );
}

/**
 * An ended card as one row (QaRow). `result` is the answer of a submitted
 * card, with `detail` as its full text on hover; a skipped one says so, and
 * one the person answered by writing in the chat links to that message.
 */
export function AnswerRow({ answer, s, question, label, result, detail }: {
  answer: ChatBlockAnswer;
  s: ChatBlockStrings;
  /** The card's title, or a long question's ask. */
  question?: string;
  /** The card's name where it has no question. */
  label?: string;
  /** What a submitted card was answered with. */
  result?: React.ReactNode;
  /** The whole answer, where the row shows it shorter. */
  detail?: string;
}) {
  const id = useId();
  const { phase } = answer;
  const submitted = phase === 'submitted';
  const ended = endedText(phase, s);
  const at = submitted ? answer.answer?.at : undefined;
  const described = [(submitted || ended) && `${id}-answer`, at !== undefined && `${id}-time`].filter(Boolean).join(' ') || undefined;
  return (
    <CardRoot answer={answer} labelledBy={question ? `${id}-title` : undefined} label={label} describedBy={described} row>
      <QaRow question={question} questionId={`${id}-title`} answerId={`${id}-answer`}
        mark={submitted ? 'done' : phase === 'answered-in-chat' ? 'chat' : phase === 'skipped' ? 'none' : null}
        answer={submitted ? result : phase === 'answered-in-chat' && answer.showChatAnswer
          ? <button type="button" className="t-cb-link" onClick={answer.showChatAnswer}>{s.answeredInChatLink}</button>
          : ended}
        detail={submitted ? detail : undefined} quiet={!submitted}
        end={at !== undefined ? <SubmittedTime at={at} id={`${id}-time`} s={s} /> : undefined} />
    </CardRoot>
  );
}

/**
 * A failure on the left of the footer. One the person's own press just
 * caused is said as it happens; one read from what is stored (a reload)
 * is a status (ST-17).
 */
export function FootNote({ text, urgent }: { text: string; urgent: boolean }) {
  return <p className="t-cb-foot__note" role={urgent ? 'alert' : 'status'}>{text}</p>;
}

/** What a failed attempt says, if anything. */
export function errorText(error: ChatBlockAnswer['error'], s: ChatBlockStrings): string | null {
  return error === 'save' ? s.saveFailed : error === 'skip' ? s.skipFailed : error === 'send' ? s.sendFailedUnsaved : null;
}

/** What a press sends, whole and with its line breaks, on hover, keyboard focus and a long press. */
export function SendsTip({ text, children }: { text: string; children: React.ReactElement<React.HTMLAttributes<HTMLElement>> }) {
  return <HoverTip label={<span className="t-cb-tip">{text}</span>}>{children}</HoverTip>;
}

/** The card's one primary action (Send, Vote): its label, and whether there is anything to send yet. */
interface PrimaryAction {
  label: string;
  /** Nothing to send yet (a poll with nothing picked): the disabled primary look (ST-11). */
  disabled?: boolean;
  onPress: () => void;
}

/**
 * The waiting card's footer: what went wrong on the left, if anything; Skip
 * and the one primary action on the right. What the primary action sends is
 * not drawn: it is the button's tip and, hidden, its description.
 */
export function WaitingFoot({ answer, s, sends, sendsId, primary, onSkip }: {
  answer: ChatBlockAnswer;
  s: ChatBlockStrings;
  sends?: string;
  sendsId?: string;
  primary: PrimaryAction;
  onSkip: () => void;
}) {
  const failed = errorText(answer.error, s);
  const described = !failed && sends !== undefined && sendsId ? sendsId : undefined;
  const submit = (
    <Button variant="primary" size="decision" busy={answer.busy === 'submit'} busyLabel={s.sending} disabled={primary.disabled}
      aria-disabled={answer.busy === 'skip' || undefined} aria-describedby={described}
      onClick={() => { if (!answer.busy) primary.onPress(); }}>
      {primary.label}
    </Button>
  );
  return (
    <div className="t-cb-foot">
      {failed && <FootNote text={failed} urgent />}
      {described && <span id={sendsId} className="t-cb-sr">{sends}</span>}
      <div className="t-cb-foot__actions">
        <Button variant="ghost" size="decision" busy={answer.busy === 'skip'} busyLabel={s.skipping} aria-disabled={answer.busy === 'submit' || undefined}
          onClick={() => { if (!answer.busy) onSkip(); }}>
          {s.skip}
        </Button>
        {described && sends?.trim() ? <SendsTip text={sends}>{submit}</SendsTip> : submit}
      </div>
    </div>
  );
}

/**
 * Stored but not sent: say so, and offer to send the stored answer again.
 * When this window's own send just failed the line is drawn anew as an
 * alert, so it is announced even where it was a status before.
 */
export function SendFailedFoot({ answer, s, title }: { answer: ChatBlockAnswer; s: ChatBlockStrings; title: string }) {
  return (
    <div className="t-cb-foot">
      <FootNote key={answer.failedHere ? 'alert' : 'status'} text={s.sendFailed} urgent={answer.failedHere} />
      <div className="t-cb-foot__actions">
        <Button ref={answer.resendRef} variant="primary" size="decision" onClick={() => answer.resend(title)}>{s.sendAgain}</Button>
      </div>
    </div>
  );
}

/**
 * A form's answers as text (ST-31: full contrast, no controls), each label →
 * its value, two pairs a row on a wide card: under a submitted form's title,
 * in a stored answer not yet sent, and in a form shown where it cannot be
 * answered.
 */
export function AnswerList({ rows }: { rows: ReadonlyArray<{ label: string; value: string }> }) {
  return (
    <dl className="t-cb-kv">
      {rows.map((row, i) => (
        <React.Fragment key={i}>
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

/**
 * A submitted form: a muted check, its title and when it was submitted, and
 * every field's answer under them (AnswerList), so nothing it sent is cut.
 */
export function FormReceipt({ answer, s, title, rows }: {
  answer: ChatBlockAnswer;
  s: ChatBlockStrings;
  title: string;
  rows: ReadonlyArray<{ label: string; value: string }>;
}) {
  const id = useId();
  return (
    <CardRoot answer={answer} labelledBy={`${id}-title`} describedBy={answer.answer ? `${id}-time` : undefined} row="stack">
      <WorkRow className="t-cb-head" mark="done" spoken="" end={answer.answer && <SubmittedTime at={answer.answer.at} id={`${id}-time`} s={s} />}>
        <span className="t-cb-title" id={`${id}-title`}>{title}</span>
      </WorkRow>
      <AnswerList rows={rows} />
    </CardRoot>
  );
}

/**
 * What a stored answer that did not go out holds, in a filled box and
 * with no ✓, as it was not sent: each pick's name over its description,
 * a button's prompt, or a form's answers.
 */
export function PickedBox({ children }: { children: React.ReactNode }) {
  return <div className="t-cb-picked">{children}</div>;
}

export function PickedItem({ label, description }: { label?: string; description?: string }) {
  return (
    <div className="t-cb-picked__item">
      {label && <span className="t-cb-picked__label">{label}</span>}
      {description && <span className="t-cb-picked__desc">{description}</span>}
    </div>
  );
}

/**
 * A card shown where it cannot be answered (a preview): what it offers as
 * plain text, each choice's name — its description, and a muted line saying
 * it cannot be answered here. No control is drawn.
 */
export function ReadOnlyList({ items }: { items: ReadonlyArray<{ label: string; description?: string }> }) {
  return (
    <ul className="t-cb-ro">
      {items.map((item, i) => (
        <li key={i}>
          <span>{item.label}</span>
          {item.description && <span className="t-cb-ro__desc"> — {item.description}</span>}
        </li>
      ))}
    </ul>
  );
}

export function CantAnswer({ s }: { s: ChatBlockStrings }) {
  return <p className="t-cb-ro__why">{s.cantAnswer}</p>;
}
