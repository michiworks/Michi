import { useId, useState } from 'react';
import { BusyLabel } from '../../ui/controls';
import type { PageBlock } from '../content/page/vendor-blocks/shared/desk-blocks';
import { CHAT_BLOCK_STRINGS as s } from './chatBlockLocale';
import { CardHead, CardRoot, QuietCard, SendFailedFoot, SubmittedMeta, WaitingFoot } from './ChatBlockCard';
import { useChatBlockAnswer, type ChatCardHost } from './useChatBlockAnswer';
import { tileStyle } from './cardTiles';

/** An actions block as the display catalog reads it (asRichBlock), with the id Michi gave it. */
export type ChatActions = Extract<PageBlock, { type: 'actions' }>;

const pressedOf = (value: unknown): number | null => {
  const i = value && typeof value === 'object' ? (value as { button?: unknown }).button : undefined;
  return typeof i === 'number' && Number.isInteger(i) && i >= 0 ? i : null;
};

/**
 * Next-step buttons in a chat reply: each a tile on the card's columns, its label over the words it
 * sends in the person's name, so what a press says is read before it is
 * pressed. The reply's lead-in asks the question, so the card has no title
 * of its own; its footer holds only Skip, since every row is an action. A
 * press stores which button it was and sends its prompt; the card then shows
 * that button and what it sent.
 */
export function ChatActionsCard({ actions, host }: { actions: ChatActions; host: ChatCardHost }) {
  const answer = useChatBlockAnswer({ block: actions, ...host });
  const [pressed, setPressed] = useState<number | null>(null);
  const id = useId();
  const titleId = `${id}-title`;
  const metaId = `${id}-meta`;
  const { buttons } = actions;
  const names = buttons.map((button) => button.label).join(' · ');

  const press = (i: number) => {
    if (answer.busy) return;
    const button = buttons[i];
    setPressed(i);
    answer.submit({ button: i, label: button.label }, button.prompt, button.label);
  };
  const chosen = (answer.answer ? pressedOf(answer.answer.value) : null) ?? pressed;
  const chosenButton = chosen !== null ? buttons[chosen] : undefined;
  const chosenLabel = chosenButton?.label
    ?? (answer.answer?.value && typeof answer.answer.value === 'object' ? String((answer.answer.value as { label?: unknown }).label ?? '') : '');
  const sentLine = chosenButton && chosenButton.prompt.trim() !== chosenButton.label.trim()
    ? <p className="t-cb-picked" data-kind="prompt">{chosenButton.prompt}</p>
    : null;

  switch (answer.phase) {
    case 'skipped':
    case 'answered-in-chat':
    case 'pending':
      return <QuietCard answer={answer} title={names} s={s} />;
    case 'submitted':
      return (
        <CardRoot answer={answer} labelledBy={titleId} describedBy={metaId}>
          <CardHead mark="done" title={chosenLabel} titleId={titleId} meta={answer.answer && <SubmittedMeta at={answer.answer.at} s={s} />} metaId={metaId} />
          {sentLine}
        </CardRoot>
      );
    case 'send-failed':
      return (
        <CardRoot answer={answer} labelledBy={titleId}>
          <CardHead mark="waiting" title={chosenLabel} titleId={titleId} />
          {sentLine}
          <SendFailedFoot answer={answer} s={s} title={chosenLabel} />
        </CardRoot>
      );
    case 'preview':
      return (
        <CardRoot answer={answer} label={s.actions}>
          <p className="t-cb-preview" data-flush="">{names}</p>
        </CardRoot>
      );
    default:
      return (
        <CardRoot answer={answer} label={s.actions}>
          <div className="t-cb-acts t-cb-tiles" style={tileStyle(buttons.length)}>
            {buttons.map((button, i) => {
              const sending = answer.busy === 'submit' && pressed === i;
              return (
                <button key={i} type="button" className="t-cb-act" aria-disabled={answer.busy ? true : undefined} aria-busy={sending || undefined}
                  onClick={() => press(i)}>
                  <span className="t-cb-opt__text">
                    <span className="t-cb-act__label">{button.label}</span>
                    {button.prompt.trim() !== button.label.trim() && <span className="t-cb-opt__desc">{button.prompt}</span>}
                  </span>
                  {/* ↵ and Sending… share one cell, so the row keeps its width while it sends (ST-13). */}
                  <span className="t-cb-act__go" aria-hidden={sending ? undefined : true}>
                    <BusyLabel busy={sending} label={s.sending}>↵</BusyLabel>
                  </span>
                </button>
              );
            })}
          </div>
          <WaitingFoot answer={answer} s={s} onSkip={answer.skip} />
        </CardRoot>
      );
  }
}
