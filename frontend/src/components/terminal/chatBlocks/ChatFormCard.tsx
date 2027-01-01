import { useEffect, useId, useState } from 'react';
import { blockSubmissionSignature, formFieldInitialValue } from 'michi-shared';
import { useUnsent } from '../../../state/unsent';
import type { PageBlock } from '../content/page/vendor-blocks/shared/desk-blocks';
import { blankValue, type FieldRaw } from '../content/page/vendor-blocks/src/desk/blocks/catalog/interactive/fieldValues';
import { CHAT_BLOCK_STRINGS as s } from './chatBlockLocale';
import { AnswerList, AnswerRow, CantAnswer, CardBody, CardHandoff, CardHead, CardRoot, FormReceipt, PickedBox, SendFailedFoot, WaitingFoot } from './ChatBlockCard';
import { ChatField, chatAnswerOf, useFieldPlaces, fieldProblem, fieldValueText, settledRaw, type OwnAnswer } from './ChatFields';
import { useChatBlockAnswer, type ChatCardHost, type ChatBlockAnswer } from './useChatBlockAnswer';

/** A form block as the display catalog reads it (asRichBlock), with the id Michi gave it. */
export type ChatForm = Extract<PageBlock, { type: 'form' }>;

/**
 * A form in a chat reply: its title, its fields in one column or two
 * (ChatFields), and a footer that sends
 * `prompt` with the answers in the person's name; a pick may be answered in
 * the person's own words (OwnAnswer). Nothing is required in a reply (the
 * owner's decision, 2026-11-16): an empty field goes as empty. A value that
 * cannot be read is turned back under its field, and focus goes to the
 * first. Submitted, it is a row with every answer listed under it.
 */
export function ChatFormCard(props: { form: ChatForm; host: ChatCardHost }) {
  const answer = useChatBlockAnswer({ block: props.form, ...props.host });
  return <CardHandoff phase={answer.phase} loading={answer.loading}><FormContents {...props} answer={answer} /></CardHandoff>;
}

/** What a form holds before it is sent: each field's control, and the person's own words for a pick. */
interface UnsentForm { raw: FieldRaw[]; own: OwnAnswer[] }

function FormContents({ form, host, answer }: Parameters<typeof ChatFormCard>[0] & { answer: ChatBlockAnswer }) {
  const { fields, title } = form;
  const [{ raw, own }, setUnsent] = useUnsent<UnsentForm>(host.messageId ? host.nodeId : undefined, `form ${host.messageId} ${blockSubmissionSignature(form)} ${form.id}`,
    () => ({ raw: fields.map(blankValue), own: fields.map(() => null) }));
  const setRaw = (next: (was: FieldRaw[]) => FieldRaw[]) => setUnsent((was) => ({ ...was, raw: next(was.raw) }));
  const setOwn = (next: (was: OwnAnswer[]) => OwnAnswer[]) => setUnsent((was) => ({ ...was, own: next(was.own) }));
  const answered = answer.phase === 'submitted' || answer.phase === 'skipped' || answer.phase === 'answered-in-chat';
  useEffect(() => { if (answered) setUnsent(undefined); }, [answered, setUnsent]);
  const [errors, setErrors] = useState<ReadonlyMap<number, string>>(() => new Map());
  const id = useId();
  const titleId = `${id}-title`;
  const fieldId = (i: number) => `${id}-f${i}`;
  const { formRef, places } = useFieldPlaces(fields, s);

  const set = (i: number, value: FieldRaw) => {
    setRaw((was) => was.map((old, j) => (j === i ? value : old)));
    if (errors.has(i)) setErrors((was) => { const next = new Map(was); next.delete(i); return next; });
  };
  const submit = () => {
    if (answer.busy) return;
    const settled = fields.map((field, i) => settledRaw(field, raw[i]));
    const problems = new Map(fields.flatMap((field, i) => {
      const problem = fieldProblem(field, settled[i], s);
      return problem ? [[i, problem] as const] : [];
    }));
    setRaw(() => settled);
    setErrors(problems);
    const first = [...problems.keys()][0];
    if (first !== undefined) { document.getElementById(fieldId(first))?.focus(); return; }
    // Keys are the model's words: built by entries, so a key like __proto__ is a key and nothing more.
    const values = Object.fromEntries(fields.map((field, i) => [field.key, chatAnswerOf(field, settled[i], own[i])]));
    answer.submit(values, `${form.prompt}\n\n${JSON.stringify(values)}`, title);
  };
  const answers = (value: unknown) => {
    const byKey = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
    return fields.map((field) => ({ label: field.label, value: fieldValueText(field, Object.hasOwn(byKey, field.key) ? byKey[field.key] : null, s) }));
  };

  switch (answer.phase) {
    case 'skipped':
    case 'answered-in-chat':
    case 'pending':
      return <AnswerRow answer={answer} s={s} question={title} />;
    case 'submitted':
      return <FormReceipt answer={answer} s={s} title={title} rows={answers(answer.answer?.value)} />;
    case 'send-failed':
      return (
        <CardRoot answer={answer} labelledBy={titleId}>
          <CardHead waiting unsent title={title} titleId={titleId} />
          <CardBody>
            <PickedBox><AnswerList rows={answers(answer.answer?.value)} /></PickedBox>
            <SendFailedFoot answer={answer} s={s} title={title} />
          </CardBody>
        </CardRoot>
      );
    case 'preview':
      // A thread that cannot answer: what the form asks, as text, each field at its starting value.
      return (
        <CardRoot answer={answer} labelledBy={titleId}>
          <CardHead waiting={false} title={title} titleId={titleId} />
          <CardBody>
            <AnswerList rows={fields.map((field) => ({ label: field.label, value: fieldValueText(field, formFieldInitialValue(field), s) }))} />
            <CantAnswer s={s} />
          </CardBody>
        </CardRoot>
      );
    default:
      return (
        <CardRoot answer={answer} labelledBy={titleId}>
          <CardHead waiting title={title} titleId={titleId} />
          <CardBody>
            <div className="t-cb-form" ref={formRef}>
              {fields.map((field, i) => (
                <ChatField key={i} id={fieldId(i)} field={field} place={places[i]} value={raw[i]} onChange={(value) => set(i, value)}
                  own={own[i]} onOwn={(next) => setOwn((was) => was.map((old, j) => (j === i ? next : old)))} error={errors.get(i)}
                  busy={!!answer.busy} onEnter={submit} s={s} />
              ))}
            </div>
            <WaitingFoot answer={answer} s={s} sends={form.prompt} sendsId={`${id}-sends`}
              primary={{ label: form.submitLabel?.trim() || s.submit, onPress: submit }} onSkip={answer.skip} />
          </CardBody>
        </CardRoot>
      );
  }
}
