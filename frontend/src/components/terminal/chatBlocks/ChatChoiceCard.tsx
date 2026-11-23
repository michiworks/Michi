import { useId, useState } from 'react';
import { CHAT_BLOCK_STRINGS as s } from './chatBlockLocale';
import { CardHead, CardRoot, PickedLine, QuietCard, SendFailedFoot, SubmittedMeta, WaitingFoot } from './ChatBlockCard';
import { useChatBlockAnswer, type ChatCardHost } from './useChatBlockAnswer';
import { tileStyle } from './cardTiles';
import { OwnOption } from './ChatFields';

const isIndex = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;
const isWords = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/**
 * A poll (one pick, or several with `multi`) or a choice in a chat reply:
 * its options under the question, on the card's columns (cardTiles), native radios or checkboxes so
 * Tab and the arrow keys work (ST-28), and Vote (Submit for a choice) in the
 * footer, and a last row for the person's own answer (OwnOption). A poll
 * stores the picked places in option order, a choice the one place, as the
 * page renderers did; an own answer goes as its words, after a poll's places
 * or in place of a choice's.
 */
export function ChatChoiceCard({ kind, block, question, options, multi, preset, host }: {
  kind: 'poll' | 'choice';
  /** The block as its submission is keyed (signature). */
  block: Record<string, unknown>;
  question: string;
  options: readonly string[];
  multi: boolean;
  /** A choice the agent already marked (`selected`): picked to start with, not sent. */
  preset?: number;
  host: ChatCardHost;
}) {
  const answer = useChatBlockAnswer({ block, ...host });
  const [picked, setPicked] = useState<number[]>(() => (preset !== undefined && isIndex(preset) && preset < options.length ? [preset] : []));
  const [own, setOwn] = useState('');
  // A single pick is either an option or the person's own words: picking an option sets the words aside, typing drops the option.
  const ownOn = own.trim() !== '' && (multi || picked.length === 0);
  const id = useId();
  const titleId = `${id}-title`;
  const metaId = `${id}-meta`;

  const placesOf = (value: unknown): number[] => (kind === 'poll' ? (Array.isArray(value) ? value.filter(isIndex) : []) : isIndex(value) ? [value] : [])
    .filter((i) => i < options.length);
  const labels = (places: readonly number[]) => places.map((i) => options[i]);
  const ownOf = (value: unknown): string[] => (kind === 'poll' ? (Array.isArray(value) ? value : []) : [value]).filter(isWords);
  const pickedText = (value: unknown) => [...labels(placesOf(value)), ...ownOf(value)].join(', ');
  const choose = (i: number, on: boolean) => {
    if (answer.busy) return;
    setPicked((was) => (multi ? (on ? [...was.filter((j) => j !== i), i] : was.filter((j) => j !== i)) : [i]));
  };
  const typeOwn = (text: string) => {
    if (answer.busy) return;
    setOwn(text);
    if (!multi && text.trim()) setPicked([]);
  };
  const vote = () => {
    if (answer.busy || (picked.length === 0 && !ownOn)) return;
    const places = options.flatMap((_, i) => (picked.includes(i) ? [i] : []));
    const words = ownOn ? [own.trim()] : [];
    const value = kind === 'poll' ? [...places, ...words] : words.length ? words[0] : places[0];
    answer.submit(value, s.pickSentence(question, [...labels(places), ...words]), question);
  };

  switch (answer.phase) {
    case 'skipped':
    case 'answered-in-chat':
    case 'pending':
      return <QuietCard answer={answer} title={question} s={s} />;
    case 'submitted':
      return (
        <CardRoot answer={answer} labelledBy={titleId} describedBy={metaId}>
          <CardHead mark="done" title={question} titleId={titleId} meta={answer.answer && <SubmittedMeta at={answer.answer.at} s={s} />} metaId={metaId} />
          <PickedLine text={pickedText(answer.answer?.value)} />
        </CardRoot>
      );
    case 'send-failed':
      return (
        <CardRoot answer={answer} labelledBy={titleId}>
          <CardHead mark="waiting" title={question} titleId={titleId} />
          <PickedLine text={pickedText(answer.answer?.value)} />
          <SendFailedFoot answer={answer} s={s} title={question} />
        </CardRoot>
      );
    case 'preview':
      return (
        <CardRoot answer={answer} labelledBy={titleId}>
          <CardHead mark={null} title={question} titleId={titleId} />
          <p className="t-cb-preview">{options.join(' · ')}</p>
        </CardRoot>
      );
    default:
      return (
        <CardRoot answer={answer} labelledBy={titleId}>
          <CardHead mark="waiting" title={question} titleId={titleId} />
          <div className="t-cb-opts t-cb-tiles" role={multi ? 'group' : 'radiogroup'} aria-labelledby={titleId} style={tileStyle(options.length + 1)}>
            {options.map((option, i) => (
              <label key={i} className="t-cb-opt">
                <input type={multi ? 'checkbox' : 'radio'} name={multi ? undefined : `${id}-pick`} className="t-cb-opt__input"
                  checked={picked.includes(i)} disabled={!!answer.busy} onChange={(event) => choose(i, event.currentTarget.checked)} />
                <span className="t-cb-ind" data-kind={multi ? 'checkbox' : 'radio'} aria-hidden="true" />
                <span className="t-cb-opt__text">{option}</span>
              </label>
            ))}
            <OwnOption kind={multi ? 'checkbox' : 'radio'} on={ownOn} text={own} onText={typeOwn} busy={!!answer.busy} onEnter={vote} s={s}
              onFocus={() => { if (!multi && own.trim() && !answer.busy) setPicked([]); }} />
          </div>
          <WaitingFoot answer={answer} s={s} sends={multi ? s.sendsPicks : s.sendsPick} sendsId={`${id}-sends`}
            primary={{ label: kind === 'poll' ? s.vote : s.submit, disabled: picked.length === 0 && !ownOn, onPress: vote }} onSkip={answer.skip} />
        </CardRoot>
      );
  }
}
