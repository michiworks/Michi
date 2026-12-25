import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { codePoints, type DecisionDto } from 'michi-shared';
import { Button } from '../../../ui/controls';
import type { DecisionAnswer } from './taskStepsView';
import './DecisionCard.css';

/** What an answer changes: a press is in flight until this does. */
const versionOf = (decision: DecisionDto) => [decision.status, decision.answeredBy, decision.answeredAt, decision.answer].join('|');

/** What the facts of all the options take as columns, in characters, before they crowd out the labels of a 560px page. */
const FACTS_BESIDE = 32;

/** How wide each column of facts is, in characters. */
function factColumns(options: DecisionDto['options']): number[] {
  const widths: number[] = [];
  for (const option of options) option.facts?.forEach((fact, k) => { widths[k] = Math.max(widths[k] ?? 0, codePoints(fact)); });
  return widths;
}

/**
 * A question on the step it belongs to. One press answers it: the button stays
 * busy until the answered decision is in the data, not only until the request
 * returns. The Bot's own pick is chosen to begin with only when nothing is at
 * stake (rule R5).
 */
export function DecisionCard({ decision, botName, onAnswer, onOpenConversation }: {
  decision: DecisionDto;
  botName: string;
  onAnswer: (decisionId: string, answer: DecisionAnswer) => Promise<unknown>;
  /** Where it was asked. Left out where that is a press away already, unless it can only be answered there. */
  onOpenConversation?: (nodeId: string) => void;
}) {
  const id = useId();
  const cardRef = useRef<HTMLElement>(null);
  const [choice, setChoice] = useState<number | null>(null);
  const version = versionOf(decision);
  const [sent, setSent] = useState<string | null>(null);
  const [changing, setChanging] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ version: string; reason: string } | null>(null);
  const busy = sent === version;
  const open = decision.status === 'open';
  // An approval is answered on its own card in the conversation.
  const asking = decision.source !== 'approval' && (open || changing === version);
  const chosen = choice ?? (open && decision.stakes === 'none' ? decision.pick : null);
  const columns = factColumns(decision.options);

  // The pressed button went away with the question, or with Change: focus stays in the card.
  const pressed = useRef(false);
  useEffect(() => {
    if (!pressed.current) return;
    pressed.current = false;
    if (document.activeElement && document.activeElement !== document.body) return;
    const card = cardRef.current;
    ((asking && card?.querySelector<HTMLElement>('input')) || card)?.focus({ preventScroll: true });
  }, [asking]);

  const send = () => {
    const answer: DecisionAnswer | null = chosen !== null ? { option: chosen } : !decision.options.length && decision.act ? { text: decision.act } : null;
    if (busy || !answer) return;
    pressed.current = true;
    setSent(version);
    setFailed(null);
    // Called inside the chain, so a throw reads as a failed answer too.
    Promise.resolve().then(() => onAnswer(decision.id, answer)).catch((error: unknown) => {
      setSent(null);
      setFailed({ version, reason: error instanceof Error && error.message ? error.message : 'Couldn’t send it. Try again.' });
    });
  };
  const change = (to: string | null) => {
    pressed.current = true;
    setChoice(null);
    setFailed(null);
    setChanging(to);
  };

  const conversation = !onOpenConversation ? null : open && !asking ? (
    <Button variant="primary" size="decision" onClick={() => onOpenConversation(decision.nodeId)}>Open conversation</Button>
  ) : (
    <Button variant="ghost" size="decision" className="decision-card__conversation" onClick={() => onOpenConversation(decision.nodeId)}>Open conversation</Button>
  );
  return (
    <section ref={cardRef} tabIndex={-1} className="decision-card" data-status={asking ? 'open' : decision.status} aria-labelledby={`${id}-q`}>
      <h3 id={`${id}-q`} className="decision-card__question">{decision.question}</h3>
      {(asking || open) && decision.why && <p className="decision-card__why">{decision.why}</p>}
      {asking && decision.options.length > 0 && (
        <div role="radiogroup" aria-labelledby={`${id}-q`} aria-disabled={busy || undefined} className="decision-card__options"
          data-facts={columns.reduce((sum, width) => sum + width, 0) > FACTS_BESIDE ? 'words' : undefined} style={{ '--facts': Math.max(1, columns.length) } as CSSProperties}>
          {decision.options.map((option, i) => (
            <label key={i} className="decision-card__option">
              <input type="radio" name={id} checked={chosen === i} onChange={() => { if (!busy) setChoice(i); }} />
              <span className="decision-card__label">{option.label}</span>
              {!!option.facts?.length && (
                <span className="decision-card__facts">
                  {option.facts.map((fact, k) => <span key={k} className="decision-card__fact" style={{ '--fact': k } as CSSProperties}>{fact}</span>)}
                </span>
              )}
              {open && decision.pick === i && <span className="decision-card__pick">{botName} would pick this</span>}
            </label>
          ))}
        </div>
      )}
      {!asking && decision.status === 'answered' && (
        <div className="decision-card__answer">
          <span className="decision-card__given">{decision.answer}</span>
          <span className="decision-card__who">{decision.answeredBy === 'bot' ? `${botName} chose this` : 'You chose this'}</span>
          {decision.answeredBy === 'bot' && decision.options.length > 0 && (
            <Button variant="ghost" size="sm" className="decision-card__change" onClick={() => change(version)}>Change</Button>
          )}
        </div>
      )}
      {decision.status === 'expired' && <p className="decision-card__why">This question has expired.</p>}
      {asking && failed?.version === version && <p className="decision-card__failed" role="alert">{failed.reason}</p>}
      {(asking || open || decision.status === 'expired') && (
        <div className="decision-card__actions">
          {asking && (decision.options.length > 0 || decision.act) && (
            <Button variant="primary" size="decision" busy={busy} disabled={decision.options.length > 0 && chosen === null} onClick={send}>
              {decision.act ?? 'Choose'}
            </Button>
          )}
          {asking && !open && !busy && <Button variant="ghost" size="decision" onClick={() => change(null)}>Cancel</Button>}
          {conversation}
        </div>
      )}
    </section>
  );
}
