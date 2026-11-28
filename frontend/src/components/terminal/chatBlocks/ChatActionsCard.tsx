import { useId, useState } from 'react';
import { BusyLabel } from '../../ui/controls';
import type { PageBlock } from '../content/page/vendor-blocks/shared/desk-blocks';
import { CHAT_BLOCK_STRINGS as s } from './chatBlockLocale';
import { AnswerRow, CantAnswer, CardHead, CardRoot, PickedBox, PickedItem, ReadOnlyList, SendFailedFoot, WaitingFoot } from './ChatBlockCard';
import { useChatBlockAnswer, type ChatCardHost } from './useChatBlockAnswer';
import { tileStyle } from './cardTiles';

/** An actions block as the display catalog reads it (asRichBlock), with the id Michi gave it. */
export type ChatActions = Extract<PageBlock, { type: 'actions' }>;

type Action = ChatActions['buttons'][number];

const pressedOf = (value: unknown): number | null => {
  const i = value && typeof value === 'object' ? (value as { button?: unknown }).button : undefined;
  return typeof i === 'number' && Number.isInteger(i) && i >= 0 ? i : null;
};

/** The words a press sends, where they say more than its label; shown whole, line breaks kept. */
const promptOf = (button: Action): string | undefined => (button.prompt.trim() !== button.label.trim() ? button.prompt.trim() : undefined);

/**
 * Next-step buttons in a chat reply: action cards, unlike the tiles a poll
 * picks from: no border and no indicator, a quiet fill, and ↵ in the accent
 * at the label's right, since one press sends. Each card's label is over the
 * words it sends in the person's name, whole, so what a press says is read
 * before it is pressed; buttons that send only their label are a row of
 * compact buttons instead. The reply's lead-in asks the question, so the card
 * has a kicker and no title; its footer holds only Skip. A press stores which
 * button it was and sends its prompt; the card then shows that button.
 */
export function ChatActionsCard({ actions, host }: { actions: ChatActions; host: ChatCardHost }) {
  const answer = useChatBlockAnswer({ block: actions, ...host });
  const [pressed, setPressed] = useState<number | null>(null);
  const id = useId();
  const titleId = `${id}-title`;
  const { buttons } = actions;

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
  /** What the press sent, where it says more than its label: the row's hover text. */
  const sent = chosenButton ? promptOf(chosenButton) : undefined;

  switch (answer.phase) {
    case 'skipped':
    case 'answered-in-chat':
    case 'pending':
      return <AnswerRow answer={answer} s={s} question={s.nextStep} />;
    case 'submitted':
      // Only the button pressed, not the others it was offered with.
      return <AnswerRow answer={answer} s={s} question={s.nextStep} result={chosenLabel || s.answeredInChat} detail={sent} />;
    case 'send-failed':
      return (
        <CardRoot answer={answer} labelledBy={titleId}>
          <CardHead waiting kicker={s.nextStep} title={chosenLabel} titleId={titleId} />
          {sent && <PickedBox><PickedItem description={sent} /></PickedBox>}
          <SendFailedFoot answer={answer} s={s} title={chosenLabel} />
        </CardRoot>
      );
    case 'preview':
      return (
        <CardRoot answer={answer} label={s.actions}>
          <CardHead waiting={false} kicker={s.nextStep} />
          <ReadOnlyList items={buttons.map((button) => ({ label: button.label, description: promptOf(button) }))} />
          <CantAnswer s={s} />
        </CardRoot>
      );
    default: {
      const flow = !buttons.some(promptOf);
      return (
        <CardRoot answer={answer} label={s.actions}>
          <CardHead waiting kicker={s.nextStep} />
          <div className="t-cb-acts t-cb-tiles" data-flow={flow ? '' : undefined} style={flow ? undefined : tileStyle(buttons.length)}>
            {buttons.map((button, i) => {
              const sending = answer.busy === 'submit' && pressed === i;
              const prompt = promptOf(button);
              return (
                <button key={i} type="button" className="t-cb-act" aria-disabled={answer.busy ? true : undefined} aria-busy={sending || undefined}
                  onClick={() => press(i)}>
                  <span className="t-cb-act__head">
                    <span className="t-cb-act__label">{button.label}</span>
                    {/* ↵ and Sending… share one cell, so the card keeps its width while it sends (ST-13). */}
                    <span className="t-cb-act__go" aria-hidden={sending ? undefined : true}>
                      <BusyLabel busy={sending} label={s.sending}>↵</BusyLabel>
                    </span>
                  </span>
                  {prompt && <span className="t-cb-act__prompt">{prompt}</span>}
                </button>
              );
            })}
          </div>
          <WaitingFoot answer={answer} s={s} onSkip={answer.skip} />
        </CardRoot>
      );
    }
  }
}
