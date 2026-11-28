import React, { useId } from 'react';
import { Button } from '../../ui/controls';
import { HoverTip } from '../../ui/Popover';
import { ChatIcon, CheckIcon } from '../icons';
import type { ChatBlockStrings } from './chatBlockLocale';
import { NeedsYouChip } from './NeedsYouChip';
import { QuestionContext } from './QuestionContext';
import type { ChatBlockAnswer, ChatCardPhase } from './useChatBlockAnswer';

/**
 * The pieces every chat card is drawn from, on the shared card grammar
 * (owner-approved 2026-11-25, its v2 2026-11-26): a square shell; a card
 * that has not ended opens with a quiet kicker saying what kind it is, and a
 * waiting one has a bar on its left and the "Needs you" chip at the kicker's
 * right; an answered, skipped or answered-in-chat card is one row (a mark,
 * the question → what was answered, the time), a submitted form that row with
 * its answers under it. The card is as wide as the reply; what it holds is
 * laid out by the card's own width (ChatBlocksView.css). Focus moves to the
 * root when an answer settles.
 */
export function CardRoot({ answer, label, labelledBy, describedBy, row, children }: {
  answer: Pick<ChatBlockAnswer, 'phase' | 'busy' | 'rootRef'>;
  /** The card's name when no title on it names it. */
  label?: string;
  labelledBy?: string;
  /** What it says about its answer ("Submitted · 2m ago", "Skipped"): read with its name when focus lands on it. */
  describedBy?: string;
  /** A one-row record (answered, skipped, answered in chat, or loading); `stack`, that row with a list under it. */
  row?: boolean | 'stack';
  children: React.ReactNode;
}) {
  return (
    <div
      ref={answer.rootRef}
      className="t-cb-card"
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
 * The head of a card that has not ended: a quiet kicker saying what kind of
 * card it is ("Poll · pick any", "Form · 3 fields"), the Needs you chip at
 * its right while it waits on the person; then its title, and under that what
 * a long question says around its ask (QuestionContext).
 */
export function CardHead({ waiting, kicker, title, titleId, context }: {
  waiting: boolean;
  kicker: string;
  /** None for buttons: the reply's lead-in asks what they answer. */
  title?: React.ReactNode;
  titleId?: string;
  context?: string;
}) {
  return (
    <>
      <div className="t-cb-meta">
        <span className="t-cb-kicker">{kicker}</span>
        {waiting && <NeedsYouChip />}
      </div>
      {title && <span className="t-cb-title" id={titleId}>{title}</span>}
      {context && <QuestionContext text={context} />}
    </>
  );
}

/** "Submitted · 5m ago", the time exact on hover. */
export function SubmittedMeta({ at, s }: { at: number; s: ChatBlockStrings }) {
  const when = new Date(at);
  return <>{s.submitted} · <time dateTime={when.toISOString()} title={when.toLocaleString()}>{s.ago(at, Date.now())}</time></>;
}

/** What a card that ended without an answer of its own says: nothing for a submitted one, the rest in words. */
function endedText(phase: ChatCardPhase, s: ChatBlockStrings): string | undefined {
  return phase === 'skipped' ? s.skipped : phase === 'answered-in-chat' ? s.answeredInChat : undefined;
}

/**
 * An ended card as one row: a mark, the question (or title) in the quieter
 * ink → the answer in full, the time at the right; each cut with an
 * ellipsis, the answer last, and the question kept to at least
 * min(30%, 12em) so the arrows of a reply's rows sit near one another.
 * `result` is the answer of a submitted card, with `detail` as its full text
 * on hover; a skipped one says so, and one the person answered by writing in
 * the chat links to that message.
 */
export function AnswerRow({ answer, s, question, separator = '→', result, detail }: {
  answer: ChatBlockAnswer;
  s: ChatBlockStrings;
  /** The card's title, or a long question's ask. */
  question: string;
  /** Between the question and its answer: an arrow, or a dot where the question is only a count. */
  separator?: string;
  /** What a submitted card was answered with. */
  result?: React.ReactNode;
  /** The whole answer, where the row cuts it. */
  detail?: string;
}) {
  const id = useId();
  const { phase } = answer;
  const submitted = phase === 'submitted';
  const ended = endedText(phase, s);
  const describedBy = submitted ? `${id}-answer` : ended ? `${id}-answer` : undefined;
  return (
    <CardRoot answer={answer} labelledBy={question ? `${id}-title` : `${id}-answer`} describedBy={question ? describedBy : undefined} row>
      {submitted ? <CheckIcon size="sm" className="t-cb-check" />
        : phase === 'answered-in-chat' ? <ChatIcon size="sm" className="t-cb-mark" />
          : phase === 'skipped' ? <span className="t-cb-mark t-cb-mark--dot" aria-hidden="true"><span className="term-dot-i" /></span>
            : null}
      {question && <span className="t-cb-row__q" id={`${id}-title`} title={question}>{question}</span>}
      {question && (submitted || ended) && <span className="t-cb-row__sep" aria-hidden="true">{separator}</span>}
      {submitted && <span className="t-cb-row__a" id={`${id}-answer`} title={detail}>{result}</span>}
      {phase === 'skipped' && <span className="t-cb-row__a" data-quiet="" id={`${id}-answer`}>{s.skipped}</span>}
      {phase === 'answered-in-chat' && (
        <span className="t-cb-row__a" data-quiet="" id={`${id}-answer`}>
          {answer.showChatAnswer
            ? <button type="button" className="t-cb-link" onClick={answer.showChatAnswer}>{s.answeredInChatLink}</button>
            : s.answeredInChat}
        </span>
      )}
      {submitted && answer.answer && <span className="t-cb-row__time"><SubmittedMeta at={answer.answer.at} s={s} /></span>}
    </CardRoot>
  );
}

/**
 * A failure on the left of the footer. One the person's own press just
 * caused is said as it happens; one read from what is stored (a reload)
 * is a status (ST-17).
 */
function FootNote({ text, urgent }: { text: string; urgent: boolean }) {
  return <p className="t-cb-foot__note" role={urgent ? 'alert' : 'status'}>{text}</p>;
}

/** What a failed attempt says, if anything. */
function errorText(error: ChatBlockAnswer['error'], s: ChatBlockStrings): string | null {
  return error === 'save' ? s.saveFailed : error === 'skip' ? s.skipFailed : error === 'send' ? s.sendFailedUnsaved : null;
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
 * not drawn: it is the button's tip and, hidden, its description. Buttons
 * have no primary action: each row says what it sends, and each is an action.
 */
export function WaitingFoot({ answer, s, sends, sendsId, primary, onSkip }: {
  answer: ChatBlockAnswer;
  s: ChatBlockStrings;
  sends?: string;
  sendsId?: string;
  primary?: PrimaryAction;
  onSkip: () => void;
}) {
  const failed = errorText(answer.error, s);
  const described = !failed && sends !== undefined && sendsId ? sendsId : undefined;
  const submit = primary && (
    <Button variant="primary" busy={answer.busy === 'submit'} busyLabel={s.sending} disabled={primary.disabled}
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
        <Button variant="ghost" busy={answer.busy === 'skip'} busyLabel={s.skipping} aria-disabled={answer.busy === 'submit' || undefined}
          onClick={() => { if (!answer.busy) onSkip(); }}>
          {s.skip}
        </Button>
        {submit && (described && sends?.trim() ? <HoverTip label={sends}>{submit}</HoverTip> : submit)}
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
        <Button ref={answer.resendRef} variant="primary" onClick={() => answer.resend(title)}>{s.sendAgain}</Button>
      </div>
    </div>
  );
}

/**
 * A form's answers as text (ST-31: full contrast, no controls), each label →
 * its value on a row of two columns: under a submitted form's title
 * (`indent`, past its ✓), in a stored answer not yet sent, and in a form shown
 * where it cannot be answered.
 */
export function AnswerList({ rows, indent }: { rows: ReadonlyArray<{ label: string; value: string }>; indent?: boolean }) {
  return (
    <dl className="t-cb-kv" data-indent={indent ? '' : undefined}>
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
 * A submitted form: one row (a ✓, its title, when it was submitted) and
 * every field's answer under it (AnswerList), so nothing it sent is cut.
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
      <div className="t-cb-row__head">
        <CheckIcon size="sm" className="t-cb-check" />
        <span className="t-cb-row__title" id={`${id}-title`} title={title}>{title}</span>
        {answer.answer && <span className="t-cb-row__time" id={`${id}-time`}><SubmittedMeta at={answer.answer.at} s={s} /></span>}
      </div>
      <AnswerList rows={rows} indent />
    </CardRoot>
  );
}

/**
 * What a stored answer that did not go out holds, in an accent-tinted box
 * and with no ✓, as it was not sent: each pick's name over its description,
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
