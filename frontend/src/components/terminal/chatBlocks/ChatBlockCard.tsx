import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../ui/controls';
import { CheckIcon } from '../icons';
import type { ChatBlockStrings } from './chatBlockLocale';
import type { ChatBlockAnswer, ChatCardPhase } from './useChatBlockAnswer';
import { tileStyle } from './cardTiles';

/**
 * The pieces every chat card is drawn from (direction A): the ask card's
 * frame (UserInputBanner.css .ask-card), a header of one title after a
 * waiting dot or a done check, a body indented under the title, and a footer
 * that says what goes out in the person's name, beside Skip and the card's
 * one primary action. The card is as wide as the reply; what it holds is
 * laid out by the card's own width (ChatBlocksView.css). Focus moves to the
 * root when an answer settles.
 */
export function CardRoot({ answer, label, labelledBy, describedBy, quiet, children }: {
  answer: Pick<ChatBlockAnswer, 'phase' | 'busy' | 'rootRef'>;
  /** The card's name when no title on it names it. */
  label?: string;
  labelledBy?: string;
  /** Its header's meta ("Submitted · 2m ago", "Skipped"): read with its name when focus lands on it. */
  describedBy?: string;
  /** A one-line record: skipped, answered in chat, or loading. */
  quiet?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      ref={answer.rootRef}
      className="t-cb-card"
      data-phase={answer.phase}
      data-quiet={quiet ? '' : undefined}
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

export function CardHead({ mark, title, titleId, meta, metaId }: {
  /** The steady waiting dot (TK-05 waiting, never the accent), the done check, or nothing. */
  mark: 'waiting' | 'done' | null;
  title: React.ReactNode;
  titleId?: string;
  meta?: React.ReactNode;
  metaId?: string;
}) {
  return (
    <div className="t-cb-head">
      {mark === 'waiting' && <span className="t-cb-dot" aria-hidden="true" />}
      {mark === 'done' && <CheckIcon size="sm" className="t-cb-check" />}
      <span className="t-cb-title" id={titleId}>{title}</span>
      {meta != null && <span className="t-cb-meta" id={metaId}>{meta}</span>}
    </div>
  );
}

/** "Submitted · 5m ago", the time exact on hover. */
export function SubmittedMeta({ at, s }: { at: number; s: ChatBlockStrings }) {
  const when = new Date(at);
  return <>{s.submitted} · <time dateTime={when.toISOString()} title={when.toLocaleString()}>{s.ago(at, Date.now())}</time></>;
}

/** The meta a quiet card carries for its phase. */
function quietMeta(phase: ChatCardPhase, s: ChatBlockStrings): string | undefined {
  return phase === 'skipped' ? s.skipped : phase === 'answered-in-chat' ? s.answeredInChat : undefined;
}

/** Skipped, answered in chat, or still loading: the title and what became of it, on one line. */
export function QuietCard({ answer, title, s }: { answer: ChatBlockAnswer; title: string; s: ChatBlockStrings }) {
  const id = useId();
  const meta = quietMeta(answer.phase, s);
  return (
    <CardRoot answer={answer} labelledBy={`${id}-title`} describedBy={meta ? `${id}-meta` : undefined} quiet>
      <CardHead mark={null} title={title} titleId={`${id}-title`} meta={meta} metaId={`${id}-meta`} />
    </CardRoot>
  );
}

/**
 * "↳ <what goes out>" on one line, cut with an ellipsis; Show opens the
 * whole text where it does not fit. It is what the primary button sends, so
 * the button is described by it.
 */
function SendsLine({ id, text, s }: { id?: string; text: string; s: ChatBlockStrings }) {
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const textRef = useRef<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el || open) return;
    const measure = () => setCut(el.scrollWidth > el.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, text]);
  return (
    <p className="t-cb-sends" data-open={open ? '' : undefined}>
      <span className="t-cb-sends__mark" aria-hidden="true">↳</span>
      <span ref={textRef} id={id} className="t-cb-sends__text">{text}</span>
      {(cut || open) && (
        <button type="button" className="t-cb-sends__toggle" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
          {open ? s.hide : s.show}
        </button>
      )}
    </p>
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

/** The card's one primary action (Submit, Vote): its label, and whether there is anything to send yet. */
interface PrimaryAction {
  label: string;
  /** Nothing to send yet (a poll with nothing picked): the disabled primary look (ST-11). */
  disabled?: boolean;
  onPress: () => void;
}

/**
 * The waiting card's footer: what goes out (or what went wrong) on the
 * left; Skip and the one primary action on the right. Buttons have neither
 * a sends line nor a primary action: each row says what it sends, and each
 * is an action.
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
  return (
    <div className="t-cb-foot">
      {failed ? <FootNote text={failed} urgent /> : sends !== undefined && <SendsLine id={sendsId} text={sends} s={s} />}
      <div className="t-cb-foot__actions">
        <Button variant="ghost" busy={answer.busy === 'skip'} busyLabel={s.skipping} aria-disabled={answer.busy === 'submit' || undefined}
          onClick={() => { if (!answer.busy) onSkip(); }}>
          {s.skip}
        </Button>
        {primary && (
          <Button variant="primary" busy={answer.busy === 'submit'} busyLabel={s.sending} disabled={primary.disabled}
            aria-disabled={answer.busy === 'skip' || undefined} aria-describedby={failed || sends === undefined ? undefined : sendsId}
            onClick={() => { if (!answer.busy) primary.onPress(); }}>
            {primary.label}
          </Button>
        )}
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
 * A form's answers as text under their labels (ST-31: full contrast, no
 * controls), on the columns its fields took: each answer where its control
 * was, and a `wide` one (words, lists, a slider) across the card.
 */
export function AnswerList({ rows }: { rows: ReadonlyArray<{ label: string; value: string; wide?: boolean }> }) {
  return (
    <dl className="t-cb-receipt t-cb-tiles" style={tileStyle(rows.filter((row) => !row.wide).length)}>
      {rows.map((row, i) => (
        <div key={i} className="t-cb-receipt__row" data-wide={row.wide ? '' : undefined}>
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** What was picked, after a check. */
export function PickedLine({ text }: { text: string }) {
  return <p className="t-cb-picked"><CheckIcon size="sm" /><span>{text}</span></p>;
}
