import { useEffect, useId, useMemo } from 'react';
import { blockSubmissionSignature } from 'michi-shared';
import { useUnsent } from '../../../state/unsent';
import { CHAT_BLOCK_STRINGS as s } from './chatBlockLocale';
import { AnswerRow, CantAnswer, CardBody, CardHandoff, CardHead, CardRoot, PickedBox, PickedItem, ReadOnlyList, SendFailedFoot, WaitingFoot } from './ChatBlockCard';
import { useChatBlockAnswer, type ChatCardHost, type ChatBlockAnswer } from './useChatBlockAnswer';
import { tileStyle } from './cardTiles';
import { OwnOption } from './ChatFields';
import { QuestionContext } from './QuestionContext';
import { askOf, optionView } from './questionText';

const isIndex = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;
const isWords = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/**
 * A poll (one pick, or several with `multi`) or a choice in a chat reply:
 * the question (a long one as its ask, with the rest under it), then its
 * options as filled tiles on the card's columns (cardTiles), each its name
 * over its description and "Recommended" where the agent marked one
 * (questionText.optionView). Square boxes say that several can be picked.
 * Native radios or checkboxes underneath so Tab and the arrow keys work
 * (ST-28), one more tile for the person's own answer (OwnOption), and Vote
 * (Send for a choice) in the footer. What is shown is read from the
 * option; what is stored and sent is the option as written: a poll stores
 * the picked places in option order, a choice the one place, as the page
 * renderers did, and an own answer goes as its words, after a poll's places
 * or in place of a choice's.
 */
export function ChatChoiceCard(props: {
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
  const answer = useChatBlockAnswer({ block: props.block, ...props.host });
  return <CardHandoff phase={answer.phase} loading={answer.loading}><ChoiceContents {...props} answer={answer} /></CardHandoff>;
}

/** What was picked and typed, not sent yet: kept while the reader is away (useUnsent). */
interface UnsentChoice { picked: number[]; own: string }

function ChoiceContents({ kind, block, question, options, multi, preset, host, answer }: Parameters<typeof ChatChoiceCard>[0] & { answer: ChatBlockAnswer }) {
  const [{ picked, own }, setUnsent] = useUnsent<UnsentChoice>(host.messageId ? host.nodeId : undefined, `choice ${host.messageId} ${blockSubmissionSignature(block)} ${String(block.id)}`,
    () => ({ picked: preset !== undefined && isIndex(preset) && preset < options.length ? [preset] : [], own: '' }));
  const setPicked = (next: (was: number[]) => number[]) => setUnsent((was) => ({ ...was, picked: next(was.picked) }));
  const answered = answer.phase === 'submitted' || answer.phase === 'skipped' || answer.phase === 'answered-in-chat';
  useEffect(() => { if (answered) setUnsent(undefined); }, [answered, setUnsent]);
  // A single pick is either an option or the person's own words: picking an option sets the words aside, typing drops the option.
  const ownOn = own.trim() !== '' && (multi || picked.length === 0);
  const id = useId();
  const titleId = `${id}-title`;
  const views = useMemo(() => options.map(optionView), [options]);
  const asked = useMemo(() => askOf(question), [question]);
  const title = asked?.ask ?? question;

  const placesOf = (value: unknown): number[] => (kind === 'poll' ? (Array.isArray(value) ? value.filter(isIndex) : []) : isIndex(value) ? [value] : [])
    .filter((i) => i < options.length);
  const labels = (places: readonly number[]) => places.map((i) => options[i]);
  const ownOf = (value: unknown): string[] => (kind === 'poll' ? (Array.isArray(value) ? value : []) : [value]).filter(isWords);
  /** What was picked as the tiles named it, and as it was written. */
  const pickedShown = (value: unknown) => [...placesOf(value).map((i) => views[i].label), ...ownOf(value)].join(', ');
  const pickedText = (value: unknown) => [...labels(placesOf(value)), ...ownOf(value)].join(', ');
  const choose = (i: number, on: boolean) => {
    if (answer.busy) return;
    setPicked((was) => (multi ? (on ? [...was.filter((j) => j !== i), i] : was.filter((j) => j !== i)) : [i]));
  };
  const typeOwn = (text: string) => {
    if (answer.busy) return;
    setUnsent((was) => ({ picked: !multi && text.trim() ? [] : was.picked, own: text }));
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
      return <AnswerRow answer={answer} s={s} question={title} />;
    case 'submitted':
      return <AnswerRow answer={answer} s={s} question={title} result={pickedShown(answer.answer?.value) || '—'} detail={pickedText(answer.answer?.value)} />;
    case 'send-failed': {
      const value = answer.answer?.value;
      return (
        <CardRoot answer={answer} labelledBy={titleId}>
          <CardHead waiting unsent title={title} titleId={titleId} />
          <CardBody>
            <PickedBox>
              {placesOf(value).map((i) => <PickedItem key={i} label={views[i].label} description={views[i].description} />)}
              {ownOf(value).map((words, i) => <PickedItem key={`own-${i}`} label={words} />)}
            </PickedBox>
            <SendFailedFoot answer={answer} s={s} title={question} />
          </CardBody>
        </CardRoot>
      );
    }
    case 'preview':
      return (
        <CardRoot answer={answer} labelledBy={titleId}>
          <CardHead waiting={false} title={title} titleId={titleId} />
          <CardBody>
            {asked && <QuestionContext text={asked.context} />}
            <ReadOnlyList items={views} />
            <CantAnswer s={s} />
          </CardBody>
        </CardRoot>
      );
    default:
      return (
        <CardRoot answer={answer} labelledBy={titleId}>
          <CardHead waiting title={title} titleId={titleId} />
          <CardBody>
            {asked && <QuestionContext text={asked.context} />}
            {multi && <span className="t-cb-sr" id={`${id}-any`}>{s.pickAny}</span>}
            <div className="t-cb-opts t-cb-tiles" role={multi ? 'group' : 'radiogroup'} aria-labelledby={titleId}
              aria-describedby={multi ? `${id}-any` : undefined} style={tileStyle(options.length + 1)}>
              {views.map((view, i) => {
                const optionId = `${id}-o${i}`;
                const described = [view.recommended && `${optionId}-rec`, view.description && `${optionId}-desc`].filter(Boolean).join(' ') || undefined;
                return (
                  <label key={i} className="t-cb-opt">
                    <input type={multi ? 'checkbox' : 'radio'} name={multi ? undefined : `${id}-pick`} className="t-cb-opt__input"
                      aria-labelledby={optionId} aria-describedby={described}
                      checked={picked.includes(i)} disabled={!!answer.busy} onChange={(event) => choose(i, event.currentTarget.checked)} />
                    <span className="t-cb-ind" data-kind={multi ? 'checkbox' : 'radio'} aria-hidden="true" />
                    <span className="t-cb-opt__text">
                      <span className="t-cb-opt__label">
                        <span id={optionId}>{view.label}</span>
                        {view.recommended && <span className="t-cb-rec" id={`${optionId}-rec`}>{s.recommended}</span>}
                      </span>
                      {view.description && <span className="t-cb-opt__desc" id={`${optionId}-desc`}>{view.description}</span>}
                    </span>
                  </label>
                );
              })}
              <OwnOption kind={multi ? 'checkbox' : 'radio'} on={ownOn} text={own} onText={typeOwn} busy={!!answer.busy} onEnter={vote} s={s}
                onFocus={() => { if (!multi && own.trim() && !answer.busy) setPicked(() => []); }} />
            </div>
            <WaitingFoot answer={answer} s={s} sends={multi ? s.sendsPicks : s.sendsPick} sendsId={`${id}-sends`}
              primary={{ label: kind === 'poll' ? s.vote : s.submit, disabled: picked.length === 0 && !ownOn, onPress: vote }} onSkip={answer.skip} />
          </CardBody>
        </CardRoot>
      );
  }
}
