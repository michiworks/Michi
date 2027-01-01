import { useId, useState } from 'react';
import { Button } from '../../ui/controls';
import type { PageBlock } from '../content/page/vendor-blocks/shared/desk-blocks';
import { CHAT_BLOCK_STRINGS as s } from './chatBlockLocale';
import { AnswerRow, CantAnswer, CardBody, CardHandoff, CardHead, CardRoot, FootNote, PickedBox, PickedItem, ReadOnlyList, SendFailedFoot, SendsTip, errorText } from './ChatBlockCard';
import { useChatBlockAnswer, type ChatCardHost, type ChatBlockAnswer } from './useChatBlockAnswer';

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
 * Next steps in a chat reply: a wrapping row of buttons with no card, the
 * first one primary (owner 2026-12-24). One press sends, so there is no Skip:
 * writing another message is not choosing (the answered-in-chat state). What
 * a press sends, where it says more than its label, is the button's tip and
 * its description. A press stores which button it was and sends its prompt;
 * the row then becomes that button's words, as an answered row.
 */
export function ChatActionsCard(props: { actions: ChatActions; host: ChatCardHost }) {
  const answer = useChatBlockAnswer({ block: props.actions, ...props.host });
  return <CardHandoff phase={answer.phase} loading={answer.loading}><ActionsContents {...props} answer={answer} /></CardHandoff>;
}

function ActionsContents({ actions, answer }: Parameters<typeof ChatActionsCard>[0] & { answer: ChatBlockAnswer }) {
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
      return <AnswerRow answer={answer} s={s} label={s.actions} />;
    case 'submitted':
      // Only the button pressed, not the others it was offered with.
      return <AnswerRow answer={answer} s={s} label={s.actions} result={chosenLabel || s.answeredInChat} detail={sent} />;
    case 'send-failed':
      return (
        <CardRoot answer={answer} labelledBy={titleId}>
          <CardHead waiting unsent title={chosenLabel} titleId={titleId} />
          <CardBody>
            {sent && <PickedBox><PickedItem description={sent} /></PickedBox>}
            <SendFailedFoot answer={answer} s={s} title={chosenLabel} />
          </CardBody>
        </CardRoot>
      );
    case 'preview':
      return (
        <CardRoot answer={answer} label={s.actions}>
          <ReadOnlyList items={buttons.map((button) => ({ label: button.label, description: promptOf(button) }))} />
          <CantAnswer s={s} />
        </CardRoot>
      );
    default: {
      const failed = errorText(answer.error, s);
      return (
        <CardRoot answer={answer} label={s.actions} bare>
          <div className="t-cb-acts">
            {buttons.map((button, i) => {
              const sending = answer.busy === 'submit' && pressed === i;
              const prompt = promptOf(button);
              const act = (
                <Button key={i} variant={i === 0 ? 'primary' : 'secondary'} size="decision" className="t-cb-act" busy={sending} busyLabel={s.sending}
                  aria-disabled={answer.busy ? true : undefined} aria-describedby={prompt ? `${id}-p${i}` : undefined} onClick={() => press(i)}>
                  {button.label}
                </Button>
              );
              return prompt ? <SendsTip key={i} text={prompt}>{act}</SendsTip> : act;
            })}
          </div>
          {buttons.map((button, i) => { const prompt = promptOf(button); return prompt && <span key={i} id={`${id}-p${i}`} className="t-cb-sr">{prompt}</span>; })}
          {failed && <FootNote text={failed} urgent />}
        </CardRoot>
      );
    }
  }
}
